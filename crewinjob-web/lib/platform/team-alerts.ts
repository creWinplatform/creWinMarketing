import { filterSeries } from '../db/async-array';
import type { Db } from '../db/client';
import 'server-only';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { MarketingScope } from './marketing-store';
import { MarketingStoreError } from './errors';
import { PlatformRepository } from './repository';
import { hasMessagingDuty } from './messaging-duties';
import { identityEmailConfiguration } from './identity-email';
import { deliverCoachDigest, type DigestDelivery, type DigestMail } from './coach-digest';
import { INBOX_LIMITS } from './social-inbox-types';
import { receivedInvites } from './member-invites';
import { webPushConfiguration } from './web-push-config';
import { searchDropped } from './seo-operations-types';
import { TEAM_ALERT_LIMITS as LIMITS, type TeamAlert, type TeamAlertsView } from './team-alerts-types';
import { ryzevoFeature } from './ryzevo-features';
import { inboxSignal } from './inbox-signals';
import { recentNegativeMentions } from './web-mentions';
import { expertAttention } from './experts';
import { outreachReady, salesAttention } from './prospect-outreach';
import { BOOKING_CARD } from './prospect-workflow-types';
import { iysAttention } from './iys';
import { adWarnings } from './ad-alerts';
import { fatiguedCreatives } from './ad-creative-stats';
import { recentCompetitorChanges } from './mobile-aso';
import { ProjectMarketingStore } from './marketing-store';
import { coachWeekKey } from './coach';
import { recentCompetitorSiteChanges } from './competitor-sites';

type Lang = 'tr' | 'en';
type Scope = { subject: string; organizationId: string; projectId: string };
const HOUR = 3600000, DAY = 24 * HOUR;
const args = (scope: Scope) => [scope.organizationId, scope.projectId] as const;
// Email is off unless the switch is on and the platform's account email (SES) is configured.
export function alertEmailConfiguration() { return process.env.PLATFORM_ALERT_EMAIL_ENABLED === '1' ? identityEmailConfiguration() : null; }

// Alerts the member may act on, each only with the right that acting needs. Read-only; nothing is changed here.
export async function teamAlerts(db: Db, scope: Scope, now = Date.now()): Promise<TeamAlert[]> {
  const repo = new PlatformRepository(db), can = async (permission: Parameters<PlatformRepository['can']>[3]) => await repo.can(scope.subject, ...args(scope), permission);
  const project = await can('read') ? (await repo.workspace(scope.subject, ...args(scope)))?.project : undefined;
  if (!project || !ryzevoFeature(project.productPack, 'alerts')) return [];
  const alerts: TeamAlert[] = [], iso = (value: number) => new Date(value).toISOString();
  // Messages whose reply window closes within the warning time and that have no reply on its way.
  if (await hasMessagingDuty(db, scope.subject, ...args(scope), 'source.read')) {
    const window = INBOX_LIMITS.messageWindowHours * HOUR;
    const rows = await db.prepare("SELECT id,received_at FROM platform_social_inbox WHERE organization_id=? AND project_id=? AND kind='message' AND state='new' AND (reply_state IS NULL OR reply_state IN ('draft','rejected')) AND received_at>? AND received_at<=? ORDER BY received_at,id LIMIT 200")
      .all(...args(scope), iso(now - window), iso(now - window + LIMITS.inboxWarningHours * HOUR)) as { id: string; received_at: string }[];
    // Unanswered comments and messages of the last three days that read like a complaint or an escalation (inbox-signals.ts).
    const recent = await db.prepare("SELECT id,text,received_at FROM platform_social_inbox WHERE organization_id=? AND project_id=? AND state='new' AND received_at>? ORDER BY received_at DESC,id LIMIT 300").all(...args(scope), iso(now - 3 * DAY)) as { id: string; text: string; received_at: string }[];
    const flagged = recent.map(row => ({ row, signal: inboxSignal(row.text) })).filter(item => item.signal.level !== 'none');
    if (flagged.length) alerts.push({ kind: 'inbox_negative', severity: flagged.some(item => item.signal.level === 'urgent') ? 'urgent' : 'warning', count: flagged.length, at: flagged[0].row.received_at, href: '/?tab=campaigns&campaignView=inbox', keys: flagged.map(item => `inbox-signal:${item.row.id}`) });
    if (rows.length) alerts.push({ kind: 'inbox_window', severity: 'urgent', count: rows.length, at: iso(Date.parse(rows[0].received_at) + window), href: '/?tab=campaigns&campaignView=inbox', keys: rows.map(row => `inbox:${row.id}`) });
  }
  // Live posts the provider rejected, that were stopped, or whose outcome is unknown, in the last week.
  if (await can('campaign.dispatch')) {
    const rows = await db.prepare("SELECT p.job_id,p.state,j.updated_at FROM platform_social_publications p JOIN platform_jobs j ON j.id=p.job_id AND j.organization_id=p.organization_id AND j.project_id=p.project_id WHERE p.organization_id=? AND p.project_id=? AND p.mode='publish' AND p.state IN ('rejected','uncertain','blocked') AND j.updated_at>=? ORDER BY j.updated_at DESC LIMIT 100")
      .all(...args(scope), iso(now - LIMITS.eventDays * DAY)) as { job_id: string; state: string; updated_at: string }[];
    if (rows.length) alerts.push({ kind: 'publication_failed', severity: rows.some(row => row.state === 'uncertain') ? 'urgent' : 'warning', count: rows.length, at: rows[0].updated_at, href: '/?tab=calendar&planning=social', keys: rows.map(row => `publication:${row.job_id}:${row.state}`) });
  }
  // Social account grants that end within a week or have ended.
  if (await can('connections.manage')) {
    const rows = await db.prepare("SELECT c.id,s.expires_at FROM platform_connections c JOIN platform_social_accounts s ON s.connection_id=c.id WHERE c.organization_id=? AND c.project_id=? AND c.active=1 AND c.provider='social' AND s.expires_at IS NOT NULL AND s.expires_at<? ORDER BY s.expires_at,c.id LIMIT 50")
      .all(...args(scope), now + LIMITS.accessDays * DAY) as { id: string; expires_at: number }[];
    if (rows.length) alerts.push({ kind: 'connection_expiring', severity: rows.some(row => row.expires_at <= now) ? 'urgent' : 'warning', count: rows.length, at: iso(rows[0].expires_at), href: '/?tab=project&settings=connections', keys: rows.map(row => `connection:${row.id}:${row.expires_at}`) });
  }
  // The paid period (or its grace) or the trial is about to end, and no later period is paid.
  if (await can('billing.manage')) {
    const at = iso(now);
    let period: { ends_at: string; grace_ends_at: string } | undefined;
    try { period = await db.prepare('SELECT ends_at,grace_ends_at FROM platform_project_subscriptions WHERE organization_id=? AND project_id=? AND starts_at<=? AND grace_ends_at>? ORDER BY ends_at DESC LIMIT 1').get(...args(scope), at, at) as typeof period; } catch { period = undefined; }
    const later = period && await db.prepare('SELECT 1 FROM platform_project_subscriptions WHERE organization_id=? AND project_id=? AND starts_at>=?').get(...args(scope), period.ends_at);
    if (period && !later) {
      if (period.ends_at <= at) alerts.push({ kind: 'billing_period', phase: 'grace', severity: 'urgent', count: 1, at: period.grace_ends_at, href: '/?tab=project&settings=plan', keys: [`billing:grace:${period.grace_ends_at}`] });
      else if (Date.parse(period.ends_at) - now <= LIMITS.paidDays * DAY) alerts.push({ kind: 'billing_period', phase: 'paid_ending', severity: 'warning', count: 1, at: period.ends_at, href: '/?tab=project&settings=plan', keys: [`billing:paid:${period.ends_at}`] });
    } else if (!period) {
      const trial = await db.prepare("SELECT ends_at FROM platform_project_entitlements WHERE organization_id=? AND project_id=? AND mode='trial'").get(...args(scope)) as { ends_at: string | null } | undefined;
      if (trial?.ends_at && trial.ends_at > at && Date.parse(trial.ends_at) - now <= LIMITS.trialDays * DAY) alerts.push({ kind: 'billing_period', phase: 'trial_ending', severity: 'warning', count: 1, at: trial.ends_at, href: '/?tab=project&settings=plan', keys: [`billing:trial:${trial.ends_at}`] });
    }
  }
  // Ad plans with a provider error in the last week (start refused, pause unconfirmed, create half done).
  if (await can('connections.manage') && await can('campaign.approve')) {
    const rows = await db.prepare("SELECT id,revision,updated_at FROM platform_ad_plans WHERE organization_id=? AND project_id=? AND last_error IS NOT NULL AND last_error<>'' AND state IN ('created','paused','failed','active') AND updated_at>=? ORDER BY updated_at DESC LIMIT 50")
      .all(...args(scope), iso(now - LIMITS.eventDays * DAY)) as { id: string; revision: number; updated_at: string }[];
    if (rows.length) alerts.push({ kind: 'ad_error', severity: 'warning', count: rows.length, at: rows[0].updated_at, href: '/?tab=campaigns&campaignView=ads', keys: rows.map(row => `ad:${row.id}:${row.revision}`) });
    // Running plans above the spend threshold or the cost-per-install cap; the team decides whether to pause.
    const warnings = await adWarnings(db, scope, now);
    for (const kind of ['ad_overspend', 'ad_cpi'] as const) {
      const list = warnings.filter(item => item.kind === (kind === 'ad_overspend' ? 'overspend' : 'cpi'));
      if (list.length) alerts.push({ kind, severity: 'urgent', count: list.length, at: null, href: '/?tab=campaigns&campaignView=ads', plans: [...new Set(list.map(item => item.name))].slice(0, 5), keys: list.map(item => `${kind}:${item.planId}:${item.day}`) });
    }
    // Sent ad images or videos whose click-through rate is falling: a new image is suggested.
    const tired = await fatiguedCreatives(db, scope, now);
    if (tired.length) alerts.push({ kind: 'ad_fatigue', severity: 'warning', count: tired.length, at: null, href: '/?tab=campaigns&campaignView=ads', plans: [...new Set(tired.map(item => item.planName))].slice(0, 5), keys: tired.map(item => `ad_fatigue:${item.creativeId}:${item.day}`) });
  }
  // People who filled in a Meta lead form and whom nobody has marked as contacted yet. Who they are stays in the leads
  // panel (the same right that reads it); the alert, email and push carry only the count.
  if (await can('connections.manage') && project.productPack === 'standard') {
    let rows: { id: string; lead_at: string }[] = [];
    try { rows = await db.prepare("SELECT id,lead_at FROM platform_ad_leads WHERE organization_id=? AND project_id=? AND state='new' AND lead_at>=? ORDER BY lead_at DESC,id LIMIT 200").all(...args(scope), iso(now - LIMITS.leadDays * DAY)) as typeof rows; } catch { rows = []; }
    if (rows.length) alerts.push({ kind: 'ad_lead', severity: 'urgent', count: rows.length, at: rows[0].lead_at, href: '/?tab=campaigns&campaignView=ads', keys: rows.map(row => `ad_lead:${row.id}`) });
  }
  // New or returning findings from a scheduled site scan (a scan someone starts by hand is looked at right away).
  // Competitor apps that shipped a version, changed their name or moved in rating in the last week.
  if (await can('content.write')) {
    const changes = await recentCompetitorChanges(db, scope, now);
    if (changes.length) alerts.push({ kind: 'competitor_change', severity: 'warning', count: changes.length, at: null, href: '/?tab=mobile&mobileSection=aso', plans: [...new Set(changes.map(item => item.name))].slice(0, 5), keys: changes.map(item => `competitor:${item.appleId}:${item.kind}:${item.day}`) });
  }
  if (await can('content.write')) {
    const rows = await db.prepare("SELECT e.finding_id,MAX(e.at) at FROM platform_seo_finding_events e JOIN platform_seo_findings f ON f.id=e.finding_id JOIN platform_seo_scans s ON s.id=e.scan_id WHERE e.organization_id=? AND e.project_id=? AND e.kind IN ('detected','reopened') AND e.at>=? AND f.state='open' AND s.started_via='schedule' GROUP BY e.finding_id ORDER BY at DESC LIMIT 100")
      .all(...args(scope), iso(now - LIMITS.eventDays * DAY)) as { finding_id: string; at: string }[];
    if (rows.length) alerts.push({ kind: 'seo_findings', severity: 'warning', count: rows.length, at: rows[0].at, href: '/?tab=seo', keys: rows.map(row => `seo:${row.finding_id}:${row.at}`) });
  }
  // Clicks from Google search fell by the fixed rule in the weekly check. Search Console figures stay with connection managers.
  if (await can('connections.manage')) {
    const watch = await db.prepare("SELECT w.clicks,w.previous_clicks,w.current_to,w.checked_at FROM platform_seo_search_watch w JOIN platform_connections c ON c.id=w.connection_id AND c.active=1 WHERE w.organization_id=? AND w.project_id=? AND w.status='ready' AND w.checked_at>=?").get(...args(scope), iso(now - 8 * DAY)) as { clicks: number | null; previous_clicks: number | null; current_to: string; checked_at: string } | undefined;
    if (watch && searchDropped(watch.clicks, watch.previous_clicks)) alerts.push({ kind: 'search_drop', severity: 'warning', count: 1, at: watch.checked_at, href: '/?tab=seo', keys: [`search:${watch.current_to}`], clicks: { current: watch.clicks!, previous: watch.previous_clicks! } });
  }
  // İYS: consents and opt-outs must reach İYS within three business days; shown to those who manage connections or recipients.
  if (await can('connections.manage') || await can('recipients.manage')) {
    const iys = await iysAttention(db, scope, now);
    if (iys?.items.length) alerts.push({ kind: 'iys_deadline', severity: iys.items.some(item => item.state === 'failed' || Date.parse(item.due_at) <= now) ? 'urgent' : 'warning', count: iys.items.length, at: iys.items[0].due_at, href: '/?tab=project&settings=iys', keys: iys.items.map(item => `iys:${item.id}:${item.state}`) });
    if (iys?.stale) alerts.push({ kind: 'iys_sync', severity: 'warning', count: 1, at: iys.pulledAt, href: '/?tab=project&settings=iys', keys: [`iys-sync:${iys.pulledAt || 'never'}`] });
  }
  // The open web: complaints or escalations about the brand found in the last 3 days and not yet looked at.
  if (ryzevoFeature(project.productPack, 'brand') || project.productPack === 'standard') {
    let found: Awaited<ReturnType<typeof recentNegativeMentions>> = []; try { found = await recentNegativeMentions(db, scope, now); } catch { found = []; }
    if (found.length) alerts.push({ kind: 'web_negative', severity: found.some(item => item.level === 'urgent') ? 'urgent' : 'warning', count: found.length, at: found[0].first_seen_at, href: '/?tab=campaigns&campaignView=mentions', keys: found.map(item => `web:${item.id}`) });
  }
  // Expert requests waiting for this project: deliveries to review (approvers), new or returned work (a partner's team).
  if (project?.productPack === 'standard') {
    let waiting: Awaited<ReturnType<typeof expertAttention>> = []; try { waiting = await expertAttention(db, scope, await can('content.write'), await can('campaign.approve')); } catch { waiting = []; }
    if (waiting.length) alerts.push({ kind: 'expert_request', severity: 'warning', count: waiting.length, at: waiting[0].updated_at, href: '/?tab=project&settings=experts', keys: waiting.map(item => `expert:${item.id}:${item.state}:${item.updated_at}`) });
  }
  // Sales assistant: mini analyses opened by contacted companies, due "not now" reminders, LinkedIn/WhatsApp touches
  // without an answer for 5 days, and sales emails paused after bounces or spam reports.
  if (project?.productPack === 'standard' && await can('content.write') && await outreachReady(db)) {
    let sales: Awaited<ReturnType<typeof salesAttention>> | null = null; try { sales = await salesAttention(db, scope, now); } catch { sales = null; }
    const keys = sales ? [...sales.viewed.map(item => `sales:view:${item.prospect_id}:${item.views}`), ...sales.reminders.map(item => `sales:remind:${item.prospect_id}:${item.remind_at}`), ...sales.touches.map(item => `sales:touch:${item.prospect_id}:${item.at}`), ...sales.bookings.map(item => `sales:booking:${item.id}`), ...sales.stale.map(item => `sales:stale:${item.prospect_id}:${item.since}`), ...sales.nextSteps.map(item => `sales:next:${item.prospect_id}:${item.next_step_at}`), ...sales.followUps.map(item => `sales:followup:${item.prospect_id}:${item.next_due_at}`), ...sales.inbound.map(item => `sales:inbound:${item.id}`), ...(sales.paused ? [`sales:paused:${sales.paused.paused_at}`] : [])] : [];
    // Meetings just booked on the team's page: the details go to the visitor by hand, so this has a line of its own.
    const made = sales?.newBookings || [];
    if (made.length) alerts.push({ kind: 'new_booking', severity: Date.parse(made[0].starts_at) - now < DAY ? 'urgent' : 'warning', count: made.length, at: made[0].starts_at, href: BOOKING_CARD, keys: made.map(item => `sales:booked:${item.id}`) });
    if (sales && keys.length) alerts.push({ kind: 'sales_follow_up', severity: sales.paused ? 'urgent' : 'warning', count: keys.length, at: sales.viewed[0]?.last_viewed_at || sales.paused?.paused_at || null, href: '/?tab=campaigns&campaignView=prospects', keys, sales: { viewed: sales.viewed.length, reminders: sales.reminders.length, touches: sales.touches.length, bookings: sales.bookings.length, stale: sales.stale.length, nextSteps: sales.nextSteps.length, followUps: sales.followUps.length, inbound: sales.inbound.length, paused: Boolean(sales.paused) } });
  }
  // Competitor websites that changed in the last week (title, headings, new pages, pricing).
  if (await can('content.write')) {
    let changes: Awaited<ReturnType<typeof recentCompetitorSiteChanges>> = []; try { changes = await recentCompetitorSiteChanges(db, scope, now); } catch { changes = []; }
    if (changes.length) alerts.push({ kind: 'competitor_site', severity: 'warning', count: changes.length, at: changes[0].detected_at, href: '/?tab=project&settings=brand', plans: [...new Set(changes.map(item => item.name))].slice(0, 5), keys: changes.map(item => `competitor-site:${item.id}`) });
  }
  // The Monday pack's drafts for this week that nobody has read and saved yet.
  if (await can('content.write') && project.productPack === 'standard') {
    const week = coachWeekKey(new Date(now), project.timezone);
    let ready = 0; try { ready = (await new ProjectMarketingStore(db, { ...scope, subject: scope.subject }).history()).filter(item => item.starter && item.coachWeek === week).length; } catch { ready = 0; }
    if (ready) alerts.push({ kind: 'weekly_pack', severity: 'warning', count: ready, at: null, href: '/?tab=library', keys: [`weekly:${week}`] });
  }
  // Scheduled jobs (posts, İYS uploads, syncs, alert emails) have not completed a round lately. Only a worker that
  // has run before counts, so a setup without one shows nothing; the server operator restarts it.
  if (await can('connections.manage')) {
    let worker: { first_observed_at: string; last_success_at: string | null } | undefined;
    try { worker = await db.prepare("SELECT first_observed_at,last_success_at FROM platform_worker_observations WHERE component='platform-worker'").get() as typeof worker; } catch { worker = undefined; }
    const last = worker ? Date.parse(worker.last_success_at || worker.first_observed_at) : NaN;
    if (Number.isFinite(last) && now - last > LIMITS.workerStaleMinutes * 60000) alerts.push({ kind: 'worker_stale', severity: now - last > LIMITS.workerUrgentHours * HOUR ? 'urgent' : 'warning', count: 1, at: worker!.last_success_at, href: '/?tab=project&settings=golive', keys: [`worker:${worker!.last_success_at || 'never'}`] });
  }
  // Invitations to other projects belong to the person, not this project; they are accepted in the portfolio.
  const invites = await receivedInvites(db, scope.subject);
  if (invites.length) alerts.push({ kind: 'invite_pending', severity: 'warning', count: invites.length, at: [...invites].sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))[0].expiresAt, href: '/portfolio', keys: invites.map(item => `invite:${item.id}`) });
  return alerts.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'urgent' ? -1 : 1));
}

// Plain text with counts and links only: no message text, contact, account or plan name.
export function alertMessage(alerts: TeamAlert[], lang: Lang, project: { name: string; timezone: string }, origin: string): Pick<DigestMail, 'subject' | 'text'> {
  const tr = lang === 'tr', locale = tr ? 'tr-TR' : 'en-GB', n = (value: number) => value.toLocaleString(locale);
  const time = (value: string | null) => value ? new Date(value).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: project.timezone }) : '';
  const line = (alert: TeamAlert) => {
    switch (alert.kind) {
      case 'inbox_window': return tr ? `${n(alert.count)} mesajın 24 saatlik cevap penceresi kapanmak üzere (${alert.count > 1 ? 'ilk kapanış' : 'kapanış'}: ${time(alert.at)}). Pencere kapanınca bu kanaldan cevap gönderilemez.` : `The 24-hour reply window of ${n(alert.count)} message(s) is about to close (${alert.count > 1 ? 'first closes' : 'closes'} ${time(alert.at)}). After it closes, no reply can be sent on that channel.`;
      case 'inbox_negative': return tr ? `Gelen kutusunda cevap bekleyen ${n(alert.count)} yorum veya mesaj şikâyet ya da hukuki ifade içeriyor (son 3 gün). Önce bunlara bakın.` : `${n(alert.count)} unanswered comment(s) or message(s) contain a complaint or legal wording (last 3 days). Look at these first.`;
      case 'publication_failed': return tr ? `${n(alert.count)} gerçek yayın reddedildi, durduruldu veya sonucu belirsiz. Tekrar yayınlamadan önce sosyal hesabı kontrol edin.` : `${n(alert.count)} live post(s) were rejected, stopped or have an unknown outcome. Check the social account before publishing again.`;
      case 'connection_expiring': return tr ? `${n(alert.count)} sosyal hesap bağlantısının izni bitti veya 7 gün içinde bitiyor (${alert.count > 1 ? 'ilk bitiş' : 'bitiş'}: ${time(alert.at)}). Planlı yayınların gitmesi için yeniden bağlanın.` : `${n(alert.count)} social account grant(s) ended or end within 7 days (${alert.count > 1 ? 'first ends' : 'ends'} ${time(alert.at)}). Reconnect so scheduled posts can go out.`;
      case 'billing_period': return alert.phase === 'grace' ? (tr ? `Ücretli dönem bitti; ek süre ${time(alert.at)} tarihinde sona eriyor. Sonra yeni üretim durur, kayıtlar korunur.` : `The paid period has ended; the grace period ends at ${time(alert.at)}. After that, new work stops and records are kept.`)
        : alert.phase === 'trial_ending' ? (tr ? `Deneme süresi ${time(alert.at)} tarihinde bitiyor.` : `The trial ends at ${time(alert.at)}.`)
        : (tr ? `Ücretli dönem ${time(alert.at)} tarihinde bitiyor. Yenileme otomatik değildir.` : `The paid period ends at ${time(alert.at)}. Renewal is not automatic.`);
      case 'ad_lead': return tr ? `Meta form reklamından gelen ${n(alert.count)} kişi aranmayı bekliyor (son: ${time(alert.at)}). Kişi bilgileri yalnız Ryzevo’daki form kayıtlarında.` : `${n(alert.count)} people from your Meta lead form are waiting for a call (latest: ${time(alert.at)}). Their details are only in the lead list in Ryzevo.`;
      case 'ad_error': return tr ? `${n(alert.count)} reklam planında sağlayıcı hatası var. Harcamanın durumunu reklam hesabından kontrol edin.` : `${n(alert.count)} ad plan(s) have a provider error. Check the spend status in the ad account.`;
      case 'iys_deadline': return tr ? `${n(alert.count)} izin veya ret kaydının İYS bildirim süresi doluyor ya da gönderilemedi (ilk son tarih: ${time(alert.at)}).` : `${n(alert.count)} consent or opt-out record(s) are close to their IYS deadline or could not be sent (first deadline: ${time(alert.at)}).`;
      case 'iys_sync': return tr ? 'İYS değişiklikleri 6 saattir okunamadı; okunana kadar durumu eski alıcılara canlı gönderim yapılmaz.' : 'IYS changes have not been read for 6 hours; until they are, live messages skip recipients with an old status.';
      case 'ad_overspend': return tr ? `${n(alert.count)} yayındaki reklam planı harcama eşiğini aştı. Duraklatmayı değerlendirin; otomatik duraklatma açık değilse Ryzevo kendiliğinden duraklatmaz.` : `${n(alert.count)} running ad plan(s) are above the spend threshold. Consider pausing; unless automatic pause is on, Ryzevo never pauses on its own.`;
      case 'competitor_change': return tr ? `Rakip uygulamalarda ${n(alert.count)} değişiklik var (sürüm, ad veya puan).` : `Competitor apps show ${n(alert.count)} change(s) (version, name or rating).`;
      case 'ad_fatigue': return tr ? `${n(alert.count)} reklam görselinin tıklanma oranı son günlerde belirgin düştü. Yeni bir görsel eklemeyi değerlendirin.` : `The click-through rate of ${n(alert.count)} ad image(s) fell clearly in recent days. Consider adding a new image.`;
      case 'ad_cpi': return tr ? `${n(alert.count)} yayındaki reklam planında son 7 günün yükleme başına maliyeti sınırın üstünde. Duraklatmayı değerlendirin.` : `${n(alert.count)} running ad plan(s) cost more per install than the cap over the last 7 days. Consider pausing.`;
      case 'web_negative': return tr ? `İnternette markanız hakkında ${n(alert.count)} olumsuz haber veya yazı bulundu (son 3 gün). Kontrol edin.` : `${n(alert.count)} negative news item(s) or post(s) about your brand were found on the web (last 3 days). Take a look.`;
      case 'sales_follow_up': return tr ? `Satış asistanında sizi bekleyen ${n(alert.count)} iş var (açılan mini analiz, yaklaşan randevu, hatırlatma veya takip zamanı gelen temas${alert.sales?.paused ? '; satış e-postaları durduruldu' : ''}).` : `${n(alert.count)} sales assistant item(s) are waiting for you (an opened mini analysis, an upcoming booking, a reminder or a touch due for follow-up${alert.sales?.paused ? '; sales emails are paused' : ''}).`;
      case 'new_booking': return tr ? `${n(alert.count)} yeni randevu alındı (${alert.count > 1 ? 'ilki' : 'zamanı'}: ${time(alert.at)}). Randevu bilgilerini kişiye e-postayla siz gönderin; kim olduğu yalnız Ryzevo’daki randevu listesinde.` : `${n(alert.count)} new booking(s) (${alert.count > 1 ? 'the first is on' : 'time:'} ${time(alert.at)}). Email the person the details yourself; who booked is only in the booking list in Ryzevo.`;
      case 'expert_request': return tr ? `Uzman taleplerinde sizi bekleyen ${n(alert.count)} iş var (yeni talep, düzeltme veya onay bekleyen teslim).` : `${n(alert.count)} expert request item(s) are waiting for you (a new request, a change request or a delivery to review).`;
      case 'competitor_site': return tr ? `Rakip sitelerinde ${n(alert.count)} değişiklik var (başlık, yeni sayfa veya fiyat).` : `Competitor websites show ${n(alert.count)} change(s) (title, new pages or pricing).`;
      case 'weekly_pack': return tr ? `Koç bu haftanın ${n(alert.count)} taslağını hazırladı. Okuyup düzenleyin ve onaylayın; hiçbiri kendiliğinden yayınlanmaz.` : `The coach prepared ${n(alert.count)} draft(s) for this week. Read, edit and approve them; none is published on its own.`;
      case 'worker_stale': return tr ? `Zamanlanmış işler ${alert.at ? `${time(alert.at)} tarihinden beri` : 'bir süredir'} çalışmıyor. Planlı yayınlar, İYS bildirimleri ve eşitlemeler bekliyor; sunucu yöneticisine haber verin.` : `Scheduled jobs have not run ${alert.at ? `since ${time(alert.at)}` : 'for a while'}. Scheduled posts, IYS uploads and syncs are waiting; tell the server operator.`;
      case 'invite_pending': return tr ? `${n(alert.count)} proje daveti kabulünüzü bekliyor (ilk bitiş: ${time(alert.at)}).` : `${n(alert.count)} project invitation(s) are waiting for you (first expires ${time(alert.at)}).`;
      case 'seo_findings': return tr ? `Planlı site taramasında ${n(alert.count)} yeni veya yeniden görülen SEO bulgusu var.` : `The scheduled site scan found ${n(alert.count)} new or returning SEO finding(s).`;
      case 'search_drop': return tr ? `Google aramadan gelen tıklamalar son 7 günde önceki haftaya göre düştü (${n(alert.clicks?.previous || 0)} → ${n(alert.clicks?.current || 0)}).` : `Clicks from Google search fell in the last 7 days compared with the week before (${n(alert.clicks?.previous || 0)} → ${n(alert.clicks?.current || 0)}).`;
    }
  };
  const lines = [tr ? `${project.name} · dikkat gerekenler` : `${project.name} · needs attention`, ''];
  for (const alert of alerts) lines.push(`- ${line(alert)}`, `  ${origin}${alert.href}`);
  lines.push('', tr ? 'Bu e-postayı, Ryzevo genel bakışındaki “Dikkat gerekenler” uyarılarına abone olduğunuz için aldınız. Aboneliği aynı karttan kapatabilirsiniz. Müşterilere hiçbir şey gönderilmedi.' : 'You receive this email because you subscribed to “Needs attention” alerts on the Ryzevo overview. You can turn them off from the same card. Nothing was sent to customers.');
  const total = alerts.reduce((sum, alert) => sum + alert.count, 0);
  return { subject: tr ? `Ryzevo · ${project.name} · dikkat gereken ${n(total)} konu` : `Ryzevo · ${project.name} · ${n(total)} item(s) need attention`, text: lines.join('\n').slice(0, 20000) };
}

export class TeamAlerts {
  private repo: PlatformRepository;
  constructor(private db: Db, private scope: MarketingScope) { this.repo = new PlatformRepository(db); }
  private async authorize() {
    if (!await this.repo.can(this.scope.subject, ...args(this.scope), 'read') || !ryzevoFeature((await this.repo.workspace(this.scope.subject, ...args(this.scope)))?.project.productPack, 'alerts')) throw new MarketingStoreError('Uyarılar için standart proje erişimi gerekli.', 403);
  }
  private async email() { return (await this.db.prepare('SELECT email FROM platform_account_emails WHERE user_id=?').get(this.scope.subject) as { email: string } | undefined)?.email || null; }
  private async subscription() { return await this.db.prepare('SELECT language,weekly FROM platform_alert_subscriptions WHERE user_id=? AND organization_id=? AND project_id=?').get(this.scope.subject, ...args(this.scope)) as { language: Lang; weekly: number } | undefined; }
  private async audit(operation: string) { await this.db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)').run(this.scope.subject, ...args(this.scope), operation, new Date().toISOString()); }
  async read(): Promise<TeamAlertsView> {
    await this.authorize(); const subscription = await this.subscription();
    return { alerts: await teamAlerts(this.db, this.scope), timezone: (await this.repo.workspace(this.scope.subject, ...args(this.scope)))!.project.timezone,
      email: { enabled: Boolean(alertEmailConfiguration()), subscribed: Boolean(subscription), language: subscription?.language || null, hasVerifiedEmail: Boolean(await this.email()), weekly: Boolean(subscription?.weekly) }, push: { enabled: Boolean(webPushConfiguration()) } };
  }
  // Opting in marks what is already open as seen, so the first email is about something new.
  async subscribe(raw: Record<string, unknown>) {
    await this.authorize(); const language = raw.language === 'en' ? 'en' : raw.language === 'tr' ? 'tr' : null;
    if (!language || Object.keys(raw).some(key => !['action', 'language'].includes(key))) throw new MarketingStoreError('Geçersiz uyarı ayarı.');
    if (!await this.email()) throw new MarketingStoreError('Uyarıları e-postayla almak için önce hesap e-postanızı doğrulayın.', 409);
    await this.db.transaction(async () => {
      await this.authorize(); const now = new Date().toISOString(), fresh = !await this.subscription();
      await this.db.prepare('INSERT INTO platform_alert_subscriptions(user_id,organization_id,project_id,language,created_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id,organization_id,project_id) DO UPDATE SET language=excluded.language').run(this.scope.subject, ...args(this.scope), language, now);
      if (fresh) { const seen = this.db.prepare('INSERT OR IGNORE INTO platform_alert_notices(user_id,organization_id,project_id,alert_key,notified_at) VALUES(?,?,?,?,?)'); for (const key of (await teamAlerts(this.db, this.scope)).flatMap(item => item.keys)) await seen.run(this.scope.subject, ...args(this.scope), key, now); }
      await this.audit('alerts.subscribe');
    });
    return await this.read();
  }
  // The weekly summary rides on the alert email subscription.
  async setWeekly(raw: Record<string, unknown>) {
    await this.authorize(); if (typeof raw.enabled !== 'boolean') throw new MarketingStoreError('Geçersiz uyarı ayarı.');
    if (!await this.subscription()) throw new MarketingStoreError('Haftalık özet için önce e-posta uyarılarını açın.', 409);
    await this.db.prepare('UPDATE platform_alert_subscriptions SET weekly=? WHERE user_id=? AND organization_id=? AND project_id=?').run(raw.enabled ? 1 : 0, this.scope.subject, ...args(this.scope)); await this.audit(raw.enabled ? 'alerts.weekly.on' : 'alerts.weekly.off');
    return await this.read();
  }
  async unsubscribe() {
    await this.authorize();
    await this.db.transaction(async () => { await this.db.prepare('DELETE FROM platform_alert_subscriptions WHERE user_id=? AND organization_id=? AND project_id=?').run(this.scope.subject, ...args(this.scope)); await this.audit('alerts.unsubscribe'); });
    return await this.read();
  }
}

// Worker step: looks at one subscriber per tick (least recently checked first). An email goes only for records the
// member has not been told about, at most once every three hours and six times a day. It is marked submitted before the
// provider call and never retried; the records it covered are not mailed again.
export async function deliverNextAlertEmail(db: Db, deliver: DigestDelivery = deliverCoachDigest, configuration = alertEmailConfiguration(), now = Date.now()) {
  if (!configuration) return false;
  const claimed = await db.transaction(async () => {
    const at = new Date(now).toISOString();
    const row = await db.prepare('SELECT user_id,organization_id,project_id,language FROM platform_alert_subscriptions WHERE checked_at IS NULL OR checked_at<=? ORDER BY checked_at IS NOT NULL,checked_at,user_id LIMIT 1').get(new Date(now - 10 * 60000).toISOString()) as { user_id: string; organization_id: string; project_id: string; language: Lang } | undefined;
    if (!row) return null;
    await db.prepare('UPDATE platform_alert_subscriptions SET checked_at=? WHERE user_id=? AND organization_id=? AND project_id=?').run(at, row.user_id, row.organization_id, row.project_id);
    const scope = { subject: row.user_id, organizationId: row.organization_id, projectId: row.project_id };
    const repo = new PlatformRepository(db), workspace = await repo.can(row.user_id, row.organization_id, row.project_id, 'read') ? await repo.workspace(row.user_id, row.organization_id, row.project_id) : null;
    const email = (await db.prepare('SELECT email FROM platform_account_emails WHERE user_id=?').get(row.user_id) as { email: string } | undefined)?.email;
    if (!workspace || !ryzevoFeature(workspace.project.productPack, 'alerts') || !email) return null;
    const recent = await db.prepare("SELECT MAX(created_at) AS last,SUM(CASE WHEN created_at>=? THEN 1 ELSE 0 END) AS today FROM platform_alert_deliveries WHERE user_id=? AND organization_id=? AND project_id=?").get(new Date(now - DAY).toISOString(), row.user_id, row.organization_id, row.project_id) as { last: string | null; today: number | null };
    // A person who left a form is called within minutes, so a new lead shortens the wait to 15 minutes (12 emails a day).
    let lead = false;
    if (recent.last && now - Date.parse(recent.last) < LIMITS.emailGapHours * HOUR || (recent.today || 0) >= LIMITS.emailsPerDay) {
      try { lead = Boolean(recent.last && await db.prepare("SELECT 1 FROM platform_ad_leads WHERE organization_id=? AND project_id=? AND state='new' AND fetched_at>? LIMIT 1").get(row.organization_id, row.project_id, recent.last)); } catch { lead = false; }
      if (!lead || now - Date.parse(recent.last!) < LIMITS.leadEmailGapMinutes * 60000 || (recent.today || 0) >= LIMITS.leadEmailsPerDay) return null;
    }
    const alerts = await teamAlerts(db, scope, now), seen = db.prepare('SELECT 1 FROM platform_alert_notices WHERE user_id=? AND organization_id=? AND project_id=? AND alert_key=?');
    const fresh = await filterSeries(alerts.flatMap(item => item.keys), async key => !await seen.get(row.user_id, row.organization_id, row.project_id, key));
    if (!fresh.length) return null;
    const id = `alert_${randomUUID()}`, mark = db.prepare('INSERT OR IGNORE INTO platform_alert_notices(user_id,organization_id,project_id,alert_key,notified_at) VALUES(?,?,?,?,?)');
    for (const key of alerts.flatMap(item => item.keys)) await mark.run(row.user_id, row.organization_id, row.project_id, key, at);
    await db.prepare("INSERT INTO platform_alert_deliveries(id,organization_id,project_id,user_id,state,alert_count,created_at,updated_at) VALUES(?,?,?,?,'submitted',?,?,?)").run(id, row.organization_id, row.project_id, row.user_id, alerts.reduce((sum, item) => sum + item.count, 0), at, at);
    // Notices of records that are no longer open are forgotten after 30 days; open ones stay, so they are not mailed again.
    const open = new Set(alerts.flatMap(item => item.keys)), forget = db.prepare('DELETE FROM platform_alert_notices WHERE user_id=? AND organization_id=? AND project_id=? AND alert_key=?');
    for (const old of await db.prepare('SELECT alert_key FROM platform_alert_notices WHERE user_id=? AND organization_id=? AND project_id=? AND notified_at<? LIMIT 500').all(row.user_id, row.organization_id, row.project_id, new Date(now - 30 * DAY).toISOString()) as { alert_key: string }[]) if (!open.has(old.alert_key)) await forget.run(row.user_id, row.organization_id, row.project_id, old.alert_key);
    return { id, mail: { to: email, ...alertMessage(alerts, row.language, workspace.project, configuration.origin) } };
  });
  if (!claimed) return false;
  let state: 'sent' | 'uncertain' = 'sent';
  try { await deliver(claimed.mail, configuration); } catch { state = 'uncertain'; }
  await db.prepare('UPDATE platform_alert_deliveries SET state=?,updated_at=? WHERE id=?').run(state, new Date().toISOString(), claimed.id);
  return true;
}
