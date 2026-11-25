import { ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';

/** Serialize multi-row coverage changes before taking Customer, assignment or Source row locks. */
export async function lockCoverage(connection: PoolClient) {
  await connection.query('SELECT pg_advisory_xact_lock(725190133)');
}

export async function coveredModels(connection: PoolClient, customerId: string, checkedAt: string, approvedBases: string[]) {
  const result=await connection.query<{models:string[]}>(
    'SELECT public.catalog_covered_models($1,$2,$3) AS models',[customerId,checkedAt,approvedBases]
  );
  return result.rows[0].models;
}

export async function assertCoveragePreserved(connection: PoolClient, customerId: string, checkedAt: string, approvedBases: string[], before: string[]) {
  const result=await connection.query<{preserved:boolean}>(
    'SELECT public.catalog_covered_models($1,$2,$3) @> $4::uuid[] AS preserved',[customerId,checkedAt,approvedBases,before]
  );
  if (!result.rows[0].preserved) throw new ConflictException('Replacement would remove active model coverage');
}
