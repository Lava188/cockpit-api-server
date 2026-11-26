import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { exactInteger } from '../catalog/credit.js';

const invalid = (): never => { throw new BadRequestException('Unsupported billable text request'); };
export function billableRequest(body: Record<string,unknown>, config: ConfigService) {
  const allowed=['model','input','instructions','max_output_tokens','stream'];
  if (Object.keys(body).some(k=>!allowed.includes(k))) invalid();
  let bytes=32;
  const text=(v:unknown) => { if(typeof v!=='string') invalid(); bytes+=Buffer.byteLength(v as string,'utf8')+16; };
  if(typeof body.input==='string') text(body.input);
  else if(Array.isArray(body.input) && body.input.length>0 && body.input.length<=100) {
    for(const raw of body.input) {
      if(!raw || typeof raw!=='object' || Array.isArray(raw)) invalid();
      const msg=raw as Record<string,unknown>;
      if(Object.keys(msg).some(k=>!['role','content'].includes(k)) || (typeof msg.role!=='string' || !['user','assistant','system','developer'].includes(msg.role))) invalid();
      bytes+=32;
      if(typeof msg.content==='string') text(msg.content);
      else if(Array.isArray(msg.content) && msg.content.length>0 && msg.content.length<=100) {
        for(const part of msg.content) {
          if(!part || typeof part!=='object' || Array.isArray(part) || Object.keys(part).some(k=>!['type','text'].includes(k)) || part.type!=='input_text') invalid();
          text(part.text);
        }
      } else invalid();
    }
  } else invalid();
  if(body.instructions!==undefined) text(body.instructions);
  const cap=body.max_output_tokens===undefined ? config.getOrThrow<number>('BILLING_DEFAULT_OUTPUT_TOKENS') : body.max_output_tokens;
  if(typeof cap!=='number' || !Number.isSafeInteger(cap) || cap<1 || cap>config.getOrThrow<number>('BILLING_MAX_OUTPUT_TOKENS')) invalid();
  if(bytes>config.getOrThrow<number>('BILLING_MAX_INPUT_ESTIMATE')) invalid();
  return {body:{...body,max_output_tokens:cap},inputTokens:BigInt(bytes),outputTokens:BigInt(cap as number),margin:config.getOrThrow<number>('BILLING_SAFETY_MARGIN_BPS')};
}
export function reservationEstimate(input: bigint, output: bigint, inputRate: string, outputRate: string, margin: number) {
  const numerator=(input*BigInt(inputRate)+output*BigInt(outputRate))*(10000n+BigInt(margin));
  return (numerator+9999999999n)/10000000000n || 1n;
}
export function reservationUnits(input: bigint, output: bigint, inputRate: string, outputRate: string, margin: number) {
  return exactInteger(reservationEstimate(input,output,inputRate,outputRate,margin),1n);
}
/** Explicit terminal Responses status, plus the documented synchronous legacy response envelope. */
export function authoritativeJson(value:unknown, httpOk:boolean) {
  if(!value || typeof value!=='object' || Array.isArray(value)) return {status:'incomplete',usage:undefined} as const;
  const data=value as Record<string,unknown>;
  if(data.object!==undefined && data.object!=='response') return {status:'incomplete',usage:undefined} as const;
  if(data.status==='completed' || data.status==='failed' || data.status==='incomplete') return {status:data.status,usage:data.usage} as const;
  if(data.status===undefined && httpOk && typeof data.id==='string' && data.id.startsWith('resp_') && Array.isArray(data.output)) {
    return {status:'completed',usage:data.usage} as const;
  }
  return {status:'incomplete',usage:undefined} as const;
}
export function validatedUsage(value:unknown): {inputTokens:string;outputTokens:string}|undefined {
  if(!value || typeof value!=='object' || Array.isArray(value)) return;
  const u=value as Record<string,unknown>;
  const valid=(v:unknown):v is number=>typeof v==='number' && Number.isSafeInteger(v) && v>=0;
  if(!valid(u.input_tokens) || !valid(u.output_tokens)) return;
  if(u.total_tokens!==undefined && (!valid(u.total_tokens) || BigInt(u.total_tokens)!==BigInt(u.input_tokens)+BigInt(u.output_tokens))) return;
  return {inputTokens:String(u.input_tokens),outputTokens:String(u.output_tokens)};
}
export function publicModelMetadata(value:unknown, model:string):unknown {
  if(!value || typeof value!=='object' || Array.isArray(value)) return value;
  const result={...value as Record<string,unknown>};
  if('model' in result) result.model=model;
  if(result.response && typeof result.response==='object' && !Array.isArray(result.response)) {
    const response={...result.response as Record<string,unknown>};
    if('model' in response) response.model=model;
    result.response=response;
  }
  return result;
}
