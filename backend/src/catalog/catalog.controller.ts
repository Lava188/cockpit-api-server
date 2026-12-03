import { Body, Controller, Get, Param, Patch, Post, Query, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { AdminGuard, AdminTransportGuard, type AdminRequest } from '../admin/auth.js';
import { CatalogManagement } from './catalog.js';
import { EntitlementManagement } from './entitlements.js';

@Controller('admin')
@UseGuards(AdminTransportGuard, AdminGuard)
export class CatalogController {
  constructor(private readonly catalog: CatalogManagement, private readonly entitlements: EntitlementManagement) {}

  @Post('categories')
  createCategory(@Req() request: AdminRequest, @Body() body: unknown) {
    return this.catalog.createCategory(request.admin.id, body);
  }

  @Get('categories')
  listCategories(@Query() query: unknown) {
    return this.catalog.listCategories(query);
  }

  @Get('categories/:categoryId')
  getCategory(@Param('categoryId') categoryId: string) {
    return this.catalog.getCategory(categoryId);
  }

  @Patch('categories/:categoryId')
  updateCategory(@Req() request: AdminRequest, @Param('categoryId') categoryId: string, @Body() body: unknown) {
    return this.catalog.updateCategory(request.admin.id, categoryId, body);
  }

  @Post('products')
  createProduct(@Req() request: AdminRequest, @Body() body: unknown) {
    return this.catalog.createProduct(request.admin.id, body);
  }

  @Get('products')
  listProducts(@Query() query: unknown) {
    return this.catalog.listProducts(query);
  }

  @Get('products/:productId')
  getProduct(@Param('productId') productId: string) {
    return this.catalog.getProduct(productId);
  }

  @Patch('products/:productId')
  updateProduct(@Req() request: AdminRequest, @Param('productId') productId: string, @Body() body: unknown) {
    return this.catalog.updateProduct(request.admin.id, productId, body);
  }

  @Post('products/:productId/service-tiers')
  createTier(@Req() request: AdminRequest, @Param('productId') productId: string, @Body() body: unknown) {
    return this.catalog.createTier(request.admin.id, productId, body);
  }

  @Get('products/:productId/service-tiers')
  listTiers(@Param('productId') productId: string, @Query() query: unknown) {
    return this.catalog.listTiers(productId, query);
  }

  @Get('products/:productId/service-tiers/:tierId')
  getTier(@Param('productId') productId: string, @Param('tierId') tierId: string) {
    return this.catalog.getTier(productId, tierId);
  }

  @Patch('products/:productId/service-tiers/:tierId')
  updateTier(@Req() request: AdminRequest, @Param('productId') productId: string, @Param('tierId') tierId: string, @Body() body: unknown) {
    return this.catalog.updateTier(request.admin.id, productId, tierId, body);
  }

  @Post('products/:productId/models')
  createModel(@Req() request: AdminRequest, @Param('productId') productId: string, @Body() body: unknown) {
    return this.catalog.createModel(request.admin.id, productId, body);
  }

  @Get('products/:productId/models')
  listModels(@Param('productId') productId: string, @Query() query: unknown) {
    return this.catalog.listModels(productId, query);
  }

  @Patch('products/:productId/models/:modelId')
  updateModel(@Req() request: AdminRequest, @Param('productId') productId: string, @Param('modelId') modelId: string, @Body() body: unknown) {
    return this.catalog.updateModel(request.admin.id, productId, modelId, body);
  }

  @Get('sources/:sourceId/model-mappings')
  listMappings(@Param('sourceId') sourceId: string, @Query() query: unknown) {
    return this.catalog.listMappings(sourceId, query);
  }

  @Post('sources/:sourceId/model-mappings')
  createMapping(@Req() request: AdminRequest, @Param('sourceId') sourceId: string, @Body() body: unknown) {
    throw new ServiceUnavailableException();
  }

  @Patch('sources/:sourceId/model-mappings/:modelId')
  updateMapping(@Req() request: AdminRequest, @Param('sourceId') sourceId: string, @Param('modelId') modelId: string, @Body() body: unknown) {
    throw new ServiceUnavailableException();
  }

  @Post('products/:productId/models/:modelId/tariffs')
  createTariff(): never { throw new ServiceUnavailableException(); }

  @Get('products/:productId/models/:modelId/tariffs')
  listTariffs(@Param('productId') productId: string, @Param('modelId') modelId: string, @Query() query: unknown) {
    return this.catalog.listTariffs(productId, modelId, query);
  }

  @Post('products/:productId/plans')
  createPlan(@Req() request: AdminRequest, @Param('productId') productId: string, @Body() body: unknown) {
    return this.catalog.createPlan(request.admin.id, productId, body);
  }

  @Get('products/:productId/plans')
  listPlans(@Param('productId') productId: string, @Query() query: unknown) {
    return this.catalog.listPlans(productId, query);
  }

  @Get('plans/:planId')
  getPlan(@Param('planId') planId: string) {
    return this.catalog.getPlan(planId);
  }

  @Patch('plans/:planId')
  updatePlan(@Req() request: AdminRequest, @Param('planId') planId: string, @Body() body: unknown) {
    return this.catalog.updatePlan(request.admin.id, planId, body);
  }

  @Post('plans/:planId/versions')
  publishVersion(@Req() request: AdminRequest, @Param('planId') planId: string, @Body() body: unknown) {
    return this.catalog.publishVersion(request.admin.id, planId, body);
  }

  @Get('plans/:planId/versions')
  listVersions(@Param('planId') planId: string, @Query() query: unknown) {
    return this.catalog.listVersions(planId, query);
  }

  @Get('plans/:planId/versions/:versionId')
  getVersion(@Param('planId') planId: string, @Param('versionId') versionId: string) {
    return this.catalog.getVersion(planId, versionId);
  }

  @Post('plans/:planId/versions/:versionId/retire')
  retireVersion(@Req() request: AdminRequest, @Param('planId') planId: string, @Param('versionId') versionId: string, @Body() body: unknown) {
    return this.catalog.retireVersion(request.admin.id, planId, versionId, body);
  }

  @Post('customers/:customerId/entitlements')
  grant(@Req() request: AdminRequest, @Param('customerId') customerId: string, @Body() body: unknown) {
    throw new ServiceUnavailableException();
  }

  @Get('entitlements')
  allEntitlements(@Query() query: unknown) { return this.entitlements.list(query); }

  @Get('customers/:customerId/entitlements')
  list(@Param('customerId') customerId: string, @Query() query: unknown) {
    return this.entitlements.list(query, customerId);
  }

  @Get('customers/:customerId/entitlements/:entitlementId')
  get(@Param('customerId') customerId: string, @Param('entitlementId') entitlementId: string) {
    return this.entitlements.get(customerId, entitlementId);
  }

  @Post('customers/:customerId/entitlements/:entitlementId/activate')
  activate(): never { throw new ServiceUnavailableException(); }

  @Post('customers/:customerId/entitlements/:entitlementId/revoke')
  revoke(@Req() request: AdminRequest, @Param('customerId') customerId: string, @Param('entitlementId') entitlementId: string, @Body() body: unknown) {
    return this.entitlements.revoke(request.admin.id, customerId, entitlementId, body);
  }

  @Get('customers/:customerId/entitlements/:entitlementId/ledger')
  ledger(@Param('customerId') customerId: string, @Param('entitlementId') entitlementId: string, @Query() query: unknown) {
    return this.entitlements.ledger(customerId, entitlementId, query);
  }

  @Post('customers/:customerId/entitlements/:entitlementId/adjustments')
  adjust(): never { throw new ServiceUnavailableException(); }

  @Patch('customers/:customerId/api-keys/:apiKeyId/policy')
  updatePolicy(@Req() request: AdminRequest, @Param('customerId') customerId: string, @Param('apiKeyId') apiKeyId: string, @Body() body: unknown) {
    return this.entitlements.updatePolicy(request.admin.id, customerId, apiKeyId, body);
  }
}
