import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AdminDatabase } from '../admin/database.js';
import { SourceCredentials } from '../sources/credentials.js';
import { SourceImportError, validateSourceCandidate } from '../sources/import-validation.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';

type Claim = {
  jobId: string; itemId: string; token: string; sourceId: string; baseUrl: string; models: string[];
  keyVersion: string; credential: string; nonce: string; authTag: string;
};

// Listed models that do not answer a plain text Responses request are a poor probe.
const notText = /image|audio|realtime|embedding|tts|whisper|moderation/i;

// Takes keys a LIVE supplier delivered, checks each against its upstream and saves the working ones as unreviewed
// Sources (migration 054). It never approves a Source and never buys anything.
@Injectable()
export class ProcurementAutoImporter implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private work: Promise<void> = Promise.resolve();
  private running = false;
  private stopped = false;

  constructor(private readonly db: AdminDatabase, private readonly credentials: SourceCredentials,
    private readonly policy: UpstreamPolicy) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test' || !this.db.pool) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.work = this.cycle().finally(() => { this.running = false; });
    }, 5000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.work;
  }

  private async cycle() {
    try {
      const { rows } = await this.db.pool.query(
        `SELECT has_function_privilege(to_regprocedure('public.procurement_auto_import_claim()'),'EXECUTE') AS ok`);
      if (!rows[0]?.ok) return;
      for (let n = 0; n < 10 && !this.stopped && await this.once(); n++);
    } catch { /* The next cycle retries. A lost lease expires after two minutes. */ }
  }

  // Handles at most one delivered key. Returns false when none is due.
  async once(): Promise<boolean> {
    const { rows: [row] } = await this.db.pool.query('SELECT public.procurement_auto_import_claim() AS result');
    const claim = row?.result as Claim | null;
    if (!claim) return false;
    let models: string[] | null = null, tested: string | null = null, failure: string | null = null;
    try {
      ({ models, testedModel: tested } = await this.probe(claim));
    } catch (error) {
      // Only fixed codes are stored: upstream text and credentials never reach the database.
      failure = error instanceof SourceImportError ? error.code.toUpperCase() : 'PROBE_FAILED';
    }
    await this.db.pool.query('SELECT public.procurement_auto_import_finish($1,$2,$3,$4,$5,$6) AS result',
      [claim.jobId, claim.itemId, claim.token, models, tested, failure]);
    return true;
  }

  private async probe(claim: Claim) {
    const key = this.credentials.decrypt({ id: claim.sourceId, key_version: claim.keyVersion,
      nonce: Buffer.from(claim.nonce, 'hex'), auth_tag: Buffer.from(claim.authTag, 'hex'),
      credential: Buffer.from(claim.credential, 'hex') });
    let endpoint: string;
    try { endpoint = this.policy.validationBase(claim.baseUrl, false); }
    catch { throw new SourceImportError('source_endpoint_rejected'); }
    const first = await validateSourceCandidate(this.policy, endpoint, key, false);
    if (first.status === 'VALIDATED') return first;
    const offered = claim.models.filter(model => first.models.includes(model));
    const candidates = [...new Set([...offered, ...first.models.filter(model => !notText.test(model))])].slice(0, 3);
    let last: unknown = new SourceImportError('source_models_failed');
    for (const model of candidates) {
      try {
        const result = await validateSourceCandidate(this.policy, endpoint, key, false, model);
        if (result.status === 'VALIDATED') return result;
      } catch (error) {
        last = error;
        if (error instanceof SourceImportError && error.code === 'source_credential_rejected') break;
      }
    }
    throw last;
  }
}
