import { Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
@Injectable()
export class ClientRateGuard extends ThrottlerGuard {}
@Module({
  imports: [ThrottlerModule.forRootAsync({ inject: [ConfigService], useFactory: (config: ConfigService) => ({
    throttlers: [{ ttl: 60000, limit: config.getOrThrow<number>('RATE_LIMIT_RPM') }],
    getTracker: req => req.identity.clientId,
    // A client's keys and endpoints share a single request budget.
    generateKey: (_context, tracker, name) => `${name}:${tracker}`,
  }) })],
  providers: [ClientRateGuard], exports: [ClientRateGuard],
})
export class SecurityModule {}
