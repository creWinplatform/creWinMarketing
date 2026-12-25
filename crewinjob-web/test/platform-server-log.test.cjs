const test=require('node:test'),assert=require('node:assert/strict');
const {load}=require('./platform-loader.cjs');
const {logUnexpected}=load('server-log.ts'),{MarketingStoreError}=load('errors.ts');
const capture=fn=>{const lines=[],original=console.error;console.error=(...args)=>lines.push(args);try{fn();}finally{console.error=original;}return lines;};

test('unexpected route errors are logged with their kind and code frames, expected ones are not',()=>{
  assert.equal(capture(()=>logUnexpected('api/x',new MarketingStoreError('Geçersiz istek.',400))).length,0,'a validation answer is not a fault');
  const error=Object.assign(new Error('Conversion failed when converting the nvarchar value \'true\' to data type int.'),{name:'RequestError',number:245});
  const [line]=capture(()=>logUnexpected('api/platform/coach',error));
  assert.equal(line[0],'platform_unexpected_error');
  const record=JSON.parse(line[1]);
  assert.equal(record.where,'api/platform/coach');assert.equal(record.name,'RequestError');assert.equal(record.code,'245');
  assert.match(record.message,/nvarchar value 'true'/);assert.ok(record.frames.length>0&&record.frames.every(frame=>frame.startsWith('at ')));
  const long=JSON.parse(capture(()=>logUnexpected('api/y',new Error('x'.repeat(5000))))[0][1]);assert.equal(long.message.length,300);
  assert.equal(JSON.parse(capture(()=>logUnexpected('api/z','plain text'))[0][1]).message,'plain text');
});

test('a failed AI step reaches the log with its reason, key-like values masked; the reader keeps the short message',require('./coach-fixture.cjs').coachRun(async f=>{
  const {runCoachAi,parseCoachJson}=load('coach-ai.ts');
  // What a route does with a failed step: the message to the reader, the rest to logUnexpected.
  const step=async(generator,commit=value=>value)=>{try{await runCoachAi(f.db,f.scope,generator,'prompt',parseCoachJson,commit);}catch(error){return {reader:error.message,status:error.status,log:capture(()=>logUnexpected('api/platform/coach/content',error)).map(line=>JSON.parse(line[1]))};}};
  const key='AIza'+'x'.repeat(35),provider=await step(async()=>{throw Object.assign(new Error(`[429] quota https://example.com/v1?key=${key} ${key}`),{name:'GoogleGenerativeAIFetchError'});});
  assert.match(provider.reader,/^AI önerisi hazırlanamadı/);assert.equal(provider.status,502);assert.equal(provider.log.length,1);
  assert.deepEqual([provider.log[0].where,provider.log[0].name],['api/platform/coach/content','GoogleGenerativeAIFetchError']);assert.match(provider.log[0].message,/429/);assert.doesNotMatch(provider.log[0].message,/xxxx/);
  const unusable=await step(async()=>'Here is your plan!');
  assert.match(unusable.reader,/^AI yanıtı okunamadı/);assert.deepEqual([unusable.log[0].name,unusable.log[0].message],['AiAnswerRefused',unusable.reader]);
  // A conflict after a usable answer is the user's own answer, not a fault of the AI step.
  const conflict=await step(async()=>'{"ok":true}',()=>{throw new MarketingStoreError('Plan başka bir sekmede değişti.',409);});
  assert.deepEqual([conflict.reader,conflict.status,conflict.log.length],['Plan başka bir sekmede değişti.',409,0]);
}));

const {openPlatformDatabase}=load('database.ts'),{errorEventSink,recordErrorEvent,readErrorEvents,dismissErrorEvent,maskMessage,errorFingerprint}=load('error-events.ts'),{setErrorSink}=load('server-log.ts');
const settle=()=>new Promise(resolve=>setTimeout(resolve,20));

test('the operator error list groups the same fault, masks personal data and folds bursts',async()=>{
  const db=openPlatformDatabase(':memory:');let clock=Date.parse('2026-12-11T10:00:00Z');
  try{
    assert.equal(maskMessage('Duplicate key (ayse.kaya@klinik.com.tr) phone +90 532 123 45 67 at https://ryzevo.com/x?token=abc'),'Duplicate key ([e-posta]) phone [numara] at https://ryzevo.com/x');
    assert.equal(errorFingerprint({where:'api/a',name:'RequestError',code:'245',message:'row 12 failed'}),errorFingerprint({where:'api/a',name:'RequestError',code:'245',message:'row 99 failed'}),'numbers do not split a group');
    setErrorSink(errorEventSink(db,()=>clock));
    const fault=()=>Object.assign(new Error(`Conversion failed for user ali@example.org row ${Math.round(clock/1000)}`),{name:'RequestError',number:245});
    const quiet=fn=>{const original=console.error;console.error=()=>{};try{fn();}finally{console.error=original;}};
    quiet(()=>logUnexpected('api/platform/coach',fault()));await settle();
    quiet(()=>{logUnexpected('api/platform/coach',fault());logUnexpected('api/platform/coach',fault());});await settle(); // inside the quiet window: counted, not written
    let view=await readErrorEvents(db);assert.equal(view.total,1);assert.equal(view.events[0].occurrences,1);
    clock+=6000;quiet(()=>logUnexpected('api/platform/coach',fault()));await settle();
    view=await readErrorEvents(db);assert.equal(view.events[0].occurrences,4,'the folded burst is added on the next write');
    assert.equal(view.events[0].source,'api/platform/coach');assert.equal(view.events[0].code,'245');assert.match(view.events[0].message,/\[e-posta\]/);assert.ok(!view.events[0].message.includes('ali@'));
    quiet(()=>logUnexpected('api/x',new MarketingStoreError('Geçersiz istek.',400)));quiet(()=>logUnexpected('job-guide:ads',new TypeError('boom')));await settle();
    view=await readErrorEvents(db);assert.equal(view.total,2,'expected answers are not listed');assert.equal(view.events[0].source,'job-guide:ads');
    assert.equal(await dismissErrorEvent(db,'drop table'),false);assert.equal(await dismissErrorEvent(db,view.events[0].fingerprint),true);assert.equal((await readErrorEvents(db)).total,1);
    // Old rows go after 30 days when the hourly prune runs.
    await recordErrorEvent(db,'a'.repeat(64),{where:'api/old',name:'Error',code:null,message:'old',frames:[]},1,'2026-10-01T00:00:00.000Z',false);
    await recordErrorEvent(db,'b'.repeat(64),{where:'api/new',name:'Error',code:null,message:'new',frames:[]},1,'2026-12-11T12:00:00.000Z',true);
    assert.deepEqual((await readErrorEvents(db)).events.map(item=>item.source).sort(),['api/new','api/platform/coach']);
    assert.equal(await dismissErrorEvent(db,'all'),true);assert.equal((await readErrorEvents(db)).total,0);
  }finally{setErrorSink(undefined);db.close();}
});

test('operator error email: new kinds right away, repeats after 20 more, at most every 30 minutes, masked text only', async () => {
  const { recordErrorEvent } = load('error-events.ts'), { deliverErrorAlert, errorAlertConfiguration } = load('error-alerts.ts');
  const db = openPlatformDatabase(':memory:');
  try {
    const CONFIG = { to: 'ops@ryzevo.example', origin: 'https://ryzevo.example', region: 'eu-central-1', from: 'alerts@ryzevo.example', accessKeyId: 'AKIAFIXTUREONLY00000', secretAccessKey: 'x'.repeat(40), revision: 'fixture' };
    const saved = process.env.PLATFORM_OPERATOR_ALERT_EMAIL; delete process.env.PLATFORM_OPERATOR_ALERT_EMAIL;
    try { assert.equal(errorAlertConfiguration(), null, 'off without an address'); } finally { if (saved !== undefined) process.env.PLATFORM_OPERATOR_ALERT_EMAIL = saved; }
    const sent = [], deliver = async mail => { sent.push(mail); };
    let now = Date.parse('2026-12-14T09:00:00Z');
    const at = offset => new Date(now + offset).toISOString(), event = (where, message) => ({ where, name: 'ConnectionError', code: 'ETIMEOUT', message, frames: ['at x (a.ts:1:1)'] });
    assert.equal(await deliverErrorAlert(db, deliver, CONFIG, now), 0, 'nothing listed');
    await recordErrorEvent(db, 'a'.repeat(64), event('api/platform/compass', 'Failed to connect to [e-posta] in 15000ms'), 1, at(0), false);
    assert.equal(await deliverErrorAlert(db, deliver, CONFIG, now), 1);
    assert.equal(sent[0].to, 'ops@ryzevo.example'); assert.match(sent[0].subject, /1 yeni hata · api\/platform\/compass/);
    assert.match(sent[0].text, /ConnectionError · ETIMEOUT · 1 kez \(yeni\)/); assert.match(sent[0].text, /https:\/\/ryzevo\.example\/\?tab=project&settings=operations/);
    await recordErrorEvent(db, 'a'.repeat(64), event('api/platform/compass', 'Failed'), 5, at(60000), false);
    await recordErrorEvent(db, 'b'.repeat(64), event('api/platform/ads', 'Other'), 1, at(60000), false);
    assert.equal(await deliverErrorAlert(db, deliver, CONFIG, now + 10 * 60000), 0, 'not within 30 minutes');
    now += 31 * 60000;
    assert.equal(await deliverErrorAlert(db, deliver, CONFIG, now), 1, 'only the new kind; 5 repeats are not enough');
    assert.match(sent[1].subject, /api\/platform\/ads/);
    await recordErrorEvent(db, 'a'.repeat(64), event('api/platform/compass', 'Failed'), 20, at(0), false);
    now += 31 * 60000;
    assert.equal(await deliverErrorAlert(db, deliver, CONFIG, now), 1); assert.match(sent[2].subject, /1 tekrarlayan hata/); assert.match(sent[2].text, /26 kez \(son e-postadan beri 25\)/);
    now += 31 * 60000; assert.equal(await deliverErrorAlert(db, deliver, CONFIG, now), 0, 'nothing new');
    // A provider failure is not retried; the rows stay marked.
    await recordErrorEvent(db, 'c'.repeat(64), event('api/platform/coach', 'x'), 1, new Date(now).toISOString(), false);
    assert.equal(await deliverErrorAlert(db, async () => { throw new Error('ses down'); }, CONFIG, now), 0);
    now += 31 * 60000; assert.equal(await deliverErrorAlert(db, deliver, CONFIG, now), 0, 'not sent again');
    // At most 12 emails a day.
    for (let i = 0; i < 12; i++) { now += 31 * 60000; await recordErrorEvent(db, (i.toString(16) + 'd').padStart(64, 'e'), event(`api/x${i}`, 'y'), 1, new Date(now).toISOString(), false); await deliverErrorAlert(db, deliver, CONFIG, now); }
    assert.ok(sent.length <= 3 + 12 && db.prepare('SELECT COUNT(DISTINCT notified_at) n FROM platform_error_events WHERE notified_at>=?').get(new Date(now - 86400000).toISOString()).n <= 12);
  } finally { db.close?.(); }
});

test('version card: the code schema equals the last migration; commit and build time come from the build', async () => {
  const { versionSnapshot, PLATFORM_SCHEMA_VERSION } = load('build-info.ts');
  const db = openPlatformDatabase(':memory:');
  try {
    const saved = { commit: process.env.RYZEVO_BUILD_COMMIT, time: process.env.RYZEVO_BUILD_TIME };
    try {
      process.env.RYZEVO_BUILD_COMMIT = 'c82d0f5a1b2c'; process.env.RYZEVO_BUILD_TIME = '2026-12-14T18:30:00.000Z';
      let view = await versionSnapshot(db);
      assert.equal(view.schema.database, PLATFORM_SCHEMA_VERSION, 'bump PLATFORM_SCHEMA_VERSION with every new migration');
      assert.equal(view.commit, 'c82d0f5a1b2c'); assert.equal(view.builtAt, '2026-12-14T18:30:00.000Z'); assert.ok(Date.parse(view.startedAt) <= Date.now()); assert.match(view.node, /^v\d+/); assert.equal(view.worker, null, 'no worker round yet');
      db.prepare("INSERT INTO platform_worker_observations(component,run_id,first_observed_at,started_at,outcome,last_success_at,consecutive_failures) VALUES ('platform-worker','r1','2026-12-20T10:00:00.000Z','2026-12-20T10:00:00.000Z','completed','2026-12-20T10:00:05.000Z',0)").run();
      assert.deepEqual(JSON.parse(JSON.stringify((await versionSnapshot(db)).worker)), { lastSuccessAt: '2026-12-20T10:00:05.000Z', failures: 0 });
      process.env.RYZEVO_BUILD_COMMIT = 'not a commit'; process.env.RYZEVO_BUILD_TIME = 'later';
      view = await versionSnapshot(db); assert.equal(view.commit, null); assert.equal(view.builtAt, null);
      db.prepare('DROP TABLE platform_migrations').run(); assert.equal((await versionSnapshot(db)).schema.database, null, 'an unreadable database is not a crash');
    } finally { for (const [key, value] of [['RYZEVO_BUILD_COMMIT', saved.commit], ['RYZEVO_BUILD_TIME', saved.time]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
  } finally { db.close?.(); }
});
