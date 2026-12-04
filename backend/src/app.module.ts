import { AdminModule } from './admin/admin.module.js';
import { OperationsModule } from './admin/operations.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GatewayModule } from './gateway/gateway.module.js';
import { validateConfig } from './config.js';
import { environmentFile } from './environment.js';
@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: environmentFile(), validate: validateConfig }),
  GatewayModule, AdminModule, OperationsModule] })
export class AppModule {}
