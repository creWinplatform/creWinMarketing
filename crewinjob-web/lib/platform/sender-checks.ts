import type { Db } from '../db/client';
import 'server-only';
import type { MarketingScope } from './marketing-store';
import { ConnectionJobs } from './connection-jobs';
import type { verifySmtpConnection } from './email-connection';
import type { checkSenderDomain } from './email-domain';
import { publicEmailOrigin } from './email-safety';
import { challengeUsable, EmailSenders, emailSenderReadiness } from './email-sender';
import { EMAIL_PILOT_LIMITS } from './email-sender-types';
import { SES_CHECKS_PER_DAY, SesProvider, type SesVerifier } from './ses-provider';
import type { FeedbackCheckResult, FeedbackPublisher } from './sns-publish';
import { SENDER_CHECK_LIMITS as LIMITS, type SenderCheck, type SenderProblem } from './sender-checks-types';

// Renews the sender checks that ran out while an approved sales email is due (prospect-outreach.ts), with the project's
// stored settings and as the person who set them up. The checks themselves, how long they last and what stops an email
// are the ones of email-sender.ts and ses-provider.ts. Only a check that already ran with the same settings is repeated:
// the first one after a change is a person's. The signed Amazon notification (24 hours) comes last: when the other checks
// are fine, the check message is published to the project's own SNS topic, and the email waits until it has come back.
type Scope = { organizationId: string; projectId: string };
// The lookups, replaceable in tests.
export type SenderCheckers = { domain?: typeof checkSenderDomain; ses?: SesVerifier; smtp?: typeof verifySmtpConnection; feedback?: FeedbackPublisher };
type SenderRow = { connection_id: string; revision: number; manager_id: string; challenge_hash: string; challenge_expires_at: string; verified_at: string | null; checked_at: string | null; last_error: string };
type SesRow = { connection_id: string; binding_revision: string; revision: number; manager_id: string };
// waiting: the check message was published a moment ago and its notification is on its way.
type Status = { problem: SenderProblem | null; due: SenderCheck[]; waiting?: boolean; sender?: SenderRow; ses?: SesRow };
const MINUTE = 60000, args = (scope: Scope) => [scope.organizationId, scope.projectId] as const;

// The last check message, kept in two counter rows: the second it was published and how that went.
const MESSAGE = ['started', 'feedback_check'] as const, OUTCOME = ['started', 'feedback_check_result'] as const, RESULTS: FeedbackCheckResult[] = ['sent', 'denied', 'failed'];
async function keepMessage(db: Db, scope: Scope, at: number, result: FeedbackCheckResult) {
  await db.transaction(async () => {
    for (const [key, value] of [[MESSAGE, at], [OUTCOME, RESULTS.indexOf(result)]] as const)
      await db.prepare('INSERT INTO platform_usage VALUES(?,?,?,?,?) ON CONFLICT(organization_id,project_id,period,resource) DO UPDATE SET count=excluded.count').run(...args(scope), ...key, value);
  });
}
// Null when a notification has come since: then the old outcome says nothing any more.
async function lastMessage(db: Db, scope: Scope, observedAt: string) {
  const rows = await db.prepare("SELECT resource,count FROM platform_usage WHERE organization_id=? AND project_id=? AND period='started' AND resource IN ('feedback_check','feedback_check_result')").all(...args(scope)) as { resource: string; count: number }[];
  const at = Number(rows.find(row => row.resource === MESSAGE[1])?.count || 0) * 1000;
  return at > Date.parse(observedAt) ? { at, result: RESULTS[Number(rows.find(row => row.resource === OUTCOME[1])?.count)] || 'failed' } : null;
}

// Why the sender is not ready (null: it is), and which checks may be repeated now to change that. `due` is empty when
// something else stops the email anyway, when a check failed within the hour, or when the day's limit is reached.
export async function senderStatus(db: Db, scope: MarketingScope, key: string): Promise<Status> {
  const now = Date.now(), stop = (problem: SenderProblem): Status => ({ problem, due: [] });
  const state = await emailSenderReadiness(db, scope), row = await db.prepare('SELECT connection_id,revision,manager_id,challenge_hash,challenge_expires_at,verified_at,checked_at,last_error FROM platform_email_sender WHERE organization_id=? AND project_id=?').get(...args(scope)) as SenderRow | undefined;
  if (!row || state.ownership === 'not_configured') return stop('no_sender');
  if (state.ownership === 'inactive') return stop('connection_off');
  if (state.ownership === 'connection_changed') return stop('connection_changed');
  if (state.ownership === 'authority_lost') return stop('manager');
  const ses = await new SesProvider(db, scope, key).state(), sesRow = await db.prepare('SELECT connection_id,binding_revision,revision,manager_id FROM platform_email_ses WHERE organization_id=? AND project_id=?').get(...args(scope)) as SesRow | undefined;
  if (ses.ready) return { problem: null, due: [], sender: row, ses: sesRow };
  if (!sesRow) return stop('no_ses');
  if (sesRow.connection_id !== state.connectionId || sesRow.binding_revision !== state.bindingRevision) return stop('ses_changed');
  if (!ses.bound) return stop('manager');
  if (!ses.deploymentEnabled) return stop('switch_off');
  if (!publicEmailOrigin()) return stop('no_origin');
  const old = (at: string | null) => !at || !(Date.parse(at) <= now) || now - Date.parse(at) >= LIMITS.retryMinutes * MINUTE;
  if (state.ownership !== 'verified' && !challengeUsable(row)) return stop('domain_expired');
  if (state.ownership !== 'verified' && !row.checked_at) return stop('domain_first');
  if (!ses.checkedAt) return stop('ses_first');
  const smtp = await db.prepare('SELECT revision,status,checked_at FROM platform_connection_checks WHERE connection_id=?').get(row.connection_id) as { revision: string; status: string; checked_at: string } | undefined;
  if (!smtp || smtp.revision !== state.bindingRevision.split(':')[1]) return stop('smtp_first');
  if (!ses.feedbackObservedAt) return stop('feedback_first');
  const message = ses.feedbackFresh ? null : await lastMessage(db, scope, ses.feedbackObservedAt), waiting = Boolean(message?.result === 'sent' && message.at <= now && now - message.at < LIMITS.feedbackMinutes * MINUTE);
  // What the last check of each kind said, whether or not it is still fresh.
  const proof = ses.proof, failed: Partial<Record<SenderCheck, SenderProblem>> = {
    ...(state.ownership === 'pending' ? { domain: row.last_error === 'not_found' ? 'domain_missing' as const : 'domain_unavailable' as const } : {}),
    ...(ses.lastError || !proof ? { ses: 'ses_unavailable' as const } : !proof.identity ? { ses: 'ses_identity' as const } : !proof.dkim ? { ses: 'ses_dkim' as const } : !proof.account ? { ses: 'ses_account' as const } : !proof.events ? { ses: 'ses_events' as const } : proof.mailFrom === 'not_verified' ? { ses: 'ses_mail_from' as const } : {}),
    ...(smtp.status !== 'verified' ? { smtp: 'smtp_failed' as const } : {}),
    ...(message && !waiting ? { feedback: message.result === 'denied' ? 'feedback_denied' as const : message.result === 'failed' ? 'feedback_unavailable' as const : 'feedback_lost' as const } : {}),
  };
  const due: SenderCheck[] = [];
  if (state.ownership === 'expired' || failed.domain && old(row.checked_at)) due.push('domain');
  if (old(ses.checkedAt)) due.push('ses');
  if (old(smtp.checked_at)) due.push('smtp');
  if (!ses.feedbackFresh && (!message || old(new Date(message.at).toISOString()))) due.push('feedback');
  const problem = failed.domain || failed.ses || failed.smtp || failed.feedback || null;
  // One that failed a moment ago keeps the email back: the others can wait too.
  if ((Object.keys(failed) as SenderCheck[]).some(check => !due.includes(check))) return stop(problem!);
  const used = async (resource: string) => Number((await db.prepare('SELECT count FROM platform_usage WHERE organization_id=? AND project_id=? AND period=? AND resource=?').get(...args(scope), new Date(now).toISOString().slice(0, 10), resource) as { count: number } | undefined)?.count || 0);
  if (due.includes('domain') && await used('email_domain_check') >= EMAIL_PILOT_LIMITS.dnsChecksPerDay - LIMITS.keepForPeople || due.includes('ses') && await used('ses_verify') >= SES_CHECKS_PER_DAY - LIMITS.keepForPeople) return stop(problem || 'limit');
  return { problem: problem || (waiting ? 'feedback_waiting' : due.includes('feedback') ? 'feedback' : 'stale'), due, waiting, sender: row, ses: sesRow };
}

// One worker at a time renews a project's checks. The counter row holds the second the work started (0: nobody works),
// and one UPDATE takes it, so two workers cannot both get it on either database.
const CLAIM = ['started', 'sender_renewal'] as const;
async function claim(db: Db, scope: Scope) {
  const at = Math.floor(Date.now() / 1000);
  await db.prepare('INSERT INTO platform_usage VALUES(?,?,?,?,0) ON CONFLICT(organization_id,project_id,period,resource) DO NOTHING').run(...args(scope), ...CLAIM);
  return (await db.prepare('UPDATE platform_usage SET count=? WHERE organization_id=? AND project_id=? AND period=? AND resource=? AND count<=?').run(at, ...args(scope), ...CLAIM, at - LIMITS.leaseMinutes * 60)).changes === 1 ? at : null;
}
// Repeats the checks that are due, quickest first, and stops at the first one that fails. The check message goes last, so
// that it is published only when nothing else is in the way. 'busy' and 'waiting': try again in a minute (another worker
// is at it or one more check ran out; the check message was published just now).
export async function renewSenderChecks(db: Db, scope: MarketingScope, key: string, checkers: SenderCheckers = {}): Promise<'ready' | 'failed' | 'busy' | 'waiting'> {
  const at = await claim(db, scope); if (at === null) return 'busy';
  // Looked at again: the worker that held the claim before may have just renewed them.
  const { due, sender, ses } = await senderStatus(db, scope, key);
  for (const check of due) {
    // As the person who set it up: without that person's right the check is refused, like the email itself.
    if (check === 'domain') await new EmailSenders(db, { ...scope, subject: sender!.manager_id }, key).verify(sender!.revision, checkers.domain, true);
    else if (check === 'ses') await new SesProvider(db, { ...scope, subject: ses!.manager_id }, key).verify(ses!.revision, checkers.ses, true);
    else if (check === 'smtp') await new ConnectionJobs(db, { ...scope, subject: sender!.manager_id }).renewEmail(sender!.connection_id, key, checkers.smtp);
    else {
      // Written down before the call: after a crash it is not published again at once.
      const second = Math.floor(Date.now() / 1000); await keepMessage(db, scope, second, 'failed');
      await keepMessage(db, scope, second, await new SesProvider(db, { ...scope, subject: ses!.manager_id }, key).publishCheck(ses!.revision, checkers.feedback));
    }
    const after = await senderStatus(db, scope, key);
    if (after.problem && !after.due.length) break;
  }
  // An error above (settings changed meanwhile, a limit) leaves the claim in place, so it is not tried again at once.
  await db.prepare('UPDATE platform_usage SET count=0 WHERE organization_id=? AND project_id=? AND period=? AND resource=? AND count=?').run(...args(scope), ...CLAIM, at);
  const end = await senderStatus(db, scope, key);
  return !end.problem ? 'ready' : end.waiting ? due.length ? 'waiting' : 'busy' : end.due.length ? 'busy' : 'failed';
}
