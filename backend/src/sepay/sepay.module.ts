import {
  BadRequestException, Body, Controller, Get, Headers, HttpCode, Module, Param, Post, Query, Req, Res,
  ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { fileURLToPath } from 'node:url';
import { AdminModule } from '../admin/admin.module.js';
import { AdminGuard, AdminTransportGuard, type AdminRequest } from '../admin/auth.js';
import { ApiKeysModule } from '../api-keys/api-keys.module.js';
import { SourceConnectionModule } from '../sources/source-connection.module.js';
import { SePayCheckoutService } from './service.js';

function object(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException();
  return body as Record<string, unknown>;
}

@Controller('shop')
class StorefrontController {
  constructor(private readonly checkout: SePayCheckoutService) {}

  private asset(response: Response, name: string) {
    if (!this.checkout.enabled) throw new ServiceUnavailableException();
    response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https://vietqr.app; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.sendFile(fileURLToPath(new URL(`../../storefront/${name}`, import.meta.url)), { cacheControl: false });
  }

  @Get() page(@Res() response: Response) { this.asset(response, 'index.html'); }
  @Get('storefront.css') css(@Res() response: Response) { this.asset(response, 'storefront.css'); }
  @Get('storefront.js') script(@Res() response: Response) { this.asset(response, 'storefront.js'); }

  @Get('api/catalog') catalog() { return this.checkout.catalog('web'); }

  @Post('api/orders') create(@Body() body: unknown) {
    const { planId, requestId } = object(body);
    if (typeof planId !== 'string' || typeof requestId !== 'string') throw new BadRequestException();
    return this.checkout.createWeb(planId, requestId);
  }

  @Get('api/orders/:reference')
  order(@Param('reference') reference: string, @Headers('authorization') authorization?: string) {
    return this.checkout.lookupWeb(reference, authorization);
  }
}

@Controller('payments/sepay')
class SePayWebhookController {
  constructor(private readonly checkout: SePayCheckoutService) {}

  @Post('webhook') @HttpCode(200)
  receive(@Req() request: Request, @Headers('x-sepay-timestamp') timestamp: unknown,
    @Headers('x-sepay-signature') signature: unknown) {
    return this.checkout.webhook(request.body, timestamp, signature);
  }
}

@Controller('admin/sepay')
@UseGuards(AdminTransportGuard, AdminGuard)
class SePayAdminController {
  constructor(private readonly checkout: SePayCheckoutService) {}

  @Get('plan-prices') planPrices() { return this.checkout.adminPlanPrices(); }

  @Post('plan-prices/:id') @HttpCode(200)
  setPlanPrice(@Req() r: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.checkout.setPlanPrice(r.admin.id, id, object(body));
  }

  @Get('autobuy') autoBuy(@Req() r: AdminRequest) { return this.checkout.autoBuySettings(r.admin.id); }

  @Post('autobuy') @HttpCode(200)
  setAutoBuy(@Req() r: AdminRequest, @Body() body: unknown) { return this.checkout.setAutoBuy(r.admin.id, object(body)); }

  @Get('payouts') payout(@Req() r: AdminRequest, @Query() query: Record<string, unknown>) {
    return this.checkout.payoutLookup(r.admin.id, query);
  }

  @Get('review') review(@Req() r: AdminRequest, @Query() query: Record<string, unknown>) { return this.checkout.review(r.admin.id, query); }

  @Post('orders/:reference/:action') @HttpCode(200)
  update(@Req() r: AdminRequest, @Param('reference') reference: string, @Param('action') action: string,
    @Body() body: unknown) {
    return this.checkout.action(reference, action, r.admin.id, object(body ?? {}));
  }

  @Post('transfers/:action') @HttpCode(200)
  refund(@Req() r: AdminRequest, @Param('action') action: string, @Body() body: unknown) {
    return this.checkout.refund(action, r.admin.id, object(body));
  }
}

@Module({
  imports: [AdminModule, ApiKeysModule, SourceConnectionModule],
  controllers: [StorefrontController, SePayWebhookController, SePayAdminController],
  providers: [SePayCheckoutService], exports: [SePayCheckoutService],
})
export class SePayModule {}
