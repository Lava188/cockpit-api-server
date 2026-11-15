import { Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class ProviderService {
  constructor(private readonly config: ConfigService) {}
  request(path: 'models' | 'responses', signal: AbortSignal, body?: object): Promise<Response> {
    const base = this.config.getOrThrow<string>('UPSTREAM_BASE_URL').replace(/\/+$/, '');
    return fetch(`${base}/${path}`, {
      method: body ? 'POST' : 'GET', signal, redirect: 'error',
      headers: { Authorization: `Bearer ${this.config.getOrThrow<string>('UPSTREAM_API_KEY')}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
}
@Module({ providers: [ProviderService], exports: [ProviderService] })
export class ProviderModule {}
