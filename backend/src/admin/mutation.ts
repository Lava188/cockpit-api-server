import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AdminDatabase } from './database.js';
import type { Input } from './validation.js';

export class AdminActionConflict extends ConflictException {
  constructor(readonly reason: 'customer_disabled'|'entitlement_outside_customer'|'package_key_scope'
    |'grant_customer_disabled'|'grant_package_unavailable'|'grant_source_unavailable'|'grant_selected_source_unavailable'
    |'source_restore_unavailable') {
    super(reason);
  }
}

export function businessError(error: unknown): never {
  const code=(error as {code?:string})?.code;
  if (code==='23514' && error instanceof Error && error.message==='Immutable fulfillment key scope')
    throw new AdminActionConflict('package_key_scope');
  if (code==='23514' && error instanceof Error && error.message==='Source restoration requires a current authorized allocation')
    throw new AdminActionConflict('source_restore_unavailable');
  if (['23505','23514','40P01','40001'].includes(code ?? '')) throw new ConflictException('Operation conflict');
  if (code==='23503' || code==='P0002') throw new NotFoundException();
  if (code==='22023' || code==='22003' || code==='23502') throw new BadRequestException();
  throw error;
}

export async function auditedMutation<T>(db: AdminDatabase, actor: string, action: string, target: string,
  run: (c:PoolClient)=>Promise<{id:string;result:T;metadata?:Input;replayed?:boolean;auditId?:string}>) {
  try {
    return await db.transaction(async c=>{
      const operation=await run(c);
      if (!operation.replayed) {
        await c.query('INSERT INTO public.admin_audit_logs(id,admin_id,action,target_type,target_id,metadata) VALUES($1,$2,$3,$4,$5,$6)',
          [operation.auditId ?? randomUUID(),actor,action,target,operation.id,JSON.stringify(operation.metadata ?? {})]);
      }
      return operation.result;
    });
  } catch (error) {
    businessError(error);
  }
}
