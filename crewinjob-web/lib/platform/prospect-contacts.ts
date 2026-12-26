import type { Db } from '../db/client';
import type { ExtraContact } from './prospect-sources-types';
import { decryptCredentials } from './credential-envelope';
import { MarketingStoreError } from './errors';
import type { ResultStage } from './prospect-handover-types';

// Extra addresses of companies (a list the team brought, the team's Hunter account, a guess from a name), read by the
// prospect cards and the outreach. Empty before schema 83.
export async function extraContacts(db: Db, scope: { organizationId: string; projectId: string }, prospectId?: string) {
  try {
    const rows = await db.prepare(`SELECT id,prospect_id,kind,value,source,recipient_type,confidence,note FROM platform_prospect_extra_contacts WHERE organization_id=? AND project_id=?${prospectId ? ' AND prospect_id=?' : ''} ORDER BY found_at`).all(scope.organizationId, scope.projectId, ...(prospectId ? [prospectId] : [])) as Record<string, unknown>[];
    return rows.map(row => ({ prospectId: String(row.prospect_id), contact: { id: String(row.id), kind: row.kind as 'email' | 'phone', value: String(row.value), source: row.source as ExtraContact['source'], person: row.recipient_type === 'person', confidence: row.confidence === null || row.confidence === undefined ? null : Number(row.confidence), note: String(row.note || '') } }));
  } catch { return []; }
}

// The "never contact again" hosts that apply to a project: its own, and by default those of every project of the same
// organisation (the project may limit it to itself). Empty before schema 83.
export async function suppressedHosts(db: Db, scope: { organizationId: string; projectId: string }) {
  try {
    const setting = await db.prepare('SELECT org_wide FROM platform_outreach_settings WHERE organization_id=? AND project_id=?').get(scope.organizationId, scope.projectId) as { org_wide: number } | undefined;
    const rows = setting && Number(setting.org_wide) === 0
      ? await db.prepare('SELECT host FROM platform_prospect_suppressions WHERE organization_id=? AND project_id=?').all(scope.organizationId, scope.projectId)
      : await db.prepare('SELECT host FROM platform_prospect_suppressions WHERE organization_id=?').all(scope.organizationId);
    return new Set((rows as { host: string }[]).map(row => row.host));
  } catch { return new Set<string>(); }
}

// ---- Companies in PortFifty (lib/platform/prospect-handover.ts) ----
// The host of a company's own site is what both products recognise it by, so a company that was removed and found again
// is still known. Everything is kept as events of the project (empty before schema 83): companies handed over and taken
// back, whether the project uses PortFifty at all, and the last results file of PortFifty as one event.
export const siteHost = (website: string) => { try { return new URL(website).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
// here: the prospects of a company whose sale had already begun in Ryzevo when the file was uploaded.
export type PortfiftyCompany = { host: string; stage: ResultStage; last: string | null; contacted: boolean; here?: string[] };
export type PortfiftyFile = { at: string; companies: PortfiftyCompany[]; doNotContact: number; noSite: number };
export type HandoverMark = { batch: string | null; at: string; result: PortfiftyCompany | null };
export type PortfiftyState = { marks: Map<string, HandoverMark>; both: Map<string, 'started' | 'taken_back'>; file: PortfiftyFile | null; connected: boolean };
export async function portfiftyState(db: Db, scope: { organizationId: string; projectId: string }): Promise<PortfiftyState> {
  const marks = new Map<string, HandoverMark>(), both = new Map<string, 'started' | 'taken_back'>(), sent = new Map<string, { batch: string; at: string }>(), back = new Map<string, string>();
  let rows: { prospect_id: string; kind: string; detail_json: string; created_at: string }[], file: PortfiftyFile | null = null, choice: boolean | null = null, used = false;
  try {
    rows = await db.prepare("SELECT prospect_id,kind,detail_json,created_at FROM platform_prospect_events WHERE organization_id=? AND project_id=? AND kind IN ('handover','handover_undone','portfifty_on','portfifty_off','portfifty_results') ORDER BY created_at").all(scope.organizationId, scope.projectId) as typeof rows;
  } catch (error) { if (/no such table|invalid object name/i.test(String(error))) return { marks, both, file, connected: false }; throw error; }
  for (const row of rows) {
    if (row.kind === 'portfifty_on' || row.kind === 'portfifty_off') { choice = row.kind === 'portfifty_on'; continue; }
    const detail = JSON.parse(row.detail_json) as { host: string; batch: string } & Omit<PortfiftyFile, 'at'>;
    if (row.kind === 'portfifty_results') file = { at: row.created_at, companies: detail.companies, doNotContact: detail.doNotContact, noSite: detail.noSite };
    else if (row.kind === 'handover') { sent.set(detail.host, { batch: detail.batch, at: row.created_at }); back.delete(detail.host); used = true; }
    else { sent.delete(detail.host); back.set(detail.host, row.prospect_id); }
  }
  const results = new Map(file?.companies.map(item => [item.host, item]));
  for (const [host, mark] of sent) marks.set(host, { ...mark, result: results.get(host) || null });
  // What the team decided by hand (handed over, taken back) stands above any file, old or new: a file marks only the
  // companies without such a decision and without a sale begun here. Both exceptions last while the company is on the list;
  // once it was removed, a search that finds it again meets a company of PortFifty.
  if (file) {
    const listed = new Set((await db.prepare('SELECT id FROM platform_prospects WHERE organization_id=? AND project_id=?').all(scope.organizationId, scope.projectId) as { id: string }[]).map(row => row.id));
    for (const item of file.companies) {
      if (sent.has(item.host)) continue;
      if (listed.has(back.get(item.host) || '')) both.set(item.host, 'taken_back');
      else if (item.here?.some(id => listed.has(id))) both.set(item.host, 'started');
      else marks.set(item.host, { batch: null, at: file.at, result: item });
    }
  }
  // A project that handed companies over before this choice existed counts as using it.
  return { marks, both, file, connected: choice ?? used };
}
export async function handedOver(db: Db, scope: { organizationId: string; projectId: string }) { return (await portfiftyState(db, scope)).marks; }
// One company, one sender: whoever wants to write to it from here takes it back first.
export async function refuseHandedOver(db: Db, scope: { organizationId: string; projectId: string }, website: string) {
  if ((await handedOver(db, scope)).has(siteHost(website))) throw new MarketingStoreError('Bu firma PortFifty’de; satışı orada yürüyor. Ryzevo’dan iletişim kurmak için önce kartından geri alın.', 409);
}

// ---- Warm introductions (lib/platform/prospect-network.ts): matching people's companies with the prospects ----
export const fold = (value: string) => value.toLocaleLowerCase('tr').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/i̇/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u').normalize('NFKD').replace(/[̀-ͯ]/g, '');
// Legal forms and filler words left out so "Gülüş Diş Kliniği Ltd. Şti." and "Gülüş Diş Kliniği" meet.
const LEGAL = new Set(['a', 's', 'as', 'anonim', 'sirketi', 'sirket', 'sti', 'ltd', 'limited', 'inc', 'llc', 'gmbh', 'co', 'corp', 'corporation', 'tic', 'ticaret', 'san', 'sanayi', 've', 'ltdsti', 'the']);
export const companyKey = (name: string) => fold(name).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(word => word && !LEGAL.has(word)).join(' ').trim();
const hostLabel = (website: string) => { try { const parts = new URL(website).hostname.replace(/^www\./, '').split('.'); return fold(parts[0] || ''); } catch { return ''; } };
export function sameCompany(contactKey: string, prospect: { company: string; website: string }) {
  if (!contactKey) return false;
  const key = companyKey(prospect.company), host = hostLabel(prospect.website), compact = contactKey.replace(/ /g, '');
  return contactKey === key || (host.length >= 4 && compact === host) || (Math.min(contactKey.length, key.length) >= 5 && (contactKey.startsWith(`${key} `) || key.startsWith(`${contactKey} `)));
}
export const DECISION = /(kurucu|founder|ceo|cfo|coo|cto|genel m[uü]d[uü]r|m[uü]d[uü]r|direkt[oö]r|director|head of|owner|sahib|ortak|partner|president|ba[sş]kan|manager|y[oö]netici)/i;
// For the company cards: who the team knows there (the first person by name, and how many).
export async function networkByProspect(db: Db, scope: { organizationId: string; projectId: string }, key: string) {
  try {
    const rows = await db.prepare('SELECT id,encrypted_person,company_key,position FROM platform_network_contacts WHERE organization_id=? AND project_id=?').all(scope.organizationId, scope.projectId) as { id: string; encrypted_person: string; company_key: string; position: string }[];
    if (!rows.length) return {};
    const prospects = await db.prepare("SELECT id,company,website FROM platform_prospects WHERE organization_id=? AND project_id=? AND state<>'rejected'").all(scope.organizationId, scope.projectId) as { id: string; company: string; website: string }[];
    const out: Record<string, { count: number; first: string; position: string }> = {};
    for (const prospect of prospects) {
      const found = rows.filter(row => sameCompany(row.company_key, prospect)).sort((a, b) => Number(DECISION.test(b.position)) - Number(DECISION.test(a.position)));
      if (!found.length) continue;
      const person = decryptCredentials<{ firstName: string; lastName: string }>(found[0].encrypted_person, key, scope.organizationId, scope.projectId, `network:${found[0].id}`);
      out[prospect.id] = { count: found.length, first: `${person.firstName} ${person.lastName.charAt(0)}.`.trim(), position: found[0].position };
    }
    return out;
  } catch { return {}; }
}
