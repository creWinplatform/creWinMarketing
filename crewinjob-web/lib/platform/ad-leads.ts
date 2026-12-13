import type { Db } from '../db/client';
import 'server-only';
import { randomUUID } from 'node:crypto';
import { MarketingStoreError } from './errors';
import { PlatformRepository } from './repository';
import { ProjectAds, metaAdsGraph, type AdGraph } from './ad-manager';
import { decryptCredentials, encryptCredentials } from './credential-envelope';
import type { MarketingScope } from './marketing-store';

// Leads from Meta lead ads (instant forms). Ryzevo fetches the answers people gave in a plan's form, keeps them encrypted
// with the project's credentials key, and shows them to the people who manage the project's ad connections. Fetching
// runs every half hour in the worker for plans on Meta and on "Şimdi çek"; leads older than keepDays are deleted.
// Nothing is sent to anyone from here: the team contacts the person itself.
export const AD_LEAD_LIMITS = { keepDays: 180, pages: 10, perPage: 100, everyMinutes: 30, manualPerDay: 60, answers: 20, answerChars: 500 } as const;
export const AD_LEAD_STATES = ['new', 'contacted', 'won', 'lost'] as const;
export type AdLeadState = typeof AD_LEAD_STATES[number];
export type AdLeadView = { id: string; planId: string; leadAt: string; state: AdLeadState; answers: { name: string; value: string }[]; adRef: string | null; updatedAt: string };
export type AdLeadsView = { planId: string; formId: string | null; syncedAt: string | null; keepDays: number; leads: AdLeadView[]; canSync: boolean };
type Row = { id: string; plan_id: string; provider_lead_id: string; form_id: string; provider_ad_id: string | null; encrypted_answers: string; state: AdLeadState; lead_at: string; updated_at: string };
type PlanRow = { id: string; lead_form_id: string | null; leads_synced_at: string | null; state: string; approved_by: string | null; organization_id: string; project_id: string };
type Scope = { subject: string; organizationId: string; projectId: string };

const args = (scope: Pick<Scope, 'organizationId' | 'projectId'>) => [scope.organizationId, scope.projectId] as const;
const clean = (value: unknown, max: number) => String(value ?? '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max);

// One form's leads since the last one stored (an hour of overlap; duplicates are skipped by Meta's lead id).
export async function syncPlanLeads(db: Db, key: string, scope: Scope, planId: string, graph: AdGraph = metaAdsGraph, now = new Date()): Promise<number> {
  const access = await new ProjectAds(db, scope, key, graph, 'meta').planAccess(planId), formId = access.plan.leadForm?.formId;
  if (!access.plan.leadForm) throw new MarketingStoreError('Bu plan bir form reklamı değil.', 409);
  if (!formId) throw new MarketingStoreError('Planın formu Meta’da henüz oluşturulmamış.', 409);
  const last = await db.prepare('SELECT MAX(lead_at) AS at FROM platform_ad_leads WHERE organization_id=? AND project_id=? AND plan_id=?').get(...args(scope), planId) as { at: string | null } | undefined;
  const since = last?.at ? Math.floor(Date.parse(last.at) / 1000) - 3600 : 0;
  const found: { id: string; created_time: string; ad_id: string | null; answers: { name: string; value: string }[] }[] = [];
  let after = '';
  try {
    for (let page = 0; page < AD_LEAD_LIMITS.pages; page++) {
      const value = await graph('GET', `${formId}/leads`, access.token, { fields: 'id,created_time,ad_id,form_id,field_data', limit: String(AD_LEAD_LIMITS.perPage),
        ...(since > 0 ? { filtering: JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: since }]) } : {}), ...(after ? { after } : {}) });
      for (const item of (Array.isArray(value.data) ? value.data : []) as Record<string, unknown>[]) {
        const id = typeof item.id === 'string' && /^\d{1,30}$/.test(item.id) ? item.id : '', at = Date.parse(String(item.created_time || ''));
        if (!id || Number.isNaN(at)) continue;
        const answers = (Array.isArray(item.field_data) ? item.field_data : []).slice(0, AD_LEAD_LIMITS.answers).map(field => {
          const entry = (field && typeof field === 'object' ? field : {}) as { name?: unknown; values?: unknown };
          return { name: clean(entry.name, 60), value: clean(Array.isArray(entry.values) ? entry.values.join(', ') : entry.values, AD_LEAD_LIMITS.answerChars) };
        }).filter(answer => answer.name);
        found.push({ id, created_time: new Date(at).toISOString(), ad_id: typeof item.ad_id === 'string' && /^\d{1,25}$/.test(item.ad_id) ? item.ad_id : null, answers });
      }
      const paging = (value.paging && typeof value.paging === 'object' ? value.paging : {}) as { next?: unknown; cursors?: { after?: unknown } };
      after = typeof paging.cursors?.after === 'string' ? paging.cursors.after : '';
      if (!paging.next || !after) break;
    }
  } catch (error) {
    if (error instanceof MarketingStoreError) throw error;
    throw new MarketingStoreError('Meta’dan form kayıtları okunamadı. Erişim anahtarında leads_retrieval izni ve sayfada reklamveren rolü olmalı.', 502);
  }
  const stamp = now.toISOString();
  return await db.transaction(async () => {
    let added = 0;
    for (const lead of found) {
      if (await db.prepare('SELECT 1 FROM platform_ad_leads WHERE organization_id=? AND project_id=? AND provider_lead_id=?').get(...args(scope), lead.id)) continue;
      const id = `adlead_${randomUUID()}`;
      await db.prepare("INSERT INTO platform_ad_leads(id,organization_id,project_id,plan_id,provider_lead_id,form_id,provider_ad_id,encrypted_answers,state,lead_at,fetched_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'new',?,?,?)")
        .run(id, ...args(scope), planId, lead.id, formId, lead.ad_id, encryptCredentials({ answers: lead.answers }, key, scope.organizationId, scope.projectId, id), lead.created_time, stamp, stamp);
      added++;
    }
    await db.prepare('DELETE FROM platform_ad_leads WHERE organization_id=? AND project_id=? AND lead_at<?').run(...args(scope), new Date(now.getTime() - AD_LEAD_LIMITS.keepDays * 86_400_000).toISOString());
    await db.prepare('UPDATE platform_ad_plans SET leads_synced_at=? WHERE id=? AND organization_id=? AND project_id=?').run(stamp, planId, ...args(scope));
    if (added) await db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)').run(scope.subject, ...args(scope), 'ads.leads.fetched', stamp);
    return added;
  });
}

// Worker: Meta lead plans whose leads were not fetched in the last half hour, a few per run, each as the person who
// approved the plan (only while that person still manages the project's ad connections). A failure waits for the next turn.
export async function runAdLeadSync(db: Db, key: string, graph: AdGraph = metaAdsGraph, now = new Date(), limit = 5): Promise<number> {
  let plans: PlanRow[];
  try {
    plans = await db.prepare(`SELECT id,lead_form_id,leads_synced_at,state,approved_by,organization_id,project_id FROM platform_ad_plans
      WHERE provider='meta' AND lead_form_id IS NOT NULL AND state IN ('created','active','paused') AND end_date>=? AND (leads_synced_at IS NULL OR leads_synced_at<?)
      ORDER BY leads_synced_at LIMIT ?`).all(new Date(now.getTime() - 14 * 86_400_000).toISOString().slice(0, 10), new Date(now.getTime() - AD_LEAD_LIMITS.everyMinutes * 60_000).toISOString(), limit) as PlanRow[];
  } catch { return 0; } // schema 88 not applied yet
  let added = 0;
  for (const plan of plans) {
    const scope = { subject: plan.approved_by || '', organizationId: plan.organization_id, projectId: plan.project_id };
    try {
      if (!scope.subject || !await new PlatformRepository(db).can(scope.subject, ...args(scope), 'connections.manage')) throw new Error('no rights');
      added += await syncPlanLeads(db, key, scope, plan.id, graph, now);
    } catch { try { await db.prepare('UPDATE platform_ad_plans SET leads_synced_at=? WHERE id=?').run(now.toISOString(), plan.id); } catch { /* next turn */ } }
  }
  return added;
}

export class AdLeads {
  private repo: PlatformRepository;
  constructor(private db: Db, private scope: MarketingScope, private key: string, private graph: AdGraph = metaAdsGraph) { this.repo = new PlatformRepository(db); }
  private args() { return args(this.scope); }
  // A person's answers: only for those who manage the project's ad connections (the same people who fetch them).
  private async authorize() {
    if (!await this.repo.can(this.scope.subject, ...this.args(), 'connections.manage') || (await this.repo.workspace(this.scope.subject, ...this.args()))?.project.productPack !== 'standard')
      throw new MarketingStoreError('Form kayıtlarına erişim reddedildi.', 403);
  }
  private async plan(id: unknown) {
    const plan = typeof id === 'string' ? await this.db.prepare("SELECT id,lead_form_id,leads_synced_at FROM platform_ad_plans WHERE id=? AND organization_id=? AND project_id=? AND provider='meta'").get(id, ...this.args()) as { id: string; lead_form_id: string | null; leads_synced_at: string | null } | undefined : undefined;
    if (!plan) throw new MarketingStoreError('Reklam planı bulunamadı.', 404);
    return plan;
  }
  async list(planId: unknown): Promise<AdLeadsView> {
    await this.authorize(); const plan = await this.plan(planId);
    const rows = await this.db.prepare('SELECT * FROM platform_ad_leads WHERE organization_id=? AND project_id=? AND plan_id=? ORDER BY lead_at DESC LIMIT 500').all(...this.args(), plan.id) as Row[];
    return { planId: plan.id, formId: plan.lead_form_id, syncedAt: plan.leads_synced_at, keepDays: AD_LEAD_LIMITS.keepDays, canSync: Boolean(plan.lead_form_id),
      leads: rows.map(row => {
        let answers: AdLeadView['answers'] = [];
        try { answers = decryptCredentials<{ answers: AdLeadView['answers'] }>(row.encrypted_answers, this.key, ...this.args(), row.id).answers; } catch { answers = []; }
        return { id: row.id, planId: row.plan_id, leadAt: row.lead_at, state: row.state, answers, adRef: row.provider_ad_id, updatedAt: row.updated_at };
      }) };
  }
  async sync(planId: unknown): Promise<AdLeadsView & { added: number }> {
    await this.authorize(); const plan = await this.plan(planId), period = new Date().toISOString().slice(0, 10);
    await this.db.transaction(async () => {
      const used = await this.db.prepare("SELECT count FROM platform_usage WHERE organization_id=? AND project_id=? AND period=? AND resource='ad_lead_sync'").get(...this.args(), period) as { count: number } | undefined;
      if ((used?.count || 0) >= AD_LEAD_LIMITS.manualPerDay) throw new MarketingStoreError('Bugünkü form kaydı çekme sınırına ulaşıldı; kayıtlar yarım saatte bir kendiliğinden de gelir.', 429);
      await this.db.prepare("INSERT INTO platform_usage VALUES(?,?,?,'ad_lead_sync',1) ON CONFLICT(organization_id,project_id,period,resource) DO UPDATE SET count=count+1").run(...this.args(), period);
    });
    const added = await syncPlanLeads(this.db, this.key, this.scope, plan.id, this.graph);
    return { ...await this.list(plan.id), added };
  }
  // The team's own follow-up state; Meta is not told.
  async update(raw: Record<string, unknown>): Promise<AdLeadsView> {
    await this.authorize();
    if (!AD_LEAD_STATES.includes(raw.state as AdLeadState)) throw new MarketingStoreError('Geçersiz kayıt durumu.');
    const row = typeof raw.id === 'string' ? await this.db.prepare('SELECT plan_id FROM platform_ad_leads WHERE id=? AND organization_id=? AND project_id=?').get(raw.id, ...this.args()) as { plan_id: string } | undefined : undefined;
    if (!row) throw new MarketingStoreError('Form kaydı bulunamadı.', 404);
    await this.db.prepare('UPDATE platform_ad_leads SET state=?,updated_at=?,updated_by=? WHERE id=?').run(raw.state as string, new Date().toISOString(), this.scope.subject, raw.id as string);
    return await this.list(row.plan_id);
  }
  // A person who asks to be forgotten: their answers are deleted here (Meta keeps its own copy under its own terms).
  async remove(raw: Record<string, unknown>): Promise<AdLeadsView> {
    await this.authorize();
    const row = typeof raw.id === 'string' ? await this.db.prepare('SELECT plan_id FROM platform_ad_leads WHERE id=? AND organization_id=? AND project_id=?').get(raw.id, ...this.args()) as { plan_id: string } | undefined : undefined;
    if (!row) throw new MarketingStoreError('Form kaydı bulunamadı.', 404);
    await this.db.prepare('DELETE FROM platform_ad_leads WHERE id=?').run(raw.id as string);
    await this.db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)').run(this.scope.subject, ...this.args(), 'ads.leads.deleted', new Date().toISOString());
    return await this.list(row.plan_id);
  }
}
