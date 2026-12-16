import { performance } from 'node:perf_hooks';
import { ConnectorRegistry } from '../connector.js';
import { assertProfileDigest, ProfiledConnector, type ProfilePin, type ProfiledConnectorOptions } from './profiled-connector.js';
import { FileSecretResolver, SecureTransport } from './transport/index.js';

export function createProfileTransport(env: NodeJS.ProcessEnv = process.env) {
  return {
    transport: new SecureTransport(),
    secrets: new FileSecretResolver(env.PROCUREMENT_SECRET_DIR ?? ''),
  };
}

const ttlMs = 10 * 60 * 1000;
type Dependencies = Pick<ProfiledConnectorOptions, 'transport' | 'secrets' | 'clock' | 'sleep' | 'beforeAttempt' | 'testOnlyLoopbackHttp'>;

export class ProfileConnectorRegistry extends ConnectorRegistry {
  readonly #cache = new Map<string, {
    connector: ProfiledConnector;
    environment: ProfilePin['environment'];
    expires: number;
    timer: ReturnType<typeof setTimeout>;
  }>();
  readonly #dependencies: Dependencies;

  constructor(env: NodeJS.ProcessEnv = process.env, dependencies: Dependencies = createProfileTransport(env)) {
    super(env);
    this.#dependencies = { ...dependencies };
  }

  forRevision(pin: ProfilePin): ProfiledConnector {
    const key = JSON.stringify([pin.revisionId, pin.digest, pin.secretRef]);
    const cached = this.#cache.get(key);
    if (cached && cached.expires > performance.now() && cached.connector.name === pin.name
      && cached.environment === pin.environment) {
      assertProfileDigest(pin.document, pin.digest);
      return cached.connector;
    }
    const connector = new ProfiledConnector({ ...this.#dependencies, ...pin });
    if (cached) clearTimeout(cached.timer);
    const timer = setTimeout(() => { this.#cache.delete(key); }, ttlMs);
    timer.unref();
    this.#cache.set(key, { connector, environment: pin.environment, expires: performance.now() + ttlMs, timer });
    return connector;
  }
}
