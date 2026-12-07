import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureHttpApp } from './http-application.js';
export { configureHttpApp } from './http-application.js';
export async function createApp({ shutdownHooks = true } = {}) {
  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error', 'warn'],
    abortOnError: shutdownHooks });
  return configureHttpApp(app,{ shutdownHooks });
}
