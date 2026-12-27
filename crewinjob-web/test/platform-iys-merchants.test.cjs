// A merchant (tacir) needs no consent, but its address must be in İYS before the first message, and nothing goes after a
// rejection there (Regulation Art. 6/6). The stand-in in sales-fixture.cjs answers as İYS's documentation says.
const assert=require('node:assert/strict'),{test}=require('node:test');
const {load}=require('./platform-loader.cjs'),{withSalesAndIys,plain,KEY}=require('./sales-fixture.cjs');
const {deliverDueOutreach,processProspectUnsubscribe}=load('prospect-outreach.ts'),{WAIT_LABELS}=load('prospect-outreach-types.ts');
const {iysGate,iysEmailKey,iysAttention,deliverIysOutbox,pullIysChanges,queueIysConsent}=load('iys.ts'),{IysClient,IysError}=load('iys-client.ts');
const ORIGIN='https://ryzevo.example',GULUS=['Gülüş Diş','https://gulus.example'],MODA=['Moda Klinik','https://moda.example'],ZAHN=['Zahn Berlin','https://zahn.example'];
const MAIL='info@gulus.example',DAY=86400000;
const start=async(f,id)=>{const draft=plain(await f.sales().draft({id,mode:'template'})).outreach[id];return plain(await f.sales().approve({id,expectedRevision:draft.revision,acknowledged:true},ORIGIN)).outreach[id];};
const due=(f,id)=>f.db.prepare('UPDATE platform_prospect_outreach SET next_due_at=? WHERE prospect_id=?').run(new Date(Date.now()-1000).toISOString(),id);
const added=f=>f.iys.requests.filter(item=>item.path.endsWith('/consents')).map(item=>item.body),asked=f=>f.iys.requests.filter(item=>item.path.endsWith('/consents/status')).length;
// A check made more than a day ago, with no change feed read since.
const old=f=>{const at=new Date(Date.now()-2*DAY).toISOString();f.db.prepare('UPDATE platform_iys_merchants SET checked_at=?').run(at);f.db.prepare('UPDATE platform_iys_recipients SET checked_at=?').run(at);};
const gate=(f,email=MAIL)=>iysGate(f.db,f.scope,'EPOSTA',iysEmailKey(f.scope,KEY,email));
const view=async(f,id)=>plain(await f.sales().read()).outreach[id];
const work=(f,deps={})=>deliverDueOutreach(f.db,KEY,{deliver:f.deliver,anyTime:true,iys:f.iys.transport,...deps});

test('the first email registers the company, before it goes; the follow-ups do not register again',()=>withSalesAndIys(async f=>{
  await f.connectIys();const id=await f.prospect(...GULUS);let atSend=null;
  const deliver=f.deliver;f.deliver=async(...input)=>{atSend=f.iys.register.get(MAIL)||'none';return await deliver(...input);};
  assert.equal((await start(f,id)).sentSteps,1);assert.equal(f.mails.length,1);
  assert.equal(atSend.status,'ONAY','in the register before the email leaves');
  assert.deepEqual(added(f),[{recipient:MAIL,type:'EPOSTA',status:'ONAY',recipientType:'TACIR'}],'no source and no date: nobody gave a consent');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM platform_audit WHERE operation='iys.merchant.register'").get().n,1);
  assert.equal((await f.projectIys.view()).merchants.list[0].status,'ONAY');assert.equal(await gate(f),null);
  // Within a day nothing is asked; after that only the rejection check runs.
  const before=asked(f);due(f,id);assert.equal(await work(f),1);assert.equal(asked(f),before);
  old(f);due(f,id);assert.equal(await work(f),1);assert.equal(asked(f),before+1);assert.equal(added(f).length,1);assert.equal(f.mails.length,3);
}));

test('an approval alone registers nobody, and neither does an email that has to wait',()=>withSalesAndIys(async f=>{
  await f.connectIys();const id=await f.prospect(...GULUS),draft=plain(await f.sales().draft({id,mode:'template'})).outreach[id];
  // Sunday: approved, but the email waits for the company's business hours.
  const RealDate=Date,sunday=RealDate.parse('2026-11-08T09:00:00Z');global.Date=class extends RealDate{constructor(...a){a.length?super(...a):super(sunday);}static now(){return sunday;}};
  try{const item=plain(await f.sales(f.scope,{anyTime:false}).approve({id,expectedRevision:draft.revision,acknowledged:true},ORIGIN)).outreach[id];assert.equal(item.state,'active');assert.equal(item.sentSteps,0);}finally{global.Date=RealDate;}
  assert.equal(f.mails.length,0);assert.ok(asked(f)>0,'the rejection check ran');assert.deepEqual(added(f),[]);assert.equal(f.iys.register.size,0);
  f.db.prepare('UPDATE platform_prospect_outreach SET state=? WHERE prospect_id=?').run('active',id);due(f,id);assert.equal(await work(f),1);assert.equal(added(f).length,1);
}));

test('a company already in the register is left as it is; one that rejected there is never registered over',()=>withSalesAndIys(async f=>{
  await f.connectIys();const id=await f.prospect(...GULUS),other=await f.prospect(...MODA);
  f.iys.register.set(MAIL,{status:'ONAY'});assert.equal((await start(f,id)).sentSteps,1);assert.deepEqual(added(f),[]);
  // Approved while İYS had no record; the rejection came before the email went.
  const draft=plain(await f.sales().draft({id:other,mode:'template'})).outreach[other],real=f.deliver;let calls=0;
  const late=f.iys.transport;f.iys.register.delete('iletisim@moda.example');
  const transport=async request=>{if(new URL(request.url).pathname.endsWith('/consents/status')&&++calls===2)f.iys.register.set('iletisim@moda.example',{status:'RET',consentDate:'2026-12-01 10:00:00',source:'IYS_WEB'});return await late(request);};
  const item=plain(await f.sales(f.scope,{iys:transport,deliver:real}).approve({id:other,expectedRevision:draft.revision,acknowledged:true},ORIGIN)).outreach[other];
  assert.equal(calls,2);assert.equal(item.state,'stopped');assert.equal(item.stopReason,'blocked');assert.equal(f.mails.length,1);assert.deepEqual(added(f),[]);assert.equal(f.iys.register.get('iletisim@moda.example').status,'RET');
}));

test('an answer that is not clearly “no record” registers nobody and holds the email',()=>withSalesAndIys(async f=>{
  await f.connectIys();const id=await f.prospect(...GULUS);
  const unclear=[{status:200,body:'<html>maintenance</html>'},{status:200,body:{message:'?'}},{status:404,body:{errors:[{code:'H355',message:'no right'}]}},{status:400,body:{errors:[{code:'H097',message:'?'}]}},{status:403,body:{errors:[{code:'H521',message:'closed'}]}},{status:503,body:null},{status:429,body:null}];
  f.iys.statusAnswer=unclear[0];assert.equal((await start(f,id)).sentSteps,0);
  for(const answer of unclear){f.iys.statusAnswer=answer;due(f,id);assert.equal(await work(f),0);const item=await view(f,id);assert.equal(item.state,'active');assert.equal(item.wait,'iys',JSON.stringify(answer));}
  assert.deepEqual(added(f),[]);assert.equal(f.mails.length,0);
  // “Not found” and an empty answer both mean no record.
  for(const answer of [{status:404,body:null},{status:200,body:{}},{status:200,body:null},{status:204,body:null}])assert.equal(await new IysClient({username:'u',password:'p',iysCode:'123456',brandCode:'654321',environment:'sandbox'},async request=>request.url.endsWith('/token')?{status:200,body:{access_token:'t'}}:answer).status(MAIL,'EPOSTA','TACIR'),null);
  f.iys.statusAnswer=null;due(f,id);assert.equal(await work(f),1);assert.equal(added(f).length,1);
}));

test('when İYS refuses the registration the email waits and says so, and goes once İYS takes it',()=>withSalesAndIys(async f=>{
  await f.connectIys();const id=await f.prospect(...GULUS);f.iys.refuseWith='H525';
  let item=await start(f,id);assert.equal(item.state,'active');assert.equal(item.sentSteps,0);assert.equal(item.wait,'iys_register');assert.ok(WAIT_LABELS.iys_register.every(Boolean));
  assert.ok(Date.parse(item.nextDueAt)-Date.now()>50*60000,'tried again in an hour');assert.equal(await gate(f),'iys_unregistered');assert.equal(f.mails.length,0);
  f.iys.refuseWith=null;due(f,id);assert.equal(await work(f),1);item=await view(f,id);assert.equal(item.sentSteps,1);assert.equal(item.wait,null);
}));

test('İYS says it already holds this status: that is a registration too',()=>withSalesAndIys(async f=>{
  await f.connectIys();const id=await f.prospect(...GULUS);f.iys.refuseWith='H174';
  assert.equal((await start(f,id)).sentSteps,1);assert.equal(await gate(f),null);
}));

test('abroad, with İYS off or declared “none”, nobody is registered',()=>withSalesAndIys(async f=>{
  await f.connectIys();const abroad=await f.prospect(...ZAHN,'Almanya');assert.equal((await start(f,abroad)).sentSteps,1);
  process.env.NEXT_PUBLIC_IYS_ENABLED='0';const id=await f.prospect(...GULUS);assert.equal((await start(f,id)).sentSteps,1);
  assert.equal(f.mails.length,2);assert.equal(f.iys.requests.length,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM platform_iys_merchants').get().n,0);
}));

test('the company’s opt-out reaches İYS as a rejection; one İYS has no record of needs no report',()=>withSalesAndIys(async f=>{
  await f.connectIys();const id=await f.prospect(...GULUS);await start(f,id);
  await processProspectUnsubscribe(f.db,/unsubscribe\?token=(rzvs1_[A-Za-z0-9_-]{43})/.exec(f.mails[0].text)[1],false,KEY);
  assert.deepEqual(plain(await deliverIysOutbox(f.db,KEY,f.iys.transport)),{sent:1,failed:0});assert.equal(f.iys.register.get(MAIL).status,'RET');assert.equal(await gate(f),'iys_rejected');
  const last=added(f).at(-1);assert.equal(last.recipientType,'TACIR');assert.ok(last.source&&last.consentDate,'an update needs both');
  // It said no before the first email: İYS takes no rejection without a record (H175), and the team is not alarmed.
  await queueIysConsent(f.db,f.scope,KEY,{channel:'EPOSTA',recipient:'iletisim@moda.example',status:'RET',source:'HS_EPOSTA',consentDate:new Date().toISOString(),actor:f.a.userId});
  assert.deepEqual(plain(await deliverIysOutbox(f.db,KEY,f.iys.transport)),{sent:1,failed:0});assert.equal((await iysAttention(f.db,f.scope)).items.length,0);assert.equal(await gate(f,'iletisim@moda.example'),'iys_rejected','the opt-out holds here');
  // Marked as a merchant later and asked about again, it is still not registered.
  await f.projectIys.addMerchants({channel:'EPOSTA',recipients:'iletisim@moda.example',evidence:'QA Ltd'});const n=added(f).length,result=await f.projectIys.query([{channel:'EPOSTA',value:'iletisim@moda.example'}]);
  assert.equal(result.registered,0);assert.equal(result.ret,1);assert.equal(added(f).length,n);assert.equal(await gate(f,'iletisim@moda.example'),'iys_rejected');
}));

test('a registration is no consent of an individual, and another İYS account starts from nothing',()=>withSalesAndIys(async f=>{
  await f.connectIys();const id=await f.prospect(...GULUS);await start(f,id);assert.equal(await gate(f),null);
  // The exemption off, or the mark removed: the same address needs a consent.
  await f.projectIys.setMerchantExemption({enabled:false});assert.equal(await gate(f),'iys_no_consent');
  await f.projectIys.setMerchantExemption({enabled:true,acknowledged:true});assert.equal(await gate(f),'iys_unregistered');
  due(f,id);assert.equal(await work(f),1);assert.equal(added(f).length,1,'İYS still has the record');assert.equal(await gate(f),null);
  const key=iysEmailKey(f.scope,KEY,MAIL);await f.projectIys.removeMerchant({channel:'EPOSTA',key});assert.equal(await gate(f),'iys_no_consent');
  // İYS keeps the two kinds apart, and its change feed says which one changed.
  const changes=list=>async request=>new URL(request.url).pathname.endsWith('/consents/changes')?{status:200,body:{after:'c1',list:request.url.includes('after')?[]:list}}:await f.iys.transport(request);
  const pull=async list=>{f.db.prepare('UPDATE platform_iys_settings SET next_pull_at=NULL,pull_cursor=NULL,lease_until=NULL').run();await pullIysChanges(f.db,KEY,changes(list.map(item=>({recipient:MAIL,type:'EPOSTA',consentDate:'2026-12-01 10:00:00',source:'IYS_WEB',...item}))));};
  await pull([{status:'ONAY',recipientType:'TACIR'}]);assert.equal(await gate(f),'iys_no_consent');await pull([{status:'ONAY',recipientType:'BIREYSEL'}]);assert.equal(await gate(f),null);
  due(f,id);assert.equal(await work(f),1);assert.equal(await gate(f),null);await pull([{status:'RET',recipientType:'TACIR'}]);assert.equal(await gate(f),'iys_rejected');
  // From the sandbox to the live account: registered there as well.
  const next=await f.prospect(...MODA);f.iys.register.clear();assert.equal((await start(f,next)).sentSteps,1);const n=added(f).length;
  await f.projectIys.connect({username:'qa-api-user',password:'fixture-iys-password',iysCode:'123456',brandCode:'654321',environment:'production'});f.iys.register.clear();
  due(f,next);assert.equal(await work(f),1);assert.equal(added(f).length,n+1);
}));

test('the same İYS brand can be connected again: a new password, after a disconnect, from the sandbox to the live account',()=>withSalesAndIys(async f=>{
  await f.connectIys();const again=async(environment,password='fixture-iys-password')=>(await f.projectIys.connect({username:'qa-api-user',password,iysCode:'123456',brandCode:'654321',environment})).connection;
  assert.equal((await again('sandbox','fixture-iys-password-2')).environment,'sandbox');assert.equal((await again('production')).environment,'production');
  assert.equal((await f.projectIys.revoke()).connection,null);assert.equal((await again('production')).brandCode,'654321');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM platform_connections WHERE provider='iys'").get().n,1);
}));

test('the client names what İYS refused without the address or the password',async()=>{
  const client=new IysClient({username:'u',password:'secret-fixture',iysCode:'123456',brandCode:'654321',environment:'sandbox'},async request=>request.url.endsWith('/token')?{status:200,body:{access_token:'t'}}:{status:400,body:{errors:[{code:'H525',message:MAIL}]}});
  await assert.rejects(client.addConsent({recipient:MAIL,type:'EPOSTA',status:'ONAY',recipientType:'TACIR'}),error=>error instanceof IysError&&error.code==='rejected'&&error.detail==='H525'&&!error.message.includes(MAIL)&&!error.message.includes('secret'));
});
