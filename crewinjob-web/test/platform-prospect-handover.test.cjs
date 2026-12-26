const assert=require('node:assert/strict'),{test}=require('node:test');
const {load}=require('./platform-loader.cjs'),{coachRun,plain}=require('./coach-fixture.cjs');
const {ProspectHandover}=load('prospect-handover.ts'),{countryCode}=load('country-code.ts'),{emailIdentity}=load('email-safety.ts');
const {ProjectProspects}=load('prospects.ts'),{ProjectOperations}=load('operations.ts'),{ProspectFinder}=load('prospect-finder.ts');
const {ProspectNetwork}=load('prospect-network.ts'),{ProspectSources}=load('prospect-sources.ts'),{SOURCE_TERMS_VERSION}=load('prospect-sources-types.ts');
const {ProspectOutreach,suppressProspectHost}=load('prospect-outreach.ts');
const KEY='56'.repeat(32),SWITCH='PLATFORM_PORTFIFTY_HANDOVER_ENABLED';process.env[SWITCH]='1';
let clock=Date.parse('2026-12-01T09:00:00.000Z');
const tick=()=>new Date(clock+=1000).toISOString();
// An approved company as the team's work leaves it: its card, its own site's contacts and the added ones.
function company(f,id,values={}){
  const v={company:id,website:`https://${id}.example`,sector:'',country:'Almanya',reason:'Strong fit',role:'',evidence:null,state:'approved',city:'',category:'',signals:null,site:[],extra:[],...values},args=[f.a.organizationId,f.a.projectId],now=tick();
  f.db.prepare("INSERT INTO platform_prospects(id,organization_id,project_id,company,website,sector,country,reason,contact_role,evidence,check_status,source_url,checked_at,state,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,'ok',?,?,?,?,?,?)").run(id,...args,v.company,v.website,v.sector,v.country,v.reason,v.role,v.evidence,`${v.website}/`,now,v.state,f.scope.subject,now,now);
  if(v.city||v.category||v.signals)f.db.prepare("INSERT INTO platform_prospect_insights(prospect_id,organization_id,project_id,source,city,address,category,signals_json,scanned_at,updated_at) VALUES(?,?,?,'maps',?,'',?,?,?,?)").run(id,...args,v.city,v.category,v.signals&&JSON.stringify(v.signals),now,now);
  v.site.forEach(([kind,value],index)=>f.db.prepare("INSERT INTO platform_prospect_contacts(id,prospect_id,organization_id,project_id,kind,value,source,source_url,found_at) VALUES(?,?,?,?,?,?,'site',NULL,?)").run(`${id}-site-${index}`,id,...args,kind,value,tick()));
  v.extra.forEach(([kind,value,source,person,note='',confidence=null],index)=>f.db.prepare('INSERT INTO platform_prospect_extra_contacts(id,prospect_id,organization_id,project_id,kind,value,source,recipient_type,confidence,note,found_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(`${id}-extra-${index}`,id,...args,kind,value,source,person?'person':'company',confidence,note,tick()));
  return id;
}
// What a spreadsheet or PortFifty reads from the file.
function cells(csv,separator){
  assert.equal(csv.charCodeAt(0),0xfeff,'byte order mark');assert.ok(csv.endsWith('\r\n'));
  const rows=[[]];let value='',quoted=false;
  for(let i=1;i<csv.length;i++){const ch=csv[i];
    if(quoted){if(ch==='"'&&csv[i+1]==='"'){value+='"';i++;}else if(ch==='"')quoted=false;else value+=ch;}
    else if(ch==='"')quoted=true;else if(ch===separator){rows.at(-1).push(value);value='';}
    else if(ch==='\r'&&csv[i+1]==='\n'){rows.at(-1).push(value);value='';i++;if(i<csv.length-1)rows.push([]);}
    else value+=ch;}
  return rows;
}
// The bridge is each project's own choice; most tests are about a project that made it.
const bridge=async f=>{const handover=new ProspectHandover(f.db,f.scope,KEY);await handover.connect({on:true});return handover;};
const groups=snapshot=>plain(snapshot).ready.map(group=>[group.code,group.companies.map(item=>item.id)]);

test('a country is recognised from its everyday names; a city or a state is never taken for one',()=>{
  for(const [text,code] of [['Almanya','DE'],['germany','DE'],['Deutschland','DE'],['de','DE'],['Berlin, Germany','DE'],['Türkiye / İstanbul','TR'],['TÜRKİYE','TR'],['Turkey','TR'],['ABD','US'],['Los Angeles, CA, USA','US'],['İngiltere','GB'],['The Netherlands','NL'],['Hollanda','NL'],['Bosnia and Herzegovina','BA'],['Bosna-Hersek','BA'],['Česko','CZ'],['Birleşik Arap Emirlikleri','AE'],['Ελλάδα','GR'],['Georgia','GE'],
    ['Los Angeles, CA',null],['Wilmington, DE',null],['Atlanta, Georgia',null],['Berlin',null],['Avrupa',null],['Atlantis',null],['',null],['  ',null]])assert.equal(countryCode(text),code,text);
});

test('approved companies whose sale has not begun here can go: abroad first, then Türkiye, then the ones without a country',coachRun(async f=>{
  const handover=await bridge(f),sales=new ProspectOutreach(f.db,f.scope,KEY),prospects=new ProjectProspects(f.db,f.scope);
  assert.deepEqual(plain(await handover.read()),{ready:[],held:{started:0,suppressed:0,no_site:0},batches:[],handedOver:{},results:null,offered:true,connected:true,canHandOver:true,canTakeBack:true});
  company(f,'berlin');company(f,'munchen',{country:'Germany'});company(f,'paris',{country:'Fransa'});company(f,'kadikoy',{country:'Türkiye'});company(f,'nowhere',{country:''});company(f,'atlantis',{country:'Atlantis'});
  company(f,'waiting',{state:'candidate'});company(f,'refused',{state:'rejected'});
  // Stays here: a recorded touch, a next step with a date, a calendar task, the same site under another address, the never-contact list, no website.
  company(f,'called');await sales.touch({id:'called',channel:'phone'});company(f,'called-too',{website:'http://www.called.example'});
  company(f,'dated');await sales.qualify({id:'dated',nextStep:'Teklif konuşması',nextStepAt:new Date(Date.now()+3*86400000).toISOString()});
  company(f,'planned');const task=plain(await prospects.plan({id:'planned'})).task;
  company(f,'leave');await suppressProspectHost(f.db,f.scope,'https://leave.example','unsubscribe');company(f,'shop',{website:'nosite:ChIJ1'});
  // A draft nobody approved does not hold a company back.
  company(f,'drafted',{country:'Fransa',signals:[{key:'contact_form',present:false,evidence:''}],site:[['email','info@drafted.example']]});assert.equal(plain(await sales.draft({id:'drafted',mode:'template'})).outreach.drafted.state,'draft');
  let snapshot=await handover.read();
  assert.deepEqual(groups(snapshot),[['DE',['berlin','munchen']],['FR',['drafted','paris']],['TR',['kadikoy']],[null,['atlantis','nowhere']]]);assert.deepEqual(plain(snapshot).held,{started:4,suppressed:1,no_site:1});
  // A cancelled task frees the company.
  const operations=new ProjectOperations(f.db,f.scope),current=(await operations.tasks()).find(item=>item.id===task.id);await operations.saveTask({...current,status:'cancelled'});
  snapshot=await handover.read();assert.ok(groups(snapshot)[0][1].includes('planned'));assert.equal(plain(snapshot).held.started,3);
  // Only the approver hands over, and only what the team saw as ready.
  for(const role of ['editor','viewer'])for(const [method,body] of [['handOver',{ids:['berlin']}],['file',{batch:'x',kind:'companies'}],['takeBack',{id:'berlin'}]])await assert.rejects(new ProspectHandover(f.db,await member(f,role),KEY)[method](body),e=>e.status===403,`${role} ${method}`);
  await assert.rejects(handover.handOver({ids:[]}),e=>e.status===400);await assert.rejects(handover.handOver({}),e=>e.status===400);
  for(const id of ['called','called-too','dated','leave','shop','waiting','refused','missing'])await assert.rejects(handover.handOver({ids:['berlin',id]}),e=>e.status===409,id);
  const other=new ProspectHandover(f.db,f.other,KEY);await other.connect({on:true});await assert.rejects(other.handOver({ids:['berlin']}),e=>e.status===409&&/artık aktarılamıyor/.test(e.message),'another project');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM platform_prospect_events WHERE kind='handover'").get().n,0,'nothing half done');
  snapshot=plain(await handover.handOver({ids:['berlin','paris']}));
  assert.deepEqual(groups(snapshot),[['DE',['munchen','planned']],['FR',['drafted']],['TR',['kadikoy']],[null,['atlantis','nowhere']]]);assert.deepEqual(Object.keys(snapshot.handedOver).sort(),['berlin','paris']);assert.equal(snapshot.batches.length,1);assert.equal(snapshot.batches[0].companies,2);
  await assert.rejects(handover.handOver({ids:['berlin']}),e=>e.status===409,'once is enough');
  // Teammates see the mark; the files and the other project's companies are not theirs.
  const viewer=plain(await new ProspectHandover(f.db,await member(f,'viewer'),KEY).read());assert.equal(viewer.canHandOver,false);assert.deepEqual(viewer.batches,[]);assert.deepEqual(Object.keys(viewer.handedOver).sort(),['berlin','paris']);
  assert.deepEqual(plain(await other.read()).handedOver,{});await assert.rejects(other.file({batch:snapshot.batches[0].id,kind:'companies'}),e=>e.status===404);await assert.rejects(other.takeBack({id:'berlin'}),e=>e.status===404);
}));
// One member per role in a project of the fixture.
const members=new WeakMap(),member=async(f,role)=>{const known=members.get(f)||{};members.set(f,known);return known[role]||=await f.member(role);};

test('the companies file carries what was found with its source; the contacts file only usable addresses',coachRun(async f=>{
  const handover=await bridge(f),args=[f.a.organizationId,f.a.projectId];
  f.db.prepare('INSERT INTO platform_prospect_settings VALUES(?,?,?,?,?)').run(...args,JSON.stringify({contact_form:'missing',meta_pixel:'missing'}),f.scope.subject,tick());
  company(f,'berlin',{company:'Berlin Fenster GmbH',website:'https://www.berlin-fenster.example',sector:'Fensterbau',city:'Berlin',category:'Window supplier',role:'Einkaufsleiter',reason:'Güçlü uyum: "ısı yalıtımlı" pencere; bayi arıyor.',evidence:'Wir suchen Händler in ganz Europa.',
    signals:[{key:'contact_form',present:false,evidence:''},{key:'meta_pixel',present:true,evidence:''},{key:'whatsapp',present:false,evidence:''},{key:'fresh',present:null,evidence:''}],
    site:[['email','info@berlin-fenster.example'],['email','verkauf@berlin-fenster.example'],['phone','0301234567'],['phone','0049301234567']],
    extra:[['email','anna.schmidt@berlin-fenster.example','hunter',true,'Anna Schmidt · Vertriebsleiterin',91],['email','karl.low@berlin-fenster.example','hunter',true,'Karl Low · CTO',30],['email','x9@berlin-fenster.example','hunter',true,'',88],
      ['email','aschmidt@berlin-fenster.example','guess',true,'Anna Schmidt · Vertriebsleiterin · site'],['email','max@berlin-fenster.example','guess',true,'Max von Weber · Geschäftsführer · site'],['email','mweber@berlin-fenster.example','guess',true,'Max von Weber · Geschäftsführer · site']]});
  company(f,'paris',{company:'Paris Vitrine',country:'Fransa',role:'Directeur commercial',category:'Vitrier',site:[['phone','+33123456789']]});
  // Only the team's own list has this number, so nobody knows whose it is.
  company(f,'roma',{country:'İtalya',extra:[['phone','+390612345678','import',false]]});
  company(f,'wien',{company:'=Café; "Wien"',country:'Österreich',site:[['email','kontakt@wien.example']],extra:[['email','cafe.wien@gmail.com','import',true]]});
  company(f,'kadikoy',{company:'Kadıköy Diş',country:'Türkiye',extra:[['email','ali@kadikoy.example','import',true]]});
  company(f,'atlantis',{country:'Atlantis',site:[['email','info@atlantis.example']]});company(f,'silent',{country:'Polonya'});
  // An address that opted out of the project's emails is not passed on.
  const blocked='info@atlantis.example';f.db.prepare('INSERT INTO platform_email_blocks VALUES(?,?,?,?,?,?)').run(...args,emailIdentity({organizationId:args[0],projectId:args[1]},KEY,'email',[blocked]),'i***@a***','unsubscribe',tick());
  const snapshot=plain(await handover.handOver({ids:['berlin','paris','wien','kadikoy','atlantis','silent','roma']})),batch=snapshot.batches[0].id,day=snapshot.batches[0].at.slice(0,10);
  assert.equal(snapshot.batches[0].companies,7);assert.equal(snapshot.batches[0].contacts,6);
  await assert.rejects(handover.file({batch,kind:'people'}),e=>e.status===404);await assert.rejects(handover.file({batch:'handover_x',kind:'companies'}),e=>e.status===404);
  const companies=await handover.file({batch,kind:'companies'});assert.equal(companies.name,`portfifty-1-sirketler-${day}.csv`);assert.equal(companies.rows,7);
  const rows=cells(companies.csv,';'),byName=Object.fromEntries(rows.slice(1).map(row=>[row[0],row]));
  assert.deepEqual(rows[0],['Firma','Web sitesi','Ülke','Şehir','Sektör','Notlar','Kaynak']);assert.ok(rows.slice(1).every(row=>row.length===7&&row[6]==='Ryzevo'));
  assert.deepEqual(byName['Berlin Fenster GmbH'].slice(0,5),['Berlin Fenster GmbH','https://www.berlin-fenster.example','DE','Berlin','Fensterbau']);
  const checked=f.db.prepare("SELECT checked_at FROM platform_prospects WHERE id='berlin'").get().checked_at.slice(0,10);
  assert.deepEqual(byName['Berlin Fenster GmbH'][5].split('\n'),['Neden uygun: Güçlü uyum: "ısı yalıtımlı" pencere; bayi arıyor.',`Kendi sitesinden (https://www.berlin-fenster.example/, ${checked}): “Wir suchen Händler in ganz Europa.”`,'Sitelerinde teklifimizle ilgili görülen: Ana sayfada iletişim formu görmedik.','Önerilen temas rolü: Einkaufsleiter','Kişi bilgisinin kaynağı: firmanın kendi sitesi, Hunter (e-posta arama hizmeti)']);
  assert.ok(rows.slice(1).every(row=>!/Ryzevo/.test(row[5])),'PortFifty’s AI writes to the company from these notes');
  assert.deepEqual(byName['Paris Vitrine'].slice(1,5),['https://paris.example','FR','','Vitrier']);assert.match(byName['Paris Vitrine'][5],/Önerilen temas rolü: Directeur commercial/,'a suggested role is not somebody’s position');
  assert.ok(companies.csv.includes(`"'=Café; ""Wien"""`),'a cell that starts like a formula is kept from running');assert.equal(byName['\'=Café; "Wien"'][2],'AT');
  assert.equal(byName.atlantis[2],'');assert.match(byName.atlantis[5],/Ülke, yazıldığı gibi: Atlantis/);assert.equal(byName['Kadıköy Diş'][2],'TR');
  const contacts=await handover.file({batch,kind:'contacts'});assert.equal(contacts.name,`portfifty-2-kisiler-${day}.csv`);
  assert.deepEqual(cells(contacts.csv,';'),[['Ad','Soyad','E-posta','Telefon','Görev','Şirket','Santral'],
    ['\'=Café; "Wien" Team','','kontakt@wien.example','','','wien.example','Hayır'],
    ['Max','von Weber','info@berlin-fenster.example',"'+49301234567",'Geschäftsführer','berlin-fenster.example','Evet'],
    ['Anna','Schmidt','anna.schmidt@berlin-fenster.example','','Vertriebsleiterin','berlin-fenster.example','Hayır'],
    ['Kadıköy Diş Ekibi','','ali@kadikoy.example','','','kadikoy.example','Hayır'],
    ['Paris Vitrine Team','','',"'+33123456789",'','paris.example','Evet'],
    ['roma Team','','',"'+390612345678",'','roma.example','Hayır']]);
  for(const hidden of ['karl.low','x9@','aschmidt','mweber','gmail.com',blocked])assert.ok(!contacts.csv.includes(hidden),hidden);
  const english=await handover.file({batch,kind:'companies',lang:'en'}),englishRows=cells(english.csv,',');assert.equal(english.name,`portfifty-1-companies-${day}.csv`);assert.deepEqual(englishRows[0],['Company','Website','Country','City','Industry','Notes','Source']);assert.ok(englishRows.slice(1).every(row=>row[6]==='Ryzevo'));
  assert.match(englishRows.find(row=>row[0]==='Berlin Fenster GmbH')[5],/^Why they fit: .*\nFrom their own site \(.*\nSeen on their site, about our offer: We did not see a contact form on the home page\./);
  const people=cells((await handover.file({batch,kind:'contacts',lang:'en'})).csv,',');assert.deepEqual(people[0],['First name','Last name','Email','Phone','Job title','Company','Switchboard']);
  assert.deepEqual(people.slice(1).map(row=>[row[5],row[6]]),[['wien.example','No'],['berlin-fenster.example','Yes'],['berlin-fenster.example','No'],['kadikoy.example','No'],['paris.example','Yes'],['roma.example','No']]);
  // A company that asked not to be contacted, was removed or was taken back is in no file downloaded later.
  await suppressProspectHost(f.db,f.scope,'https://paris.example','unsubscribe');await new ProjectProspects(f.db,f.scope).remove({id:'silent'});await handover.takeBack({id:'wien'});
  assert.deepEqual(cells((await handover.file({batch,kind:'companies'})).csv,';').slice(1).map(row=>row[0]).sort(),['Berlin Fenster GmbH','Kadıköy Diş','atlantis','roma']);
  assert.equal(plain(await handover.read()).batches[0].companies,4);
}));

test('a handed-over company is not contacted from Ryzevo and is known again when it is found; taking it back lifts that',coachRun(async f=>{
  const handover=await bridge(f),sales=new ProspectOutreach(f.db,f.scope,KEY),prospects=new ProjectProspects(f.db,f.scope),refused=e=>e.status===409&&/PortFifty/.test(e.message);
  company(f,'kent',{company:'Kent Lojistik',website:'https://www.kentlojistik.example',site:[['email','info@kentlojistik.example']]});
  await new ProspectSources(f.db,f.scope,KEY).acceptTerms({kind:'list',accepted:true,version:SOURCE_TERMS_VERSION});
  const network=new ProspectNetwork(f.db,f.scope,KEY);await network.importCsv({csv:'First Name,Last Name,URL,Email Address,Company,Position,Connected On\nZeynep,Ak,https://www.linkedin.com/in/zeynepak,,Kent Lojistik,Kurucu Ortak,05 Feb 2022\n',part:0});
  await handover.handOver({ids:['kent']});
  // Switched off for the server: nothing is offered or handed over, but the company stays PortFifty's and can be taken back.
  company(f,'later');process.env[SWITCH]='0';try{
    const off=plain(await handover.read());assert.deepEqual([off.canHandOver,off.canTakeBack,off.batches,Object.keys(off.handedOver)],[false,true,[],['kent']]);
    await assert.rejects(handover.handOver({ids:['later']}),e=>e.status===409&&e.message.includes(SWITCH));await assert.rejects(sales.touch({id:'kent',channel:'phone'}),refused);
    assert.deepEqual(plain(await handover.takeBack({id:'kent'})).handedOver,{});
  }finally{process.env[SWITCH]='1';}
  await prospects.remove({id:'later'});await handover.handOver({ids:['kent']});
  await assert.rejects(prospects.plan({id:'kent'}),refused);await assert.rejects(sales.draft({id:'kent',mode:'template'}),refused);await assert.rejects(sales.touch({id:'kent',channel:'linkedin'}),refused);
  // The team's own connection may still be asked; the company does not move in this pipeline.
  const contact=plain(await network.read()).matches[0].contact;await network.mark({contactId:contact.id,state:'asked',prospectId:'kent'});
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM platform_prospect_events WHERE kind='touch'").get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM platform_prospect_pipeline').get().n,0);
  // Removed here and found again by a search: it does not come back as a new company, and an added one keeps the mark.
  await prospects.remove({id:'kent'});
  const http=async url=>url.startsWith('https://nominatim.openstreetmap.org/')?{status:200,text:JSON.stringify([{osm_type:'relation',osm_id:62422,lat:'52.5',lon:'13.4',name:'Berlin',address:{country:'Almanya'}}])}
    :{status:200,text:JSON.stringify({elements:[{type:'node',id:1,tags:{name:'Kent Lojistik',website:'http://kentlojistik.example/tr'}},{type:'node',id:2,tags:{name:'Yeni Lojistik',website:'https://yeni.example'}}]})};
  const finder=new ProspectFinder(f.db,f.scope,http,async()=>{throw new Error('unreachable');});
  assert.equal(plain(await finder.discover({city:'Berlin',sector:'Diş kliniği',source:'osm'})).added,1);
  assert.deepEqual(plain(await prospects.read()).prospects.map(item=>[item.company,item.country]),[['Yeni Lojistik','Almanya']]);
  company(f,'kent2',{company:'Kent Lojistik',website:'https://kentlojistik.example'});assert.ok(plain(await handover.read()).handedOver.kent2);
  // Taken back at the same moment as it was handed over: the later step still wins, both times.
  const now=Date.now;try{const fixed=now()+60000;Date.now=()=>fixed;
    let snapshot=plain(await handover.takeBack({id:'kent2'}));assert.deepEqual(snapshot.handedOver,{});assert.deepEqual(snapshot.batches,[]);await assert.rejects(handover.takeBack({id:'kent2'}),e=>e.status===409);
    snapshot=plain(await handover.handOver({ids:['kent2']}));assert.ok(snapshot.handedOver.kent2);assert.equal(snapshot.batches.length,1);snapshot=plain(await handover.takeBack({id:'kent2'}));assert.deepEqual(snapshot.handedOver,{});
  }finally{Date.now=now;}
  await sales.touch({id:'kent2',channel:'linkedin'});assert.equal(plain(await handover.read()).held.started,1);
  assert.deepEqual(f.db.prepare("SELECT operation FROM platform_audit WHERE operation LIKE 'prospect.handover%' ORDER BY rowid").all().map(row=>row.operation),['prospect.handover:1','prospect.handover.undo','prospect.handover:1','prospect.handover.undo','prospect.handover:1','prospect.handover.undo']);
}));

test('PortFifty is each project’s own choice: off until an approver turns it on, and its companies stay safe when it is off',coachRun(async f=>{
  const handover=new ProspectHandover(f.db,f.scope,KEY),sales=new ProspectOutreach(f.db,f.scope,KEY),closed=e=>e.status===409&&/Bu projede PortFifty kapalı/.test(e.message);
  company(f,'berlin');company(f,'paris',{country:'Fransa'});
  const off=plain(await handover.read());assert.deepEqual([off.offered,off.connected,off.canHandOver],[true,false,false]);
  await assert.rejects(handover.handOver({ids:['berlin']}),closed);await assert.rejects(handover.loadResults({csv:results([['berlin.example','Yeni']])}),closed);
  for(const role of ['editor','viewer']){const own=new ProspectHandover(f.db,await member(f,role),KEY);assert.equal(plain(await own.read()).offered,false);await assert.rejects(own.connect({on:true}),e=>e.status===403,role);}
  process.env[SWITCH]='0';try{await assert.rejects(handover.connect({on:true}),e=>e.status===409&&e.message.includes(SWITCH));assert.equal(plain(await handover.read()).offered,false);}finally{process.env[SWITCH]='1';}
  assert.equal(plain(await handover.connect({on:true})).canHandOver,true);assert.equal(plain(await new ProspectHandover(f.db,f.other,KEY).read()).connected,false,'another project');
  await handover.handOver({ids:['berlin']});await handover.loadResults({csv:results([['paris.example','Teklif']])});
  const shut=plain(await handover.connect({on:false}));assert.deepEqual([shut.canHandOver,shut.canTakeBack,shut.batches,shut.results,Object.keys(shut.handedOver).sort()],[false,true,[],null,['berlin','paris']]);
  for(const id of ['berlin','paris'])await assert.rejects(sales.touch({id,channel:'phone'}),e=>e.status===409&&/PortFifty/.test(e.message),id);
  assert.deepEqual(Object.keys(plain(await handover.takeBack({id:'berlin'})).handedOver),['paris']);
  assert.equal(plain(await handover.connect({on:true})).results.matched,1,'nothing was lost');
  // A project that handed companies over before this choice existed goes on using it.
  f.db.prepare("DELETE FROM platform_prospect_events WHERE kind IN ('portfifty_on','portfifty_off')").run();assert.equal(plain(await handover.read()).connected,true);
}));

// PortFifty's results file: [website, stage, first contact, last contact, do not contact, company].
const HEAD={tr:['Web sitesi','Firma','Ülke','Kaynak','Aşama','İlk temas','Son temas','Yeniden yazılmasın'],en:['Website','Company','Country','Source','Stage','First contact','Last contact','Do not contact']};
function results(rows,lang='tr',order=[0,1,2,3,4,5,6,7]){
  const no=lang==='tr'?'Hayır':'No',cell=value=>/[",;\r\n]/.test(value)?`"${value.replace(/"/g,'""')}"`:value;
  return `\ufeff${[HEAD[lang],...rows.map(([site,stage,first='',last='',stop=no,name='Firma'])=>[site,name,'DE','PortFifty',stage,first,last,stop])].map(row=>order.map(index=>cell(row[index])).join(lang==='tr'?';':',')).join('\r\n')}\r\n`;
}
const away=(snapshot,id)=>{const item=plain(snapshot).handedOver[id];return item&&[item.sent,item.stage,item.lastContact,item.contacted,item.doNotContact];};
const stages=values=>({new:0,contacted:0,talked:0,meeting:0,offer:0,customer:0,lost:0,...values});

test('the results file is read in both languages, in any column order, and shows all seven stages on the cards',coachRun(async f=>{
  const handover=await bridge(f),names=['yeni','temas','gorusme','toplanti','teklif','musteri','olumsuz'];
  for(const id of names)company(f,id);await handover.handOver({ids:names});
  const words={tr:['Yeni','Temas kuruldu','Görüşüldü','Toplantı','Teklif','Müşteri','Olumsuz'],en:['New','Contacted','Talked','Meeting','Offer','Customer','Lost']},keys=['new','contacted','talked','meeting','offer','customer','lost'];
  for(const [lang,order] of [['tr'],['en'],['tr',[7,6,5,4,3,2,1,0]],['en',[4,0,1,7,2,6,5,3]]]){
    const rows=names.map((id,index)=>[`https://www.${id}.example/kontakt`,words[lang][index],index?'2026-12-01':'',index?`2026-12-${10+index}`:'',undefined,'=Café; "Wien", GmbH\nBerlin']);
    const snapshot=await handover.loadResults({csv:results(rows,lang,order)});
    names.forEach((id,index)=>assert.deepEqual(away(snapshot,id),[true,keys[index],index?`2026-12-${10+index}`:null,index>0,false],`${lang} ${id}`));
    const {at,...summary}=plain(snapshot).results;assert.ok(at);assert.deepEqual(summary,{companies:7,matched:7,stages:stages(Object.fromEntries(keys.map(key=>[key,1]))),both:[],doNotContact:0,noSite:0});
  }
  // As a spreadsheet may give it back: no byte order mark, plain line ends, blank rows, a formula-like cell with its
  // apostrophe, an address without a scheme, and two records of one site.
  const loose=`${HEAD.tr.join(';')}\n\nyeni.example;'=Café;DE;PortFifty;TEKLİF;2026-12-01;;hayır\n;Sitesiz;DE;Elle;Yeni;;;Hayır\nhttps://facebook.com/firma;Sayfa;DE;Elle;Yeni;;;Hayır\ntemas.example;A;DE;Elle;Görüşüldü;2026-11-01;2026-12-20;Hayır\nhttp://www.temas.example;B;DE;Elle;Yeni;;;Hayır\n`;
  const snapshot=await handover.loadResults({csv:loose});assert.deepEqual(away(snapshot,'yeni'),[true,'offer','2026-12-01',true,false],'the first contact stands in for a missing last one');assert.deepEqual(away(snapshot,'temas'),[true,'talked','2026-12-20',true,false]);
  assert.deepEqual(away(snapshot,'olumsuz'),[true,null,null,false,false],'the new file replaced the last one; a company handed over from here stays marked');
  assert.deepEqual([plain(snapshot).results.companies,plain(snapshot).results.matched,plain(snapshot).results.noSite],[2,2,2]);
}));

test('companies PortFifty has are left alone here, unless their sale began in Ryzevo; unknown ones are remembered',coachRun(async f=>{
  const handover=await bridge(f),sales=new ProspectOutreach(f.db,f.scope,KEY),prospects=new ProjectProspects(f.db,f.scope),refused=e=>e.status===409&&/PortFifty/.test(e.message);
  company(f,'fresh');company(f,'candidate',{state:'candidate'});company(f,'called',{company:'Called GmbH'});await sales.touch({id:'called',channel:'phone'});company(f,'elsewhere');
  const file=results([['fresh.example','Teklif','2026-12-01','2026-12-20'],['candidate.example','Yeni'],['www.called.example','Toplantı','2026-12-02','2026-12-03'],['kentlojistik.example','Temas kuruldu','2026-12-04','2026-12-05'],['liste.example','Yeni']]);
  let snapshot=await handover.loadResults({csv:file});
  assert.deepEqual(away(snapshot,'fresh'),[false,'offer','2026-12-20',true,false]);assert.deepEqual(away(snapshot,'candidate'),[false,'new',null,false,false]);assert.equal(away(snapshot,'called'),undefined);assert.equal(away(snapshot,'elsewhere'),undefined);
  const {at,...summary}=plain(snapshot).results;assert.deepEqual(summary,{companies:5,matched:3,stages:stages({new:1,meeting:1,offer:1}),both:[{id:'called',company:'Called GmbH',stage:'meeting',why:'started'}],doNotContact:0,noSite:0});
  assert.deepEqual(groups(snapshot),[['DE',['elsewhere']]],'nothing left to hand over but the company PortFifty does not have');assert.deepEqual(plain(snapshot).batches,[]);
  await assert.rejects(sales.touch({id:'fresh',channel:'phone'}),refused);await assert.rejects(sales.draft({id:'fresh',mode:'template'}),refused);await assert.rejects(prospects.plan({id:'fresh'}),refused);await sales.touch({id:'called',channel:'linkedin'});
  // The same file again changes nothing, and only one is kept.
  const {at:again,...repeated}=plain(await handover.loadResults({csv:file})).results;assert.deepEqual(repeated,summary);assert.ok(again>at);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM platform_prospect_events WHERE kind='portfifty_results'").get().n,1);
  // A search and a list bring in companies only the file knew: they come marked, after the ones nobody works on.
  const http=async url=>url.startsWith('https://nominatim.openstreetmap.org/')?{status:200,text:JSON.stringify([{osm_type:'relation',osm_id:62422,lat:'52.5',lon:'13.4',name:'Berlin',address:{country:'Almanya'}}])}
    :{status:200,text:JSON.stringify({elements:[{type:'node',id:1,tags:{name:'Kent Lojistik',website:'http://kentlojistik.example/tr'}},{type:'node',id:2,tags:{name:'Yeni Lojistik',website:'https://yeni.example'}}]})};
  assert.equal(plain(await new ProspectFinder(f.db,f.scope,http,async()=>{throw new Error('unreachable');}).discover({city:'Berlin',sector:'Diş kliniği',source:'osm'})).added,2);
  const sources=new ProspectSources(f.db,f.scope,KEY);await sources.acceptTerms({kind:'list',accepted:true,version:SOURCE_TERMS_VERSION});assert.equal(plain(await sources.importList({csv:'Firma,Web sitesi\nListe,https://www.liste.example\n'})).added,1);
  const idOf=async name=>plain(await prospects.read()).prospects.find(item=>item.company===name).id;
  snapshot=await handover.read();assert.deepEqual(away(snapshot,await idOf('Kent Lojistik')),[false,'contacted','2026-12-05',true,false]);assert.deepEqual(away(snapshot,await idOf('Liste')),[false,'new',null,false,false]);assert.equal(away(snapshot,await idOf('Yeni Lojistik')),undefined);
  // A company whose sale began here but was then removed: found again, it is PortFifty's.
  await prospects.remove({id:'called'});company(f,'called2',{website:'https://called.example'});assert.deepEqual(away(await handover.read(),'called2'),[false,'meeting','2026-12-03',true,false]);
  // A file without a company lets it go; another project never sees any of this.
  snapshot=await handover.loadResults({csv:results([['candidate.example','Yeni']])});assert.equal(away(snapshot,'fresh'),undefined);await sales.touch({id:'fresh',channel:'phone'});
  const other=new ProspectHandover(f.db,f.other,KEY);await other.connect({on:true});assert.equal(plain(await other.read()).results,null);
}));

test('a company taken back by hand stays in Ryzevo, whatever file comes later, and the summary names it',coachRun(async f=>{
  const handover=await bridge(f),sales=new ProspectOutreach(f.db,f.scope,KEY),prospects=new ProjectProspects(f.db,f.scope);
  company(f,'sent',{company:'Sent GmbH'});company(f,'listed',{company:'Listed GmbH'});await handover.handOver({ids:['sent']});
  const old=results([['sent.example','Temas kuruldu','2026-12-01','2026-12-02'],['listed.example','Yeni']]),both=snapshot=>plain(snapshot).results.both.map(item=>[item.id,item.stage,item.why]);
  assert.deepEqual(both(await handover.loadResults({csv:old})),[]);
  await handover.takeBack({id:'sent'});let snapshot=await handover.takeBack({id:'listed'});assert.deepEqual(plain(snapshot).handedOver,{});assert.deepEqual(both(snapshot),[['sent','contacted','taken_back'],['listed','new','taken_back']]);
  for(const csv of [old,results([['sent.example','Teklif','2026-12-01','2027-01-15'],['listed.example','Temas kuruldu','2027-01-10','2027-01-10']])]){
    snapshot=await handover.loadResults({csv});assert.deepEqual(plain(snapshot).handedOver,{},'an old or a new file does not mark them again');assert.deepEqual(both(snapshot).map(row=>[row[0],row[2]]),[['sent','taken_back'],['listed','taken_back']]);}
  await sales.touch({id:'sent',channel:'phone'});
  // The team can hand it over again; and once it is off the list, a company found again is PortFifty's.
  snapshot=await handover.handOver({ids:['listed']});assert.deepEqual(away(snapshot,'listed'),[true,'contacted','2027-01-10',true,false]);assert.deepEqual(both(snapshot),[['sent','offer','taken_back']]);
  await prospects.remove({id:'sent'});company(f,'sent2',{website:'https://www.sent.example'});assert.deepEqual(away(await handover.read(),'sent2'),[false,'offer','2027-01-15',true,false]);
}));

test('a company PortFifty was told not to contact goes on Ryzevo’s own list, and stays there',coachRun(async f=>{
  const handover=await bridge(f),prospects=new ProjectProspects(f.db,f.scope);
  company(f,'stop');company(f,'called');await new ProspectOutreach(f.db,f.scope,KEY).touch({id:'called',channel:'phone'});await handover.handOver({ids:['stop']});
  const hosts=()=>f.db.prepare('SELECT host,reason FROM platform_prospect_suppressions ORDER BY host').all().map(row=>`${row.host}:${row.reason}`);
  const csv=results([['stop.example','Olumsuz','2026-12-01','2026-12-02','Evet'],['www.called.example','Yeni','','','Evet'],['unknown.example','Yeni','','','Evet'],['calm.example','Yeni']]);
  let snapshot=await handover.loadResults({csv});assert.deepEqual(hosts(),['called.example:portfifty','stop.example:portfifty','unknown.example:portfifty']);
  assert.deepEqual(away(snapshot,'stop'),[true,'lost','2026-12-02',true,true]);assert.equal(plain(snapshot).results.doNotContact,3);assert.deepEqual(plain(snapshot).batches,[],'in no file downloaded later');
  await assert.rejects(prospects.add({company:'Unknown',website:'https://unknown.example'}),e=>e.status===409);await handover.loadResults({csv});assert.equal(hosts().length,3);
  // Taken back, or no longer asked for by a later file: still not written to.
  snapshot=await handover.takeBack({id:'stop'});assert.equal(plain(snapshot).held.suppressed,2);await handover.loadResults({csv:results([['stop.example','Yeni']],'tr')});assert.equal(hosts().length,3);
  await assert.rejects(handover.handOver({ids:['stop']}),e=>e.status===409);
}));

test('a file that cannot be read in full changes nothing and says why',coachRun(async f=>{
  const handover=await bridge(f);company(f,'berlin');await handover.loadResults({csv:results([['berlin.example','Yeni']])});
  const before=plain(await handover.read()),good=['x.example','Yeni','','','Evet'],drop=(name,lang='tr')=>results([],lang,HEAD[lang].map((_,index)=>index).filter(index=>HEAD[lang][index]!==name));
  for(const [csv,reason] of [
    [undefined,/sonuç dosyasını seçin/],['  ',/sonuç dosyasını seçin/],['PK\u0003\u0004 not a table',/şu sütunlar yok: Web sitesi, Aşama, İlk temas, Son temas, Yeniden yazılmasın\./],
    ...['Web sitesi','Aşama','İlk temas','Son temas','Yeniden yazılmasın'].map(name=>[drop(name),new RegExp(`şu sütunlar yok: ${name}\\.`)]),[drop('Do not contact','en'),/şu sütunlar yok: Do not contact\./],
    [results([good,['y.example','Beklemede']]),/3\. satırındaki aşama tanınmadı: “Beklemede”/],[results([good,['y.example','']]),/3\. satırındaki aşama tanınmadı/],
    [results([good,['y.example','Yeni','','','Belki']]),/3\. satırında “Yeniden yazılmasın” değeri tanınmadı: “Belki”/],[results([good,['y.example','Yeni','','20.12.2026']]),/3\. satırındaki tarih okunamadı: “20\.12\.2026”/],[results([good,['y.example','Yeni','2026-02-30']]),/tarih okunamadı/],
    [`${results([good])}"y.example;Firma;DE;Elle;Yeni;;;Evet\r\n`,/kapanmamış bir tırnak/],[results([]),/web sitesi yazılı bir firma yok/],[results([['','Yeni']]),/web sitesi yazılı bir firma yok/],[results(Array(20001).fill(['x.example','Yeni'])),/en çok 20000 firma/],
  ])await assert.rejects(handover.loadResults({csv}),e=>e.status===400&&reason.test(e.message),String(reason));
  assert.deepEqual(plain(await handover.read()),before);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM platform_prospect_suppressions').get().n,0);
  for(const role of ['editor','viewer'])await assert.rejects(new ProspectHandover(f.db,await member(f,role),KEY).loadResults({csv:results([good])}),e=>e.status===403,role);
}));
