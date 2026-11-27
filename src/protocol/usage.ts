import { validatedUsage } from './responses.js';
export type UsageState = 'valid' | 'missing' | 'invalid' | 'conflicting' | 'incomplete';
export interface UsageSummary {
  state: UsageState; inputTokens: string | null; outputTokens: string | null; totalTokens: string | null;
}
/** Constant-space observation; no provider objects/content retained. */
export class UsageObservation {
  private first?: {inputTokens:string;outputTokens:string};
  private invalid = false;
  private missing = false;
  private conflict = false;
  observe(raw: unknown) {
    if (raw===undefined || raw===null) { this.missing=true; return; }
    const next=validatedUsage(raw);
    if (!next) { this.invalid=true; return; }
    if (this.first && (this.first.inputTokens!==next.inputTokens || this.first.outputTokens!==next.outputTokens)) this.conflict=true;
    this.first ??= next;
  }
  summary(lifecycleComplete: boolean): UsageSummary {
    const state:UsageState=this.conflict ? 'conflicting' : this.invalid ? 'invalid' : !lifecycleComplete ? 'incomplete'
      : this.missing || !this.first ? 'missing' : 'valid';
    return state==='valid' ? {state,...this.first!,totalTokens:String(BigInt(this.first!.inputTokens)+BigInt(this.first!.outputTokens))}
      : {state,inputTokens:null,outputTokens:null,totalTokens:null};
  }
}
