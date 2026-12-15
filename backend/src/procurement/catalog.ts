import { Body, Controller, Get, Injectable, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AdminGuard, AdminTransportGuard, type AdminRequest } from '../admin/auth.js';
import { AdminDatabase } from '../admin/database.js';
import { auditedMutation, businessError } from '../admin/mutation.js';
import * as v from '../admin/validation.js';
import { ConnectorRegistry, type CatalogTarget } from './connector.js';
import { ProcurementRefusal } from './errors.js';

// Task 3.8: supplier catalog, catalog-backed offers, daily spend cap and manual purchases.
// Every write goes through an audited SECURITY DEFINER function; the Backend never purchases here.

const code = (value: unknown) => {
  const text = v.text(value, 40);
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(text)) return v.invalid();
  return text;
};
const ref = (value: unknown) => {
  const text = v.text(value, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(text)) return v.invalid();
  return text;
};
const label = (value: unknown, max: number) => {
  const text = v.text(value, max);
  if (/[\u0000-\u001f\u007f]/.test(text)) return v.invalid();
  return text;
};
const optionalLabel = (value: unknown, max: number) => value === undefined || value === null || value === '' ? null : label(value, max);
const money = (value: unknown, allowZero = true) => {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,17})$/.test(value) || (!allowZero && value === '0')) return v.invalid();
  return value;
};
const currency = (value: unknown) => {
  if (typeof value !== 'string' || !/^[A-Z][A-Z0-9]{2,7}$/.test(value)) return v.invalid();
  return value;
};
const website = (value: unknown) => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const text = v.text(value, 300);
  let url: URL;
  try { url = new URL(text); } catch { return v.invalid(); }
  if (url.protocol !== 'https:' || url.username || url.password) return v.invalid();
  return text;
};

// Database refusals the Admin can act on, as fixed codes (never raw database text).
const refusals: [RegExp, string][] = [
  [/^Supplier code already exists$/, 'SUPPLIER_CODE_TAKEN'],
  [/^Supplier identity is immutable$/, 'SUPPLIER_IDENTITY_IMMUTABLE'],
  [/^Manual suppliers have no accounts$/, 'MANUAL_SUPPLIER'],
  [/^Account already exists$/, 'ACCOUNT_EXISTS'],
  [/^Wallet currency is immutable$/, 'WALLET_CURRENCY_IMMUTABLE'],
  [/^Catalog is synchronized from the supplier$/, 'CATALOG_SYNC_OWNED'],
  [/^Manual suppliers are not synchronized$/, 'MANUAL_SUPPLIER'],
  [/^Duplicate catalog code$/, 'CATALOG_DUPLICATE_CODE'],
  [/^Stale catalog snapshot$/, 'CATALOG_SNAPSHOT_STALE'],
  [/^Emergency connection stop$/, 'EMERGENCY_CONNECTION_STOP'],
  [/^Catalog item is not available$/, 'CATALOG_UNAVAILABLE'],
  [/^Plan versions must belong to the product$/, 'PLAN_VERSION_MISMATCH'],
  [/^Adapter policy unavailable$/, 'ADAPTER_POLICY_UNAVAILABLE'],
  [/^An offer already exists for this catalog item$/, 'OFFER_EXISTS'],
  [/^Offer template is immutable$/, 'OFFER_TEMPLATE_IMMUTABLE'],
  [/^Catalog item cannot be approved$/, 'CATALOG_UNAVAILABLE'],
  [/^Catalog price changed again$/, 'CATALOG_PRICE_CHANGED'],
  [/^Currency must match the offer$/, 'CURRENCY_MISMATCH'],
  [/^Purchase time out of range$/, 'PURCHASE_TIME_OUT_OF_RANGE'],
  [/^Payment reference already recorded with different details$/, 'PAYMENT_REF_CONFLICT'],
  [/^Source already linked to another purchase$/, 'SOURCE_ALREADY_LINKED'],
  [/^Source does not match the purchase$/, 'SOURCE_MISMATCH'],
  [/^All purchased items are already linked$/, 'PURCHASE_FULLY_LINKED'],
  [/^Manual purchase slot is occupied$/, 'PURCHASE_ORDINAL_OCCUPIED'],
];
function refuse(error: unknown): never {
  const message = error instanceof Error ? error.message : '';
  for (const [pattern, reason] of refusals) if (pattern.test(message)) throw new ProcurementRefusal(reason);
  businessError(error);
}

@Injectable()
export class ProcurementCatalog {
  private registry?: ConnectorRegistry;
  constructor(private readonly db: AdminDatabase) {}

  private connectors() {
    if (!this.registry) {
      try { this.registry = new ConnectorRegistry(process.env); }
      catch { throw new ProcurementRefusal('CONNECTOR_NOT_CONFIGURED', 503); }
    }
    return this.registry;
  }

  private mutate<T>(actor: string, action: string, target: string, run: Parameters<typeof auditedMutation<T>>[4]) {
    return auditedMutation<T>(this.db, actor, action, target, async c => {
      try { return await run(c); } catch (error) { refuse(error); }
    });
  }

  async view(query: unknown) {
    const input = v.object(query ?? {}, ['limit']);
    const { rows } = await this.db.pool.query('SELECT public.procurement_catalog_view($1) AS result',
      [v.integer(input.limit, 50, 1, 200)]).catch(businessError);
    return { ...rows[0].result, connectors: this.connectorNames() };
  }

  private connectorNames() {
    try { return this.connectors().configured; } catch { return []; }
  }

  async createSupplier(actor: string, input: unknown) {
    const body = v.object(input, ['code', 'name', 'websiteUrl', 'purchaseMode', 'connector', 'environment']);
    const mode = v.enumeration(body.purchaseMode, ['API', 'MANUAL']);
    const fields = {
      code: code(body.code), name: label(body.name, 120), websiteUrl: website(body.websiteUrl) ?? null, purchaseMode: mode,
      environment: v.enumeration(body.environment, ['FIXTURE', 'SANDBOX', 'LIVE']),
      ...(mode === 'API' ? { connector: code(body.connector) } : {}),
    };
    if (mode === 'API' && fields.connector === 'manual') return v.invalid();
    if (mode === 'MANUAL' && body.connector !== undefined) return v.invalid();
    return this.mutate(actor, 'procurement.supplier.create', 'procurement_supplier', async c => {
      const result = (await c.query('SELECT public.procurement_admin_save_supplier($1,NULL,$2) AS result', [actor, fields])).rows[0].result;
      return { id: result.id, result, metadata: fields };
    });
  }

  async updateSupplier(actor: string, id: string, input: unknown) {
    const supplier = v.uuid(id);
    const body = v.object(input, ['name', 'websiteUrl']);
    const fields: Record<string, unknown> = {};
    if (body.name !== undefined) fields.name = label(body.name, 120);
    if (body.websiteUrl !== undefined) fields.websiteUrl = website(body.websiteUrl);
    if (!Object.keys(fields).length) return v.invalid();
    return this.mutate(actor, 'procurement.supplier.update', 'procurement_supplier', async c => {
      const result = (await c.query('SELECT public.procurement_admin_save_supplier($1,$2,$3) AS result', [actor, supplier, fields])).rows[0].result;
      return { id: supplier, result, metadata: fields };
    });
  }

  async addAccount(actor: string, id: string, input: unknown) {
    const supplier = v.uuid(id);
    const body = v.object(input, ['walletRef', 'currency', 'minorScale', 'accountRef', 'label']);
    const fields = { walletRef: ref(body.walletRef), currency: currency(body.currency), minorScale: v.integer(body.minorScale, -1, 0, 8),
      accountRef: ref(body.accountRef), label: label(body.label, 120) };
    return this.mutate(actor, 'procurement.account.create', 'procurement_account', async c => {
      const result = (await c.query('SELECT public.procurement_admin_add_account($1,$2,$3) AS result', [actor, supplier, fields])).rows[0].result;
      return { id: result.id, result, metadata: { supplierId: supplier, ...fields } };
    });
  }

  async saveCatalogItem(actor: string, id: string, input: unknown) {
    const supplier = v.uuid(id);
    const body = v.object(input, ['category', 'code', 'title', 'unitMinor', 'currency', 'minorScale', 'minQuantity', 'maxQuantity', 'available']);
    const fields = {
      category: label(body.category, 80), code: ref(body.code), title: label(body.title, 160), unitMinor: money(body.unitMinor),
      currency: currency(body.currency), minorScale: v.integer(body.minorScale, -1, 0, 8),
      minQuantity: v.integer(body.minQuantity, 1, 1, 1000), maxQuantity: v.integer(body.maxQuantity, 1000, 1, 1000),
      available: body.available === undefined ? true : v.boolean(body.available),
    };
    if (fields.maxQuantity < fields.minQuantity) return v.invalid();
    return this.mutate(actor, 'procurement.catalog.save', 'procurement_catalog_item', async c => {
      const result = (await c.query('SELECT public.procurement_admin_save_catalog_item($1,$2,$3) AS result', [actor, supplier, fields])).rows[0].result;
      return { id: result.id, result, metadata: { supplierId: supplier, ...fields } };
    });
  }

  // Reads the supplier listing through its connector, then stores it. Read-only towards the supplier.
  async syncCatalog(actor: string, id: string) {
    const supplier = v.uuid(id);
    const { rows } = await this.db.pool.query('SELECT public.procurement_catalog_target($1) AS result', [supplier]).catch(businessError);
    const target = rows[0]?.result as (CatalogTarget & { emergencyStop: boolean; purchaseMode: string; startedAt: string }) | null;
    if (!target) throw new NotFoundException();
    if (target.purchaseMode !== 'API') throw new ProcurementRefusal('MANUAL_SUPPLIER');
    if (target.emergencyStop) throw new ProcurementRefusal('EMERGENCY_CONNECTION_STOP');
    if (!this.connectors().configured.includes(target.connector)) throw new ProcurementRefusal('CONNECTOR_NOT_CONFIGURED', 503);
    let listing;
    try { listing = await this.connectors().get(target.connector).catalog(target, AbortSignal.timeout(15000)); }
    catch { throw new ProcurementRefusal('SUPPLIER_CATALOG_UNAVAILABLE', 503); }
    const items = listing.items.map(item => ({ ...item, unitMinor: item.unitMinor.toString() }));
    return this.mutate(actor, 'procurement.catalog.sync', 'procurement_supplier', async c => {
      const result = (await c.query('SELECT public.procurement_sync_catalog($1,$2,$3,$4) AS result',
        [actor, supplier, JSON.stringify(items), target.startedAt])).rows[0].result;
      return { id: supplier, result, metadata: { supplierId: supplier, ...result } };
    });
  }

  async createOffer(actor: string, input: unknown) {
    const body = v.object(input, ['catalogItemId', 'title', 'productId', 'planVersionIds', 'provider', 'realm', 'adapter',
      'adapterVersion', 'baseUrl', 'models', 'priority']);
    if (!Array.isArray(body.planVersionIds) || !body.planVersionIds.length || body.planVersionIds.length > 32) return v.invalid();
    if (body.models !== undefined && (!Array.isArray(body.models) || body.models.length > 200)) return v.invalid();
    const fields = {
      catalogItemId: v.uuid(body.catalogItemId), title: optionalLabel(body.title, 160), productId: v.uuid(body.productId),
      planVersionIds: body.planVersionIds.map(v.uuid), provider: v.text(body.provider, 200), realm: v.text(body.realm, 200),
      adapter: v.text(body.adapter, 200), adapterVersion: v.integer(body.adapterVersion, -1, 1, 1000000),
      baseUrl: v.text(body.baseUrl, 2048), models: ((body.models as unknown[] | undefined) ?? []).map(m => v.text(m, 200)),
      priority: v.integer(body.priority, 100, 1, 1000),
    };
    return this.mutate(actor, 'procurement.offer.create', 'procurement_offer', async c => {
      const result = (await c.query('SELECT public.procurement_admin_create_offer($1,$2) AS result', [actor, fields])).rows[0].result;
      return { id: result.id, result, metadata: fields };
    });
  }

  async updateOffer(actor: string, id: string, input: unknown) {
    const offer = v.uuid(id);
    const body = v.object(input, ['priority', 'approveCurrentPrice', 'expectedUnitMinor']);
    const fields: Record<string, unknown> = {};
    if (body.priority !== undefined) fields.priority = v.integer(body.priority, 100, 1, 1000);
    if (body.approveCurrentPrice !== undefined) {
      if (v.boolean(body.approveCurrentPrice) !== true) return v.invalid();
      fields.approveCurrentPrice = true;
      fields.expectedUnitMinor = money(body.expectedUnitMinor);
    } else if (body.expectedUnitMinor !== undefined) return v.invalid();
    if (!Object.keys(fields).length) return v.invalid();
    return this.mutate(actor, 'procurement.offer.update', 'procurement_offer', async c => {
      const result = (await c.query('SELECT public.procurement_admin_update_offer($1,$2,$3) AS result', [actor, offer, fields])).rows[0].result;
      return { id: offer, result, metadata: fields };
    });
  }

  async setSpend(actor: string, input: unknown) {
    const body = v.object(input, ['dailyCapMinor', 'currency', 'minorScale', 'periodTimezone']);
    const fields = { dailyCapMinor: money(body.dailyCapMinor, false), currency: currency(body.currency),
      minorScale: v.integer(body.minorScale, -1, 0, 8), periodTimezone: v.text(body.periodTimezone, 64) };
    return this.mutate(actor, 'procurement.spend.set', 'procurement_spend_settings', async c => {
      const result = (await c.query('SELECT public.procurement_admin_set_spend($1,$2) AS result', [actor, fields])).rows[0].result;
      return { id: '00000000-0000-0000-0000-000000000000', result, metadata: fields };
    });
  }

  async recordManualPurchase(actor: string, input: unknown) {
    const body = v.object(input, ['offerId', 'quantity', 'paidMinor', 'currency', 'paymentRef', 'purchasedAt', 'note', 'overCapReason']);
    const fields = {
      offerId: v.uuid(body.offerId), quantity: v.integer(body.quantity, -1, 1, 1000), paidMinor: money(body.paidMinor),
      currency: currency(body.currency), paymentRef: label(body.paymentRef, 120), purchasedAt: v.date(body.purchasedAt),
      note: optionalLabel(body.note, 500), overCapReason: optionalLabel(body.overCapReason, 200),
    };
    return this.mutate(actor, 'procurement.manual_purchase.record', 'procurement_manual_purchase', async c => {
      const result = (await c.query('SELECT public.procurement_record_manual_purchase($1,$2) AS result', [actor, fields])).rows[0].result;
      // Over the daily cap without a reason nothing is written; the Admin sees the day's spend and must add a reason.
      if (!result.ok) throw new ProcurementRefusal(result.reason);
      return { id: result.id, result, replayed: result.replayed === true, metadata: { ...fields, reference: result.reference } };
    });
  }

  async linkManualSource(actor: string, id: string, input: unknown) {
    const purchase = v.uuid(id);
    const body = v.object(input, ['sourceId']);
    const source = v.uuid(body.sourceId);
    return this.mutate(actor, 'procurement.manual_purchase.link', 'procurement_manual_purchase', async c => {
      const result = (await c.query('SELECT public.procurement_link_manual_source($1,$2,$3) AS result', [actor, purchase, source])).rows[0].result;
      return { id: purchase, result, replayed: result.replayed === true, metadata: { sourceId: source, ordinal: result.ordinal } };
    });
  }
}

@Controller('admin/procurement')
@UseGuards(AdminTransportGuard, AdminGuard)
export class ProcurementCatalogController {
  constructor(private readonly catalog: ProcurementCatalog) {}
  @Get('catalog') view(@Query() q: unknown) { return this.catalog.view(q); }
  @Post('suppliers') createSupplier(@Req() r: AdminRequest, @Body() b: unknown) { return this.catalog.createSupplier(r.admin.id, b); }
  @Post('suppliers/:id') updateSupplier(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.catalog.updateSupplier(r.admin.id, id, b);
  }
  @Post('suppliers/:id/accounts') addAccount(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.catalog.addAccount(r.admin.id, id, b);
  }
  @Post('suppliers/:id/catalog-items') saveItem(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.catalog.saveCatalogItem(r.admin.id, id, b);
  }
  @Post('suppliers/:id/sync') sync(@Req() r: AdminRequest, @Param('id') id: string) { return this.catalog.syncCatalog(r.admin.id, id); }
  @Post('offers') createOffer(@Req() r: AdminRequest, @Body() b: unknown) { return this.catalog.createOffer(r.admin.id, b); }
  @Post('offers/:id') updateOffer(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.catalog.updateOffer(r.admin.id, id, b);
  }
  @Post('spend') setSpend(@Req() r: AdminRequest, @Body() b: unknown) { return this.catalog.setSpend(r.admin.id, b); }
  @Post('manual-purchases') record(@Req() r: AdminRequest, @Body() b: unknown) { return this.catalog.recordManualPurchase(r.admin.id, b); }
  @Post('manual-purchases/:id/sources') link(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.catalog.linkManualSource(r.admin.id, id, b);
  }
}
