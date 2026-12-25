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
const groups=snapshot=>plain(snapshot).ready.map(group=>[group.code,group.companies.map(item=>item.id)]);

test('a country is recognised from its everyday names; a city or a state is never taken for one',()=>{
  for(const [text,code] of [['Almanya','DE'],['germany','DE'],['Deutschland','DE'],['de','DE'],['Berlin, Germany','DE'],['Türkiye / İstanbul','TR'],['TÜRKİYE','TR'],['Turkey','TR'],['ABD','US'],['Los Angeles, CA, USA','US'],['İngiltere','GB'],['The Netherlands','NL'],['Hollanda','NL'],['Bosnia and Herzegovina','BA'],['Bosna-Hersek','BA'],['Česko','CZ'],['Birleşik Arap Emirlikleri','AE'],['Ελλάδα','GR'],['Georgia','GE'],
    ['Los Angeles, CA',null],['Wilmington, DE',null],['Atlanta, Georgia',null],['Berlin',null],['Avrupa',null],['Atlantis',null],['',null],['  ',null]])assert.equal(countryCode(text),code,text);
});

test('approved companies whose sale has not begun here can go: abroad first, then Türkiye, then the ones without a country',coachRun(async f=>{
  const handover=new ProspectHandover(f.db,f.scope,KEY),sales=new ProspectOutreach(f.db,f.scope,KEY),prospects=new ProjectProspects(f.db,f.scope);
  assert.deepEqual(plain(await handover.read()),{ready:[],held:{started:0,suppressed:0,no_site:0},batches:[],handedOver:{},canHandOver:true,canTakeBack:true});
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
  await assert.rejects(new ProspectHandover(f.db,f.other,KEY).handOver({ids:['berlin']}),e=>e.status===409,'another project');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM platform_prospect_events WHERE kind='handover'").get().n,0,'nothing half done');
  snapshot=plain(await handover.handOver({ids:['berlin','paris']}));
  assert.deepEqual(groups(snapshot),[['DE',['munchen','planned']],['FR',['drafted']],['TR',['kadikoy']],[null,['atlantis','nowhere']]]);assert.deepEqual(Object.keys(snapshot.handedOver).sort(),['berlin','paris']);assert.equal(snapshot.batches.length,1);assert.equal(snapshot.batches[0].companies,2);
  await assert.rejects(handover.handOver({ids:['berlin']}),e=>e.status===409,'once is enough');
  // Teammates see the mark; the files and the other project's companies are not theirs.
  const viewer=plain(await new ProspectHandover(f.db,await member(f,'viewer'),KEY).read());assert.equal(viewer.canHandOver,false);assert.deepEqual(viewer.batches,[]);assert.deepEqual(Object.keys(viewer.handedOver).sort(),['berlin','paris']);
  const other=new ProspectHandover(f.db,f.other,KEY);assert.deepEqual(plain(await other.read()).handedOver,{});await assert.rejects(other.file({batch:snapshot.batches[0].id,kind:'companies'}),e=>e.status===404);await assert.rejects(other.takeBack({id:'berlin'}),e=>e.status===404);
}));
// One member per role in a project of the fixture.
const members=new WeakMap(),member=async(f,role)=>{const known=members.get(f)||{};members.set(f,known);return known[role]||=await f.member(role);};

test('the companies file carries what was found with its source; the contacts file only usable addresses',coachRun(async f=>{
  const handover=new ProspectHandover(f.db,f.scope,KEY),args=[f.a.organizationId,f.a.projectId];
  f.db.prepare('INSERT INTO platform_prospect_settings VALUES(?,?,?,?,?)').run(...args,JSON.stringify({contact_form:'missing',meta_pixel:'missing'}),f.scope.subject,tick());
  company(f,'berlin',{company:'Berlin Fenster GmbH',website:'https://www.berlin-fenster.example',sector:'Fensterbau',city:'Berlin',category:'Window supplier',role:'Einkaufsleiter',reason:'Güçlü uyum: "ısı yalıtımlı" pencere; bayi arıyor.',evidence:'Wir suchen Händler in ganz Europa.',
    signals:[{key:'contact_form',present:false,evidence:''},{key:'meta_pixel',present:true,evidence:''},{key:'whatsapp',present:false,evidence:''},{key:'fresh',present:null,evidence:''}],
    site:[['email','info@berlin-fenster.example'],['email','verkauf@berlin-fenster.example'],['phone','0301234567'],['phone','0049301234567']],
    extra:[['email','anna.schmidt@berlin-fenster.example','hunter',true,'Anna Schmidt · Vertriebsleiterin',91],['email','karl.low@berlin-fenster.example','hunter',true,'Karl Low · CTO',30],['email','x9@berlin-fenster.example','hunter',true,'',88],
      ['email','aschmidt@berlin-fenster.example','guess',true,'Anna Schmidt · Vertriebsleiterin · site'],['email','max@berlin-fenster.example','guess',true,'Max von Weber · Geschäftsführer · site'],['email','mweber@berlin-fenster.example','guess',true,'Max von Weber · Geschäftsführer · site']]});
  company(f,'paris',{company:'Paris Vitrine',country:'Fransa',role:'Directeur commercial',category:'Vitrier',site:[['phone','+33123456789']]});
  company(f,'wien',{company:'=Café; "Wien"',country:'Österreich',site:[['email','kontakt@wien.example']],extra:[['email','cafe.wien@gmail.com','import',true]]});
  company(f,'kadikoy',{company:'Kadıköy Diş',country:'Türkiye',extra:[['email','ali@kadikoy.example','import',true]]});
  company(f,'atlantis',{country:'Atlantis',site:[['email','info@atlantis.example']]});company(f,'silent',{country:'Polonya'});
  // An address that opted out of the project's emails is not passed on.
  const blocked='info@atlantis.example';f.db.prepare('INSERT INTO platform_email_blocks VALUES(?,?,?,?,?,?)').run(...args,emailIdentity({organizationId:args[0],projectId:args[1]},KEY,'email',[blocked]),'i***@a***','unsubscribe',tick());
  const snapshot=plain(await handover.handOver({ids:['berlin','paris','wien','kadikoy','atlantis','silent']})),batch=snapshot.batches[0].id,day=snapshot.batches[0].at.slice(0,10);
  assert.equal(snapshot.batches[0].companies,6);assert.equal(snapshot.batches[0].contacts,5);
  await assert.rejects(handover.file({batch,kind:'people'}),e=>e.status===404);await assert.rejects(handover.file({batch:'handover_x',kind:'companies'}),e=>e.status===404);
  const companies=await handover.file({batch,kind:'companies'});assert.equal(companies.name,`portfifty-1-sirketler-${day}.csv`);assert.equal(companies.rows,6);
  const rows=cells(companies.csv,';'),byName=Object.fromEntries(rows.slice(1).map(row=>[row[0],row]));
  assert.deepEqual(rows[0],['Firma','Web sitesi','Ülke','Şehir','Sektör','Notlar']);
  assert.deepEqual(byName['Berlin Fenster GmbH'].slice(0,5),['Berlin Fenster GmbH','https://www.berlin-fenster.example','DE','Berlin','Fensterbau']);
  const checked=f.db.prepare("SELECT checked_at FROM platform_prospects WHERE id='berlin'").get().checked_at.slice(0,10);
  assert.deepEqual(byName['Berlin Fenster GmbH'][5].split('\n'),['Neden uygun: Güçlü uyum: "ısı yalıtımlı" pencere; bayi arıyor.',`Kendi sitesinden (https://www.berlin-fenster.example/, ${checked}): “Wir suchen Händler in ganz Europa.”`,'Sitelerinde teklifimizle ilgili görülen: Ana sayfada iletişim formu görmedik.','Önerilen temas rolü: Einkaufsleiter','Kişi bilgisinin kaynağı: firmanın kendi sitesi, Hunter (e-posta arama hizmeti)']);
  assert.ok(!/Ryzevo/.test(companies.csv),'PortFifty’s AI writes to the company from these notes');
  assert.deepEqual(byName['Paris Vitrine'].slice(1,5),['https://paris.example','FR','','Vitrier']);assert.match(byName['Paris Vitrine'][5],/Önerilen temas rolü: Directeur commercial/,'a suggested role is not somebody’s position');
  assert.ok(companies.csv.includes(`"'=Café; ""Wien"""`),'a cell that starts like a formula is kept from running');assert.equal(byName['\'=Café; "Wien"'][2],'AT');
  assert.equal(byName.atlantis[2],'');assert.match(byName.atlantis[5],/Ülke, yazıldığı gibi: Atlantis/);assert.equal(byName['Kadıköy Diş'][2],'TR');
  const contacts=await handover.file({batch,kind:'contacts'});assert.equal(contacts.name,`portfifty-2-kisiler-${day}.csv`);
  assert.deepEqual(cells(contacts.csv,';'),[['Ad','Soyad','E-posta','Telefon','Görev','Şirket'],
    ['\'=Café; "Wien" Team','','kontakt@wien.example','','','wien.example'],
    ['Max','von Weber','info@berlin-fenster.example',"'+49301234567",'Geschäftsführer','berlin-fenster.example'],
    ['Anna','Schmidt','anna.schmidt@berlin-fenster.example','','Vertriebsleiterin','berlin-fenster.example'],
    ['Kadıköy Diş Ekibi','','ali@kadikoy.example','','','kadikoy.example'],
    ['Paris Vitrine Team','','',"'+33123456789",'','paris.example']]);
  for(const hidden of ['karl.low','x9@','aschmidt','mweber','gmail.com',blocked])assert.ok(!contacts.csv.includes(hidden),hidden);
  const english=await handover.file({batch,kind:'companies',lang:'en'}),englishRows=cells(english.csv,',');assert.equal(english.name,`portfifty-1-companies-${day}.csv`);assert.deepEqual(englishRows[0],['Company','Website','Country','City','Industry','Notes']);
  assert.match(englishRows.find(row=>row[0]==='Berlin Fenster GmbH')[5],/^Why they fit: .*\nFrom their own site \(.*\nSeen on their site, about our offer: We did not see a contact form on the home page\./);
  assert.deepEqual(cells((await handover.file({batch,kind:'contacts',lang:'en'})).csv,',')[0],['First name','Last name','Email','Phone','Job title','Company']);
  // A company that asked not to be contacted, was removed or was taken back is in no file downloaded later.
  await suppressProspectHost(f.db,f.scope,'https://paris.example','unsubscribe');await new ProjectProspects(f.db,f.scope).remove({id:'silent'});await handover.takeBack({id:'wien'});
  assert.deepEqual(cells((await handover.file({batch,kind:'companies'})).csv,';').slice(1).map(row=>row[0]).sort(),['Berlin Fenster GmbH','Kadıköy Diş','atlantis']);
  assert.equal(plain(await handover.read()).batches[0].companies,3);
}));

test('a handed-over company is not contacted from Ryzevo and is known again when it is found; taking it back lifts that',coachRun(async f=>{
  const handover=new ProspectHandover(f.db,f.scope,KEY),sales=new ProspectOutreach(f.db,f.scope,KEY),prospects=new ProjectProspects(f.db,f.scope),refused=e=>e.status===409&&/PortFifty/.test(e.message);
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
