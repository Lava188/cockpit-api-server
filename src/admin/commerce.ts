import { Controller, Get, Injectable, Param, Query, UseGuards } from '@nestjs/common';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { AdminGuard, AdminTransportGuard } from './auth.js';
import { AdminDatabase } from './database.js';
import { businessError } from './mutation.js';
import * as v from './validation.js';

@Injectable()
export class CommerceReads {
  constructor(private readonly db: AdminDatabase, private readonly policy: UpstreamPolicy) {}

  async inventory(id: string, query: unknown) {
    const plan=v.uuid(id);
    v.object(query,[]);
    const approved=this.policy.approvedBaseUrls();
    try {
      return (await this.db.pool.query('SELECT public.commerce_public_stock($1,$2) AS result',[plan,approved])).rows[0].result;
    } catch (error) { businessError(error); }
  }

  orders(query: unknown, blockingOnly=false) {
    const {limit,offset}=v.page(v.object(query,['limit','offset']));
    return this.read(null,limit,offset,blockingOnly);
  }

  order(id: string, query: unknown) {
    v.object(query,[]);
    return this.read(v.uuid(id),1,0,false);
  }

  private async read(id: string|null, limit:number, offset:number, blockingOnly:boolean) {
    try {
      return (await this.db.pool.query('SELECT public.commerce_orders_read($1,$2,$3,$4) AS result',
        [id,limit,offset,blockingOnly])).rows[0].result;
    } catch (error) { businessError(error); }
  }
}

@Controller('admin')
@UseGuards(AdminTransportGuard,AdminGuard)
export class CommerceReadController {
  constructor(private readonly commerce: CommerceReads) {}

  @Get('plans/:planId/inventory')
  inventory(@Param('planId') id:string,@Query() query:unknown) { return this.commerce.inventory(id,query); }

  @Get('orders')
  orders(@Query() query:unknown) { return this.commerce.orders(query); }

  @Get('orders/:orderId')
  order(@Param('orderId') id:string,@Query() query:unknown) { return this.commerce.order(id,query); }

  @Get('inventory/reservations')
  reservations(@Query() query:unknown) { return this.commerce.orders(query,true); }
}
