const assert=require('node:assert/strict');
const {test}=require('node:test');
const crypto=require('node:crypto');
const sharp=require('sharp');
const {load}=require('./platform-loader.cjs');
const {coachRun,plain}=require('./coach-fixture.cjs');
const {ProjectAds}=load('ad-manager.ts'),{AdCreatives}=load('ad-creatives.ts'),{AdLeads,runAdLeadSync}=load('ad-leads.ts');
const KEY='9a'.repeat(32),TOKEN=`qa-meta-${crypto.randomBytes(8).toString('hex')}`,PAGE_TOKEN=`qa-page-${crypto.randomBytes(8).toString('hex')}`;
const day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
const png=async()=>(await sharp({create:{width:1080,height:1080,channels:3,background:{r:200,g:40,b:90}}}).png().toBuffer()).toString('base64');
const plan=(extra={})=>({name:'Clinic forms',objective:'OUTCOME_TRAFFIC',dailyBudgetMinor:2000,startDate:day(1),endDate:day(10),countries:['TR'],destination:'lead_form',
  leadForm:{pageId:'112233445566',privacyUrl:'https://klinik.example.org/aydinlatma',questions:['FULL_NAME','PHONE']},...extra});
const lead=(id,minutesAgo,ad,name)=>({id,created_time:new Date(Date.now()-minutesAgo*60000).toISOString().replace('Z','+0000'),ad_id:ad,form_id:'555000111',
  field_data:[{name:'full_name',values:[name]},{name:'phone_number',values:['+905321234567']}]});
// Disposable Meta Graph with a Page, its instant forms and their leads. No network is used.
const graph=({pageToken=true}={})=>{const calls=[];let next=900;const state={leads:[]};
  const fn=async(method,path,token,params={})=>{calls.push({method,path,token,params});
    if(method==='GET'&&/^act_\d+$/.test(path))return {id:path,name:'QA ads',currency:'USD',account_status:1,timezone_name:'Europe/Istanbul'};
    if(method==='GET'&&path==='112233445566')return pageToken?{access_token:PAGE_TOKEN,id:path}:{id:path};
    if(method==='POST'&&path==='112233445566/leadgen_forms')return {id:'555000111'};
    if(method==='GET'&&path==='555000111/leads'){const filter=params.filtering?JSON.parse(params.filtering)[0].value:0,list=state.leads.filter(item=>Date.parse(item.created_time.replace('+0000','Z'))/1000>filter);
      return params.after?{data:list.slice(2)}:{data:list.slice(0,2),paging:list.length>2?{cursors:{after:'c1'},next:'https://graph.facebook.com/next'}:{cursors:{after:'c0'}}};}
    if(/^\d+\/insights$/.test(path))return {data:[{date_start:new Date().toISOString().slice(0,10),impressions:'1500',clicks:'30',spend:'40.00',actions:[{action_type:'link_click',value:'30'}]}]};
    if(path.endsWith('/adimages'))return {images:{bytes:{hash:'a1b2c3d4e5f60718293a4b5c6d7e8f90'}}};
    if(method==='POST'&&path.startsWith('act_'))return {id:String(++next)};return {success:true};};
  fn.calls=calls;fn.state=state;return fn;};
const env=fn=>coachRun(async f=>{const saved=process.env.PLATFORM_AD_CREATIVES_ENABLED;try{await fn(f);}finally{if(saved===undefined)delete process.env.PLATFORM_AD_CREATIVES_ENABLED;else process.env.PLATFORM_AD_CREATIVES_ENABLED=saved;}});

test('Meta lead ads: the plan makes an instant form on the Page, a leads campaign, and the ad opens the form',env(async f=>{
  const g=graph(),ads=()=>new ProjectAds(f.db,f.scope,KEY,g);await ads().connect({adAccountId:'123456',accessToken:TOKEN});await ads().setPolicy({dailyCapMinor:5000,monthlyCapMinor:60000,expectedRevision:0});
  await assert.rejects(ads().savePlan(plan({leadForm:{pageId:'page',privacyUrl:'https://klinik.example.org/a',questions:['FULL_NAME','PHONE']}})),/Sayfası kimliğini/);
  await assert.rejects(ads().savePlan(plan({leadForm:{pageId:'112233445566',privacyUrl:'http://klinik.example.org/a',questions:['FULL_NAME','PHONE']}})),/aydınlatma/);
  await assert.rejects(ads().savePlan(plan({leadForm:{pageId:'112233445566',privacyUrl:'https://klinik.example.org/a',questions:['CITY']}})),/ad soyad/);
  await assert.rejects(ads().savePlan(plan({objective:'OUTCOME_AWARENESS'})),/site trafiği/);
  let item=(await ads().savePlan(plan({linkUrl:'not used'}))).plans[0];
  assert.deepEqual(plain(item.leadForm),{pageId:'112233445566',privacyUrl:'https://klinik.example.org/aydinlatma',questions:['FULL_NAME','PHONE'],formId:null,syncedAt:null});
  assert.equal(item.linkUrl,'https://fb.me/','the ad uses Meta’s fixed lead-ad link');assert.equal(item.whatsapp,null);
  item=(await ads().approve({id:item.id,expectedRevision:item.revision})).plans[0];item=(await ads().create({id:item.id})).plans[0];
  assert.equal(item.state,'created');assert.equal(item.approved,true,'storing the form id keeps the approval');assert.equal(item.leadForm.formId,'555000111');
  const form=g.calls.find(call=>call.path==='112233445566/leadgen_forms');
  assert.equal(form.token,PAGE_TOKEN,'the form is made with the Page’s token');assert.deepEqual(JSON.parse(form.params.questions),[{type:'FULL_NAME'},{type:'PHONE'}]);
  assert.equal(JSON.parse(form.params.privacy_policy).url,'https://klinik.example.org/aydinlatma');assert.equal(form.params.follow_up_action_url,undefined,'no website, no thank-you link');
  assert.equal(g.calls.find(call=>call.method==='POST'&&call.path.endsWith('/campaigns')).params.objective,'OUTCOME_LEADS');
  const adset=g.calls.find(call=>call.method==='POST'&&call.path.endsWith('/adsets')).params;
  assert.equal(adset.optimization_goal,'LEAD_GENERATION');assert.equal(adset.destination_type,'ON_AD');assert.deepEqual(JSON.parse(adset.promoted_object),{page_id:'112233445566'});
  // The ad: Sign up / Learn more only, on the form's Page, linking to the form.
  const creatives=new AdCreatives(f.db,f.scope,KEY,'meta',g);assert.deepEqual(plain((await creatives.list(item.id)).ctas),['SIGN_UP','LEARN_MORE']);
  await assert.rejects(creatives.save({planId:item.id,image:{data:await png(),mime:'image/png'},primaryText:'Ücretsiz muayene için bilgi bırakın.',pageId:'1234567890'}),/formun bulunduğu Sayfa/);
  let creative=(await creatives.save({planId:item.id,image:{data:await png(),mime:'image/png'},primaryText:'Ücretsiz muayene için bilgi bırakın.',pageId:'112233445566'})).creatives[0];
  assert.equal(creative.cta,'SIGN_UP');creative=(await creatives.approve({id:creative.id,expectedRevision:creative.revision})).creatives[0];
  process.env.PLATFORM_AD_CREATIVES_ENABLED='1';await creatives.upload({id:creative.id,acknowledged:true});
  const story=JSON.parse(g.calls.find(call=>call.path.endsWith('/adcreatives')).params.object_story_spec);
  assert.equal(story.link_data.link,'https://fb.me/');assert.deepEqual(story.link_data.call_to_action,{type:'SIGN_UP',value:{lead_gen_form_id:'555000111'}});
  const adRef=(await creatives.list(item.id)).creatives[0].adRef;assert.ok(adRef);

  // Leads: fetched (two pages), encrypted, counted per ad and in cost per result.
  const leads=new AdLeads(f.db,f.scope,KEY,g);assert.equal((await leads.list(item.id)).leads.length,0);
  g.state.leads=[lead('9001',90,adRef,'Ayşe Kaya'),lead('9002',60,adRef,'Mehmet Demir'),lead('9003',30,adRef,'Zeynep Ak')];
  let view=await leads.sync(item.id);assert.equal(view.added,3);assert.equal(view.leads.length,3);assert.ok(view.syncedAt);
  assert.deepEqual(plain(view.leads[0].answers),[{name:'full_name',value:'Zeynep Ak'},{name:'phone_number',value:'+905321234567'}]);
  assert.ok(g.calls.filter(call=>call.path==='555000111/leads').every(call=>call.token===TOKEN&&call.params.fields.includes('field_data')));
  const stored=f.db.prepare('SELECT encrypted_answers FROM platform_ad_leads').all();assert.ok(stored.every(row=>!row.encrypted_answers.includes('Ayşe')&&!row.encrypted_answers.includes('+90532')),'answers are encrypted');
  g.state.leads.push(lead('9004',5,adRef,'Can Yıldız'));view=await leads.sync(item.id);assert.equal(view.added,1,'only the new lead; the overlap is skipped');assert.equal(view.leads.length,4);
  assert.ok(JSON.parse(g.calls.filter(call=>call.path==='555000111/leads').at(-1).params.filtering)[0].value>0,'the next fetch asks only for recent leads');
  view=await leads.update({id:view.leads[0].id,state:'contacted'});assert.equal(view.leads[0].state,'contacted');
  await assert.rejects(leads.update({id:view.leads[0].id,state:'spam'}),/durumu/);
  view=await leads.remove({id:view.leads[3].id});assert.equal(view.leads.length,3,'a person who asks is deleted');
  const stats=(await creatives.refreshStats({planId:item.id})).creatives[0].stats;assert.equal(stats.conversions,3,'filled forms are the ad’s result');assert.equal(stats.cpaMinor,1333);
  f.db.prepare('UPDATE platform_ad_plans SET spend_minor=6000,start_date=? WHERE id=?').run(day(-1),item.id); // results count from the first plan's start
  const results=(await ads().read()).results;assert.deepEqual(plain(results.leads),{count:3,costMinor:2000});
  // Someone without connection rights sees no answers.
  const viewer=await f.member('viewer');await assert.rejects(new AdLeads(f.db,viewer,KEY,g).list(item.id),/erişim reddedildi/);
}));

test('lead ads: a Page without a token fails before any campaign; the worker fetches due plans as their approver',env(async f=>{
  const bad=graph({pageToken:false}),ads=g=>new ProjectAds(f.db,f.scope,KEY,g);await ads(bad).connect({adAccountId:'123456',accessToken:TOKEN});await ads(bad).setPolicy({dailyCapMinor:5000,monthlyCapMinor:60000,expectedRevision:0});
  let item=(await ads(bad).savePlan(plan())).plans[0];item=(await ads(bad).approve({id:item.id,expectedRevision:item.revision})).plans[0];item=(await ads(bad).create({id:item.id})).plans[0];
  assert.equal(item.state,'failed');assert.match(item.lastError,/form oluşturulamadı/);assert.ok(!bad.calls.some(call=>call.path.endsWith('/campaigns')),'no campaign without a form');
  const g=graph();f.db.prepare("UPDATE platform_ad_plans SET state='approved' WHERE id=?").run(item.id);item=(await ads(g).create({id:item.id})).plans[0];assert.equal(item.state,'created');
  g.state.leads=[lead('9101',20,null,'Ali Veli')];
  assert.equal(await runAdLeadSync(f.db,KEY,g),1);assert.equal(await runAdLeadSync(f.db,KEY,g),0,'not again within half an hour');
  assert.equal(await runAdLeadSync(f.db,KEY,g,new Date(Date.now()+31*60000)),0,'nothing new after half an hour');
  assert.equal((await new AdLeads(f.db,f.scope,KEY,g).list(item.id)).leads[0].answers[0].value,'Ali Veli');
}));

test('lead ads: new leads are an urgent team alert with the count only; a new lead shortens the email wait to 15 minutes',env(async f=>{
  const {teamAlerts,TeamAlerts,deliverNextAlertEmail}=load('team-alerts.ts');
  const CONFIG={origin:'https://ryzevo.example',region:'eu-central-1',from:'alerts@ryzevo.example',accessKeyId:'AKIAFIXTUREONLY00000',secretAccessKey:'x'.repeat(40),revision:'fixture'};
  const g=graph(),ads=new ProjectAds(f.db,f.scope,KEY,g);await ads.connect({adAccountId:'123456',accessToken:TOKEN});await ads.setPolicy({dailyCapMinor:5000,monthlyCapMinor:60000,expectedRevision:0});
  let item=(await ads.savePlan(plan())).plans[0];item=(await ads.approve({id:item.id,expectedRevision:item.revision})).plans[0];item=(await ads.create({id:item.id})).plans[0];
  const leads=new AdLeads(f.db,f.scope,KEY,g),fetchedAt=(id,at)=>f.db.prepare('UPDATE platform_ad_leads SET fetched_at=? WHERE provider_lead_id=?').run(new Date(at).toISOString(),id);
  g.state.leads=[lead('9201',40,null,'Ayşe Kaya'),lead('9202',20,null,'Mehmet Demir')];await leads.sync(item.id);
  let alert=(await teamAlerts(f.db,f.scope)).find(row=>row.kind==='ad_lead');
  assert.equal(alert.count,2);assert.equal(alert.severity,'urgent');assert.equal(alert.href,'/?tab=campaigns&campaignView=ads');assert.ok(alert.keys.every(key=>/^ad_lead:/.test(key)));
  const viewer=await f.member('viewer');assert.ok(!(await teamAlerts(f.db,viewer)).some(row=>row.kind==='ad_lead'),'only those who may read the leads');
  // Email: subscribed after the two arrived, so the first email is about a later lead.
  f.db.prepare('INSERT OR REPLACE INTO platform_account_emails VALUES(?,?,?)').run(f.scope.subject,'owner@ryzevo.example',new Date().toISOString());
  await new TeamAlerts(f.db,f.scope).subscribe({action:'subscribe',language:'tr'});
  const sent=[],deliver=async mail=>{sent.push(mail);};let now=Date.now()+11*60000;
  assert.equal(await deliverNextAlertEmail(f.db,deliver,CONFIG,now),false,'already open at opt-in');
  g.state.leads.push(lead('9203',1,null,'Zeynep Ak'));await leads.sync(item.id);fetchedAt('9203',now);now+=11*60000;
  assert.equal(await deliverNextAlertEmail(f.db,deliver,CONFIG,now),true);assert.match(sent[0].text,/Meta form reklamından gelen 3 kişi aranmayı bekliyor/);
  assert.doesNotMatch(sent[0].text,/Ayşe|Mehmet|Zeynep|\+90532/,'no names or phone numbers in the email');
  g.state.leads.push(lead('9204',1,null,'Can Yıldız'));await leads.sync(item.id);fetchedAt('9204',now+60000);
  assert.equal(await deliverNextAlertEmail(f.db,deliver,CONFIG,now+11*60000),false,'not within 15 minutes of the last email');
  assert.equal(await deliverNextAlertEmail(f.db,deliver,CONFIG,now+22*60000),true,'a new lead does not wait 3 hours');assert.equal(sent.length,2);
  assert.equal(await deliverNextAlertEmail(f.db,deliver,CONFIG,now+60*60000),false,'nothing new: the usual 3-hour wait');
  // Marking them as called clears the alert.
  for(const row of (await leads.list(item.id)).leads)await leads.update({id:row.id,state:'contacted'});
  assert.ok(!(await teamAlerts(f.db,f.scope)).some(row=>row.kind==='ad_lead'));
}));
