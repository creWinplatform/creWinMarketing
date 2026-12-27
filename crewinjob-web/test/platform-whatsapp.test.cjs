const assert=require('node:assert/strict');
const {test}=require('node:test');
const {load}=require('./platform-loader.cjs');
const {coachRun,plain}=require('./coach-fixture.cjs');
const {ProjectWhatsApp,deliverWhatsAppBatches,normalizePhone,templateParams,whatsAppGraph,verifyWhatsAppHook,receiveWhatsAppHook}=load('whatsapp.ts');
const {ProjectMessaging}=load('messaging-sources.ts');
const KEY='56'.repeat(32),TOKEN='EAAFixtureWhatsAppTokenOnly_not_real';
// Disposable Graph API: answers by path, records each call. No network is used.
const fakeGraph=(overrides={})=>{const calls=[];const graph=async(method,path,token,params={},body)=>{calls.push({method,path,token,params,body});
  if(overrides[path])return overrides[path](body);
  if(path==='1234567890')return {status:200,payload:{display_phone_number:'+90 212 000 00 00',verified_name:'Ryzevo QA',quality_rating:'GREEN'}};
  if(path==='9988776655/phone_numbers')return {status:200,payload:{data:[{id:'1234567890'}]}};
  if(path==='9988776655/message_templates')return {status:200,payload:{data:[
    {name:'kampanya_duyuru',language:'tr',status:'APPROVED',category:'MARKETING',components:[{type:'HEADER',format:'TEXT',text:'Duyuru'},{type:'BODY',text:'Merhaba, {{1}} için yeni dönem {{2}} tarihinde başlıyor.'}]},
    {name:'bekleyen',language:'tr',status:'PENDING',category:'MARKETING',components:[{type:'BODY',text:'x'}]},
    {name:'gorselli',language:'tr',status:'APPROVED',category:'MARKETING',components:[{type:'HEADER',format:'IMAGE'},{type:'BODY',text:'Yeni dönem {{1}}'},{type:'BUTTONS',buttons:[{type:'QUICK_REPLY',text:'Bilgi'},{type:'URL',text:'Kayıt',url:'https://ryzevo.example/kayit/{{1}}'}]}]},
    {name:'kuponlu',language:'tr',status:'APPROVED',category:'MARKETING',components:[{type:'BODY',text:'z'},{type:'BUTTONS',buttons:[{type:'COPY_CODE',example:'KOD'}]}]},
    {name:'iki_dugme',language:'tr',status:'APPROVED',category:'MARKETING',components:[{type:'BODY',text:'z'},{type:'BUTTONS',buttons:[{type:'URL',text:'A',url:'https://a.example/{{1}}'},{type:'URL',text:'B',url:'https://b.example/{{1}}'}]}]},
    {name:'baslik_degiskenli',language:'tr',status:'APPROVED',category:'MARKETING',components:[{type:'HEADER',format:'TEXT',text:'Merhaba {{1}}'},{type:'BODY',text:'z'}]},
    {name:'giris_kodu',language:'tr',status:'APPROVED',category:'AUTHENTICATION',components:[{type:'BODY',text:'{{1}}'}]}]}};
  if(path==='1234567890/messages')return {status:200,payload:{messages:[{id:`wamid.${calls.length}FixtureOnly`}]}};
  return {status:404,payload:{}};};return {calls,graph};};
const {ProjectIys}=load('iys.ts');
// With İYS switched on, live batches need a declaration; these fixtures declare none.
const setup=async(f,graph)=>{if(process.env.NEXT_PUBLIC_IYS_ENABLED==='1')await new ProjectIys(f.db,f.scope,KEY).declare({scope:'none'});const wa=new ProjectWhatsApp(f.db,f.scope,KEY,graph);await wa.connect({phoneNumberId:'1234567890',wabaId:'9988776655',accessToken:TOKEN});await wa.refreshTemplates();
  await wa.addContacts({phones:'+90 532 111 22 33\n+905321112234, 00905321112235',evidence:'QA form 2026-10',consentAt:'2026-10-01',acknowledged:true});return wa;};
const draft=async (wa,patch={})=>{const s=await wa.read();return await wa.saveBatch({name:'Yeni dönem',templateName:'kampanya_duyuru',templateLanguage:'tr',params:['STCW kursu','3 Kasım'],contactIds:s.contacts.map(c=>c.id),...patch});};
const run=fn=>coachRun(async f=>{const saved={...process.env};try{process.env.PLATFORM_WHATSAPP_SEND_ENABLED='0';await fn(f);}finally{process.env.PLATFORM_WHATSAPP_SEND_ENABLED=saved.PLATFORM_WHATSAPP_SEND_ENABLED;}});

test('phone numbers need an international format and template variables are counted once',()=>{
  assert.equal(normalizePhone('+90 (532) 111-22-33'),'+905321112233');assert.equal(normalizePhone('0090 532 111 22 33'),'+905321112233');
  for(const bad of ['05321112233','532 111','+0123456789','+90abc'])assert.equal(normalizePhone(bad),null,bad);
  assert.equal(templateParams('{{1}} ve {{2}}, yine {{1}}'),2);
});
test('the Graph client only reaches the allowed WhatsApp paths with the token in the header',async()=>{
  const original=globalThis.fetch,seen=[];globalThis.fetch=async(url,options)=>{seen.push({url:String(url),options});return Response.json({ok:true});};
  try{await whatsAppGraph('GET','1234567890',TOKEN,{fields:'verified_name'});assert.match(seen[0].url,/^https:\/\/graph\.facebook\.com\/v\d+\.\d\/1234567890\?fields=verified_name$/);
    assert.equal(seen[0].options.headers.Authorization,`Bearer ${TOKEN}`);assert.doesNotMatch(seen[0].url,/access_token/);assert.equal(seen[0].options.redirect,'error');
    for(const bad of ['me/accounts','123/../me','1234567890/subscribed_apps'])await assert.rejects(whatsAppGraph('GET',bad,TOKEN),bad);
  }finally{globalThis.fetch=original;}
});
test('connect, templates and contacts: approved body-only templates, separate consent, encrypted numbers',run(async f=>{
  const {graph,calls}=fakeGraph();
  await assert.rejects(new ProjectWhatsApp(f.db,f.scope,KEY,fakeGraph({'9988776655/phone_numbers':()=>({status:200,payload:{data:[{id:'111'}]}})}).graph).connect({phoneNumberId:'1234567890',wabaId:'9988776655',accessToken:TOKEN}),error=>error.status===409,'the number must belong to the WABA');
  const wa=await setup(f,graph),snapshot=await wa.read();
  assert.equal(snapshot.account.verifiedName,'Ryzevo QA');assert.deepEqual(plain(snapshot.templates.map(t=>t.name)),['gorselli','kampanya_duyuru'],'pending, authentication, copy-code, two-dynamic-button and text-header-variable templates are left out');
  const media=snapshot.templates[0];assert.equal(media.headerFormat,'IMAGE');assert.equal(media.buttonUrl,'https://ryzevo.example/kayit/{{1}}');assert.equal(snapshot.templates[1].params,2);assert.equal(snapshot.templates[1].headerFormat,'TEXT');assert.equal(snapshot.templates[1].buttonUrl,null);
  assert.equal(snapshot.contacts.length,3);assert.ok(snapshot.contacts.every(c=>/^\+90•••\d{2}$/.test(c.hint)));
  const dump=JSON.stringify(f.db.prepare('SELECT * FROM platform_whatsapp_contacts').all())+JSON.stringify(f.db.prepare('SELECT * FROM platform_connections').all())+JSON.stringify(snapshot);
  assert.doesNotMatch(dump,/5321112233|EAAFixture/,'numbers and the token are stored only encrypted and never reach the browser');
  assert.equal((await wa.addContacts({phones:'+905321112233',evidence:'again',consentAt:'2026-10-02',acknowledged:true})).existing,1,'the same number is not added twice');
  for(const bad of [{acknowledged:false},{evidence:''},{consentAt:'2999-01-01'},{phones:'05321112233'}])await assert.rejects(async ()=>await wa.addContacts({phones:'+905321119999',evidence:'x',consentAt:'2026-10-01',acknowledged:true,...bad}),JSON.stringify(bad));
  const viewer=await f.member('viewer');assert.equal((await new ProjectWhatsApp(f.db,viewer,KEY,graph).read()).contacts.length,0,'viewers see no contacts');await assert.rejects(async ()=>await new ProjectWhatsApp(f.db,viewer,KEY,graph).addContacts({phones:'+905321119999',evidence:'x',consentAt:'2026-10-01',acknowledged:true}),error=>error.status===403);
  assert.equal((await new ProjectWhatsApp(f.db,f.other,KEY,graph).read()).account,null,'other projects see nothing');
  assert.ok(calls.every(call=>call.token===TOKEN));
}));
test('a batch is approved on its exact content; rehearsal never contacts WhatsApp',run(async f=>{
  const {graph,calls}=fakeGraph(),wa=await setup(f,graph);
  await assert.rejects(async ()=>await draft(wa,{params:['tek']}),/2 değişken/);await assert.rejects(async ()=>await draft(wa,{params:['satır\nkırılımı','x']}));await assert.rejects(async ()=>await draft(wa,{templateName:'bekleyen'}),error=>error.status===409);
  let batch=(await draft(wa)).batches[0];assert.equal(batch.preview,'Merhaba, STCW kursu için yeni dönem 3 Kasım tarihinde başlıyor.');
  await assert.rejects(async ()=>await wa.queue({id:batch.id,expectedDigest:batch.digest,mode:'rehearsal'}),error=>error.status===409,'drafts are not queued');
  batch=(await wa.approve({id:batch.id,expectedDigest:batch.digest})).batches[0];assert.equal(batch.approved,true);
  batch=(await wa.saveBatch({id:batch.id,expectedRevision:batch.revision,name:'Yeni dönem',templateName:'kampanya_duyuru',templateLanguage:'tr',params:['STCW kursu','4 Kasım'],contactIds:batch.contactIds})).batches[0];assert.equal(batch.approved,false,'an edit clears the approval');
  batch=(await wa.approve({id:batch.id,expectedDigest:batch.digest})).batches[0];
  const before=calls.length;batch=(await wa.queue({id:batch.id,expectedDigest:batch.digest,mode:'rehearsal'})).batches[0];
  const done=await wa.process(batch.id);assert.equal(done.state,'done');assert.equal(done.counts.rehearsed,3);assert.equal(calls.length,before,'rehearsal made no call');
  const second=(await draft(wa)).batches[0],approved=(await wa.approve({id:second.id,expectedDigest:second.digest})).batches.find(b=>b.id===second.id);
  await assert.rejects(async ()=>await wa.queue({id:approved.id,expectedDigest:approved.digest,mode:'send',acknowledged:true}),error=>error.status===409,'the server switch is off by default');
}));
const NEW_TOKEN='EAAFixtureWhatsAppNewToken_not_real',account=(phoneNumberId,accessToken=TOKEN,wabaId='9988776655')=>({phoneNumberId,wabaId,accessToken});
const rows=f=>f.db.prepare("SELECT id,integration_id,active FROM platform_connections WHERE provider='whatsapp' ORDER BY integration_id").all();
test('a new token for the connected number keeps its templates, approved batches and webhook',run(async f=>{
  const {graph,calls}=fakeGraph(),wa=await setup(f,graph),first=(await wa.read()).account.connectionId;
  const hook=(await wa.setupHooks({appSecret:'ab'.repeat(16)})).snapshot.hook.callbackPath;
  let batch=(await draft(wa)).batches[0];batch=(await wa.approve({id:batch.id,expectedDigest:batch.digest})).batches[0];
  const after=await wa.connect(account('1234567890',NEW_TOKEN));
  assert.equal(after.account.connectionId,first);assert.equal(rows(f).length,1);assert.equal(after.hook.callbackPath,hook,'the address given to Meta goes on working');
  assert.deepEqual(plain(after.templates.map(t=>t.name)),['gorselli','kampanya_duyuru']);
  assert.equal(after.batches[0].state,'approved');assert.equal(after.batches[0].approved,true);
  process.env.PLATFORM_WHATSAPP_SEND_ENABLED='1';await wa.queue({id:batch.id,expectedDigest:batch.digest,mode:'send',acknowledged:true});
  assert.equal((await wa.process(batch.id)).counts.accepted,3);
  assert.ok(calls.filter(call=>call.path==='1234567890/messages').every(call=>call.token===NEW_TOKEN),'the messages go with the new token');
}));
test('changing the number stops waiting batches, and an earlier number can be connected again',run(async f=>{
  const {graph}=fakeGraph({'2234567890':()=>({status:200,payload:{display_phone_number:'+90 212 000 00 01',verified_name:'Ryzevo QA 2',quality_rating:'GREEN'}}),'9988776655/phone_numbers':()=>({status:200,payload:{data:[{id:'1234567890'},{id:'2234567890'}]}})}),wa=await setup(f,graph);
  const first=(await wa.read()).account.connectionId,hook=(await wa.setupHooks({appSecret:'ab'.repeat(16)})).snapshot.hook.callbackPath;
  let batch=(await draft(wa)).batches[0];batch=(await wa.approve({id:batch.id,expectedDigest:batch.digest})).batches[0];await wa.queue({id:batch.id,expectedDigest:batch.digest,mode:'rehearsal'});
  const second=await wa.connect(account('2234567890'));
  assert.notEqual(second.account.connectionId,first);assert.equal(second.batches[0].state,'cancelled');assert.equal(second.batches[0].counts.skipped,3);assert.equal(second.hook,null);assert.equal(second.templates.length,0);
  assert.equal(f.db.prepare('SELECT encrypted_credentials e FROM platform_connections WHERE id=?').get(first).e,'','the token of the earlier number is gone');
  const back=await wa.connect(account('1234567890',NEW_TOKEN));
  assert.equal(back.account.connectionId,first);assert.equal(back.account.displayPhone,'+90 212 000 00 00');assert.equal(back.hook.callbackPath,hook);
  assert.equal(back.templates.length,0,'templates are fetched again');assert.equal(back.batches[0].state,'cancelled','nothing that was stopped starts again');
  assert.deepEqual(plain(rows(f).map(row=>[row.integration_id,row.active])),[['1234567890',1],['2234567890',0]]);
}));
test('after a disconnect or with another business account the number starts clean',run(async f=>{
  const {graph}=fakeGraph({'9988776600/phone_numbers':()=>({status:200,payload:{data:[{id:'1234567890'}]}})}),wa=await setup(f,graph),{ProjectMarketingStore}=load('marketing-store.ts');
  const approved=async()=>{let batch=(await draft(wa)).batches[0];batch=(await wa.approve({id:batch.id,expectedDigest:batch.digest})).batches[0];return batch.id;},state=(snapshot,id)=>snapshot.batches.find(item=>item.id===id).state;
  let id=await approved();await new ProjectMarketingStore(f.db,f.scope).revokeConnection((await wa.read()).account.connectionId);assert.equal((await wa.read()).account,null);
  let again=await wa.connect(account('1234567890'));assert.equal(state(again,id),'cancelled');assert.equal(again.templates.length,0);
  await wa.refreshTemplates();id=await approved();
  again=await wa.connect(account('1234567890',TOKEN,'9988776600'));assert.equal(again.account.wabaId,'9988776600');assert.equal(state(again,id),'cancelled');assert.equal(again.templates.length,0);assert.equal(rows(f).length,1);
}));
test('real sends need the switch, the publish duty and consent at the moment of sending; interrupted sends are never repeated',run(async f=>{
  const {graph,calls}=fakeGraph(),wa=await setup(f,graph);process.env.PLATFORM_WHATSAPP_SEND_ENABLED='1';
  const admin=await f.member('admin'),asAdmin=new ProjectWhatsApp(f.db,admin,KEY,graph);
  let batch=(await draft(wa)).batches[0];batch=(await wa.approve({id:batch.id,expectedDigest:batch.digest})).batches[0];
  await assert.rejects(async ()=>await asAdmin.queue({id:batch.id,expectedDigest:batch.digest,mode:'send',acknowledged:true}),error=>error.status===403,'an admin without the publish duty cannot send');
  await assert.rejects(async ()=>await wa.queue({id:batch.id,expectedDigest:batch.digest,mode:'send'}),error=>error.status===409,'an explicit acknowledgement is required');
  batch=(await wa.queue({id:batch.id,expectedDigest:batch.digest,mode:'send',acknowledged:true})).batches[0];
  const contacts=(await wa.read()).contacts;await wa.optOut({id:contacts[0].id});
  const done=await wa.process(batch.id);assert.equal(done.state,'done');assert.equal(done.counts.accepted,2);assert.equal(done.counts.skipped,1,'an opt-out after queueing is honoured');
  const sends=calls.filter(call=>call.path==='1234567890/messages');assert.equal(sends.length,2);
  assert.deepEqual(plain(sends[0].body.template),{name:'kampanya_duyuru',language:{code:'tr'},components:[{type:'body',parameters:[{type:'text',text:'STCW kursu'},{type:'text',text:'3 Kasım'}]}]});assert.match(sends[0].body.to,/^90532111223\d$/);
  assert.equal((await new ProjectWhatsApp(f.db,f.scope,KEY,graph).read()).sentToday,2);
  // A network failure is uncertain, a 4xx is rejected; neither is retried.
  const flaky=fakeGraph({'1234567890/messages':()=>{throw new Error('reset');}}),wa2=new ProjectWhatsApp(f.db,f.scope,KEY,flaky.graph);
  let next=(await draft(wa2,{contactIds:[contacts[1].id]})).batches[0];next=(await wa2.approve({id:next.id,expectedDigest:next.digest})).batches[0];next=(await wa2.queue({id:next.id,expectedDigest:next.digest,mode:'send',acknowledged:true})).batches[0];
  assert.equal((await wa2.process(next.id)).counts.uncertain,1);assert.equal((await wa2.process(next.id)).counts.uncertain,1);assert.equal(flaky.calls.filter(c=>c.path.endsWith('/messages')).length,1);
  // Queued by an admin who then loses the duty: the remaining messages are skipped.
  await new ProjectMessaging(f.db,f.scope,KEY).setDuty({userId:admin.subject,duty:'publish',granted:true});
  let third=(await draft(wa,{contactIds:[contacts[1].id,contacts[2].id]})).batches[0];third=(await wa.approve({id:third.id,expectedDigest:third.digest})).batches[0];
  await asAdmin.queue({id:third.id,expectedDigest:third.digest,mode:'send',acknowledged:true});await new ProjectMessaging(f.db,f.scope,KEY).setDuty({userId:admin.subject,duty:'publish',granted:false});
  const before=calls.length;assert.equal(await deliverWhatsAppBatches(f.db,KEY,graph),1);assert.equal(calls.length,before,'nothing was sent after the duty was taken away');
  assert.ok(f.db.prepare("SELECT COUNT(*) n FROM platform_audit WHERE operation LIKE 'whatsapp.%'").get().n>=10);
}));
test('per-recipient values, signed delivery receipts and STOP replies; reply text is not kept with contacts or audit rows',run(async f=>{
  const {graph,calls}=fakeGraph(),wa=await setup(f,graph),{createHmac}=require('node:crypto'),SECRET='ab'.repeat(16);process.env.PLATFORM_WHATSAPP_SEND_ENABLED='1';
  const contacts=(await wa.read()).contacts.slice().sort((a,b)=>a.hint.localeCompare(b.hint)),ids=contacts.map(c=>c.id);
  await assert.rejects(async ()=>await draft(wa,{overrides:{[ids[0]]:['tek']}}),/2 değişken/);
  let batch=(await draft(wa,{overrides:{[ids[0]]:['Ayşe’nin kursu','']}})).batches[0];assert.deepEqual(plain(batch.overrides),{[ids[0]]:['Ayşe’nin kursu','']});
  batch=(await wa.approve({id:batch.id,expectedDigest:batch.digest})).batches[0];await wa.queue({id:batch.id,expectedDigest:batch.digest,mode:'send',acknowledged:true});await wa.process(batch.id);
  const bodies=calls.filter(c=>c.path==='1234567890/messages').map(c=>c.body.template.components[0].parameters.map(p=>p.text));
  assert.equal(bodies.filter(values=>values[0]==='Ayşe’nin kursu'&&values[1]==='3 Kasım').length,1,'one recipient got its own value, the other variable kept the batch value');assert.equal(bodies.filter(values=>values[0]==='STCW kursu').length,2);
  await assert.rejects(async ()=>await wa.setupHooks({appSecret:'short'}));
  const setup_=await wa.setupHooks({appSecret:SECRET}),hookId=setup_.snapshot.hook.callbackPath.split('/').pop();assert.match(hookId,/^[a-f0-9]{32}$/);
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM platform_whatsapp_hooks').all()),new RegExp(setup_.verifyToken+'|'+SECRET),'the verify token and the app secret are not stored in clear');
  const q=(token,mode='subscribe')=>new URLSearchParams({'hub.mode':mode,'hub.verify_token':token,'hub.challenge':'12345'});
  assert.equal(await verifyWhatsAppHook(f.db,hookId,q(setup_.verifyToken)),'12345');assert.equal(await verifyWhatsAppHook(f.db,hookId,q('wrong')),null);assert.equal(await verifyWhatsAppHook(f.db,'0'.repeat(32),q(setup_.verifyToken)),null);
  const ids_=f.db.prepare("SELECT provider_message_id id,contact_id FROM platform_whatsapp_messages WHERE state='accepted'").all();
  const sign=body=>`sha256=${createHmac('sha256',SECRET).update(body).digest('hex')}`;
  const event=(value)=>Buffer.from(JSON.stringify({object:'whatsapp_business_account',entry:[{id:'9988776655',changes:[{field:'messages',value:{messaging_product:'whatsapp',metadata:{phone_number_id:'1234567890'},...value}}]}]}));
  const delivered=event({statuses:[{id:ids_[0].id,status:'read',timestamp:'1760000100'},{id:ids_[0].id,status:'delivered',timestamp:'1760000050'},{id:ids_[1].id,status:'failed',timestamp:'1760000060'}]});
  await assert.rejects(async ()=>await receiveWhatsAppHook(f.db,KEY,hookId,delivered,'sha256='+'0'.repeat(64)),error=>error.status===401,'unsigned callbacks are refused');
  assert.equal((await receiveWhatsAppHook(f.db,KEY,hookId,delivered,sign(delivered))).statuses,2,'read is not downgraded by a late delivered');
  assert.deepEqual(plain((await wa.read()).batches.find(b=>b.id===batch.id).delivery),{failed:1,read:1});
  const other=event({statuses:[{id:ids_[2].id,status:'read'}]}),wrong=JSON.parse(other);wrong.entry[0].changes[0].value.metadata.phone_number_id='111';const wrongBytes=Buffer.from(JSON.stringify(wrong));
  assert.equal((await receiveWhatsAppHook(f.db,KEY,hookId,wrongBytes,sign(wrongBytes))).statuses,0,'events for another number are ignored');
  const phone=require('node:crypto');void phone;
  const stop=event({contacts:[{wa_id:'905321112233',profile:{name:'Private Name'}}],messages:[{from:'905321112233',id:'wamid.in1',type:'text',text:{body:'  STOP. '}}]}),chat=event({messages:[{from:'905321112234',id:'wamid.in2',type:'text',text:{body:'Merhaba, fiyat nedir?'}}]});
  assert.equal((await receiveWhatsAppHook(f.db,KEY,hookId,stop,sign(stop))).optOuts,1);assert.equal((await receiveWhatsAppHook(f.db,KEY,hookId,chat,sign(chat))).optOuts,0,'other replies do not opt out');
  const after=(await wa.read()).contacts.find(c=>c.optedOut);assert.equal(after.optOutSource,'reply');
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM platform_whatsapp_contacts').all())+JSON.stringify(f.db.prepare('SELECT * FROM platform_audit').all()),/Private Name|fiyat nedir|905321112233/,'reply text, names and numbers are not stored');
}));
test('a queued batch stops when its approver loses the approval right',run(async f=>{
  const {graph,calls}=fakeGraph(),wa=await setup(f,graph);process.env.PLATFORM_WHATSAPP_SEND_ENABLED='1';
  const approver=await f.member('admin'),asApprover=new ProjectWhatsApp(f.db,approver,KEY,graph);
  let batch=(await draft(wa)).batches[0];batch=(await asApprover.approve({id:batch.id,expectedDigest:batch.digest})).batches[0];
  await wa.queue({id:batch.id,expectedDigest:batch.digest,mode:'send',acknowledged:true});
  await f.repo.updateMember(f.scope.subject,f.scope.organizationId,f.scope.projectId,approver.subject,'editor',true);
  const done=await wa.process(batch.id);assert.equal(done.counts.skipped,3);assert.equal(calls.filter(c=>c.path.endsWith('/messages')).length,0,'nothing is sent once the approval right is gone');
}));
test('schema47 is additive and repeatable',coachRun(async f=>{
  const fs=require('node:fs'),path=require('node:path'),{openPlatformDatabase}=load('database.ts'),file=path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'whatsapp-')),'fixture.sqlite');
  await f.db.backup(file);let db=openPlatformDatabase(file);require('./schema-fixture.cjs').removeWhatsAppSchema(db);assert.equal(db.prepare('SELECT MAX(version) n FROM platform_migrations').get().n,46);db.close();
  db=openPlatformDatabase(file);assert.equal(db.prepare('SELECT MAX(version) n FROM platform_migrations').get().n,89);assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='platform_whatsapp_messages'").get());db.close();
}));
test('image-header and URL-button templates: the batch carries a public https link and the button ending, both approved and sent',run(async f=>{
  const {graph,calls}=fakeGraph(),wa=await setup(f,graph);process.env.PLATFORM_WHATSAPP_SEND_ENABLED='1';
  const ids=(await wa.read()).contacts.map(c=>c.id).slice(0,1),base={name:'Görselli',templateName:'gorselli',templateLanguage:'tr',params:['STCW'],contactIds:ids};
  await assert.rejects(async ()=>await wa.saveBatch(base),/https/,'a media header needs a link');
  for(const link of ['http://cdn.example/a.jpg','https://localhost/a.jpg','https://127.0.0.1/a.jpg','https://user:pw@cdn.example/a.jpg','https://cdn.example:8443/a.jpg','https://intranet/a.jpg'])await assert.rejects(async ()=>await wa.saveBatch({...base,extras:{headerLink:link,buttonParam:'stcw'}}),/https/,link);
  for(const ending of ['','a b','//evil.example','x'.repeat(201)])await assert.rejects(async ()=>await wa.saveBatch({...base,extras:{headerLink:'https://cdn.example/a.jpg',buttonParam:ending}}),/Düğme/,ending);
  let batch=(await wa.saveBatch({...base,extras:{headerLink:'https://cdn.example/a.jpg',buttonParam:'stcw-2026?ref=wa'}})).batches[0];
  assert.deepEqual(plain(batch.extras),{headerLink:'https://cdn.example/a.jpg',buttonParam:'stcw-2026?ref=wa'});
  const other=(await wa.saveBatch({...base,extras:{headerLink:'https://cdn.example/b.jpg',buttonParam:'stcw-2026?ref=wa'}})).batches[0];assert.notEqual(other.digest,batch.digest,'the link is part of what is approved');
  batch=(await wa.approve({id:batch.id,expectedDigest:batch.digest})).batches.find(b=>b.id===batch.id);batch=(await wa.queue({id:batch.id,expectedDigest:batch.digest,mode:'send',acknowledged:true})).batches.find(b=>b.id===batch.id);
  assert.equal((await wa.process(batch.id)).counts.accepted,1);
  const sent=calls.filter(call=>call.path==='1234567890/messages').at(-1);
  assert.deepEqual(plain(sent.body.template.components),[{type:'header',parameters:[{type:'image',image:{link:'https://cdn.example/a.jpg'}}]},{type:'body',parameters:[{type:'text',text:'STCW'}]},{type:'button',sub_type:'url',index:'1',parameters:[{type:'text',text:'stcw-2026?ref=wa'}]}]);
  // A template whose content changed on Meta after approval is not sent with the old approval.
  let again=(await wa.saveBatch({...base,extras:{headerLink:'https://cdn.example/a.jpg',buttonParam:'stcw'}})).batches[0];again=(await wa.approve({id:again.id,expectedDigest:again.digest})).batches.find(b=>b.id===again.id);
  await wa.queue({id:again.id,expectedDigest:again.digest,mode:'send',acknowledged:true});
  f.db.prepare("UPDATE platform_whatsapp_templates SET body='Başka metin {{1}}' WHERE name='gorselli'").run();
  const before=calls.length;const result=await wa.process(again.id);assert.equal(result.counts.skipped,1);assert.equal(calls.length,before);
}));
test('batches saved in the same millisecond still list the newest first',run(async f=>{
  const {graph}=fakeGraph(),wa=await setup(f,graph),first=(await draft(wa)).batches[0],second=(await draft(wa,{name:'İkinci'})).batches[0];
  // Force the tie that a fast machine produces: both rows share one updated_at.
  f.db.prepare('UPDATE platform_whatsapp_batches SET updated_at=?').run('2026-10-23T10:00:00.000Z');
  assert.deepEqual(plain((await wa.read()).batches.map(batch=>batch.id)),[second.id,first.id]);
}));
