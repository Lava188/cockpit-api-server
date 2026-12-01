import { validatedUsage } from './responses.js';
export type UsageState = 'valid' | 'missing' | 'invalid' | 'conflicting' | 'incomplete';
export interface UsageSummary {
  state: UsageState; inputTokens: string | null; outputTokens: string | null; totalTokens: string | null;
  cachedInputTokens?: string | null; reasoningOutputTokens?: string | null;
}
/** Constant-space observation; no provider objects/content retained. */
export class UsageObservation {
  private first?: {inputTokens:string;outputTokens:string};
  private cachedInputTokens: string | null | undefined;
  private reasoningOutputTokens: string | null | undefined;
  constructor(private readonly captureDetails=false) {}
  private detail(raw: unknown, key: string, subset: string, total: string) {
    const value=(raw as Record<string, Record<string, unknown> | undefined>)[key]?.[subset];
    return typeof value==='number' && Number.isSafeInteger(value) && value>=0 && BigInt(value)<=BigInt(total)
      ? String(value) : null;
  }
  private mergeDetail(previous: string | null | undefined, next: string | null) {
    return previous===undefined || previous===next ? next : null;
  }
  private invalid = false;
  private missing = false;
  private conflict = false;
  observe(raw: unknown) {
    if (raw===undefined || raw===null) { this.missing=true; return; }
    const next=validatedUsage(raw);
    if (!next) { this.invalid=true; return; }
    if (this.first && (this.first.inputTokens!==next.inputTokens || this.first.outputTokens!==next.outputTokens)) this.conflict=true;
    this.first ??= next;
    if (this.captureDetails) {
      this.cachedInputTokens=this.mergeDetail(this.cachedInputTokens,this.detail(raw,'input_tokens_details','cached_tokens',next.inputTokens));
      this.reasoningOutputTokens=this.mergeDetail(this.reasoningOutputTokens,this.detail(raw,'output_tokens_details','reasoning_tokens',next.outputTokens));
    }
  }
  summary(lifecycleComplete: boolean): UsageSummary {
    const state:UsageState=this.conflict ? 'conflicting' : this.invalid ? 'invalid' : !lifecycleComplete ? 'incomplete'
      : this.missing || !this.first ? 'missing' : 'valid';
    return state==='valid' ? {state,...this.first!,totalTokens:String(BigInt(this.first!.inputTokens)+BigInt(this.first!.outputTokens)),
        ...(this.captureDetails && {cachedInputTokens:this.cachedInputTokens ?? null,reasoningOutputTokens:this.reasoningOutputTokens ?? null})}
      : {state,inputTokens:null,outputTokens:null,totalTokens:null};
  }
}
