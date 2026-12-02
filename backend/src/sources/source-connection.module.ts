import { Module } from '@nestjs/common';
import { SourceCredentials } from './credentials.js';
import { UpstreamPolicy } from './upstream-policy.js';

@Module({
  providers: [
    { provide: SourceCredentials, useFactory: () => new SourceCredentials() },
    { provide: UpstreamPolicy, useFactory: () => new UpstreamPolicy() },
  ],
  exports: [SourceCredentials, UpstreamPolicy],
})
export class SourceConnectionModule {}
