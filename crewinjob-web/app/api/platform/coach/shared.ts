import { NextRequest,NextResponse } from 'next/server';
import { GoogleGenerativeAI,type GenerationConfig,type Tool } from '@google/generative-ai';
import { getRyzevoAccess } from '@/lib/platform/workspace-server';
import { hasSameRequestOrigin } from '@/lib/platform/request-origin';
import { readBoundedJsonBytes } from '@/lib/platform/request-json';
import { MarketingStoreError } from '@/lib/platform/errors';
import type { CoachGenerator } from '@/lib/platform/coach';
import type { AiVisibilitySource, GroundedGenerator } from '@/lib/platform/ai-visibility-types';
import { visibilityPrompt } from '@/lib/platform/ai-visibility';
import type { MarketingScope } from '@/lib/platform/marketing-store';
import { logUnexpected } from '@/lib/platform/server-log';
import { platformTextModel,textConfig,withoutStrayWord } from '@/lib/platform/gemini-models';
// Shared by the growth coach routes: session scope, same-origin writes, bounded JSON and the optional Gemini generator.
export async function coachBody(request:NextRequest,maximum=98304){
  let input:unknown;try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readBoundedJsonBytes(request,maximum)));}catch{throw new MarketingStoreError('Geçersiz istek.');}
  if(!input||typeof input!=='object'||Array.isArray(input))throw new MarketingStoreError('Geçersiz istek.');return input as Record<string,unknown>;
}
// Strategy answers are long JSON and need a little reasoning; textConfig keeps thinking low and adds its room on top of
// the answer budget, because without it long answers were cut off (finishReason MAX_TOKENS).
export const coachGemini=(maxOutputTokens=6000):CoachGenerator|undefined=>{
  const key=process.env.PLATFORM_GEMINI_API_KEY,modelId=platformTextModel();if(!key||!modelId)return undefined;
  const generationConfig=textConfig(modelId,{maxOutputTokens,think:true,json:true,temperature:0.4}) as GenerationConfig;
  const model=new GoogleGenerativeAI(key).getGenerativeModel({model:modelId,generationConfig});
  return async prompt=>{const {response}=await model.generateContent(prompt,{timeout:30000}),meta=response.usageMetadata as {promptTokenCount?:number;candidatesTokenCount?:number;thoughtsTokenCount?:number;totalTokenCount?:number}|undefined;
    return {text:withoutStrayWord(response.text(),prompt),usage:meta?{provider:'gemini',model:modelId,prompt:meta.promptTokenCount??0,output:meta.candidatesTokenCount??0,thinking:meta.thoughtsTokenCount??0,total:meta.totalTokenCount??0}:null};};
};
// Unexpected errors are logged under the route's own path (30 routes share this wrapper).
export function coachRoute(run:(scope:MarketingScope,request:NextRequest)=>Promise<unknown>,where?:string){
  return async (request:NextRequest)=>{const headers={'Cache-Control':'private, no-store'};try{
    const access=await getRyzevoAccess();if(!access)return NextResponse.json({error:'Proje oturumu gerekli.'},{status:403,headers});
    if(request.method!=='GET'&&!hasSameRequestOrigin(request))return NextResponse.json({error:'İstek kaynağı geçersiz.'},{status:403,headers});
    return NextResponse.json(await run({subject:access.subject,organizationId:access.identity.organizationId,projectId:access.identity.projectId},request),{headers});
  }catch(error){logUnexpected(where||request.nextUrl.pathname.replace(/^\//,''),error);return NextResponse.json({error:error instanceof MarketingStoreError?error.message:'Büyüme koçu şu anda yüklenemedi. Mevcut araçlarınızı kullanmaya devam edebilirsiniz.'},{status:error instanceof MarketingStoreError?error.status:400,headers});}};
}
// AI search visibility: the question is asked as a person would ask it, with Google Search grounding (Gemini 2 and
// later), so the answer and its cited sources resemble what an assistant shows. The brand is never named in the prompt.
const domainOf=(uri:unknown,title:unknown)=>{const named=typeof title==='string'?title.trim().toLowerCase():'';if(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(named))return named.replace(/^www\./,'');
  try{const host=new URL(String(uri)).hostname.toLowerCase();return host.endsWith('vertexaisearch.cloud.google.com')?'':host.replace(/^www\./,'');}catch{return '';}};
export const visibilityGemini=():GroundedGenerator|undefined=>{
  const key=process.env.PLATFORM_GEMINI_API_KEY,modelId=platformTextModel();if(!key||!modelId||!/gemini-(?:2|[3-9])/.test(modelId))return undefined;
  const generationConfig=textConfig(modelId,{maxOutputTokens:1200,think:true,temperature:0.2}) as GenerationConfig;
  const model=new GoogleGenerativeAI(key).getGenerativeModel({model:modelId,generationConfig,tools:[{googleSearch:{}} as unknown as Tool]});
  return async(question,language)=>{
    const {response}=await model.generateContent(visibilityPrompt(question,language),{timeout:30000});
    const candidate=response.candidates?.[0] as {groundingMetadata?:{groundingChunks?:{web?:{uri?:string;title?:string}}[];groundingChuncks?:{web?:{uri?:string;title?:string}}[];webSearchQueries?:string[]}}|undefined;
    const meta=candidate?.groundingMetadata||{},chunks=meta.groundingChunks||meta.groundingChuncks||[];
    const sources:AiVisibilitySource[]=chunks.map(chunk=>({domain:domainOf(chunk.web?.uri,chunk.web?.title),title:String(chunk.web?.title||'')})).filter(item=>item.domain);
    const usage=response.usageMetadata as {promptTokenCount?:number;candidatesTokenCount?:number;thoughtsTokenCount?:number;totalTokenCount?:number}|undefined;
    return {text:response.text(),sources,queries:Array.isArray(meta.webSearchQueries)?meta.webSearchQueries.filter(item=>typeof item==='string'):[],provider:'gemini',model:modelId,
      usage:usage?{provider:'gemini',model:modelId,prompt:usage.promptTokenCount??0,output:usage.candidatesTokenCount??0,thinking:usage.thoughtsTokenCount??0,total:usage.totalTokenCount??0}:null};
  };
};

