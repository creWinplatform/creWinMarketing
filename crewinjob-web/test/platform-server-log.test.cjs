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
