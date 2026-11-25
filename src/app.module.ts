import { AdminModule } from './admin/admin.module.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GatewayModule } from './gateway/gateway.module.js';
import { validateConfig } from './config.js';
@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateConfig }), GatewayModule, AdminModule] })
export class AppModule {}
