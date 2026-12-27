// Crewin's campaigns to companies with İYS switched on: a company in Türkiye (or without a country) is registered before
// its first email and gets nothing after a rejection; one abroad goes without İYS. The real campaign code, email route
// and opt-out route run against a stand-in İYS, backend and mail sender: no network, no email.
const assert=require('node:assert/strict'),{test}=require('node:test');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {load}=require('./platform-loader.cjs');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crewin-companies-')),agent=path.join(dir,'agent'),KEY='7c'.repeat(32);
fs.mkdirSync(path.join(agent,'modules'),{recursive:true});fs.mkdirSync(path.join(dir,'data'));
fs.writeFileSync(path.join(agent,'modules','api.js'),'module.exports=globalThis.__companyBackend;');
fs.writeFileSync(path.join(agent,'modules','messaging-send.js'),'module.exports=globalThis.__companyMail;');
const ENV={NEXT_PUBLIC_IYS_ENABLED:'1',CREWIN_WEB_DATA_DIR:path.join(dir,'data'),CREWINJOB_AGENT_DIR:agent,PLATFORM_DATABASE_PATH:path.join(dir,'platform.sqlite'),PLATFORM_ENCRYPTION_KEY:KEY,PLATFORM_DATABASE_PROVIDER:undefined,PLATFORM_LEGACY_STORE:undefined,
 AUTH_SECRET:'company-campaign-fixture-secret-only',TRACKING_SECRET:undefined,NEXT_PUBLIC_APP_URL:'https://panel.example.com'};
const saved=Object.fromEntries(Object.keys(ENV).map(key=>[key,process.env[key]]));
for(const [key,value] of Object.entries(ENV))if(value===undefined)delete process.env[key];else process.env[key]=value;
const plain=value=>JSON.parse(JSON.stringify(value)),CREWIN={subject:'legacy-admin',organizationId:'crewin',projectId:'crewinjob'};

const backend={calls:[],preflight:{allowed:true},retry:{dispatchId:'d1',status:'running'}},mails=[];
globalThis.__companyBackend={
 marketingProspectPost:async(name,body)=>{backend.calls.push({name,body:plain(body)});return name==='Preflight'?backend.preflight:name==='RetryDispatch'?backend.retry:{dispatchId:'d1',status:'running',totalRecipients:body.emails?.length};},
 marketingCampaignPost:async(name,body)=>{backend.calls.push({name:`Campaign/${name}`,body:plain(body)});return {dispatchId:'d2',status:'running'};},
 growthAnalyticsPost:async()=>({}),trackActivationEvent:async()=>({}),
};
globalThis.__companyMail={broadcastPersonalizedEmail:async items=>{mails.push(...items.map(item=>({to:item.to,html:item.html})));return {sent:items.length,failed:0,errors:[],results:items.map(item=>({to:item.to,success:true}))};}};
const iys={requests:[],register:new Map(),down:false,delay:0,open:0,most:0};
const answer=(status,body)=>new Response(body===undefined?'':JSON.stringify(body),{status});
const realFetch=globalThis.fetch;
globalThis.fetch=async(target,init={})=>{
 const url=new URL(String(target));
 if(url.hostname==='127.0.0.1'&&url.pathname==='/api/messaging/email/send'){const {NextRequest}=require('next/server');return await load('../../app/api/messaging/email/send/route.ts').POST(new NextRequest(url,{method:'POST',body:init.body,headers:{'Content-Type':'application/json'}}));}
 assert.equal(url.hostname,'api.sandbox.iys.org.tr','no other address is called');
 const body=init.body?JSON.parse(init.body):null;iys.requests.push({path:url.pathname,body});
 if(iys.down)throw new Error('offline');
 iys.most=Math.max(iys.most,++iys.open);if(iys.delay)await new Promise(resolve=>setTimeout(resolve,iys.delay));iys.open--;
 if(url.pathname==='/oauth2/token')return answer(200,{access_token:'fake-token',expires_in:7200});
 if(url.pathname==='/sps/123456/brands')return answer(200,[{brandCode:'654321'}]);
 if(url.pathname.endsWith('/consents/status')){const item=iys.register.get(body.recipient);return item?answer(200,item):answer(404,{});}
 if(url.pathname.endsWith('/consents')){if(iys.refuse===body.recipient)return answer(400,{errors:[{code:'H525',message:'fixture'}]});iys.register.set(body.recipient,{status:body.status,recipientType:body.recipientType});return answer(200,{transactionId:`tx-${iys.requests.length}`});}
 return answer(404,{});
};
const db=load('database.ts').platformDatabase(),{ProjectIys,iysGate,iysEmailKey}=load('iys.ts'),{fetchTransport}=load('iys-client.ts'),e=load('../crewin-iys-email.ts');
const campaigns=load('../campaigns.ts'),dispatch=load('../campaign-dispatch.ts'),{executeCampaign}=load('../campaign-executor.ts'),unsub=load('../legacy-unsubscribe.ts');
const panel=new ProjectIys(db,CREWIN,KEY,fetchTransport);
const added=()=>iys.requests.filter(item=>item.path.endsWith('/consents')).map(item=>item.body.recipient).sort();
const count=suffix=>iys.requests.filter(item=>item.path.endsWith(suffix)).length;
const handed=()=>backend.calls.filter(item=>item.name==='DispatchCampaign').map(item=>item.body.emails);
const reset=()=>{iys.requests.length=0;iys.most=0;backend.calls.length=0;mails.length=0;};
async function campaign(audienceType,emails,extra={}){
 const {companyCountries,...rest}=extra;
 return await campaigns.createCampaign({name:'Şirket kampanyası',objective:'company_acquisition',audience:{fillBuckets:[],audienceType,manualEmails:emails,companyCountries},channels:{social:[],email:true,whatsapp:false,telegram:false,paidAds:[]},
  content:{text:'Merhaba',subject:'Merhaba',...(rest.template===false?{}:{templateId:'t1'})},maxRecipients:rest.maxRecipients,launchAt:rest.launchAt});
}
test.before(async()=>{await new (load('repository.ts').PlatformRepository)(db).bootstrapLegacy('admin');});

test('before a declaration nothing changes: the backend gets the whole list and İYS is not called',async()=>{
 const item=await campaign('company_prospects',['ops@tr.example','info@nl.example'],{companyCountries:{'info@nl.example':'Hollanda'}});
 assert.equal(await dispatch.canUseBackendDispatch(item),true);await dispatch.createCampaignDispatch(item.id);
 assert.deepEqual(handed(),[['ops@tr.example','info@nl.example']]);assert.deepEqual(iys.requests,[]);
 const firms=await campaign('maritime_businesses',['a@firm.example'],{template:false});assert.equal((await executeCampaign(firms.id)).status,'completed');assert.equal(mails.length,1);assert.deepEqual(iys.requests,[]);
});

test('after the declaration nothing goes to companies in Türkiye until İYS is connected and the exemption is on',async()=>{
 reset();await panel.declare({scope:'tr'});
 const item=await campaign('company_prospects',['ops@tr.example','info@nl.example'],{companyCountries:{'info@nl.example':'Hollanda'}});
 await assert.rejects(dispatch.createCampaignDispatch(item.id),error=>error.code==='iys_companies'&&/İYS bağlantısı gerekli/.test(error.message));
 await panel.connect({username:'qa-api-user',password:'fixture-iys-password',iysCode:'123456',brandCode:'654321',environment:'sandbox'});
 await assert.rejects(dispatch.createCampaignDispatch(item.id),/tacir istisnasını açın/);assert.deepEqual(handed(),[]);assert.deepEqual(added(),[]);
 // A list with companies abroad only never needs İYS.
 const abroad=await campaign('company_prospects',['info@nl.example'],{companyCountries:{'info@nl.example':'NL'}});await dispatch.createCampaignDispatch(abroad.id);assert.deepEqual(handed(),[['info@nl.example']]);
 await panel.setMerchantExemption({enabled:true,acknowledged:true});
});

test('a prospect list: companies in Türkiye are registered first, a rejection and an opt-out stay out, abroad is not asked',async()=>{
 reset();iys.register.set('hayir@tr.example',{status:'RET'});
 await unsub.processLegacyUnsubscribe(new URL(unsub.legacyUnsubscribeUrl('ayrildi@tr.example','https://panel.example.com')).searchParams.get('token'));
 const list=['Ops@tr.example','hayir@tr.example','info@nl.example','bilinmiyor@firm.example','ayrildi@tr.example'];
 const item=await campaign('company_prospects',list,{companyCountries:{'ops@tr.example':'Türkiye','hayir@tr.example':'TR','info@nl.example':'Hollanda','ayrildi@tr.example':'TR'}});
 const done=await dispatch.createCampaignDispatch(item.id);
 assert.deepEqual(handed(),[['ops@tr.example','info@nl.example','bilinmiyor@firm.example']]);
 assert.deepEqual(added(),['bilinmiyor@firm.example','ops@tr.example'],'an unknown country counts as Türkiye');
 assert.equal(iys.requests.some(entry=>/nl\.example|ayrildi/.test(entry.body?.recipient||'')),false,'neither the company abroad nor the one that left is reported');
 assert.equal(count('/oauth2/token'),1,'one sign-in for the campaign');assert.deepEqual([...new Set([...iys.register.values()].map(entry=>entry.recipientType).filter(Boolean))],['TACIR']);
 assert.deepEqual(plain(done.heldBack),[{email:'ayrildi@tr.example',reason:'opted_out'},{email:'hayir@tr.example',reason:'iys'}]);
 assert.deepEqual(backend.calls.map(call=>call.name),['Preflight','DispatchCampaign'],'the backend’s own check comes first');
 // Within a day nothing is asked again.
 reset();const again=await campaign('company_prospects',['ops@tr.example']);await dispatch.createCampaignDispatch(again.id);assert.deepEqual(iys.requests,[]);assert.deepEqual(handed(),[['ops@tr.example']]);
 // A retry sends again: fine while nobody left, refused once one of the companies did.
 reset();await dispatch.mutateCampaignDispatch(item.id,'retry');assert.deepEqual(backend.calls.map(call=>call.name),['RetryDispatch']);
 await unsub.processLegacyUnsubscribe(new URL(unsub.legacyUnsubscribeUrl('ops@tr.example','https://panel.example.com')).searchParams.get('token'));
 reset();await assert.rejects(dispatch.mutateCampaignDispatch(item.id,'retry'),error=>error.code==='iys_companies'&&/1 şirket ilk gönderimden sonra/.test(error.message));assert.deepEqual(backend.calls,[]);
});

test('İYS down: no email of the campaign goes, and the next start goes on where this one stopped',async()=>{
 reset();iys.down=true;const item=await campaign('company_prospects',['yeni1@tr.example','yeni2@tr.example']);
 await assert.rejects(dispatch.createCampaignDispatch(item.id),/İYS’ye ulaşılamadı veya saatlik sorgu sınırı doldu/);assert.deepEqual(handed(),[]);
 iys.down=false;reset();await dispatch.createCampaignDispatch(item.id);assert.deepEqual(added(),['yeni1@tr.example','yeni2@tr.example']);assert.equal(handed().length,1);
 // One company İYS does not take waits; the others go.
 reset();iys.refuse='dolu@tr.example';const other=await campaign('company_prospects',['dolu@tr.example','yeni3@tr.example']);
 const done=await dispatch.createCampaignDispatch(other.id);assert.deepEqual(handed(),[['yeni3@tr.example']]);assert.deepEqual(plain(done.heldBack),[{email:'dolu@tr.example',reason:'iys'}]);
 reset();const only=await campaign('company_prospects',['dolu@tr.example']);await assert.rejects(dispatch.createCampaignDispatch(only.id),/hiçbirine göndermeye izin vermiyor/);assert.deepEqual(handed(),[]);iys.refuse=null;
});

test('a campaign for later is checked right before it goes, not a week ahead',async()=>{
 reset();const item=await campaign('company_prospects',['ileri@tr.example'],{launchAt:new Date(Date.now()+7*86400000).toISOString()});
 await assert.rejects(dispatch.createCampaignDispatch(item.id),error=>error.code==='iys_schedule');assert.deepEqual(iys.requests,[]);assert.deepEqual(handed(),[]);
});

test('registered companies go through the panel’s own send: the same registration, rejection and country rules',async()=>{
 reset();const item=await campaign('maritime_businesses',['yeni4@tr.example','hayir@tr.example','ops2@gr.example'],{companyCountries:{'ops2@gr.example':'Yunanistan'}});
 await campaigns.updateCampaign(item.id,{backendId:'9'});assert.equal(await dispatch.canUseBackendDispatch(await campaigns.getCampaign(item.id)),false,'the backend would pick the companies itself');
 await assert.rejects(dispatch.createCampaignDispatch(item.id),error=>error.code==='iys_enforce'&&/kayıtlı şirketlere backend gönderimi kapalı/.test(error.message));
 const done=await executeCampaign(item.id);assert.deepEqual(mails.map(mail=>mail.to).sort(),['ops2@gr.example','yeni4@tr.example']);assert.deepEqual(added(),['yeni4@tr.example']);
 assert.equal(done.status,'partial');assert.equal(done.deliveries[0].error,'1 şirkete gönderilmedi: İYS’de ret vermiş veya İYS’ye kaydedilemedi','measure mode too');
 reset();iys.down=true;const blocked=await campaign('maritime_businesses',['yeni5@tr.example','ops3@gr.example'],{companyCountries:{'ops3@gr.example':'GR'}});
 const failed=await executeCampaign(blocked.id);iys.down=false;assert.equal(failed.status,'failed');assert.match(failed.deliveries[0].error,/Hiçbir e-posta gönderilmedi/);assert.deepEqual(mails,[],'a restart must not send twice');
});

test('a pilot never goes to the whole list through the panel’s own send',async()=>{
 reset();const item=await campaign('company_prospects',['p1@nl.example','p2@nl.example'],{template:false,maxRecipients:1,companyCountries:{'p1@nl.example':'NL','p2@nl.example':'NL'}});
 assert.equal(await dispatch.canUseBackendDispatch(item),false);const done=await executeCampaign(item.id);assert.equal(done.status,'failed');assert.match(done.deliveries[0].error,/Pilot gönderim/);assert.deepEqual(mails,[]);
});

test('a company that leaves through the panel’s link is reported to İYS as a merchant’s opt-out',async()=>{
 reset();const {NextRequest}=require('next/server'),route=load('../../app/api/unsubscribe/route.ts');
 const leave=async email=>await route.POST(new NextRequest('https://panel.example.com/api/unsubscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:new URL(unsub.legacyUnsubscribeUrl(email,'https://panel.example.com')).searchParams.get('token')})}));
 const queued=()=>db.prepare("SELECT status,source,recipient_type,state FROM platform_iys_outbox").all();
 const res=await leave('yeni4@tr.example');assert.equal(res.status,200);assert.deepEqual(await res.json(),{unsubscribed:true});
 assert.deepEqual(plain(await queued()),[{status:'RET',source:'HS_WEB',recipient_type:'TACIR',state:'queued'}]);
 assert.equal(await iysGate(db,CREWIN,'EPOSTA',iysEmailKey(CREWIN,KEY,'yeni4@tr.example')),'iys_rejected');
 await leave('yeni4@tr.example');assert.equal((await queued()).length,1,'once');
 // An address İYS never heard of from us is only kept out here.
 assert.equal((await leave('kisi@example.com')).status,200);assert.equal((await queued()).length,1);assert.equal((await unsub.legacySuppressed(['kisi@example.com'])).size,1);
});

test('a big list shares one sign-in, stays under İYS’s request limit and stops at the time limit without sending',async()=>{
 const p={mode:path.join(dir,'mode.json'),pending:path.join(dir,'pending.json')},firms=n=>Array.from({length:n},(_,i)=>({email:`buyuk${i}@tr.example`,business:true}));
 reset();iys.delay=5;let at=Date.now();
 const gate=await e.crewinEmailGate(db,KEY,firms(12),p,{spacingMs:20});assert.equal(gate.allowed.size,12);assert.equal(count('/oauth2/token'),1);assert.equal(added().length,12);
 assert.ok(iys.most<=3);assert.ok(Date.now()-at>=24*20,'25 requests, 20 ms apart');
 reset();const part=await e.crewinEmailGate(db,KEY,firms(40),p,{spacingMs:20,budgetMs:200});iys.delay=0;
 assert.match(part.block,/^İYS kaydı sürüyor: \d+\/40 şirket hazır\. Hiçbir e-posta gönderilmedi/);assert.equal(part.allowed.size,0);const first=added().length;assert.ok(first>0&&first<28);
 reset();assert.equal((await e.crewinEmailGate(db,KEY,firms(40),p,{spacingMs:0})).allowed.size,40);assert.equal(added().length,28-first,'the rest only');
});

test('declared “none” or İYS switched off: no request, everyone goes',async()=>{
 reset();await panel.declare({scope:'none'});const item=await campaign('company_prospects',['hayir2@tr.example','info@nl.example']);await dispatch.createCampaignDispatch(item.id);
 assert.deepEqual(handed(),[['hayir2@tr.example','info@nl.example']]);assert.deepEqual(iys.requests,[]);await panel.declare({scope:'tr'});
 process.env.NEXT_PUBLIC_IYS_ENABLED='0';
 try{reset();const off=await campaign('company_prospects',['hayir3@tr.example'],{launchAt:new Date(Date.now()+86400000).toISOString()});await dispatch.createCampaignDispatch(off.id);
  const firms=await campaign('maritime_businesses',['hayir4@tr.example']);await campaigns.updateCampaign(firms.id,{backendId:'10'});assert.equal(await dispatch.canUseBackendDispatch(await campaigns.getCampaign(firms.id)),true);
  assert.deepEqual(handed(),[['hayir3@tr.example']]);assert.deepEqual(iys.requests,[]);
 }finally{process.env.NEXT_PUBLIC_IYS_ENABLED='1';}
});

test('the address box keeps each company’s country',()=>{
 const {parseCompanyLines,companyAudience,companyLines}=load('../company-emails.ts');
 const rows=parseCompanyLines('Ops@Shipco.com; Yunanistan\n a@b.example ,c@d.example;NL\n\nops@shipco.com;Türkiye');
 const list=plain(companyAudience([...rows,{email:'a@b.example',country:'Türkiye'}]));
 assert.deepEqual(list,{emails:['Ops@Shipco.com','a@b.example','c@d.example'],countries:{'ops@shipco.com':'Yunanistan','c@d.example':'NL','a@b.example':'Türkiye'}});
 assert.equal(companyLines(list.emails,list.countries),'Ops@Shipco.com; Yunanistan\na@b.example; Türkiye\nc@d.example; NL');
 assert.deepEqual(plain(companyAudience(parseCompanyLines(companyLines(list.emails,list.countries)))),list,'editing a campaign keeps them');
 assert.deepEqual(plain(companyAudience([{email:'x@y.example'}])),{emails:['x@y.example']});
});

test.after(async()=>{globalThis.fetch=realFetch;delete globalThis.__companyBackend;delete globalThis.__companyMail;try{db.close?.();}catch{/* closed */}
 for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;});
