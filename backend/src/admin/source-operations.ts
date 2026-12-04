import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import { classifyOutcome, EXPIRY_WARNING_HOURS, isFresh, observationReasons, projectOperations,
  type SourceOperationsFacts } from '../sources/operations.js';
import { AdminDatabase } from './database.js';
import { auditedMutation } from './mutation.js';
import * as v from './validation.js';

const decisions = {
  RECORD_OBSERVATION: 'source.health.observe',
  ACKNOWLEDGE: 'source.health.acknowledge',
  CONFIRM_ACCESS_FAULT: 'source.health.confirm',
  RESOLVE_ACCESS_FAULT: 'source.health.resolve',
} as const;

// One shared fence with credential changes and source_disable; the two-integer
// advisory namespace is separate from the commerce locks using bigint keys.
const sourcePolicyLock = 725190133;
const reviewLockNamespace = 156;
const filtersBatchSize = 100;
const utcClock = (expression: string) => `to_char(${expression} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const actionList = Object.values(decisions).map(action => `'${action}'`).join(',');
const events = `e.target_type='source' AND e.metadata->>'version'='1' AND e.action IN (${actionList})`;
const currentRevision = "e.metadata->>'credentialRevisionId'=revision.id";
const decisionOrder = "e.metadata->>'recordedAt' DESC,e.id DESC";
const auditEvidence = `jsonb_build_object('id',e.id,'adminId',e.admin_id,'recordedAt',e.metadata->'recordedAt',
  'observedAt',e.metadata#>'{request,observedAt}','caseId',e.metadata#>'{request,caseId}',
  'publicModel',e.metadata->'publicModel','reason',e.metadata#>'{request,reason}',
  'upstreamHttpStatus',e.metadata#>'{request,upstreamHttpStatus}')`;

type Selection = { sql: string; values: unknown[]; inventoryEndpoints?: string[] };
type SourceRow = SourceOperationsFacts & { cursor: string; created_at: Date };
type Projected = ReturnType<typeof projectOperations>;
type SourceCursor = Pick<SourceRow, 'cursor' | 'id'>;
const expiryCase = `CASE WHEN s.expires_at IS NULL THEN 'UNSPECIFIED'
  WHEN s.expires_at<=clock.as_of THEN 'EXPIRED'
  WHEN s.expires_at<=clock.as_of+interval '${EXPIRY_WARNING_HOURS} hours' THEN 'EXPIRING_SOON'
  ELSE 'CURRENT' END`;

function uuid(value: unknown) { return v.uuid(value).toLowerCase(); }

function reviewKey(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) return v.invalid();
  return value;
}

function parseReview(input: unknown) {
  const common = ['decision', 'operationId', 'reason'];
  const sourceCase = ['credentialRevisionId', 'caseId'];
  const b = v.object(input, [...common, ...sourceCase, 'observedAt', 'upstreamHttpStatus', 'publicModel', 'reviewKey']);
  const decision = v.enumeration(b.decision, Object.keys(decisions)) as keyof typeof decisions;
  const operationId = uuid(b.operationId);
  switch (decision) {
    case 'RECORD_OBSERVATION': {
      v.object(input, [...common, ...sourceCase, 'observedAt', 'upstreamHttpStatus', 'publicModel']);
      const reason = v.enumeration(b.reason, [...observationReasons]);
      const upstreamHttpStatus = b.upstreamHttpStatus === undefined || b.upstreamHttpStatus === null ? null : b.upstreamHttpStatus;
      if (upstreamHttpStatus !== null &&
        (typeof upstreamHttpStatus !== 'number' || !Number.isInteger(upstreamHttpStatus) || upstreamHttpStatus < 100 || upstreamHttpStatus > 599)) {
        return v.invalid();
      }
      if (!classifyOutcome(reason, upstreamHttpStatus) || (reason === 'UPSTREAM_FAILED' && upstreamHttpStatus === null)) return v.invalid();
      const publicModel = b.publicModel === undefined ? null : b.publicModel;
      if (publicModel !== null && (typeof publicModel !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(publicModel))) return v.invalid();
      return { decision, operationId, reason, credentialRevisionId: uuid(b.credentialRevisionId),
        caseId: uuid(b.caseId), observedAt: v.date(b.observedAt), publicModel, upstreamHttpStatus };
    }
    case 'ACKNOWLEDGE':
      v.object(input, [...common, 'reviewKey']);
      return { decision, operationId, reviewKey: reviewKey(b.reviewKey), reason: v.enumeration(b.reason, ['REVIEWED', 'MONITORING']) };
    case 'CONFIRM_ACCESS_FAULT':
      v.object(input, [...common, ...sourceCase, 'reviewKey', 'observedAt']);
      return { decision, operationId, reviewKey: reviewKey(b.reviewKey), credentialRevisionId: uuid(b.credentialRevisionId),
        caseId: uuid(b.caseId), observedAt: v.date(b.observedAt), reason: v.enumeration(b.reason, ['CREDENTIAL_REVOKED', 'SCOPE_REVOKED']) };
    case 'RESOLVE_ACCESS_FAULT':
      v.object(input, [...common, ...sourceCase, 'reviewKey']);
      return { decision, operationId, reviewKey: reviewKey(b.reviewKey), credentialRevisionId: uuid(b.credentialRevisionId),
        caseId: uuid(b.caseId), reason: v.enumeration(b.reason, ['ACCESS_RESTORED', 'CONFIRMATION_WITHDRAWN']) };
  }
}

function conflict(): never { throw new ConflictException('Source review conflict'); }

function publicSource(row: SourceRow, projection: Projected) {
  const { cursor, expiry_state, expiry_basis, revision, observation, fault, latest_decision, ...source } = row;
  return { ...source, ...projection };
}

@Injectable()
export class SourceOperations {
  constructor(private readonly db: AdminDatabase) {}

  list(selection: Selection, page: { limit: number; offset: number }, expiryState: string | null,
    needsReview: boolean | undefined, includeTotal = false) {
    return this.readSnapshot(async (c, asOf) => {
      const data = [];
      let cursor: SourceCursor | null = null;
      let matched = 0;
      const batchSize = needsReview === undefined ? page.limit : filtersBatchSize;
      do {
        const rows = await this.batch(c, selection, asOf, expiryState, batchSize, cursor, needsReview === undefined ? page.offset : 0);
        const projections = await this.project(c, rows, asOf);
        for (const [index, row] of rows.entries()) {
          const projection = projections[index];
          if (needsReview !== undefined && projection.operations.needsReview !== needsReview) continue;
          if (needsReview !== undefined && matched++ < page.offset) continue;
          if (data.length < page.limit) data.push(publicSource(row, projection));
          if (data.length === page.limit && (!includeTotal || needsReview === undefined)) break;
        }
        if (needsReview === undefined || rows.length < batchSize) break;
        cursor = rows[rows.length - 1];
      } while (data.length < page.limit || includeTotal);
      const passive=await this.executionHealth(c,data.map(source=>source.id));
      const enriched=data.map(source=>({...source,executionHealth:passive[source.id] ?? null}));
      if (!includeTotal) return { data:enriched, ...page };
      if (needsReview !== undefined) return { data:enriched, ...page, total: matched };
      const n=selection.values.length;
      const {rows:[count]}=await c.query<{total:number}>(`WITH clock AS (SELECT $${n+1}::timestamptz AS as_of)
        SELECT count(*)::integer AS total FROM (${selection.sql}) s CROSS JOIN clock
        WHERE $${n+2}::text IS NULL OR (${expiryCase})=$${n+2}`, [...selection.values,asOf,expiryState]);
      return { data:enriched, ...page, total: count.total };
    });
  }

  detail(selection: Selection) {
    return this.readSnapshot(async (c, asOf) => {
      const rows = await this.batch(c, selection, asOf, null, 1, null, 0, true);
      const row = rows[0];
      if (!row) throw new NotFoundException();
      const [projection] = await this.project(c, rows, asOf);
      const evidence = row.fault ?? row.observation;
      return {
        ...publicSource(row, projection),
        executionHealth:(await this.executionHealth(c,[row.id]))[row.id] ?? null,
        operations: { ...projection.operations, credentialRevisionId: row.revision,
          evidence: evidence ? { auditId: evidence.id, caseId: evidence.caseId, adminId: evidence.adminId,
            recordedAt: evidence.recordedAt, upstreamHttpStatus: row.fault ? null : row.observation?.upstreamHttpStatus ?? null } : null,
          latestDecision: row.latest_decision,
          diagnostics: await this.diagnostics(c, row.id, asOf) },
      };
    });
  }

  private async executionHealth(c: PoolClient,ids:string[]) {
    if (!ids.length) return {};
    const {rows:[row]}=await c.query('SELECT public.admin_operations_source_health($1) AS result',[ids]);
    return row.result;
  }

  review(adminId: string, sourceId: string, input: unknown) {
    const id = uuid(sourceId);
    const request = parseReview(input);
    const action = decisions[request.decision];
    return auditedMutation(this.db, adminId, action, 'source', async c => {
      // Reads after a lock wait must see the transaction that held the lock.
      await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await c.query('SELECT pg_advisory_xact_lock_shared($1::bigint)', [sourcePolicyLock]);
      await c.query('SELECT pg_advisory_xact_lock($1::integer,hashtext($2))', [reviewLockNamespace, id]);
      const prior = (await c.query(`SELECT e.id,e.metadata->'request' AS request FROM public.admin_audit_logs e
        WHERE ${events} AND e.target_id=$1 AND e.admin_id=$2 AND e.metadata#>>'{request,operationId}'=$3 LIMIT 1`,
      [id, adminId, request.operationId])).rows[0];
      if (prior) {
        if (!isDeepStrictEqual(prior.request, request)) conflict();
        return { id, result: { auditId: prior.id, decision: request.decision }, replayed: true };
      }

      const asOf = await this.clock(c, 'clock_timestamp()');
      const rows = await this.batch(c, { sql: 'SELECT id,expires_at,created_at FROM public.sources WHERE id=$1', values: [id] },
        asOf, null, 1, null, 0, true);
      const row = rows[0];
      if (!row) throw new NotFoundException();
      const [projection] = await this.project(c, rows, asOf);
      if ('credentialRevisionId' in request && request.credentialRevisionId !== row.revision) conflict();
      if (request.observedAt !== undefined && Date.parse(request.observedAt) > Date.parse(asOf)) return v.invalid();
      const matching = 'reviewKey' in request ? projection.operations.indicators.find(item => item.reviewKey === request.reviewKey) : undefined;
      if ('reviewKey' in request && !matching) conflict();
      let publicModel: string | null = null;
      switch (request.decision) {
        case 'RECORD_OBSERVATION':
          publicModel = request.publicModel;
          if (publicModel && !(await c.query('SELECT 1 FROM public.product_models WHERE public_model_id=$1 LIMIT 1', [publicModel])).rowCount) return v.invalid();
          break;
        case 'ACKNOWLEDGE':
          if (!matching?.needsReview || matching.code === 'CONFIRMED_ACCESS_FAULT') conflict();
          break;
        case 'CONFIRM_ACCESS_FAULT': {
          const expectedReason = row.fault?.reason ?? (projection.health.signal === 'UPSTREAM_AUTHENTICATION' ?
            'CREDENTIAL_REVOKED' : 'SCOPE_REVOKED');
          const priorEvidence = row.fault ?? row.observation;
          if ((matching?.code !== 'ACCESS_REVIEW' && matching?.code !== 'CONFIRMED_ACCESS_FAULT') ||
            !priorEvidence || request.reason !== expectedReason || !isFresh(request.observedAt, asOf) ||
            request.observedAt < priorEvidence.observedAt || (row.fault && request.observedAt === priorEvidence.observedAt)) conflict();
          publicModel = priorEvidence.publicModel;
          break;
        }
        case 'RESOLVE_ACCESS_FAULT':
          if (matching?.code !== 'CONFIRMED_ACCESS_FAULT') conflict();
          publicModel = row.fault?.publicModel ?? null;
          break;
      }
      if ('caseId' in request && (await c.query(`SELECT 1 FROM public.admin_audit_logs e WHERE ${events}
        AND e.target_id=$1 AND e.metadata->>'credentialRevisionId'=$2 AND e.metadata#>>'{request,caseId}'=$3 LIMIT 1`,
      [id, row.revision, request.caseId])).rowCount) conflict();
      const auditId = randomUUID();
      return { id, auditId, result: { auditId, decision: request.decision },
        metadata: { version: 1, request, recordedAt: asOf, publicModel,
          credentialRevisionId: matching?.code.startsWith('SOURCE_') ? null : row.revision } };
    });
  }

  private readSnapshot<T>(run: (c: PoolClient, asOf: string) => Promise<T>) {
    return this.db.transaction(async c => {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return run(c, await this.clock(c, 'statement_timestamp()'));
    });
  }

  private async clock(c: PoolClient, expression: 'clock_timestamp()' | 'statement_timestamp()') {
    return (await c.query<{ as_of: string }>(`SELECT ${utcClock(expression)} AS as_of`)).rows[0].as_of;
  }

  private async batch(c: PoolClient, selection: Selection, asOf: string, expiry: string | null, limit: number,
    cursor: SourceCursor | null, offset: number, detail = false) {
    const values = [...selection.values, asOf, expiry, limit, cursor?.cursor ?? null, cursor?.id ?? null, offset, detail,
      selection.inventoryEndpoints ?? null];
    const args = selection.values.length;
    return (await c.query<SourceRow>(`
      WITH clock AS (SELECT $${args+1}::timestamptz AS as_of),
      candidates AS MATERIALIZED (
        SELECT s.*,s.created_at::text AS cursor,extract(epoch FROM s.expires_at)::text AS expiry_basis,expiry.state AS expiry_state
        FROM (${selection.sql}) s CROSS JOIN clock
        CROSS JOIN LATERAL (SELECT ${expiryCase} AS state) expiry
        WHERE ($${args+2}::text IS NULL OR expiry.state=$${args+2})
          AND ($${args+4}::timestamptz IS NULL OR (s.created_at,s.id)<($${args+4},$${args+5}::uuid))
        ORDER BY s.created_at DESC,s.id DESC LIMIT $${args+3} OFFSET $${args+6}
      )
      SELECT s.*,CASE WHEN $${args+8}::text[] IS NOT NULL THEN
        public.source_inventory_facts(s.id,$${args+7}::boolean,$${args+8},$${args+1}) END AS inventory,
        revision.id AS revision,obs.data AS observation,
        CASE WHEN fault.action='source.health.confirm' THEN fault.data END AS fault,latest.data AS latest_decision
      FROM candidates s
      LEFT JOIN LATERAL (
        SELECT public.source_profile_history(s.id,1,0)#>>'{identity,credentialRevisionId}' AS id
        WHERE $${args+7}::boolean OR EXISTS (
          SELECT 1 FROM public.admin_audit_logs e WHERE ${events} AND e.target_id=s.id AND e.metadata->>'credentialRevisionId' IS NOT NULL)
      ) revision ON true
      LEFT JOIN LATERAL (
        SELECT e.action,${auditEvidence} AS data FROM public.admin_audit_logs e WHERE ${events} AND e.target_id=s.id
          AND ${currentRevision} AND e.action IN ('source.health.confirm','source.health.resolve')
        ORDER BY ${decisionOrder} LIMIT 1
      ) fault ON true
      LEFT JOIN LATERAL (
        SELECT ${auditEvidence} AS data FROM public.admin_audit_logs e WHERE ${events} AND e.target_id=s.id
          AND ${currentRevision} AND e.action='source.health.observe'
          AND (fault.action IS DISTINCT FROM 'source.health.resolve'
            OR (e.metadata#>>'{request,observedAt}')::timestamptz>(fault.data->>'recordedAt')::timestamptz)
        ORDER BY e.metadata#>>'{request,observedAt}' DESC,${decisionOrder} LIMIT 1
      ) obs ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_build_object('id',e.id,'adminId',e.admin_id,'recordedAt',e.metadata->'recordedAt',
          'decision',e.metadata#>'{request,decision}','reason',e.metadata#>'{request,reason}',
          'caseId',e.metadata#>'{request,caseId}') AS data
        FROM public.admin_audit_logs e WHERE $${args+7}::boolean AND ${events} AND e.target_id=s.id
          AND (${currentRevision} OR e.metadata->>'credentialRevisionId' IS NULL)
        ORDER BY ${decisionOrder} LIMIT 1
      ) latest ON true
      ORDER BY s.created_at DESC,s.id DESC`, values)).rows;
  }

  private async project(c: PoolClient, rows: SourceRow[], asOf: string) {
    const projections = rows.map(row => projectOperations(row, asOf));
    const keys = projections.flatMap((projection, index) => projection.operations.indicators
      .map(item => ({ id: rows[index].id, key: item.reviewKey })));
    if (!keys.length) return projections;
    const result = await c.query<{ key: string }>(`SELECT k.key FROM jsonb_to_recordset($1::jsonb) AS k(id uuid,key text)
      WHERE EXISTS (SELECT 1 FROM public.admin_audit_logs e WHERE ${events} AND e.target_id=k.id
        AND e.action='source.health.acknowledge' AND e.metadata#>>'{request,reviewKey}'=k.key)`, [JSON.stringify(keys)]);
    const acknowledged = new Set(result.rows.map(row => row.key));
    for (const { operations } of projections) {
      for (const item of operations.indicators) item.needsReview = !acknowledged.has(item.reviewKey);
      operations.needsReview = operations.indicators.some(item => item.needsReview);
    }
    return projections;
  }

  private async diagnostics(c: PoolClient, id: string, asOf: string) {
    const result = await c.query(`
      SELECT r.id AS "requestId",e.execution_id AS "executionId",e.public_model AS "publicModel",
        e.observed_outcome->>'status' AS status,e.observed_outcome->>'reason' AS reason,
        (e.observed_outcome->>'http_status')::integer AS "upstreamHttpStatus",
        e.observed_outcome->>'recorded_at' AS "recordedAt",e.late_evidence AS late,
        (e.observed_outcome->>'applied_to_request')::boolean AS "appliedToRequest",e.intent_committed AS intent
      FROM public.api_requests r JOIN public.subscription_execution_usage e ON e.request_id=r.id
      WHERE r.source_id=$1 AND r.created_at>$2::timestamptz-interval '168 hours' AND r.created_at<=$2
        AND e.source_id=r.source_id AND e.synthetic AND e.observed_outcome IS NOT NULL
      ORDER BY r.created_at DESC,r.id DESC LIMIT 5`, [id, asOf]);
    return result.rows.map(({ intent, ...outcome }) => ({ ...outcome, provenance: 'SYNTHETIC_EXECUTION',
      credentialRevisionId: null, signal: intent ? classifyOutcome(outcome.reason, outcome.upstreamHttpStatus) : null }));
  }
}
