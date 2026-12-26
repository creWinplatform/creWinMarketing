// Isolated visual QA server. Never opens or changes the application's database.
const { spawn } = require('node:child_process');
const { randomBytes,createHmac,createHash } = require('node:crypto');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { load } = require('../test/platform-loader.cjs');
const { openPlatformDatabase } = load('database.ts');
const { PlatformRepository,insertStandardWorkspace } = load('repository.ts');
const { ProjectOperations } = load('operations.ts');
const hssQa = process.argv.includes('--hss'), socialExtensionsQa=process.argv.includes('--social-extensions'),mobileQa=process.argv.includes('--mobile'),compassQa=process.argv.includes('--compass');
if (hssQa && process.argv.some(value => value.startsWith('--') && !['--hss','--dev'].includes(value))) throw new Error('HSS QA is isolated from the generic provider fixtures. Use --hss, optionally --dev.');
const { hssProfile } = require('../test/hss-pilot-fixture.cjs');
const directory = mkdtempSync(path.join(tmpdir(), 'ryzevo-design-qa-'));
const database = path.join(directory, 'fixture.sqlite');
const db = openPlatformDatabase(database);
// --own-sender[=ses_dkim|smtp_failed|domain_missing|domain_expired|feedback|feedback_denied|feedback_first|ready] (with --prospects --sales).
const ownSender=(process.argv.find(value=>/^--own-sender(=|$)/.test(value))||'').replace('--own-sender','stale').replace('stale=','');
async function start() {
const repo = new PlatformRepository(db);
await repo.bootstrapLegacy('design-fixture-admin');
const fixture = await repo.provision('legacy-admin', { organizationName:hssQa?'HSS Digital (disposable QA)':'Ryzevo QA', projectName:hssQa?hssProfile.name:'Örnek Proje', website:hssQa?hssProfile.website:'https://example.com', username:'design-fixture', password:'design-fixture-only-123' });
await repo.updateProject(fixture.userId,fixture.organizationId,fixture.projectId,hssQa?hssProfile:{name:'Örnek Proje',website:'https://example.com',timezone:'Europe/Istanbul',language:'tr',brandVoice:'Açık, pratik, güvenilir.',goals:[{id:'demo',label:{tr:'Nitelikli talep',en:'Qualified demand'},audience:{tr:'B2B işletmeler',en:'B2B businesses'},stages:[{tr:'Talep',en:'Request'},{tr:'Görüşme',en:'Meeting'},{tr:'Müşteri',en:'Customer'}]}]});
const operations = new ProjectOperations(db,{subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId});
await operations.saveTask({title:'Kampanya içeriğini gözden geçir',dueAt:new Date().toISOString(),status:'in_progress',note:'Örnek QA kaydı'});
await operations.saveTask({title:'Bir sonraki içerik planını hazırla',dueAt:new Date(Date.now()+86400000).toISOString(),status:'planned'});
if(!hssQa)await operations.saveMetric({goalId:'demo',stageIndex:0,value:12,observedAt:new Date().toISOString(),note:'Yalnızca görsel QA örneği'});
const encryptionKey=randomBytes(32).toString('hex');
const organizationQa=process.argv.includes('--linkedin-organizations'),identityQa=process.argv.includes('--identity'),usageQa=process.argv.includes('--usage'),billingQa=process.argv.includes('--billing'),billingChecksQa=process.argv.includes('--billing-checks'),plansQa=process.argv.includes('--plans'),qaHost=compassQa||mobileQa||hssQa||socialExtensionsQa||organizationQa||identityQa||usageQa||billingQa||plansQa||billingChecksQa?'127.0.0.2':'127.0.0.1';let selectionPortal;
if(process.argv.includes('--coach')){
  for(const role of ['editor','viewer'])await repo.addMember(fixture.userId,fixture.organizationId,fixture.projectId,{username:`coach-${role}`,password:'design-fixture-only-123',role});
  // Disposable Search Console snapshot: a fake grant plus stub rows read through a stub reader. No Google call is made here.
  const {encryptCredentials}=load('credential-envelope.ts'),{CoachSeo}=load('coach-seo.ts'),{GrowthCoach}=load('coach.ts'),scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},connectionId='qa-search-console';
  db.prepare("INSERT INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES(?,?,?,'search_console','https://example.com/','QA Search Console · not real',?,1,?)").run(connectionId,fixture.organizationId,fixture.projectId,encryptCredentials({accessToken:'qa-only-not-real',refreshToken:'qa-only-not-real',googleOAuth:true,expiresAt:Date.now()+86400000},encryptionKey,fixture.organizationId,fixture.projectId,connectionId),new Date().toISOString());
  if(process.argv.includes('--coach-brief')){const coach=new GrowthCoach(db,scope),drafted=await coach.diagnose({answers:{offer:'Küçük dükkanlar için ön muhasebe yazılımı',customer:'Bağımsız dükkân sahipleri',market:'b2b',price:'high',sales:'sales',current:['website','linkedin'],hours:'2to5',skills:['writing'],obstacle:'start',success:''},language:'tr',mode:'template',expectedRevision:0});await coach.approve({brief:drafted.draft,expectedRevision:drafted.revision});}
  const qaPage=(query,page,impressions,position,clicks=0)=>({query,page:`https://example.com${page}`,clicks,impressions,position});
  await new CoachSeo(db,scope,encryptionKey).refreshQueries(async()=>[{query:'ön muhasebe programı',clicks:9,impressions:310,position:11.2},{query:'dükkan muhasebe nasıl yapılır',clicks:2,impressions:95,position:18.6},{query:'esnaf için fatura programı',clicks:1,impressions:240,position:12.4},{query:'stok takip programı fiyatları',clicks:3,impressions:180,position:9.1},{query:'örnek proje giriş',clicks:40,impressions:90,position:1.2}],async credentials=>credentials,{
    pages:async()=>[qaPage('ön muhasebe programı','/on-muhasebe',300,11.2,9),qaPage('dükkan muhasebe nasıl yapılır','/blog/d%C3%BCkkan-muhasebesi-ad%C4%B1m-ad%C4%B1m',95,18.6,2),qaPage('esnaf için fatura programı','/',236,12.4,1),qaPage('stok takip programı fiyatları','/fiyatlar',110,9.1,2),qaPage('stok takip programı fiyatları','/blog/stok-takip-fiyatlari-2026#karsilastirma',78,13.7,1),qaPage('örnek proje giriş','/',90,1.2,40)],
    ai:async()=>({clicks:6,impressions:412,pages:[{page:'https://example.com/blog/d%C3%BCkkan-muhasebesi-ad%C4%B1m-ad%C4%B1m#:~:text=ilk%20ad%C4%B1m',clicks:4,impressions:260},{page:'https://example.com/on-muhasebe',clicks:2,impressions:120},{page:'https://example.com/',clicks:0,impressions:32}]})});
  // Phase 4 QA: the approved plan is in its last week (renewal due) and the goal has dated readings in earlier weeks.
  if(process.argv.includes('--coach-renewal')){const day=86400000,ago=days=>new Date(Date.now()-days*day).toISOString();
    db.prepare('UPDATE platform_growth_coach SET approved_at=? WHERE organization_id=? AND project_id=?').run(ago(23),fixture.organizationId,fixture.projectId);
    for(const [days,value] of [[20,6],[13,9],[6,11]])await operations.saveMetric({goalId:'demo',stageIndex:0,value,observedAt:ago(days),note:'Yalnızca görsel QA örneği'});
    db.prepare("INSERT INTO platform_metric_entries(id,organization_id,project_id,goal_id,stage_index,value,observed_at,source,note,period_from,period_to) VALUES('qa_auto_reading',?,?,'demo',0,140,?,'ga4','QA stub, not a Google reading',?,?)").run(fixture.organizationId,fixture.projectId,ago(1),ago(15).slice(0,10),ago(9).slice(0,10));
    console.log('Renewal QA: approval moved back 23 days; disposable manual and stub readings added.');}
  console.log('Growth coach QA: owner design-fixture, coach-editor and coach-viewer. Search Console rows are disposable stubs; AI key stays empty.');
}
// Ads QA: a disposable ad account row with fake credentials, caps and two plans. No Meta request is made.
if(process.argv.includes('--ads')){const {encryptCredentials}=load('credential-envelope.ts'),now=new Date().toISOString(),day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10),{organizationId,projectId}=fixture,id='qa-meta-ads';
  db.prepare("INSERT INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES(?,?,?,'meta_ads','act_123456789','QA reklam hesabı · gerçek değil',?,1,?)").run(id,organizationId,projectId,encryptCredentials({accessToken:'qa-only-not-real',refreshToken:'',adAccountId:'act_123456789',currency:'TRY',name:'QA reklam hesabı · gerçek değil',status:1,timezone:'Europe/Istanbul',checkedAt:now},encryptionKey,organizationId,projectId,id),now);
  db.prepare("INSERT INTO platform_ad_policies(organization_id,project_id,connection_id,currency,daily_cap_minor,monthly_cap_minor,revision,updated_by,updated_at) VALUES(?,?,?,'TRY',50000,600000,1,?,?)").run(organizationId,projectId,id,fixture.userId,now);
  for(const [plan,state,name] of [['qa-plan-draft','draft','Bahar trafiği · taslak'],['qa-plan-created','created','Ürün tanıtımı · Meta’da duraklatılmış']])db.prepare("INSERT INTO platform_ad_plans(id,organization_id,project_id,connection_id,name,objective,special_category,daily_budget_minor,currency,start_date,end_date,countries_json,link_url,state,digest,approved_by,approved_digest,approved_at,provider_campaign_id,provider_adset_id,created_by,created_at,updated_at) VALUES(?,?,?,?,?,'OUTCOME_TRAFFIC','NONE',25000,'TRY',?,?,'[\"TR\"]','https://example.com/bahar',?,?,?,?,?,?,?,?,?,?)").run(plan,organizationId,projectId,id,name,day(1),day(10),state,'qa-digest',state==='created'?fixture.userId:null,state==='created'?'qa-digest':null,state==='created'?now:null,state==='created'?'1200000000001':null,state==='created'?'1200000000002':null,fixture.userId,now,now);
  console.log('Ads QA: fake ad account, caps and two plans; no Meta call is made.');}
if(process.argv.includes('--ads-optimize')){
  // Ad optimizer QA (with --ads): a running Meta plan with spend figures (budget suggestion) and a paused Google Search
  // plan (keywords and ad text). Fake accounts; sending and budget changes stay off, and no provider is called.
  if(!process.argv.includes('--ads'))throw new Error('Ad optimizer QA requires --ads.');
  const {encryptCredentials}=load('credential-envelope.ts'),now=new Date().toISOString(),day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10),{organizationId,projectId}=fixture,google='qa-google-ads';
  db.prepare("INSERT INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES(?,?,?,'google_ads','1234567890','QA Google Ads · gerçek değil',?,1,?)").run(google,organizationId,projectId,encryptCredentials({accessToken:'qa-only-not-real',refreshToken:'qa-only-not-real',googleOAuth:true,expiresAt:Date.now()+3600000,adAccountId:'1234567890',currency:'TRY',name:'QA Google Ads · gerçek değil',status:'ENABLED',timezone:'Europe/Istanbul',checkedAt:now},encryptionKey,organizationId,projectId,google),now);
  db.prepare("INSERT INTO platform_ad_policies(organization_id,project_id,connection_id,currency,daily_cap_minor,monthly_cap_minor,revision,updated_by,updated_at,provider) VALUES(?,?,?,'TRY',50000,600000,1,?,?,'google')").run(organizationId,projectId,google,fixture.userId,now);
  const insert=db.prepare("INSERT INTO platform_ad_plans(id,organization_id,project_id,connection_id,name,objective,special_category,daily_budget_minor,currency,start_date,end_date,countries_json,link_url,state,digest,approved_by,approved_digest,approved_at,provider_campaign_id,provider_adset_id,created_by,created_at,updated_at,provider,spend_minor,impressions,clicks,spend_checked_at) VALUES(?,?,?,?,?,'OUTCOME_TRAFFIC','NONE',25000,'TRY',?,?,'[\"TR\"]',?,?,'qa-digest',?,'qa-digest',?,?,?,?,?,?,?,?,?,?,?)");
  insert.run('qa-plan-active',organizationId,projectId,'qa-meta-ads','Kış kampanyası · yayında',day(-6),day(20),'https://example.com/kis','active',fixture.userId,now,'1200000000011','1200000000012',fixture.userId,now,now,'meta',165000,20000,260,now);
  insert.run('qa-plan-google',organizationId,projectId,google,'Arama · ön muhasebe',day(1),day(20),'https://example.com/on-muhasebe','created',fixture.userId,now,'customers/1234567890/campaigns/888','customers/1234567890/campaignBudgets/777',fixture.userId,now,now,'google',null,null,null,null);
  console.log('Ad optimizer QA: a running Meta plan with spend and a paused Google Search plan; nothing is sent.');}
if(process.argv.includes('--budget')){
  // Budget planner QA: fake Meta totals on the --ads plan plus stub GA4 and Search Console readings. No provider call is made.
  if(!process.argv.includes('--ads'))throw new Error('Budget QA requires --ads.');
  const {encryptCredentials}=load('credential-envelope.ts'),{organizationId,projectId}=fixture,now=new Date().toISOString(),ago=days=>new Date(Date.now()-days*86400000).toISOString().slice(0,10);
  db.prepare("UPDATE platform_ad_plans SET start_date=?,end_date=?,spend_minor=184500,impressions=42000,clicks=615,spend_checked_at=? WHERE id='qa-plan-created'").run(ago(12),ago(3),now);
  for(const [id,provider,integration,name] of [['qa-budget-ga4','ga4','123456789','QA GA4 · gerçek değil'],['qa-budget-gsc','search_console','https://example.com/','QA Search Console · gerçek değil']])
    db.prepare("INSERT INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES(?,?,?,?,?,?,?,1,?)").run(id,organizationId,projectId,provider,integration,name,encryptCredentials({accessToken:'qa-only-not-real',refreshToken:'qa-only-not-real',googleOAuth:true,expiresAt:Date.now()+86400000},encryptionKey,organizationId,projectId,id),now);
  const goal=(await repo.workspace(fixture.userId,organizationId,projectId)).project.goals.find(item=>item.id==='demo'),signature=createHash('sha256').update(JSON.stringify(goal)).digest('hex');
  const binding=(id,connection,provider,metric,stage)=>db.prepare("INSERT INTO platform_measurement_bindings(id,organization_id,project_id,goal_id,stage_index,goal_signature,connection_id,provider,definition_json,version,enabled,manager_id,updated_at) VALUES(?,?,?,'demo',?,?,?,?,?,1,0,?,?)").run(id,organizationId,projectId,stage,signature,connection,provider,JSON.stringify({metric,eventName:''}),fixture.userId,now);
  binding('qa-budget-b0','qa-budget-ga4','ga4','sessions',0);binding('qa-budget-b1','qa-budget-ga4','ga4','keyEvents',1);binding('qa-budget-b2','qa-budget-gsc','search_console','clicks',2);
  const entry=(id,stage,value,source,bindingId)=>db.prepare("INSERT INTO platform_metric_entries(id,organization_id,project_id,goal_id,stage_index,value,observed_at,source,note,binding_id,binding_version,period_from,period_to) VALUES(?,?,?,'demo',?,?,?,?,'QA stub, not a provider reading',?,1,?,?)").run(id,organizationId,projectId,stage,value,now,source,bindingId,ago(28),ago(1));
  entry('qa-budget-e0',0,1240,'ga4','qa-budget-b0');entry('qa-budget-e1',1,31,'ga4','qa-budget-b1');entry('qa-budget-e2',2,420,'search_console','qa-budget-b2');
  console.log('Budget QA: fake Meta totals and stub GA4/Search Console readings; no provider call is made.');}
if(process.argv.includes('--messaging')){
  // Messaging QA: a fake Telegram bot, one source channel, stored posts and a dictionary. No Telegram call is made.
  const {ProjectMarketingStore}=load('marketing-store.ts'),{ProjectMessaging}=load('messaging-sources.ts'),scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},now=new Date().toISOString();
  const bot=await new ProjectMarketingStore(db,scope).saveConnection({provider:'social',integrationId:'telegram',accountName:'QA bot · gerçek değil',accessToken:'123456789:AAFixtureTelegramTokenOnly_not_real_01',social:{platform:'telegram',accountId:'@ryzevo_qa_out'}},encryptionKey);
  db.prepare("INSERT INTO platform_messaging_sources(id,organization_id,project_id,connection_id,chat_id,title,username,auto_read,manager_id,last_read_at,attempted_at,created_at,updated_at) VALUES('qa-msg-source',?,?,?,'-1001111111111','Denizcilik Haberleri · QA','qa_denizcilik',0,?,?,?,?,?)").run(fixture.organizationId,fixture.projectId,bot.id,fixture.userId,now,now,now,now);
  const messaging=new ProjectMessaging(db,scope,encryptionKey);await messaging.saveDictionary({dictionary:[{id:'liman',label:'Liman ve lojistik',terms:['liman','konteyner','lojistik']},{id:'egitim',label:'Eğitim',terms:['kurs','sertifika','eğitim']}],expectedRevision:0});
  const {matchTopics}=load('messaging-sources.ts'),dictionary=await messaging.dictionary();
  for(const [i,text] of ['Mersin limanında konteyner hacmi bu çeyrekte arttı. Ayrıntılar: […]','STCW sertifika yenileme kursları için yeni dönem başvuruları açıldı.','Hafta sonu hava durumu: kıyılarda kuvvetli rüzgâr bekleniyor.'].entries())
    db.prepare("INSERT INTO platform_messaging_posts(id,organization_id,project_id,source_id,message_id,posted_at,text,topics_json,created_at) VALUES(?,?,?,'qa-msg-source',?,?,?,?,?)").run(`qa-msg-post-${i}`,fixture.organizationId,fixture.projectId,100+i,new Date(Date.now()-(i+1)*3600000).toISOString(),text,JSON.stringify(matchTopics(text,dictionary)),now);
  await repo.addMember(fixture.userId,fixture.organizationId,fixture.projectId,{username:'messaging-editor',password:'design-fixture-only-123',role:'editor'});
  console.log('Messaging QA: fake bot, one source, three stored posts and an editor without duties; no Telegram call is made.');}
if(process.argv.includes('--whatsapp')){
  // WhatsApp QA: a fake number and template answered by a stub Graph client, fixture contacts and one approved batch. No Meta call.
  const {ProjectWhatsApp}=load('whatsapp.ts'),scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId};
  const stub=async(method,path)=>path==='1234567890'?{status:200,payload:{display_phone_number:'+90 212 000 00 00',verified_name:'QA numarası · gerçek değil',quality_rating:'GREEN'}}
    :path==='9988776655/phone_numbers'?{status:200,payload:{data:[{id:'1234567890'}]}}
    :path==='9988776655/message_templates'?{status:200,payload:{data:[{name:'yeni_donem',language:'tr',status:'APPROVED',category:'MARKETING',components:[{type:'BODY',text:'Merhaba, {{1}} için yeni dönem {{2}} tarihinde başlıyor. Ayrıntılar için bu mesaja yanıt verin.'}]},{name:'gorselli_kayit',language:'tr',status:'APPROVED',category:'MARKETING',components:[{type:'HEADER',format:'IMAGE'},{type:'BODY',text:'{{1}} kaydı açıldı.'},{type:'BUTTONS',buttons:[{type:'URL',text:'Kayıt',url:'https://example.com/kayit/{{1}}'}]}]}]}}:{status:404,payload:{}};
  const wa=new ProjectWhatsApp(db,scope,encryptionKey,stub);await wa.connect({phoneNumberId:'1234567890',wabaId:'9988776655',accessToken:'EAAFixtureWhatsAppTokenOnly_not_real'});await wa.refreshTemplates();
  await wa.addContacts({phones:'+905550000001,+905550000002,+905550000003',evidence:'QA kayıt formu · gerçek değil',consentAt:new Date().toISOString().slice(0,10),acknowledged:true});
  const contacts=(await wa.read()).contacts,saved=(await wa.saveBatch({name:'Kasım dönemi duyurusu',templateName:'yeni_donem',templateLanguage:'tr',params:['STCW kursu','3 Kasım'],contactIds:contacts.map(item=>item.id)})).batches[0];await wa.approve({id:saved.id,expectedDigest:saved.digest});
  await wa.saveBatch({name:'Taslak · hatırlatma',templateName:'yeni_donem',templateLanguage:'tr',params:['ileri seviye kurs','10 Kasım'],contactIds:[contacts[0].id]});
  console.log('WhatsApp QA: fake number, two approved templates (one with an image header and a link button), three fixture contacts, one approved and one draft batch; no Meta call is made.');}
if(process.argv.includes('--inbox')){
  // Inbox QA: a fake Facebook Page, one accepted post and stored comments/messages. No Meta call is made.
  const {ProjectMarketingStore}=load('marketing-store.ts'),{encryptCredentials}=load('credential-envelope.ts'),scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},now=new Date().toISOString(),ago=hours=>new Date(Date.now()-hours*3600000).toISOString();
  const page=await new ProjectMarketingStore(db,scope).saveConnection({provider:'social',integrationId:'facebook:100',accountName:'QA sayfası · gerçek değil',accessToken:'qa-only-not-real',expiresAt:Date.now()+86400000,social:{platform:'facebook',accountId:'100',graphVersion:'v25.0'}},encryptionKey,{appId:'12345',userAccessToken:'qa-only-not-real'});
  db.prepare("INSERT INTO platform_jobs(id,organization_id,project_id,actor_id,connection_id,revision,idempotency_key,status,created_at,updated_at,job_type) VALUES('qa-inbox-job',?,?,?,?,'r','social:qa-inbox','completed',?,?,'social.publish')").run(fixture.organizationId,fixture.projectId,fixture.userId,page.id,now,now);
  db.prepare("INSERT INTO platform_social_publications(job_id,organization_id,project_id,source_kind,source_id,source_digest,body_digest,encrypted_snapshot,mode,scheduled_at,timezone,configuration_revision,state,submitted_at,provider_post_id,provider_url) VALUES('qa-inbox-job',?,?,'content','qa','d','b',?,'publish',?,'UTC','cfg','accepted',?,'100_200','https://www.facebook.com/100_200')").run(fixture.organizationId,fixture.projectId,encryptCredentials({title:'QA gönderisi · gerçek değil',text:'Bahar dönemi kayıtları açıldı.',platform:'facebook',accountName:'QA sayfası · gerçek değil',accountId:'100'},encryptionKey,fixture.organizationId,fixture.projectId,'publication:qa-inbox-job'),now,now);
  const row=(id,kind,text,hours,recipient)=>db.prepare("INSERT INTO platform_social_inbox(id,organization_id,project_id,connection_id,platform,kind,thread_id,item_id,publication_id,author_hash,recipient_encrypted,text,received_at,created_at) VALUES(?,?,?,?,'facebook',?,?,?,?,?,?,?,?,?)").run(id,fixture.organizationId,fixture.projectId,page.id,kind,kind==='comment'?'100_200':'t_'+id,'item_'+id,kind==='comment'?'qa-inbox-job':null,'h'+id,recipient?encryptCredentials({id:recipient},encryptionKey,fixture.organizationId,fixture.projectId,'inbox:'+id):null,text,ago(hours),now);
  row('qa-inbox-1','comment','Kurs ne zaman başlıyor? Bana […] adresinden dönün.',2);row('qa-inbox-2','message','Fiyat nedir?',3,'777');row('qa-inbox-3','message','Geçen hafta yazmıştım, hâlâ bekliyorum.',40,'888');
  console.log('Inbox QA: fake Facebook Page, one accepted post, one comment and two messages (one outside the 24-hour window); no Meta call is made.');}
if(process.argv.includes('--whatsapp')&&process.argv.includes('--inbox')){
  // WhatsApp inbox QA: two inbound messages stored as the signed webhook would store them (one outside the 24-hour window).
  const {ingestWhatsAppInbound}=load('social-inbox.ts'),ago=hours=>new Date(Date.now()-hours*3600000).toISOString();
  const connection=db.prepare("SELECT id,organization_id,project_id,account_name,encrypted_credentials,integration_id FROM platform_connections WHERE provider='whatsapp' AND organization_id=? AND project_id=? AND active=1").get(fixture.organizationId,fixture.projectId);
  await ingestWhatsAppInbound(db,encryptionKey,connection,[{from:'905550000009',id:'wamid.QA1',text:'Merhaba, kurs hafta sonu da var mı? (QA · gerçek değil)',at:ago(1)},{from:'905550000008',id:'wamid.QA2',text:'[image]',at:ago(30)}]);
  console.log('WhatsApp inbox QA: two inbound fixture messages (one outside the 24-hour window); no Meta call is made.');}
if(process.argv.includes('--link-tracking')){
  // Tagged own-site links: fake LinkedIn/X/GA4 grants, accepted posts promoted from rehearsals and stub GA4 rows read
  // through a stub reader. No provider is contacted.
  const {ProjectMarketingStore}=load('marketing-store.ts'),{SocialPublications}=load('social-publications.ts'),{LinkTracking,syncLinkResults}=load('link-tracking.ts'),scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId};
  const store=new ProjectMarketingStore(db,scope),social=new SocialPublications(db,scope,encryptionKey),links=new LinkTracking(db,scope,encryptionKey);
  const account=async (platform,name,id)=>await store.saveConnection({provider:'social',integrationId:'qa-only',accountName:name,accessToken:'qa-only-not-real',expiresAt:Date.now()+30*86400000,social:{platform,accountId:id}},encryptionKey);
  const linkedin=await account('linkedin','QA LinkedIn · gerçek değil','qa_member'),x=await account('twitter','QA X · gerçek değil','1234567890');
  const ga=await store.saveConnection({provider:'ga4',integrationId:'123456789',accountName:'QA GA4 · gerçek değil',accessToken:'qa-only-not-real'},encryptionKey);
  const posts=[['qa-link-1','linkedin',linkedin,'Kayıt rehberi','Yeni kayıt rehberimiz yayında: https://example.com/rehber',9],['qa-link-2','linkedin',linkedin,'Müşteri hikâyesi','Bir müşterimiz süreci nasıl kısalttı? https://example.com/hikaye',6],['qa-link-3','twitter',x,'Kısa ipucu','Haftanın ipucu: https://example.com/ipucu',3]];
  for(const [id,platform,connection,headline,content,days] of posts){
    await store.saveContent({id,platform,language:'tr',headline,content,prompt:'',timestamp:Date.now()-days*86400000},true);
    const source=(await social.workspace()).sources.find(item=>item.id===id),target=(await social.workspace()).targets.find(item=>item.id===connection.id);
    const job=await social.enqueue({sourceKind:'content',sourceId:id,connectionId:connection.id,expectedDigest:source.digest,expectedTargetRevision:target.revision,mode:'rehearsal',idempotencyKey:`qa-link-${id}`});
    db.prepare("UPDATE platform_social_publications SET mode='publish',state='accepted',submitted_at=?,provider_post_id=? WHERE job_id=?").run(new Date(Date.now()-days*86400000).toISOString(),platform==='twitter'?'1900000000000000001':'urn:li:share:7000000000000000001',job.id);
    db.prepare("UPDATE platform_jobs SET status='completed' WHERE id=?").run(job.id);
  }
  await links.configure({enabled:true,connectionId:ga.id});
  const {linkTag}=load('link-tracking.ts'),tag=id=>linkTag(scope,'content',id);
  await syncLinkResults(db,scope,encryptionKey,async()=>({status:'ready',rows:[{tag:tag('qa-link-1'),source:'linkedin',sessions:43,keyEvents:3},{tag:tag('qa-link-3'),source:'x',sessions:8,keyEvents:0}],timezone:'Europe/Istanbul',checkedAt:new Date().toISOString()}),async credentials=>credentials,fixture.userId);
  console.log('Link tracking QA: three accepted posts with tagged links and stub GA4 results; no provider is contacted.');}
if(process.argv.includes('--alerts')){
  // Needs-attention QA (with --inbox): one message whose reply window closes soon and one rejected live post on the fake
  // Page, whose grant already ends tomorrow. Email alerts stay off here; nothing is sent.
  const {encryptCredentials}=load('credential-envelope.ts'),page=db.prepare("SELECT c.id FROM platform_connections c JOIN platform_social_accounts s ON s.connection_id=c.id WHERE c.organization_id=? AND c.project_id=? AND s.platform='facebook'").get(fixture.organizationId,fixture.projectId),now=Date.now(),iso=value=>new Date(value).toISOString();
  if(page){
    db.prepare("INSERT INTO platform_social_inbox(id,organization_id,project_id,connection_id,platform,kind,thread_id,item_id,author_hash,text,received_at,created_at) VALUES('qa-alert-msg',?,?,?,'facebook','message','t_alert','item_alert','halert','Siparişim nerede?',?,?)").run(fixture.organizationId,fixture.projectId,page.id,iso(now-20*3600000),iso(now));
    db.prepare("INSERT INTO platform_jobs(id,organization_id,project_id,actor_id,connection_id,revision,idempotency_key,status,created_at,updated_at,job_type) VALUES('qa-alert-job',?,?,?,?,'r','social:qa-alert','failed',?,?,'social.publish')").run(fixture.organizationId,fixture.projectId,fixture.userId,page.id,iso(now-3600000),iso(now-3600000));
    db.prepare("INSERT INTO platform_social_publications(job_id,organization_id,project_id,source_kind,source_id,source_digest,body_digest,encrypted_snapshot,mode,scheduled_at,timezone,configuration_revision,state,reason) VALUES('qa-alert-job',?,?,'content','qa','d','b',?,'publish',?,'UTC','cfg','rejected','unavailable')").run(fixture.organizationId,fixture.projectId,encryptCredentials({title:'Reddedilen gönderi · QA',text:'QA metni.',platform:'facebook',accountName:'QA sayfası · gerçek değil',accountId:'100'},encryptionKey,fixture.organizationId,fixture.projectId,'publication:qa-alert-job'),iso(now-3600000));
  }
  console.log('Alerts QA: a reply window closing in about 4 hours, a rejected live post and a grant ending tomorrow.');}
if(process.argv.includes('--monthly-report')){
  // Monthly report QA (with --link-tracking): the accepted posts move into last month, plus answered and open messages
  // and one measurement there, so last month's report can be previewed, approved and shared. No provider is contacted.
  const {zonedInstant}=load('coach.ts'),{coachMonthKey}=load('coach-content.ts'),zone=(await repo.workspace(fixture.userId,fixture.organizationId,fixture.projectId)).project.timezone,month=coachMonthKey(new Date(),-1,zone),at=(day,minutes=0)=>new Date(Date.parse(zonedInstant(`${month}-${day}`,12,zone))+minutes*60000).toISOString();
  const posts=db.prepare("SELECT job_id FROM platform_social_publications WHERE organization_id=? AND project_id=? AND mode='publish' AND state='accepted' ORDER BY job_id").all(fixture.organizationId,fixture.projectId);
  posts.forEach((row,index)=>db.prepare('UPDATE platform_social_publications SET submitted_at=? WHERE job_id=?').run(at(String(8+index*6).padStart(2,'0')),row.job_id));
  const account=db.prepare("SELECT c.id FROM platform_connections c JOIN platform_social_accounts s ON s.connection_id=c.id WHERE c.organization_id=? AND c.project_id=? AND s.platform='linkedin' LIMIT 1").get(fixture.organizationId,fixture.projectId);
  if(account)[['comment','replied',2],['message','replied',3],['message','replied',30],['message','new',null],['comment','dismissed',null]].forEach(([kind,state,hours],index)=>{const received=at('12',index*7);
    db.prepare("INSERT INTO platform_social_inbox(id,organization_id,project_id,connection_id,platform,kind,thread_id,item_id,author_hash,text,received_at,created_at,state,replied_at) VALUES(?,?,?,?,'linkedin',?,?,?,'qa','QA mesajı · gerçek değil',?,?,?,?)").run(`qa-report-${index}`,fixture.organizationId,fixture.projectId,account.id,kind,`t${index}`,`i${index}`,received,received,state,hours===null?null:new Date(Date.parse(received)+hours*3600000).toISOString());});
  await operations.saveMetric({goalId:'demo',stageIndex:0,value:18,observedAt:at('05'),note:'Yalnızca görsel QA örneği'});await operations.saveMetric({goalId:'demo',stageIndex:0,value:27,observedAt:at('25'),note:'Yalnızca görsel QA örneği'});
  console.log(`Monthly report QA: last month (${month}) has three accepted posts, five inbox records and two readings; no provider is contacted.`);}
if(process.argv.includes('--approvals')){
  // Approval center QA (with --inbox --ads): a strategy draft, two content plan suggestions and a saved inbox reply wait
  // next to the ads fixture's draft plan. Nothing is approved or sent.
  const {coachMonthKey}=load('coach-content.ts'),zone=(await repo.workspace(fixture.userId,fixture.organizationId,fixture.projectId)).project.timezone,month=coachMonthKey(new Date(),0,zone),now=new Date().toISOString();
  if(!db.prepare('SELECT 1 FROM platform_growth_coach WHERE organization_id=? AND project_id=?').get(fixture.organizationId,fixture.projectId))db.prepare("INSERT INTO platform_growth_coach(organization_id,project_id,answers_json,draft_json,draft_source,draft_at,updated_by,created_at,updated_at) VALUES(?,?,'{}','{}','template',?,?,?,?)").run(fixture.organizationId,fixture.projectId,now,fixture.userId,now,now);
  // The content plan acts on an approved brief; with --coach-brief the fixture already has one.
  for(const [id,title] of [['qa-plan-a','Müşteri sorusu: kurulum ne kadar sürer?'],['qa-plan-b','Kısa vaka: bir dükkânın ilk ayı']])db.prepare("INSERT INTO platform_coach_content_items(id,organization_id,project_id,month,channel,theme,title,angle,planned_for,state,source,updated_by,created_at,updated_at) VALUES(?,?,?,?,'linkedin','QA',?,'QA','"+"2030-01-01"+"','suggested','template',?,?,?)").run(id,fixture.organizationId,fixture.projectId,month,title,fixture.userId,new Date(Date.now()-2*86400000).toISOString(),now);
  db.prepare("UPDATE platform_social_inbox SET reply_state='draft',reply_text='Merhaba, fiyat listemizi DM ile iletiyoruz.' WHERE id='qa-inbox-2'").run();
  console.log('Approvals QA: a strategy draft, two content plan suggestions and a saved reply are waiting; nothing is approved or sent.');}
if(process.argv.includes('--portfolio')){
  // Agency QA: the fixture owner has a verified email, is already an editor in one client project and has a pending
  // invitation to another. Both client projects are disposable; nothing is sent.
  const {MemberInvites}=load('member-invites.ts'),now=new Date().toISOString();
  db.prepare('INSERT OR REPLACE INTO platform_account_emails VALUES(?,?,?)').run(fixture.userId,'ajans@ryzevo.example',now);
  const clientA=await repo.provision('legacy-admin',{organizationName:'Deniz Mobilya',projectName:'Deniz Mobilya',website:'https://deniz-mobilya.example',username:'qa-client-a',password:'design-fixture-only-123'});
  const clientB=await repo.provision('legacy-admin',{organizationName:'Kuzey Kafe',projectName:'Kuzey Kafe',website:'https://kuzey-kafe.example',username:'qa-client-b',password:'design-fixture-only-123'});
  db.prepare("INSERT INTO platform_memberships VALUES(?,?,?,'editor',1)").run(fixture.userId,clientA.organizationId,clientA.projectId);
  await new MemberInvites(db,{subject:clientB.userId,organizationId:clientB.organizationId,projectId:clientB.projectId}).invite({action:'invite',email:'ajans@ryzevo.example',role:'editor'});
  console.log('Portfolio QA: one joined client project and one pending invitation for design-fixture; client owners qa-client-a / qa-client-b.');}
if(process.argv.includes('--agency')){
  // Agency QA (with --portfolio): the fixture project holds a running agency package, stored like a paid PayTR period
  // but written directly, so nothing reaches PayTR. The fixture project becomes a trial so the package can apply.
  const {randomBytes:rb}=require('node:crypto'),id='RZLIVE'+rb(16).toString('hex'),start=new Date(Date.now()-86400000).toISOString(),end=new Date(Date.now()+29*86400000).toISOString(),grace=new Date(Date.now()+36*86400000).toISOString();
  db.prepare("UPDATE platform_project_entitlements SET mode='trial',trial_owner_id=?,started_at=?,ends_at=? WHERE organization_id=? AND project_id=?").run(fixture.userId,new Date().toISOString(),new Date(Date.now()+14*86400000).toISOString(),fixture.organizationId,fixture.projectId);
  db.prepare("INSERT INTO platform_billing_live_orders(id,organization_id,project_id,actor_id,idempotency_key,request_digest,merchant_revision,catalog_version,plan_id,cadence,amount_minor,state,terms_url,created_at,expires_at,updated_at,paid_at,package) VALUES(?,?,?,?,?,'qa','qa','qa','growth','monthly',29900,'paid','https://ryzevo.example/terms',?,?,?,?,'agency')").run(id,fixture.organizationId,fixture.projectId,fixture.userId,id,start,start,start,start);
  db.prepare("INSERT INTO platform_project_subscriptions(order_id,organization_id,project_id,plan_id,cadence,starts_at,ends_at,grace_ends_at,created_at,package) VALUES(?,?,?,'growth','monthly',?,?,?,?,'agency')").run(id,fixture.organizationId,fixture.projectId,start,end,grace,start);
  // Client projects from --portfolio become self-service trials, so they can join the package with their owner's consent.
  for(const row of db.prepare("SELECT m.user_id,m.organization_id,m.project_id FROM platform_memberships m JOIN platform_users u ON u.id=m.user_id WHERE u.username LIKE 'qa-client-%' AND m.role='owner'").all())db.prepare("UPDATE platform_project_entitlements SET mode='trial',trial_owner_id=?,started_at=?,ends_at=? WHERE organization_id=? AND project_id=?").run(row.user_id,new Date().toISOString(),new Date(Date.now()+14*86400000).toISOString(),row.organization_id,row.project_id);
  console.log('Agency QA: the fixture project has a running agency package (stub period, no PayTR call).');}
if(process.argv.includes('--prospects')){
  // Sales assistant QA: three disposable companies as if found on Google Maps, one scanned with signals, role
  // addresses and a mini analysis link. No provider is called; the sites are fixtures.
  const {ProspectFinder}=load('prospect-finder.ts'),{ProjectProspects}=load('prospects.ts'),scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},now=new Date().toISOString();
  const html=`<html><head><title>Gülüş Diş Kliniği</title><meta name="viewport" content="width=device-width"><meta name="description" content="Kadıköy'de implant, ortodonti ve estetik diş tedavileri sunan diş kliniği."><script src="https://connect.facebook.net/en_US/fbevents.js"></script></head><body><a href="https://wa.me/905550000000">WhatsApp</a><a href="https://instagram.com/qa">Instagram</a><p>info@gulus-qa.example</p><a href="tel:+902160000000">Ara</a><footer>© ${new Date().getUTCFullYear()}</footer></body></html>`;
  const finder=new ProspectFinder(db,scope,async()=>{throw new Error('no provider in QA');},async url=>({finalUrl:`${url.replace(/\/$/,'')}/`,html}));
  for(const [company,website,rating,reviews,reason] of [['Gülüş Diş Kliniği','https://gulus-qa.example',4.8,212,'Güçlü uyum: Kadıköy’de implant ve estetik tedavi sunuyor; online randevu yok.'],['Moda Ağız ve Diş Sağlığı','https://moda-qa.example',4.4,58,''],['Bağdat Ortodonti','https://bagdat-qa.example',4.9,431,'']]){
    const id=(await new ProjectProspects(db,scope).add({company,website,sector:'Diş hekimi',country:'Türkiye',reason})).prospects.find(item=>item.company===company).id;
    db.prepare("INSERT INTO platform_prospect_insights(prospect_id,organization_id,project_id,source,source_ref,city,address,category,rating,reviews,signals_json,scanned_at,updated_at) VALUES(?,?,?,'maps',?,'Kadıköy','Bağdat Cd., Kadıköy','Diş hekimi',?,?,NULL,NULL,?)").run(id,scope.organizationId,scope.projectId,`qa-${id}`,rating,reviews,now);
  }
  await finder.saveSettings({signals:{online_booking:'missing',google_tag:'missing',meta_pixel:'present'}});
  const first=(await new ProjectProspects(db,scope).read()).prospects.find(item=>item.company==='Gülüş Diş Kliniği').id;await finder.scan({id:first});
  const {url}=await finder.createReport({id:first},'http://localhost:31450');
  console.log(`Prospects QA: three companies, one scanned. Mini analysis: ${url}`);
  if(process.argv.includes('--sales')){
    // Sales QA (with --prospects): approved companies; one with a template draft, one whose first email "went out"
    // (rows written directly: no SMTP, no SES), a LinkedIn touch and a won deal. Nothing is sent anywhere.
    const {ProspectOutreach}=load('prospect-outreach.ts'),prospects=new ProjectProspects(db,scope),list=(await prospects.read()).prospects,byName=name=>list.find(item=>item.company===name);
    const bagdat=byName('Bağdat Ortodonti').id;await finder.scan({id:bagdat});
    for(const id of [first,bagdat]){const row=(await prospects.read()).prospects.find(item=>item.id===id);
      const reason=row.reason||'Olası uyum: ortodonti kliniği; online randevu yolu görünmüyor.';await prospects.update({id,reason,contactRole:'Klinik müdürü',sector:row.sector,country:row.country,expectedRevision:row.revision});
      const fresh=(await prospects.read()).prospects.find(item=>item.id===id);await prospects.decide({id,decision:'approve',expectedRevision:fresh.revision});}
    const sales=new ProspectOutreach(db,scope,'12'.repeat(32));await sales.draft({id:first,mode:'template'});await sales.draft({id:bagdat,mode:'template'});
    const out=db.prepare('SELECT id FROM platform_prospect_outreach WHERE prospect_id=?').get(bagdat).id,sent=new Date(Date.now()-2*86400000).toISOString(),due=new Date(Date.now()+86400000).toISOString();
    db.prepare("UPDATE platform_prospect_outreach SET state='active',approved_by=?,approved_at=?,sent_steps=1,last_sent_at=?,next_due_at=?,revision=revision+1 WHERE id=?").run(scope.subject,sent,sent,due,out);
    db.prepare("INSERT INTO platform_prospect_outreach_sends(id,outreach_id,organization_id,project_id,step,state,provider_message_id,created_at,submitted_at,updated_at) VALUES(?,?,?,?,0,'delivered','qa',?,?,?)").run('osend_qa',out,scope.organizationId,scope.projectId,sent,sent,sent);
    db.prepare("INSERT INTO platform_prospect_pipeline(prospect_id,organization_id,project_id,stage,value_minor,currency,lost_reason,assigned_to,updated_by,updated_at) VALUES(?,?,?,'contacted',NULL,'','',NULL,?,?)").run(bagdat,scope.organizationId,scope.projectId,scope.subject,sent);
    await sales.touch({id:bagdat,channel:'linkedin'});
    // Two approved companies abroad (written to in English) and one whose country is missing (the project's language).
    for(const [company,website,country] of [['Zahnarztpraxis Mitte','https://zahn-qa.example','Almanya'],['Harbor Dental','https://harbor-qa.example','ABD'],['Nova Dental','https://nova-qa.example','']]){
      const id=(await prospects.add({company,website,sector:'Diş hekimi',country,reason:'Olası uyum: online randevu yolu görünmüyor.'})).prospects.find(item=>item.company===company).id;await finder.scan({id});
      await prospects.decide({id,decision:'approve',expectedRevision:(await prospects.read()).prospects.find(item=>item.id===id).revision});}
    // The German company also lists a local number (gets a WhatsApp link) and one without its country (no link). The company
    // in the USA has an approved email that waits for business hours there.
    const add=db.prepare("INSERT INTO platform_prospect_contacts(id,prospect_id,organization_id,project_id,kind,value,source,source_url,found_at) VALUES(?,?,?,?,'phone',?,'site',?,?)"),approved=(await prospects.read()).prospects,berlin=approved.find(item=>item.company==='Zahnarztpraxis Mitte'),usa=approved.find(item=>item.company==='Harbor Dental');
    for(const phone of ['03012345678','3012345678'])add.run(`qa-phone-${phone}`,berlin.id,scope.organizationId,scope.projectId,phone,berlin.website,now);
    await sales.draft({id:usa.id,mode:'template'});const {nextSendWindow}=load('prospect-outreach.ts'),{sendTimeZones}=load('country-time-zone.ts');
    db.prepare("UPDATE platform_prospect_outreach SET state='active',approved_by=?,approved_at=?,next_due_at=?,wait_reason='window',revision=revision+1 WHERE prospect_id=?").run(scope.subject,now,new Date(nextSendWindow(Date.now()+3600000,sendTimeZones(usa.country,'Europe/Istanbul'))).toISOString(),usa.id);
    // Customer groups (schema 84): two groups, the companies under the first one, and its first touch.
    const {ProspectSegments}=load('prospect-segments.ts'),groups=new ProspectSegments(db,scope);
    let made=await groups.save({name:'Online randevusu olmayan ortodonti klinikleri',reason:'Randevuları telefonla alıyorlar; online randevu ve hatırlatma doğrudan iş kazandırır.',keyword:'ortodonti kliniği',fit:78,signals:['online_booking','whatsapp']});
    made=await groups.save({name:'Bloğu olmayan diş klinikleri',reason:'Aramalarda görünürlükleri sınırlı; içerik ve yerel SEO ihtiyacı var.',keyword:'diş kliniği',fit:55,signals:['blog']});
    for(const id of [first,bagdat])await groups.assign({prospectId:id,segmentId:made.segments[0].id});
    if(ownSender){
    // The project sends from its own SES account instead of the managed service (--own-sender): stand-in checks that ran
    // days ago by default, or the problem named after the =. The email switch stays off: nothing is sent.
    const {ProjectMarketingStore}=load('marketing-store.ts'),{EmailSenders}=load('email-sender.ts'),{ConnectionJobs}=load('connection-jobs.ts'),{SesProvider,sesSmtpPassword}=load('ses-provider.ts');
    const user='AKIA'+'Q'.repeat(16),secret='q'.repeat(40),ago=hours=>new Date(Date.now()-hours*3600000).toISOString(),is=state=>ownSender===state;
    const connection=await new ProjectMarketingStore(db,scope).saveConnection({provider:'email',integrationId:'qa-ses',accountName:'QA Amazon SES · not real',accessToken:sesSmtpPassword(secret,'eu-west-1'),smtp:{host:'email-smtp.eu-west-1.amazonaws.com',port:587,user,fromEmail:'satis@ornekproje.example',fromName:'Örnek Proje'}},encryptionKey);
    const senders=new EmailSenders(db,scope,encryptionKey),revision=async()=>(await senders.get()).readiness.revision,ses=new SesProvider(db,scope,encryptionKey);await senders.select({connectionId:connection.id,maxRecipients:1,expectedRevision:0});
    await senders.verify(await revision(),async()=>({verified:true,error:''}));if(is('domain_missing'))await senders.verify(await revision(),async()=>({verified:false,error:'not_found'}));
    await new ConnectionJobs(db,scope).renewEmail(connection.id,encryptionKey,async()=>({status:is('smtp_failed')?'failed':'verified',message:'QA'}));
    await ses.save({accessKeyId:user,secretAccessKey:secret,configurationSet:'qa-sales',topicArn:'arn:aws:sns:eu-west-1:123456789012:qa-sales',expectedRevision:0});await ses.verify(1,async()=>({identity:true,dkim:!is('ses_dkim'),account:true,events:true,sandbox:false,mailFrom:'provider_managed'}));
    db.prepare('UPDATE platform_email_ses SET feedback_observed_at=?').run(is('feedback_first')?null:ago(ownSender.startsWith('feedback')?30:1));
    if(is('feedback_denied'))for(const [name,count] of [['feedback_check',Math.floor(Date.now()/1000)],['feedback_check_result',1]])db.prepare("INSERT INTO platform_usage VALUES(?,?,'started',?,?)").run(scope.organizationId,scope.projectId,name,count);
    if(is('stale')||is('domain_expired')){db.prepare('UPDATE platform_email_sender SET verified_at=?,checked_at=?').run(ago(50),ago(50));db.prepare('UPDATE platform_email_ses SET checked_at=?').run(ago(50));db.prepare('UPDATE platform_connection_checks SET checked_at=? WHERE connection_id=?').run(ago(50),connection.id);}
    if(is('domain_expired'))db.prepare('UPDATE platform_email_sender SET verified_at=NULL,challenge_expires_at=?').run(ago(3));
    if(!is('stale')&&!is('ready')&&!is('feedback'))db.prepare("UPDATE platform_prospect_outreach SET wait_reason='sender_not_ready' WHERE id=?").run(out);
    console.log(`Sales QA: five approved companies; the project's own sender is "${ownSender}"; nothing is sent.`);
    }else{
    // Managed sales service (schema 85) with the sandbox provider, which never transmits: the project is a pilot with
    // a domain set aside for it (waiting for the owner's approval), credits, and one reply that came back.
    process.env.PLATFORM_MANAGED_SENDING_ENABLED='1';process.env.PLATFORM_MANAGED_PROVIDER='sandbox';process.env.PLATFORM_MANAGED_PRICE_USD='0.04';
    const {ManagedOperator}=load('managed-sending.ts'),{sandboxProvider,replyAddress}=load('sending-providers.ts'),{receiveInboundReply}=load('outreach-inbound.ts');
    const operator=new ManagedOperator(db,'legacy-admin',sandboxProvider),project={organizationId:scope.organizationId,projectId:scope.projectId};
    await operator.savePilot({...project,companyName:'Örnek Proje Yazılım A.Ş.',dailyCap:20,verified:true,note:'QA'});
    await operator.addDomain({domain:'ornekproje-mail.com',fromLocal:'ayse',fromName:'Ayşe · Örnek Proje',registrant:'customer',renewsOn:'2027-11-27'});
    await operator.addDomain({domain:'ornekproje-hq.com',fromLocal:'satis',fromName:'Örnek Proje',registrant:'ryzevo'});
    const managedDomain=(await operator.read()).domains.find(item=>item.domain==='ornekproje-mail.com').id;
    await operator.assignDomain({...project,domainId:managedDomain});await operator.checkDomain({domainId:managedDomain});await operator.grant({...project,amount:500,note:'QA'});
    await receiveInboundReply(db,encryptionKey,{to:[replyAddress(encryptionKey,out,'ornekproje-mail.com')],from:'info@bagdat-qa.example',subject:'Ynt: Bağdat Ortodonti için kısa bir not',text:'Merhaba, analizi inceledik. Gelecek hafta kısa bir görüşme yapabiliriz; fiyatlandırmanızı da paylaşır mısınız?',headers:{},messageId:'<qa-reply@bagdat-qa.example>'});
    console.log('Sales QA: five approved companies (two abroad, one without a country), a draft, a sequence in progress, one waiting for business hours in the USA and two customer groups; nothing is sent.');}}}
if(process.argv.includes('--experts')){
  // Expert requests QA (with --portfolio --agency): the fixture project is a listed partner with one new request from
  // Deniz Mobilya; a second disposable agency ("Mavi Stüdyo") is listed too and has delivered a file to the fixture.
  if(!process.argv.includes('--agency')||!process.argv.includes('--portfolio'))throw new Error('Experts QA requires --portfolio --agency.');
  const {Experts}=load('experts.ts'),{createHash,randomBytes:rb}=require('node:crypto'),iso=value=>new Date(value).toISOString(),due=iso(Date.now()+12*86400000).slice(0,10);
  const scopeOf=w=>({subject:w.userId,organizationId:w.organizationId,projectId:w.projectId}),owner=username=>db.prepare("SELECT m.user_id AS userId,m.organization_id AS organizationId,m.project_id AS projectId FROM platform_memberships m JOIN platform_users u ON u.id=m.user_id WHERE u.username=? AND m.role='owner'").get(username);
  const studio=await repo.provision('legacy-admin',{organizationName:'Mavi Stüdyo',projectName:'Mavi Stüdyo',website:'https://mavi-studyo.example',username:'qa-partner',password:'design-fixture-only-123'});
  const id='RZLIVE'+rb(16).toString('hex'),start=iso(Date.now()-86400000);
  db.prepare("UPDATE platform_project_entitlements SET mode='trial',trial_owner_id=?,started_at=?,ends_at=? WHERE organization_id=? AND project_id=?").run(studio.userId,iso(Date.now()),iso(Date.now()+14*86400000),studio.organizationId,studio.projectId);
  db.prepare("INSERT INTO platform_billing_live_orders(id,organization_id,project_id,actor_id,idempotency_key,request_digest,merchant_revision,catalog_version,plan_id,cadence,amount_minor,state,terms_url,created_at,expires_at,updated_at,paid_at,package) VALUES(?,?,?,?,?,'qa','qa','qa','growth','monthly',29900,'paid','https://ryzevo.example/terms',?,?,?,?,'agency')").run(id,studio.organizationId,studio.projectId,studio.userId,id,start,start,start,start);
  db.prepare("INSERT INTO platform_project_subscriptions(order_id,organization_id,project_id,plan_id,cadence,starts_at,ends_at,grace_ends_at,created_at,package) VALUES(?,?,?,'growth','monthly',?,?,?,?,'agency')").run(id,studio.organizationId,studio.projectId,start,iso(Date.now()+29*86400000),iso(Date.now()+36*86400000),start);
  const home=new Experts(db,scopeOf(fixture)),mavi=new Experts(db,scopeOf(studio));
  await home.saveProfile({displayName:'Ryzevo QA Ajans',summary:'Sosyal medya yönetimi ve banner setleri hazırlayan QA ajansı (gerçek değil).',services:['design','social'],languages:['tr'],website:'https://ajans.example',contact:'ajans@ryzevo.example',listed:true});
  await mavi.saveProfile({displayName:'Mavi Stüdyo',summary:'Ürün fotoğrafı, kısa video ve kurgu yapan küçük bir stüdyo (QA kaydı, gerçek değil).',services:['photo','video','design'],languages:['tr','en'],website:'https://mavi-studyo.example',contact:'merhaba@mavi-studyo.example',listed:true});
  const deniz=owner('qa-client-a');
  if(deniz)await new Experts(db,scopeOf(deniz)).create({partnerId:fixture.projectId,service:'social',title:'Kasım kampanyası için 12 gönderi',details:'Yeni koltuk serisi için Instagram ve Facebook gönderileri; marka renklerine uygun, sade bir dil.',deliverables:'12 adet 1080×1350 görsel ve metinleri',dueDate:due,budgetNote:'Aylık paket konuşulabilir',brand:'Marka: Deniz Mobilya (https://deniz-mobilya.example)',contact:'Deniz Mobilya · iletisim@deniz-mobilya.example',shareAcknowledged:true});
  const sent=await home.create({partnerId:studio.projectId,service:'photo',title:'Yeni ürün için beyaz fon çekim',details:'Ön muhasebe kutusu için beyaz fonda üç açıdan ürün fotoğrafı istiyoruz.',deliverables:'3 adet 2000 px JPEG',dueDate:due,budgetNote:'',brand:'Marka: Örnek Proje (https://example.com)\nMarka dili: Açık, pratik, güvenilir.',contact:'Örnek Proje · qa@example.com',shareAcknowledged:true});
  const request=sent.client.requests[0].id,png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
  await mavi.decide({id:request,decision:'accept'});
  const file=await mavi.startFile({id:request,name:'urun-on.png',mime:'image/png',bytes:png.length,sha256:createHash('sha256').update(png).digest('hex')});await mavi.filePart(file.fileId,0,png);await mavi.finishFile({id:request,fileId:file.fileId});
  await mavi.deliver({id:request,note:'İlk tur: ön açı. Diğer açılar yarın.'});
  console.log('Experts QA: two listed partners, one new request for the fixture agency, one delivery waiting for review. Nothing leaves this machine.');}
if(process.argv.includes('--push')){
  // Phone-notification QA: a throwaway VAPID pair made for this run, so the button shows. The worker is not run here,
  // so nothing is posted to a push service.
  const {generateKeyPairSync:gk}=require('node:crypto'),{publicKey,privateKey}=gk('ec',{namedCurve:'P-256'}),jwk=publicKey.export({format:'jwk'});
  Object.assign(process.env,{PLATFORM_WEB_PUSH_ENABLED:'1',PLATFORM_WEB_PUSH_PUBLIC_KEY:Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x,'base64url'),Buffer.from(jwk.y,'base64url')]).toString('base64url'),PLATFORM_WEB_PUSH_PRIVATE_KEY:privateKey.export({format:'jwk'}).d,PLATFORM_WEB_PUSH_SUBJECT:'mailto:qa@ryzevo.example'});
  console.log('Push QA: throwaway VAPID keys; no push is sent.');}
const liveBillingEnv={};
if(process.argv.includes('--live-billing')){
  // Live billing screen with disposable merchant values only: the page can be viewed, but "Pay" must not be pressed.
  Object.assign(liveBillingEnv,{PLATFORM_PAYTR_LIVE_ENABLED:'1',PLATFORM_PAYTR_MERCHANT_ID:'999999',PLATFORM_PAYTR_MERCHANT_KEY:'qa-only-not-a-real-key-1234',PLATFORM_PAYTR_MERCHANT_SALT:'qa-only-not-a-real-salt-1234',PLATFORM_PAYTR_USD_ENABLED:'1',PLATFORM_PAYTR_ORIGIN:'https://ryzevo.example',PLATFORM_BILLING_TERMS_URL:'https://ryzevo.example/satis-sozlesmesi'});
  db.prepare('INSERT OR IGNORE INTO platform_account_emails VALUES(?,?,?)').run(fixture.userId,'qa-owner@ryzevo.example',new Date().toISOString());
  // Self-service trial, because pilots cannot buy a paid period; --live-billing-pilot keeps the pilot view.
  if(!process.argv.includes('--live-billing-pilot')){const start=new Date(),end=new Date(start.getTime()+14*86400000);db.prepare("UPDATE platform_project_entitlements SET mode='trial',trial_owner_id=?,started_at=?,ends_at=? WHERE organization_id=? AND project_id=?").run(fixture.userId,start.toISOString(),end.toISOString(),fixture.organizationId,fixture.projectId);}
  console.log('Live billing QA: disposable merchant values; view only, do not press Pay.');}
if(compassQa){await repo.addMember(fixture.userId,fixture.organizationId,fixture.projectId,{username:'compass-viewer',password:'design-fixture-only-123',role:'viewer'});console.log('Compass QA: first-run owner design-fixture and viewer compass-viewer. No provider grants or real sends.');}
if(billingChecksQa){
  const {ProjectBilling}=load('billing.ts'),scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId};
  const merchantId='123456',merchantKey='qa-only-not-real-key',merchantSalt='qa-only-not-real-salt';
  const config={merchantId,merchantKey,merchantSalt,merchantRevision:createHash('sha256').update(JSON.stringify([merchantId,merchantKey,merchantSalt])).digest('hex'),revision:'a'.repeat(64),origin:'https://ryzevo.example',plans:[{id:'qa',name:'QA fixture',amountMinor:2900,currency:'USD',cadence:'monthly'}],readiness:{provider:'paytr',mode:'sandbox',liveEnabled:false,subscriptionEnabled:false,ready:true,checks:{gate:true,credentials:true,usdAcknowledged:true,origin:true,catalog:true}}};
  const billing=new ProjectBilling(db,scope,encryptionKey,()=>config);
  db.prepare('INSERT OR IGNORE INTO platform_account_emails VALUES(?,?,?)').run(fixture.userId,'billing-qa@ryzevo.example',new Date().toISOString());
  const found={status:'payment_found',amountMinor:2900,totalMinor:2900,currency:'USD',testMode:true,card:true,installments:false,hasRefunds:false};
  const orders=[];
  for(const [i,name]of ['QA · Doğrulanmış test','QA · İade kontrolü','QA · Bekleyen sonuç'].entries()){
    config.plans[0].name=name;
    const order=await billing.start({planId:'qa',idempotencyKey:'qa-fixture-order-'+i,contact:{name:'QA Fixture',phone:'123456789',address:'Disposable QA only'}},'203.0.113.5',async()=>({state:'accepted',token:'qaonlyfixturecheckout123456789'}));
    orders.push(order);
    await billing.check({orderId:order.id,idempotencyKey:'qa-fixture-status-'+i},async()=>i===2?{status:'not_confirmed'}:found);
  }
  db.prepare('UPDATE platform_billing_checks SET created_at=? WHERE order_id=?').run(new Date(Date.now()-61000).toISOString(),orders[1].id);
  await billing.check({orderId:orders[1].id,idempotencyKey:'qa-fixture-refund-check'},async()=>({...found,hasRefunds:true}));
  console.log('Billing inquiry QA uses stub responses ONLY. The HTTP server keeps all provider gates OFF.');
}
if(plansQa){
  for(const username of ['trial-fixture','expired-trial-fixture']){
    const trial=await insertStandardWorkspace(db,'disposable-qa',{organizationName:'Trial QA',projectName:username==='trial-fixture'?'Deneme Projesi':'Süresi Dolmuş Deneme',website:'https://example.com',username,password:'design-fixture-only-123'},'trial');
    const usage=new (load('project-usage.ts').ProjectUsage)(db,{subject:trial.userId,organizationId:trial.organizationId,projectId:trial.projectId});await usage.complete(await usage.reserve());
    if(username==='expired-trial-fixture'){const start=new Date(Date.now()-15*86400000).toISOString();db.prepare('UPDATE platform_project_entitlements SET started_at=?,ends_at=? WHERE project_id=?').run(start,new Date(Date.parse(start)+14*86400000).toISOString(),trial.projectId);}
  }
  console.log('Disposable trial QA: trial-fixture or expired-trial-fixture / design-fixture-only-123');
}
if(usageQa){
  for(let i=0;i<4;i++)await operations.completeAi(await operations.reserveAi());
  await operations.refundAi(await operations.reserveAi());
  const pending=await operations.reserveAi();db.prepare('UPDATE platform_usage_reservations SET created_at=? WHERE id=?').run(new Date(Date.now()-11*60000).toISOString(),pending.id);
  for(let i=0;i<3;i++)await operations.completeAi(await operations.reserveAi('audits'));
  db.prepare("UPDATE platform_usage SET count=count+CASE WHEN resource='ai' THEN 35 ELSE 22 END WHERE organization_id=? AND project_id=? AND resource IN ('ai','audits')").run(fixture.organizationId,fixture.projectId);
}
Object.assign(process.env,{PLATFORM_AUTH_EMAIL_ENABLED:identityQa?'1':'0',PLATFORM_PUBLIC_SIGNUP_ENABLED:identityQa?'1':'0',PLATFORM_AUTH_ORIGIN:`http://${qaHost}:31450`,PLATFORM_AUTH_FROM_EMAIL:'accounts@ryzevo.example',PLATFORM_AUTH_SES_REGION:'eu-west-1',PLATFORM_AUTH_SES_ACCESS_KEY_ID:identityQa?'AKIA'+'A'.repeat(16):'',PLATFORM_AUTH_SES_SECRET_ACCESS_KEY:identityQa?'b'.repeat(40):''});
if(identityQa){
  const identity=new(load('identity.ts').PlatformIdentity)(db,encryptionKey);
  await identity.requestVerification(fixture.userId,'qa@ryzevo.example','design-fixture-only-123','tr');
  await identity.deliverNext(async mail=>console.log(`Disposable verify fixture ONLY: http://${qaHost}:31450/account/verify#token=${mail.token}`));
  await identity.request('signup','new@ryzevo.example','en');
  await identity.deliverNext(async mail=>console.log(`Disposable signup fixture ONLY: http://${qaHost}:31450/register#token=${mail.token}`));
}
if(organizationQa)Object.assign(process.env,{PLATFORM_LINKEDIN_CLIENT_ID:'qa-only-linkedin-app',PLATFORM_LINKEDIN_CLIENT_SECRET:'qa-only-not-real',PLATFORM_LINKEDIN_API_VERSION:'202609',PLATFORM_LINKEDIN_REDIRECT_URI:'http://127.0.0.1:31450/api/platform/social/callback'});
if(process.argv.includes('--product-data')) {
  const {ProductDataSources}=load('product-data.ts'),{ConnectionJobs}=load('connection-jobs.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId};
  const sources=new ProductDataSources(db,scope),jobs=new ConnectionJobs(db,scope);
  const source=await sources.save({name:'Örnek Eğitim API',token:'fixture-source-token',config:{url:'https://learning.example/api/users',auth:'bearer',itemsPath:'result.items',idPath:'studentId',updatedAtPath:'modifiedAt',entityType:'user',attributes:[{key:'completion',path:'learning.progress',type:'number'},{key:'active',path:'active',type:'boolean'},...(process.argv.includes('--recipients')?[{key:'email',path:'email',type:'string'}]:[])],nextCursorPath:'',cursorParam:''}},encryptionKey);
  const modifiedAt=new Date(Date.now()-60000).toISOString();
  const loader=async()=>({items:[{studentId:'learner-0001',modifiedAt,learning:{progress:0},active:true,email:'learner01@example.com'},{studentId:'learner-0002',modifiedAt,learning:{progress:65},active:false,email:'learner02@example.com'},...(process.argv.includes('--recipients')?Array.from({length:20},(_,i)=>({studentId:`learner-${String(i+3).padStart(4,'0')}`,modifiedAt,learning:{progress:20},active:true,email:i===0?'not-an-email':`learner${i+3}@example.com`})):[])],nextCursor:null});
  await sources.preview(source.id,encryptionKey,loader);await sources.setEnabled(source.id,source.version,true);
  await jobs.run((await jobs.enqueue(source.id,'fixture-sync','product.sync')).id,encryptionKey,undefined,undefined,undefined,undefined,loader);
}
if(process.argv.includes('--product-webhooks')) {
  const {ProductWebhooks,authenticateProductWebhook}=load('product-webhooks.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId};
  const hooks=new ProductWebhooks(db,scope),secret=randomBytes(32).toString('hex');
  const source=await hooks.save({name:'Örnek Eğitim Olayları',secret,config:{entityType:'user',attributes:[{key:'completion',type:'number'},{key:'active',type:'boolean'}],eventNames:['lesson.progress']}},encryptionKey);
  const occurredAt=new Date(Date.now()-60000).toISOString();
  const payload={sourceVersion:source.version,events:[{id:'lesson-event-0001',entityId:'learner-0001',eventName:'lesson.progress',occurredAt,attributes:{completion:25,active:true}},{id:'lesson-event-0002',entityId:'learner-0002',eventName:'lesson.progress',occurredAt,attributes:{completion:65,active:false},consent:{channel:'email',status:'opted_out',evidenceRef:'qa-consent-0002',recordedAt:occurredAt}}]};
  await hooks.preview(source.id,payload);await hooks.state(source.id,source.version,'activate');
  const bytes=Buffer.from(JSON.stringify(payload)),timestamp=String(Math.floor(Date.now()/1000));
  const headers=new Headers({'X-Ryzevo-Timestamp':timestamp,'X-Ryzevo-Signature':'v1='+createHmac('sha256',Buffer.from(secret,'hex')).update(`${timestamp}.${source.id}.`).update(bytes).digest('hex')});
  (await authenticateProductWebhook(db,source.id,headers,encryptionKey))(bytes);
}
if(process.argv.includes('--segments')) {
  const {ProductSegments}=load('segments.ts'),segments=new ProductSegments(db,{subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId});
  for(const source of await segments.sources()){
    const rules={kind:'group',op:'and',children:[source.kind==='rest'?{kind:'attribute',field:'completion',op:'lt',value:50}:{kind:'activity',op:'not_within',days:7}]};
    const item=await segments.save({name:source.kind==='rest'?'Profilini tamamlamayanlar':'Henüz aktivite gözlenmeyenler',definition:{sourceId:source.id,sourceVersion:source.version,maxAgeHours:24,rules,goalId:'demo',stageIndex:0}});
    await segments.preview({id:item.id,version:item.version});
  }
}
if(process.argv.includes('--campaign-review')) {
  const {ProductSegments}=load('segments.ts'),{ProjectMarketingStore}=load('marketing-store.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},segments=new ProductSegments(db,scope),qaSources=await segments.sources(),segment=(await segments.list()).find(item=>qaSources.find(source=>source.id===item.definition.sourceId)?.kind==='rest');
  if(!segment)throw new Error('Use --product-data --segments for campaign review QA.');
  await segments.preview({id:segment.id,version:segment.version});const binding=await segments.binding(segment.id,segment.version,'demo'),now=new Date().toISOString();
  await new ProjectMarketingStore(db,scope).saveCampaign({id:'cmp_review_fixture',name:'Profil tamamlama · Onay incelemesi',goalId:'demo',status:'draft',objective:'reactivation',audience:{fillBuckets:[]},channels:{email:true,social:[],whatsapp:false,telegram:false,paidAds:[]},content:{subject:'Bir sonraki adımınız: profilinizi tamamlayın',text:'Merhaba,\n\nProfilinizi tamamlayarak size uygun fırsatlara daha kolay ulaşabilirsiniz.\n\nBu mesaj yalnızca izole kalite kontrol örneğidir.',ctaUrl:'https://example.com/profile'},budget:{currency:'USD',dailyByPlatform:{}},timezone:'Europe/Istanbul',utm:{campaign:'review-fixture'},deliveries:[],segmentBinding:binding,createdAt:now,updatedAt:now},true);
}
if(process.argv.includes('--sender')) {
  const {ProjectMarketingStore}=load('marketing-store.ts'),{EmailRecipients}=load('email-recipients.ts'),{ProductSegments}=load('segments.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId};
  const ses=process.argv.includes('--ses'),region='eu-west-1',accessKeyId='AKIA'+'A'.repeat(16),secretAccessKey='a'.repeat(40);
  await new ProjectMarketingStore(db,scope).saveConnection({provider:'email',integrationId:'qa-sender',accountName:ses?'SES QA · Gerçek kimlik bilgisi yok':'QA SMTP · Gönderim yok',accessToken:ses?load('ses-provider.ts').sesSmtpPassword(secretAccessKey,region):'fixture-only-not-real-credentials',smtp:{host:ses?`email-smtp.${region}.amazonaws.com`:'smtp.sendgrid.net',port:587,user:ses?accessKeyId:'qa-only',fromEmail:'hello@example.com',fromName:'Ryzevo QA'}},encryptionKey);
  if(process.argv.includes('--recipients')){
    const source=(await new ProductSegments(db,scope).sources()).find(source=>source.kind==='rest'),recipients=new EmailRecipients(db,scope,encryptionKey);
    if(source){await recipients.saveMapping({sourceId:source.id,sourceVersion:source.version,field:'email',expectedRevision:null});for(const contact of (await recipients.list(source.id)).contacts.filter(contact=>contact.validEmail).slice(0,8))await recipients.review({sourceId:source.id,contactKey:contact.key,expectedDecisionId:null,decision:'reviewed',evidenceRef:'qa/disposable-fixture',recordedAt:new Date(Date.now()-60000).toISOString(),note:'Disposable QA permission fixture; not real consent.',acknowledged:true});}
  }
}
if(process.argv.includes('--pilot-queue')){
  const {EmailSenders}=load('email-sender.ts'),{CampaignReviews}=load('campaign-review.ts'),{ProjectMarketingStore}=load('marketing-store.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},senders=new EmailSenders(db,scope,encryptionKey),store=new ProjectMarketingStore(db,scope);
  const smtp=(await store.connections()).find(connection=>connection.provider==='email');
  if(!smtp||!await store.campaign('cmp_review_fixture'))throw new Error('Pilot queue QA requires --product-data --segments --campaign-review --recipients --sender.');
  await senders.select({connectionId:smtp.id,maxRecipients:3,expectedRevision:0});
  if(process.argv.includes('--ses'))await new (load('ses-provider.ts').SesProvider)(db,scope,encryptionKey).save({accessKeyId:'AKIA'+'A'.repeat(16),secretAccessKey:'a'.repeat(40),configurationSet:'ryzevo-qa',topicArn:'arn:aws:sns:eu-west-1:123456789012:ryzevo-qa',expectedRevision:0});
  for(const email of ['learner01@example.com','learner4@example.com','learner5@example.com','learner6@example.com'])await senders.allow({email,acknowledged:true,expectedRevision:(await senders.get()).readiness.revision});
  const reviews=new CampaignReviews(db,scope,encryptionKey),checked=await reviews.check('cmp_review_fixture',(await reviews.get('cmp_review_fixture')).digest);
  await reviews.decide('cmp_review_fixture',{decision:'approved',expectedDigest:checked.digest,expectedReviewId:null,note:'Disposable queue QA fixture; no message sent.'});
}
if(process.argv.includes('--attribution')){
  // Attribution QA: an app source with signup, meeting and payment events, two tagged posts, one tagged email and a few
  // people who arrived through them (plus an untagged and a non-Ryzevo signup). Signed in-process; nothing leaves.
  const {ProductWebhooks,authenticateProductWebhook}=load('product-webhooks.ts'),{ProjectMeasurements}=load('measurements.ts'),{ProjectMarketingStore}=load('marketing-store.ts'),{ProjectAttribution}=load('attribution.ts'),{linkTag}=load('link-tracking.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},hooks=new ProductWebhooks(db,scope),secret=randomBytes(32).toString('hex'),store=new ProjectMarketingStore(db,scope);
  const names=['demo.booked','payment.succeeded','user.signed_up'],at=(days,minutes=0)=>new Date(Date.now()-days*86400000-minutes*60000).toISOString();
  const source=await hooks.save({name:'Uygulama olayları',secret,config:{entityType:'user',attributes:[{key:'amount',type:'number'}],eventNames:names}},encryptionKey);
  await hooks.preview(source.id,{sourceVersion:source.version,events:[{id:'qa-preview',entityId:'qa',eventName:'user.signed_up',occurredAt:at(0,5),attributes:{amount:0}}]});await hooks.state(source.id,source.version,'activate');
  await store.saveContent({id:'qa-guide',platform:'linkedin',language:'tr',content:'Kurulum rehberi: https://example.com/rehber',headline:'Kurulum rehberi',prompt:'',timestamp:Date.now()},true);
  await store.saveContent({id:'qa-case',platform:'facebook',language:'tr',content:'Müşteri hikâyesi: https://example.com/hikaye',headline:'Müşteri hikâyesi',prompt:'',timestamp:Date.now()},true);
  await store.saveCampaign({id:'qa-welcome',name:'Hoş geldin e-postası',status:'draft',updatedAt:new Date().toISOString(),content:{subject:'Hoş geldiniz',text:'Başlamak için:',ctaUrl:'https://example.com/basla'},channels:{email:true,social:[],whatsapp:false,telegram:false,paidAds:[]}},true);
  const measure=new ProjectMeasurements(db,scope,encryptionKey);
  for (const [stageIndex, eventName] of (['user.signed_up','demo.booked','payment.succeeded']).entries()) await measure.save({goalId:'demo',stageIndex,connectionId:source.id,metric:'unique_entities',eventName,enabled:false,expectedVersion:0});
  await new ProjectAttribution(db,scope).saveSettings({valueConnectionId:source.id,valueEvent:'payment.succeeded',valueKey:'amount',currency:'TRY'});
  const guide=linkTag(scope,'content','qa-guide'),story=linkTag(scope,'content','qa-case'),mail=linkTag(scope,'campaign','qa-welcome');
  const people=[[guide,'linkedin','social',3],[guide,'linkedin','social',2],[guide,'linkedin','social',1],[guide,'facebook','social',2],[story,'facebook','social',1],[mail,'email','email',2],[mail,'email','email',1],['google-ads-kasim','google','cpc',2],[null,null,null,1]];
  // With --coach --coach-brief: two drafts opened from the approved plan, posted with their tagged link (disposable rows
  // standing in for accepted LinkedIn posts), so the coach's track record has something to show.
  if(process.argv.includes('--coach-brief')){
    const {GrowthCoach,coachPlanId}=load('coach.ts'),{encryptCredentials}=load('credential-envelope.ts'),brief=(await new GrowthCoach(db,scope).approved()).brief,now=new Date().toISOString();
    db.prepare("INSERT OR IGNORE INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES('qa-attribution-social',?,?,'social','linkedin:qa','QA LinkedIn · not real',?,1,?)").run(fixture.organizationId,fixture.projectId,encryptCredentials({accessToken:'qa-not-real'},encryptionKey,fixture.organizationId,fixture.projectId,'qa-attribution-social'),now);
    for (const [i, item] of ((brief?.plan||[]).slice(0,2)).entries()) {const id=`qa-coach-${i}`,job=`qa-coach-job-${i}`,posted=at(20-i*10);
      await store.saveContent({id,platform:'linkedin',language:'tr',content:`${item.title}: https://example.com/koc-${i}`,headline:item.title,prompt:'',timestamp:Date.now(),coachRef:`plan:${coachPlanId(item)}`},true);
      db.prepare("INSERT INTO platform_jobs(id,organization_id,project_id,actor_id,connection_id,revision,idempotency_key,status,created_at,updated_at,job_type) VALUES(?,?,?,?,'qa-attribution-social','r',?,'completed',?,?,'social.publish')").run(job,fixture.organizationId,fixture.projectId,fixture.userId,job,posted,posted);
      db.prepare("INSERT INTO platform_social_publications(job_id,organization_id,project_id,source_kind,source_id,source_digest,body_digest,encrypted_snapshot,mode,state,scheduled_at,submitted_at,timezone,configuration_revision,link_tag) VALUES(?,?,?,'content',?,'qa','qa',?,'publish','accepted',?,?,'Europe/Istanbul','qa',?)").run(job,fixture.organizationId,fixture.projectId,id,encryptCredentials({title:item.title,text:`${item.title}: https://example.com/koc-${i}?utm_source=linkedin&utm_medium=social&utm_campaign=${linkTag(scope,'content',id)}`,accountName:'QA LinkedIn · not real',accountId:'qa',platform:'linkedin'},encryptionKey,fixture.organizationId,fixture.projectId,`publication:${job}`),posted,posted,linkTag(scope,'content',id));
      for(let k=0;k<2-i;k++)people.push([linkTag(scope,'content',id),'linkedin','social',5+k]);}
  }
  const events=[];people.forEach(([campaign,src,medium,days],i)=>{const entityId=`qa-person-${i+1}`;events.push({id:`signup-${i+1}`,entityId,eventName:'user.signed_up',occurredAt:at(days),attributes:{amount:0},...(campaign?{attribution:{campaign,source:src,medium,touchedAt:at(days,30)}}:{})});
    if(i%2===0)events.push({id:`demo-${i+1}`,entityId,eventName:'demo.booked',occurredAt:at(days,-120),attributes:{amount:0}});
    if(i===0||i===3||i===5)events.push({id:`pay-${i+1}`,entityId,eventName:'payment.succeeded',occurredAt:at(0,30+i),attributes:{amount:[1490,790,290][[0,3,5].indexOf(i)]}});});
  for(let i=0;i<events.length;i+=20){const bytes=Buffer.from(JSON.stringify({sourceVersion:source.version,events:events.slice(i,i+20)})),timestamp=String(Math.floor(Date.now()/1000));
    (await authenticateProductWebhook(db,source.id,new Headers({'X-Ryzevo-Timestamp':timestamp,'X-Ryzevo-Signature':'v1='+createHmac('sha256',Buffer.from(secret,'hex')).update(`${timestamp}.${source.id}.`).update(bytes).digest('hex')}),encryptionKey))(bytes);}
  console.log(`Attribution QA: ${people.length} people, ${events.length} signed events, two tagged posts and one tagged email; Analytics shows which work brought them.`);
}
if(process.argv.includes('--crewin-attribution')){
  // Crewin attribution QA (with --crewin): a signed source for the backend's seafarer events bound to Crewin's goal
  // stages, three registered rz_ tags (two shares, one email) and people who arrived through them. The tag registry and
  // the campaigns file are read from a throwaway folder, never the app's data/.
  if(!process.argv.includes('--crewin'))throw new Error('Crewin attribution QA requires --crewin.');
  process.env.CREWIN_WEB_DATA_DIR=path.join(directory,'crewin-data');
  const {ProductWebhooks,authenticateProductWebhook}=load('product-webhooks.ts'),{ProjectMeasurements}=load('measurements.ts'),{newCrewinShareTag,crewinTag,registerCrewinTag}=load('crewin-links.ts');
  const scope={subject:'legacy-admin',organizationId:'crewin',projectId:'crewinjob'},hooks=new ProductWebhooks(db,scope),secret=randomBytes(32).toString('hex');
  const names=['seafarer.registered','seafarer.profile_completed','seafarer.applied'],at=(days,minutes=0)=>new Date(Date.now()-days*86400000-minutes*60000).toISOString();
  const source=await hooks.save({name:'Denizci olayları',secret,config:{entityType:'user',attributes:[{key:'platform',type:'string'}],eventNames:names}},encryptionKey);
  await hooks.preview(source.id,{sourceVersion:source.version,events:[{id:'qa-preview',entityId:'qa',eventName:'seafarer.registered',occurredAt:at(0,5),attributes:{platform:'web'}}]});await hooks.state(source.id,source.version,'activate');
  const measure=new ProjectMeasurements(db,scope,encryptionKey);
  for (const [stageIndex, eventName] of (names).entries()) await measure.save({goalId:'seafarer_activation',stageIndex,connectionId:source.id,metric:'unique_entities',eventName,enabled:false,expectedVersion:0});
  const winter=newCrewinShareTag(),guide=newCrewinShareTag(),mail=crewinTag('email','Profilinizi tamamlayın');
  registerCrewinTag(winter,'share','Kış sezonu ilanları yayında: yeni zabit ve tayfa ilanları https://www.crewinjob.com/jobs');
  registerCrewinTag(guide,'share','Gemi adamı CV rehberi');registerCrewinTag(mail,'email','Profilinizi tamamlayın');
  const people=[[winter,'linkedin',3],[winter,'linkedin',2],[winter,'facebook',2],[winter,'x',1],[guide,'telegram',4],[mail,'email',2],[mail,'email',1],['newsletter-ekim','newsletter',5],[null,null,2]];
  const events=[];people.forEach(([campaign,src,days],i)=>{const entityId=`qa-seafarer-${i+1}`;
    events.push({id:`registered-${i+1}`,entityId,eventName:'seafarer.registered',occurredAt:at(days),attributes:{platform:'web'},...(campaign?{attribution:{campaign,source:src,medium:src==='email'?'email':'social',touchedAt:at(days+1)}}:{})});
    if(i%2===0)events.push({id:`profile-${i+1}`,entityId,eventName:'seafarer.profile_completed',occurredAt:at(days,-90),attributes:{platform:'android'}});
    if(i===0||i===5)events.push({id:`applied-${i+1}`,entityId,eventName:'seafarer.applied',occurredAt:at(0,20+i),attributes:{platform:'web'}});});
  const bytes=Buffer.from(JSON.stringify({sourceVersion:source.version,events})),timestamp=String(Math.floor(Date.now()/1000));
  (await authenticateProductWebhook(db,source.id,new Headers({'X-Ryzevo-Timestamp':timestamp,'X-Ryzevo-Signature':'v1='+createHmac('sha256',Buffer.from(secret,'hex')).update(`${timestamp}.${source.id}.`).update(bytes).digest('hex')}),encryptionKey))(bytes);
  console.log(`Crewin attribution QA: ${people.length} seafarers, ${events.length} signed events; Analytics shows which Crewin share or email brought them.`);
}
if(process.argv.includes('--measurements')){
  const {ProjectMeasurements}=load('measurements.ts'),{defaultMeasurementPeriod}=load('measurement-types.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},measurements=new ProjectMeasurements(db,scope,encryptionKey),source=(await measurements.sources()).find(item=>item.provider==='product_webhook');
  if(!source)throw new Error('Measurement QA requires --product-webhooks.');
  const period=defaultMeasurementPeriod();
  // Explicit historical coverage exists only in this disposable visual fixture.
  db.prepare('UPDATE platform_product_sources SET event_coverage_from=? WHERE connection_id=?').run(`${period.from}T00:00:00.000Z`,source.id);
  db.prepare('UPDATE platform_product_events SET occurred_at=? WHERE connection_id=?').run(`${period.from}T12:00:00.000Z`,source.id);
  const binding=await measurements.save({goalId:'demo',stageIndex:0,connectionId:source.id,metric:'event_count',eventName:'lesson.progress',enabled:false,expectedVersion:0});
  const job=await measurements.enqueue({bindingId:binding.id,expectedVersion:binding.version,...period,idempotencyKey:'visual-measurement-fixture'});await measurements.process(job.id);
}
if(process.argv.includes('--publications')||process.argv.includes('--facebook-publications')||process.argv.includes('--instagram-publications')||process.argv.includes('--x-publications')||organizationQa){
  const {SocialPublications}=load('social-publications.ts'),{ProjectMarketingStore}=load('marketing-store.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},store=new ProjectMarketingStore(db,scope),publications=new SocialPublications(db,scope,encryptionKey);
  const connection=await store.saveConnection({provider:'social',integrationId:'fixture',accountName:'Örnek LinkedIn hesabı',accessToken:'not-a-real-provider-token',social:{platform:'linkedin',accountId:'qa_member'}},encryptionKey);
  await store.saveContent({id:'qa-publication-content',platform:'linkedin',language:'tr',headline:'Büyüme notları · İlk yayın',content:'Ürünümüzün yeni çalışma alanını tanıtıyoruz.\n\nEkibin hedeflerini, içeriklerini ve sonuçlarını aynı yerde buluşturuyoruz.\n\n#Ryzevo\n\nYalnızca izole kalite kontrol örneği; gerçek paylaşım yapılmaz.',timestamp:Date.now(),prompt:''},true);
  const view=await publications.workspace(),source=view.sources[0],input={sourceKind:'content',sourceId:source.id,expectedDigest:source.digest,expectedTargetRevision:view.targets.find(item=>item.id===connection.id).revision,connectionId:connection.id,mode:'rehearsal',idempotencyKey:'qa-social-rehearsal'};
  const job=await publications.enqueue(input);await publications.process(job.id);
  await publications.enqueue({...input,idempotencyKey:'qa-social-future',scheduledAt:new Date(Date.now()+86400000).toISOString()});
  if(organizationQa){
    const {OAuthRequests}=load('oauth-requests.ts'),{linkedinOrganizationConfiguration}=load('linkedin-organization-publishing.ts');
    const config=linkedinOrganizationConfiguration(),company=await store.saveConnection({provider:'social',integrationId:'qa-company',accountName:'Ryzevo QA · Örnek şirket sayfası',accessToken:'not-a-real-company-token',expiresAt:Date.now()+7200000,social:{platform:'linkedin',accountType:'organization',accountId:'100'}},encryptionKey);
    const companyView=await publications.workspace(),source=companyView.sources.find(s=>s.id==='qa-publication-content'),intent={sourceKind:'content',sourceId:source.id,connectionId:company.id,expectedDigest:source.digest,expectedTargetRevision:companyView.targets.find(t=>t.id===company.id).revision,mode:'rehearsal',idempotencyKey:'qa-company-rehearsal'};
    const job=await publications.enqueue(intent);await publications.process(job.id);await publications.enqueue({...intent,idempotencyKey:'qa-company-future',scheduledAt:new Date(Date.now()+86400000).toISOString()});
    const pending=await new OAuthRequests(db,scope,encryptionKey).create('linkedin_organization_selection','','QA ONLY',{accessToken:'not-a-real-selection-token',expiresAt:Date.now()+7200000,memberSub:'qa_only',publishing:true,revision:config.revision,version:config.version,pages:[{id:'100',name:'Örnek Denizcilik Teknolojileri ve Büyüme Ekibi',roles:['ADMINISTRATOR'],available:true,canPublish:true,start:0},{id:'200',name:'Örnek Analitik Şirketi',roles:['ANALYST'],available:true,canPublish:false,start:0},{id:'300',name:'Örnek İçerik Ekibi',roles:['CONTENT_ADMINISTRATOR'],available:true,canPublish:true,start:0}],next:25,hasMore:false,loaded:true});
    const nonce=randomBytes(24).toString('hex');
    selectionPortal=require('node:http').createServer(async (req,res)=>{if(req.url!==`/${nonce}`){res.writeHead(404);res.end();return;}res.writeHead(302,{'Set-Cookie':`platform_linkedin_organization_selection=${pending.state}.${pending.browser}; Path=/api/platform/linkedin-organizations; HttpOnly; SameSite=Lax; Max-Age=600`,'Location':`http://${qaHost}:31450/?tab=project&settings=connections`,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end();await selectionPortal.close();});
    await new Promise((resolve,reject)=>{selectionPortal.once('error',reject);selectionPortal.listen(31451,qaHost,resolve);});
    console.log(`Disposable selection fixture ONLY: http://${qaHost}:31451/${nonce}`);
  }
  if(process.argv.includes('--x-publications')){
    const x=await store.saveConnection({provider:'social',integrationId:'twitter:123',accountName:'ryzevo_qa · Örnek X',accessToken:'not-a-real-x-token',expiresAt:Date.now()+7200000,social:{platform:'twitter',accountId:'123'}},encryptionKey);
    await store.saveContent({id:'qa-x-content',platform:'twitter',language:'tr',headline:'Ryzevo · Yeni bir adım',content:'Bir sonraki iyi adım, birlikte.\n\nHedeflerimizi, içeriklerimizi ve sonuçlarımızı aynı yerde buluşturuyoruz.\n\nhttps://example.com/ryzevo\n\n#Ryzevo\n\nYalnızca izole QA örneği; gerçek paylaşım yapılmaz.',timestamp:Date.now(),prompt:''},true);
    await store.saveContent({id:'qa-x-long-content',platform:'twitter',language:'tr',headline:'Sınır kontrolü · Örnek X',content:'X '.repeat(150),timestamp:Date.now(),prompt:''},true);
    const xView=await publications.workspace(),source=xView.sources.find(s=>s.id==='qa-x-content'),intent={sourceKind:'content',sourceId:source.id,expectedDigest:source.digest,expectedTargetRevision:xView.targets.find(t=>t.id===x.id).revision,connectionId:x.id,mode:'rehearsal',idempotencyKey:'qa-x-rehearsal'};
    const job=await publications.enqueue(intent);await publications.process(job.id);
    await publications.enqueue({...intent,idempotencyKey:'qa-x-future',scheduledAt:new Date(Date.now()+86400000).toISOString()});
  }
  if(process.argv.includes('--facebook-publications')){
    const fb=await store.saveConnection({provider:'social',integrationId:'facebook:100',accountName:'Örnek Facebook sayfası',accessToken:'not-a-real-page-token',social:{platform:'facebook',accountId:'100',graphVersion:'v25.0'}},encryptionKey);
    await store.saveContent({id:'qa-facebook-content',platform:'facebook',language:'tr',headline:'Topluluğumuzdan · Yeni bir adım',content:'Birlikte büyüyen ekipler için yeni bir çalışma alanı.\n\nHedeflerimizi, içeriklerimizi ve sonuçlarımızı tek bir yerde buluşturuyoruz.\n\nBu içerik yalnızca izole QA örneğidir; gerçek paylaşım yapılmaz.',timestamp:Date.now(),prompt:''},true);
    const fbView=await publications.workspace(),fbSource=fbView.sources.find(s=>s.id==='qa-facebook-content'),fbInput={sourceKind:'content',sourceId:fbSource.id,expectedDigest:fbSource.digest,expectedTargetRevision:fbView.targets.find(t=>t.id===fb.id).revision,connectionId:fb.id,mode:'rehearsal',idempotencyKey:'qa-facebook-rehearsal'};
    const fbJob=await publications.enqueue(fbInput);await publications.process(fbJob.id);
    await publications.enqueue({...fbInput,idempotencyKey:'qa-facebook-future',scheduledAt:new Date(Date.now()+86400000).toISOString()});
  }
  if(process.argv.includes('--instagram-publications')){
    const ig=await store.saveConnection({provider:'social',integrationId:'instagram:300',accountName:'ryzevo_qa · Örnek Instagram',accessToken:'not-a-real-page-token',social:{platform:'instagram',accountId:'300',pageId:'100',graphVersion:'v25.0'}},encryptionKey);
    const imageData=require('node:fs').readFileSync(path.join(__dirname,'../public/brand/ryzevo-brand-board.png')).toString('base64');
    await store.saveContent({id:'qa-instagram-content',platform:'instagram',language:'tr',headline:'Ryzevo · Birlikte büyüyoruz',content:'Bir sonraki iyi adım, birlikte.\n\nHedeflerimizi, içeriklerimizi ve sonuçlarımızı tek bir yerde buluşturuyoruz.\n\nBu içerik yalnızca izole QA örneğidir; gerçek paylaşım yapılmaz.\n\n#Ryzevo',imageData,imageMime:'image/png',timestamp:Date.now(),prompt:''},true);
    const igView=await publications.workspace(),igSource=igView.sources.find(s=>s.id==='qa-instagram-content'),igInput={sourceKind:'content',sourceId:igSource.id,expectedDigest:igSource.digest,expectedTargetRevision:igView.targets.find(t=>t.id===ig.id).revision,connectionId:ig.id,mode:'rehearsal',idempotencyKey:'qa-instagram-rehearsal'};
    const igJob=await publications.create(igInput);await publications.process(igJob.id);
    await publications.create({...igInput,idempotencyKey:'qa-instagram-future',scheduledAt:new Date(Date.now()+86400000).toISOString()});
  }
}
if(socialExtensionsQa){
  const {SocialPublications}=load('social-publications.ts'),{ProjectMarketingStore}=load('marketing-store.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},store=new ProjectMarketingStore(db,scope),publications=new SocialPublications(db,scope,encryptionKey);
  const sharp=require('sharp'),brand=require('node:fs').readFileSync(path.join(__dirname,'../public/brand/ryzevo-brand-board.png'));
  const images=[];for(const width of [640,720])images.push({data:(await sharp(brand).resize(width,width,{fit:'contain',background:'#ffffff'}).jpeg({quality:85}).toBuffer()).toString('base64'),mime:'image/jpeg'});
  for(const platform of ['facebook','instagram']){
    const connection=await store.saveConnection({provider:'social',integrationId:`${platform}:100`,accountName:`QA ONLY · ${platform}`,accessToken:'qa-only-no-real-provider-token',expiresAt:Date.now()+86400000,social:{platform,accountId:'100',graphVersion:'v25.0',...(platform==='instagram'?{pageId:'200'}:{})}},encryptionKey);
    const id=`qa-${platform}-media`;
    await store.saveContent({id,platform,language:'tr',headline:platform==='instagram'?'QA · Marka hikayesi / çoklu görsel':'QA · Yeni ürün / Facebook görsel',content:'İzole kalite kontrol taslağı. Gerçek hesap, yayın veya etkileşim ölçümü değildir.',...(platform==='instagram'?{images}:{imageData:images[0].data,imageMime:'image/jpeg'}),timestamp:Date.now(),prompt:''},true);
    const view=await publications.workspace(),source=view.sources.find(s=>s.id===id),target=view.targets.find(t=>t.id===connection.id),job=await publications.create({sourceKind:'content',sourceId:id,connectionId:connection.id,expectedDigest:source.digest,expectedTargetRevision:target.revision,mode:'rehearsal',idempotencyKey:`qa-${platform}-media-rehearsal`});await publications.process(job.id);
    // Display-only acceptance states in a disposable database. Never a real receipt or measurement.
    db.prepare("UPDATE platform_social_publications SET mode='publish',state='accepted',provider_post_id=? WHERE job_id=?").run(platform==='facebook'?'100_555':'800',job.id);
    db.prepare("INSERT INTO platform_social_engagement(job_id,organization_id,project_id,counts_json,observed_at,attempted_at,state) VALUES(?,?,?,?,?,?,?)").run(job.id,fixture.organizationId,fixture.projectId,platform==='facebook'?JSON.stringify({likes:0,comments:2,shares:1}):JSON.stringify({likes:6,comments:0}),new Date().toISOString(),new Date().toISOString(),platform==='facebook'?'unavailable':'ready');
  }
  console.log('Social format QA: disposable fixture counters ONLY. All live provider gates remain OFF.');
}
if(mobileQa){
  const {MobileGrowth}=load('mobile-store.ts'),{MobileDelivery}=load('mobile-delivery.ts'),{recordMobileEvents,registerMobileContact}=load('mobile-ingestion.ts');
  const scope={subject:fixture.userId,organizationId:fixture.organizationId,projectId:fixture.projectId},service=new MobileGrowth(db,scope,encryptionKey),delivery=new MobileDelivery(service);
  const app=await service.saveApp({name:'QA · Örnek Mobil Uygulama',platform:'both',appleId:'123456789',bundleId:'com.example.qa',packageName:'com.example.qa',country:'TR',locale:'tr-TR',website:'https://example.com',scheme:'qamobile',attributionProvider:'bridge',revenueProvider:'bridge',identityConfirmed:false});await service.setSource(app.id,true);
  await service.store.saveCampaign({id:'qa-mobile-campaign',name:'QA · Mobil karşılama',status:'draft',updatedAt:new Date().toISOString(),content:{subject:'Bir sonraki adımınız hazır',text:'Bu içerik yalnız izole mobil QA provasıdır. Gerçek bir kullanıcıya gönderilmez.',ctaUrl:'https://example.com'},channels:{email:true,social:[],whatsapp:false,telegram:false,paidAds:[]}},true);
  for(const provider of ['bridge','appsflyer','adjust','revenuecat','onesignal','branch'])await service.saveIntegration({appId:app.id,provider,config:{appId:'aaaaaaaa-bbbb-4ccc-addd-eeeeeeeeeeee',externalAppId:'qa-provider-app',linkDomain:'example.app.link'},credentials:provider==='onesignal'?{apiKey:'qa-only-not-real-key'}:provider==='branch'?{branchKey:'key_test_onlyfixture123'}:{webhookSecret:randomBytes(32).toString('hex')}});
  const at=new Date(Date.now()-2*86400000).toISOString(),base={entityId:'qa-mobile-user1',occurredAt:at,platform:'ios',details:{identity:'customer',environment:'production',channel:'qa-fixture',campaign:'qa-mobile-launch'}};
  await recordMobileEvents(service,app,'bridge',[{...base,id:'qa-install',kind:'install'},{...base,id:'qa-session',kind:'session'},{...base,id:'qa-purchase',kind:'purchase',details:{...base.details,currency:'USD',amount:10,transaction:'qa-only-transaction'}}]);
  const id=(await registerMobileContact(service,app,{entityId:'qa-mobile-user1',provider:'onesignal',destination:'qa-only-no-real-device',recordedAt:at,evidenceRef:'qa-only/consent',consent:{push:true,inApp:true}})).id;await delivery.setPilot(app.id,id,true);
  await service.auditStore({appId:app.id,store:'android',mode:'manual',title:'QA mobile application listing title is too long',subtitle:'',description:'Disposable QA store metadata only.',screenshotCount:0});
  console.log('MOBILE QA: disposable sample events and contacts ONLY; no provider/network calls.');
}
db.close();
Object.assign(process.env,{PLATFORM_X_CLIENT_ID:process.argv.includes('--x-publications')?'qa-x-app':'',PLATFORM_X_CLIENT_SECRET:process.argv.includes('--x-publications')?'qa-only-not-real':'',PLATFORM_X_REDIRECT_URI:'http://127.0.0.1:31450/api/platform/x/callback'});
// --crewin: a throwaway password for the deployment admin, printed below, so the Crewin workspace (legacy single account)
// can be opened on the isolated server.
const crewinQa=process.argv.includes('--crewin'),crewinQaPassword=crewinQa?randomBytes(12).toString('hex'):'';
const development=process.argv.includes('--dev');
const server = spawn(process.execPath,[require.resolve('next/dist/bin/next'),development?'dev':'start','--hostname',qaHost,'-p','31450'],{cwd:path.join(__dirname,'..'),windowsHide:true,stdio:'inherit',env:{...process.env,NEXT_DIST_DIR:development?'.next-design-qa':'.next-monolith-platform',PLATFORM_DATABASE_PROVIDER:'sqlite',PLATFORM_DATABASE_PATH:database,AUTH_SECRET:randomBytes(32).toString('hex'),PLATFORM_ENCRYPTION_KEY:encryptionKey,ADMIN_USERNAME:'design-fixture-admin',ADMIN_PASSWORD:crewinQa?crewinQaPassword:randomBytes(32).toString('hex'),PLATFORM_GEMINI_API_KEY:'',PLATFORM_EMAIL_PILOT_SEND_ENABLED:ownSender?'1':'0',PLATFORM_SOCIAL_PUBLISH_ENABLED:'0',PLATFORM_MOBILE_SEND_ENABLED:'0',PLATFORM_MOBILE_LINKS_ENABLED:'0',PLATFORM_LINKEDIN_CLIENT_ID:organizationQa?'qa-only-linkedin-app':'',PLATFORM_LINKEDIN_CLIENT_SECRET:organizationQa?'qa-only-not-real':'',PLATFORM_LINKEDIN_API_VERSION:organizationQa?'202609':'',PLATFORM_META_APP_ID:process.argv.includes('--instagram-publications')?'12345':'',PLATFORM_META_APP_SECRET:process.argv.includes('--instagram-publications')?'qa-only-not-real':'',PLATFORM_META_GRAPH_VERSION:'v25.0',PLATFORM_META_REDIRECT_URI:'http://127.0.0.1:31450/api/platform/meta/callback',PLATFORM_PUBLIC_ORIGIN:ownSender?'https://ryzevo.example':'',PLATFORM_PAYTR_SANDBOX_ENABLED:'0',PLATFORM_PAYTR_MERCHANT_ID:'',PLATFORM_PAYTR_MERCHANT_KEY:'',PLATFORM_PAYTR_MERCHANT_SALT:'',PLATFORM_PAYTR_TEST_CATALOG:'[]',...liveBillingEnv}});
console.log(`Isolated QA: http://${qaHost}:31450/login | design-fixture / design-fixture-only-123`);
if(crewinQa)console.log(`Crewin QA: design-fixture-admin / ${crewinQaPassword} opens the Crewin workspace (a new throwaway password each start; its legacy tabs still read the configured Crewin backend; Ryzevo records go to this isolated database).`);
process.on('SIGINT',async ()=>{await selectionPortal?.close();server.kill();});
process.on('SIGTERM',async ()=>{await selectionPortal?.close();server.kill();});
// Geçici fixture veritabanı her çalıştırmada yeniden üretilir; sunucu kapanınca klasörü de kaldır.
server.on('exit',async code=>{await selectionPortal?.close();try{require('node:fs').rmSync(directory,{recursive:true,force:true});}catch{}process.exitCode=code || 0;});
}
void start().catch(error=>{try{db.close();}catch{}console.error('Visual QA fixture could not start.',process.env.QA_DEBUG?error:'');process.exitCode=1;});
