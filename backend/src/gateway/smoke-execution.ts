import { createHash, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import type { Pool, QueryResultRow } from 'pg';
import type { Identity } from '../api-keys/api-keys.module.js';
import { ProviderService, type TransportSource } from '../provider/provider.module.js';
import { SourceCredentials } from '../sources/credentials.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { NativeAgentCompatibilityError, NativeAgentLimitError, nativeAgentBody, nativeAgentLimits } from '../protocol/native-agent.js';
import { GatewayTransport } from './transport.js';
import type { ExecutionOutcome, ObservationAuthority } from './execution.js';
import { createLocalRealAdapter, localRealBody, localRealModels, localRealAdapter, type LocalRealProfile } from './local-real.js';

export const smokeModels = Object.freeze({ public: 'shop-tns-smoke', upstream: 'mock-responses-v1' });
export const smokeAdapter = Object.freeze({ id: 'loopback-responses', version: '1' });
export function smokeBody(stream: boolean) {
  return { model: smokeModels.public, input: 'Reply with exactly: SHOP_TNS_TEST_OK',
    stream, max_output_tokens: 32, store: false };
}
export const smokeDigest = (body: object) => createHash('sha256').update(JSON.stringify(body)).digest('hex');

export interface SmokeBinding {
  runId: string;
  sourceId: string;
  revisionId: string;
  baseUrl: string;
  planDigest: string;
  localReal?: LocalRealProfile;
  nativeAgent?: Readonly<{ publicModel: string; upstreamModel: string }>;
  cockpit?: Readonly<{
    publicModel: string;
    upstreamModel: string;
    workloads: ReadonlyArray<Readonly<{ model: string; input: string; stream: boolean; max_output_tokens: number; store: boolean }>>;
    verify: () => Promise<void>;
    technical?: Readonly<{ requestBytes: number; outputCap: number; responseBytes: number }>;
  }>;
}
export type SmokePool = Pick<Pool, 'connect' | 'query'>;
type ProviderAdapter = Pick<ProviderService, 'request' | 'credential'>;
interface DispatchRow extends QueryResultRow, TransportSource {
  dispatch_id: string;
  deadline: Date;
  credential_revision_id: string;
  public_model: string;
  upstream_model: string;
  adapter_id: string;
  adapter_version: string;
}

function createLoopbackAdapter(baseUrl: string, credentials: SourceCredentials): ProviderAdapter {
  if (!/^http:\/\/127[.]0[.]0[.]1:[1-9][0-9]{0,4}\/v1$/.test(baseUrl) || new URL(baseUrl).origin + '/v1' !== baseUrl) {
    throw new Error('Smoke upstream must be an exact local mock URL');
  }
  const policy = new UpstreamPolicy({
    SOURCE_INTERNAL_ENDPOINTS: JSON.stringify([{ baseUrl, addresses: ['127.0.0.1'] }]),
  });
  return new ProviderService(credentials, policy);
}

class DispatchDenied extends Error {}

export class SmokeExecution {
  private readonly processId = randomUUID();
  private readonly provider: ProviderAdapter;
  private readonly modelsBinding;
  private readonly adapterBinding;
  constructor(private readonly pool: SmokePool, private readonly binding: Readonly<SmokeBinding>,
    credentials: SourceCredentials) {
    const supplier = binding.nativeAgent ?? binding.cockpit;
    if (supplier) {
      if (binding.localReal || (binding.nativeAgent && binding.cockpit)) throw new Error('Conflicting smoke profiles');
      const policy = new UpstreamPolicy({ SOURCE_PUBLIC_BASE_URLS: JSON.stringify([binding.baseUrl]) });
      if (policy.approve(binding.baseUrl) !== binding.baseUrl) throw new Error('Cockpit endpoint mismatch');
      this.provider = new ProviderService(credentials, policy);
      this.modelsBinding = { public: supplier.publicModel, upstream: supplier.upstreamModel };
      this.adapterBinding = { id: binding.nativeAgent || binding.cockpit?.technical ? 'supplier-responses' : 'cockpit-responses', version: '1' };
    } else {
      this.modelsBinding = binding.localReal ? localRealModels : smokeModels;
      this.adapterBinding = binding.localReal ? localRealAdapter : smokeAdapter;
      this.provider = binding.localReal ? createLocalRealAdapter(binding.baseUrl, credentials, binding.localReal)
        : createLoopbackAdapter(binding.baseUrl, credentials);
    }
  }

  get nativeAgent() { return !!this.binding.nativeAgent; }

  async models({ clientId, apiKeyId }: Identity) {
    const { rows } = await this.pool.query<{ model: string | null }>(
      'SELECT gateway_smoke.models($1,$2,$3) AS model', [this.binding.runId, clientId, apiKeyId]);
    const model = rows[0]?.model;
    return { object: 'list', data: model ? [{ id: model, object: 'model', created: 0, owned_by: 'shop-tns' }] : [] };
  }

  async usage({ clientId, apiKeyId }: Identity, limit: number) {
    const { rows } = await this.pool.query<{ entry: unknown }>(
      'SELECT gateway_smoke.usage($1,$2,$3,$4) AS entry', [this.binding.runId, clientId, apiKeyId, limit]);
    return { data: rows.map(({ entry }) => entry), limit };
  }

  async respond(identity: Identity, input: unknown, res: Response, signal: AbortSignal) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      if (this.binding.nativeAgent) throw new NativeAgentCompatibilityError('Expected a Native Agent request object');
      return 'invalid';
    }
    const values = input as Record<string, unknown>;
    if (!this.binding.nativeAgent && typeof values.stream !== 'boolean') return 'invalid';
    const body = this.binding.nativeAgent ? nativeAgentBody(values, this.modelsBinding.public)
      : this.binding.cockpit ? this.binding.cockpit.workloads[Number(values.stream)]
      : this.binding.localReal ? localRealBody(values.stream === true) : smokeBody(values.stream === true);
    if (!body) return 'invalid';
    const technical = this.binding.nativeAgent
      ? { ...nativeAgentLimits, outputCap: body.max_output_tokens, persistBeforeTerminal: true }
      : this.binding.cockpit?.technical;
    const requestBytes = Buffer.byteLength(JSON.stringify({ ...body, model: this.modelsBinding.upstream }));
    if (this.binding.nativeAgent && requestBytes > nativeAgentLimits.requestBytes) {
      throw new NativeAgentLimitError(413, 'Serialized Native Agent request exceeds 256 KiB');
    }
    if (this.binding.cockpit?.technical && (Buffer.byteLength(JSON.stringify(values)) > this.binding.cockpit.technical.requestBytes ||
      body.max_output_tokens !== this.binding.cockpit.technical.outputCap ||
      values.max_output_tokens !== this.binding.cockpit.technical.outputCap)) return 'invalid';
    const canonical = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(canonical);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
    };
    if (!this.binding.nativeAgent && JSON.stringify(canonical(values)) !== JSON.stringify(canonical(body))) return 'invalid';
    const digest = smokeDigest(this.binding.nativeAgent ? canonical(body) as object : body);
    const requestId = randomUUID(), executionId = randomUUID();
    const { runId, planDigest } = this.binding;
    const reference = { requestId, executionId };
    const owned = [runId, requestId, executionId, this.processId];
    await this.binding.cockpit?.verify();
    if (signal.aborted) return 'denied';
    const admissionIdentity = [runId, identity.clientId, identity.apiKeyId, requestId, executionId, this.processId];
    if (this.binding.nativeAgent) {
      const [admission] = await this.committed<{ decision: string }>(
        'SELECT gateway_smoke.native_admit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS decision',
        [...admissionIdentity, digest, planDigest, requestBytes, body.max_output_tokens]);
      if (admission?.decision === 'SESSION_LIMIT') throw new NativeAgentLimitError(403, 'Native Agent POST limit reached');
      if (admission?.decision === 'CONCURRENCY_LIMIT') throw new NativeAgentLimitError(403, 'Native Agent inference already in progress');
      if (admission?.decision !== 'ADMITTED') return 'denied';
    } else {
      const [admission] = await this.committed<{ admitted: boolean }>(
        'SELECT gateway_smoke.admit($1,$2,$3,$4,$5,$6,$7,$8,$9) AS admitted',
        [...admissionIdentity, body.stream ? 2 : 1, digest, planDigest]);
      if (!admission?.admitted) return 'denied';
    }

    const record = async (outcome: Readonly<ExecutionOutcome>, authority?: Readonly<ObservationAuthority>) => {
      if (!authority || outcome.requestId !== requestId || outcome.executionId !== executionId ||
        authority.processId !== this.processId) throw new Error('Smoke outcome identity mismatch');
      const { usage } = outcome;
      const parameters = [...owned, authority.dispatchId, outcome.status, outcome.reason, outcome.httpStatus,
        authority.upstreamHttpStatus, outcome.durationMs, usage.state, usage.inputTokens, usage.outputTokens, usage.totalTokens, null];
      const save = () => technical
        ? this.pool.query<{ recorded: boolean }>(
          'SELECT gateway_smoke.record_black_box($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) AS recorded',
          [...parameters, outcome.supplierObservation?.reportedModel ?? null, outcome.supplierObservation?.issue ?? null,
            outcome.supplierObservation?.requestFlushed ?? false])
        : this.pool.query<{ recorded: boolean }>(
          'SELECT gateway_smoke.record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) AS recorded', parameters);
      const result = await save().catch(save);
      if (!result.rows[0]?.recorded) throw new Error('Smoke Usage persistence unavailable');
    };
    const transport = new GatewayTransport(this.provider, { claim: async () => {
      await this.binding.cockpit?.verify();
      if (signal.aborted) throw new DispatchDenied();
      const [row] = await this.committed<DispatchRow>('SELECT * FROM gateway_smoke.claim($1,$2,$3,$4,$5,$6)',
        [...owned, digest, planDigest]);
      if (!row) throw new DispatchDenied();
      if (row.id !== this.binding.sourceId || row.credential_revision_id !== this.binding.revisionId ||
        row.base_url !== this.binding.baseUrl || row.public_model !== this.modelsBinding.public ||
        row.upstream_model !== this.modelsBinding.upstream || row.adapter_id !== this.adapterBinding.id ||
        row.adapter_version !== this.adapterBinding.version) throw new Error('Smoke binding mismatch');
      return { ...reference, deadline: row.deadline.getTime(), source: row,
        observation: { processId: this.processId, dispatchId: row.dispatch_id },
        publicModel: row.public_model, upstreamModel: row.upstream_model, acceptance: technical };
    } }, { record });
    try {
      return await transport.forward(reference, body, res, signal);
    } catch (error) {
      if (!(error instanceof DispatchDenied)) throw error;
      await record({ ...reference, httpStatus: null, durationMs: null, status: signal.aborted ? 'cancelled' : 'failed',
        reason: signal.aborted ? 'CANCELLED_BEFORE_DISPATCH' : 'DISPATCH_DENIED',
        usage: { state: 'incomplete', inputTokens: null, outputTokens: null, totalTokens: null } },
      { processId: this.processId, dispatchId: null, upstreamHttpStatus: null });
      return 'denied';
    }
  }

  private async committed<Row extends QueryResultRow>(sql: string, parameters: unknown[]) {
    const client = await this.pool.connect();
    let committing = false, discard = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query("SET LOCAL statement_timeout='2s'");
      if (this.binding.localReal) {
        const { rows: [binding] } = await client.query('SELECT gateway_smoke.local_real_binding($1,$2) AS valid',
          [this.binding.runId, this.binding.planDigest]);
        if (!binding?.valid) throw new Error('Invalid LOCAL_REAL authority');
      }
      const { rows } = await client.query<Row>(sql, parameters);
      committing = true;
      await client.query('COMMIT');
      return rows;
    } catch {
      discard = committing;
      try { await client.query('ROLLBACK'); } catch { discard = true; }
      throw new Error('Smoke authority transaction unavailable');
    } finally {
      client.release(discard);
    }
  }
}
