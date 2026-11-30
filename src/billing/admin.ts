import { Controller, Get, Injectable, NotFoundException, Param, Post, Query, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { AdminDatabase } from '../admin/database.js';
import { AdminGuard, AdminTransportGuard } from '../admin/auth.js';
import * as v from '../admin/validation.js';
@Injectable()
export class BillingManagement {
 constructor(private readonly db:AdminDatabase) {}
 async list(input:unknown) {
  const q=v.object(input,['customerId','entitlementId','requestId','sourceId','reason','limit','offset']);
  const {limit,offset}=v.page(q); const values:unknown[]=[];const where=["a.billing_status='RECONCILIATION_REQUIRED'"];
  for(const [key,col] of [['customerId','client_id'],['entitlementId','entitlement_id'],['requestId','request_id'],['sourceId','source_id']]) {
    if(q[key]!==undefined) {values.push(v.uuid(q[key]));where.push(`b.${col}=$${values.length}`);}
  }
  if(q.reason!==undefined) {values.push(v.text(q.reason,100));where.push(`b.reason=$${values.length}`);}
  values.push(limit,offset);
  const {rows}=await this.db.pool.query(`SELECT b.*,a.status,a.billing_status FROM public.request_billing b JOIN public.api_requests a ON a.id=b.request_id WHERE ${where.join(' AND ')} ORDER BY b.execution_deadline,b.request_id LIMIT $${values.length-1} OFFSET $${values.length}`,values);
  return {data:rows,limit,offset};
 }
 async detail(id:string) {
  id=v.uuid(id);
  const row=(await this.db.pool.query('SELECT b.*,a.status,a.billing_status,a.input_tokens,a.output_tokens FROM public.request_billing b JOIN public.api_requests a ON a.id=b.request_id WHERE b.request_id=$1',[id])).rows[0];
  if(!row) throw new NotFoundException();
  const evidence=(await this.db.pool.query('SELECT * FROM public.billing_evidence WHERE request_id=$1 ORDER BY id',[id])).rows;
  const resolutions=(await this.db.pool.query('SELECT * FROM public.billing_resolutions WHERE request_id=$1',[id])).rows;
  return {...row,evidence:evidence.map(e=>({...e,late:row.finalized_at!==null && e.observed_at>row.finalized_at})),has_conflicting_usage:evidence.some(e=>e.input_tokens!==evidence[0]?.input_tokens || e.output_tokens!==evidence[0]?.output_tokens),resolutions};
 }
}
@Controller('admin/billing/reconciliation')
@UseGuards(AdminTransportGuard,AdminGuard)
export class BillingController {
 constructor(private readonly billing:BillingManagement) {}
 @Get() list(@Query() q:unknown) {return this.billing.list(q);}
 @Get(':requestId') detail(@Param('requestId') id:string) {return this.billing.detail(id);}
 @Post(':requestId/resolve') resolve(): never { throw new ServiceUnavailableException(); }
}
