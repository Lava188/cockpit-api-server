import { Injectable, Module } from '@nestjs/common';
import { SourceCredentials } from '../sources/credentials.js';
import { SourceConnectionModule } from '../sources/source-connection.module.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import type { SelectedSource } from '../sources/sources.module.js';
export type TransportSource = Omit<SelectedSource, 'assignment_id' | 'supported_models'>;
@Injectable()
export class ProviderService {
  constructor(private readonly credentials: SourceCredentials, private readonly policy: UpstreamPolicy) {}
  credential(source: TransportSource): string { return this.credentials.decrypt(source); }
  request(source: TransportSource, credential: string, signal: AbortSignal, body: object, executionDeadline?: number,
    onFlushed?: () => void, connectTimeoutMs?: number): Promise<Response> {
    return onFlushed ? this.policy.request(source.base_url, credential, signal, body, executionDeadline, undefined, undefined, onFlushed, connectTimeoutMs)
      : this.policy.request(source.base_url, credential, signal, body, executionDeadline);
  }
}
@Module({
  imports: [SourceConnectionModule],
  providers: [ProviderService],
  exports: [ProviderService, SourceConnectionModule],
})
export class ProviderModule {}
