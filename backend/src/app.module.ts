import { AdminModule } from './admin/admin.module.js';
import { OperationsModule } from './admin/operations.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GatewayModule } from './gateway/gateway.module.js';
import { telegramPilotDatabase, validateConfig } from './config.js';
import { environmentFile } from './environment.js';
import { TelegramModule } from './telegram/telegram.module.js';
import { SePayModule } from './sepay/sepay.module.js';
@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: environmentFile(),
  ignoreEnvFile: process.env.TELEGRAM_BOT_ENVIRONMENT === 'test' || telegramPilotDatabase(process.env.DATABASE_URL) || telegramPilotDatabase(process.env.ADMIN_DATABASE_URL), validate: validateConfig }),
  GatewayModule, AdminModule, OperationsModule, SePayModule, TelegramModule] })
export class AppModule {}
