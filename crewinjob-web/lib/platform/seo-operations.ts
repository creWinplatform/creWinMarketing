import { forEachSeries, mapSeries } from '../db/async-array';
import type { Db } from '../db/client';
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { auditPublicPage, discoverSiteUrls, type AuditFinding, type PageAudit } from '../site-audit';
import { translateMessage } from '../i18n/messages';
import type { MarketingScope } from './marketing-store';
import { MarketingStoreError } from './errors';
import { PlatformRepository } from './repository';
import { ProjectOperations } from './operations';
import { compassSiteReceipt } from './guidance';
import { coachState } from './coach-compass';
import { developerTask, rankAuditFindings } from './seo-impact';
import { readSearchConsoleTotals, type SearchConsoleTotalsReader } from './search-console-queries';
import { isBrandSearch, pageFinding, readStoredSearch } from './seo-search-pages';
import { decryptCredentials, encryptCredentials, type StoredCredentials } from './credential-envelope';
import { refreshGoogleCredentials } from './google-client';
import { searchDropped, SEO_SCAN_MAX_PAGES, SEO_SCHEDULE_DAYS, type SeoScheduleView, type SeoSearchWatchView, type SeoFindingEvent, type SeoFindingState, type SeoFindingView, type SeoAiSearchView, type SeoOpportunitiesSnapshot, type SeoOpportunity, type SeoOperationsSnapshot, type SeoScanView } from './seo-operations-types';
import { ryzevoFeature } from './ryzevo-features';

type Scan={id:string;origin:string;source:'sitemap'|'homepage_links';discovered:number;state:'running'|'completed'|'cancelled';started_via:'manual'|'schedule';started_by:string;started_at:string;updated_at:string;finished_at:string|null};
type Page={scan_id:string;position:number;url:string;state:string;lease_token:string|null;lease_until:string|null;attempts:number};
type Finding={id:string;finding_key:string;url:string;category:string;title:string;priority:'high'|'medium'|'low';detail:string;recommendation:string;evidence:string;state:SeoFindingState;first_seen_at:string;last_seen_at:string;last_scan_id:string;fixed_at:string|null;task_id:string|null;revision:number};
export type SeoDependencies={audit?:(url:string)=>Promise<PageAudit>;discover?:typeof discoverSiteUrls};
const LEASE_MS=90000,MAX_ATTEMPTS=2,STALE_MS=120000;
// robots.txt and sitemap checks describe the whole site, so they are tracked once per origin, not once per page.
const SITE_WIDE=new Set(['robots.txt doğrulanamadı','Sitemap doğrulanamadı','AI arama botları engelli','llms.txt bulunamadı']);
const normalize=(value:string)=>{const url=new URL(value);url.hash='';return url.toString();};
const keyOf=(url:string,finding:Pick<AuditFinding,'category'|'title'>)=>createHash('sha256').update(`${url}\n${finding.category}\n${finding.title}`).digest('hex');

// SEO operations: multi-page scans of the project's own public site, findings kept across scans with their history.
// Scans read public HTML only; nothing on the site is changed and nothing is published.
export class SeoOperations{
  repo:PlatformRepository;audit:(url:string)=>Promise<PageAudit>;discover:typeof discoverSiteUrls;
  constructor(public db:Db,public scope:MarketingScope,dependencies:SeoDependencies={}){this.repo=new PlatformRepository(db);this.audit=dependencies.audit||auditPublicPage;this.discover=dependencies.discover||discoverSiteUrls;}
  args(){return [this.scope.organizationId,this.scope.projectId] as const;}
  private async can(permission:'read'|'content.write'|'connections.manage'){return await this.repo.can(this.scope.subject,...this.args(),permission);}
  private async project(){return (await this.repo.workspace(this.scope.subject,...this.args()))?.project;}
  async authorize(permission:'read'|'content.write'='read'){
    if(!await this.can('read')||!ryzevoFeature((await this.project())?.productPack,'seo_ops'))throw new MarketingStoreError('SEO operasyonu için standart proje erişimi gerekli.',403);
    if(!await this.can(permission))throw new MarketingStoreError('Bu işlem için içerik yazma yetkisi gerekir.',403);
  }
  private async origin(){const website=(await this.project())?.website;try{return website?new URL(website).origin:null;}catch{return null;}}
  private async audit_(operation:string){await this.db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)').run(this.scope.subject,...this.args(),operation,new Date().toISOString());}
  private async running(){return await this.db.prepare("SELECT * FROM platform_seo_scans WHERE organization_id=? AND project_id=? AND state='running' ORDER BY started_at DESC LIMIT 1").get(...this.args()) as Scan|undefined;}
  private async latest(){return await this.db.prepare('SELECT * FROM platform_seo_scans WHERE organization_id=? AND project_id=? ORDER BY started_at DESC,rowid DESC LIMIT 1').get(...this.args()) as Scan|undefined;}
  private async event(findingId:string,kind:SeoFindingEvent['kind'],scanId:string|null,actor:string|null,at=new Date().toISOString()){await this.db.prepare('INSERT INTO platform_seo_finding_events(finding_id,organization_id,project_id,kind,scan_id,actor_id,at) VALUES(?,?,?,?,?,?,?)').run(findingId,...this.args(),kind,scanId,actor,at);}
  // Starts a scan of up to SEO_SCAN_MAX_PAGES pages from the sitemap (or home-page links). One audit unit per scan.
  async start(via:'manual'|'schedule'='manual'){
    await this.authorize('content.write');const origin=await this.origin();if(!origin)throw new MarketingStoreError('Önce proje ayarlarında web sitesi adresini girin.',409);
    if(await this.running())return await this.read();
    const operations=new ProjectOperations(this.db,this.scope),reservation=await operations.reserveAi('audits');let completed=false;
    try{
      let found:Awaited<ReturnType<typeof discoverSiteUrls>>;
      try{found=await this.discover(origin,SEO_SCAN_MAX_PAGES);}catch{throw new MarketingStoreError('Sitenin sayfaları bulunamadı. Adresin herkese açık olduğunu kontrol edin.',502);}
      const urls=[...new Set(found.urls.map(normalize).filter(url=>new URL(url).origin===origin))].slice(0,SEO_SCAN_MAX_PAGES);
      if(!urls.length)throw new MarketingStoreError('Sitenin sayfaları bulunamadı. Adresin herkese açık olduğunu kontrol edin.',502);
      await this.db.transaction(async ()=>{
        await this.authorize('content.write');if(await this.running())throw new MarketingStoreError('Bu proje için zaten süren bir tarama var.',409);
        const id=`seoscan_${randomUUID()}`,now=new Date().toISOString();
        await this.db.prepare("INSERT INTO platform_seo_scans(id,organization_id,project_id,origin,source,discovered,state,started_via,started_by,started_at,updated_at) VALUES(?,?,?,?,?,?,'running',?,?,?,?)").run(id,...this.args(),origin,found.source,found.discoveredCount,via,this.scope.subject,now,now);
        const insert=this.db.prepare("INSERT INTO platform_seo_scan_pages(scan_id,organization_id,project_id,position,url,state) VALUES(?,?,?,?,?,'pending')");
        await forEachSeries(urls, async (url,index)=>await insert.run(id,...this.args(),index,url));
        await operations.completeAi(reservation);completed=true;await this.audit_(via==='schedule'?'seo.scan.scheduled':'seo.scan.start');
      });
    }catch(error){if(!completed){try{await operations.refundAi(reservation);}catch{console.error('platform_usage_release_failed');}}throw error;}
    return await this.read();
  }
  // Audits the next page of the running scan. Safe to call from several tabs and from the worker: each page is leased.
  async step(){
    await this.authorize('content.write');const token=randomUUID();
    const claimed=await this.db.transaction(async ()=>{
      const scan=await this.running();if(!scan)return null;
      if(scan.origin!==await this.origin()){await this.cancelScan(scan.id);return null;}
      const now=new Date(),page=await this.db.prepare("SELECT * FROM platform_seo_scan_pages WHERE scan_id=? AND (state='pending' OR state='running' AND lease_until<?) ORDER BY position LIMIT 1").get(scan.id,now.toISOString()) as Page|undefined;
      if(!page){await this.finalize(scan.id);return null;}
      if(page.attempts>=MAX_ATTEMPTS){await this.db.prepare("UPDATE platform_seo_scan_pages SET state='failed',error='attempts',lease_token=NULL,lease_until=NULL,checked_at=? WHERE scan_id=? AND url=?").run(now.toISOString(),scan.id,page.url);return {scan,page:null};}
      await this.db.prepare("UPDATE platform_seo_scan_pages SET state='running',lease_token=?,lease_until=?,attempts=attempts+1 WHERE scan_id=? AND url=?").run(token,new Date(now.getTime()+LEASE_MS).toISOString(),scan.id,page.url);
      await this.db.prepare('UPDATE platform_seo_scans SET updated_at=? WHERE id=?').run(now.toISOString(),scan.id);
      return {scan,page};
    });
    if(!claimed)return await this.read();
    if(!claimed.page){await this.db.transaction(async ()=>await this.settle(claimed.scan.id));return await this.read();}
    let result:PageAudit|null=null,failure='';
    try{result=await this.audit(claimed.page.url);}catch(error){failure=(error instanceof Error?error.message:'audit').slice(0,200);}
    await this.db.transaction(async ()=>{
      const page=await this.db.prepare('SELECT * FROM platform_seo_scan_pages WHERE scan_id=? AND url=?').get(claimed.scan.id,claimed.page!.url) as Page|undefined,scan=await this.db.prepare('SELECT * FROM platform_seo_scans WHERE id=?').get(claimed.scan.id) as Scan;
      if(!page||page.lease_token!==token||page.state!=='running'||scan.state!=='running')return;
      const now=new Date().toISOString();
      if(!result){await this.db.prepare("UPDATE platform_seo_scan_pages SET state=?,error=?,lease_token=NULL,lease_until=NULL,checked_at=? WHERE scan_id=? AND url=?").run(page.attempts>=MAX_ATTEMPTS?'failed':'pending',failure,now,scan.id,page.url);}
      else{await this.record(scan,page.url,result,now);await this.db.prepare("UPDATE platform_seo_scan_pages SET state='done',http_status=?,findings=?,error=NULL,lease_token=NULL,lease_until=NULL,checked_at=? WHERE scan_id=? AND url=?").run(result.httpStatus,result.findings.length,now,scan.id,page.url);}
      await this.db.prepare('UPDATE platform_seo_scans SET updated_at=? WHERE id=?').run(now,scan.id);
      await this.settle(scan.id);
    });
    return await this.read();
  }
  private async settle(scanId:string){const left=(await this.db.prepare("SELECT COUNT(*) n FROM platform_seo_scan_pages WHERE scan_id=? AND state IN ('pending','running')").get(scanId) as {n:number}).n;if(!left)await this.finalize(scanId);}
  // Upserts this page's findings: new ones are detected, fixed ones that came back are reopened, ignored ones stay ignored.
  private async record(scan:Scan,pageUrl:string,result:PageAudit,now:string){
    const select=this.db.prepare('SELECT * FROM platform_seo_findings WHERE organization_id=? AND project_id=? AND finding_key=?');
    for(const finding of result.findings){
      const url=SITE_WIDE.has(finding.title)?scan.origin:pageUrl,key=keyOf(url,finding),old=await select.get(...this.args(),key) as Finding|undefined;
      if(!old){const id=`seofinding_${randomUUID()}`;
        await this.db.prepare("INSERT INTO platform_seo_findings(id,organization_id,project_id,finding_key,url,category,title,priority,detail,recommendation,evidence,state,first_seen_at,last_seen_at,last_scan_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,'open',?,?,?)").run(id,...this.args(),key,url,finding.category,finding.title,finding.priority,finding.detail,finding.recommendation,finding.evidence,now,now,scan.id);
        await this.event(id,'detected',scan.id,null,now);continue;}
      const reopened=old.state==='fixed';
      await this.db.prepare('UPDATE platform_seo_findings SET priority=?,detail=?,recommendation=?,evidence=?,last_seen_at=?,last_scan_id=?,state=?,fixed_at=?,revision=revision+1 WHERE id=?').run(finding.priority,finding.detail,finding.recommendation,finding.evidence,now,scan.id,reopened?'open':old.state,reopened?null:old.fixed_at,old.id);
      if(reopened)await this.event(old.id,'reopened',scan.id,null,now);
    }
  }
  // A finding counts as fixed only when its page was audited successfully in a completed scan and it no longer appears.
  private async finalize(scanId:string){
    const scan=await this.db.prepare('SELECT * FROM platform_seo_scans WHERE id=?').get(scanId) as Scan;if(scan.state!=='running')return;
    const now=new Date().toISOString(),done=new Set((await this.db.prepare("SELECT url FROM platform_seo_scan_pages WHERE scan_id=? AND state='done'").all(scanId) as {url:string}[]).map(row=>row.url));
    if(done.size)done.add(scan.origin);
    for(const finding of await this.db.prepare("SELECT * FROM platform_seo_findings WHERE organization_id=? AND project_id=? AND state='open' AND last_scan_id<>?").all(...this.args(),scanId) as Finding[]){
      if(!done.has(finding.url))continue;
      await this.db.prepare("UPDATE platform_seo_findings SET state='fixed',fixed_at=?,revision=revision+1 WHERE id=?").run(now,finding.id);await this.event(finding.id,'fixed',scanId,null,now);
    }
    await this.db.prepare("UPDATE platform_seo_scans SET state='completed',finished_at=?,updated_at=? WHERE id=?").run(now,now,scanId);
    // Same receipts as the single-page audit, so the coach and the Compass see that the site was audited.
    if(done.size){const website=(await this.project())?.website||scan.origin,receipt=compassSiteReceipt(website),insert=this.db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)');
      await insert.run(scan.started_by,...this.args(),receipt,now);
      if(!(await this.db.prepare("SELECT COUNT(*) n FROM platform_seo_findings WHERE organization_id=? AND project_id=? AND state='open'").get(...this.args()) as {n:number}).n)await insert.run(scan.started_by,...this.args(),receipt+':clean',now);}
    await this.db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)').run(scan.started_by,...this.args(),'seo.scan.complete',now);
  }
  private async cancelScan(scanId:string){const now=new Date().toISOString();await this.db.prepare("UPDATE platform_seo_scan_pages SET state='skipped',lease_token=NULL,lease_until=NULL WHERE scan_id=? AND state IN ('pending','running')").run(scanId);await this.db.prepare("UPDATE platform_seo_scans SET state='cancelled',finished_at=?,updated_at=? WHERE id=? AND state='running'").run(now,now,scanId);}
  // Cancelling keeps what was found so far; nothing is marked fixed from an incomplete scan.
  async cancel(){await this.authorize('content.write');await this.db.transaction(async ()=>{const scan=await this.running();if(scan){await this.cancelScan(scan.id);await this.audit_('seo.scan.cancel');}});return await this.read();}
  private async finding(id:unknown){const row=typeof id==='string'?await this.db.prepare('SELECT * FROM platform_seo_findings WHERE id=? AND organization_id=? AND project_id=?').get(id,...this.args()) as Finding|undefined:undefined;if(!row)throw new MarketingStoreError('Bulgu bulunamadı.',404);return row;}
  async decide(raw:Record<string,unknown>){
    await this.authorize('content.write');if(raw.decision!=='ignore'&&raw.decision!=='restore')throw new MarketingStoreError('Geçersiz bulgu kararı.');
    return await this.db.transaction(async ()=>{
      await this.authorize('content.write');const row=await this.finding(raw.id);if(raw.expectedRevision!==row.revision)throw new MarketingStoreError('Bulgu başka bir sekmede değişti. Yenileyip tekrar deneyin.',409);
      if(raw.decision==='ignore'&&row.state!=='open'||raw.decision==='restore'&&row.state!=='ignored')throw new MarketingStoreError('Bu bulgu için bu karar verilemez.',409);
      await this.db.prepare('UPDATE platform_seo_findings SET state=?,revision=revision+1 WHERE id=?').run(raw.decision==='ignore'?'ignored':'open',row.id);
      await this.event(row.id,raw.decision==='ignore'?'ignored':'restored',null,this.scope.subject);await this.audit_(`seo.finding.${raw.decision}`);return await this.read();
    });
  }
  // One work item per finding: while its task is open, planning again returns the same task. The site is not changed.
  async plan(raw:Record<string,unknown>){
    await this.authorize('content.write');
    return await this.db.transaction(async ()=>{
      await this.authorize('content.write');const row=await this.finding(raw.id);if(row.state!=='open')throw new MarketingStoreError('Yalnız açık bulgular iş planına eklenebilir.',409);
      const operations=new ProjectOperations(this.db,this.scope),current=row.task_id?(await operations.tasks()).find(task=>task.id===row.task_id&&!['completed','cancelled'].includes(task.status)):undefined;
      if(current)return {created:false,task:current,snapshot:await this.read()};
      const lang=(await this.project())!.language==='en'?'en':'tr',[ranked]=rankAuditFindings([{id:row.id,priority:row.priority,category:row.category,title:row.title,detail:row.detail,recommendation:row.recommendation,evidence:row.evidence}]);
      const task=await operations.saveTask({title:translateMessage(row.title,lang).slice(0,160),dueAt:new Date(Date.now()+86400000).toISOString(),status:'planned',note:[`seo-finding:${row.id}`,developerTask(ranked,row.url,lang,text=>translateMessage(text,lang))].join('\n').slice(0,2000)});
      await this.db.prepare('UPDATE platform_seo_findings SET task_id=?,revision=revision+1 WHERE id=?').run(task.id,row.id);await this.event(row.id,'planned',null,this.scope.subject);await this.audit_('seo.finding.plan');
      return {created:true,task,snapshot:await this.read()};
    });
  }
  async read():Promise<SeoOperationsSnapshot>{
    await this.authorize();const scan=await this.running()||await this.latest(),origin=await this.origin();
    let view:SeoScanView|null=null;
    if(scan){const counts=Object.fromEntries((await this.db.prepare('SELECT state,COUNT(*) n FROM platform_seo_scan_pages WHERE scan_id=? GROUP BY state').all(scan.id) as {state:string;n:number}[]).map(row=>[row.state,row.n]));
      view={id:scan.id,origin:scan.origin,source:scan.source,discovered:scan.discovered,state:scan.state,startedVia:scan.started_via||'manual',startedAt:scan.started_at,finishedAt:scan.finished_at,pages:{total:Object.values(counts).reduce((sum,value)=>sum+value,0),done:counts.done||0,failed:counts.failed||0,pending:(counts.pending||0)+(counts.running||0),skipped:counts.skipped||0}};}
    const rows=await this.db.prepare("SELECT * FROM platform_seo_findings WHERE organization_id=? AND project_id=? ORDER BY CASE state WHEN 'open' THEN 0 WHEN 'fixed' THEN 1 ELSE 2 END,last_seen_at DESC,id LIMIT 400").all(...this.args()) as Finding[];
    const tasks=new Map((await new ProjectOperations(this.db,this.scope).tasks()).map(task=>[task.id,task.status]));
    const events=this.db.prepare('SELECT kind,at,scan_id FROM platform_seo_finding_events WHERE finding_id=? ORDER BY id DESC LIMIT 6');
    const ranked=new Map(rankAuditFindings(rows.map(row=>({id:row.id,priority:row.priority,category:row.category,title:row.title,detail:row.detail,recommendation:row.recommendation,evidence:row.evidence}))).map(item=>[item.id,item]));
    const order={high:0,medium:1,low:2};
    const findings=(await mapSeries(rows, async (row):Promise<SeoFindingView>=>{const rank=ranked.get(row.id)!,status=row.task_id?tasks.get(row.task_id):undefined;
      return {id:row.id,url:row.url,siteWide:SITE_WIDE.has(row.title),category:row.category,title:row.title,priority:row.priority,impact:rank.impact,detail:row.detail,evidence:row.evidence,recommendation:row.recommendation,why:rank.why,how:rank.how,
        state:row.state,firstSeenAt:row.first_seen_at,lastSeenAt:row.last_seen_at,fixedAt:row.fixed_at,revision:row.revision,task:row.task_id&&status?{id:row.task_id,status}:null,
        events:(await events.all(row.id) as {kind:SeoFindingEvent['kind'];at:string;scan_id:string|null}[]).map(item=>({kind:item.kind,at:item.at,scanId:item.scan_id}))};}))
      .sort((a,b)=>Number(a.state!=='open')-Number(b.state!=='open')||order[a.impact]-order[b.impact]||a.url.localeCompare(b.url));
    const counts={open:0,fixed:0,ignored:0} as Record<SeoFindingState,number>;for(const row of rows)counts[row.state]++;
    return {origin,scan:view,counts,findings,maxPages:SEO_SCAN_MAX_PAGES,canWrite:await this.can('content.write'),schedule:await this.scheduleView()};
  }
  private async scheduleRow(){return await this.db.prepare('SELECT * FROM platform_seo_schedules WHERE organization_id=? AND project_id=?').get(...this.args()) as {cadence:'weekly'|'monthly';owner_id:string;next_at:string;last_started_at:string|null;last_error:string|null;search_checked_at:string|null}|undefined;}
  private async scheduleView():Promise<SeoScheduleView>{const row=await this.scheduleRow();return row?{cadence:row.cadence,nextAt:row.next_at,lastStartedAt:row.last_started_at,lastError:row.last_error,ownedByYou:row.owner_id===this.scope.subject}:{cadence:null,nextAt:null,lastStartedAt:null,lastError:null,ownedByYou:false};}
  // Weekly or monthly scans of the same site, run as the member who sets them (their rights and the plan quota apply).
  // The first one follows the last scan by the chosen interval, or starts on the next worker tick when none is recent.
  async schedule(raw:Record<string,unknown>){
    await this.authorize('content.write');
    if(Object.keys(raw).some(key=>!['action','cadence'].includes(key))||!['weekly','monthly','off'].includes(raw.cadence as string))throw new MarketingStoreError('Geçersiz tarama sıklığı.');
    if(raw.cadence!=='off'&&!await this.origin())throw new MarketingStoreError('Önce proje ayarlarında web sitesi adresini girin.',409);
    await this.db.transaction(async ()=>{
      await this.authorize('content.write');const now=new Date().toISOString();
      if(raw.cadence==='off'){await this.db.prepare('DELETE FROM platform_seo_schedules WHERE organization_id=? AND project_id=?').run(...this.args());await this.audit_('seo.schedule.off');return;}
      const cadence=raw.cadence as 'weekly'|'monthly',last=await this.db.prepare("SELECT MAX(started_at) at FROM platform_seo_scans WHERE organization_id=? AND project_id=? AND state<>'cancelled'").get(...this.args()) as {at:string|null};
      const due=last.at?Date.parse(last.at)+SEO_SCHEDULE_DAYS[cadence]*86400000:Date.now(),nextAt=new Date(Math.max(due,Date.now())).toISOString();
      await this.db.prepare('INSERT INTO platform_seo_schedules(organization_id,project_id,cadence,owner_id,next_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(organization_id,project_id) DO UPDATE SET cadence=excluded.cadence,owner_id=excluded.owner_id,next_at=excluded.next_at,last_error=NULL,updated_at=excluded.updated_at').run(...this.args(),cadence,this.scope.subject,nextAt,now,now);
      await this.audit_(`seo.schedule.${cadence}`);
    });
    return await this.read();
  }
  // A starting llms.txt from what the project already knows: its name, the approved positioning and the pages the last
  // scan read. Nothing is invented and nothing is published; the team edits it and puts it on its own site.
  async llmsDraft(){
    await this.authorize();const project=(await this.project())!,origin=await this.origin();if(!origin)throw new MarketingStoreError('Önce proje ayarlarında web sitesi adresini girin.',409);
    const brief=(await coachState(this.db,...this.args())).brief,tr=(brief?.language||project.language)!=='en';
    const scan=await this.db.prepare("SELECT id FROM platform_seo_scans WHERE organization_id=? AND project_id=? AND state='completed' ORDER BY finished_at DESC LIMIT 1").get(...this.args()) as {id:string}|undefined;
    const pages=scan?(await this.db.prepare("SELECT url FROM platform_seo_scan_pages WHERE scan_id=? AND state='done' ORDER BY position LIMIT 20").all(scan.id) as {url:string}[]).map(row=>row.url):[origin+'/'];
    const label=(url:string)=>{const path=new URL(url).pathname.replace(/\/$/,'');return path?decodeURIComponent(path.split('/').pop()!).replace(/[-_]+/g,' '):(tr?'Ana sayfa':'Home page');};
    // Only the approved positioning describes the business; the brand voice describes tone, so it is not used here.
    const summary=(brief?.positioning||'').replace(/\s+/g,' ').trim().slice(0,400);
    const lines=[`# ${project.name}`,'',`> ${summary||(tr?'Bu satıra işletmenizi bir cümleyle anlatın.':'Describe your business in one sentence on this line.')}`,''];
    if(brief?.icp.summary)lines.push(tr?`Kimler için: ${brief.icp.summary}`:`Who it is for: ${brief.icp.summary}`,'');
    lines.push(tr?'## Önemli sayfalar':'## Key pages',...pages.map(url=>`- [${label(url)}](${url})`),'',tr?'## İletişim':'## Contact',`- ${tr?'Web sitesi':'Website'}: ${origin}`);
    return {text:lines.join('\n'),pages:pages.length,fromScan:Boolean(scan),hasSummary:Boolean(summary)};
  }
  // Totals are shown only to members who manage connections, like the Search Console query rows.
  async watchView():Promise<SeoSearchWatchView>{
    const empty={currentFrom:null,currentTo:null,clicks:null,impressions:null,previousClicks:null,previousImpressions:null,checkedAt:null,drop:false};
    const connection=await this.db.prepare("SELECT id FROM platform_connections WHERE organization_id=? AND project_id=? AND provider='search_console' AND active=1 ORDER BY updated_at DESC,id LIMIT 1").get(...this.args()) as {id:string}|undefined;
    if(!connection)return {state:'not_connected',...empty};
    if(!await this.can('connections.manage'))return {state:'restricted',...empty};
    if(!await this.scheduleRow())return {state:'not_scheduled',...empty};
    const row=await this.db.prepare('SELECT * FROM platform_seo_search_watch WHERE organization_id=? AND project_id=? AND connection_id=?').get(...this.args(),connection.id) as {status:'ready'|'no_data'|'unavailable';current_from:string;current_to:string;clicks:number|null;impressions:number|null;previous_clicks:number|null;previous_impressions:number|null;checked_at:string}|undefined;
    if(!row)return {state:'not_checked',...empty};
    return {state:row.status,currentFrom:row.current_from,currentTo:row.current_to,clicks:row.clicks,impressions:row.impressions,previousClicks:row.previous_clicks,previousImpressions:row.previous_impressions,checkedAt:row.checked_at,drop:searchDropped(row.clicks,row.previous_clicks)};
  }
  // The stored Search Console snapshot, or why there is none. Only members who manage connections may see it.
  private async searchSnapshot(){
    const connection=await this.db.prepare("SELECT id FROM platform_connections WHERE organization_id=? AND project_id=? AND provider='search_console' AND active=1 ORDER BY updated_at DESC,id LIMIT 1").get(...this.args()) as {id:string}|undefined;
    if(!connection)return {state:'not_connected' as const,canRefresh:false};
    if(!await this.can('connections.manage'))return {state:'restricted' as const,canRefresh:false};
    const row=await this.db.prepare('SELECT status,date_from,date_to,rows_json,checked_at FROM platform_coach_seo_queries WHERE organization_id=? AND project_id=? AND connection_id=?').get(...this.args(),connection.id) as {status:'ready'|'no_data'|'unavailable';date_from:string;date_to:string;rows_json:string;checked_at:string}|undefined;
    if(!row)return {state:'not_fetched' as const,canRefresh:true};
    return {state:row.status,canRefresh:true,from:row.date_from,to:row.date_to,checkedAt:row.checked_at,search:readStoredSearch(row.rows_json)};
  }
  // Fixed editorial rules over the stored Search Console snapshot; only members who manage connections see query rows.
  // What the pages show (seo-search-pages.ts) says more than the average position, so it is asked first.
  async opportunities():Promise<SeoOpportunitiesSnapshot>{
    await this.authorize();
    const {search,state,canRefresh,from=null,to=null,checkedAt=null}={search:undefined,...await this.searchSnapshot()},items:SeoOpportunity[]=[];
    const queries=state==='ready'&&search?search.queries:[],project=queries.length?await this.project():undefined;
    for(const {query,clicks,impressions,position,pages=[]} of queries){
      if(!(impressions>0))continue;const ctr=clicks/impressions,item={query,clicks,impressions,position,ctr};
      const found=pageFinding({query,clicks,impressions,position,pages},Boolean(project&&isBrandSearch(query,project)));
      if(found)items.push({...item,...found});
      else if(position>=8&&position<=20&&impressions>=20)items.push({...item,kind:'near_first_page',pages:pages.slice(0,1)});
      else if(position<=5&&impressions>=50&&ctr<0.02)items.push({...item,kind:'low_ctr',pages:pages.slice(0,1)});
    }
    items.sort((a,b)=>b.impressions-a.impressions||a.query.localeCompare(b.query));
    return {state,from,to,checkedAt,queries:queries.length,pages:search?.pages||'not_fetched',items:items.slice(0,25),canRefresh,watch:await this.watchView()};
  }
  // Google's own count of the AI answers that showed the site; read together with the queries, no AI credit involved.
  async aiSearch():Promise<SeoAiSearchView>{
    await this.authorize();
    const {search,state,canRefresh,from=null,to=null,checkedAt=null}={search:undefined,...await this.searchSnapshot()},ai=search?.ai;
    if(!search||!ai)return {state:search?'not_fetched':state,from:null,to:null,checkedAt:null,clicks:null,impressions:null,pages:[],canRefresh};
    return {...ai,from,to,checkedAt,canRefresh};
  }
}
// Worker step: continues scans whose tab was closed. One page per scan per tick; the starter's rights are re-checked.
export async function advanceSeoScans(db:Db,dependencies:SeoDependencies={},limit=2){
  const stale=new Date(Date.now()-STALE_MS).toISOString(),rows=await db.prepare("SELECT id,organization_id,project_id,started_by FROM platform_seo_scans WHERE state='running' AND updated_at<? ORDER BY updated_at LIMIT ?").all(stale,limit) as {id:string;organization_id:string;project_id:string;started_by:string}[];
  let advanced=0;
  for(const row of rows){
    const operations=new SeoOperations(db,{subject:row.started_by,organizationId:row.organization_id,projectId:row.project_id},dependencies);
    try{await operations.step();advanced++;}catch{await db.prepare("UPDATE platform_seo_scan_pages SET state='skipped',lease_token=NULL,lease_until=NULL WHERE scan_id=? AND state IN ('pending','running')").run(row.id);await db.prepare("UPDATE platform_seo_scans SET state='cancelled',finished_at=?,updated_at=? WHERE id=? AND state='running'").run(new Date().toISOString(),new Date().toISOString(),row.id);}
  }
  return advanced;
}
type ScheduleRow={organization_id:string;project_id:string;cadence:'weekly'|'monthly';owner_id:string;next_at:string;search_checked_at:string|null};
export type SeoScheduleDependencies=SeoDependencies&{totals?:SearchConsoleTotalsReader;refresh?:typeof refreshGoogleCredentials;now?:number};
// Worker step: starts due scheduled scans (the worker then continues them page by page) and, once a week per
// scheduled project, reads Search Console totals with the stored grant of a member who may use it.
export async function runSeoSchedules(db:Db,key:string,dependencies:SeoScheduleDependencies={},limit=2){
  const now=dependencies.now??Date.now(),at=new Date(now).toISOString(),day=86400000;let started=0,checked=0;
  const stop=async (row:ScheduleRow,reason:string)=>{await db.prepare('DELETE FROM platform_seo_schedules WHERE organization_id=? AND project_id=?').run(row.organization_id,row.project_id);await db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)').run(row.owner_id,row.organization_id,row.project_id,`seo.schedule.stopped:${reason}`,at);};
  for(const row of await db.prepare('SELECT * FROM platform_seo_schedules WHERE next_at<=? ORDER BY next_at LIMIT ?').all(at,limit) as ScheduleRow[]){
    const scope={subject:row.owner_id,organizationId:row.organization_id,projectId:row.project_id},repo=new PlatformRepository(db);
    // The member who set the schedule must still be able to scan; otherwise the schedule stops (it is never moved to someone else).
    if(!await repo.can(row.owner_id,row.organization_id,row.project_id,'content.write')||!ryzevoFeature((await repo.workspace(row.owner_id,row.organization_id,row.project_id))?.project.productPack,'seo_ops')){await stop(row,'rights');continue;}
    try{await new SeoOperations(db,scope,dependencies).start('schedule');started++;
      await db.prepare('UPDATE platform_seo_schedules SET next_at=?,last_started_at=?,last_error=NULL,updated_at=? WHERE organization_id=? AND project_id=?').run(new Date(now+SEO_SCHEDULE_DAYS[row.cadence]*day).toISOString(),at,at,row.organization_id,row.project_id);}
    catch(error){
      // Quota used up, site unreachable or similar: try again tomorrow and show why on the SEO screen.
      const message=error instanceof MarketingStoreError?error.message:'Planlı tarama başlatılamadı.';
      await db.prepare('UPDATE platform_seo_schedules SET next_at=?,last_error=?,updated_at=? WHERE organization_id=? AND project_id=?').run(new Date(now+day).toISOString(),message.slice(0,300),at,row.organization_id,row.project_id);
    }
  }
  for(const row of await db.prepare('SELECT * FROM platform_seo_schedules WHERE search_checked_at IS NULL OR search_checked_at<=? ORDER BY search_checked_at IS NOT NULL,search_checked_at LIMIT ?').all(new Date(now-7*day).toISOString(),limit) as ScheduleRow[]){
    await db.prepare('UPDATE platform_seo_schedules SET search_checked_at=? WHERE organization_id=? AND project_id=?').run(at,row.organization_id,row.project_id);
    const repo=new PlatformRepository(db);if(!await repo.can(row.owner_id,row.organization_id,row.project_id,'connections.manage'))continue;
    const connection=await db.prepare("SELECT id,integration_id,encrypted_credentials FROM platform_connections WHERE organization_id=? AND project_id=? AND provider='search_console' AND active=1 ORDER BY updated_at DESC,id LIMIT 1").get(row.organization_id,row.project_id) as {id:string;integration_id:string;encrypted_credentials:string}|undefined;
    if(!connection)continue;
    // Search Console data settles after about three days; both weeks end before that.
    const end=now-3*day,iso=(value:number)=>new Date(value).toISOString().slice(0,10),current={from:iso(end-6*day),to:iso(end)},previous={from:iso(end-13*day),to:iso(end-7*day)};
    let status:'ready'|'no_data'|'unavailable'='unavailable',now_:Awaited<ReturnType<SearchConsoleTotalsReader>>=null,before:Awaited<ReturnType<SearchConsoleTotalsReader>>=null;
    try{
      const credentials=decryptCredentials<StoredCredentials>(connection.encrypted_credentials,key,row.organization_id,row.project_id,connection.id),fresh=await (dependencies.refresh||refreshGoogleCredentials)(credentials);
      if(fresh!==credentials)await db.prepare('UPDATE platform_connections SET encrypted_credentials=?,updated_at=? WHERE id=? AND organization_id=? AND project_id=? AND active=1 AND encrypted_credentials=?').run(encryptCredentials(fresh,key,row.organization_id,row.project_id,connection.id),at,connection.id,row.organization_id,row.project_id,connection.encrypted_credentials);
      const read=dependencies.totals||readSearchConsoleTotals;
      now_=await read({resource:connection.integration_id,token:fresh.accessToken,...current});before=await read({resource:connection.integration_id,token:fresh.accessToken,...previous});
      status=now_||before?'ready':'no_data';
    }catch{status='unavailable';now_=null;before=null;}
    await db.prepare('INSERT INTO platform_seo_search_watch(organization_id,project_id,connection_id,status,current_from,current_to,clicks,impressions,previous_clicks,previous_impressions,checked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(organization_id,project_id) DO UPDATE SET connection_id=excluded.connection_id,status=excluded.status,current_from=excluded.current_from,current_to=excluded.current_to,clicks=excluded.clicks,impressions=excluded.impressions,previous_clicks=excluded.previous_clicks,previous_impressions=excluded.previous_impressions,checked_at=excluded.checked_at')
      .run(row.organization_id,row.project_id,connection.id,status,current.from,current.to,status==='ready'?Math.round(now_?.clicks||0):null,status==='ready'?Math.round(now_?.impressions||0):null,status==='ready'?Math.round(before?.clicks||0):null,status==='ready'?Math.round(before?.impressions||0):null,at);
    checked++;
  }
  return {started,checked};
}

