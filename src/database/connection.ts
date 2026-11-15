import type { PoolConfig } from 'pg';

export function databaseOptions(raw: string, name = 'DATABASE_URL'): PoolConfig {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`Invalid ${name}`); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) throw new Error(`Invalid ${name}`);
  const neon = url.hostname.endsWith('.neon.tech');
  if (neon) {
    // pg parses SSL URL parameters after Pool options. Normalize the URL itself
    // so those parameters cannot override certificate/hostname verification.
    const mode = url.searchParams.get('sslmode');
    if (mode && !['require', 'verify-full'].includes(mode)) throw new Error(`${name} requires verified TLS for Neon`);
    for (const key of url.searchParams.keys()) {
      if (!['sslmode', 'channel_binding', 'connect_timeout', 'application_name'].includes(key)) throw new Error(`Unsupported Neon connection option in ${name}`);
    }
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('Remove NODE_TLS_REJECT_UNAUTHORIZED=0');
    url.searchParams.set('sslmode', 'verify-full');
  }
  return { connectionString: url.toString(), connectionTimeoutMillis: 15000, idleTimeoutMillis: 30000, max: 10,
    ...(neon ? { ssl: { rejectUnauthorized: true }, enableChannelBinding: true } : {}) };
}

export function migrationOptions(env: Record<string, unknown>): PoolConfig {
  const runtime = env.DATABASE_URL as string;
  const direct = env.DATABASE_DIRECT_URL as string | undefined;
  if (!direct && new URL(runtime).hostname.endsWith('.neon.tech')) throw new Error('Configure DATABASE_DIRECT_URL for Neon administrative commands');
  const options = databaseOptions(direct || runtime, direct ? 'DATABASE_DIRECT_URL' : 'DATABASE_URL');
  const url = new URL(options.connectionString!);
  if (url.hostname.endsWith('.neon.tech') && url.hostname.split('.')[0].endsWith('-pooler')) throw new Error('DATABASE_DIRECT_URL must use the unpooled Neon endpoint');
  return { ...options, max: 1 };
}
