// Separate procurement worker process. Shares the backend build; never started by the HTTP backend.
// Required env: PROCUREMENT_DATABASE_URL (role procurement_worker), SOURCE_ENCRYPTION_KEYS,
// SOURCE_ENCRYPTION_VERSION, SOURCE_FINGERPRINT_KEY, SOURCE_PUBLIC_BASE_URLS and/or SOURCE_INTERNAL_ENDPOINTS,
// PROCUREMENT_CONNECTORS. Optional: PROCUREMENT_WORKER_ID, PROCUREMENT_PID_FILE and the tuning variables in worker.ts.
import { hostname } from 'node:os';
import { rm, writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { databaseOptions } from './database/connection.js';
import { validateProcurementWorkerPrivileges } from './admin/privileges.js';
import { ConnectorRegistry } from './procurement/connector.js';
import { ProcurementWorker, defaultWorkerOptions } from './procurement/worker.js';
import { SourceCredentials } from './sources/credentials.js';
import { UpstreamPolicy } from './sources/upstream-policy.js';

async function main() {
  const url = process.env.PROCUREMENT_DATABASE_URL;
  if (!url) throw new Error('PROCUREMENT_DATABASE_URL is required');
  const workerId = process.env.PROCUREMENT_WORKER_ID || `${hostname()}:${process.pid}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,159}$/.test(workerId)) throw new Error('Invalid PROCUREMENT_WORKER_ID');
  const registry = new ConnectorRegistry(process.env);
  const credentials = new SourceCredentials(process.env);
  const policy = new UpstreamPolicy(process.env);
  const pool = new Pool({ ...databaseOptions(url, 'PROCUREMENT_DATABASE_URL'), max: 2, statement_timeout: 15000,
    application_name: 'shop-tns-procurement-worker' });
  pool.on('error', () => console.error('Procurement database connection error'));
  await validateProcurementWorkerPrivileges(pool);
  const log = (event: string, data: Record<string, unknown> = {}) =>
    console.log(JSON.stringify({ at: new Date().toISOString(), worker: workerId, event, ...data }));
  const worker = new ProcurementWorker(pool, registry, credentials,
    () => policy.approvedPublicHttps(),
    { workerId, host: hostname(), version: '3.7-r7', ...defaultWorkerOptions(process.env) }, log);
  const pidFile = process.env.PROCUREMENT_PID_FILE;
  if (pidFile) await writeFile(pidFile, String(process.pid), { flag: 'w', mode: 0o600 });
  let stopping: Promise<void> | null = null;
  const shutdown = (signal: string) => {
    if (stopping) return;
    log('signal', { signal });
    stopping = worker.stop();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  log('started', { connectors: registry.configured });
  try {
    await worker.run();
    if (stopping) await stopping;
  } finally {
    if (pidFile) await rm(pidFile, { force: true });
    await pool.end().catch(() => undefined);
    log('stopped');
  }
}

main().catch(error => {
  console.error('Procurement worker failed: ' + (error instanceof Error ? error.message : 'unknown error'));
  process.exitCode = 1;
});
