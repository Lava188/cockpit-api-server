import { Controller, Get, Module, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ApiKeysModule, ApiKeyGuard } from '../api-keys/api-keys.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { SecurityModule, ClientRateGuard } from '../security/security.module.js';

@Controller('v1')
@UseGuards(ApiKeyGuard, ClientRateGuard)
export class GatewayController {
  @Get('models')
  catalog(): never { throw new ServiceUnavailableException(); }

  @Post('responses')
  respond(): never { throw new ServiceUnavailableException(); }
}

@Controller()
class HealthController { @Get('health') get() { return { status: 'ok' }; } }

@Module({ imports: [ApiKeysModule, UsageModule, SecurityModule], controllers: [GatewayController, HealthController] })
export class GatewayModule {}
