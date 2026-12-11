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
