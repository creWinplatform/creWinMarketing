import type { Db } from '../db/client';
import 'server-only';
import { randomUUID } from 'node:crypto';
import { PlatformRepository } from './repository';
import { MarketingStoreError, type MarketingScope } from './marketing-store';
import { ProjectOperations } from './operations';
import { emailAddress, emailIdentity } from './email-safety';
import { countryCode } from './country-code';
import { extraContacts, handedOver, portfiftyState, siteHost, suppressedHosts, type HandoverMark, type PortfiftyCompany } from './prospect-contacts';
import { prospectDetailsReady } from './prospect-finder';
import { suppressProspectHost } from './prospect-outreach';
import { readResults } from './prospect-results';
import { SIGNALS, type FinderSettings, type Signal } from './prospect-finder-types';
import { splitName } from './prospect-people';
import { PERSONAL_MAIL } from './prospect-sources-types';
import { PROSPECT_LIMITS, isNoSite } from './prospect-types';
import { HANDOVER_BATCHES, HOME_COUNTRY, RESULT_STAGES, type CompanyAway, type HandoverFile, type HandoverSnapshot, type HeldReason, type ResultStage } from './prospect-handover-types';

// The optional bridge to PortFifty, for a team that uses both products (docs/RYZEVO-PORTFIFTY.md). Approved companies are
// handed over: Ryzevo marks them, writes no more to them (refuseHandedOver) and gives the team two files in the form
// PortFifty imports, the companies and then their contacts. PortFifty's results file comes back the same way. Nothing is
// sent from here.
type Json = Record<string, unknown>;
type Prospect = { id: string; company: string; website: string; sector: string; country: string; reason: string; contact_role: string; source_url: string | null; evidence: string | null; checked_at: string | null; state: string; task_id: string | null };
type Insight = { prospect_id: string; city: string; category: string; signals_json: string | null };
// source: where a person's name or address came from (null for the company's own general address).
type Contact = { host: string; first: string; last: string; email: string; phone: string; job: string; switchboard: boolean; source: 'hunter' | 'site' | 'network' | 'team' | 'import' | null };

const SOURCES: Record<NonNullable<Contact['source']>, [string, string]> = {
  hunter: ['Hunter (e-posta arama hizmeti)', 'Hunter (an email search service)'], site: ['firmanın kendi sitesi', 'the company’s own site'], network: ['ekipten bir tanıdık', 'someone on the team knows them'],
  team: ['ekip yazdı', 'entered by the team'], import: ['ekibin kendi listesi', 'the team’s own list'],
};
// Hunter's own estimate that an address is right; a less likely one would mostly bounce.
const HUNTER_CONFIDENCE = 50;
// The server's switch, off by default; each project then chooses for itself (connect). With either one off, the companies
// that are in PortFifty stay marked and can be taken back.
export const handoverEnabled = () => process.env.PLATFORM_PORTFIFTY_HANDOVER_ENABLED === '1';
// A cell that a spreadsheet would read as a formula gets an apostrophe; PortFifty takes it off again.
const cell = (value: string) => { const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value; return /[",;\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
const csvText = (rows: string[][], separator: string) => `\ufeff${rows.map(row => row.map(cell).join(separator)).join('\r\n')}\r\n`;

export class ProspectHandover {
  private repo: PlatformRepository;
  constructor(private db: Db, private scope: MarketingScope, private key: string) { this.repo = new PlatformRepository(db); }
  private args() { return [this.scope.organizationId, this.scope.projectId] as const; }
  private scope2() { return { organizationId: this.scope.organizationId, projectId: this.scope.projectId }; }
  private can(need: 'read' | 'campaign.approve') { return this.repo.can(this.scope.subject, ...this.args(), need); }
  private async authorize(need: 'read' | 'campaign.approve') {
    if (!await this.can('read') || (await this.repo.workspace(this.scope.subject, ...this.args()))?.project.productPack !== 'standard') throw new MarketingStoreError('Aday listesi için standart proje erişimi gerekli.', 403);
    if (!await this.can(need)) throw new MarketingStoreError('PortFifty bölümünü yalnız onay yetkisi olan ekip üyeleri kullanabilir.', 403);
  }
  private async audit(operation: string) { await this.db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)').run(this.scope.subject, ...this.args(), operation, new Date().toISOString()); }
  private async event(prospectId: string, kind: 'handover' | 'handover_undone' | 'portfifty_on' | 'portfifty_off' | 'portfifty_results', detail: Json, at: string) {
    await this.db.prepare('INSERT INTO platform_prospect_events(id,prospect_id,organization_id,project_id,kind,detail_json,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?)').run(`pevent_${randomUUID()}`, prospectId, ...this.args(), kind, JSON.stringify(detail), this.scope.subject, at);
  }
  // The newest event decides, so every event of the bridge is later than the ones before it.
  private async moment() {
    const last = await this.db.prepare("SELECT MAX(created_at) at FROM platform_prospect_events WHERE organization_id=? AND project_id=? AND kind IN ('handover','handover_undone','portfifty_on','portfifty_off','portfifty_results')").get(...this.args()) as { at: string | null } | undefined;
    return new Date(Math.max(Date.now(), last?.at ? Date.parse(last.at) + 1 : 0)).toISOString();
  }
  private async prospects() {
    return await this.db.prepare("SELECT id,company,website,sector,country,reason,contact_role,source_url,evidence,checked_at,state,task_id FROM platform_prospects WHERE organization_id=? AND project_id=? AND state<>'rejected' ORDER BY company,id").all(...this.args()) as Prospect[];
  }

  // ---- Which companies can go ----
  // The sites whose sale already began here: an email was approved or went out, the pipeline moved or has a next step, or
  // a calendar task asks someone to contact them (a cancelled one does not count).
  private async started(prospects: Prospect[]) {
    const ids = new Set<string>();
    const add = (rows: unknown[]) => { for (const row of rows as { prospect_id: string }[]) ids.add(row.prospect_id); };
    add(await this.db.prepare("SELECT prospect_id FROM platform_prospect_outreach WHERE organization_id=? AND project_id=? AND state='active'").all(...this.args()));
    add(await this.db.prepare('SELECT o.prospect_id FROM platform_prospect_outreach_sends s JOIN platform_prospect_outreach o ON o.id=s.outreach_id WHERE s.organization_id=? AND s.project_id=? AND s.submitted_at IS NOT NULL').all(...this.args()));
    add(await this.db.prepare("SELECT prospect_id FROM platform_prospect_pipeline WHERE organization_id=? AND project_id=? AND (stage<>'new' OR next_step_at IS NOT NULL)").all(...this.args()));
    const tasks = new Set((await new ProjectOperations(this.db, this.scope).tasks()).filter(task => task.status !== 'cancelled').map(task => task.id));
    return new Set(prospects.filter(item => ids.has(item.id) || item.task_id && tasks.has(item.task_id)).map(item => siteHost(item.website)));
  }
  private async standing(prospects: Prospect[], marks: Map<string, HandoverMark>, suppressed: Set<string>) {
    const started = await this.started(prospects), out = new Map<string, 'ready' | HeldReason>();
    for (const item of prospects) {
      const host = siteHost(item.website);
      if (item.state !== 'approved' || marks.has(host)) continue;
      out.set(item.id, !host || isNoSite(item.website) ? 'no_site' : suppressed.has(host) ? 'suppressed' : started.has(host) ? 'started' : 'ready');
    }
    return out;
  }
  // The companies of one handover that are still on the list and were not taken back, one per website. One that asked
  // not to be contacted since then is in no file downloaded later.
  private members(prospects: Prospect[], marks: Map<string, HandoverMark>, suppressed: Set<string>, batch: string) {
    const seen = new Set(suppressed);
    return prospects.filter(item => { const host = siteHost(item.website); if (marks.get(host)?.batch !== batch || seen.has(host)) return false; seen.add(host); return true; });
  }

  async read(): Promise<HandoverSnapshot> {
    await this.authorize('read');
    const held: Record<HeldReason, number> = { started: 0, suppressed: 0, no_site: 0 };
    if (!['sales', 'segments'].includes(String(await prospectDetailsReady(this.db)))) return { ready: [], held, batches: [], handedOver: {}, results: null, offered: false, connected: false, canHandOver: false, canTakeBack: false };
    const prospects = await this.prospects(), { marks, both, file, connected } = await portfiftyState(this.db, this.scope2()), suppressed = await suppressedHosts(this.db, this.scope2()), standing = await this.standing(prospects, marks, suppressed);
    const canTakeBack = await this.can('campaign.approve'), offered = canTakeBack && handoverEnabled(), canHandOver = offered && connected;
    const countries = new Map<string | null, { id: string; company: string }[]>(), marked: Record<string, CompanyAway> = {};
    for (const item of prospects) {
      const host = siteHost(item.website), state = standing.get(item.id), mark = marks.get(host);
      if (mark) marked[item.id] = { at: mark.at, sent: mark.batch !== null, stage: mark.result?.stage || null, lastContact: mark.result?.last || null, contacted: Boolean(mark.result?.contacted), doNotContact: suppressed.has(host) };
      if (state === 'ready') { const code = countryCode(item.country), list = countries.get(code) || []; list.push({ id: item.id, company: item.company }); countries.set(code, list); }
      else if (state) held[state]++;
    }
    // Companies abroad first (the country with the most on top), then Türkiye, then the ones without a country.
    const rank = (code: string | null) => code === null ? 2 : code === HOME_COUNTRY ? 1 : 0;
    const ready = [...countries].map(([code, companies]) => ({ code, companies })).sort((a, b) => rank(a.code) - rank(b.code) || b.companies.length - a.companies.length || String(a.code).localeCompare(String(b.code)));
    const latest = canHandOver ? [...new Map([...marks.values()].flatMap(mark => mark.batch ? [[mark.batch, mark.at] as const] : []))].map(([id, at]) => ({ id, at, items: this.members(prospects, marks, suppressed, id) })).filter(batch => batch.items.length).sort((a, b) => b.at.localeCompare(a.at)).slice(0, HANDOVER_BATCHES) : [];
    const contacts = latest.length ? await this.contacts(latest.flatMap(batch => batch.items)) : [];
    // What the last results file said about the companies on this list.
    const onList = new Map(prospects.map(item => [siteHost(item.website), item])), matched = file && canHandOver ? file.companies.filter(item => onList.has(item.host)) : [];
    const stages = Object.fromEntries((Object.keys(RESULT_STAGES) as ResultStage[]).map(stage => [stage, matched.filter(item => item.stage === stage).length])) as Record<ResultStage, number>;
    const results = file && canHandOver ? { at: file.at, companies: file.companies.length, matched: matched.length, stages, doNotContact: file.doNotContact, noSite: file.noSite,
      both: matched.flatMap(item => { const why = both.get(item.host), { id, company } = onList.get(item.host)!; return why ? [{ id, company, stage: item.stage, why }] : []; }) } : null;
    return { ready, held, handedOver: marked, results, offered, connected, canHandOver, canTakeBack, batches: latest.map(({ id, at, items }) => { const hosts = new Set(items.map(item => siteHost(item.website))); return { id, at, companies: items.length, contacts: contacts.filter(contact => hosts.has(contact.host)).length }; }) };
  }

  // Whether this project uses PortFifty next to Ryzevo. Off until the team says so.
  async connect(raw: Json) {
    await this.authorize('campaign.approve');
    const on = raw.on === true; if (on) this.requireSwitch();
    await this.db.transaction(async () => { await this.event('', on ? 'portfifty_on' : 'portfifty_off', {}, await this.moment()); await this.audit(`prospect.portfifty.${on ? 'on' : 'off'}`); });
    return await this.read();
  }
  private requireSwitch() { if (!handoverEnabled()) throw new MarketingStoreError('PortFifty bölümü bu sunucuda kapalı (PLATFORM_PORTFIFTY_HANDOVER_ENABLED).', 409); }
  private async requireOpen() {
    this.requireSwitch();
    if (!(await portfiftyState(this.db, this.scope2())).connected) throw new MarketingStoreError('Bu projede PortFifty kapalı. Satış ayarları → “PortFifty ile birlikte kullan” bölümünden açın.', 409);
  }
  // Marks the chosen companies; from here on Ryzevo writes to none of them.
  async handOver(raw: Json) {
    await this.authorize('campaign.approve'); await this.requireOpen();
    const ids = new Set(Array.isArray(raw.ids) ? raw.ids.filter(id => typeof id === 'string') as string[] : []);
    if (!ids.size || ids.size > PROSPECT_LIMITS.prospects) throw new MarketingStoreError('Aktarılacak firmaları seçin.');
    await this.db.transaction(async () => {
      const prospects = await this.prospects(), standing = await this.standing(prospects, await handedOver(this.db, this.scope2()), await suppressedHosts(this.db, this.scope2())), chosen = prospects.filter(item => ids.has(item.id) && standing.get(item.id) === 'ready');
      if (chosen.length !== ids.size) throw new MarketingStoreError('Seçtiğiniz firmalardan bazıları artık aktarılamıyor. Liste yenilendi; yeniden seçin.', 409);
      const batch = `handover_${randomUUID()}`, at = await this.moment();
      for (const item of chosen) await this.event(item.id, 'handover', { to: 'portfifty', batch, host: siteHost(item.website) }, at);
      await this.audit(`prospect.handover:${chosen.length}`);
    });
    return await this.read();
  }
  // The results file PortFifty exports: how far each of its companies got. The new file takes the place of the last one, so
  // the same file twice changes nothing. A company that asks not to be contacted goes on Ryzevo's own list for good.
  async loadResults(raw: Json) {
    await this.authorize('campaign.approve'); await this.requireOpen();
    const { companies, noSite } = readResults(raw.csv), stopped = companies.filter(item => item.doNotContact);
    await this.db.transaction(async () => {
      const prospects = await this.prospects(), started = await this.started(prospects), here = new Map<string, string[]>();
      for (const item of prospects) { const host = siteHost(item.website); if (host && started.has(host)) here.set(host, [...here.get(host) || [], item.id]); }
      const known = new Set((await this.db.prepare('SELECT host FROM platform_prospect_suppressions WHERE organization_id=? AND project_id=?').all(...this.args()) as { host: string }[]).map(row => row.host));
      for (const item of stopped) if (!known.has(item.host)) await suppressProspectHost(this.db, this.scope2(), `https://${item.host}`, 'portfifty');
      const at = await this.moment();
      await this.db.prepare("DELETE FROM platform_prospect_events WHERE organization_id=? AND project_id=? AND kind='portfifty_results'").run(...this.args());
      await this.event('', 'portfifty_results', { companies: companies.map(({ host, stage, last, contacted }): PortfiftyCompany => ({ host, stage, last, contacted, ...(here.has(host) ? { here: here.get(host) } : {}) })), doNotContact: stopped.length, noSite }, at);
      await this.audit(`prospect.handover.results:${companies.length}`);
    });
    return await this.read();
  }
  // The sale goes on in Ryzevo after all.
  async takeBack(raw: Json) {
    await this.authorize('campaign.approve');
    await this.db.transaction(async () => {
      const row = typeof raw.id === 'string' ? await this.db.prepare('SELECT id,website FROM platform_prospects WHERE id=? AND organization_id=? AND project_id=?').get(raw.id, ...this.args()) as { id: string; website: string } | undefined : undefined;
      if (!row) throw new MarketingStoreError('Aday bulunamadı.', 404);
      const host = siteHost(row.website), mark = (await handedOver(this.db, this.scope2())).get(host);
      if (!mark) throw new MarketingStoreError('Bu firma PortFifty’de değil.', 409);
      await this.event(row.id, 'handover_undone', { batch: mark.batch, host }, await this.moment());
      await this.audit('prospect.handover.undo');
    });
    return await this.read();
  }

  // ---- The two files ----
  async file(raw: Json): Promise<HandoverFile> {
    await this.authorize('campaign.approve');
    const kind = raw.kind === 'companies' || raw.kind === 'contacts' ? raw.kind : null, tr = raw.lang !== 'en', separator = tr ? ';' : ',';
    const marks = await handedOver(this.db, this.scope2()), items = typeof raw.batch === 'string' ? this.members(await this.prospects(), marks, await suppressedHosts(this.db, this.scope2()), raw.batch) : [];
    if (!kind || !items.length) throw new MarketingStoreError('Bu aktarımda indirilecek firma yok.', 404);
    const contacts = await this.contacts(items), day = marks.get(siteHost(items[0].website))!.at.slice(0, 10);
    const rows = kind === 'companies' ? await this.companyRows(items, contacts, tr) : contacts.map(item => [item.first, item.last, item.email, item.phone, item.job, item.host, tr ? (item.switchboard ? 'Evet' : 'Hayır') : item.switchboard ? 'Yes' : 'No']);
    const header = kind === 'companies' ? (tr ? ['Firma', 'Web sitesi', 'Ülke', 'Şehir', 'Sektör', 'Notlar', 'Kaynak'] : ['Company', 'Website', 'Country', 'City', 'Industry', 'Notes', 'Source'])
      : tr ? ['Ad', 'Soyad', 'E-posta', 'Telefon', 'Görev', 'Şirket', 'Santral'] : ['First name', 'Last name', 'Email', 'Phone', 'Job title', 'Company', 'Switchboard'];
    await this.audit(`prospect.handover.file:${kind}`);
    return { name: `portfifty-${kind === 'companies' ? (tr ? '1-sirketler' : '1-companies') : tr ? '2-kisiler' : '2-contacts'}-${day}.csv`, csv: csvText([header, ...rows], separator), rows: rows.length };
  }
  // The notes are facts with their source. PortFifty's AI writes from them, so nothing goes in that the company itself
  // should not read.
  private async companyRows(items: Prospect[], contacts: Contact[], tr: boolean) {
    const t = (a: string, b: string) => tr ? a : b, idx = tr ? 0 : 1;
    const insights = new Map((await this.db.prepare('SELECT prospect_id,city,category,signals_json FROM platform_prospect_insights WHERE organization_id=? AND project_id=?').all(...this.args()) as Insight[]).map(row => [row.prospect_id, row]));
    const wishes = JSON.parse((await this.db.prepare('SELECT signals_json FROM platform_prospect_settings WHERE organization_id=? AND project_id=?').get(...this.args()) as { signals_json: string } | undefined)?.signals_json || '{}') as FinderSettings['signals'];
    return items.map(item => {
      const insight = insights.get(item.id), code = countryCode(item.country);
      // Only what the team marked as an opening for its own offer ("Signals for my offer").
      const seen = (JSON.parse(insight?.signals_json || '[]') as Signal[]).filter(signal => signal.present !== null && wishes[signal.key] === (signal.present ? 'present' : 'missing')).map(signal => SIGNALS[signal.key][signal.present ? 'yes' : 'no'][idx]);
      const sources = [...new Set(contacts.filter(contact => contact.host === siteHost(item.website) && contact.source).map(contact => SOURCES[contact.source!][idx]))];
      const notes = [
        item.reason && `${t('Neden uygun', 'Why they fit')}: ${item.reason}`,
        item.evidence && `${t('Kendi sitesinden', 'From their own site')} (${[item.source_url, item.checked_at?.slice(0, 10)].filter(Boolean).join(', ')}): “${item.evidence}”`,
        seen.length && `${t('Sitelerinde teklifimizle ilgili görülen', 'Seen on their site, about our offer')}: ${seen.join(' ')}`,
        item.contact_role && `${t('Önerilen temas rolü', 'Suggested contact role')}: ${item.contact_role}`,
        !code && item.country && `${t('Ülke, yazıldığı gibi', 'Country as written')}: ${item.country}`,
        sources.length && `${t('Kişi bilgisinin kaynağı', 'Where the person’s details came from')}: ${sources.join(', ')}`,
      ].filter(Boolean).join('\n');
      return [item.company, item.website, code || '', insight?.city || '', item.sector || insight?.category || '', notes, 'Ryzevo'];
    });
  }
  // One row for the company itself (its general address and its phone) and one for every person Hunter found with a name.
  // Left out: guessed addresses, personal mailboxes and addresses that opted out or bounced here.
  private async contacts(items: Prospect[]): Promise<Contact[]> {
    const own = await this.db.prepare('SELECT prospect_id,kind,value FROM platform_prospect_contacts WHERE organization_id=? AND project_id=? ORDER BY found_at').all(...this.args()) as { prospect_id: string; kind: string; value: string }[];
    const extra = await extraContacts(this.db, this.scope2());
    const blocked = new Set((await this.db.prepare('SELECT email_key FROM platform_email_blocks WHERE organization_id=? AND project_id=?').all(...this.args()) as { email_key: string }[]).map(row => row.email_key));
    const usable = (value: string) => { const email = emailAddress(value); return email && !PERSONAL_MAIL.test(email) && !blocked.has(emailIdentity(this.scope2(), this.key, 'email', [email])) ? email : ''; };
    const rows: Contact[] = [];
    for (const item of items) {
      const host = siteHost(item.website), more = extra.filter(row => row.prospectId === item.id).map(row => row.contact), mails = more.filter(contact => contact.kind === 'email');
      // Notes read "Name · Position" (Hunter), "Name · Position · site" (picked from the site) or just the name.
      const person = (note: string) => { const [full, ...rest] = note.split(' · '), from = rest[rest.length - 1]; return full.includes(' ') ? { ...splitName(full), full, job: rest.filter(part => part !== 'site' && part !== 'tanıdık')[0] || '', source: from === 'site' ? 'site' as const : from === 'tanıdık' ? 'network' as const : 'team' as const } : null; };
      const found = mails.filter(contact => contact.source === 'import' || contact.source === 'hunter' && (contact.confidence ?? 100) >= HUNTER_CONFIDENCE);
      const people = found.flatMap(contact => { const who = contact.source === 'hunter' && contact.person ? person(contact.note) : null, email = who ? usable(contact.value) : ''; return who && email ? [{ ...who, email }] : []; });
      // The general address: published by the company first, then from a list or Hunter; a person's only when no name is known.
      const general = [...own.filter(row => row.prospect_id === item.id && row.kind === 'email').map(row => ({ value: row.value, source: null })),
        ...found.filter(contact => !contact.person).map(contact => ({ value: contact.value, source: null })),
        ...found.filter(contact => contact.person && !(contact.source === 'hunter' && person(contact.note))).map(contact => ({ value: contact.value, source: contact.source === 'hunter' ? 'hunter' as const : 'import' as const }))]
        .map(address => ({ ...address, value: usable(address.value) })).find(address => address.value);
      // PortFifty can call only a number with its country code. A number the company publishes itself (its site, its listing
      // on the map) is its switchboard; one from the team's own list may be anybody's.
      const phones = [...own.filter(row => row.prospect_id === item.id && row.kind === 'phone').map(row => ({ value: row.value, switchboard: true })), ...more.filter(contact => contact.kind === 'phone').map(contact => ({ value: contact.value, switchboard: false }))].map(entry => ({ ...entry, value: entry.value.replace(/^00/, '+') }));
      const { value: phone, switchboard } = phones.find(entry => entry.value.startsWith('+')) || phones[0] || { value: '', switchboard: false };
      if (general || phone) {
        // The decision maker the team picked, by name; the guessed address itself stays here. Otherwise the company's
        // team. The suggested role is a suggestion, not this person's position, so it stays in the company's notes.
        const picked = mails.filter(contact => contact.source === 'guess').map(contact => person(contact.note)).filter(who => who && !people.some(other => other.full === who.full)).pop();
        rows.push({ host, email: general?.value || '', phone, switchboard, ...(picked ? { first: picked.first, last: picked.last, job: picked.job, source: picked.source }
          : { first: `${item.company.slice(0, 90).trim()} ${countryCode(item.country) === HOME_COUNTRY ? 'Ekibi' : 'Team'}`, last: '', job: '', source: general?.source || null }) });
      }
      for (const who of people) rows.push({ host, first: who.first, last: who.last, email: who.email, phone: '', switchboard: false, job: who.job, source: 'hunter' });
    }
    return rows;
  }
}
