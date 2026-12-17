import { BillingController, BillingManagement } from '../billing/admin.js';
import { CatalogController } from '../catalog/catalog.controller.js';
import { CatalogManagement } from '../catalog/catalog.js';
import { EntitlementManagement } from '../catalog/entitlements.js';
import { DatabaseModule } from '../database/database.module.js';
import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Query, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ApiKeysModule } from '../api-keys/api-keys.module.js';
import { ClientsModule } from '../clients/clients.module.js';
import { SourceConnectionModule } from '../sources/source-connection.module.js';
import { AdminDatabase } from './database.js';
import { AdminAuthController, AdminAuthService, AdminGuard, AdminTransportGuard, type AdminRequest } from './auth.js';
import { AdminManagement } from './management.js';
import { SourceIdentityController, SourceIdentityManagement } from './source-identity.js';
import { CommerceReadController, CommerceReads } from './commerce.js';
import { SourceOperations } from './source-operations.js';
import { SourceLifecycle } from './source-lifecycle.js';
import { ProcurementAdmin, ProcurementController } from '../procurement/admin.js';
import { ProcurementAlertSender, ProcurementOperations, ProcurementOperationsController } from '../procurement/alerts.js';
import { ProcurementAutoImporter } from '../procurement/auto-import.js';
import { ProcurementCatalog, ProcurementCatalogController } from '../procurement/catalog.js';
import { ProcurementResolutions, ProcurementResolutionsController } from '../procurement/resolutions.js';
import { ConnectorsAdmin, ConnectorsAdminController, PROFILE_VALIDATOR } from '../procurement/connectors-admin.js';
import { validateProfile } from '../procurement/profile/engine/index.js';
@Controller('admin')
@UseGuards(AdminTransportGuard,AdminGuard)
export class AdminController {
  constructor(private readonly service:AdminManagement,private readonly operations:SourceOperations,private readonly lifecycle:SourceLifecycle) {}
  @Post('customers') createCustomer(@Req() r:AdminRequest,@Body() b:unknown) { return this.service.createCustomer(r.admin.id,b); }
  @Get('customers') customers(@Query() q:unknown) { return this.service.listCustomers(q); }
  @Get('customers/:customerId') customer(@Param('customerId') id:string) { return this.service.getCustomer(id); }
  @Patch('customers/:customerId') update(@Req() r:AdminRequest,@Param('customerId') id:string,@Body() b:unknown) { return this.service.updateCustomer(r.admin.id,id,b); }
  @Post('customers/:customerId/api-keys') issue(@Req() r:AdminRequest,@Param('customerId') id:string,@Body() b:unknown) { return this.service.issueKey(r.admin.id,id,b); }
  @Get('api-keys') allKeys(@Query() q:unknown) { return this.service.listKeys(q); }
  @Get('customers/:customerId/api-keys') keys(@Param('customerId') id:string,@Query() q:unknown) { return this.service.listKeys(q,id); }
  @Post('customers/:customerId/api-keys/:apiKeyId/revoke') revoke(@Req() r:AdminRequest,@Param('customerId') id:string,@Param('apiKeyId') key:string,@Body() b:unknown) { return this.service.revokeKey(r.admin.id,id,key,b); }
  @Post('sources') import(@Req() r:AdminRequest,@Body() b:unknown) { return this.service.importSource(r.admin.id,b); }
  @Post('sources/validate-and-save') @HttpCode(200)
  validateAndSaveSource(@Req() r:AdminRequest,@Body() b:unknown) { return this.service.validateAndSaveSource(r.admin.id,b); }
  @Get('sources') sources(@Query() q:unknown) { return this.service.listSources(q); }
  @Get('sources/approved-endpoints') endpoints() { return this.service.approvedEndpoints(); }
  @Get('sources/:sourceId') source(@Param('sourceId') id:string) { return this.service.getSource(id); }
  @Get('sources/:sourceId/lifecycle') sourceLifecycle(@Param('sourceId') id:string) { return this.lifecycle.read(id); }
  @Patch('sources/:sourceId') editSource(@Req() r:AdminRequest,@Param('sourceId') id:string,@Body() b:unknown) {
    return this.lifecycle.edit(r.admin.id,r.admin.sessionId,id,b);
  }
  @Post('sources/:sourceId/enable') @HttpCode(200)
  enableSource(@Req() r:AdminRequest,@Param('sourceId') id:string,@Body() b:unknown) { return this.lifecycle.enable(r.admin.id,r.admin.sessionId,id,b); }
  @Post('sources/:sourceId/restore-allocated')
  restoreAllocatedSource(@Req() r:AdminRequest,@Param('sourceId') id:string,@Body() b:unknown) {
    return this.lifecycle.restoreAllocated(r.admin.id,id,b);
  }
  @Delete('sources/:sourceId') deleteSource(@Req() r:AdminRequest,@Param('sourceId') id:string,@Body() b:unknown) {
    return this.lifecycle.remove(r.admin.id,id,b);
  }
  @Post('sources/:sourceId/discovery') @HttpCode(200)
  fetchSourceModels(@Req() r:AdminRequest,@Param('sourceId') id:string,@Body() b:unknown) { return this.service.fetchSourceModels(r.admin.id,r.admin.sessionId,id,b); }
  @Post('sources/:sourceId/remediate-internal-onboarding') @HttpCode(200)
  remediateSource(@Req() r:AdminRequest,@Param('sourceId') id:string,@Body() b:unknown) { return this.service.remediateSource(r.admin.id,id,b); }
  @Post('sources/:sourceId/internal-model-discovery') @HttpCode(200)
  discoverSourceModel(@Req() r:AdminRequest,@Param('sourceId') id:string,@Body() b:unknown) { return this.service.discoverSourceModel(r.admin.id,id,b); }
  @Post('sources/:sourceId/health/reviews') @HttpCode(200)
  reviewSource(@Req() r:AdminRequest,@Param('sourceId') id:string,@Body() b:unknown) { return this.operations.review(r.admin.id,id,b); }
  @Post('sources/:sourceId/disable') disable(@Req() r:AdminRequest,@Param('sourceId') id:string,@Body() b:unknown) { return this.service.disableSource(r.admin.id,id,b); }
  @Get('customers/:customerId/sources') assignments(@Param('customerId') id:string,@Query() q:unknown) { return this.service.assignments(id,q); }
  @Post('customers/:customerId/sources') assign(@Req() r:AdminRequest,@Param('customerId') id:string,@Body() b:unknown) { throw new ServiceUnavailableException(); }
  @Post('customers/:customerId/sources/import-and-assign') direct(@Req() r:AdminRequest,@Param('customerId') id:string,@Body() b:unknown) { throw new ServiceUnavailableException(); }
  @Post('customers/:customerId/sources/:assignmentId/replace') replace(@Req() r:AdminRequest,@Param('customerId') id:string,@Param('assignmentId') a:string,@Body() b:unknown) { throw new ServiceUnavailableException(); }
  @Post('customers/:customerId/sources/:assignmentId/end') end(@Req() r:AdminRequest,@Param('customerId') id:string,@Param('assignmentId') a:string,@Body() b:unknown) { throw new ServiceUnavailableException(); }
  @Get('usage') usage(@Query() q:unknown) { return this.service.usage(q); }
  @Get('customers/:customerId/usage') customerUsage(@Param('customerId') id:string,@Query() q:unknown) { return this.service.usage(q,id); }
  @Get('audit-logs') audit(@Query() q:unknown) { return this.service.audits(q); }
  @Get('audit-actors') auditActors(@Query() q:unknown) { return this.service.auditActors(q); }
  @Get('audit-logs/:auditId') auditDetail(@Param('auditId') id:string) { return this.service.auditDetail(id); }
}
@Module({imports:[ApiKeysModule,ClientsModule,SourceConnectionModule,DatabaseModule],
  providers:[BillingManagement,AdminDatabase,AdminAuthService,AdminGuard,AdminTransportGuard,AdminManagement,CatalogManagement,
    EntitlementManagement,SourceIdentityManagement,CommerceReads,SourceOperations,SourceLifecycle,ProcurementAdmin,ProcurementCatalog,
    ProcurementOperations,ProcurementAlertSender,ProcurementAutoImporter,ProcurementResolutions,ConnectorsAdmin,
    // Task 3.10: replaced by the profile engine's validateProfile when it is merged.
    {provide:PROFILE_VALIDATOR,useValue:{validate:validateProfile}}],
  controllers:[BillingController,AdminAuthController,AdminController,CatalogController,SourceIdentityController,CommerceReadController,ProcurementController,ProcurementCatalogController,ProcurementOperationsController,ProcurementResolutionsController,ConnectorsAdminController],
  exports:[AdminDatabase,AdminAuthService]})
export class AdminModule {}
