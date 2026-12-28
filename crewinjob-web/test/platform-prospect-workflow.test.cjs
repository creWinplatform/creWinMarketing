const assert=require('node:assert/strict'),{test}=require('node:test'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {load}=require('./platform-loader.cjs'),{coachRun,plain}=require('./coach-fixture.cjs');
const {ProspectBooking,ProspectProposals,bookingSlots,publicBooking,bookMeeting,openProposal}=load('prospect-workflow.ts');
const {ProspectOutreach,autoAssignProspect,pruneStaleProspects,suppressProspectHost,prospectSuppressed}=load('prospect-outreach.ts');
const {ProjectProspects}=load('prospects.ts');
const KEY='56'.repeat(32);
const withOrigin=fn=>coachRun(async f=>{const saved=process.env.PLATFORM_PUBLIC_ORIGIN;process.env.PLATFORM_PUBLIC_ORIGIN='https://ryzevo.example';try{await fn(f);}finally{if(saved===undefined)delete process.env.PLATFORM_PUBLIC_ORIGIN;else process.env.PLATFORM_PUBLIC_ORIGIN=saved;}});
// An approved company with a checked page, written straight into the fixture database.
const approved=(f,company,website,sector='Diş')=>{const id=`prospect_${company.replace(/\W/g,'')}`,now=new Date().toISOString();
  f.db.prepare("INSERT INTO platform_prospects(id,organization_id,project_id,company,website,sector,country,reason,contact_role,check_status,source_url,reason_source,state,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,'','Strong fit','','ok',?,'human','approved',?,?,?)").run(id,f.a.organizationId,f.a.projectId,company,website,sector,website,f.scope.subject,now,now);return id;};

test('free times follow the weekdays, hours, length and notice in the project time zone',()=>{
  const settings={enabled:true,title:'Tanışma',durationMin:30,weekdays:[1,2,3,4,5],startHour:10,endHour:12,noticeHours:1,horizonDays:3};
  const now=Date.parse('2026-11-20T06:00:00Z'),slots=bookingSlots(settings,'Europe/Istanbul',new Set(['2026-11-23T07:30:00.000Z']),now);
  assert.deepEqual(plain(slots),['2026-11-20T07:00:00.000Z','2026-11-20T07:30:00.000Z','2026-11-20T08:00:00.000Z','2026-11-20T08:30:00.000Z','2026-11-23T07:00:00.000Z','2026-11-23T08:00:00.000Z','2026-11-23T08:30:00.000Z'],'Friday after the notice, no weekend, Monday without the taken slot');
});

test('the booking page: settings by an approver, a booking makes a task and moves a known company to meeting',withOrigin(async f=>{
  const booking=new ProspectBooking(f.db,f.scope,KEY),editor=await f.member('editor');
  await assert.rejects(new ProspectBooking(f.db,editor,KEY).save({enabled:true,durationMin:30,weekdays:[1],startHour:10,endHour:12,noticeHours:1,horizonDays:7}),e=>e.status===403);
  await assert.rejects(booking.save({enabled:true,durationMin:25,weekdays:[1],startHour:10,endHour:12,noticeHours:1,horizonDays:7}),e=>e.status===400);
  let snap=plain(await booking.save({enabled:true,title:'Tanışma',durationMin:30,weekdays:[0,1,2,3,4,5,6],startHour:6,endHour:23,noticeHours:1,horizonDays:7}));
  const key=/#k=(rzb_[A-Za-z0-9_-]{24})$/.exec(snap.link)[1];assert.ok(snap.link.startsWith('https://ryzevo.example/randevu#k='));
  const page=plain(await publicBooking(f.db,key));assert.equal(page.title,'Tanışma');assert.equal(page.consumer,false,'a B2B business books meetings');assert.ok(page.slots.length>10);assert.equal(await publicBooking(f.db,'rzb_'+'x'.repeat(24)),null);
  const id=approved(f,'Gülüş','https://gulus.example');
  await assert.rejects(bookMeeting(f.db,key,{start:page.slots[0],name:'Ayşe',email:'ayse@gulus.example'},KEY),e=>e.status===400,'the notice must be accepted');
  await assert.rejects(bookMeeting(f.db,key,{start:'2020-01-01T00:00:00.000Z',name:'Ayşe',email:'ayse@gulus.example',consent:true},KEY),e=>e.status===409);
  const done=plain(await bookMeeting(f.db,key,{start:page.slots[0],name:'Ayşe Kaya',email:'Ayse@Gulus.example',company:'Gülüş',note:'Randevu sistemi',consent:true},KEY));assert.equal(done.startsAt,page.slots[0]);
  await assert.rejects(bookMeeting(f.db,key,{start:page.slots[0],name:'Başka',email:'b@c.example',consent:true},KEY),e=>e.status===409,'the slot is taken');
  assert.ok(!plain(await publicBooking(f.db,key)).slots.includes(page.slots[0]));
  assert.equal(f.db.prepare('SELECT stage FROM platform_prospect_pipeline WHERE prospect_id=?').get(id).stage,'meeting');
  assert.ok(f.db.prepare("SELECT 1 FROM platform_work_items WHERE organization_id=? AND project_id=? AND title LIKE 'Görüşme: Gülüş%'").get(f.a.organizationId,f.a.projectId));
  assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM platform_bookings').all()).includes('Ayşe'),'contact details are stored encrypted');
  snap=plain(await booking.read());assert.equal(snap.upcoming[0].email,'ayse@gulus.example');assert.equal(snap.upcoming[0].prospectId,id);
  snap=plain(await new ProspectBooking(f.db,editor,KEY).cancel({id:snap.upcoming[0].id}));assert.equal(snap.upcoming[0].state,'cancelled');
  assert.ok(plain(await publicBooking(f.db,key)).slots.includes(page.slots[0]),'a cancelled time is free again');
  // The booking page is the meeting link of sales emails when no other link is set.
  assert.equal(plain(await new ProspectOutreach(f.db,f.scope,KEY).read()).settings.bookingUrl,snap.link);
  // A local business that sells to people books appointments: the page and the team's task say so.
  const now=new Date().toISOString();f.db.prepare("INSERT INTO platform_growth_coach(organization_id,project_id,answers_json,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(f.a.organizationId,f.a.projectId,JSON.stringify({market:'b2c',sales:'local'}),f.a.userId,now,now);
  const local=plain(await publicBooking(f.db,key));assert.equal(local.consumer,true);
  await bookMeeting(f.db,key,{start:local.slots[1],name:'Mehmet Er',email:'mehmet@mail.example',consent:true},KEY);
  assert.ok(f.db.prepare("SELECT 1 FROM platform_work_items WHERE organization_id=? AND project_id=? AND title='Randevu: Mehmet Er'").get(f.a.organizationId,f.a.projectId));
  await booking.save({enabled:false,durationMin:30,weekdays:[1],startHour:10,endHour:12,noticeHours:1,horizonDays:7});assert.equal(await publicBooking(f.db,key),null);
}));

test('a booking alerts the team as soon as it is made, and again before the meeting once it is no longer new',withOrigin(async f=>{
  const {teamAlerts,alertMessage}=load('team-alerts.ts'),DAY=86400000,CARD='/?tab=campaigns&campaignView=prospects&section=booking';
  const booking=new ProspectBooking(f.db,f.scope,KEY),{link}=await booking.save({enabled:true,title:'Tanışma',durationMin:60,weekdays:[0,1,2,3,4,5,6],startHour:6,endHour:23,noticeHours:1,horizonDays:14}),key=/#k=(rzb_[A-Za-z0-9_-]{24})$/.exec(link)[1];
  const alerts=async(now=Date.now(),scope=f.scope)=>plain(await teamAlerts(f.db,scope,now)).filter(item=>['new_booking','sales_follow_up'].includes(item.kind)),slots=plain(await publicBooking(f.db,key)).slots;
  const book=async(start,name)=>{await bookMeeting(f.db,key,{start,name,email:'ayse@gulus.example',company:'Gülüş',consent:true},KEY);return f.db.prepare("SELECT id FROM platform_bookings WHERE starts_at=? AND state='booked'").get(start).id;};
  assert.deepEqual(await alerts(),[]);
  // A meeting nine days ahead: told now, quiet after three days, told again when it is less than two days away.
  const far=slots.find(at=>Date.parse(at)>Date.now()+9*DAY),first=await book(far,'Ayşe Kaya');
  assert.deepEqual(await alerts(),[{kind:'new_booking',severity:'warning',count:1,at:far,href:CARD,keys:[`sales:booked:${first}`]}]);
  assert.deepEqual(await alerts(Date.now()+4*DAY),[]);
  const [near]=await alerts(Date.parse(far)-DAY);assert.equal(near.kind,'sales_follow_up');assert.equal(near.sales.bookings,1);assert.deepEqual(near.keys,[`sales:booking:${first}`],'another key, so email and phone tell it again');
  // A meeting within a day is urgent, comes first and is counted once.
  const soon=await book(slots[0],'Mehmet Er'),both=await alerts();
  assert.equal(both.length,1,'a new booking is not also listed as an upcoming one');assert.equal(both[0].severity,'urgent');assert.equal(both[0].count,2);assert.equal(both[0].at,slots[0]);assert.deepEqual(both[0].keys,[`sales:booked:${soon}`,`sales:booked:${first}`]);
  // The email carries the number, the time and the link, never who booked.
  for(const [lang,words] of [['tr',/2 yeni randevu alındı/],['en',/2 new booking/]]){const mail=alertMessage(both,lang,{name:'QA',timezone:'Europe/Istanbul'},'https://ryzevo.example');assert.match(mail.text,words);assert.ok(mail.text.includes(`https://ryzevo.example${CARD}`));assert.doesNotMatch(mail.text,/Ayşe|Mehmet|Gülüş|gulus/);}
  // Only members who may act on it; the list marks the same bookings as new.
  assert.deepEqual(await alerts(Date.now(),await f.member('viewer')),[]);
  assert.deepEqual(plain(await booking.read()).upcoming.map(item=>[item.name,item.isNew]),[['Mehmet Er',true],['Ayşe Kaya',true]]);
  f.db.prepare('UPDATE platform_bookings SET created_at=? WHERE id=?').run(new Date(Date.now()-4*DAY).toISOString(),first);
  assert.deepEqual(plain(await booking.cancel({id:soon})).upcoming.map(item=>[item.name,item.state,item.isNew]),[['Mehmet Er','cancelled',false],['Ayşe Kaya','booked',false]]);
  assert.deepEqual(await alerts(),[],'a cancelled or older booking no longer alerts');
}));

test('the public “Book a meeting” button follows the booking page the administrator picked',withOrigin(async f=>{
  const {readWelcomeBooking,saveWelcomeBooking}=load('welcome-booking.ts'),{bookingKeyIn,bookingPath}=load('prospect-workflow-types.ts');
  const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'welcome-booking-')),'data','welcome-booking.json'),read=async()=>plain((await readWelcomeBooking(f.db,file)).booking),pick=async link=>plain((await saveWelcomeBooking(f.db,link,'legacy-admin',file)).booking);
  const booking=new ProspectBooking(f.db,f.scope,KEY),settings={durationMin:30,weekdays:[1],startHour:10,endHour:12,noticeHours:1,horizonDays:7},{link}=await booking.save({...settings,enabled:true}),key=bookingKeyIn(link);
  assert.equal(await read(),null,'an open booking page does not get the button by itself');
  for(const wrong of ['https://ryzevo.example/randevu',`${link}x`,'https://ryzevo.example/teklif#token=abc',undefined,42])await assert.rejects(pick(wrong),e=>e.status===400);
  await assert.rejects(pick('rzb_'+'x'.repeat(24)),e=>e.status===409,'an unknown page');
  // The card's link, the same link with a language, or the key alone.
  for(const pasted of [link,` ${link}&lang=en `,key]){const picked=await pick(pasted);assert.equal(picked.project,'alpha');assert.equal(picked.open,true);assert.equal(await pick(''),null);assert.equal(await read(),null);}
  assert.equal(bookingPath(key,'en'),`/randevu#k=${key}&lang=en`);assert.equal(bookingKeyIn(bookingPath(key,'tr')),key);
  // The page is switched off: the button goes, the choice stays and it comes back with the page.
  await pick(link);await booking.save({...settings,enabled:false});assert.deepEqual({...await read(),at:''},{project:'alpha',open:false,at:''});
  await assert.rejects(pick(link),e=>e.status===409,'a closed page cannot be picked');
  await booking.save({...settings,enabled:true});assert.equal((await read()).open,true);
}));

test('the public pages open without the button when nothing is picked, or the database is slow or down',async()=>{
  const {welcomeBookingKey}=load('welcome-booking.ts'),folder=fs.mkdtempSync(path.join(os.tmpdir(),'welcome-none-')),saved=process.env.PLATFORM_DATABASE_PATH,error=console.error;
  assert.equal(await welcomeBookingKey(async()=>'rzb_key'),'rzb_key');assert.equal(await welcomeBookingKey(()=>new Promise(()=>{}),20),null);
  console.error=()=>{};try{assert.equal(await welcomeBookingKey(async()=>{throw new Error('down');}),null);}finally{console.error=error;}
  process.env.PLATFORM_DATABASE_PATH=path.join(folder,'platform.sqlite');
  try{assert.equal(await welcomeBookingKey(),null);assert.deepEqual(fs.readdirSync(folder),[],'without a choice the database is not opened');}finally{if(saved===undefined)delete process.env.PLATFORM_DATABASE_PATH;else process.env.PLATFORM_DATABASE_PATH=saved;}
});

test('proposals: drafted from the brief and findings, edited, shared through a link that moves the stage',withOrigin(async f=>{
  const proposals=new ProspectProposals(f.db,f.scope),id=approved(f,'Moda','https://moda.example'),reserved=()=>f.db.prepare("SELECT COUNT(*) n FROM platform_usage_reservations WHERE status='reserved'").get().n;
  await assert.rejects(proposals.share({id},'https://ryzevo.example'),e=>e.status===404);
  // The template's "write it here" lines are never shown to a customer.
  const draftView=plain(await proposals.draft({id,mode:'template'})).proposal;assert.equal(draftView.source,'template');
  await assert.rejects(proposals.share({id},'https://ryzevo.example'),e=>e.status===409&&/doldurulmamış/.test(e.message));
  await assert.rejects(proposals.draft({id,price:'20.000 TL'},async()=>JSON.stringify({title:'T',summary:'S',solution:'Bakın https://x.example',needs:[],scope:[]})),e=>e.status===422);assert.equal(reserved(),0);
  let view=plain(await proposals.draft({id,price:'20.000 TL + KDV',notes:'Online randevu istiyorlar'},async prompt=>{assert.ok(prompt.includes('Online randevu istiyorlar'));assert.ok(!prompt.includes('20.000'),'the price never goes to the AI');return JSON.stringify({title:'Online randevu kurulumu',summary:'Kısa özet.',needs:['Online randevu'],solution:'Kurulum ve eğitim.',scope:['Kurulum','Eğitim'],timeline:'2 hafta',nextStep:'Başlangıç görüşmesi'});})).proposal;
  assert.equal(view.source,'ai');assert.equal(view.content.price,'20.000 TL + KDV');
  await assert.rejects(proposals.save({id,expectedRevision:view.revision,content:{...view.content,summary:'Yüzde 50 % garanti'}}),e=>e.status===400);
  await assert.rejects(proposals.save({id,expectedRevision:view.revision-1,content:view.content}),e=>e.status===409);
  view=plain(await proposals.save({id,expectedRevision:view.revision,content:{...view.content,timeline:'3 hafta'}})).proposal;assert.equal(view.source,'human');
  const shared=plain(await proposals.share({id},'https://ryzevo.example')),token=/#token=([A-Za-z0-9_-]{43})$/.exec(shared.url)[1];
  assert.equal(f.db.prepare('SELECT stage FROM platform_prospect_pipeline WHERE prospect_id=?').get(id).stage,'proposal');
  const open=plain(await openProposal(f.db,token));assert.equal(open.company,'Moda');assert.equal(open.content.timeline,'3 hafta');
  await openProposal(f.db,token,true);assert.equal(plain(await proposals.read({id})).proposal.shared.views,1,'a preview is not counted');
  const again=/#token=([A-Za-z0-9_-]{43})$/.exec(plain(await proposals.share({id},'https://ryzevo.example')).url)[1];assert.equal(await openProposal(f.db,token),null,'a new link closes the old one');
  await proposals.revoke({id});assert.equal(await openProposal(f.db,again),null);
  assert.equal(plain(await new ProspectProposals(f.db,f.other).read({id}).catch(e=>({status:e.status}))).status,404);
}));

test('team sharing, the organisation-wide never-contact list and the data-keeping rule',coachRun(async f=>{
  const outreach=new ProspectOutreach(f.db,f.scope,KEY),editor=await f.member('editor'),viewer=await f.member('viewer');
  const members=plain(await outreach.members()).map(item=>item.id);assert.ok(members.includes(editor.subject));assert.ok(!members.includes(viewer.subject),'viewers cannot follow companies');
  await outreach.saveSettings({followUpDays:[3,7],assignMode:'by_sector',assignRules:[{sector:'diş',userId:editor.subject},{sector:'x',userId:'stranger'}]});
  assert.deepEqual(plain(await outreach.read()).settings.assignRules,[{sector:'diş',userId:editor.subject}],'unknown people are dropped');
  const dental=approved(f,'Diş Bir','https://dis1.example','Diş kliniği'),cafe=approved(f,'Kafe','https://kafe.example','Kafe');
  assert.equal(await autoAssignProspect(f.db,f.scope,dental),editor.subject);
  const first=await autoAssignProspect(f.db,f.scope,cafe);assert.ok(members.includes(first),'no rule: in turn');
  await assert.rejects(outreach.assign({id:dental,userId:viewer.subject}),e=>e.status===400);
  assert.equal(plain(await outreach.assign({id:dental,userId:null})).pipeline[dental].assignedTo,null);
  // Approving through the prospect list assigns too.
  const prospects=new ProjectProspects(f.db,f.scope),now=new Date().toISOString();
  f.db.prepare("INSERT INTO platform_prospects(id,organization_id,project_id,company,website,sector,reason,check_status,source_url,state,created_by,created_at,updated_at) VALUES('prospect_new',?,?,'Diş İki','https://dis2.example','Diş','Strong fit','ok','https://dis2.example','candidate',?,?,?)").run(f.a.organizationId,f.a.projectId,f.scope.subject,now,now);
  await prospects.decide({id:'prospect_new',decision:'approve',expectedRevision:1});assert.equal(f.db.prepare("SELECT assigned_to FROM platform_prospect_pipeline WHERE prospect_id='prospect_new'").get().assigned_to,editor.subject);
  // The never-contact list covers the organisation unless the project limits it to itself.
  await suppressProspectHost(f.db,f.scope,'https://www.yasak.example','unsubscribe');
  assert.equal(await prospectSuppressed(f.db,f.scope,'https://yasak.example/x'),true);
  assert.equal(await prospectSuppressed(f.db,{organizationId:f.a.organizationId,projectId:'another-project'},'https://yasak.example'),true,'another project of the organisation');
  assert.equal(await prospectSuppressed(f.db,f.other,'https://yasak.example'),false,'never another organisation');
  await outreach.saveSettings({followUpDays:[3,7],orgWide:false});assert.equal(await prospectSuppressed(f.db,f.scope,'https://yasak.example'),true,'its own list still applies');
  // Data keeping: untouched candidates and rejected companies go after the chosen months; approved ones stay.
  const old=new Date(Date.now()-200*86400000).toISOString();
  for(const [id,state] of [['prospect_old1','candidate'],['prospect_old2','rejected'],['prospect_old3','approved']])f.db.prepare("INSERT INTO platform_prospects(id,organization_id,project_id,company,website,state,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.a.organizationId,f.a.projectId,id,`https://${id}.example`,state,f.scope.subject,old,old);
  assert.equal(await pruneStaleProspects(f.db),0,'off by default');
  await assert.rejects(outreach.saveSettings({followUpDays:[3,7],retentionMonths:5}),e=>e.status===400);
  await outreach.saveSettings({followUpDays:[3,7],retentionMonths:6});assert.equal(await pruneStaleProspects(f.db),2);
  assert.deepEqual(f.db.prepare("SELECT id FROM platform_prospects WHERE id LIKE 'prospect_old%'").all().map(row=>row.id),['prospect_old3']);
}));
