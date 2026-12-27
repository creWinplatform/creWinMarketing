// ─── Legacy Crewin panel: İYS for its own email senders (phase 2) ──────────────────────────────────────────
// Reactivation, job-match and campaign emails count as commercial messages. After Crewin's "Turkey" declaration a
// recipient whose nationality is TR or unknown needs İYS's consent; other nationalities rely on the unsubscribe list.
// The gate starts in measure mode: everyone still gets the email and the result says who İYS would have stopped. The
// owner switches to enforce mode when the numbers look right. Unknown recipients are queued (encrypted) and the worker
// asks İYS about them, 50 per tick.
// Company and prospect audiences need no consent (merchant exemption), so the two modes are not about them. After the
// declaration, a company in Türkiye or without a known country is registered in İYS before its first email and gets
// nothing once it rejected there (Regulation Art. 6/6). When that can't be done for a campaign, no email of it goes.
import type { Db } from './db/client';
import 'server-only';
import path from 'path';
import { webDataDir } from './data-dir';
import type Database from 'better-sqlite3';
import { LEGACY_SCOPE } from './platform/access';
import { ProjectIys, checkOutreachRecipient, iysClient, iysEmailKey, iysGate, iysScope, iysSendBlock, queueMerchantOptOut } from './platform/iys';
import { inTurkiye } from './platform/country-code';
import { MarketingStoreError } from './platform/marketing-store';
import { decryptCredentials, encryptCredentials } from './platform/credential-envelope';
import { emailAddress } from './platform/email-safety';
import { fetchTransport, type IysTransport } from './platform/iys-client';
import { IYS_LIMITS, type IysGateReason, iysEnabled } from './platform/iys-types';
import { mutateStore, readStore, webStore, withStore } from './legacy-store';

export const CREWIN_IYS_EMAIL_FILE = path.join(webDataDir(), 'crewin-iys-email.json');
export const CREWIN_IYS_PENDING_FILE = path.join(webDataDir(), 'crewin-iys-email-pending.json');
const PENDING_LIMIT = 50000;
const LEGACY_SUBJECT = 'legacy-admin';
export type CrewinEmailMode = 'measure' | 'enforce';
export type CrewinEmailModeView = { mode: CrewinEmailMode; by: string | null; at: string | null };
type Pending = Record<string, { e: string; at: string }>;
/** country: of a company (business), as written in the lead list; without one it counts as Türkiye. */
export type EmailRecipientRef = { email: string; nationality?: string | null; business?: boolean; country?: string | null };
export type CrewinEmailGateResult = {
  mode: CrewinEmailMode;
  /** No email may go: enforce mode before any declaration, or İYS could not be asked about the companies. */
  block: string | null;
  /** Lower-cased addresses that may get the email. */
  allowed: Set<string>;
  /** The recipients İYS stopped: individuals in enforce mode only, companies in both modes. */
  skipped: { email: string; reason: IysGateReason }[];
  /** Both modes: how many İYS stops (or would stop), by reason, and how many unknown recipients were queued for a check. */
  counts: { total: number; reasons: Partial<Record<IysGateReason, number>>; queued: number };
};
const files = { mode: CREWIN_IYS_EMAIL_FILE, pending: CREWIN_IYS_PENDING_FILE };
// The files, or legacy_records 'web:crewin-iys-email' / 'web:crewin-iys-email-pending' with PLATFORM_LEGACY_STORE=mssql.
const store = (file: string) => webStore(path.basename(file), 'object', { file });
const pendingId = (key: string) => `crewin-iys-pending:${key}`;
const normal = (email: string) => emailAddress(email.trim().toLowerCase());

export async function crewinEmailMode(file = files.mode): Promise<CrewinEmailModeView> {
  const row = await readStore(store(file)) as Partial<CrewinEmailModeView>;
  return { mode: row.mode === 'enforce' ? 'enforce' : 'measure', by: row.by || null, at: row.at || null };
}
export async function setCrewinEmailMode(mode: unknown, actor: string, file = files.mode): Promise<CrewinEmailModeView> {
  if (mode !== 'measure' && mode !== 'enforce') throw new Error('mode');
  const row: CrewinEmailModeView = { mode, by: actor, at: new Date().toISOString() };
  await mutateStore(store(file), () => ({ ...row }));
  return row;
}
export const crewinPendingCount = async (file = files.pending) => Object.keys(await readStore(store(file))).length;

// Company and prospect audiences: the merchant (tacir) exemption.
export const BUSINESS_AUDIENCES: readonly string[] = ['maritime_businesses', 'company_prospects'];
/** The note kept with a company marked as a merchant: which campaign brought it in. */
export const companyEvidence = (campaign = '') => `Crewin şirket kampanyası ${campaign}`.trim();
type CompanyAudience = { companyCountries?: Record<string, string> };
/** A company's country in a campaign's audience; empty when the list did not say. */
export const companyCountry = (audience: CompanyAudience, email: string) => String(audience.companyCountries?.[email.trim().toLowerCase()] || '');
// After Crewin's declaration, and in enforce mode before it (there the gate stops the send with the reason).
const companyRule = (scope: 'tr' | 'none' | null, mode: CrewinEmailMode) => scope === 'tr' || !scope && mode === 'enforce';
/** The backend's own Dispatch does not pass this gate. Until it applies the same rules (docs/CREWIN-BACKEND-IYS.md
 *  item 6), the panel's gated send takes over: for individuals in enforce mode, and for registered companies once the
 *  company rule applies, because the backend picks them itself. A prospect list stays with the backend: the panel
 *  checks it address by address and hands over only the ones that may get the email (lib/campaign-dispatch.ts). */
export async function crewinDispatchAllowed(db: () => Db, audienceType: string | null | undefined, file = files.mode) {
  if (!iysEnabled() || audienceType === 'company_prospects') return true;
  const { mode } = await crewinEmailMode(file);
  return audienceType === 'maritime_businesses' ? !companyRule(await iysScope(db(), LEGACY_SCOPE), mode) : mode !== 'enforce';
}
/** Whether these companies have to pass crewinEmailGate before the backend may have them. */
export async function crewinCompanyCheckNeeded(db: () => Db, audience: CompanyAudience, emails: string[], file = files.mode) {
  if (!iysEnabled() || !companyRule(await iysScope(db(), LEGACY_SCOPE), (await crewinEmailMode(file)).mode)) return false;
  return emails.some(email => iysAppliesToEmail({ email, business: true, country: companyCountry(audience, email) }));
}

/** İYS applies to individuals whose nationality is Turkish or unknown, and to companies in Türkiye or without a known country. */
export const iysAppliesToEmail = (recipient: EmailRecipientRef) => recipient.business ? inTurkiye(recipient.country || '')
  : !recipient.nationality || !recipient.nationality.trim() || recipient.nationality.trim().toUpperCase() === 'TR';

// İYS allows 10 requests a second, 1,000 status queries and 100 sign-ins an hour per IP address: a campaign shares one
// sign-in and stays under 8 requests a second. A company İYS has no record of takes two requests, a known one none
// while the change feed is read. After the time limit nothing is sent; the next start goes on where this one stopped.
const COMPANY_CHECK = { workers: 3, spacingMs: 125, budgetMs: 150000 };
export type CompanyCheckOptions = { transport?: IysTransport; evidence?: string; spacingMs?: number; budgetMs?: number };
function paced(transport: IysTransport, spacingMs: number): IysTransport {
  let free = 0;
  return async request => {
    const now = Date.now(), at = Math.max(now, free); free = at + spacingMs;
    if (at > now) await new Promise(resolve => setTimeout(resolve, at - now));
    return await transport(request);
  };
}
async function checkCompanies(db: Db, key: string, companies: EmailRecipientRef[], options: CompanyCheckOptions) {
  const list = [...new Map(companies.map(item => [item.email.trim().toLowerCase(), item.country || ''])).entries()], reasons = new Map<string, IysGateReason>();
  const transport = paced(options.transport || fetchTransport, options.spacingMs ?? COMPANY_CHECK.spacingMs), until = Date.now() + (options.budgetMs ?? COMPANY_CHECK.budgetMs);
  const client = await iysClient(db, LEGACY_SCOPE, key, transport), evidence = options.evidence || companyEvidence();
  let block: string | null = null, next = 0, ready = 0;
  const work = async () => {
    while (!block && next < list.length) {
      if (Date.now() >= until) { block = `İYS kaydı sürüyor: ${ready}/${list.length} şirket hazır. Hiçbir e-posta gönderilmedi; kampanyayı yeniden başlatın, kaldığı yerden devam eder.`; return; }
      const [email, country] = list[next++];
      let reason: Awaited<ReturnType<typeof checkOutreachRecipient>>;
      try { reason = await checkOutreachRecipient(db, LEGACY_SCOPE, key, email, country, evidence, LEGACY_SUBJECT, transport, true, client); }
      catch (error) { if (!(error instanceof MarketingStoreError)) throw error; block ||= error.message; return; }
      if (reason === 'needs_exemption') block ||= 'Türkiye’deki şirketlere yazmak için İYS ayarlarında tacir istisnasını açın: Proje ayarları → Gönderim izinleri (İYS). Hiçbir e-posta gönderilmedi.';
      else if (reason === 'iys_not_connected') block ||= await iysSendBlock(db, LEGACY_SCOPE) || 'İYS bağlantısı yok.';
      else if (reason === 'iys_stale') block ||= 'İYS’ye ulaşılamadı veya saatlik sorgu sınırı doldu; şirketlerin kaydı ve ret durumu denetlenemedi. Hiçbir e-posta gönderilmedi; bir süre sonra kampanyayı yeniden başlatın.';
      else if (reason && reason !== 'declared_none') reasons.set(email, reason);
      ready++;
    }
  };
  await Promise.all(Array.from({ length: COMPANY_CHECK.workers }, work));
  return { block, reasons };
}

/** The İYS side of one legacy email send. Pure for "no" declarations; queues unknown individuals for the worker and
 *  registers the companies in Türkiye, so call it only for emails that would otherwise go now. */
export async function crewinEmailGate(db: Db, key: string, recipients: EmailRecipientRef[], paths = files, company: CompanyCheckOptions = {}): Promise<CrewinEmailGateResult> {
  const mode = (await crewinEmailMode(paths.mode)).mode, scope = await iysScope(db, LEGACY_SCOPE);
  const allowed = new Set<string>(), skipped: CrewinEmailGateResult['skipped'] = [], counts: CrewinEmailGateResult['counts'] = { total: 0, reasons: {}, queued: 0 };
  const queue: { id: string; email: string }[] = [];
  if (!scope && mode === 'enforce') return { mode, block: await iysSendBlock(db, LEGACY_SCOPE), allowed, skipped, counts };
  const companies = scope === 'tr' ? recipients.filter(item => item.business && iysAppliesToEmail(item)) : [];
  const checked = companies.length ? await checkCompanies(db, key, companies, company) : null;
  if (checked?.block) return { mode, block: checked.block, allowed, skipped, counts };
  for (const recipient of recipients) {
    const raw = recipient.email.trim().toLowerCase(), email = normal(recipient.email);
    const reason: IysGateReason | null = scope === 'none' || !iysAppliesToEmail(recipient) ? null
      : !scope ? 'iys_scope_missing' : recipient.business ? checked?.reasons.get(raw) || null : !email ? 'iys_no_consent' : await iysGate(db, LEGACY_SCOPE, 'EPOSTA', iysEmailKey(LEGACY_SCOPE, key, email));
    if (reason) {
      counts.total++; counts.reasons[reason] = (counts.reasons[reason] || 0) + 1;
      if (email && !recipient.business && scope === 'tr' && reason !== 'iys_rejected') queue.push({ id: iysEmailKey(LEGACY_SCOPE, key, email), email });
      if (mode === 'enforce' || recipient.business && scope === 'tr') { skipped.push({ email: raw, reason }); continue; }
    }
    allowed.add(raw);
  }
  if (queue.length) counts.queued = await withStore<Pending, number>(store(paths.pending), ({ load, save }) => {
    const list = load(), now = new Date().toISOString();
    let added = 0, size = Object.keys(list).length;
    for (const item of queue) {
      if (list[item.id] || size >= PENDING_LIMIT) continue;
      list[item.id] = { e: encryptCredentials({ email: item.email }, key, LEGACY_SCOPE.organizationId, LEGACY_SCOPE.projectId, pendingId(item.id)), at: now };
      added++; size++;
    }
    if (added) save(list);
    return added;
  });
  return { mode, block: null, allowed, skipped, counts };
}

/** A company that left through the panel's own unsubscribe link: İYS is told too, within the deadline. */
export const crewinCompanyOptOut = async (db: Db, key: string, matches: (email: string) => boolean) => await queueMerchantOptOut(db, LEGACY_SCOPE, key, matches, 'unsubscribe');

/** Worker: asks İYS about up to 50 queued addresses, oldest first, once Crewin declared Turkey and is connected. */
export async function crewinIysEmailBackfill(db: Db, key: string, transport: IysTransport = fetchTransport, file = files.pending) {
  if (await iysScope(db, LEGACY_SCOPE) !== 'tr' || await iysSendBlock(db, LEGACY_SCOPE)) return { checked: 0 };
  const batch = Object.entries(await readStore(store(file)) as Pending).sort((a, b) => a[1].at.localeCompare(b[1].at)).slice(0, IYS_LIMITS.queryBatch);
  if (!batch.length) return { checked: 0 };
  const emails = batch.flatMap(([id, item]) => {
    try { return [decryptCredentials<{ email: string }>(item.e, key, LEGACY_SCOPE.organizationId, LEGACY_SCOPE.projectId, pendingId(id)).email]; } catch { return []; }
  });
  // Removed only after İYS answered; a failed run keeps them for the next tick.
  const result = emails.length ? await new ProjectIys(db, { subject: LEGACY_SUBJECT, ...LEGACY_SCOPE }, key, transport).query(emails.map(value => ({ channel: 'EPOSTA' as const, value }))) : { checked: 0 };
  await withStore<Pending>(store(file), ({ load, save }) => { const list = load(); for (const [id] of batch) delete list[id]; save(list); });
  return { checked: result.checked };
}
