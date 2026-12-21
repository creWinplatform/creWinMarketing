const assert=require('node:assert/strict');
const {test}=require('node:test');
const {load}=require('./platform-loader.cjs');
// The Gemini model list: current names only, the same defaults in the panel and the agent, and the cheapest settings
// each model accepts. No network is used.
process.env.GEMINI_API_KEY=process.env.GEMINI_API_KEY||'test-key';
const models=load('gemini-models.ts'),agent=require('../../crewinjob-agent/ai-client.js');
const {TEXT_MODEL,LIGHT_TEXT_MODEL,STRONG_TEXT_MODEL,IMAGE_MODEL,PRO_IMAGE_MODEL,currentModel,imageModels,imageThinking,platformTextModel,textConfig}=models;
const plain=value=>JSON.parse(JSON.stringify(value));
test('the panel and the agent agree on the models, and the agent knows every price',()=>{
  assert.equal(agent.DEFAULT_MODEL,TEXT_MODEL);
  for(const id of [TEXT_MODEL,LIGHT_TEXT_MODEL,STRONG_TEXT_MODEL]){assert.equal(agent.resolveModel(id),id);assert.equal(agent.priceFor(id).unpriced,false,id);assert.equal(currentModel(id),id,'a current model is not replaced');}
  for(const id of ['gemini-2.0-flash','gemini-2.0-flash-lite','gemini-2.5-flash','gemini-2.5-flash-lite','gemini-2.5-pro','gemini-3-flash-preview','gemini-3.1-pro-preview'])assert.equal(agent.resolveModel(id),currentModel(id),id);
});
test('an old server setting keeps working; a missing one stays missing',()=>{
  assert.equal(platformTextModel({PLATFORM_GEMINI_MODEL:'gemini-2.5-flash'}),TEXT_MODEL);
  assert.equal(platformTextModel({PLATFORM_GEMINI_MODEL:'gemini-9-custom'}),'gemini-9-custom');
  assert.equal(platformTextModel({PLATFORM_GEMINI_MODEL:''}),undefined);
});
test('thinking runs at the lowest level the model accepts and never eats the answer budget',()=>{
  assert.deepEqual(plain(textConfig(TEXT_MODEL,{maxOutputTokens:2000,temperature:0.5})),{maxOutputTokens:3024,thinkingConfig:{thinkingLevel:'MINIMAL'}},'temperature is ignored by this model, so it is not sent');
  assert.deepEqual(plain(textConfig(LIGHT_TEXT_MODEL,{maxOutputTokens:512,temperature:0.6,json:true})),{maxOutputTokens:1536,temperature:0.6,responseMimeType:'application/json',thinkingConfig:{thinkingLevel:'MINIMAL'}});
  assert.equal(textConfig(TEXT_MODEL,{maxOutputTokens:6000,think:true}).thinkingConfig.thinkingLevel,'LOW');
  assert.equal(textConfig(STRONG_TEXT_MODEL,{maxOutputTokens:100}).thinkingConfig.thinkingLevel,'LOW','minimal is an error on 3.8 Flash');
  assert.equal(textConfig('gemini-flash-latest',{maxOutputTokens:100}).thinkingConfig,undefined,'an alias keeps its own default');
});
test('images: the expensive model is used only when chosen, and an unknown name from the browser is ignored',()=>{
  assert.equal(imageModels()[0],IMAGE_MODEL);assert.equal(imageModels().includes(PRO_IMAGE_MODEL),false);
  assert.equal(imageModels('gemini-3-pro-image-preview')[0],PRO_IMAGE_MODEL);
  assert.deepEqual(plain(imageModels('../evil')),plain(imageModels()));
  assert.equal(imageModels('my-image-model',true)[0],'my-image-model','a server setting may name any model');
  assert.deepEqual(plain(imageThinking(PRO_IMAGE_MODEL)),{});
});
test('the design studio asks the current image model first and falls back to the equally priced one',async()=>{
  const {geminiImageGenerator}=load('design-assets.ts'),saved={fetch:global.fetch,key:process.env.PLATFORM_GEMINI_API_KEY,model:process.env.PLATFORM_GEMINI_IMAGE_MODEL};
  process.env.PLATFORM_GEMINI_API_KEY='fixture';delete process.env.PLATFORM_GEMINI_IMAGE_MODEL;const calls=[];
  global.fetch=async(url,init)=>{calls.push({model:/models\/([^:]+):/.exec(url)[1],config:JSON.parse(init.body).generationConfig});
    return calls.length===1?new Response('{}',{status:404}):new Response(JSON.stringify({candidates:[{content:{parts:[{inlineData:{data:'AA==',mimeType:'image/png'}}]}}]}),{status:200});};
  try{
    assert.equal((await geminiImageGenerator()('a coffee','4:5')).mime,'image/png');
    assert.deepEqual(calls.map(item=>item.model),[IMAGE_MODEL,'gemini-nano-banana-2.1']);
    assert.deepEqual(calls[0].config,{responseModalities:['IMAGE'],imageConfig:{aspectRatio:'4:5'},thinkingConfig:{thinkingLevel:'MINIMAL'}});
  }finally{global.fetch=saved.fetch;for(const [name,value] of [['PLATFORM_GEMINI_API_KEY',saved.key],['PLATFORM_GEMINI_IMAGE_MODEL',saved.model]])if(value===undefined)delete process.env[name];else process.env[name]=value;}
});
test('a refused image prompt is not paid again on the other models; only an unavailable model moves on',async()=>{
  const {geminiImageGenerator,designPrompt}=load('design-assets.ts'),saved={fetch:global.fetch,key:process.env.PLATFORM_GEMINI_API_KEY,model:process.env.PLATFORM_GEMINI_IMAGE_MODEL};
  process.env.PLATFORM_GEMINI_API_KEY='fixture';delete process.env.PLATFORM_GEMINI_IMAGE_MODEL;let calls=0;
  try{
    global.fetch=async()=>{calls++;return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'I cannot draw that.'}]}}]}),{status:200});};
    await assert.rejects(geminiImageGenerator()('a coffee','1:1'),/no_image/);assert.equal(calls,1,'one billed answer, no retries');
    calls=0;global.fetch=async()=>{calls++;return new Response('{}',{status:403});};
    await assert.rejects(geminiImageGenerator()('a coffee','1:1'),/ 403/);assert.equal(calls,1,'a key problem is not retried on other models');
    calls=0;global.fetch=async()=>{calls++;return new Response('{}',{status:503});};
    await assert.rejects(geminiImageGenerator()('a coffee','1:1'));assert.equal(calls,models.IMAGE_FALLBACKS.length,'an unavailable model moves on');
  }finally{global.fetch=saved.fetch;for(const [name,value] of [['PLATFORM_GEMINI_API_KEY',saved.key],['PLATFORM_GEMINI_IMAGE_MODEL',saved.model]])if(value===undefined)delete process.env[name];else process.env[name]=value;}
  const brief=designPrompt('coffee on a desk','4:5',false,['#0f4c81','#f2a900']);
  assert.match(brief,/coffee on a desk/);assert.match(brief,/#0f4c81 and #f2a900/);assert.match(brief,/one clear focal point/);assert.match(brief,/Do not include any text/);
  assert.doesNotMatch(designPrompt('coffee on a desk','4:5',false),/brand colours/,'no brand kit, no invented colours');
  assert.match(designPrompt('on marble','1:1',true),/exact product from the attached photo/);
});
test('the cost report sees every Crewin route that calls Gemini itself, images priced per image',()=>{
  const fs=require('fs'),path=require('path'),root=path.join(__dirname,'..','app','api'),missing=[];
  const walk=dir=>{for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);
    if(entry.isDirectory()){if(entry.name!=='platform')walk(file);continue;}
    if(/\.tsx?$/.test(entry.name)){const text=fs.readFileSync(file,'utf8');if(text.includes('generativelanguage.googleapis.com')&&!text.includes('recordLegacyAiUsage'))missing.push(path.relative(root,file));}}};
  walk(root);assert.deepEqual(missing,[],'a Crewin route calls Gemini without writing its usage');
  for(const id of [...models.IMAGE_FALLBACKS,PRO_IMAGE_MODEL]){const price=agent.priceFor(id);assert.equal(price.unpriced,false,id);assert.ok(price.perCall>0,id);}
  assert.equal(agent.priceFor(PRO_IMAGE_MODEL).perCall,0.134);
});
