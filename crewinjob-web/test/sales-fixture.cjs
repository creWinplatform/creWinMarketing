// A project that can send sales emails: a verified SES sender (as the email pilot tests set it up) and companies whose
// site is read from these pages. No network, no real mail: what would go out is collected in f.mails.
const {createHash,randomUUID}=require('node:crypto');
const {fixture,KEY}=require('./email-pilot-fixture.cjs'),{load}=require('./platform-loader.cjs');
const {SesProvider,sesSmtpPassword}=load('ses-provider.ts'),{receiveSesFeedback}=load('ses-feedback.ts');
const {ProspectFinder}=load('prospect-finder.ts'),{ProjectProspects}=load('prospects.ts'),{ProspectOutreach}=load('prospect-outreach.ts'),{ProjectIys}=load('iys.ts');
const plain=value=>JSON.parse(JSON.stringify(value));
const accessKeyId='AKIA'+'B'.repeat(16),secretAccessKey='b'.repeat(40),region='eu-west-1',topicArn=`arn:aws:sns:${region}:123456789012:ryzevo-sales-qa`;
const proof={identity:true,dkim:true,account:true,events:true,sandbox:true,mailFrom:'provider_managed'};
const page=(name,email)=>`<html><head><title>${name}</title><meta name="viewport" content="width=device-width"></head><body><h1>${name}</h1><p>${email}</p><a href="tel:+90 216 555 11 22">Ara</a><footer>© 2018 ${name}</footer></body></html>`;
const SITES={'https://gulus.example':page('Gülüş Diş','info@gulus.example'),'https://moda.example':page('Moda Klinik','iletisim@moda.example'),'https://kent.example':page('Kent Ofis','bilgi@kent.example'),'https://zahn.example':page('Zahn Berlin','info@zahn.example')};
const sites=async url=>{const key=url.replace(/\/$/,'');if(!SITES[key])throw new Error('unreachable');return {finalUrl:`${key}/`,html:SITES[key]};};
const ENV=['PLATFORM_PORTFIFTY_HANDOVER_ENABLED','PLATFORM_PUBLIC_ORIGIN','PLATFORM_EMAIL_PILOT_SEND_ENABLED','PLATFORM_PROSPECT_EMAIL_ENABLED','PLATFORM_GEMINI_API_KEY','PLATFORM_GEMINI_MODEL'];
// f.prospect adds an approved, scanned company (in Türkiye unless another country is given).
async function withSales(work){
 const saved=Object.fromEntries(ENV.map(key=>[key,process.env[key]]));process.env.PLATFORM_PUBLIC_ORIGIN='https://ryzevo.example';process.env.PLATFORM_EMAIL_PILOT_SEND_ENABLED='1';delete process.env.PLATFORM_PROSPECT_EMAIL_ENABLED;delete process.env.PLATFORM_GEMINI_API_KEY;delete process.env.PLATFORM_GEMINI_MODEL;
 const f=await fixture();
 try{
  const smtp={host:`email-smtp.${region}.amazonaws.com`,port:587,user:accessKeyId,fromEmail:'hello@example.com',fromName:'Fixture'};
  await f.store.saveConnection({id:f.connection.id,provider:'email',integrationId:'fixture-smtp',accountName:'SES fixture',accessToken:sesSmtpPassword(secretAccessKey,region),smtp},KEY);await f.senders.select({connectionId:f.connection.id,maxRecipients:5,expectedRevision:(await f.senders.get()).readiness.revision});await f.senders.verify((await f.senders.get()).readiness.revision,async()=>({verified:true,error:''}));
  const row=f.db.prepare('SELECT encrypted_credentials FROM platform_connections WHERE id=?').get(f.connection.id);f.db.prepare('INSERT INTO platform_connection_checks VALUES(?,?,?,?,?)').run(f.connection.id,createHash('sha256').update(row.encrypted_credentials).digest('hex'),'verified',new Date().toISOString(),'Isolated fixture access check.');
  const ses=new SesProvider(f.db,f.scope,KEY);await ses.save({accessKeyId,secretAccessKey,configurationSet:'ryzevo-sales',topicArn,expectedRevision:0});await ses.verify(1,async()=>proof);f.db.prepare('UPDATE platform_email_ses SET feedback_observed_at=?').run(new Date().toISOString());
  const prospects=new ProjectProspects(f.db,f.scope,async()=>{throw new Error('not used');}),finder=new ProspectFinder(f.db,f.scope,async()=>{throw new Error('no network');},sites);
  f.prospect=async(company,website,country='TR')=>{const snap=await prospects.add({company,website});const item=snap.prospects.find(p=>p.website===website);await finder.scan({id:item.id});
   const fresh=(await prospects.read()).prospects.find(p=>p.id===item.id);await prospects.update({id:item.id,reason:'Strong fit: books appointments by phone only.',contactRole:'Clinic manager',sector:'Dental',country,expectedRevision:fresh.revision});
   const again=(await prospects.read()).prospects.find(p=>p.id===item.id);await prospects.decide({id:item.id,decision:'approve',expectedRevision:again.revision});return item.id;};
  f.mails=[];f.deliver=async(_smtp,_password,mail,reserve)=>{if(!await reserve())return {state:'blocked',providerMessageId:null};f.mails.push(mail);return {state:'accepted',providerMessageId:`ses-${f.mails.length}`};};
  f.sales=(scope=f.scope,deps={})=>new ProspectOutreach(f.db,scope,KEY,{deliver:f.deliver,anyTime:true,...deps});
  f.prospects=prospects;
  f.feedback=async(outreachId,attempt,kind,email,messageId)=>{const event={eventType:kind,mail:{sendingAccountId:'123456789012',source:'hello@example.com',messageId,tags:{ryzevoOutreach:[outreachId],ryzevoAttempt:[attempt]}},...(kind==='Delivery'?{delivery:{recipients:[email]}}:kind==='Bounce'?{bounce:{bounceType:'Permanent',bouncedRecipients:[{emailAddress:email}]}}:{complaint:{complainedRecipients:[{emailAddress:email}]}})};
   return await receiveSesFeedback(f.db,f.connection.id,{Type:'Notification',TopicArn:topicArn,MessageId:randomUUID(),Message:JSON.stringify(event)},KEY,async value=>value);};
  await work(f);
 }finally{f.db.close();for(const key of ENV)if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];}
}
// The same with İYS switched on and a stand-in for its service: every request is kept in f.iys.requests.
const withSalesAndIys=work=>withSales(async f=>{
 const saved=process.env.NEXT_PUBLIC_IYS_ENABLED;process.env.NEXT_PUBLIC_IYS_ENABLED='1';process.env.PLATFORM_PROSPECT_EMAIL_ENABLED='1';
 f.iys={requests:[],register:new Map()};
 const transport=async request=>{const url=new URL(request.url),body=request.body?JSON.parse(request.body):null;f.iys.requests.push({path:url.pathname,body});
  if(url.pathname==='/oauth2/token')return {status:200,body:{access_token:'fake-token',expires_in:7200}};
  if(url.pathname==='/sps/123456/brands')return {status:200,body:[{brandCode:'654321'}]};
  if(url.pathname.endsWith('/consents/status')){if(f.iys.statusAnswer)return f.iys.statusAnswer;const item=f.iys.register.get(body.recipient);return item?{status:200,body:item}:{status:404,body:{}};}
  // As İYS documents it: only a merchant's first record goes without a source and a date, a first record is never a
  // rejection, the same status is not taken twice, and an ONAY does replace a rejection.
  if(url.pathname.endsWith('/consents')){const old=f.iys.register.get(body.recipient),refuse=code=>({status:400,body:{errors:[{code,message:'fixture'}]}});if(f.iys.refuseWith)return refuse(f.iys.refuseWith);
   if((body.recipientType!=='TACIR'||old)&&!(body.source&&body.consentDate))return refuse('H113');if(!old&&body.status==='RET')return refuse('H175');if(old?.status===body.status)return refuse('H174');
   f.iys.register.set(body.recipient,{status:body.status,consentDate:body.consentDate,source:body.source});return {status:200,body:{transactionId:`tx-${f.iys.requests.length}`}};}
  return {status:404,body:{}};};
 f.iys.transport=transport;f.projectIys=new ProjectIys(f.db,f.scope,KEY,transport);const sales=f.sales;f.sales=(scope=f.scope,deps={})=>sales(scope,{iys:transport,...deps});
 f.connectIys=async()=>{await f.projectIys.declare({scope:'tr'});await f.projectIys.connect({username:'qa-api-user',password:'fixture-iys-password',iysCode:'123456',brandCode:'654321',environment:'sandbox'});await f.projectIys.setMerchantExemption({enabled:true,acknowledged:true});f.iys.requests.length=0;};
 try{await work(f);}finally{if(saved===undefined)delete process.env.NEXT_PUBLIC_IYS_ENABLED;else process.env.NEXT_PUBLIC_IYS_ENABLED=saved;}
});
module.exports={withSales,withSalesAndIys,plain,KEY,accessKeyId,region,page};
