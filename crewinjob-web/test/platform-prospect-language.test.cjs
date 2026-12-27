// Selling to companies in Türkiye and abroad from one project: the company's country decides the language of everything
// it reads (the team can pick another) and whether İYS is asked. Texts for the team stay in the project's language.
const assert=require('node:assert/strict'),{test}=require('node:test');
const {load}=require('./platform-loader.cjs'),{withSales,withSalesAndIys,plain,KEY}=require('./sales-fixture.cjs');
const {countryLanguage,pickedLanguage}=load('prospect-language.ts'),{inTurkiye}=load('country-code.ts');
const {openProspectAnalysis,ProspectFinder}=load('prospect-finder.ts'),{deliverDueOutreach,processProspectUnsubscribe}=load('prospect-outreach.ts');
const {ProspectBooking,ProspectProposals,openProposal,publicBooking}=load('prospect-workflow.ts'),{jobGuide}=load('job-guide.ts');
const ORIGIN='https://ryzevo.example',ZAHN=['Zahn Berlin','https://zahn.example'],GULUS=['Gülüş Diş','https://gulus.example'],MODA=['Moda Klinik','https://moda.example'],KENT=['Kent Ofis','https://kent.example'];
const TURKISH=/[ğışİŞĞ]|Merhaba|için/;
const speak=(f,language)=>f.db.prepare("INSERT INTO platform_project_settings(project_id,organization_id,language,brand_voice,goals) VALUES(?,?,?,'','[]') ON CONFLICT(project_id) DO UPDATE SET language=excluded.language").run(f.a.projectId,f.a.organizationId,language);
const brief=(f,value)=>{const now=new Date().toISOString();f.db.prepare('INSERT INTO platform_growth_coach(organization_id,project_id,answers_json,brief_json,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(f.a.organizationId,f.a.projectId,'{}',JSON.stringify(value),f.a.userId,now,now);};
const country=async(f,id,value)=>{const item=(await f.prospects.read()).prospects.find(row=>row.id===id);await f.prospects.update({id,reason:item.reason,contactRole:item.contactRole,sector:item.sector,country:value,expectedRevision:item.revision});};
const start=async(f,id,input={})=>{const draft=plain(await f.sales().draft({id,mode:'template',...input})).outreach[id];return plain(await f.sales().approve({id,expectedRevision:draft.revision,acknowledged:true},ORIGIN)).outreach[id];};
const due=(f,id)=>{f.db.prepare('UPDATE platform_prospect_outreach SET next_due_at=? WHERE prospect_id=?').run(new Date(Date.now()-1000).toISOString(),id);};
const bookingPage=f=>new ProspectBooking(f.db,f.scope,KEY).save({enabled:true,title:'Tanışma görüşmesi',durationMin:30,weekdays:[1,2,3,4,5],startHour:10,endHour:17,noticeHours:1,horizonDays:14});
const count=(f,table)=>f.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;

test('the country decides the default: Turkish in Türkiye, English abroad, the project’s language when it is not known',()=>{
  for(const value of ['TR','Türkiye','turkey','İstanbul, Türkiye']){assert.equal(countryLanguage(value,'en'),'tr',value);assert.equal(inTurkiye(value),true,value);}
  for(const value of ['DE','Almanya','Germany','Berlin, Deutschland','ABD','United Kingdom']){assert.equal(countryLanguage(value,'tr'),'en',value);assert.equal(inTurkiye(value),false,value);}
  for(const value of ['','Atlantis']){assert.equal(countryLanguage(value,'tr'),'tr');assert.equal(countryLanguage(value,'en'),'en');assert.equal(inTurkiye(value),true,'without a known country the rules of Türkiye hold');}
  assert.equal(pickedLanguage(undefined),null);assert.equal(pickedLanguage(''),null);assert.equal(pickedLanguage('en'),'en');assert.throws(()=>pickedLanguage('de'),error=>error.status===400);
});

test('a company abroad is written to in English from the first email to the last, whatever happens to its card',()=>withSales(async f=>{
  process.env.PLATFORM_PROSPECT_EMAIL_ENABLED='1';await bookingPage(f);brief(f,{language:'tr',positioning:'Klinikler için online randevu yazılımı'});
  const id=await f.prospect(...ZAHN,'Almanya'),sales=f.sales();
  let snap=plain(await sales.read());assert.deepEqual(snap.recipients[id],{country:'DE',home:false,language:'en'});
  const draft=plain(await sales.draft({id,mode:'template'})).outreach[id];assert.equal(draft.language,'en');assert.match(draft.steps[0].subject,/^A short note for Zahn Berlin$/);
  for(const text of [...draft.steps.map(step=>step.subject+step.body),draft.linkedin,draft.whatsapp])assert.ok(!TURKISH.test(text),text);
  assert.ok(!draft.steps[0].body.includes('randevu'),'the Turkish positioning line stays out of an English email');
  snap=plain(await sales.approve({id,expectedRevision:draft.revision,acknowledged:true},ORIGIN));const mail=f.mails[0];
  assert.match(mail.text,/Pick a time to talk: https:\/\/ryzevo\.example\/randevu#k=rzb_[A-Za-z0-9_-]{24}&lang=en/);assert.match(mail.text,/If you prefer not to receive emails like this: https:\/\/ryzevo\.example\/unsubscribe\?token=rzvs1_/);
  assert.ok(!TURKISH.test(mail.text),mail.text);assert.match(mail.html,/<html lang="en">/);assert.match(mail.html,/href="[^"]+&amp;lang=en"/);
  const analysis=plain(await openProspectAnalysis(f.db,/analiz#token=([A-Za-z0-9_-]{43})/.exec(mail.text)[1],true));assert.equal(analysis.language,'en');assert.ok(analysis.findings.length&&analysis.findings.every(item=>!TURKISH.test(item.text)));
  // The follow-up goes on in the same language and thread, even after the card and the project change.
  await country(f,id,'Türkiye');speak(f,'tr');due(f,id);assert.equal(await deliverDueOutreach(f.db,KEY,{deliver:f.deliver,anyTime:true}),1);
  assert.equal(f.mails[1].subject,`Re: ${mail.subject}`);assert.match(f.mails[1].text,/If you prefer not to receive emails like this/);assert.ok(!TURKISH.test(f.mails[1].text));
}));

test('a company in Türkiye gets Turkish, also from an English project; one without a country gets the project’s language',()=>withSales(async f=>{
  process.env.PLATFORM_PROSPECT_EMAIL_ENABLED='1';await bookingPage(f);brief(f,{language:'tr',positioning:'Klinikler için online randevu yazılımı'});
  const home=await f.prospect(...GULUS,'Türkiye'),unknown=await f.prospect(...MODA,'');
  let snap=plain(await f.sales().read());assert.deepEqual(snap.recipients[home],{country:'TR',home:true,language:'tr'});assert.deepEqual(snap.recipients[unknown],{country:null,home:true,language:'tr'});
  const first=plain(await f.sales().draft({id:home,mode:'template'})).outreach[home];assert.ok(first.steps[0].body.includes('online randevu yazılımı'),'the positioning line in its own language');
  await start(f,home);assert.match(f.mails[0].text,/Görüşme için uygun bir zaman seçin: \S+&lang=tr/);assert.match(f.mails[0].text,/Bu tür e-postaları almak istemiyorsanız/);assert.match(f.mails[0].html,/<html lang="tr">/);
  due(f,home);await deliverDueOutreach(f.db,KEY,{deliver:f.deliver,anyTime:true});assert.match(f.mails[1].subject,/^Ynt: /);
  assert.equal(plain(await f.sales().draft({id:unknown,mode:'template'})).outreach[unknown].language,'tr');
  speak(f,'en');snap=plain(await f.sales().read());assert.equal(snap.recipients[home].language,'tr');assert.equal(snap.recipients[unknown].language,'en');
  assert.equal(plain(await f.sales().draft({id:unknown,mode:'template'})).outreach[unknown].language,'en');
}));

test('the team can pick the language per draft; saving, sending and the follow-ups keep it',()=>withSales(async f=>{
  process.env.PLATFORM_PROSPECT_EMAIL_ENABLED='1';
  const abroad=await f.prospect(...ZAHN,'Germany'),home=await f.prospect(...GULUS,'TR'),sales=f.sales();
  await assert.rejects(sales.draft({id:abroad,mode:'template',language:'de'}),error=>error.status===400);
  // A Turkish-speaking owner in Berlin, and a foreign chain's branch in Istanbul.
  let item=plain(await sales.draft({id:abroad,mode:'template',language:'tr'})).outreach[abroad];assert.equal(item.language,'tr');assert.match(item.steps[0].body,/^Merhaba/);
  item=plain(await sales.draft({id:home,mode:'template',language:'en'})).outreach[home];assert.equal(item.language,'en');assert.match(item.steps[0].body,/^Hello/);
  // An edit without a language keeps it; an edit can also change it, for texts the team translated itself.
  const edit={id:home,steps:item.steps,linkedin:item.linkedin,whatsapp:item.whatsapp};
  await assert.rejects(sales.save({...edit,expectedRevision:item.revision,language:'fr'}),error=>error.status===400);
  item=plain(await sales.save({...edit,expectedRevision:item.revision})).outreach[home];assert.equal(item.language,'en');
  item=plain(await sales.save({...edit,expectedRevision:item.revision,language:'tr',steps:[{subject:'Kısa bir not',body:'Merhaba,\n\nbulgular: {{analiz}}\n\nKısaca konuşalım mı?'}]})).outreach[home];assert.equal(item.language,'tr');
  item=plain(await sales.save({...edit,expectedRevision:item.revision,language:'en'})).outreach[home];
  await sales.approve({id:home,expectedRevision:item.revision,acknowledged:true},ORIGIN);assert.match(f.mails[0].text,/If you prefer not to receive/);
  assert.equal(plain(await openProspectAnalysis(f.db,/analiz#token=([A-Za-z0-9_-]{43})/.exec(f.mails[0].text)[1],true)).language,'en','the page behind the link too');
  due(f,home);await deliverDueOutreach(f.db,KEY,{deliver:f.deliver,anyTime:true});assert.match(f.mails[1].subject,/^Re: /);assert.match(f.mails[1].text,/If you prefer not to receive/);
}));

test('only what the site lacks is called an opening; something it already has never is',()=>withSales(async f=>{
  const home=await f.prospect(...GULUS,'TR'),abroad=await f.prospect(...ZAHN,'Almanya'),sales=f.sales();
  const see=(id,signals)=>f.db.prepare('UPDATE platform_prospect_insights SET signals_json=? WHERE prospect_id=?').run(JSON.stringify(Object.entries(signals).map(([key,present])=>({key,present,evidence:''}))),id);
  const draft=async id=>{const item=plain(await sales.draft({id,mode:'template'})).outreach[id];return {first:item.steps[0].body,all:[...item.steps.map(step=>step.body),item.linkedin,item.whatsapp].join('\n')};};
  // Ad management is sold to companies that already measure their ads.
  await new ProspectFinder(f.db,f.scope).saveSettings({signals:{meta_pixel:'present',online_booking:'missing'}});await sales.saveSettings({fromName:'Ryzevo',signature:'',calendarUrl:'',followUpDays:[3,7,7]});
  for(const id of [home,abroad])see(id,{meta_pixel:true,https:true});
  let tr=await draft(home),en=await draft(abroad);
  assert.match(tr.first,/şunlar dikkatimizi çekti: Meta reklam ölçümü \(piksel\) kurulu\./);assert.match(en.first,/this caught our eye: Meta ad measurement \(pixel\) is installed\./);
  assert.doesNotMatch(tr.all,/fırsat gördük|fırsat fark|düzeltmek/);assert.doesNotMatch(en.all,/openings|fixing/);
  // Both kinds in one sentence stay neutral; the other texts may speak of openings, there is one.
  for(const id of [home,abroad])see(id,{online_booking:false,meta_pixel:true});tr=await draft(home);en=await draft(abroad);
  assert.match(tr.first,/dikkatimizi çekti: ana sayfada .+ görmedik; Meta reklam ölçümü/);assert.match(en.first,/caught our eye: we did not see .+; Meta ad measurement/);assert.match(tr.all,/küçük fırsat/);assert.match(en.all,/small openings/);
  for(const id of [home,abroad])see(id,{online_booking:false,meta_pixel:false});tr=await draft(home);en=await draft(abroad);
  assert.match(tr.first,/birkaç küçük fırsat gördük: ana sayfada/);assert.match(en.first,/a few small openings: we did not see/);assert.match(tr.all,/ilk bulguyu düzeltmek/);assert.match(en.all,/fixing the first finding/);
}));

test('AI writes to the company in its language and to the team in the project’s',()=>withSales(async f=>{
  process.env.PLATFORM_PROSPECT_EMAIL_ENABLED='1';process.env.PLATFORM_GEMINI_API_KEY='qa';process.env.PLATFORM_GEMINI_MODEL='qa';await bookingPage(f);brief(f,{language:'tr',positioning:'Klinikler için online randevu yazılımı'});
  const id=await f.prospect(...ZAHN,'Almanya'),sales=f.sales();
  let item=plain(await sales.draft({id},async prompt=>{assert.match(prompt,/Language: English\./);assert.match(prompt,/write every text you return in English/);assert.ok(prompt.includes('Klinikler için'),'the facts go in as the team wrote them');
    return JSON.stringify({subject:'A short note',body:'Hello,\n\nwe looked at your site: {{analiz}}\n\nCould we talk this week?',followUps:['Hello, did you see it?','Hello, my last note.'],linkedin:'Hello, I looked at your site and would like to connect.',whatsapp:'Hello, we prepared a short analysis. Shall we send it?'});})).outreach[id];
  assert.equal(item.language,'en');await sales.approve({id,expectedRevision:item.revision,acknowledged:true},ORIGIN);
  item=plain(await sales.reply({id,text:'Sounds good, tell me more.'},async prompt=>{assert.match(prompt,/Write "summary" in Turkish/);assert.match(prompt,/Write "draft" in English/);return JSON.stringify({kind:'interested',summary:'Daha fazla bilgi istiyor',draft:'Hello, thank you. Happy to show you in a short call.'});})).outreach[id];
  assert.match(item.reply.draft,/You can pick a time here: \S+&lang=en$/);assert.equal(item.reply.summary,'Daha fazla bilgi istiyor');
  const task=f.db.prepare("SELECT title,note FROM platform_work_items WHERE title LIKE '%Zahn Berlin%'").get();assert.match(task.title,/^Görüşme ayarla: /,'the team’s task is in the project’s language');assert.match(task.note,/Yanıt kendi e-posta kutunuzda/);
  // Without AI the ready answers follow the company too, and the reason in the pipeline follows the project.
  const snap=plain(await sales.reply({id,kind:'not_interested'}));assert.match(snap.outreach[id].reply.draft,/^Hello,/);assert.equal(snap.pipeline[id].lostReason,'İstemedi');
}));

test('the analysis link, the proposal and the booking page made by hand follow the company as well',()=>withSales(async f=>{
  await bookingPage(f);brief(f,{language:'tr',positioning:'Klinikler için online randevu yazılımı'});
  const id=await f.prospect(...ZAHN,'Almanya'),finder=new ProspectFinder(f.db,f.scope),proposals=new ProspectProposals(f.db,f.scope),token=url=>/token=([A-Za-z0-9_-]{43})/.exec(url)[1];
  const analysis=async()=>plain(await openProspectAnalysis(f.db,token((await finder.createReport({id},ORIGIN)).url),true)).language;
  assert.equal(await analysis(),'en');
  let view=plain(await proposals.draft({id,mode:'template'})).proposal;assert.equal(view.content.language,'en');assert.equal(view.content.title,'Proposal for Zahn Berlin');assert.equal(view.content.solution,'Describe the proposed solution here.','no Turkish line in an English proposal');
  // Every “write it here” line of the English template is caught before sharing, as in Turkish.
  const template=view.content,filled={...template,solution:'Online booking set up for you.',scope:['Set-up'],successMetrics:['20 bookings a month']};
  for(const field of ['solution','scope','successMetrics']){view=plain(await proposals.save({id,expectedRevision:view.revision,content:{...filled,[field]:template[field]}})).proposal;await assert.rejects(proposals.share({id},ORIGIN),error=>error.status===409,field);}
  view=plain(await proposals.save({id,expectedRevision:view.revision,content:{...filled,language:undefined}})).proposal;assert.equal(view.content.language,'en','an edit keeps the language');
  await assert.rejects(proposals.save({id,expectedRevision:view.revision,content:{...filled,language:'de'}}),error=>error.status===400);
  const open=async()=>plain(await openProposal(f.db,token((await proposals.share({id},ORIGIN)).url),true));
  let page=await open();assert.equal(page.language,'en');assert.match(page.booking,/\/randevu#k=rzb_[A-Za-z0-9_-]{24}&lang=en$/);
  view=plain(await proposals.read({id})).proposal;await proposals.save({id,expectedRevision:view.revision,content:{...filled,language:'tr'}});page=await open();assert.equal(page.language,'tr');assert.match(page.booking,/&lang=tr$/);
  // A proposal written before proposals had a language opens in the project's, as it did.
  const {language,...old}=filled;f.db.prepare('UPDATE platform_prospect_proposals SET content_json=? WHERE prospect_id=?').run(JSON.stringify(old),id);assert.equal((await open()).language,'tr');speak(f,'en');assert.equal((await open()).language,'en');speak(f,'tr');
  // Once the team wrote to the company in Turkish, the other pages follow the conversation.
  await f.sales().draft({id,mode:'template',language:'tr'});assert.equal(await analysis(),'tr');assert.equal(plain(await proposals.draft({id,mode:'template'})).proposal.content.language,'tr');
  assert.equal(plain(await proposals.draft({id,mode:'template',language:'en'})).proposal.content.language,'en','the team’s pick comes first');
  // The booking page itself still says which language the project and its own title are in.
  const key=/#k=(rzb_[A-Za-z0-9_-]{24})$/.exec(plain(await new ProspectBooking(f.db,f.scope,KEY).read()).link)[1];assert.equal(plain(await publicBooking(f.db,key)).language,'tr');
}));

test('İYS: a company in Türkiye or without a country waits for the exemption and the check; one abroad does not',()=>withSalesAndIys(async f=>{
  await f.projectIys.declare({scope:'tr'});
  const abroad=await f.prospect(...ZAHN,'Almanya'),sales=f.sales();
  assert.equal(plain(await sales.read()).readiness.iys,'abroad','only companies abroad: nothing to set up');
  const step=async()=>(await jobGuide(f.db,f.scope)).jobs.find(job=>job.id==='sales_outreach').steps.some(item=>item.id==='iys');assert.equal(await step(),false);
  // A person still approves, and the opt-out link is there; İYS hears nothing.
  const draft=plain(await sales.draft({id:abroad,mode:'template'})).outreach[abroad];await assert.rejects(sales.approve({id:abroad,expectedRevision:draft.revision},ORIGIN),error=>error.status===400,'approval by a teammate stays');
  assert.equal((await start(f,abroad)).sentSteps,1);assert.equal(f.mails.length,1);assert.match(f.mails[0].headers['List-Unsubscribe'],/unsubscribe\?token=rzvs1_/);assert.equal(f.iys.requests.length,0);assert.equal(count(f,'platform_iys_merchants'),0);
  // Türkiye, and a missing or unknown country, need İYS.
  const home=await f.prospect(...GULUS,'Türkiye'),missing=await f.prospect(...MODA,''),unknown=await f.prospect(...KENT,'Atlantis');
  assert.equal(plain(await sales.read()).readiness.iys,'not_connected');assert.equal(await step(),true);
  for(const id of [home,missing,unknown])await assert.rejects(start(f,id),error=>error.status===409&&/İYS/.test(error.message));
  assert.equal(f.mails.length,1);
  await f.connectIys();assert.equal(plain(await sales.read()).readiness.iys,'ready');assert.equal(await step(),false);
  assert.equal((await start(f,home)).sentSteps,1);assert.equal(f.mails.length,2);assert.ok(f.iys.requests.some(item=>item.path.endsWith('/consents/status')&&item.body.recipient==='info@gulus.example'));assert.equal(count(f,'platform_iys_merchants'),1);
  // A rejection held by İYS stops the email to a company without a country, as in Türkiye.
  f.iys.register.set('iletisim@moda.example',{status:'RET',consentDate:'2026-01-05 10:00:00',source:'HS_WEB'});await assert.rejects(start(f,missing),error=>error.status===409&&/ret/.test(error.message));assert.equal(f.mails.length,2);
  // The country is read again before every follow-up: a card corrected to Türkiye brings the check back.
  f.iys.requests.length=0;due(f,abroad);await deliverDueOutreach(f.db,KEY,{deliver:f.deliver,anyTime:true,iys:async()=>{throw new Error('İYS must not be asked for a company abroad');}});assert.equal(f.mails.length,3);
  f.iys.register.set('info@zahn.example',{status:'RET',consentDate:'2026-01-05 10:00:00',source:'HS_WEB'});await country(f,abroad,'Türkiye');due(f,abroad);await f.sales().deliver(plain(await sales.read()).outreach[abroad].id);
  const stopped=plain(await sales.read()).outreach[abroad];assert.equal(f.mails.length,3);assert.equal(stopped.state,'stopped');assert.equal(stopped.stopReason,'blocked');
}));

test('İYS: “we send nothing to recipients in Türkiye” holds back companies there, not those abroad',()=>withSalesAndIys(async f=>{
  await f.projectIys.declare({scope:'none'});assert.equal(plain(await f.sales().read()).readiness.iys,'not_required','no company yet');
  const abroad=await f.prospect(...ZAHN,'Austria'),missing=await f.prospect(...MODA,'');
  assert.equal(plain(await f.sales().read()).readiness.iys,'declared_none');
  await assert.rejects(start(f,missing),error=>error.status===409&&/Düzenle/.test(error.message),'the message says what to do');
  assert.equal((await start(f,abroad)).sentSteps,1);
  await country(f,missing,'Hollanda');assert.equal(plain(await f.sales().read()).readiness.iys,'abroad');assert.equal((await start(f,missing)).sentSteps,1);assert.equal(f.iys.requests.length,0);
}));

test('a “no” is final everywhere; only the one from Türkiye is reported to İYS',()=>withSalesAndIys(async f=>{
  await f.connectIys();const abroad=await f.prospect(...ZAHN,'Almanya'),home=await f.prospect(...GULUS,'TR'),reply=await f.prospect(...MODA,'Fransa'),spam=await f.prospect(...KENT,'İtalya'),outbox=()=>count(f,'platform_iys_outbox');
  const token=index=>/unsubscribe\?token=(rzvs1_[A-Za-z0-9_-]{43})/.exec(f.mails[index].text)[1];
  await start(f,abroad);await processProspectUnsubscribe(f.db,token(0),false,KEY);assert.equal(outbox(),0);
  let snap=plain(await f.sales().read());assert.equal(snap.outreach[abroad].stopReason,'unsubscribed');assert.equal(snap.pipeline[abroad].stage,'lost');assert.equal(snap.pipeline[abroad].lostReason,'Ret bağlantısını kullandı','the team’s note is in the project’s language');
  await assert.rejects(start(f,abroad),error=>error.status===409,'blocked for good');
  await f.prospects.remove({id:abroad});await assert.rejects(f.prospects.add({company:ZAHN[0],website:ZAHN[1]}),error=>error.status===409,'and on the never-contact list');
  await start(f,reply);await f.sales().reply({id:reply,kind:'not_interested'});assert.equal(outbox(),0);assert.ok(f.db.prepare("SELECT 1 FROM platform_prospect_suppressions WHERE host='moda.example'").get());
  const sent=await start(f,spam),send=f.db.prepare('SELECT id,provider_message_id FROM platform_prospect_outreach_sends WHERE outreach_id=?').get(sent.id);
  await f.feedback(sent.id,send.id,'Complaint','bilgi@kent.example',send.provider_message_id);assert.equal(outbox(),0);snap=plain(await f.sales().read());assert.equal(snap.readiness.paused.reason,'complaints');await f.sales().resume({acknowledged:true});
  await start(f,home);await processProspectUnsubscribe(f.db,token(f.mails.length-1),false,KEY);assert.equal(outbox(),1);assert.equal(f.db.prepare('SELECT status FROM platform_iys_outbox').get().status,'RET');
}));
