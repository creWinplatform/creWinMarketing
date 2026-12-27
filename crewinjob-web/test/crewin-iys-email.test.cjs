const assert=require('node:assert/strict');
// İYS is switched off by default (NEXT_PUBLIC_IYS_ENABLED); these tests cover it switched on.
process.env.NEXT_PUBLIC_IYS_ENABLED='1';
const {test}=require('node:test');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {load}=require('./platform-loader.cjs');
// Crewin İYS phase 2: the email gate (measure and enforce), the nationality and merchant rules, the queue of unknown
// recipients and the worker's checks. A fake İYS transport and temporary files only: no network, no email.
const {openPlatformDatabase}=load('database.ts'),{PlatformRepository}=load('repository.ts');
const {ProjectIys,pullIysChanges}=load('iys.ts');
const e=load('../crewin-iys-email.ts');
const KEY='9a'.repeat(32),PASSWORD='crewin-iys-email-fixture-password',CREWIN={subject:'legacy-admin',organizationId:'crewin',projectId:'crewinjob'};
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crewin-iys-email-'));let n=0;
const paths=()=>{n++;return {mode:path.join(dir,`mode-${n}.json`),pending:path.join(dir,`pending-${n}.json`)};};
const plain=value=>JSON.parse(JSON.stringify(value));
const TR={email:'Ayse.Kaya@example.com',nationality:'TR'},UNKNOWN={email:'mehmet@example.com'},PH={email:'juan@example.com',nationality:'PH'},FIRM={email:'ops@shipco.example',business:true,country:'NL'},TR_FIRM={email:'ops@denizcilik.example',business:true,country:'Türkiye'};
function fakeIys(){
 const state={requests:[],register:new Map(),changes:[]};
 const transport=async request=>{
  const url=new URL(request.url),body=request.body?JSON.parse(request.body):null;state.requests.push({path:url.pathname,body});
  if(url.pathname==='/oauth2/token')return body.password===PASSWORD?{status:200,body:{access_token:'fake-token',expires_in:7200}}:{status:401,body:{}};
  if(request.headers.Authorization!=='Bearer fake-token')return {status:401,body:{}};
  if(url.pathname==='/sps/123456/brands')return {status:200,body:[{brandCode:'654321'}]};
  if(url.pathname==='/sps/123456/brands/654321/consents/status'){const item=await state.register.get(`${body.type}\n${body.recipient}`);return item?{status:200,body:item}:{status:404,body:{}};}
  if(url.pathname==='/sps/123456/brands/654321/consents/changes'){const after=url.searchParams.get('after');return {status:200,body:{after:after||'cursor-1',list:after?[]:state.changes}};}
  return {status:404,body:{}};
 };
 return {state,transport};
}
async function setup(){
 const db=openPlatformDatabase(':memory:');await new PlatformRepository(db).bootstrapLegacy('admin');
 const fake=fakeIys(),panel=new ProjectIys(db,CREWIN,KEY,fake.transport);
 return {db,fake,panel,connect:()=>panel.connect({username:'qa-api-user',password:PASSWORD,iysCode:'123456',brandCode:'654321',environment:'sandbox'})};
}
const onay=(fake,email)=>fake.state.register.set(`EPOSTA\n${email}`,{status:'ONAY',consentDate:'2026-10-01 10:00:00',source:'HS_WEB'});

test('İYS applies to people whose nationality, and companies whose country, is Türkiye or unknown',()=>{
 assert.equal(e.iysAppliesToEmail(TR),true);assert.equal(e.iysAppliesToEmail({...TR,nationality:' tr '}),true);
 assert.equal(e.iysAppliesToEmail(UNKNOWN),true);assert.equal(e.iysAppliesToEmail({email:'x@example.com',nationality:''}),true);
 assert.equal(e.iysAppliesToEmail(PH),false);assert.equal(e.iysAppliesToEmail(FIRM),false);assert.equal(e.iysAppliesToEmail(TR_FIRM),true);
 assert.equal(e.iysAppliesToEmail({email:'x@firm.example',business:true}),true);assert.equal(e.iysAppliesToEmail({...PH,business:true}),true,'a company goes by its country, not by a nationality');
});

test('measure mode: everyone gets the email; the result says who İYS would stop and unknown recipients are queued encrypted',async()=>{
 const f=await setup(),p=paths();try{
  assert.equal((await e.crewinEmailMode(p.mode)).mode,'measure','measure is the default');
  let gate=await e.crewinEmailGate(f.db,KEY,[TR,UNKNOWN,PH,FIRM],p);
  assert.equal(gate.block,null);assert.equal(gate.allowed.size,4);assert.deepEqual(plain(gate.counts),{total:2,reasons:{iys_scope_missing:2},queued:0});
  await f.panel.declare({scope:'tr'});
  gate=await e.crewinEmailGate(f.db,KEY,[TR,UNKNOWN,PH,FIRM],p);
  assert.equal(gate.allowed.size,4);assert.deepEqual(plain(gate.counts),{total:2,reasons:{iys_not_connected:2},queued:2});
  const raw=fs.readFileSync(p.pending,'utf8');assert.doesNotMatch(raw,/ayse|mehmet|example\.com/i,'queued addresses are encrypted');
  assert.equal((await e.crewinPendingCount(p.pending)),2);
  assert.equal((await e.crewinEmailGate(f.db,KEY,[TR],p)).counts.queued,0,'an address is queued once');
  await f.panel.declare({scope:'none'});assert.deepEqual(plain((await e.crewinEmailGate(f.db,KEY,[TR,UNKNOWN],p)).counts),{total:0,reasons:{},queued:0},'"no": no İYS check');
 }finally{f.db.close();}
});

test('enforce mode: nothing goes before a declaration; recipients without a fresh İYS consent are skipped',async()=>{
 const f=await setup(),p=paths();try{
  assert.deepEqual(plain(await e.setCrewinEmailMode('enforce','legacy-admin',p.mode)).mode,'enforce');
  assert.match((await e.crewinEmailGate(f.db,KEY,[TR,PH],p)).block,/İYS beyanını yapın/);
  await f.panel.declare({scope:'tr'});await f.connect();
  onay(f.fake,'ayse.kaya@example.com');await new ProjectIys(f.db,CREWIN,KEY,f.fake.transport).query([{channel:'EPOSTA',value:'ayse.kaya@example.com'}]);
  let gate=await e.crewinEmailGate(f.db,KEY,[TR,UNKNOWN,PH,FIRM],p);
  assert.deepEqual([...gate.allowed].sort(),['ayse.kaya@example.com','juan@example.com','ops@shipco.example']);
  assert.deepEqual(plain(gate.skipped),[{email:'mehmet@example.com',reason:'iys_no_consent'}]);
  f.fake.state.changes.push({recipient:'ayse.kaya@example.com',type:'EPOSTA',status:'RET',consentDate:'2026-10-30 10:00:00'});await pullIysChanges(f.db,KEY,f.fake.transport);
  gate=await e.crewinEmailGate(f.db,KEY,[TR],p);
  assert.deepEqual(plain(gate.skipped),[{email:'ayse.kaya@example.com',reason:'iys_rejected'}]);assert.equal(gate.counts.queued,0,'a rejection is not queued for a check');
  await assert.rejects(e.setCrewinEmailMode('maybe','legacy-admin',p.mode));
 }finally{f.db.close();}
});

test('the worker asks İYS about up to 50 queued addresses once Crewin is connected, then drops them from the queue',async()=>{
 const f=await setup(),p=paths();try{
  await f.panel.declare({scope:'tr'});
  const many=Array.from({length:60},(_,i)=>({email:`seafarer${i}@example.com`}));
  assert.equal((await e.crewinEmailGate(f.db,KEY,many,p)).counts.queued,60);
  assert.deepEqual(plain(await e.crewinIysEmailBackfill(f.db,KEY,f.fake.transport,p.pending)),{checked:0},'not connected: nothing is asked');
  await f.connect();onay(f.fake,'seafarer0@example.com');
  assert.deepEqual(plain(await e.crewinIysEmailBackfill(f.db,KEY,f.fake.transport,p.pending)),{checked:50});
  assert.equal((await e.crewinPendingCount(p.pending)),10);assert.equal(f.fake.state.requests.filter(item=>item.path.endsWith('/consents/status')).length,50);
  await e.setCrewinEmailMode('enforce','legacy-admin',p.mode);
  const gate=await e.crewinEmailGate(f.db,KEY,[{email:'seafarer0@example.com'},{email:'seafarer1@example.com'}],p);
  assert.deepEqual([...gate.allowed],['seafarer0@example.com'],'the consent İYS reported now lets the email go');
  assert.deepEqual(plain(await e.crewinIysEmailBackfill(f.db,KEY,f.fake.transport,p.pending)),{checked:11},'the 10 left and seafarer1, queued again by the send after İYS had no record');assert.equal((await e.crewinPendingCount(p.pending)),0);
 }finally{f.db.close();}
});

test('the backend Dispatch: individuals until enforce mode, registered companies until the declaration, a prospect list always',async()=>{
 const f=await setup(),p=paths(),allowed=async()=>{const out={};for(const type of ['seafarers','','maritime_businesses','company_prospects'])out[type||'none']=await e.crewinDispatchAllowed(()=>f.db,type,p.mode);return out;};
 const needed=(emails,companyCountries)=>e.crewinCompanyCheckNeeded(()=>f.db,{companyCountries},emails,p.mode);
 try{
  assert.deepEqual(await allowed(),{seafarers:true,none:true,maritime_businesses:true,company_prospects:true});assert.equal(await needed(['a@b.example']),false,'nothing changes before the declaration');
  await f.panel.declare({scope:'tr'});assert.deepEqual(await allowed(),{seafarers:true,none:true,maritime_businesses:false,company_prospects:true});
  assert.equal(await needed(['a@b.example']),true);assert.equal(await needed(['A@b.example'],{'a@b.example':'Almanya'}),false);assert.equal(await needed(['a@b.example','c@d.example'],{'a@b.example':'DE'}),true);
  await f.panel.declare({scope:'none'});assert.equal((await allowed()).maritime_businesses,true);assert.equal(await needed(['a@b.example']),false);
  await e.setCrewinEmailMode('enforce','legacy-admin',p.mode);assert.deepEqual(await allowed(),{seafarers:false,none:false,maritime_businesses:true,company_prospects:true});
 }finally{f.db.close();}
 const dispatch=fs.readFileSync(path.join(__dirname,'..','lib/campaign-dispatch.ts'),'utf8');
 assert.match(dispatch,/canUseBackendDispatch[\s\S]*return await crewinDispatchAllowed\(platformDatabase, campaign\.audience\.audienceType\)/,'launch and run-due fall back to the gated send');
 assert.match(dispatch,/createCampaignDispatch[\s\S]*crewinDispatchAllowed[\s\S]*throw iysRefusal/,'a direct dispatch is refused with a reason');
 assert.match(dispatch,/action === 'retry' && !\(await crewinDispatchAllowed/,'a retry is a new send');
});

test('every legacy email path goes through the gate; company campaigns say so, with the country',()=>{
 const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
 for(const file of ['app/api/messaging/email/send/route.ts','app/api/messaging/email/send-job-match/route.ts'])assert.match(read(file),/crewinEmailGate\(platformDatabase\(\), credentialEncryptionKey\(\)/,file);
 assert.match(read('lib/campaign-executor.ts'),/business = BUSINESS_AUDIENCES\.includes/);assert.match(read('lib/campaign-executor.ts'),/country: companyCountry\(campaign\.audience, item\.email\)/);
 assert.match(read('app/api/messaging/email/send/route.ts'),/country: r\.country, business: body\.business === true/);
 assert.match(read('app/api/platform/worker/route.ts'),/crewinIysEmailBackfill\(db,credentialEncryptionKey\(\)\)/);
 assert.match(read('app/api/platform/iys/route.ts'),/crewin_email_mode[\s\S]*'connections\.manage'/);
});

test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
