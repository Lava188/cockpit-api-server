import { classifySseTerminal, publicModelMetadata, safeResponsesError } from '../protocol/responses.js';
import { sanitizeJson } from '../provider/sanitize.js';
// Buffer at most one bounded SSE event, never the full response.
export class SseObserver {
  private buffer = '';
  private readonly decoder = new TextDecoder();
  complete = false;
  failed = false;
  usage: unknown;
  readonly frameObservations:{terminal:boolean;failed:boolean;usage:unknown;outcome?:'completed'|'failed'|'incomplete';
    responseMetadata?:{model:unknown; max_output_tokens:unknown; usage:unknown; error:unknown}}[]=[];
  private ended = false;
  private strictTerminalStatus?:'completed'|'failed'|'incomplete';
  finish() {
    this.ended = true;
    const tail = this.buffer + this.decoder.decode();
    const clean=tail.trim().length===0;
    if(this.strict && !clean) {this.complete=false;this.usage=undefined;}
    return clean;
  }
  constructor(private readonly secret = '', private readonly publicModel?:string, private readonly strict=false,
    private readonly captureResponseMetadata=false, private readonly nativeAgent=false) {}
  push(bytes: Uint8Array) {
    if (this.ended) throw new Error('SSE observation already ended');
    this.frameObservations.length=0;
    this.buffer += this.decoder.decode(bytes, { stream: true });
    const frames: string[] = [];
    let separator: RegExpExecArray | null;
    while ((separator = /\r?\n\r?\n/.exec(this.buffer))) {
      const end = separator.index;
      if (end > 2 * 1024 * 1024) throw new Error('SSE frame exceeds limit');
      let original = this.buffer.slice(0, end + separator[0].length);
      const frame = this.buffer.slice(0, end).replace(/\r\n/g, '\n');
      this.buffer = this.buffer.slice(end + separator[0].length);
      if(this.strict) {
        try {frames.push(this.strictFrame(frame));}
        catch(error) {this.complete=false;this.usage=undefined;throw error;}
        continue;
      }
      const data = frame.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
      let terminal=false,terminalFailed=false,observedUsage:unknown;
      let outcome:'completed'|'failed'|'incomplete'|undefined;
      try {
        const event = JSON.parse(data);
        const type = event.type ?? frame.split('\n').find(line => line.startsWith('event:'))?.slice(6).trim();
        if (['response.completed','response.failed','response.incomplete'].includes(type)) {
          outcome=type.slice('response.'.length);
          this.usage=event.response?.usage; observedUsage=this.usage;terminal=true;
          if(type==='response.completed') this.complete=true;
        }
        if (['response.failed', 'response.incomplete', 'error'].includes(type)) {
          this.failed = true;terminal=true;terminalFailed=true;
          outcome=type==='response.incomplete' ? 'incomplete' : 'failed';
          original = `event: ${type}\ndata: ${JSON.stringify({type,error:{message:'Upstream response did not complete',type:'upstream_error'}})}\n\n`;
        } else if (this.secret) {
          const sanitized = this.publicModel ? publicModelMetadata(sanitizeJson(event,this.secret),this.publicModel) : sanitizeJson(event,this.secret);
          if (JSON.stringify(event) !== JSON.stringify(sanitized)) {
            const metadata = frame.split('\n').filter(line => !line.startsWith('data:')).join('\n');
            original = `${metadata ? metadata + '\n' : ''}data: ${JSON.stringify(sanitized)}\n\n`;
          }
        }
      } catch {
        // Historical mode preserves opaque frames, comments and [DONE].
      }
      this.frameObservations.push({terminal,failed:terminalFailed,usage:observedUsage,outcome});
      frames.push(this.secret ? original.replaceAll(this.secret, '[REDACTED]') : original);
    }
    if (this.buffer.length > 2 * 1024 * 1024) throw new Error('SSE frame exceeds limit');
    return frames;
  }
  private strictFrame(frame:string):string {
    const metadata=new Map<string,string>();
    const parts:string[]=[];
    for(const line of frame.split('\n')) {
      if(line.startsWith(':')) continue; // Comments/unknown fields are not forwarded in strict mode.
      const colon=line.indexOf(':');
      const field=colon<0 ? line : line.slice(0,colon);
      let value=colon<0 ? '' : line.slice(colon+1);
      if(value.startsWith(' ')) value=value.slice(1); // SSE removes one space, not arbitrary whitespace.
      if(field==='data') parts.push(value);
      else if(field==='event' || field==='id' || (field==='retry' && /^\d+$/.test(value))) metadata.set(field,value);
    }
    const decodedMetadata=new Map([...metadata].map(([key,value])=>[key,
      value.replace(/\\(?:u[0-9a-fA-F]{4}|["\\/bfnrt])/g,escape=>JSON.parse('"'+escape+'"') as string)]));
    const eventName=decodedMetadata.get('event') || undefined;
    const safeMetadata=[...decodedMetadata].flatMap(([key,decoded])=>{
      // Decode one JSON-escape layer before redaction; never emit opaque raw metadata.
      if(/[\x00-\x1f\x7f]/.test(decoded)) return [];
      const safe=this.secret ? sanitizeJson(decoded,this.secret) as string : decoded;
      return [key+': '+safe];
    });
    const prefix=safeMetadata.length ? safeMetadata.join('\n')+'\n' : '';
    if(!parts.length) {
      this.frameObservations.push({terminal:false,failed:false,usage:undefined});
      return prefix ? prefix+'\n' : ':\n\n';
    }
    const data=parts.join('\n');
    if(data.trim()==='[DONE]') {
      if(classifySseTerminal({},eventName).kind==='invalid') return this.invalidTerminal();
      this.frameObservations.push({terminal:false,failed:false,usage:undefined});
      return prefix+'data: [DONE]\n\n';
    }
    let value:unknown;
    try {value=JSON.parse(data);} catch {throw new Error('Malformed SSE data');}
    const classification=classifySseTerminal(value,eventName);
    if(classification.kind==='invalid') return this.invalidTerminal();
    let outcome:'completed'|'failed'|'incomplete'|undefined,observedUsage:unknown;
    const terminal=classification.kind==='terminal' || classification.kind==='error';
    let responseMetadata;
    if(classification.kind==='terminal') {
      outcome=classification.status;observedUsage=classification.usage;
      if (this.captureResponseMetadata) {
        const response=(value as {response:Record<string,unknown>}).response;
        responseMetadata={model:response.model,max_output_tokens:response.max_output_tokens,usage:response.usage,error:response.error};
      }
    } else if(classification.kind==='error') {
      outcome='failed';
      if (this.captureResponseMetadata) responseMetadata={model:undefined,max_output_tokens:undefined,usage:undefined,
        error:(value as {error?:unknown})?.error};
    }
    if(terminal) {
      if(this.strictTerminalStatus && this.strictTerminalStatus!==outcome) return this.invalidTerminal();
      this.strictTerminalStatus=outcome;
      this.failed ||= outcome!=='completed';
      this.complete=outcome==='completed' && !this.failed;
      this.usage=observedUsage;
      if(outcome!=='completed' && !this.nativeAgent) value={type:classification.kind==='error' ? 'error' : 'response.'+outcome,
        error:{message:'Upstream response did not complete',type:'upstream_error'}};
    }
    // Always serialize the sanitized parsed value. Parsing can discard duplicate properties
    // containing encoded secrets even when the surviving object needs no transformation.
    const sanitized=this.secret ? sanitizeJson(value,this.secret) : value;
    const normalized=this.publicModel===undefined ? sanitized : publicModelMetadata(sanitized,this.publicModel);
    let safe=this.secret ? sanitizeJson(normalized,this.secret) : normalized;
    if(this.nativeAgent && terminal && outcome!=='completed') {
      if(classification.kind==='terminal') {
        const response=(safe as {response:Record<string,unknown>}).response;
        const original=(value as {response:Record<string,unknown>}).response;
        safe={type:'response.'+outcome,response:{...response,error:safeResponsesError(original.error)}};
      } else safe={...safeResponsesError((value as {error?:unknown}).error ?? value),type:'error'};
    }
    this.frameObservations.push({terminal,failed:terminal && outcome!=='completed',usage:observedUsage,outcome,
      ...(responseMetadata && {responseMetadata})});
    return prefix+'data: '+JSON.stringify(safe)+'\n\n';
  }
  private invalidTerminal():never {
    this.complete=false;this.failed=true;this.usage=undefined;
    throw new Error('Invalid SSE terminal metadata');
  }

}
