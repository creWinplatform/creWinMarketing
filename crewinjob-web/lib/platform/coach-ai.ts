import type { Db } from '../db/client';
import 'server-only';
import type Database from 'better-sqlite3';
import type { MarketingScope } from './marketing-store';
import { MarketingStoreError } from './errors';
import { ProjectOperations } from './operations';
import { modelObject } from '../model-json';
import type { CoachGenerator } from './coach';

// Parses a JSON-only model answer; prose or broken JSON is a provider error, never a partial result. `list` names the key
// of an answer that is mainly one list, because models often send the bare list.
export function parseCoachJson(output:string,list?:string):Record<string,unknown>{
  const value=modelObject(output,list);if(value)return value;
  throw new MarketingStoreError('AI yanıtı okunamadı. Başlangıç şablonunu kullanın veya tekrar deneyin.',502);
}
// The reader sees a short message; `cause` carries the reason to the server log and the operator's error list
// (logUnexpected): the provider (quota, key, model), or an answer that was paid for and could not be used. Values that
// look like keys or tokens are masked first.
export function aiFailure(error:unknown,message='AI önerisi hazırlanamadı. Başlangıç şablonunu kullanabilir veya tekrar deneyebilirsiniz.'):MarketingStoreError{
  const refused=error instanceof MarketingStoreError,value=(error&&typeof error==='object'?error:{message:String(error)}) as {name?:unknown;message?:unknown;stack?:unknown},failure=refused?error:new MarketingStoreError(message,502);
  const reason=String(value.message).replace(/([?&](?:key|api_key|token|access_token)=)[^&\s"']+/gi,'$1…').replace(/\bAIza[0-9A-Za-z_-]{20,}/g,'AIza…').replace(/\bBearer\s+\S+/gi,'Bearer …').slice(0,300);
  failure.cause={name:refused?'AiAnswerRefused':typeof value.name==='string'?value.name:'Error',message:reason,stack:value.stack};return failure;
}
// One AI call under a usage reservation: completed together with the write, refunded on any failure.
export async function runCoachAi<T,R>(db:Db,scope:MarketingScope,generator:CoachGenerator,prompt:string,parse:(output:string)=>T|Promise<T>,commit:(value:T)=>R|Promise<R>):Promise<R>{
  const operations=new ProjectOperations(db,scope),reservation=await operations.reserveAi();let completed=false,answered=false;
  try{
    const output=await generator(prompt),text=typeof output==='string'?output:output.text,usage=typeof output==='string'?null:output.usage||null;
    const value=await parse(text);answered=true;
    const result=await db.transaction(async ()=>{const written=await commit(value);await operations.completeAi(reservation);if(usage)await recordAiUsage(db,scope,reservation,usage);return written;});
    completed=true;return result;
  }catch(error){
    if(!completed){try{await operations.refundAi(reservation);}catch{console.error('platform_usage_release_failed');}}
    // After a usable answer, a store error is the user's own answer (a conflict, a limit), not an AI failure.
    throw answered&&error instanceof MarketingStoreError?error:aiFailure(error);
  }
}

// Stores provider-reported token counts; values that are not plain non-negative integers are not stored at all.
export async function recordAiUsage(db:Db,scope:MarketingScope,reservation:{id:string;period:string},usage:{provider:string;model:string;prompt:number;output:number;thinking:number;total:number}){
  const counts=[usage.prompt,usage.output,usage.thinking,usage.total];if(!counts.every(value=>Number.isSafeInteger(value)&&value>=0)||!/^[a-z0-9._-]{1,40}$/i.test(usage.provider)||!/^[a-z0-9._:-]{1,80}$/i.test(usage.model))return;
  await db.prepare('INSERT INTO platform_ai_provider_usage(organization_id,project_id,period,reservation_id,provider,model,prompt_tokens,output_tokens,thinking_tokens,total_tokens,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(scope.organizationId,scope.projectId,reservation.period,reservation.id,usage.provider,usage.model,...counts,new Date().toISOString());
}
