const assert=require('node:assert/strict');
const {test}=require('node:test');
const {load}=require('./platform-loader.cjs');
const {coachRun,plain}=require('./coach-fixture.cjs');
const {SeoOperations,advanceSeoScans}=load('seo-operations.ts');
const {ProjectOperations}=load('operations.ts');
const {compassSiteReceipt}=load('guidance.ts');
const finding=(title,category='İçerik',priority='medium')=>({id:'x',priority,category,title,detail:'d',recommendation:'r',evidence:'e'});
const ROBOTS=finding('robots.txt doğrulanamadı','Tarama','low');
// Disposable site: what each page reports in the current "scan"; a thrown value means the page could not be audited.
const site=()=>{const state={pages:{},urls:['https://example.com/','https://example.com/pricing','https://other.example/x','https://example.com/blog#top']};
  return {state,deps:{discover:async(origin,limit)=>({baseUrl:origin,urls:state.urls.slice(0,limit),source:'sitemap',discoveredCount:state.urls.length}),
    audit:async url=>{const value=state.pages[url];if(value instanceof Error)throw value;return {ok:true,httpStatus:200,findings:value||[]};}}};};
const search=load('seo-search-pages.ts');
const seo=(f,deps,scope=f.scope)=>new SeoOperations(f.db,scope,deps);
const run=async(f,deps,scope)=>{let snapshot=await seo(f,deps,scope).start();for(let i=0;i<10&&snapshot.scan.state==='running';i++)snapshot=await seo(f,deps,scope).step();return snapshot;};
const audits=f=>f.db.prepare("SELECT COALESCE(SUM(count),0) n FROM platform_usage WHERE organization_id=? AND project_id=? AND resource='audits'").get(f.scope.organizationId,f.scope.projectId).n;

test('a scan audits only the project site, page by page, and keeps findings once per page or per site',coachRun(async f=>{
  const {state,deps}=site();state.pages={'https://example.com/':[finding('Meta açıklaması eksik'),ROBOTS],'https://example.com/pricing':[finding('H1 başlığı eksik','İçerik','high'),ROBOTS],'https://example.com/blog':[ROBOTS]};
  let snapshot=await seo(f,deps).start();
  assert.equal(snapshot.scan.state,'running');assert.equal(snapshot.scan.pages.total,3,'other origins are dropped and #fragments are removed');assert.equal(audits(f),1,'one audit unit per scan');
  assert.equal((await seo(f,deps).start()).scan.id,snapshot.scan.id,'a second start returns the running scan');assert.equal(audits(f),1);
  for(let i=0;i<3;i++)snapshot=await seo(f,deps).step();
  assert.equal(snapshot.scan.state,'completed');assert.equal(snapshot.scan.pages.done,3);
  assert.equal(snapshot.counts.open,3,'robots.txt is one site-wide finding, not one per page');
  const robots=snapshot.findings.find(item=>item.siteWide);assert.equal(robots.url,'https://example.com');assert.deepEqual(plain(robots.events.map(item=>item.kind)),['detected']);
  assert.equal(snapshot.findings[0].impact,'high','open findings are ordered by impact');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM platform_audit WHERE operation=?').get(compassSiteReceipt('https://example.com')).n,1,'the coach and Compass see the audit');
  assert.equal((await seo(f,deps,f.other).read()).findings.length,0,'other projects see nothing');
}));
test('fixed, reopened and ignored findings follow the evidence; failed pages never mark anything fixed',coachRun(async f=>{
  const {state,deps}=site();state.urls=['https://example.com/','https://example.com/pricing'];
  state.pages={'https://example.com/':[finding('Meta açıklaması eksik'),finding('Alt metni olmayan görseller var','Erişilebilirlik','low')],'https://example.com/pricing':[finding('H1 başlığı eksik')]};
  let snapshot=await run(f,deps);const ids=Object.fromEntries(snapshot.findings.map(item=>[item.title,item]));
  await seo(f,deps).decide({id:ids['Alt metni olmayan görseller var'].id,decision:'ignore',expectedRevision:ids['Alt metni olmayan görseller var'].revision});
  // Second scan: the meta description is fixed; the pricing page cannot be fetched, so its finding stays open.
  state.pages={'https://example.com/':[finding('Alt metni olmayan görseller var','Erişilebilirlik','low')],'https://example.com/pricing':new Error('timeout')};
  snapshot=await run(f,deps);const second=Object.fromEntries(snapshot.findings.map(item=>[item.title,item]));
  assert.equal(second['Meta açıklaması eksik'].state,'fixed');assert.ok(second['Meta açıklaması eksik'].fixedAt);assert.equal(second['Meta açıklaması eksik'].events[0].kind,'fixed');
  assert.equal(second['H1 başlığı eksik'].state,'open','a page that failed to load is not evidence of a fix');assert.equal(snapshot.scan.pages.failed,1);
  assert.equal(second['Alt metni olmayan görseller var'].state,'ignored','ignored findings stay ignored when seen again');
  // Third scan: the meta description comes back.
  state.pages={'https://example.com/':[finding('Meta açıklaması eksik')],'https://example.com/pricing':[finding('H1 başlığı eksik')]};
  snapshot=await run(f,deps);const third=Object.fromEntries(snapshot.findings.map(item=>[item.title,item]));
  assert.equal(third['Meta açıklaması eksik'].state,'open');assert.deepEqual(plain(third['Meta açıklaması eksik'].events.map(item=>item.kind)),['reopened','fixed','detected']);
  const restored=await seo(f,deps).decide({id:third['Alt metni olmayan görseller var'].id,decision:'restore',expectedRevision:third['Alt metni olmayan görseller var'].revision});
  assert.equal(restored.findings.find(item=>item.title==='Alt metni olmayan görseller var').state,'open');
  await assert.rejects(async ()=>await seo(f,deps).decide({id:third['H1 başlığı eksik'].id,decision:'ignore',expectedRevision:0}),error=>error.status===409,'stale revision');
}));
test('a finding gets one work item while its task is open; cancelling keeps findings without fixing anything',coachRun(async f=>{
  const {state,deps}=site();state.urls=['https://example.com/','https://example.com/pricing'];state.pages={'https://example.com/':[finding('Meta açıklaması eksik')],'https://example.com/pricing':[finding('H1 başlığı eksik')]};
  let snapshot=await run(f,deps);const meta=snapshot.findings.find(item=>item.title==='Meta açıklaması eksik');
  const first=await seo(f,deps).plan({id:meta.id}),again=await seo(f,deps).plan({id:meta.id});
  assert.equal(first.created,true);assert.equal(again.created,false);assert.equal(again.task.id,first.task.id);assert.match(first.task.note,/^seo-finding:/);
  assert.equal((await new ProjectOperations(f.db,f.scope).tasks()).filter(task=>task.note.includes(meta.id)).length,1,'no duplicate work items');
  await new ProjectOperations(f.db,f.scope).saveTask({...first.task,status:'completed'});assert.equal((await seo(f,deps).plan({id:meta.id})).created,true,'a new task after the previous one is completed');
  state.pages={'https://example.com/':[],'https://example.com/pricing':[]};snapshot=await seo(f,deps).start();snapshot=await seo(f,deps).step();snapshot=await seo(f,deps).cancel();
  assert.equal(snapshot.scan.state,'cancelled');assert.equal(snapshot.counts.fixed,0,'an incomplete scan fixes nothing');assert.equal(snapshot.counts.open,2);
}));
test('viewers read only; changing the website cancels a running scan; the worker continues abandoned scans',coachRun(async f=>{
  const {state,deps}=site();state.urls=['https://example.com/','https://example.com/a','https://example.com/b'];state.pages={'https://example.com/':[finding('Meta açıklaması eksik')]};
  const viewer=await f.member('viewer');
  await assert.rejects(seo(f,deps,viewer).start(),error=>error.status===403);
  let snapshot=await seo(f,deps).start();
  await assert.rejects(seo(f,deps,viewer).step(),error=>error.status===403);assert.equal((await seo(f,deps,viewer).read()).scan.id,snapshot.scan.id);
  // An abandoned scan (no step for over two minutes) is advanced by the worker, one page per tick.
  f.db.prepare('UPDATE platform_seo_scans SET updated_at=?').run(new Date(Date.now()-300000).toISOString());
  assert.equal(await advanceSeoScans(f.db,deps),1);assert.equal((await seo(f,deps).read()).scan.pages.done,1);
  // The starter loses content rights: the worker cancels instead of acting without authority.
  const editor=await f.member('editor');f.db.prepare("UPDATE platform_seo_scans SET started_by=?,updated_at=?").run(editor.subject,new Date(Date.now()-300000).toISOString());
  f.db.prepare("UPDATE platform_memberships SET role='viewer' WHERE user_id=?").run(editor.subject);
  await advanceSeoScans(f.db,deps);assert.equal((await seo(f,deps).read()).scan.state,'cancelled');
  snapshot=await seo(f,deps).start();const project=(await f.repo.workspace(f.scope.subject,f.a.organizationId,f.a.projectId)).project;
  await f.repo.updateProject(f.scope.subject,f.a.organizationId,f.a.projectId,{name:project.name,website:'https://changed.example',timezone:project.timezone,language:project.language,brandVoice:project.brandVoice||'',goals:project.goals});
  assert.equal((await seo(f,deps).step()).scan.state,'cancelled','a scan never continues on a different site');
}));
test('Search Console opportunities follow fixed rules and are visible only to connection managers',coachRun(async f=>{
  const {deps}=site(),{organizationId,projectId}=f.scope,now=new Date().toISOString();
  assert.equal((await seo(f,deps).opportunities()).state,'not_connected');
  f.db.prepare("INSERT INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES('qa-gsc',?,?,'search_console','https://example.com/','QA','{}',1,?)").run(organizationId,projectId,now);
  assert.equal((await seo(f,deps).opportunities()).state,'not_fetched');
  const rows=[{query:'near',clicks:1,impressions:120,position:11.4},{query:'low ctr',clicks:0,impressions:300,position:3.1},{query:'fine',clicks:40,impressions:200,position:2},{query:'tiny',clicks:0,impressions:5,position:12}];
  f.db.prepare("INSERT INTO platform_coach_seo_queries(organization_id,project_id,connection_id,status,date_from,date_to,rows_json,checked_at) VALUES(?,?,'qa-gsc','ready','2026-09-19','2026-10-16',?,?)").run(organizationId,projectId,JSON.stringify(rows),now);
  const snapshot=await seo(f,deps).opportunities();
  assert.equal(snapshot.state,'ready');assert.equal(snapshot.queries,4);assert.deepEqual(plain(snapshot.items.map(item=>[item.query,item.kind])),[['low ctr','low_ctr'],['near','near_first_page']]);
  assert.equal(snapshot.items[1].ctr,1/120,'CTR is computed from the stored clicks and impressions only');
  const editor=await f.member('editor');assert.deepEqual(plain(await seo(f,deps,editor).opportunities()),{state:'restricted',from:null,to:null,checkedAt:null,queries:0,items:[],pages:'not_fetched',canRefresh:false,watch:{state:'restricted',currentFrom:null,currentTo:null,clicks:null,impressions:null,previousClicks:null,previousImpressions:null,checkedAt:null,drop:false}});
}));
const query=(name,impressions,position,pages=[],clicks=0)=>({query:name,clicks,impressions,position,pages:pages.map(([url,seen,place])=>({url,clicks:0,impressions:seen,position:place}))});
test('page findings: a missing page, competing pages and the cases that are fine as they are',()=>{
  const kind=(item,brand=false)=>search.pageFinding(item,brand)?.kind??null,home='https://shop.test/',menu='https://shop.test/menu',blog='https://shop.test/blog/menu';
  assert.equal(kind(query('quiet cafe',90,12,[[home,88,12]])),'home_page');
  assert.equal(kind(query('quiet cafe',90,12,[['https://shop.test/en/',88,12]])),'home_page','a language home page is a home page too');
  assert.equal(kind(query('quiet cafe',90,4,[[home,88,4]])),null,'the home page already ranks high');
  assert.equal(kind(query('quiet cafe',19,12,[[home,19,12]])),null,'too few impressions to say anything');
  assert.equal(kind(query('quiet cafe',90,12,[[home,88,12]]),true),null,'the home page is right for a brand search');
  assert.equal(kind(query('quiet cafe',90,12,[[menu,80,12]])),null,'a page of its own is shown');
  const compete=search.pageFinding(query('menu prices',100,9,[[menu,60,9],[blog,40,14],['https://shop.test/about',9,30]]),false);
  assert.equal(compete.kind,'pages_compete');assert.deepEqual(plain(compete.pages.map(page=>page.url)),[menu,blog],'only the pages that take a real share are named');
  assert.equal(kind(query('menu prices',100,9,[[home,60,11],[menu,40,9]])),'pages_compete','with a page of its own, the advice is not to write another one');
  assert.equal(kind(query('menu prices',100,2.4,[[menu,60,2.4],[blog,40,14]])),null,'one of them is already in the top three');
  assert.equal(kind(query('menu prices',100,9,[[menu,60,9],['https://shop.test/en/menu',40,14]])),null,'the same page in another language is not a rival');
  assert.equal(kind(query('menu prices',100,9)),null,'no page data, no page advice');
});
test('one page under several addresses is counted once; brand searches are recognised',()=>{
  const merged=plain(search.mergePages([{page:'https://www.shop.test/menu/#prices',clicks:1,impressions:30,position:4},{page:'http://shop.test/menu?utm_source=x&srsltid=abc',clicks:2,impressions:10,position:8},{page:'https://shop.test/menu?size=2',clicks:0,impressions:5,position:9},{page:'javascript:alert(1)',clicks:9,impressions:900,position:1},{page:'not a page',clicks:9,impressions:900,position:1}]));
  assert.deepEqual(merged,[{url:'https://www.shop.test/menu/',clicks:3,impressions:40,position:5},{url:'https://shop.test/menu?size=2',clicks:0,impressions:5,position:9}]);
  const shop={name:'Kahve Dükkânı',website:'https://www.kahvedukkani.com.tr/'},crew={name:'Crewin',website:'https://crewinjob.com'};
  for(const [text,project] of [['kahve dükkanı',shop],['KAHVEDUKKANI menü',shop],['crewinjob giriş',crew],['crewin',crew]])assert.equal(search.isBrandSearch(text,project),true,text);
  for(const [text,project] of [['kahve',shop],['sessiz kafe',shop],['gemi adamı iş ilanları',crew],['?!',crew]])assert.equal(search.isBrandSearch(text,project),false,text);
  assert.equal(search.isBrandSearch('example',{name:'Kafe Sessiz',website:'https://example.com/'}),false,'the placeholder address is not a brand');
});
test('the snapshot keeps the most clicked searches first and makes room for the ones that are only seen',()=>{
  const rows=Array.from({length:600},(_,index)=>({query:`q${index}`,clicks:600-index,impressions:index<50?10:index,position:9})),kept=search.keepQueries(rows);
  assert.equal(kept.length,250);assert.deepEqual(plain(kept.slice(0,50).map(row=>row.query)),rows.slice(0,50).map(row=>row.query));
  assert.equal(kept[50].query,'q599','then the most shown ones, although Google lists them last');assert.equal(rows[599].query,'q599','the provider rows are not reordered');
  assert.deepEqual(plain(search.readStoredSearch('[{"query":"old","clicks":1,"impressions":2,"position":3}]')),{queries:[{query:'old',clicks:1,impressions:2,position:3}],pages:'not_fetched',ai:null},'a snapshot from before pages were read still opens');
});
test('the pages of a search and the AI figures reach the screens; only connection managers see them',coachRun(async f=>{
  const {deps}=site(),{organizationId,projectId}=f.scope,now=new Date().toISOString(),store=value=>f.db.prepare("INSERT INTO platform_coach_seo_queries(organization_id,project_id,connection_id,status,date_from,date_to,rows_json,checked_at) VALUES(?,?,'qa-gsc',?,'2026-11-26','2026-12-23',?,?) ON CONFLICT(organization_id,project_id) DO UPDATE SET status=excluded.status,rows_json=excluded.rows_json").run(organizationId,projectId,value.status||'ready',JSON.stringify(value.rows),now);
  assert.equal((await seo(f,deps).aiSearch()).state,'not_connected');
  f.db.prepare("INSERT INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES('qa-gsc',?,?,'search_console','https://example.com/','QA','{}',1,?)").run(organizationId,projectId,now);
  assert.equal((await seo(f,deps).aiSearch()).state,'not_fetched');
  store({rows:[]});assert.equal((await seo(f,deps).aiSearch()).state,'not_fetched','an old snapshot has no AI figures: not zero');
  const ai={state:'ready',clicks:2,impressions:41,pages:[{url:'https://example.com/menu',clicks:2,impressions:40}]};
  store({rows:{queries:[query('quiet cafe',90,12,[['https://example.com/',88,12]]),query('alpha',300,9,[['https://example.com/',300,9]]),query('high but unclicked',200,3,[['https://example.com/menu',200,3]]),query('no page',50,15)],pages:'ready',ai}});
  let snapshot=await seo(f,deps).opportunities();assert.equal(snapshot.pages,'ready');
  assert.deepEqual(plain(snapshot.items.map(item=>[item.query,item.kind,item.pages.map(page=>page.url)])),[['alpha','near_first_page',['https://example.com/']],['high but unclicked','low_ctr',['https://example.com/menu']],['quiet cafe','home_page',['https://example.com/']],['no page','near_first_page',[]]],'“alpha” is the project name, so it gets no page advice');
  assert.deepEqual(plain(await seo(f,deps).aiSearch()),{...ai,from:'2026-11-26',to:'2026-12-23',checkedAt:now,canRefresh:true});
  store({status:'unavailable',rows:{queries:[],pages:'unavailable',ai}});assert.equal((await seo(f,deps).opportunities()).state,'unavailable');assert.equal((await seo(f,deps).aiSearch()).state,'ready','the two reads fail on their own');
  const editor=await f.member('editor');assert.deepEqual(plain(await seo(f,deps,editor).aiSearch()),{state:'restricted',from:null,to:null,checkedAt:null,clicks:null,impressions:null,pages:[],canRefresh:false});
}));
test('schema40 is additive and repeatable',coachRun(async f=>{
  const fs=require('node:fs'),path=require('node:path'),{openPlatformDatabase}=load('database.ts'),file=path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'seo-ops-')),'fixture.sqlite');
  await f.db.backup(file);let db=openPlatformDatabase(file);require('./schema-fixture.cjs').removeSeoOperationsSchema(db);assert.equal(db.prepare('SELECT MAX(version) n FROM platform_migrations').get().n,39);db.close();
  db=openPlatformDatabase(file);assert.equal(db.prepare('SELECT MAX(version) n FROM platform_migrations').get().n,89);assert.equal(db.prepare('SELECT COUNT(*) n FROM platform_seo_findings').get().n,0);assert.equal(db.pragma('foreign_key_check').length,0);db.close();
}));
