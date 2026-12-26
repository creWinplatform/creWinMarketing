// The checks of the project's own Amazon SES sender (domain, SES, SMTP login, Amazon's signed notification) renew themselves
// while an approved sales email is due. Every lookup is a stand-in that is counted here: no DNS, no AWS call, no SMTP
// connection, no real mail.
const assert=require('node:assert/strict'),{test,mock}=require('node:test');
const at=value=>Date.parse(value),clock=value=>mock.timers.setTime(typeof value==='number'?value:at(value)),iso=time=>new Date(time).toISOString();
// Wednesday, 10:00 in Istanbul and 8:00 in Berlin. The clock is set before the server modules load.
const START='2026-12-30T07:00:00Z',MINUTE=60000,HOUR=60*MINUTE,DAY=24*HOUR;
mock.timers.enable({apis:['Date'],now:at(START)});
const {load}=require('./platform-loader.cjs'),{withSales,withSalesAndIys,plain,KEY}=require('./sales-fixture.cjs');
const {deliverDueOutreach}=load('prospect-outreach.ts'),{renewSenderChecks}=load('sender-checks.ts'),{SENDER_PROBLEMS,SENDER_CHECK_LIMITS,FEEDBACK_CHECK_MESSAGE}=load('sender-checks-types.ts'),{snsRequest,publishFeedbackCheck}=load('sns-publish.ts'),{OUTREACH_LIMITS}=load('prospect-outreach-types.ts');
const {SesProvider}=load('ses-provider.ts'),{ManagedSending,ManagedOperator}=load('managed-sending.ts'),{jobGuide}=load('job-guide.ts'),{PlatformRepository}=load('repository.ts');
const PROOF={identity:true,dkim:true,account:true,events:true,sandbox:true,mailFrom:'provider_managed'};
const checkersOf=()=>{const c={calls:[],answers:{domain:{verified:true,error:''},ses:PROOF,smtp:{status:'verified',message:'fixture'},feedback:'sent'},before:async()=>{}};
  for(const name of ['domain','ses','smtp','feedback'])c[name]=async()=>{c.calls.push(name);await c.before(name);const answer=c.answers[name];if(answer instanceof Error)throw answer;return answer;};return c;};
// One sent email (Türkiye) whose follow-up is due unless a test asks for its own companies.
const run=(work,wrap=withSales)=>async()=>{clock(START);await wrap(async f=>{process.env.PLATFORM_PROSPECT_EMAIL_ENABLED='1';f.checkers=checkersOf();
  f.row=(sql,...values)=>f.db.prepare(sql).get(...values);f.set=(sql,...values)=>f.db.prepare(sql).run(...values);
  f.work=(deps={})=>deliverDueOutreach(f.db,KEY,{deliver:f.deliver,checkers:f.checkers,anyTime:true,...deps});
  f.start=async(id,deps={})=>{const sales=f.sales(f.scope,deps),draft=plain(await sales.draft({id,mode:'template'})).outreach[id];return plain(await sales.approve({id,expectedRevision:draft.revision,acknowledged:true},'https://ryzevo.example')).outreach[id];};
  // A new email somebody wants to approve. Approving looks nothing up, whatever the answer.
  f.draft=async(name,website,country)=>{const id=await f.prospect(name,website,country);await f.sales().draft({id,mode:'template'});return id;};
  f.approveNew=async(id,scope=f.scope,deps={})=>{const calls=f.checkers.calls.length,mails=f.mails.length,sales=f.sales(scope,{checkers:f.checkers,...deps});
    try{const item=plain(await sales.approve({id,expectedRevision:(await f.view(id)).revision,acknowledged:true},'https://ryzevo.example')).outreach[id];return {item,sent:f.mails.length-mails};}finally{assert.equal(f.checkers.calls.length,calls,'no lookup in the approval request');}};
  f.refused=async(id,why)=>{const mails=f.mails.length;await assert.rejects(f.approveNew(id),e=>e.status===409&&/Gönderen şu an hazır değil/.test(e.message),why);assert.equal((await f.view(id)).state,'draft',why);assert.equal(f.mails.length,mails,why);};
  f.view=async id=>plain(await f.sales().read()).outreach[id];f.problem=async()=>plain(await f.sales().readiness()).sender?.problem;
  f.due=id=>f.set("UPDATE platform_prospect_outreach SET state='active',lease_until=NULL,next_due_at=? WHERE prospect_id=?",iso(Date.now()-MINUTE),id);
  // How long ago each check ran; a check that is not named stays as it is.
  f.age=({domain,ses,smtp,feedback})=>{const ago=ms=>iso(Date.now()-ms);
    if(domain!==undefined)f.set("UPDATE platform_email_sender SET verified_at=?,checked_at=?,last_error=''",ago(domain),ago(domain));
    if(ses!==undefined)f.set("UPDATE platform_email_ses SET checked_at=?,proof_json=?,last_error=''",ago(ses),JSON.stringify(PROOF));
    if(smtp!==undefined)f.set("UPDATE platform_connection_checks SET checked_at=?,status='verified'",ago(smtp));
    if(feedback!==undefined)f.set('UPDATE platform_email_ses SET feedback_observed_at=?',ago(feedback));};
  f.old=()=>f.age({domain:25*HOUR,ses:2*HOUR,smtp:2*HOUR,feedback:HOUR});
  f.used=(resource,count)=>f.set('INSERT INTO platform_usage VALUES(?,?,?,?,?) ON CONFLICT(organization_id,project_id,period,resource) DO UPDATE SET count=excluded.count',f.scope.organizationId,f.scope.projectId,iso(Date.now()).slice(0,10),resource,count);
  f.count=resource=>f.row('SELECT count FROM platform_usage WHERE project_id=? AND period=? AND resource=?',f.scope.projectId,iso(Date.now()).slice(0,10),resource)?.count||0;
  // The signed notification of the check message comes back from Amazon.
  f.notified=()=>f.feedback('none','none','RyzevoFeedbackCheck','x@example.com','check');
  // Back to "the first follow-up is due", so that one sequence can be sent again and again.
  f.again=id=>{f.set('DELETE FROM platform_prospect_outreach_sends WHERE step>0');f.set('UPDATE platform_prospect_outreach SET sent_steps=1');f.due(id);};
  f.safety=()=>f.row('SELECT revision FROM platform_email_state WHERE project_id=?',f.scope.projectId).revision;
  await work(f);});};
const sent=async f=>{const id=await f.prospect('Gülüş Diş','https://gulus.example');await f.start(id);assert.equal(f.mails.length,1);return id;};

test('a follow-up days later goes out although nobody pressed a check; the renewal acts as the person who set the sender up',run(async f=>{
  // Another administrator approves the email.
  const approver=await f.repo.addMember(f.a.userId,f.a.organizationId,f.a.projectId,{username:'sales-approver',password:'fixture-password-123',role:'admin'});
  const id=await f.prospect('Gülüş Diş','https://gulus.example'),draft=plain(await f.sales().draft({id,mode:'template'})).outreach[id],scope={...f.scope,subject:approver.userId};
  const item=plain(await f.sales(scope,{anyTime:false}).approve({id,expectedRevision:draft.revision,acknowledged:true},'https://ryzevo.example')).outreach[id];assert.equal(f.mails.length,1);assert.equal(item.nextDueAt,'2027-01-04T06:00:00.000Z');
  // Monday morning; nobody opened the panel. A signed notification came an hour ago (a campaign's, say).
  clock('2027-01-04T06:05:00Z');f.age({feedback:HOUR});const revision=f.row('SELECT revision FROM platform_email_sender').revision,safety=f.safety();
  assert.equal(await f.problem(),'stale');
  const guide=async()=>plain(await jobGuide(f.db,f.scope)).jobs.find(job=>job.id==='sales_outreach').steps.find(step=>step.id==='sender').state;assert.equal(await guide(),'done','the guide does not ask to verify a sender that renews itself');
  assert.equal(await f.work({anyTime:false}),1);assert.deepEqual(f.checkers.calls,['domain','ses','smtp'],'each check once');assert.equal(f.mails.length,2);assert.match(f.mails[1].subject,/^Ynt: /);
  assert.equal((await f.view(id)).wait,null);assert.equal(await f.problem(),null);
  assert.equal(f.count('email_domain_check'),1);assert.equal(f.count('ses_verify'),1);
  assert.equal(f.row('SELECT revision FROM platform_email_sender').revision,revision);assert.equal(f.safety(),safety,'the same result changes nothing else');
  assert.deepEqual(plain(f.db.prepare("SELECT operation,actor_id FROM platform_audit WHERE operation IN ('sender.domain_renewed','ses.renew','connection.renew') ORDER BY id").all()),['sender.domain_renewed','ses.renew','connection.renew'].map(operation=>({operation,actor_id:f.a.userId})));
  assert.equal(f.row('SELECT COUNT(*) n FROM platform_jobs').n,0,'no job appears in the connections list');
}));

test('sent and delivered on Friday, due on Monday: Ryzevo publishes the check message, and the email goes once the signed notification is back',run(async f=>{
  const friday=at('2027-01-01T07:00:00Z'),real={anyTime:false};clock(friday);f.age({domain:0,ses:0,smtp:0,feedback:HOUR});
  const first=await f.prospect('Gülüş Diş','https://gulus.example');await f.start(first,real);assert.equal(f.mails.length,1);
  clock(friday+MINUTE);const send=f.row('SELECT id,outreach_id,provider_message_id FROM platform_prospect_outreach_sends');
  await f.feedback(send.outreach_id,send.id,'Delivery','info@gulus.example',send.provider_message_id);assert.equal(f.row('SELECT feedback_observed_at at FROM platform_email_ses').at,iso(friday+MINUTE),'the delivery is the proof');
  // Approved after hours on Friday, so it waits for Monday 9:00. Nothing happens on the weekend.
  clock('2027-01-01T15:30:00Z');f.age({domain:HOUR,ses:0,smtp:0});const id=await f.prospect('Moda Klinik','https://moda.example');assert.equal((await f.start(id,real)).nextDueAt,'2027-01-04T06:00:00.000Z');
  for(let time=at('2027-01-01T16:00:00Z');time<at('2027-01-04T06:00:00Z');time+=3*HOUR){clock(time);assert.equal(await f.work(real),0);}assert.deepEqual(f.checkers.calls,[]);
  // Monday: the checks, then the message. Publishing alone sends nothing.
  clock('2027-01-04T06:00:30Z');assert.equal(await f.problem(),'feedback');const safety=f.safety();
  assert.equal(await f.work(real),0);assert.deepEqual(f.checkers.calls,['domain','ses','smtp','feedback']);assert.equal(f.mails.length,1);assert.equal(await f.problem(),'feedback_waiting');
  let item=await f.view(id);assert.equal(item.wait,'sender_check');assert.equal(item.nextDueAt,'2027-01-04T06:01:30.000Z');
  // The notification arrives; a minute later the email goes, and nothing is checked or published twice.
  clock('2027-01-04T06:00:32Z');await f.notified();assert.equal(await f.problem(),null);
  clock('2027-01-04T06:01:40Z');assert.equal(await f.work(real),1);assert.equal(f.mails[1].to,'iletisim@moda.example');assert.equal(f.checkers.calls.length,4);
  assert.equal(f.safety(),safety,'campaign checks stay valid');assert.equal(f.row("SELECT actor_id FROM platform_audit WHERE operation='ses.feedback_check'").actor_id,f.a.userId);
  // A week later again: the outcome of last Monday says nothing any more.
  clock('2027-01-11T06:05:00Z');f.checkers.calls.length=0;f.due(id);assert.equal(await f.problem(),'feedback');assert.equal(await f.work(real),0);assert.deepEqual(f.checkers.calls,['domain','ses','smtp','feedback']);
  clock('2027-01-11T06:05:05Z');await f.notified();clock('2027-01-11T06:06:30Z');assert.equal(await f.work(real),2,'both follow-ups');
}));

test('sent on Friday, a new email approved on Monday: nobody presses a check or publishes in AWS, and it goes once the signed notification is back',run(async f=>{
  const real={anyTime:false},friday=at('2027-01-01T07:00:00Z');clock(friday);f.age({domain:0,ses:0,smtp:0,feedback:0});const first=await f.prospect('Gülüş Diş','https://gulus.example');await f.start(first,real);assert.equal(f.mails.length,1);
  // Somebody else approves, and may not manage connections (no role is like that today; the right is taken away here).
  const approver=await f.repo.addMember(f.a.userId,f.a.organizationId,f.a.projectId,{username:'sales-approver',password:'fixture-password-123',role:'admin'}),scope={...f.scope,subject:approver.userId},can=PlatformRepository.prototype.can;
  PlatformRepository.prototype.can=async function(subject,organization,project,permission){return !(subject===approver.userId&&permission==='connections.manage')&&await can.call(this,subject,organization,project,permission);};
  try{
    clock('2027-01-04T07:00:00Z');const id=await f.draft('Moda Klinik','https://moda.example');assert.equal(await f.problem(),'feedback');await assert.rejects(new SesProvider(f.db,scope,KEY).verify(1,async()=>PROOF),e=>e.status===403);
    const {item,sent:gone}=await f.approveNew(id,scope,real);assert.equal(gone,0);assert.equal(item.state,'active');assert.equal(item.sentSteps,0);assert.equal(item.wait,'sender_check','the panel says that the checks are renewed first');assert.equal(item.nextDueAt,'2027-01-04T07:01:00.000Z');
    f.set("UPDATE platform_prospect_outreach SET next_due_at='2027-01-20T06:00:00.000Z' WHERE prospect_id=?",first);
    // The worker renews what ran out and publishes the message; the email still waits.
    clock('2027-01-04T07:01:00Z');assert.equal(await f.work(real),0);assert.deepEqual(f.checkers.calls,['domain','ses','smtp','feedback']);assert.equal(f.mails.length,1);assert.equal(await f.problem(),'feedback_waiting');
    clock('2027-01-04T07:02:00Z');assert.equal(await f.work(real),0);assert.equal(f.mails.length,1,'not before the notification');
    await f.notified();clock('2027-01-04T07:03:00Z');assert.equal(await f.work(real),1);assert.equal(f.mails[1].to,'iletisim@moda.example');assert.equal(f.checkers.calls.length,4,'each check once');
    assert.deepEqual(plain(f.db.prepare("SELECT DISTINCT actor_id FROM platform_audit WHERE operation IN ('sender.domain_renewed','ses.renew','connection.renew','ses.feedback_check')").all()),[{actor_id:f.a.userId}],'as the person who set the sender up');
    assert.equal(f.row('SELECT approved_by FROM platform_prospect_outreach WHERE prospect_id=?',id).approved_by,approver.userId);
  }finally{PlatformRepository.prototype.can=can;}
}));

test('a new email can be approved whenever the checks only ran out; it goes when all of them are fresh',run(async f=>{
  const guide=async()=>plain(await jobGuide(f.db,f.scope)).jobs.find(job=>job.id==='sales_outreach').steps.find(step=>step.id==='sender').state,next=(()=>{const sites=[['Moda Klinik','https://moda.example'],['Zahn Berlin','https://zahn.example','Almanya'],['Gülüş Diş','https://gulus.example']];return ()=>f.draft(...sites.shift());})();
  // Fresh checks: sent within the approval, as before.
  let id=await next();assert.equal((await f.approveNew(id)).sent,1);
  // Only the SES and SMTP checks of the last hour ran out.
  f.age({ses:2*HOUR,smtp:2*HOUR});id=await next();assert.equal(await f.problem(),'stale');let {item,sent:gone}=await f.approveNew(id);assert.equal(gone,0);assert.equal(item.wait,'sender_check');
  clock(Date.now()+MINUTE);assert.equal(await f.work(),1);assert.deepEqual(f.checkers.calls,['ses','smtp']);
  // Today's automatic renewals are used up: approved as well, and it goes the next day without anybody pressing a check.
  f.checkers=checkersOf();f.age({ses:2*HOUR,smtp:2*HOUR});f.used('ses_verify',20-SENDER_CHECK_LIMITS.keepForPeople);id=await next();assert.equal(await f.problem(),'limit');assert.equal(await guide(),'done');
  ({item,sent:gone}=await f.approveNew(id));assert.equal(gone,0);assert.equal(item.state,'active');
  clock(Date.now()+HOUR);assert.equal(await f.work(),0);assert.equal((await f.view(id)).wait,'sender_not_ready');assert.deepEqual(f.checkers.calls,[]);
  clock('2026-12-31T07:00:00Z');f.age({feedback:HOUR});assert.equal(await f.work(),1);assert.deepEqual(f.checkers.calls,['domain','ses','smtp']);assert.equal(f.mails.length,3);
}));

test('a new email can be approved while a notification is awaited',run(async f=>{
  const id=await sent(f),other=await f.draft('Moda Klinik','https://moda.example');f.age({feedback:25*HOUR});f.due(id);assert.equal(await f.work(),0);assert.equal(await f.problem(),'feedback_waiting');
  const {item}=await f.approveNew(other);assert.equal(item.wait,'sender_check');await f.notified();clock(Date.now()+MINUTE);assert.equal(await f.work(),2);assert.deepEqual(f.checkers.calls,['feedback']);
}));

test('a key without sns:Publish stops nothing that works today: the panel names the permission, and publishing by hand still helps',run(async f=>{
  f.checkers.answers.feedback='denied';const id=await sent(f);
  // While notifications come in, the permission is never needed.
  f.old();f.due(id);assert.equal(await f.work(),1);assert.deepEqual(f.checkers.calls,['domain','ses','smtp']);
  f.checkers.calls.length=0;f.age({feedback:25*HOUR});f.due(id);assert.equal(await f.work(),0);assert.deepEqual(f.checkers.calls,['feedback']);assert.equal(await f.problem(),'feedback_denied');
  let item=await f.view(id);assert.equal(item.wait,'sender_not_ready');assert.equal(item.nextDueAt,iso(Date.now()+HOUR));
  const other=await f.draft('Moda Klinik','https://moda.example');await f.refused(other,'denied');
  for(const text of SENDER_PROBLEMS.feedback_denied){assert.ok(text.includes('sns:Publish'));assert.ok(text.includes(FEEDBACK_CHECK_MESSAGE));}
  // Not again within the hour, whatever else is due; then once an hour.
  clock(Date.now()+30*MINUTE);f.due(id);assert.equal(await f.work(),0);assert.deepEqual(f.checkers.calls,['feedback']);
  clock(Date.now()+30*MINUTE);await f.refused(other,'denied an hour ago');f.due(id);assert.equal(await f.work(),0);assert.equal(f.checkers.calls.filter(name=>name==='feedback').length,2);
  // A person publishes it by hand.
  clock(Date.now()+10*MINUTE);await f.notified();assert.equal(await f.problem(),null);f.due(id);assert.equal(await f.work(),1);assert.equal(f.checkers.calls.filter(name=>name==='feedback').length,2);
  // The permission is added in AWS, nothing is saved in Ryzevo: the next try works.
  clock(Date.now()+2*DAY);f.again(id);assert.equal(await f.work(),0);assert.equal(await f.problem(),'feedback_denied');
  clock(Date.now()+HOUR);f.checkers.answers.feedback='sent';assert.equal(await f.work(),0);assert.equal(await f.problem(),'feedback_waiting');await f.notified();clock(Date.now()+MINUTE);assert.equal(await f.work(),1);
}));

test('the check message is published only when nothing else is in the way, and never in a loop',run(async f=>{
  const id=await sent(f),count=()=>f.checkers.calls.filter(name=>name==='feedback').length;
  // Another check fails: nothing is published.
  f.old();f.age({feedback:25*HOUR});f.checkers.answers.ses={...PROOF,dkim:false};f.due(id);assert.equal(await f.work(),0);assert.equal(count(),0);assert.equal(await f.problem(),'ses_dkim');
  // Published, but nothing comes back: looked at every minute without publishing again, then said on the panel.
  f.checkers=checkersOf();f.age({domain:0,ses:0,smtp:0});f.due(id);assert.equal(await f.work(),0);assert.deepEqual(f.checkers.calls,['feedback']);
  for(let i=0;i<SENDER_CHECK_LIMITS.feedbackMinutes-1;i++){clock(Date.now()+MINUTE);assert.equal(await f.work(),0);assert.equal((await f.view(id)).wait,'sender_check');}assert.deepEqual(f.checkers.calls,['feedback']);
  clock(Date.now()+MINUTE);assert.equal(await f.work(),0);assert.equal(await f.problem(),'feedback_lost');assert.equal((await f.view(id)).wait,'sender_not_ready');assert.equal(count(),1);
  clock(Date.now()+HOUR);assert.equal(await f.work(),0);assert.equal(count(),2,'an hour later once more');assert.equal(await f.problem(),'feedback_waiting');
  // AWS does not answer, or the call breaks off.
  for(const answer of ['failed',new Error('broken')]){f.checkers=checkersOf();f.checkers.answers.feedback=answer;clock(Date.now()+2*HOUR);f.age({domain:0,ses:0,smtp:0});f.due(id);assert.equal(await f.work(),0);assert.equal(count(),1);assert.equal(await f.problem(),'feedback_unavailable');}
  assert.equal(f.mails.length,1);
}));

test('a DNS value that was found once stays valid while the checks find it; one that is gone stops the email',run(async f=>{
  const id=await sent(f),value=()=>f.row('SELECT challenge_hash h,challenge_expires_at e,verified_at v FROM platform_email_sender'),hash=value().h,record=async()=>plain(await f.senders.get()).dnsRecord;
  const go=async()=>{f.again(id);f.age({ses:2*HOUR,smtp:2*HOUR,feedback:HOUR});f.checkers.calls.length=0;return await f.work();};
  assert.equal((await record()).expiresAt,null,'no date on the panel once it was found');
  // Three weeks with a check now and then, and a long break: the same value.
  for(const days of [6,2,13]){clock(Date.now()+days*DAY);assert.equal(await f.problem(),'feedback');assert.equal(await go(),1,`${days} days later`);assert.ok(f.checkers.calls.includes('domain'));}
  assert.equal(value().h,hash);
  // A person's check works too.
  clock(Date.now()+8*DAY);await f.senders.verify((await f.senders.get()).readiness.revision,async()=>({verified:true,error:''}));assert.equal((await f.senders.get()).readiness.ownership,'verified');
  // Gone from DNS: the email stops, and the value has 7 days to come back.
  clock(Date.now()+2*DAY);f.checkers.answers.domain={verified:false,error:'not_found'};assert.equal(await go(),0);assert.equal(await f.problem(),'domain_missing');const until=iso(Date.now()+7*DAY);assert.equal(value().e,until);assert.equal((await record()).expiresAt,until);
  clock(Date.now()+DAY);assert.equal(await go(),0);assert.equal(value().e,until,'the week does not start again');
  clock(Date.now()+DAY);f.checkers.answers.domain={verified:true,error:''};assert.equal(await go(),1);assert.equal(value().h,hash);
  // Gone for a week: nothing is looked up any more, a person needs a new value.
  clock(Date.now()+2*DAY);f.checkers.answers.domain={verified:false,error:'not_found'};assert.equal(await go(),0);clock(Date.now()+7*DAY);f.checkers.answers.domain={verified:true,error:''};
  assert.equal(await go(),0);assert.deepEqual(f.checkers.calls,[]);assert.equal(await f.problem(),'domain_expired');await assert.rejects(async()=>f.senders.verify((await f.senders.get()).readiness.revision,async()=>({verified:true,error:''})),e=>e.status===409);
  // A new value that was never found has its 7 days, as before.
  await f.senders.renew((await f.senders.get()).readiness.revision);assert.notEqual(value().h,hash);assert.equal(value().e,iso(Date.now()+7*DAY));clock(Date.now()+7*DAY);
  await assert.rejects(async()=>f.senders.verify((await f.senders.get()).readiness.revision,async()=>({verified:true,error:''})),e=>e.status===409);
}));

test('the check message is one signed request to the project\'s own topic; only AWS\'s error code is read',async()=>{
  const input={region:'eu-west-1',topicArn:'arn:aws:sns:eu-west-1:123456789012:ryzevo-sales-qa',accessKeyId:'AKIAIOSFODNN7EXAMPLE',secretAccessKey:'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'};
  // The example key of AWS's own documentation; the signature is the one the AWS SDK makes for the same request.
  const request=snsRequest(input,new Date('2027-01-04T06:05:00Z'));assert.equal(request.url,'https://sns.eu-west-1.amazonaws.com/');assert.match(request.headers.authorization,/Signature=a2f117255a32f0c6745e9521cac79c554f916f22ba6240e253e5044e0b754f5b$/);
  const body=new URLSearchParams(request.body);assert.equal(body.get('Action'),'Publish');assert.equal(body.get('TopicArn'),input.topicArn);assert.equal(body.get('Message'),FEEDBACK_CHECK_MESSAGE);
  assert.throws(()=>snsRequest({...input,region:'us-east-1'}));assert.throws(()=>snsRequest({...input,region:'x.example/'}));
  const saved=global.fetch,warn=console.warn,calls=[],logs=[];console.warn=(...parts)=>logs.push(parts.join(' '));
  const answer=(status,text='')=>{global.fetch=async(url,init)=>{calls.push([url,init]);if(status===0)throw new Error('offline');return new Response(text,{status});};},error=code=>`<ErrorResponse><Error><Type>Sender</Type><Code>${code}</Code><Message>User: arn:aws:iam::123456789012:user/private is not authorized</Message></Error></ErrorResponse>`;
  try{
    for(const [status,text,result] of [[200,'<PublishResponse/>','sent'],[403,error('AuthorizationError'),'denied'],[403,error('InvalidClientTokenId'),'failed'],[404,error('NotFound'),'failed'],[500,'','failed'],[0,'','failed']]){answer(status,text);assert.equal(await publishFeedbackCheck(input),result,`${status} ${result}`);}
  }finally{global.fetch=saved;console.warn=warn;}
  assert.equal(calls.length,6,'one attempt each');assert.ok(calls.every(([url,init])=>url==='https://sns.eu-west-1.amazonaws.com/'&&init.method==='POST'&&init.redirect==='error'));
  assert.equal(logs.length,4);assert.ok(!logs.join().match(/private|wJalr|AKIA|123456789012/));
});

test('a first email abroad waits for the opening there and renews only what ran out',run(async f=>{
  const id=await f.prospect('Zahn Berlin','https://zahn.example','Almanya'),item=await f.start(id,{anyTime:false});assert.equal(item.nextDueAt,'2026-12-30T08:00:00.000Z');assert.equal(f.mails.length,0);
  clock('2026-12-30T07:59:00Z');assert.equal(await f.work({anyTime:false}),0);assert.deepEqual(f.checkers.calls,[],'nothing is due yet');
  clock('2026-12-30T08:00:30Z');assert.equal(await f.work({anyTime:false}),1);assert.deepEqual(f.checkers.calls,['ses','smtp'],'the domain check is good for a day');
  assert.equal(f.mails[0].to,'info@zahn.example');
}));

test('a check that fails still stops the email, the panel says which one, and it is tried again only after an hour',run(async f=>{
  const id=await sent(f),other=await f.draft('Moda Klinik','https://moda.example');
  const cases=[
    ['domain',{verified:false,error:'not_found'},'domain_missing',['domain']],['domain',{verified:false,error:'unavailable'},'domain_unavailable',['domain']],['domain',{verified:false,error:'too_large'},'domain_unavailable',['domain']],
    ['ses',{...PROOF,identity:false},'ses_identity',['domain','ses']],['ses',{...PROOF,dkim:false},'ses_dkim',['domain','ses']],['ses',{...PROOF,account:false},'ses_account',['domain','ses']],
    ['ses',{...PROOF,events:false},'ses_events',['domain','ses']],['ses',{...PROOF,mailFrom:'not_verified'},'ses_mail_from',['domain','ses']],['ses',new Error('denied'),'ses_unavailable',['domain','ses']],
    ['smtp',{status:'failed',message:'fixture'},'smtp_failed',['domain','ses','smtp']],
  ];
  for(const [name,answer,problem,calls] of cases){
    f.checkers=checkersOf();f.old();f.due(id);f.set('UPDATE platform_email_sender SET challenge_expires_at=?',iso(Date.now()+7*DAY));f.used('ses_verify',0);f.used('email_domain_check',0);const good=f.checkers.answers[name],safety=f.safety();f.checkers.answers[name]=answer;
    assert.equal(await f.work(),0,problem);assert.deepEqual(f.checkers.calls,calls,`${problem}: stops at the first failure`);assert.equal(await f.problem(),problem);
    let item=await f.view(id);assert.equal(item.wait,'sender_not_ready');assert.equal(item.nextDueAt,iso(Date.now()+HOUR));
    if(name!=='smtp')assert.ok(f.safety()>safety,`${problem}: a new result makes campaign checks run again`);
    // Due again within the hour (another email of the project, say): no new lookup.
    f.due(id);assert.equal(await f.work(),0);assert.deepEqual(f.checkers.calls,calls);await f.refused(other,problem);
    // An hour later it is tried again, and still fails without changing anything else. Nobody can approve on it meanwhile.
    clock(Date.now()+HOUR);await f.refused(other,`${problem} an hour later`);f.checkers.calls.length=0;const failed=f.safety();f.due(id);assert.equal(await f.work(),0);assert.ok(f.checkers.calls.includes(name),problem);assert.equal(f.safety(),failed);
    // Repaired: the next hourly try sends nothing by itself here (the row is put back), but the sender is ready again.
    clock(Date.now()+HOUR);f.checkers.answers[name]=good;assert.equal(await renewSenderChecks(f.db,f.scope,KEY,f.checkers),'ready',problem);assert.equal(await f.problem(),null);
    clock(Date.now()+DAY);f.age({feedback:HOUR});
  }
  assert.equal(f.mails.length,1);f.checkers=checkersOf();f.old();f.due(id);assert.equal(await f.work(),1);assert.equal(f.mails.length,2);
}));

test('what only a person can settle is never looked up again, and the panel names it',run(async f=>{
  const id=await sent(f),draft=await f.draft('Moda Klinik','https://moda.example'),other=f.b.userId;
  const cases=[
    ['feedback_first',()=>f.set('UPDATE platform_email_ses SET feedback_observed_at=NULL')],
    ['domain_expired',()=>f.set('UPDATE platform_email_sender SET verified_at=NULL,challenge_expires_at=?',iso(Date.now()-MINUTE))],
    ['domain_expired',()=>f.set("UPDATE platform_email_sender SET verified_at=NULL,challenge_hash=''")],
    ['domain_first',()=>f.set('UPDATE platform_email_sender SET verified_at=NULL,checked_at=NULL')],
    ['ses_first',()=>f.set('UPDATE platform_email_ses SET checked_at=NULL,proof_json=NULL')],
    ['smtp_first',()=>f.set('DELETE FROM platform_connection_checks')],
    ['manager',()=>f.set('UPDATE platform_email_sender SET manager_id=?',other)],
    ['manager',()=>f.set('UPDATE platform_email_ses SET manager_id=?',other)],
    ['ses_changed',()=>f.set("UPDATE platform_email_ses SET binding_revision='older'")],
    ['no_ses',()=>f.set('DELETE FROM platform_email_ses')],
    ['connection_changed',()=>f.set("UPDATE platform_email_sender SET connection_revision='older'")],
    ['connection_off',()=>f.set('UPDATE platform_connections SET active=0')],
    ['no_sender',()=>f.set('DELETE FROM platform_email_sender')],
  ];
  const tables=['platform_email_sender','platform_email_ses','platform_connection_checks'],kept=tables.map(table=>f.row(`SELECT * FROM ${table}`));
  for(const [problem,change] of cases){
    f.old();f.due(id);change();
    assert.equal(await f.problem(),problem);assert.equal(await f.work(),0,problem);assert.deepEqual(f.checkers.calls,[],problem);
    const item=await f.view(id);assert.equal(item.wait,'sender_not_ready');assert.equal(item.nextDueAt,iso(Date.now()+HOUR));await f.refused(draft,problem);
    f.set('UPDATE platform_connections SET active=1');tables.forEach((table,i)=>{f.set(`DELETE FROM ${table}`);f.set(`INSERT INTO ${table}(${Object.keys(kept[i]).join(',')}) VALUES(${Object.keys(kept[i]).map(()=>'?').join(',')})`,...Object.values(kept[i]));});
  }
  f.old();process.env.PLATFORM_EMAIL_PILOT_SEND_ENABLED='0';assert.equal(await f.problem(),'switch_off');f.due(id);assert.equal(await f.work(),0);
  process.env.PLATFORM_EMAIL_PILOT_SEND_ENABLED='1';process.env.PLATFORM_PUBLIC_ORIGIN='';f.due(id);assert.equal(await f.work(),0);assert.equal((await f.view(id)).wait,'no_origin');process.env.PLATFORM_PUBLIC_ORIGIN='https://ryzevo.example';
  assert.deepEqual(f.checkers.calls,[]);assert.equal(f.mails.length,1);
  for(const [code,text] of Object.entries(SENDER_PROBLEMS)){assert.equal(text.length,2,code);assert.ok(text[0].length>20&&text[1].length>20&&text[0]!==text[1],code);}
}));

test('nothing is renewed without an approved email that could go now',run(async f=>{
  const id=await sent(f),draft=await f.prospect('Moda Klinik','https://moda.example');await f.sales().draft({id:draft,mode:'template'});
  f.old();assert.equal(await f.work(),0);assert.deepEqual(f.checkers.calls,[],'a draft and a follow-up of a later day');
  const quiet=async(wait,deps)=>{assert.equal(await f.work(deps),0);assert.deepEqual(f.checkers.calls,[],wait);if(wait)assert.equal((await f.view(id)).wait,wait);};
  f.due(id);clock('2026-12-30T19:00:00Z');f.old();await quiet('window',{anyTime:false});
  await f.sales().saveSettings({fromName:'Alpha',signature:'',calendarUrl:'',followUpDays:[3,7]});
  f.due(id);f.set("UPDATE platform_outreach_settings SET paused_reason='bounces',paused_at=?",iso(Date.now()));await quiet('paused');f.set('UPDATE platform_outreach_settings SET paused_reason=NULL,paused_at=NULL');
  // Today's limit is reached (one email a day here instead of ten).
  const start=OUTREACH_LIMITS.startPerDay;OUTREACH_LIMITS.startPerDay=1;try{f.due(id);await quiet('daily_limit');}finally{OUTREACH_LIMITS.startPerDay=start;}
  process.env.PLATFORM_PROSPECT_EMAIL_ENABLED='0';f.due(id);await quiet('switch_off');process.env.PLATFORM_PROSPECT_EMAIL_ENABLED='1';
  // The address left the company's card: the sequence stops, without a lookup.
  f.set('UPDATE platform_prospect_outreach SET contact_id=? WHERE prospect_id=?','gone',id);f.due(id);await quiet(null);assert.equal((await f.view(id)).stopReason,'removed');
}));

test('an email that İYS holds back renews nothing',run(async f=>{
  await f.connectIys();const id=await sent(f);f.old();f.due(id);
  f.set('UPDATE platform_iys_settings SET merchant_exemption=0');assert.equal(await f.work({iys:async()=>{throw new Error('not asked');}}),0);
  assert.equal((await f.view(id)).wait,'iys');assert.deepEqual(f.checkers.calls,[]);
},withSalesAndIys));

test('the daily limits hold, and part of them stays for a person',run(async f=>{
  const id=await sent(f),kept=20-SENDER_CHECK_LIMITS.keepForPeople;
  for(const resource of ['ses_verify','email_domain_check']){
    f.old();f.used(resource,kept);f.due(id);assert.equal(await f.work(),0);assert.deepEqual(f.checkers.calls,[],resource);assert.equal(await f.problem(),'limit');assert.equal((await f.view(id)).wait,'sender_not_ready');f.used(resource,0);
  }
  // A person still can: the buttons count up to the full limit.
  f.used('ses_verify',kept);const ses=new SesProvider(f.db,f.scope,KEY),revision=(await ses.state()).revision;
  await assert.rejects(ses.verify(revision,async()=>PROOF,true),e=>e.status===429);for(let i=kept;i<20;i++)await ses.verify(revision,async()=>PROOF);await assert.rejects(ses.verify(revision,async()=>PROOF),e=>e.status===429);
  f.used('email_domain_check',kept);const domain=async background=>await f.senders.verify((await f.senders.get()).readiness.revision,async()=>({verified:true,error:''}),background);
  await assert.rejects(domain(true),e=>e.status===429);await domain(false);
}));

test('two workers at the same time: one renews, the other email waits a minute, each check runs once',run(async f=>{
  const first=await sent(f),second=await f.prospect('Moda Klinik','https://moda.example');await f.start(second);assert.equal(f.mails.length,2);
  f.old();f.due(first);f.due(second);let open;const gate=new Promise(done=>{open=done;});let reached;const checking=new Promise(done=>{reached=done;});
  f.checkers.before=async name=>{if(name==='ses'){reached();await gate;}};
  const one=f.work({});await checking;
  assert.equal(await f.work(),0);const waiting=[await f.view(first),await f.view(second)].filter(item=>item.wait==='sender_check');assert.equal(waiting.length,1);assert.equal(waiting[0].nextDueAt,iso(Date.now()+MINUTE));
  open();assert.equal(await one,1);assert.deepEqual(f.checkers.calls,['domain','ses','smtp']);assert.equal(f.mails.length,3);
  clock(Date.now()+MINUTE);assert.equal(await f.work(),1);assert.equal(f.mails.length,4);assert.deepEqual(f.checkers.calls,['domain','ses','smtp']);
  // Both at the very same moment.
  f.checkers=checkersOf();f.old();f.due(first);f.due(second);const both=await Promise.all([f.work(),f.work()]);assert.deepEqual([...f.checkers.calls].sort(),['domain','ses','smtp']);assert.ok(both[0]+both[1]>=1);assert.equal(f.mails.length,4+both[0]+both[1]);
  // The check message too is published once.
  f.checkers=checkersOf();f.age({domain:0,ses:0,smtp:0,feedback:25*HOUR});clock(Date.now()+MINUTE);f.again(first);f.due(second);assert.deepEqual(await Promise.all([f.work(),f.work()]),[0,0]);assert.deepEqual(f.checkers.calls,['feedback']);
  await f.notified();clock(Date.now()+MINUTE);assert.equal(await f.work(),2);assert.deepEqual(f.checkers.calls,['feedback']);
}));

test('one worker call renews one project, a crash frees the claim after ten minutes, and changed settings are not tried in a loop',run(async f=>{
  const id=await sent(f);f.old();f.due(id);
  assert.equal(await f.sales(f.scope,{checkers:f.checkers,renewals:{left:0}}).deliver((await f.view(id)).id),'waiting');assert.equal((await f.view(id)).wait,'sender_check');assert.deepEqual(f.checkers.calls,[]);
  // The settings are saved again while SES answers: the result is thrown away and the email waits.
  f.checkers.before=async name=>{if(name==='ses')f.set('UPDATE platform_email_ses SET revision=revision+1');};
  f.due(id);assert.equal(await f.work(),0);assert.equal((await f.view(id)).wait,'sender_check');assert.deepEqual(f.checkers.calls,['domain','ses']);
  f.checkers.before=async()=>{};clock(Date.now()+MINUTE);assert.equal(await f.work(),0);assert.deepEqual(f.checkers.calls,['domain','ses'],'the claim is still held');assert.equal((await f.view(id)).wait,'sender_check');
  clock(Date.now()+SENDER_CHECK_LIMITS.leaseMinutes*MINUTE);assert.equal(await f.work(),1);assert.deepEqual(f.checkers.calls,['domain','ses','ses','smtp']);assert.equal(f.mails.length,2);
}));

test('a renewal keeps campaign reviews and their checks; a check by hand and a new result do not',run(async f=>{
  const id=await sent(f);await f.approve();const review=async()=>{const value=await f.reviews.get(f.campaign.id);return {approval:value.approval,audience:value.checks.find(item=>item.code==='audience').state};};
  assert.deepEqual(await review(),{approval:'approved',audience:'pass'});
  f.old();f.due(id);assert.equal(await f.work(),1);assert.deepEqual(f.checkers.calls,['domain','ses','smtp']);assert.deepEqual(await review(),{approval:'approved',audience:'pass'});
  const ses=new SesProvider(f.db,f.scope,KEY);await ses.verify((await ses.state()).revision,async()=>PROOF);assert.deepEqual(await review(),{approval:'approved',audience:'blocked'},'by hand, as before');
  const check=async()=>{await f.reviews.check(f.campaign.id,(await f.reviews.get(f.campaign.id)).digest);assert.equal((await review()).audience,'pass');};await check();
  f.age({ses:2*HOUR});f.checkers.answers.ses={...PROOF,dkim:false};f.due(id);assert.equal(await f.work(),0);assert.deepEqual(await review(),{approval:'approved',audience:'blocked'},'DKIM is off now: checked again before a campaign');
}));

test('managed sending keeps its own checks: the own sender is neither looked at nor renewed',run(async f=>{
  const saved=Object.fromEntries(['PLATFORM_MANAGED_SENDING_ENABLED','PLATFORM_MANAGED_PRICE_USD'].map(key=>[key,process.env[key]]));process.env.PLATFORM_MANAGED_SENDING_ENABLED='1';process.env.PLATFORM_MANAGED_PRICE_USD='0.04';
  try{
    const id=await sent(f),out=[],provider={id:'test',send:async(mail,before)=>{if(!await before())return {state:'blocked',providerMessageId:null};out.push(mail);return {state:'accepted',providerMessageId:`m-${out.length}`};},checkDomain:async()=>({verified:true,detail:'ok'})};
    const operator=new ManagedOperator(f.db,'legacy-admin',provider),project={organizationId:f.a.organizationId,projectId:f.a.projectId};
    await operator.savePilot({...project,companyName:'Alpha Yazılım A.Ş.',dailyCap:20,verified:true});await operator.addDomain({domain:'alpha-mail.example',fromLocal:'ayse',fromName:'Ayşe · Alpha',registrant:'customer',renewsOn:'2027-11-27'});
    const domainId=plain(await operator.read()).domains[0].id;await operator.assignDomain({...project,domainId});await operator.grant({...project,amount:3,note:'pilot'});
    f.old();const readiness=async()=>plain(await f.sales(f.scope,{managed:provider}).readiness()),other=await f.draft('Moda Klinik','https://moda.example');
    await assert.rejects(f.approveNew(other,f.scope,{managed:provider}),e=>e.status===409&&/^Yönetimli gönderim hazır değil/.test(e.message));
    // Its domain is not checked yet: said at once, even outside business hours, as before.
    clock('2026-12-30T19:00:00Z');f.due(id);assert.equal((await readiness()).sender,null);assert.equal(await f.work({managed:provider,anyTime:false}),0);assert.equal((await f.view(id)).wait,'sender_not_ready');
    await operator.checkDomain({domainId});const customer=new ManagedSending(f.db,f.scope,KEY,provider);await customer.approve({domainId,accepted:true,version:plain(await customer.read()).terms.version});await f.sales(f.scope,{managed:provider}).resume({acknowledged:true});clock('2026-12-31T08:00:00Z');f.due(id);assert.equal(await f.work({managed:provider}),1);assert.equal(out.length,1);assert.equal(f.mails.length,1);assert.deepEqual(f.checkers.calls,[]);
    // Approved and sent at once, although the own sender's checks are old.
    assert.equal((await f.approveNew(other,f.scope,{managed:provider})).item.sentSteps,1);assert.equal(out.length,2);assert.equal(f.mails.length,1);assert.deepEqual(f.checkers.calls,[]);
  }finally{for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
}));
