// Companies abroad in the sales assistant: emails go while it is 9–18 where the company is, and a WhatsApp link is only
// given for a number that is certainly the company's. The clock is set by hand, before the server modules are loaded.
const assert=require('node:assert/strict'),{test,mock}=require('node:test');
const at=value=>Date.parse(value),clock=value=>mock.timers.setTime(at(value));
mock.timers.enable({apis:['Date'],now:at('2026-12-30T07:00:00Z')});
const {load}=require('./platform-loader.cjs'),{withSales,plain,KEY}=require('./sales-fixture.cjs');
const {sendTimeZones}=load('country-time-zone.ts'),{countryCode}=load('country-code.ts'),{whatsappNumber}=load('whatsapp-number.ts');
const {deliverDueOutreach,inSendWindow,nextSendWindow}=load('prospect-outreach.ts');
const HOME='Europe/Istanbul',HOUR=3600000,iso=value=>new Date(value).toISOString();
const next=(time,country)=>iso(nextSendWindow(at(time),sendTimeZones(country,HOME)));

test('the clock is the company’s country’s; in Türkiye and without a known country the project’s',()=>{
  for(const value of ['TR','Türkiye','İstanbul, Türkiye','','Atlantis'])assert.deepEqual(plain(sendTimeZones(value,'Europe/Berlin')),['Europe/Berlin'],value||'missing');
  assert.deepEqual(plain(sendTimeZones('Almanya',HOME)),['Europe/Berlin']);assert.deepEqual(plain(sendTimeZones('Japonya',HOME)),['Asia/Tokyo']);
  // Wednesday 10:00 in Istanbul: open there, still before nine in Berlin, evening in Tokyo at noon.
  assert.equal(next('2026-12-30T07:00:00Z','Türkiye'),'2026-12-30T07:00:00.000Z');assert.equal(next('2026-12-30T07:00:00Z',''),'2026-12-30T07:00:00.000Z');
  assert.equal(next('2026-12-30T07:00:00Z','Germany'),'2026-12-30T08:00:00.000Z');assert.equal(next('2026-12-30T09:00:00Z','Japan'),'2026-12-31T00:00:00.000Z');
  assert.equal(next('2027-07-07T06:00:00Z','Germany'),'2027-07-07T07:00:00.000Z','summer time counts');
  // The weekend is the company's too: Friday 23:00 in Istanbul is Friday 15:00 in New York; Sunday 23:00 UTC is Monday in Sydney.
  assert.equal(next('2027-01-08T20:00:00Z','ABD'),'2027-01-08T20:00:00.000Z');assert.equal(next('2027-01-09T20:00:00Z','ABD'),'2027-01-11T17:00:00.000Z');
});

test('a wide country gets emails only while both of its ends are in business hours',()=>{
  const us=sendTimeZones('ABD',HOME),open=time=>inSendWindow(at(time),us);
  assert.equal(open('2026-12-30T14:00:00Z'),false,'9:00 in New York, 6:00 in Los Angeles');assert.equal(open('2026-12-30T17:00:00Z'),true,'12:00 and 9:00');
  assert.equal(open('2026-12-30T22:59:00Z'),true,'17:59 and 14:59');assert.equal(open('2026-12-30T23:00:00Z'),false,'18:00 and 15:00');
});

test('every country has a real time zone and an opening within a long weekend, all year',()=>{
  const letters=[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'],codes=letters.flatMap(a=>letters.map(b=>a+b)).filter(code=>countryCode(code)===code),fallback=[];
  assert.ok(codes.length>240);
  for(const code of codes){
    const zones=sendTimeZones(code,'Etc/GMT+12');if(zones[0]==='Etc/GMT+12'){fallback.push(code);continue;}
    for(const zone of zones)assert.doesNotThrow(()=>new Intl.DateTimeFormat('en',{timeZone:zone}),`${code} ${zone}`);
    // Friday evening UTC in January, in July and in the weeks when Europe and America change their clocks apart.
    for(const start of ['2027-01-08T18:00:00Z','2027-07-09T18:00:00Z','2027-03-19T18:00:00Z']){const time=nextSendWindow(at(start),zones);
      assert.ok(inSendWindow(time,zones)&&time-at(start)<=72*HOUR,`${code}: ${iso(time)}`);}
  }
  assert.deepEqual(fallback,['AQ','BV','GS','HM','IO','TF','TR','UM'],'Türkiye and places without companies');
});

// Moves the clock; the sender's own checks (SMTP, SES, domain), which are only good for a while, are redone with it.
const move=(f,value)=>{clock(value);const now=iso(at(value)-60000),later=iso(at(value)+24*HOUR);f.db.prepare('UPDATE platform_connection_checks SET checked_at=?').run(now);f.db.prepare('UPDATE platform_email_ses SET checked_at=?,feedback_observed_at=?').run(now,now);f.db.prepare('UPDATE platform_email_sender SET verified_at=?,challenge_expires_at=?').run(now,later);};
const from=(value,work)=>{clock(value);return withSales(async f=>{process.env.PLATFORM_PROSPECT_EMAIL_ENABLED='1';await work(f);});};
const start=async(f,id)=>{const sales=f.sales(f.scope,{anyTime:false}),draft=plain(await sales.draft({id,mode:'template'})).outreach[id];return plain(await sales.approve({id,expectedRevision:draft.revision,acknowledged:true},'https://ryzevo.example')).outreach[id];};
const view=async(f,id)=>plain(await f.sales().read()).outreach[id],work=f=>deliverDueOutreach(f.db,KEY,{deliver:f.deliver});

test('first email, follow-up and a late retry to the USA all wait for the hours there; Türkiye goes at once',()=>from('2026-12-30T07:00:00Z',async f=>{
  const usa=await f.prospect('Zahn Berlin','https://zahn.example','ABD'),home=await f.prospect('Gülüş Diş','https://gulus.example','Türkiye'),unknown=await f.prospect('Moda Klinik','https://moda.example','');
  // Wednesday 10:00 in Istanbul, 2:00 in New York.
  let item=await start(f,usa);assert.equal(item.state,'active');assert.equal(item.sentSteps,0);assert.equal(item.nextDueAt,'2026-12-30T17:00:00.000Z');assert.equal(f.mails.length,0);
  item=await start(f,home);assert.equal(item.sentSteps,1);assert.equal(item.nextDueAt,'2027-01-04T06:00:00.000Z','three days later is Saturday → Monday 9:00 in Istanbul');
  item=await start(f,unknown);assert.equal(item.sentSteps,1);assert.equal(item.nextDueAt,'2027-01-04T06:00:00.000Z');assert.equal(f.mails.length,2);
  move(f,'2026-12-30T16:59:00Z');assert.equal(await work(f),0);
  move(f,'2026-12-30T17:01:00Z');assert.equal(await work(f),1);assert.equal(f.mails[2].to,'info@zahn.example');
  item=await view(f,usa);assert.equal(item.sentSteps,1);assert.equal(item.nextDueAt,'2027-01-04T17:00:00.000Z','the follow-up: Saturday → Monday noon in New York');
  // The worker was away until 18:30 in New York: the follow-up waits for the next day there.
  f.db.prepare("UPDATE platform_prospect_outreach SET state='stopped' WHERE prospect_id<>?").run(usa);
  move(f,'2027-01-04T23:30:00Z');assert.equal(await work(f),0);item=await view(f,usa);assert.equal(item.wait,'window');assert.equal(item.nextDueAt,'2027-01-05T17:00:00.000Z');
  move(f,'2027-01-05T17:05:00Z');assert.equal(await work(f),1);item=await view(f,usa);assert.equal(item.sentSteps,2);assert.equal(item.wait,null);assert.equal(f.mails.length,4);
}));

test('a country written after the approval moves the email that is already planned',()=>from('2026-12-30T16:00:00Z',async f=>{
  const id=await f.prospect('Zahn Berlin','https://zahn.example','');
  let item=await start(f,id);assert.equal(item.nextDueAt,'2026-12-31T06:00:00.000Z','19:00 in Istanbul → tomorrow 9:00, the project’s time');
  const row=(await f.prospects.read()).prospects.find(entry=>entry.id===id);await f.prospects.update({id,reason:row.reason,contactRole:row.contactRole,sector:row.sector,country:'ABD',expectedRevision:row.revision});
  move(f,'2026-12-31T06:00:00Z');assert.equal(await work(f),0);item=await view(f,id);assert.equal(item.wait,'window');assert.equal(item.nextDueAt,'2026-12-31T17:00:00.000Z');assert.equal(f.mails.length,0);
}));

test('WhatsApp numbers: 90 only in Türkiye or without a known country, abroad only what is certain',()=>{
  for(const country of ['TR',null])for(const [value,expected] of [['02165551122','902165551122'],['5321112233','905321112233'],['+902165551122','902165551122'],['905321112233','905321112233'],['+49301234567','49301234567']])
    assert.equal(whatsappNumber(value,country),expected,`${value} ${country}`);
  // Already international: as it is, whichever country the card says.
  for(const country of ['DE','US','ES','MX'])for(const value of ['+49 30 1234567','0049301234567'])assert.equal(whatsappNumber(value,country),'49301234567',`${value} ${country}`);
  assert.equal(whatsappNumber('+905321112233','DE'),'905321112233');
  for(const [value,country,expected] of [['01761234567','DE','491761234567'],['02071234567','GB','442071234567'],['0612345678','FR','33612345678'],['0501234567','AE','971501234567'],['09123456789','IR','989123456789'],
    ['2125550123','US','12125550123'],['12125550123','US','12125550123'],['4165550123','CA','14165550123'],['0612345678','IT','390612345678'],['3471234567','IT','393471234567'],['2101234567','GR','302101234567'],['84951234567','RU','74951234567']])
    assert.equal(whatsappNumber(value,country),expected,`${value} ${country}`);
  // Not certain: no link. A number without the 0, too long or too short, not a possible one, or a country without a rule.
  for(const [value,country] of [['5321112233','DE'],['491761234567','DE'],['061234567890','FR'],['0123456','GB'],['1125550123','US'],['02165551122','US'],['5321112233','GR'],['5512345678','MX'],['11912345678','BR'],['02165551122','ES'],['+0301234567','DE'],['+49','DE'],['','DE']])
    assert.equal(whatsappNumber(value,country),null,`${value} ${country}`);
});
