const assert=require('node:assert/strict');
const {test}=require('node:test');
const {load}=require('./platform-loader.cjs');
const {coachRun,plain}=require('./coach-fixture.cjs');
const {ProjectAds,metaAdsGraph,adMinorUnit}=load('ad-manager.ts');
const KEY='34'.repeat(32),TOKEN='EAAFixtureMetaAdsTokenOnly';
const day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
// Disposable Graph API: records every call; never touches the network.
const graph=(answers={})=>{const calls=[];let next=900;const fn=async(method,path,token,params={})=>{calls.push({method,path,token,params});
  const key=`${method} ${path.replace(/\d{3,}/g,'#')}`,answer=answers[key];if(answer instanceof Error)throw answer;if(answer)return answer;
  if(key==='GET act_#')return {id:'act_123456',name:'QA ads',currency:'USD',account_status:1,timezone_name:'Europe/Istanbul'};
  if(key.startsWith('POST act_#/'))return {id:String(++next)};if(key.endsWith('/insights'))return {data:[{spend:'12.34',impressions:'5400',clicks:'87'}]};return {success:true};};fn.calls=calls;return fn;};
const ads=(f,g=graph(),scope=f.scope)=>new ProjectAds(f.db,scope,KEY,g);
const plan=(extra={})=>({name:'Spring traffic',objective:'OUTCOME_TRAFFIC',dailyBudgetMinor:2000,startDate:day(1),endDate:day(10),countries:['tr','DE'],linkUrl:'https://example.com/spring',...extra});
const ready=async(f,g)=>{await ads(f,g).connect({adAccountId:'123456',accessToken:TOKEN});return await ads(f,g).setPolicy({dailyCapMinor:5000,monthlyCapMinor:60000,expectedRevision:0});};

test('the project connects its own ad account; the token is checked, stored encrypted and never shown',coachRun(async f=>{
  const g=graph();let snapshot=await ads(f,g).connect({adAccountId:'123456',accessToken:TOKEN});
  assert.equal(snapshot.account.adAccountId,'act_123456');assert.equal(snapshot.account.currency,'USD');assert.equal(g.calls[0].path,'act_123456');
  assert.doesNotMatch(JSON.stringify(snapshot)+JSON.stringify(f.db.prepare('SELECT * FROM platform_connections').all()),/EAAFixture/);
  await assert.rejects(ads(f,graph({'GET act_#':new Error('denied')})).connect({adAccountId:'act_999',accessToken:TOKEN}),error=>error.status===502);
  await assert.rejects(ads(f).connect({adAccountId:'not-an-id',accessToken:TOKEN}),/act_123/);
  const editor=await f.member('editor');await assert.rejects(ads(f,g,editor).connect({adAccountId:'123456',accessToken:TOKEN}),error=>error.status===403);
  assert.equal((await ads(f,g,f.other).read()).account,null,'other projects see nothing');
  assert.equal(adMinorUnit('USD'),100);assert.equal(adMinorUnit('JPY'),1);
}));
test('plans stay inside the caps, need an end date and are approved on their exact content',coachRun(async f=>{
  const g=graph();await ads(f,g).connect({adAccountId:'123456',accessToken:TOKEN});
  await assert.rejects(async ()=>await ads(f,g).savePlan(plan()),/bütçe tavanı/,'a cap comes first');
  await ready(f,g);
  for(const [extra,pattern] of [[{dailyBudgetMinor:6000},/günlük tavan/],[{endDate:day(40)},/31 gün/],[{startDate:day(-1)},/başlangıç/],[{countries:['TUR']},/ülke/],[{linkUrl:'http://example.com'},/https/],[{objective:'OUTCOME_SALES'},/hedef/]])await assert.rejects(async ()=>await ads(f,g).savePlan(plan(extra)),pattern,JSON.stringify(extra));
  await assert.rejects(async ()=>await ads(f,g).setPolicy({dailyCapMinor:5000,monthlyCapMinor:4000,expectedRevision:1}),/aylık tavan/);
  await ads(f,g).setPolicy({dailyCapMinor:5000,monthlyCapMinor:15000,expectedRevision:1});
  await assert.rejects(async ()=>await ads(f,g).savePlan(plan()),/aylık tavanı/,'2000 × 10 days exceeds a 15000 monthly cap');
  await ads(f,g).setPolicy({dailyCapMinor:5000,monthlyCapMinor:60000,expectedRevision:2});
  const editor=await f.member('editor');let snapshot=await ads(f,g,editor).savePlan(plan());let item=snapshot.plans[0];
  assert.equal(item.state,'draft');assert.equal(item.totalMinor,20000);assert.deepEqual(plain(item.countries),['TR','DE']);
  await assert.rejects(async ()=>await ads(f,g,editor).approve({id:item.id,expectedRevision:item.revision}),error=>error.status===403);
  item=(await ads(f,g).approve({id:item.id,expectedRevision:item.revision})).plans[0];assert.equal(item.state,'approved');assert.equal(item.approved,true);
  item=(await ads(f,g,editor).savePlan({...plan({name:'Spring traffic v2'}),id:item.id,expectedRevision:item.revision})).plans[0];assert.equal(item.state,'draft','an edit clears the approval');assert.equal(item.approved,false);
}));
test('creating puts a PAUSED campaign and ad set on Meta; starting needs the switch, acknowledgement and the monthly cap',coachRun(async f=>{
  // The monthly cap counts this month's days only, so this test's plans start today: on a month's last day a plan
  // starting tomorrow would have no days in the month.
  const g=graph();await ready(f,g);let item=(await ads(f,g).savePlan(plan({startDate:day(0)}))).plans[0];item=(await ads(f,g).approve({id:item.id,expectedRevision:item.revision})).plans[0];
  item=(await ads(f,g).create({id:item.id})).plans[0];assert.equal(item.state,'created');assert.ok(item.providerCampaignId);
  const created=g.calls.filter(call=>call.method==='POST');assert.deepEqual(plain(created.map(call=>call.params.status)),['PAUSED','PAUSED']);assert.equal(created[1].params.daily_budget,'2000');assert.equal(created[1].params.optimization_goal,'LINK_CLICKS');assert.equal(created[0].params.special_ad_categories,'[]');
  process.env.PLATFORM_ADS_ENABLED='0';
  await assert.rejects(ads(f,g).start({id:item.id,acknowledged:true}),/kapalı/);
  process.env.PLATFORM_ADS_ENABLED='1';
  try{
    await assert.rejects(ads(f,g).start({id:item.id}),/açık onay/);
    const editor=await f.member('editor');await assert.rejects(ads(f,g,editor).start({id:item.id,acknowledged:true}),error=>error.status===403);
    item=(await ads(f,g).start({id:item.id,acknowledged:true})).plans[0];assert.equal(item.state,'active');
    // A second plan that would push this month's planned spend over the cap cannot start. The cap stays at least the
    // daily cap, and the second plan's one day today is one unit more than the room left under it, on any date.
    const planned=(await ads(f,g).read()).plannedActiveMinor;assert.ok(planned>=2000);const cap=Math.max(planned+2000,5000);await ads(f,g).setPolicy({dailyCapMinor:5000,monthlyCapMinor:cap,expectedRevision:1});
    let second=(await ads(f,g).savePlan(plan({name:'Second',dailyBudgetMinor:cap-planned+1,startDate:day(0),endDate:day(0)}))).plans.find(row=>row.name==='Second');second=(await ads(f,g).approve({id:second.id,expectedRevision:second.revision})).plans.find(row=>row.id===second.id);
    second=(await ads(f,g).create({id:second.id})).plans.find(row=>row.id===second.id);
    await assert.rejects(ads(f,g).start({id:second.id,acknowledged:true}),/aylık tavanı/);
    // Any writer can pause; Meta's reported spend is stored as reported.
    item=(await ads(f,g,editor).pause({id:item.id})).plans.find(row=>row.id===item.id);assert.equal(item.state,'paused');
    item=(await ads(f,g,editor).refreshSpend({id:item.id})).plans.find(row=>row.id===item.id);assert.equal(item.spendMinor,1234);assert.equal(item.clicks,87);assert.equal(item.impressions,5400);
  }finally{process.env.PLATFORM_ADS_ENABLED='0';}
}));
test('provider failures are recorded honestly; a refused start leaves the campaign paused',coachRun(async f=>{
  const g=graph({'POST act_#/adsets':new Error('rejected')});await ready(f,g);let item=(await ads(f,g).savePlan(plan())).plans[0];item=(await ads(f,g).approve({id:item.id,expectedRevision:item.revision})).plans[0];
  item=(await ads(f,g).create({id:item.id})).plans[0];assert.equal(item.state,'failed');assert.match(item.lastError,/reklam seti/);
  const ok=graph({'POST #':new Error('no payment method')});let other=(await ads(f,ok).savePlan(plan({name:'Other'}))).plans.find(row=>row.name==='Other');other=(await ads(f,ok).approve({id:other.id,expectedRevision:other.revision})).plans.find(row=>row.id===other.id);
  other=(await ads(f,ok).create({id:other.id})).plans.find(row=>row.id===other.id);process.env.PLATFORM_ADS_ENABLED='1';
  try{other=(await ads(f,ok).start({id:other.id,acknowledged:true})).plans.find(row=>row.id===other.id);assert.equal(other.state,'paused');assert.match(other.lastError,/reddetti/);}finally{process.env.PLATFORM_ADS_ENABLED='0';}
  const viewer=await f.member('viewer');assert.equal((await ads(f,ok,viewer).read()).plans.length,2);await assert.rejects(async ()=>await ads(f,ok,viewer).savePlan(plan()),error=>error.status===403);
}));
test('the Graph client keeps the token in the header, fixes the host and rejects other paths',async()=>{
  const original=globalThis.fetch,calls=[];globalThis.fetch=async(url,options)=>{calls.push({url:String(url),options});return Response.json({id:'1'});};
  try{await metaAdsGraph('GET','act_123',TOKEN,{fields:'name'});assert.match(calls[0].url,/^https:\/\/graph\.facebook\.com\/v\d+\.\d\/act_123\?fields=name$/);assert.doesNotMatch(calls[0].url,/EAAFixture/);assert.equal(calls[0].options.headers.Authorization,`Bearer ${TOKEN}`);assert.equal(calls[0].options.redirect,'error');
    await assert.rejects(metaAdsGraph('POST','me/adaccounts',TOKEN),/Invalid ad path/);await assert.rejects(metaAdsGraph('GET','../act_1',TOKEN),/Invalid ad path/);}
  finally{globalThis.fetch=original;}
});
test('schema44 is additive and repeatable',coachRun(async f=>{
  const fs=require('node:fs'),path=require('node:path'),{openPlatformDatabase}=load('database.ts'),file=path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'ads-')),'fixture.sqlite');
  await f.db.backup(file);let db=openPlatformDatabase(file);require('./schema-fixture.cjs').removeAdSchema(db);assert.equal(db.prepare('SELECT MAX(version) n FROM platform_migrations').get().n,43);db.close();
  db=openPlatformDatabase(file);assert.equal(db.prepare('SELECT MAX(version) n FROM platform_migrations').get().n,89);assert.equal(db.pragma('foreign_key_check').length,0);db.close();
}));
test('a local plan reaches a circle around its point and an age range; the targeting is part of the approval',coachRun(async f=>{
  const g=graph();await ready(f,g);const near={lat:40.98712,lng:29.02541,km:6},local=(extra={})=>plan({startDate:day(0),targeting:{near,ageMin:25,ageMax:55},...extra});
  for(const [extra,pattern] of [[{targeting:{near:{...near,km:0}}},/Yarıçap/],[{targeting:{near:{...near,km:120}}},/Yarıçap/],[{targeting:{near:{lat:95,lng:29,km:5}}},/Merkez/],[{targeting:{ageMin:15}},/Yaş/],[{targeting:{ageMin:50,ageMax:30}},/yaştan/],[{specialCategory:'HOUSING',targeting:{near}},/Özel reklam/]])
    await assert.rejects(async ()=>await ads(f,g).savePlan(local(extra)),pattern,JSON.stringify(extra));
  let item=(await ads(f,g).savePlan(local())).plans[0];
  assert.deepEqual(plain(item.targeting),{near,ageMin:25,ageMax:55});assert.deepEqual(plain(item.countries),['TR','DE']);
  const approved=(await ads(f,g).approve({id:item.id,expectedRevision:item.revision})).plans[0];
  item=(await ads(f,g).savePlan({...local({targeting:{near:{...near,km:8},ageMin:25,ageMax:55}}),id:item.id,expectedRevision:approved.revision})).plans[0];assert.equal(item.approved,false,'a wider circle needs a new approval');
  item=(await ads(f,g).approve({id:item.id,expectedRevision:item.revision})).plans[0];item=(await ads(f,g).create({id:item.id})).plans[0];assert.equal(item.state,'created');
  const targeting=JSON.parse(g.calls.find(call=>call.method==='POST'&&call.path.endsWith('/adsets')).params.targeting);
  assert.deepEqual(targeting,{geo_locations:{custom_locations:[{latitude:40.98712,longitude:29.02541,radius:8,distance_unit:'kilometer'}]},age_min:25,age_max:55});
  // Plans without local targeting keep their country list (and their digest) as before.
  const plainPlan=(await ads(f,g).savePlan(plan({name:'Country plan'}))).plans.find(row=>row.name==='Country plan');assert.equal(plainPlan.targeting,null);
  assert.equal(f.db.prepare('SELECT countries_json FROM platform_ad_plans WHERE id=?').get(plainPlan.id).countries_json,'["TR","DE"]');
}));

test('cost per result: spend read from every ad account against the latest goal figures since the first plan began',coachRun(async f=>{
  const g=graph();await ready(f,g);await f.setGoals();
  assert.equal((await ads(f,g).read()).results,null,'no spend read yet');
  const item=(await ads(f,g).savePlan(plan({startDate:day(0)}))).plans[0];
  f.db.prepare("UPDATE platform_ad_plans SET state='active',spend_minor=6550,spend_checked_at=? WHERE id=?").run(new Date().toISOString(),item.id);
  let results=plain((await ads(f,g).read()).results);assert.equal(results.spendMinor,6550);assert.equal(results.since,day(0));assert.deepEqual(results.goals,[],'no measurement yet');
  const insert=(stage,value,at)=>f.db.prepare("INSERT INTO platform_metric_entries(id,organization_id,project_id,goal_id,stage_index,value,observed_at,source,note) VALUES(?,?,?,?,?,?,?,'manual','')").run(`m${stage}${value}`,f.a.organizationId,f.a.projectId,'demo',stage,value,at);
  insert(1,9,new Date(Date.now()-40*86400000).toISOString());insert(1,10,new Date(Date.now()-3600000).toISOString());insert(1,17,new Date().toISOString());insert(0,0,new Date().toISOString());
  results=plain((await ads(f,g).read()).results);
  assert.deepEqual(results.goals[0].stages.map(stage=>[stage.label.tr,stage.value,stage.costMinor]),[['Ziyaret',0,null],['Talep',17,385]],'the latest figure since the start; nothing divided by zero');
  assert.equal(results.bookings,null,'no booking page, no booking line');
  // Bookings from the project's own booking page count by themselves: before the first plan and cancelled ones do not.
  const now=new Date().toISOString(),booking=(id,state,created)=>f.db.prepare("INSERT INTO platform_bookings(id,organization_id,project_id,starts_at,ends_at,encrypted_contact,email_domain,prospect_id,state,task_id,created_at,updated_at) VALUES(?,?,?,?,?,'x','',NULL,?,NULL,?,?)").run(id,f.a.organizationId,f.a.projectId,now,now,state,created,created);
  f.db.prepare("INSERT INTO platform_booking_settings(organization_id,project_id,booking_key,enabled,title,duration_min,weekdays,start_hour,end_hour,notice_hours,horizon_days,owner_id,updated_at) VALUES(?,?,'k1',1,'Muayene',30,'1,2,3,4,5',9,17,2,14,?,?)").run(f.a.organizationId,f.a.projectId,f.scope.subject,now);
  assert.deepEqual(plain((await ads(f,g).read()).results.bookings),{count:0,costMinor:null},'a page without bookings yet: nothing divided by zero');
  booking('b1','booked',now);booking('b2','booked',now);booking('b3','cancelled',now);booking('b4','booked',new Date(Date.now()-40*86400000).toISOString());
  assert.deepEqual(plain((await ads(f,g).read()).results.bookings),{count:2,costMinor:3275});
  // Spend in two currencies is not added up.
  f.db.prepare("UPDATE platform_ad_plans SET currency='EUR' WHERE id=?").run(item.id);const other=(await ads(f,g).savePlan(plan({name:'Second',startDate:day(0)}))).plans.find(row=>row.name==='Second');
  f.db.prepare('UPDATE platform_ad_plans SET spend_minor=100 WHERE id=?').run(other.id);assert.equal((await ads(f,g).read()).results,null);
}));
const {ProjectMarketingStore}=load('marketing-store.ts');
// Three plans of one account: approved here, created on Meta, and running.
const threePlans=async(f,g)=>{await ready(f,g);process.env.PLATFORM_ADS_ENABLED='1';const by=(snapshot,name)=>snapshot.plans.find(item=>item.name===name);
  for(const name of ['approved','created','running']){let item=by(await ads(f,g).savePlan(plan({name,dailyBudgetMinor:1000})),name);item=by(await ads(f,g).approve({id:item.id,expectedRevision:item.revision}),name);if(name!=='approved')await ads(f,g).create({id:item.id});if(name==='running')await ads(f,g).start({id:item.id,acknowledged:true});}
  return {by,state:snapshot=>Object.fromEntries(['approved','created','running'].map(name=>[name,[by(snapshot,name).state,by(snapshot,name).approved]]))};};
const switched=fn=>coachRun(async f=>{const saved=process.env.PLATFORM_ADS_ENABLED;try{await fn(f);}finally{if(saved===undefined)delete process.env.PLATFORM_ADS_ENABLED;else process.env.PLATFORM_ADS_ENABLED=saved;}});
test('a new token for the connected ad account keeps its cap and approvals',switched(async f=>{
  const g=graph(),{state}=await threePlans(f,g),before=await ads(f,g).read(),after=await ads(f,g).connect({adAccountId:'123456',accessToken:TOKEN+'New'});
  assert.equal(after.account.connectionId,before.account.connectionId);assert.equal(after.policy.dailyCapMinor,5000);assert.deepEqual(state(after),{approved:['approved',true],created:['created',true],running:['active',true]});
}));
test('an earlier ad account can be connected again; its cap and approvals do not come back',switched(async f=>{
  const g=graph(),{by,state}=await threePlans(f,g),first=(await ads(f,g).read()).account.connectionId;
  let now=await ads(f,g).connect({adAccountId:'222222',accessToken:TOKEN});assert.notEqual(now.account.connectionId,first);assert.equal(now.policy,null);
  now=await ads(f,g).connect({adAccountId:'123456',accessToken:TOKEN+'New'});
  assert.equal(now.account.connectionId,first);assert.equal(now.policy,null,'the cap is set again');
  assert.deepEqual(state(now),{approved:['draft',false],created:['created',false],running:['active',false]});
  const created=by(now,'created'),starts=()=>g.calls.filter(call=>call.params.status==='ACTIVE').length,before=starts();
  await ads(f,g).setPolicy({dailyCapMinor:5000,monthlyCapMinor:60000,expectedRevision:0});
  await assert.rejects(async ()=>await ads(f,g).start({id:created.id,acknowledged:true}),error=>error.status===409,'the earlier approval does not start spending');assert.equal(starts(),before);
  await assert.rejects(async ()=>await ads(f,g,await f.member('editor')).approve({id:created.id,expectedRevision:created.revision}),error=>error.status===403);
  now=await ads(f,g).approve({id:created.id,expectedRevision:created.revision});assert.deepEqual(state(now).created,['created',true],'a plan already on Meta is approved again where it is');
  await assert.rejects(async ()=>await ads(f,g).approve({id:created.id,expectedRevision:by(now,'created').revision}),error=>error.status===409,'a valid approval is not given twice');
  assert.equal(by(await ads(f,g).start({id:created.id,acknowledged:true}),'created').state,'active');
  assert.equal(by(await ads(f,g).pause({id:by(now,'running').id}),'running').state,'paused','a running plan can always be paused');
  assert.ok(f.db.prepare("SELECT approved_by FROM platform_ad_plans WHERE name='running'").get().approved_by,'reading its spend goes on as its approver');
}));
test('after a disconnect the same ad account starts without its earlier cap and approvals',switched(async f=>{
  const g=graph(),{state}=await threePlans(f,g),first=(await ads(f,g).read()).account.connectionId;await new ProjectMarketingStore(f.db,f.scope).revokeConnection(first);
  let now=await ads(f,g).connect({adAccountId:'123456',accessToken:TOKEN});assert.equal(now.account.connectionId,first);assert.equal(now.policy,null);assert.deepEqual(state(now).approved,['draft',false]);
  await ads(f,g).setPolicy({dailyCapMinor:5000,monthlyCapMinor:60000,expectedRevision:0});await new ProjectMarketingStore(f.db,f.scope).revokeConnection(first);
  now=await ads(f,g).connect({adAccountId:'222222',accessToken:TOKEN});assert.equal(now.policy,null,'another account never shows the earlier cap');
}));
