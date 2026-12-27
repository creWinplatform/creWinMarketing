import type { Db } from '../db/client';
import 'server-only';
import { createHmac, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { PlatformRepository } from './repository';
import { ryzevoFeature } from './ryzevo-features';
import { MarketingStoreError, type MarketingScope } from './marketing-store';
import { decryptCredentials, encryptCredentials } from './credential-envelope';
import { emailAddress, emailIdentity, maskEmail } from './email-safety';
import { IysClient, IysError, fetchTransport, type IysCredentials, type IysTransport } from './iys-client';
import { inTurkiye } from './country-code';
import { IYS_CHANNELS, IYS_LIMITS as LIMITS, IYS_SOURCES, iysDate, iysDueAt, iysEnabled, type IysAnyChannel, type IysChannel, type IysGateReason, type IysRecipientType, type IysScope, type IysSource, type IysStatus, type IysView, type OutreachIysState } from './iys-types';

type Scope = { organizationId: string; projectId: string };
type Settings = { organization_id: string; project_id: string; scope: 'tr' | 'none' | null; declared_by: string | null; declared_at: string | null; connection_id: string | null; pull_state: 'idle' | 'ok' | 'failed'; pull_error: string | null; pulled_at: string | null; pull_cursor: string | null; next_pull_at: string | null; lease_until: string | null; merchant_exemption: number; merchant_by: string | null; merchant_at: string | null };
type Outbox = { id: string; organization_id: string; project_id: string; channel: IysAnyChannel; recipient_key: string; encrypted_recipient: string | null; status: IysStatus; source: string; consent_date: string; due_at: string; state: 'queued' | 'sent' | 'failed'; attempts: number; last_error: string | null; created_at: string; recipient_type: IysRecipientType };
const HOUR = 3600000;
const args = (scope: Scope) => [scope.organizationId, scope.projectId] as const;
const E164 = /^\+[1-9]\d{7,14}$/;
const settings = async (db: Db, scope: Scope) => await db.prepare('SELECT * FROM platform_iys_settings WHERE organization_id=? AND project_id=?').get(...args(scope)) as Settings | undefined;
const audit = async (db: Db, actor: string, scope: Scope, operation: string) => await db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)').run(actor, ...args(scope), operation, new Date().toISOString());
const maskPhone = (phone: string) => `${phone.slice(0, 3)}•••${phone.slice(-2)}`;
// The same keys the email and WhatsApp stores use, so a status reached through İYS applies to the right recipient.
export const iysEmailKey = (scope: Scope, key: string, email: string) => emailIdentity(scope, key, 'email', [email]);
export const iysPhoneKey = (scope: Scope, key: string, phone: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(`whatsapp:${scope.organizationId}:${scope.projectId}:${phone}`).digest('hex');
const normalize = (channel: IysAnyChannel, value: string) => channel === 'EPOSTA' ? emailAddress(value.trim().toLowerCase()) : (() => { const compact = value.replace(/[\s().-]/g, '').replace(/^00/, '+'); return E164.test(compact) ? compact : null; })();
const recipientKey = (scope: Scope, key: string, channel: IysAnyChannel, value: string) => channel === 'EPOSTA' ? iysEmailKey(scope, key, value) : iysPhoneKey(scope, key, value);
const connection = async (db: Db, scope: Scope) => {
  const row = await settings(db, scope); if (!row?.connection_id) return null;
  return await db.prepare("SELECT id,encrypted_credentials,updated_at FROM platform_connections WHERE id=? AND organization_id=? AND project_id=? AND provider='iys' AND active=1").get(row.connection_id, ...args(scope)) as { id: string; encrypted_credentials: string; updated_at: string } | undefined || null;
};
// A recipient the team marked as a merchant, counted only while the project's exemption is on.
const merchant = async (db: Db, scope: Scope, channel: IysAnyChannel, id: string) => (await settings(db, scope))?.merchant_exemption
  ? await db.prepare('SELECT checked_at FROM platform_iys_merchants WHERE organization_id=? AND project_id=? AND channel=? AND recipient_key=?').get(...args(scope), channel, id) as { checked_at: string | null } | undefined : undefined;
const credentials = async (db: Db, scope: Scope, key: string) => { const row = await connection(db, scope); return row ? decryptCredentials<IysCredentials>(row.encrypted_credentials, key, ...args(scope), row.id) : null; };
// Stores what İYS reported (or accepted) for one recipient and channel. An ONAY counts only for the kind of recipient the
// project treats the address as: a merchant's registration is no consent of an individual, nor the other way round. A
// rejection counts for both.
async function remember(db: Db, scope: Scope, key: string, channel: IysAnyChannel, recipient: string, status: IysStatus, origin: 'query' | 'pull' | 'upload', consentDate: string | null, source: string | null, type: IysRecipientType) {
  const id = recipientKey(scope, key, channel, recipient), now = new Date().toISOString();
  if (status === 'ONAY' && type !== (await merchant(db, scope, channel, id) ? 'TACIR' : 'BIREYSEL')) return;
  await db.prepare(`INSERT INTO platform_iys_recipients VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(organization_id,project_id,channel,recipient_key) DO UPDATE SET encrypted_recipient=excluded.encrypted_recipient,status=excluded.status,
    consent_date=excluded.consent_date,source=excluded.source,origin=excluded.origin,checked_at=excluded.checked_at`).run(...args(scope), channel, id, encryptCredentials({ recipient }, key, ...args(scope), `iys-recipient:${channel}:${id}`), status, consentDate, source, origin, now);
}
// Asks İYS about one merchant and, with `register`, puts an address İYS has no record of in the register: that must
// happen before the first message, although no consent is needed (Regulation Art. 6/6). Only after İYS itself said
// "no record", and never for an address that opted out here.
async function checkMerchant(db: Db, scope: Scope, key: string, client: IysClient, channel: IysChannel, value: string, register: boolean): Promise<{ status: IysStatus | null; registered: boolean }> {
  const id = recipientKey(scope, key, channel, value), found = await client.status(value, channel, 'TACIR');
  await db.prepare('UPDATE platform_iys_merchants SET checked_at=? WHERE organization_id=? AND project_id=? AND channel=? AND recipient_key=?').run(new Date().toISOString(), ...args(scope), channel, id);
  if (found) { await remember(db, scope, key, channel, value, found.status, 'query', found.consentDate, found.source, 'TACIR'); return { status: found.status, registered: false }; }
  const local = async () => (await db.prepare('SELECT status FROM platform_iys_recipients WHERE organization_id=? AND project_id=? AND channel=? AND recipient_key=?').get(...args(scope), channel, id) as { status: IysStatus } | undefined)?.status;
  await db.prepare("DELETE FROM platform_iys_recipients WHERE organization_id=? AND project_id=? AND channel=? AND recipient_key=? AND status='ONAY'").run(...args(scope), channel, id);
  if (await local() === 'RET') return { status: 'RET', registered: false };
  if (!register) return { status: null, registered: false };
  // No source and no date: İYS asks for them only when a consent was given, and here none was.
  await client.addConsent({ recipient: value, type: channel, status: 'ONAY', recipientType: 'TACIR' });
  await audit(db, 'iys', scope, 'iys.merchant.register');
  // An opt-out that arrived in the meantime stays; its report to İYS is already queued.
  if (await local() === 'RET') return { status: 'RET', registered: true };
  await remember(db, scope, key, channel, value, 'ONAY', 'upload', null, null, 'TACIR');
  return { status: 'ONAY', registered: true };
}

export const iysScope = async (db: Db, scope: Scope): Promise<IysScope> => !iysEnabled() ? 'none' : (await settings(db, scope))?.scope || null;
// What a live send must respect. Null: no İYS duty (declared "no") or the recipient's consent is confirmed and fresh.
export async function iysGate(db: Db, scope: Scope, channel: IysChannel, key: string): Promise<IysGateReason | null> {
  if (!iysEnabled()) return null;
  const row = await settings(db, scope);
  if (!row?.scope) return 'iys_scope_missing';
  if (row.scope === 'none') return null;
  if (!await connection(db, scope)) return 'iys_not_connected';
  const status = await db.prepare('SELECT status,checked_at FROM platform_iys_recipients WHERE organization_id=? AND project_id=? AND channel=? AND recipient_key=?').get(...args(scope), channel, key) as { status: IysStatus; checked_at: string } | undefined;
  if (status?.status === 'RET') return 'iys_rejected';
  // A status is current when it was checked in the last 24 hours, or İYS's change feed was read successfully since.
  const recent = (at: string | null | undefined) => Boolean(at) && Date.now() - Date.parse(at!) < LIMITS.freshHours * HOUR;
  const feed = row.pull_state === 'ok' && recent(row.pulled_at);
  // A merchant needs no consent, but must be in İYS's register and not have rejected there: checked once, and current
  // like any status.
  const trader = await merchant(db, scope, channel, key);
  if (trader) return !trader.checked_at || !recent(trader.checked_at) && !recent(status?.checked_at) && !feed ? 'iys_stale' : status ? null : 'iys_unregistered';
  if (!status) return 'iys_no_consent';
  return recent(status.checked_at) || feed ? null : 'iys_stale';
}
// Commercial phone calls (İYS channel ARAMA; used only by the voice gate in voice-calls.ts). Stricter than iysGate: a
// call needs İYS switched on, a "Turkey" declaration, a connection and a fresh ONAY for the number. No duty is ever
// assumed. ARAMA consents come from the booking form (queued for İYS, schema 87) and from İYS's own register (query, change feed).
export async function iysCallGate(db: Db, scope: Scope, key: string, phone: string): Promise<IysGateReason | 'iys_off' | null> {
  if (!iysEnabled()) return 'iys_off';
  const row = await settings(db, scope);
  if (row?.scope !== 'tr') return 'iys_scope_missing';
  if (!await connection(db, scope)) return 'iys_not_connected';
  const status = await db.prepare("SELECT status,checked_at FROM platform_iys_recipients WHERE organization_id=? AND project_id=? AND channel='ARAMA' AND recipient_key=?").get(...args(scope), iysPhoneKey(scope, key, phone)) as { status: IysStatus; checked_at: string } | undefined;
  if (!status) return 'iys_no_consent';
  if (status.status === 'RET') return 'iys_rejected';
  const feed = row.pull_state === 'ok' && Boolean(row.pulled_at) && Date.now() - Date.parse(row.pulled_at!) < LIMITS.freshHours * HOUR;
  return Date.now() - Date.parse(status.checked_at) < LIMITS.freshHours * HOUR || feed ? null : 'iys_stale';
}
// Before a live send is queued: the project must have declared, and a "Turkey" project must be connected.
export async function iysSendBlock(db: Db, scope: Scope) {
  if (!iysEnabled()) return null;
  const row = await settings(db, scope);
  if (!row?.scope) return 'Canlı gönderimden önce İYS beyanını yapın: Proje ayarları → Gönderim izinleri (İYS).';
  if (row.scope === 'tr' && !await connection(db, scope)) return 'Türkiye’deki alıcılara gönderim için İYS bağlantısı gerekli: Proje ayarları → Gönderim izinleri (İYS).';
  return null;
}
// Queues a consent (ONAY) or an opt-out (RET) for İYS. Only for projects that declared Turkey. A consent older than three
// business days cannot be reported any more: it is not queued (İYS should already hold it; query its status instead).
export async function queueIysConsent(db: Db, scope: Scope, key: string, input: { channel: IysAnyChannel; recipient: string | null; recipientKey?: string; status: IysStatus; source: IysSource | null; consentDate: string; actor: string }) {
  if (!iysEnabled()) return 'not_required' as const;
  const row = await settings(db, scope);
  if (row?.scope !== 'tr') return 'not_required' as const;
  const value = input.recipient ? normalize(input.channel, input.recipient) : null, id = value ? recipientKey(scope, key, input.channel, value) : input.recipientKey;
  if (!id) return 'invalid' as const;
  const now = new Date(), due = input.status === 'ONAY' ? iysDueAt(input.consentDate) : iysDueAt(now);
  if (input.status === 'ONAY' && Date.parse(due) < now.getTime()) return 'too_old' as const;
  if ((await db.prepare("SELECT COUNT(*) n FROM platform_iys_outbox WHERE organization_id=? AND project_id=? AND state='queued'").get(...args(scope)) as { n: number }).n >= LIMITS.outbox) throw new MarketingStoreError('İYS kuyruk sınırına ulaşıldı.', 429);
  // The latest decision for a recipient replaces a queued one that has not been sent yet.
  await db.prepare("DELETE FROM platform_iys_outbox WHERE organization_id=? AND project_id=? AND channel=? AND recipient_key=? AND state='queued'").run(...args(scope), input.channel, id);
  const outbox = `iys_${randomUUID()}`, type: IysRecipientType = await merchant(db, scope, input.channel, id) ? 'TACIR' : 'BIREYSEL';
  // Without the address (for example an unsubscribe whose record is gone) the item waits for a person to report it.
  await db.prepare('INSERT INTO platform_iys_outbox(id,organization_id,project_id,channel,recipient_key,encrypted_recipient,masked,status,source,consent_date,due_at,state,attempts,last_error,created_by,created_at,updated_at,recipient_type) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)')
    .run(outbox, ...args(scope), input.channel, id, value ? encryptCredentials({ recipient: value }, key, ...args(scope), `iys-outbox:${outbox}`) : null, value ? input.channel === 'EPOSTA' ? maskEmail(value) : maskPhone(value) : '—',
      input.status, input.source && (IYS_SOURCES as readonly string[]).includes(input.source) ? input.source : 'HS_WEB', new Date(input.consentDate).toISOString(), due,
      value ? 'queued' : 'failed', value ? null : 'Alıcı adresi bulunamadı; bu kaydı İYS’ye elle bildirin.', input.actor, now.toISOString(), now.toISOString(), type);
  // An opt-out stops sending at once; İYS is told within the deadline.
  if (input.status === 'RET' && value) await remember(db, scope, key, input.channel, value, 'RET', 'upload', new Date(input.consentDate).toISOString(), null, type);
  return 'queued' as const;
}

export class ProjectIys {
  private repo: PlatformRepository;
  constructor(private db: Db, private scope: MarketingScope, private key: string, private transport: IysTransport = fetchTransport) { this.repo = new PlatformRepository(db); }
  private async project() { return (await this.repo.workspace(this.scope.subject, ...args(this.scope)))?.project; }
  private async can(permission: 'read' | 'connections.manage' | 'recipients.manage') { return await this.repo.can(this.scope.subject, ...args(this.scope), permission); }
  private async authorize(manage = false) {
    if (!iysEnabled()) throw new MarketingStoreError('İYS şu an kapalı.', 404);
    if (!await this.can('read') || !ryzevoFeature((await this.project())?.productPack, 'iys') || manage && !await this.can('connections.manage')) throw new MarketingStoreError('İYS ayarlarına erişim reddedildi.', 403);
  }
  private async ensure(now = new Date().toISOString()) { await this.db.prepare("INSERT OR IGNORE INTO platform_iys_settings(organization_id,project_id,pull_state,updated_at) VALUES(?,?,'idle',?)").run(...args(this.scope), now); }
  async view(): Promise<IysView> {
    await this.authorize(); const row = await settings(this.db, this.scope), live = await connection(this.db, this.scope), canManage = await this.can('connections.manage');
    const value = live && canManage ? decryptCredentials<IysCredentials>(live.encrypted_credentials, this.key, ...args(this.scope), live.id) : null;
    const counts = async (state: string, extra = '') => (await this.db.prepare(`SELECT COUNT(*) n FROM platform_iys_outbox WHERE organization_id=? AND project_id=? AND state=?${extra}`).get(...args(this.scope), state) as { n: number }).n;
    const now = new Date().toISOString(), next = await this.db.prepare("SELECT MIN(due_at) at FROM platform_iys_outbox WHERE organization_id=? AND project_id=? AND state='queued'").get(...args(this.scope)) as { at: string | null };
    const statuses = { EPOSTA: { ONAY: 0, RET: 0 }, MESAJ: { ONAY: 0, RET: 0 } };
    for (const item of await this.db.prepare('SELECT channel,status,COUNT(*) n FROM platform_iys_recipients WHERE organization_id=? AND project_id=? GROUP BY channel,status').all(...args(this.scope)) as { channel: IysAnyChannel; status: IysStatus; n: number }[]) if (item.channel !== 'ARAMA') statuses[item.channel][item.status] = item.n;
    const attention = (await this.db.prepare("SELECT id,channel,status,masked,due_at,state,last_error FROM platform_iys_outbox WHERE organization_id=? AND project_id=? AND (state='failed' OR state='queued' AND due_at<=?) ORDER BY due_at LIMIT 20").all(...args(this.scope), new Date(Date.now() + 24 * HOUR).toISOString()) as { id: string; channel: IysAnyChannel; status: IysStatus; masked: string; due_at: string; state: 'queued' | 'failed'; last_error: string | null }[])
      .map(item => ({ id: item.id, channel: item.channel, status: item.status, masked: item.masked, dueAt: item.due_at, state: item.state, error: item.last_error }));
    const user = async (id: string | null | undefined) => id ? (await this.db.prepare('SELECT username FROM platform_users WHERE id=?').get(id) as { username: string } | undefined)?.username || null : null, declarer = await user(row?.declared_by);
    const listed = await this.can('connections.manage') || await this.can('recipients.manage');
    const merchants = { enabled: Boolean(row?.merchant_exemption), by: await user(row?.merchant_by), at: row?.merchant_at || null, total: (await this.db.prepare('SELECT COUNT(*) n FROM platform_iys_merchants WHERE organization_id=? AND project_id=?').get(...args(this.scope)) as { n: number }).n,
      list: listed ? (await this.db.prepare('SELECT m.channel,m.recipient_key,m.masked,m.evidence,m.checked_at,m.created_at,r.status FROM platform_iys_merchants m LEFT JOIN platform_iys_recipients r ON r.organization_id=m.organization_id AND r.project_id=m.project_id AND r.channel=m.channel AND r.recipient_key=m.recipient_key WHERE m.organization_id=? AND m.project_id=? ORDER BY m.created_at DESC LIMIT 200').all(...args(this.scope)) as { channel: IysChannel; recipient_key: string; masked: string; evidence: string; checked_at: string | null; created_at: string; status: IysStatus | null }[])
        .map(item => ({ channel: item.channel, key: item.recipient_key, masked: item.masked, evidence: item.evidence, checkedAt: item.checked_at, status: item.status === 'RET' || item.checked_at ? item.status || null : null, createdAt: item.created_at })) : [] };
    return { scope: (row?.scope || null) as IysScope, declaredAt: row?.declared_at || null, declaredBy: declarer, canManage, merchants,
      connection: live ? { environment: value?.environment || 'production', iysCode: value ? value.iysCode : '', brandCode: value ? value.brandCode : '', connectedAt: live.updated_at } : null,
      pull: { state: row?.pull_state || 'idle', at: row?.pulled_at || null, error: row?.pull_error || null },
      outbox: { queued: await counts('queued'), sent: await counts('sent'), failed: await counts('failed'), overdue: await counts('queued', ` AND due_at<'${now}'`), nextDue: next.at }, statuses, attention };
  }
  // The project's own statement, kept with who made it and when. "No" means no İYS check is made.
  async declare(raw: Record<string, unknown>) {
    await this.authorize(true);
    if (raw.scope !== 'tr' && raw.scope !== 'none') throw new MarketingStoreError('Beyan için “Evet” veya “Hayır” seçin.');
    const now = new Date().toISOString();
    await this.db.transaction(async () => { await this.ensure(now); await this.db.prepare('UPDATE platform_iys_settings SET scope=?,declared_by=?,declared_at=?,updated_at=? WHERE organization_id=? AND project_id=?').run(raw.scope, this.scope.subject, now, now, ...args(this.scope)); await audit(this.db, this.scope.subject, this.scope, `iys.declare.${raw.scope}`); });
    return await this.view();
  }
  // The merchant (tacir/esnaf) exemption: merchants need no prior consent but may reject through İYS. Turning it on is the
  // project's own statement, kept with who made it; turning it off sends to marked merchants only with a consent again
  // (their registrations are forgotten here: they are no consent).
  async setMerchantExemption(raw: Record<string, unknown>) {
    await this.authorize(true);
    if (typeof raw.enabled !== 'boolean' || raw.enabled && raw.acknowledged !== true) throw new MarketingStoreError('Tacir istisnası için açık onay gerekli.');
    const now = new Date().toISOString();
    await this.db.transaction(async () => { await this.ensure(now); await this.db.prepare('UPDATE platform_iys_settings SET merchant_exemption=?,merchant_by=?,merchant_at=?,updated_at=? WHERE organization_id=? AND project_id=?').run(raw.enabled ? 1 : 0, this.scope.subject, now, now, ...args(this.scope));
      if (!raw.enabled) await this.db.prepare("DELETE FROM platform_iys_recipients WHERE organization_id=? AND project_id=? AND status='ONAY' AND EXISTS (SELECT 1 FROM platform_iys_merchants m WHERE m.organization_id=platform_iys_recipients.organization_id AND m.project_id=platform_iys_recipients.project_id AND m.channel=platform_iys_recipients.channel AND m.recipient_key=platform_iys_recipients.recipient_key)").run(...args(this.scope));
      await audit(this.db, this.scope.subject, this.scope, raw.enabled ? 'iys.merchant.on' : 'iys.merchant.off'); });
    return await this.view();
  }
  // Marks email addresses or phone numbers as merchants, with the team's evidence (trade name, tax number note).
  async addMerchants(raw: Record<string, unknown>) {
    await this.authorize(); if (!await this.can('connections.manage') && !await this.can('recipients.manage')) throw new MarketingStoreError('Tacir alıcıları yalnız alıcı veya bağlantı yöneticileri işaretleyebilir.', 403);
    if (!(await settings(this.db, this.scope))?.merchant_exemption) throw new MarketingStoreError('Alıcı işaretlemeden önce tacir istisnasını açın.', 409);
    const channel = raw.channel as IysChannel, evidence = typeof raw.evidence === 'string' ? raw.evidence.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 200) : '';
    if (!(IYS_CHANNELS as readonly string[]).includes(channel)) throw new MarketingStoreError('Kanal olarak e-posta veya WhatsApp seçin.');
    if (evidence.length < 3) throw new MarketingStoreError('Tacir veya esnaf olduğunu gösteren kısa bir not girin (ör. ticari unvan, vergi no).');
    const values = [...new Set((typeof raw.recipients === 'string' ? raw.recipients.split(/[\n,;]+/) : []).map(value => value.trim()).filter(Boolean))];
    if (!values.length || values.length > LIMITS.merchantsPerRequest) throw new MarketingStoreError(`Bir seferde 1–${LIMITS.merchantsPerRequest} alıcı girin.`);
    const normalized = values.map(value => normalize(channel, value));
    if (normalized.some(value => !value)) throw new MarketingStoreError(channel === 'EPOSTA' ? 'Geçersiz e-posta adresi var.' : 'Telefonları uluslararası biçimde girin (ör. +90 532 …).');
    const now = new Date().toISOString();
    await this.db.transaction(async () => {
      if ((await this.db.prepare('SELECT COUNT(*) n FROM platform_iys_merchants WHERE organization_id=? AND project_id=?').get(...args(this.scope)) as { n: number }).n + normalized.length > LIMITS.merchants) throw new MarketingStoreError('Tacir alıcı sınırına ulaşıldı.', 429);
      for (const value of normalized as string[]) {
        const id = recipientKey(this.scope, this.key, channel, value);
        await this.db.prepare(`INSERT INTO platform_iys_merchants VALUES(?,?,?,?,?,?,?,NULL,?,?) ON CONFLICT(organization_id,project_id,channel,recipient_key) DO UPDATE SET evidence=excluded.evidence`)
          .run(...args(this.scope), channel, id, encryptCredentials({ recipient: value }, this.key, ...args(this.scope), `iys-merchant:${channel}:${id}`), channel === 'EPOSTA' ? maskEmail(value) : maskPhone(value), evidence, this.scope.subject, now);
      }
      await audit(this.db, this.scope.subject, this.scope, 'iys.merchant.add');
    });
    return await this.view();
  }
  async removeMerchant(raw: Record<string, unknown>) {
    await this.authorize(); if (!await this.can('connections.manage') && !await this.can('recipients.manage')) throw new MarketingStoreError('Tacir alıcıları yalnız alıcı veya bağlantı yöneticileri değiştirebilir.', 403);
    const changed = (await this.db.prepare('DELETE FROM platform_iys_merchants WHERE organization_id=? AND project_id=? AND channel=? AND recipient_key=?').run(...args(this.scope), raw.channel, raw.key)).changes;
    if (!changed) throw new MarketingStoreError('Tacir alıcı bulunamadı.', 404);
    await this.db.prepare("DELETE FROM platform_iys_recipients WHERE organization_id=? AND project_id=? AND channel=? AND recipient_key=? AND status='ONAY'").run(...args(this.scope), raw.channel, raw.key);
    await audit(this.db, this.scope.subject, this.scope, 'iys.merchant.remove');
    return await this.view();
  }
  // Connects the project's İYS API user: the account must sign in and the brand code must be one of its brands.
  async connect(raw: Record<string, unknown>) {
    await this.authorize(true);
    const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
    const input: IysCredentials = { username: text(raw.username, 200), password: typeof raw.password === 'string' ? raw.password : '', iysCode: text(raw.iysCode, 20), brandCode: text(raw.brandCode, 20), environment: raw.environment === 'sandbox' ? 'sandbox' : 'production' };
    if (!input.username || !input.password || input.password.length > 500 || !/^\d{3,20}$/.test(input.iysCode) || !/^\d{3,20}$/.test(input.brandCode)) throw new MarketingStoreError('İYS kullanıcı adı, şifre, İYS kodu ve marka kodu (yalnız rakam) gerekli.');
    try { const client = new IysClient(input, this.transport); await client.login(); await client.verify(); }
    catch (error) { throw new MarketingStoreError(error instanceof IysError ? error.message : 'İYS bağlantısı doğrulanamadı.', error instanceof IysError && error.code === 'unavailable' ? 502 : 409); }
    const now = new Date().toISOString(), integration = `${input.iysCode}:${input.brandCode}`;
    await this.db.transaction(async () => {
      await this.authorize(true); await this.ensure(now); const old = await connection(this.db, this.scope);
      // The same brand again (a new password, after a disconnect, or from the sandbox to the live account) keeps its row:
      // a project has one connection per brand.
      const known = await this.db.prepare("SELECT id FROM platform_connections WHERE organization_id=? AND project_id=? AND provider='iys' AND integration_id=?").get(...args(this.scope), integration) as { id: string } | undefined, id = known?.id || `iysconn_${randomUUID()}`;
      if (old && old.id !== id) await this.db.prepare("UPDATE platform_connections SET active=0,encrypted_credentials='',updated_at=? WHERE id=?").run(now, old.id);
      await this.db.prepare("INSERT INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES(?,?,?,'iys',?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET account_name=excluded.account_name,encrypted_credentials=excluded.encrypted_credentials,active=1,updated_at=excluded.updated_at").run(id, ...args(this.scope), integration, `İYS ${input.brandCode}`, encryptCredentials(input, this.key, ...args(this.scope), id), now);
      await this.db.prepare("UPDATE platform_iys_settings SET connection_id=?,pull_state='idle',pull_error=NULL,pull_cursor=NULL,next_pull_at=?,updated_at=? WHERE organization_id=? AND project_id=?").run(id, now, now, ...args(this.scope));
      // Another account, brand or environment has a register of its own: every merchant is looked up again.
      await this.db.prepare('UPDATE platform_iys_merchants SET checked_at=NULL WHERE organization_id=? AND project_id=?').run(...args(this.scope));
      await audit(this.db, this.scope.subject, this.scope, 'iys.connect');
    });
    return await this.view();
  }
  async revoke() {
    await this.authorize(true); const now = new Date().toISOString();
    await this.db.transaction(async () => { const old = await connection(this.db, this.scope); if (old) await this.db.prepare("UPDATE platform_connections SET active=0,encrypted_credentials='',updated_at=? WHERE id=?").run(now, old.id);
      await this.db.prepare("UPDATE platform_iys_settings SET connection_id=NULL,pull_state='idle',next_pull_at=NULL,updated_at=? WHERE organization_id=? AND project_id=?").run(now, ...args(this.scope)); await audit(this.db, this.scope.subject, this.scope, 'iys.revoke'); });
    return await this.view();
  }
  async retry(raw: Record<string, unknown>) {
    await this.authorize(true);
    const changed = (await this.db.prepare("UPDATE platform_iys_outbox SET state='queued',attempts=0,last_error=NULL,updated_at=? WHERE id=? AND organization_id=? AND project_id=? AND state='failed' AND encrypted_recipient IS NOT NULL").run(new Date().toISOString(), raw.id, ...args(this.scope))).changes;
    if (!changed) throw new MarketingStoreError('Yeniden denenecek İYS kaydı bulunamadı.', 404);
    return await this.view();
  }
  // Asks İYS for the current status of the recipients a live send could reach: the email pilot allowlist and the
  // WhatsApp contacts. At most 50 per run, oldest first; nothing is sent to the recipients. A marked merchant without a
  // record is registered; refused: İYS did not take the registration.
  async query(recipients: { channel: IysChannel; value: string }[]) {
    await this.authorize(); if (!await this.can('connections.manage') && !await this.can('recipients.manage')) throw new MarketingStoreError('İYS durumunu yalnız alıcı veya bağlantı yöneticileri sorgulayabilir.', 403);
    const creds = await credentials(this.db, this.scope, this.key); if (!creds) throw new MarketingStoreError('Önce İYS’yi bağlayın.', 409);
    const checked = new Map((await this.db.prepare('SELECT channel,recipient_key,checked_at FROM platform_iys_recipients WHERE organization_id=? AND project_id=?').all(...args(this.scope)) as { channel: string; recipient_key: string; checked_at: string }[]).map(row => [`${row.channel}\n${row.recipient_key}`, row.checked_at]));
    const list = recipients.flatMap(item => { const value = normalize(item.channel, item.value); return value ? [{ channel: item.channel, value, at: checked.get(`${item.channel}\n${recipientKey(this.scope, this.key, item.channel, value)}`) || '' }] : []; })
      .sort((a, b) => a.at.localeCompare(b.at)).slice(0, LIMITS.queryBatch);
    const client = new IysClient(creds, this.transport), result = { checked: 0, onay: 0, ret: 0, none: 0, registered: 0, refused: 0 };
    for (const item of list) {
      const id = recipientKey(this.scope, this.key, item.channel, item.value);
      if (await merchant(this.db, this.scope, item.channel, id)) {
        let done: Awaited<ReturnType<typeof checkMerchant>>;
        try { done = await checkMerchant(this.db, this.scope, this.key, client, item.channel, item.value, true); }
        catch (error) { if (!(error instanceof IysError) || error.code !== 'rejected') throw error; result.checked++; result.refused++; continue; }
        result.checked++; if (done.registered) result.registered++; else if (done.status === 'ONAY') result.onay++; else result.ret++;
        continue;
      }
      const status = await client.status(item.value, item.channel, 'BIREYSEL'); result.checked++;
      if (!status) { result.none++; await this.db.prepare('DELETE FROM platform_iys_recipients WHERE organization_id=? AND project_id=? AND channel=? AND recipient_key=?').run(...args(this.scope), item.channel, id); continue; }
      await remember(this.db, this.scope, this.key, item.channel, item.value, status.status, 'query', status.consentDate, status.source, 'BIREYSEL'); if (status.status === 'ONAY') result.onay++; else result.ret++;
    }
    await audit(this.db, this.scope.subject, this.scope, 'iys.query');
    return { ...result, view: await this.view() };
  }
}

// Worker: uploads due consents and opt-outs, a few per tick, as the project's İYS user.
export async function deliverIysOutbox(db: Db, key: string, transport: IysTransport = fetchTransport) {
  if (!iysEnabled()) return { sent: 0, failed: 0 };
  const rows = await db.prepare("SELECT o.* FROM platform_iys_outbox o JOIN platform_iys_settings s ON s.organization_id=o.organization_id AND s.project_id=o.project_id WHERE o.state='queued' AND o.encrypted_recipient IS NOT NULL AND s.scope='tr' AND s.connection_id IS NOT NULL ORDER BY o.due_at LIMIT ?").all(LIMITS.perTick) as Outbox[];
  let sent = 0, failed = 0; const clients = new Map<string, IysClient | null>();
  for (const row of rows) {
    const scope = { organizationId: row.organization_id, projectId: row.project_id }, project = `${row.organization_id}\n${row.project_id}`;
    if (!clients.has(project)) { const creds = await credentials(db, scope, key); clients.set(project, creds ? new IysClient(creds, transport) : null); }
    const client = clients.get(project); if (!client) continue;
    const recipient = decryptCredentials<{ recipient: string }>(row.encrypted_recipient!, key, ...args(scope), `iys-outbox:${row.id}`).recipient, now = new Date().toISOString();
    try {
      const result = await client.addConsent({ recipient, type: row.channel, status: row.status, source: row.source, consentDate: iysDate(row.consent_date), recipientType: row.recipient_type || 'BIREYSEL' });
      await db.transaction(async () => { await db.prepare("UPDATE platform_iys_outbox SET state='sent',transaction_id=?,last_error=NULL,attempts=attempts+1,updated_at=? WHERE id=? AND state='queued'").run(result.transactionId, now, row.id); await remember(db, scope, key, row.channel, recipient, row.status, 'upload', row.consent_date, row.source, row.recipient_type || 'BIREYSEL'); });
      sent++;
    } catch (error) {
      // H175: İYS takes no rejection for an address it has no record of (a company that said no before the first
      // message). Nothing can be reported; the opt-out holds here.
      if (row.status === 'RET' && error instanceof IysError && error.detail === 'H175') {
        await db.prepare("UPDATE platform_iys_outbox SET state='sent',last_error=?,attempts=attempts+1,updated_at=? WHERE id=? AND state='queued'").run('İYS’de bu adresin kaydı yok; ret yalnız Ryzevo’da tutulur.', now, row.id); sent++; continue;
      }
      const message = error instanceof IysError ? error.message : 'İYS kaydı gönderilemedi.', final = row.attempts + 1 >= LIMITS.attempts || error instanceof IysError && error.code === 'rejected';
      await db.prepare('UPDATE platform_iys_outbox SET state=?,attempts=attempts+1,last_error=?,updated_at=? WHERE id=?').run(final ? 'failed' : 'queued', message.slice(0, 300), now, row.id); failed++;
      if (error instanceof IysError && error.code === 'auth') clients.set(project, null);
    }
  }
  return { sent, failed };
}
// Worker: reads İYS's change feed every 30 minutes per connected project, one project per tick. A recipient who rejects
// through İYS is not sent to from then on; the status is kept apart from Ryzevo's own opt-outs.
export async function pullIysChanges(db: Db, key: string, transport: IysTransport = fetchTransport, now = Date.now()) {
  if (!iysEnabled()) return { projects: 0, changes: 0 };
  const row = await db.prepare("SELECT * FROM platform_iys_settings WHERE scope='tr' AND connection_id IS NOT NULL AND (next_pull_at IS NULL OR next_pull_at<=?) AND (lease_until IS NULL OR lease_until<=?) ORDER BY next_pull_at LIMIT 1").get(new Date(now).toISOString(), new Date(now).toISOString()) as Settings | undefined;
  if (!row) return { projects: 0, changes: 0 };
  const scope = { organizationId: row.organization_id, projectId: row.project_id }, at = new Date(now).toISOString();
  await db.prepare('UPDATE platform_iys_settings SET lease_until=? WHERE organization_id=? AND project_id=?').run(new Date(now + 60000).toISOString(), ...args(scope));
  let changes = 0;
  try {
    const creds = await credentials(db, scope, key); if (!creds) throw new IysError('auth', 'İYS bağlantısı yok.');
    const client = new IysClient(creds, transport); let cursor = row.pull_cursor;
    for (let page = 0; page < 5; page++) {
      const result = await client.changes(cursor);
      await db.transaction(async () => { for (const item of result.list) { const value = normalize(item.type, item.recipient); if (value) { await remember(db, scope, key, item.type, value, item.status, 'pull', item.consentDate, null, item.recipientType); changes++; } } });
      if (!result.list.length || result.next === cursor) { cursor = result.next; break; }
      cursor = result.next;
    }
    await db.prepare("UPDATE platform_iys_settings SET pull_state='ok',pull_error=NULL,pulled_at=?,pull_cursor=?,next_pull_at=?,lease_until=NULL WHERE organization_id=? AND project_id=?").run(at, cursor, new Date(now + LIMITS.pullMinutes * 60000).toISOString(), ...args(scope));
  } catch (error) {
    await db.prepare("UPDATE platform_iys_settings SET pull_state='failed',pull_error=?,next_pull_at=?,lease_until=NULL WHERE organization_id=? AND project_id=?").run((error instanceof IysError ? error.message : 'İYS değişiklikleri okunamadı.').slice(0, 300), new Date(now + LIMITS.pullMinutes * 60000).toISOString(), ...args(scope));
  }
  return { projects: 1, changes };
}
// For team alerts: uploads that are due within a day or failed, and a change feed that has not been read for 6 hours.
export async function iysAttention(db: Db, scope: Scope, now = Date.now()) {
  if (!iysEnabled()) return null;
  const row = await settings(db, scope); if (row?.scope !== 'tr') return null;
  const items = await db.prepare("SELECT id,due_at,state FROM platform_iys_outbox WHERE organization_id=? AND project_id=? AND (state='failed' OR state='queued' AND due_at<=?) ORDER BY due_at LIMIT 50").all(...args(scope), new Date(now + 24 * HOUR).toISOString()) as { id: string; due_at: string; state: string }[];
  const stale = Boolean(row.connection_id) && (row.pull_state === 'failed' || !row.pulled_at || now - Date.parse(row.pulled_at) > 6 * HOUR);
  return { items, stale, pulledAt: row.pulled_at };
}

// Sales emails (lib/platform/prospect-outreach.ts) go to role addresses a company publishes on its own site, so they
// are merchants (tacir): no prior consent, but the address is registered in İYS before the first email and nothing goes
// after a rejection there. İYS is Türkiye's register, so the companies' countries decide whether it applies (as written
// on their cards; a missing or unrecognised one counts as Türkiye). What a project's İYS setup allows for these
// companies; without any, as for a company in Türkiye:
export async function outreachIysState(db: Db, scope: Scope, countries: string[]): Promise<OutreachIysState> {
  if (!iysEnabled()) return 'not_required';
  if (countries.length && !countries.some(inTurkiye)) return 'abroad';
  const row = await settings(db, scope);
  if (!row?.scope) return 'scope_missing';
  if (row.scope === 'none') return countries.length ? 'declared_none' : 'not_required';
  if (!await connection(db, scope)) return 'not_connected';
  return row.merchant_exemption ? 'ready' : 'needs_exemption';
}
// The same for all approved companies of the project: the settings card and the job guide.
export async function projectOutreachIysState(db: Db, scope: Scope) {
  if (!iysEnabled()) return 'not_required' as const;
  const rows = await db.prepare("SELECT country FROM platform_prospects WHERE organization_id=? AND project_id=? AND state='approved'").all(...args(scope)) as { country: string | null }[];
  return await outreachIysState(db, scope, rows.map(row => row.country || ''));
}
// One İYS sign-in shared by the checks of a whole campaign (İYS allows 100 sign-ins an hour); null when not connected.
export async function iysClient(db: Db, scope: Scope, key: string, transport: IysTransport = fetchTransport) {
  const creds = await credentials(db, scope, key); return creds ? new IysClient(creds, transport) : null;
}
// An opt-out that reaches the project as a one-way key of the address (the legacy panel's unsubscribe link): finds the
// marked merchant behind it and queues the rejection for İYS. False when no merchant matches or it is known already.
export async function queueMerchantOptOut(db: Db, scope: Scope, key: string, matches: (email: string) => boolean, actor: string) {
  if (await iysScope(db, scope) !== 'tr') return false;
  const rows = await db.prepare("SELECT m.recipient_key,m.encrypted_recipient,r.status FROM platform_iys_merchants m LEFT JOIN platform_iys_recipients r ON r.organization_id=m.organization_id AND r.project_id=m.project_id AND r.channel=m.channel AND r.recipient_key=m.recipient_key WHERE m.organization_id=? AND m.project_id=? AND m.channel='EPOSTA'").all(...args(scope)) as { recipient_key: string; encrypted_recipient: string; status: IysStatus | null }[];
  for (const row of rows) {
    const recipient = decryptCredentials<{ recipient: string }>(row.encrypted_recipient, key, ...args(scope), `iys-merchant:EPOSTA:${row.recipient_key}`).recipient;
    if (!matches(recipient)) continue;
    if (row.status === 'RET') return false;
    return await queueIysConsent(db, scope, key, { channel: 'EPOSTA', recipient, status: 'RET', source: 'HS_WEB', consentDate: new Date().toISOString(), actor }) === 'queued';
  }
  return false;
}
// Before one sales email to a company in this country: marks the address as a merchant with the evidence (where the
// company publishes it) and, when its status is older than a day, asks İYS once. Returns why the email may not go, or
// null. With `register` (only for an email that would otherwise go now) an address İYS has no record of is registered;
// without it, or when İYS refuses the registration, the answer is iys_unregistered. A company abroad is neither marked,
// asked about nor registered. `client` shares one sign-in between the emails of a campaign.
export async function checkOutreachRecipient(db: Db, scope: Scope, key: string, email: string, country: string, evidence: string, actor: string, transport: IysTransport = fetchTransport, register = false, client?: IysClient | null): Promise<IysGateReason | 'needs_exemption' | 'declared_none' | null> {
  const state = await outreachIysState(db, scope, [country]);
  if (state === 'not_required' || state === 'abroad') return null;
  if (state === 'declared_none') return 'declared_none';
  if (state === 'scope_missing') return 'iys_scope_missing';
  if (state === 'not_connected') return 'iys_not_connected';
  if (state === 'needs_exemption') return 'needs_exemption';
  const value = normalize('EPOSTA', email); if (!value) return 'iys_no_consent';
  const id = recipientKey(scope, key, 'EPOSTA', value), now = new Date().toISOString();
  if (!await db.prepare("SELECT 1 FROM platform_iys_merchants WHERE organization_id=? AND project_id=? AND channel='EPOSTA' AND recipient_key=?").get(...args(scope), id)) {
    if ((await db.prepare('SELECT COUNT(*) n FROM platform_iys_merchants WHERE organization_id=? AND project_id=?').get(...args(scope)) as { n: number }).n >= LIMITS.merchants) throw new MarketingStoreError('Tacir alıcı sınırına ulaşıldı.', 429);
    await db.prepare('INSERT INTO platform_iys_merchants VALUES(?,?,?,?,?,?,?,NULL,?,?)').run(...args(scope), 'EPOSTA', id, encryptCredentials({ recipient: value }, key, ...args(scope), `iys-merchant:EPOSTA:${id}`), maskEmail(value), evidence.replace(/[\x00-\x1f]/g, ' ').slice(0, 200), actor, now);
  }
  const reason = await iysGate(db, scope, 'EPOSTA', id);
  if (reason !== 'iys_stale' && !(register && reason === 'iys_unregistered')) return reason;
  const iys = client || await iysClient(db, scope, key, transport); if (!iys) return 'iys_not_connected';
  try { await checkMerchant(db, scope, key, iys, 'EPOSTA', value, register); }
  catch (error) {
    console.warn('[ryzevo] İYS check of a sales email:', error instanceof IysError ? error.message : 'failed');
    return error instanceof IysError && error.code === 'rejected' ? 'iys_unregistered' : 'iys_stale';
  }
  return await iysGate(db, scope, 'EPOSTA', id);
}
