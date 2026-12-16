// Real worker processes (dist/procurement-worker.js) killed with SIGKILL around the supplier side effect.
// The fixture command ledger proves that nothing is bought or imported twice.
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { join } = require('node:path');
const { mkdtemp, rm, readFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { test } = require('node:test');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

test('real worker process: SIGKILL before/after submit and after receipt never pays or imports twice; SIGTERM is graceful',
  { timeout: 300000 }, async t => {
    const env = await procurementEnvironment(t);
    const { owner, admin, value, actor, supplier, approve } = env;
    await approve();
    const directory = await mkdtemp(join(tmpdir(), 'procurement-worker-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const children = new Set();
    t.after(() => { for (const child of children) child.kill('SIGKILL'); });
    const logs = [];
    let count = 0;
    function startWorker(name = 'proc-' + ++count, extra = {}) {
      const child = spawn(process.execPath, ['dist/procurement-worker.js'], {
        env: {
          PATH: process.env.PATH, NODE_ENV: 'test',
          PROCUREMENT_DATABASE_URL: env.roleUrls.procurement_worker,
          PROCUREMENT_WORKER_ID: name,
          PROCUREMENT_CONNECTORS: JSON.stringify({ fixture: { kind: 'fixture-http', baseUrl: `http://127.0.0.1:${env.supplierPort}` } }),
          SOURCE_ENCRYPTION_KEYS: process.env.SOURCE_ENCRYPTION_KEYS, SOURCE_ENCRYPTION_VERSION: process.env.SOURCE_ENCRYPTION_VERSION,
          SOURCE_FINGERPRINT_KEY: process.env.SOURCE_FINGERPRINT_KEY, SOURCE_PUBLIC_BASE_URLS: process.env.SOURCE_PUBLIC_BASE_URLS,
          SOURCE_INTERNAL_ENDPOINTS: '[]',
          PROCUREMENT_LEASE_SECONDS: '5', PROCUREMENT_POLL_MS: '100', PROCUREMENT_CALL_TIMEOUT_MS: '30000',
          PROCUREMENT_BACKOFF_MS: '50', PROCUREMENT_MAX_BACKOFF_MS: '200', PROCUREMENT_HEARTBEAT_MS: '200', PROCUREMENT_GRACE_MS: '3000',
          ...extra,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.add(child);
      const exited = new Promise(resolve => child.once('exit', (code, signal) => { children.delete(child); resolve({ code, signal }); }));
      child.stdout.on('data', d => logs.push(String(d)));
      child.stderr.on('data', d => logs.push(String(d)));
      return { child, exited, name };
    }
    const waitFor = async (what, check, ms = 30000) => {
      const limit = Date.now() + ms;
      for (;;) {
        const result = await check();
        if (result) return result;
        if (Date.now() > limit) {
          // Diagnostics: what every database session is waiting on, and the job rows.
          const sessions = (await owner.query(`SELECT application_name,state,wait_event_type,wait_event,left(query,100) AS query
            FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()`)).rows;
          const jobs = (await owner.query('SELECT id,state,last_reason,lease_owner,lease_expires_at,next_attempt_at,fencing FROM procurement_jobs')).rows;
          throw new Error('Timed out waiting for ' + what + '\n' + logs.slice(-20).join('') + JSON.stringify({ sessions, jobs }, null, 1));
        }
        await new Promise(r => setTimeout(r, 50));
      }
    };
    const job = async id => (await owner.query('SELECT * FROM procurement_jobs WHERE id=$1', [id])).rows[0];
    const ledger = reference => supplier.ledger.filter(e => e.reference === reference).map(e => e.command);
    const batch = async (quantity = 1) => {
      const q = await (await fetch(`http://127.0.0.1:${env.supplierPort}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: 'acct-a', sku: 'SKU-1', quantity }) })).json();
      const quote = await value(admin, 'SELECT procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
        [actor, env.offer, env.account, quantity, q.unitMinor, q.feeMinor, q.discountMinor, q.totalMinor, q.currency, q.quoteRef, q.observedAt, q.expiresAt]);
      const created = await value(admin, 'SELECT procurement_create_batch($1,$2,$3,$4,$5,$6) AS result',
        [actor, quote, quantity, String(quantity * 1000), 'VND', env.at(3600)]);
      assert.equal(created.state, 'PREPARING', JSON.stringify(created));
      return created;
    };
    const evidence = [];

    await t.test('SIGKILL before submit (balance read hanging): restart dispatches exactly once', async () => {
      supplier.reset();
      supplier.control({ hang: { balance: true } });
      const created = await batch();
      const w = startWorker();
      await waitFor('balance read', () => supplier.commands('balance').length > 0);
      w.child.kill('SIGKILL');
      assert.equal((await w.exited).signal, 'SIGKILL');
      assert.equal((await job(created.jobId)).state, 'BUDGET_HELD');
      supplier.control({ hang: {} });
      supplier.releaseHung();
      const r = startWorker();
      const done = await waitFor('eligible', async () => (await job(created.jobId)).state === 'ELIGIBLE' && await job(created.jobId), 40000);
      assert.equal(Number(done.fencing) >= 2, true);
      assert.deepEqual(ledger(done.reference).filter(c => c.startsWith('create')), ['create-received', 'create']);
      assert.equal(supplier.wallets['wallet-1'].availableMinor, '99000');
      r.child.kill('SIGTERM');
      assert.equal((await r.exited).code, 0);
      evidence.push({ scenario: 'kill-before-submit', ledger: ledger(done.reference), fencing: done.fencing });
    });

    await t.test('SIGKILL after submit (supplier charged, response hanging): restart only looks up and imports once', async () => {
      supplier.reset();
      supplier.control({ hang: { createAfter: true } });
      const created = await batch(2);
      const w = startWorker();
      await waitFor('create recorded', () => supplier.commands('create').length > 0);
      w.child.kill('SIGKILL');
      await w.exited;
      assert.equal((await job(created.jobId)).state, 'DISPATCH_PREPARED');
      supplier.control({ hang: {} });
      supplier.releaseHung();
      const r = startWorker();
      const done = await waitFor('eligible', async () => (await job(created.jobId)).state === 'ELIGIBLE' && await job(created.jobId), 40000);
      const commands = ledger(done.reference);
      assert.equal(commands.filter(c => c === 'create').length, 1);
      assert.equal(commands.filter(c => c === 'create-received').length, 1, 'restart never resends create');
      assert.ok(commands.includes('lookup'));
      assert.equal(supplier.wallets['wallet-1'].availableMinor, String(100000 - 2000));
      const sources = (await owner.query('SELECT count(DISTINCT source_id)::int AS n FROM procurement_job_items WHERE job_id=$1 AND state=$2', [created.jobId, 'READY'])).rows[0].n;
      assert.equal(sources, 2);
      r.child.kill('SIGTERM');
      await r.exited;
      evidence.push({ scenario: 'kill-after-submit', ledger: commands, fencing: done.fencing });
    });

    await t.test('SIGKILL while the create request was in flight but unrecorded: no blind resend, exposure kept', async () => {
      supplier.reset();
      supplier.control({ hang: { createBefore: true } });
      const created = await batch();
      const w = startWorker();
      await waitFor('create in flight', () => supplier.commands('create-received').length > 0);
      w.child.kill('SIGKILL');
      await w.exited;
      supplier.control({ hang: {} });
      supplier.releaseHung();
      const r = startWorker();
      await waitFor('unknown after lookups', async () => {
        const j = await job(created.jobId);
        return j.state === 'UNKNOWN' && j.lookup_attempts >= 2;
      }, 40000);
      const j = await job(created.jobId);
      assert.equal(supplier.commands('create-received').length, 1);
      assert.equal(supplier.commands('create').length, 0);
      assert.equal((await owner.query('SELECT state FROM procurement_holds WHERE job_id=$1', [created.jobId])).rows[0].state, 'HELD');
      r.child.kill('SIGTERM');
      await r.exited;
      evidence.push({ scenario: 'kill-during-unrecorded-create', ledger: ledger(j.reference), state: j.state });
      await owner.query("UPDATE procurement_jobs SET state='CANCELLED',lease_owner=NULL,lease_expires_at=NULL WHERE id=$1", [created.jobId]);
      await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE job_id=$1", [created.jobId]);
    });

    await t.test('SIGKILL after receipts are stored but before import: restart imports each resource once', async () => {
      supplier.reset();
      const created = await batch(3);
      const lock = await owner.connect();
      await lock.query('BEGIN');
      await lock.query('LOCK TABLE procurement_job_items IN EXCLUSIVE MODE');
      const w = startWorker();
      await waitFor('receipts stored', async () =>
        (await owner.query('SELECT count(*)::int AS n FROM procurement_deliveries WHERE job_id=$1', [created.jobId])).rows[0].n === 3);
      await new Promise(r => setTimeout(r, 200));
      w.child.kill('SIGKILL');
      await w.exited;
      // The killed process's server session would otherwise finish the blocked import on its own.
      await owner.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='shop-tns-procurement-worker'");
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM procurement_job_items WHERE job_id=$1 AND state='READY'", [created.jobId])).rows[0].n, 0);
      await lock.query('ROLLBACK');
      lock.release();
      const r = startWorker();
      const done = await waitFor('eligible', async () => (await job(created.jobId)).state === 'ELIGIBLE' && await job(created.jobId), 40000);
      const commands = ledger(done.reference);
      assert.equal(commands.filter(c => c === 'create').length, 1);
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM procurement_deliveries WHERE job_id=$1', [created.jobId])).rows[0].n, 3);
      const imported = (await owner.query(`SELECT count(*)::int AS n FROM sources s JOIN procurement_deliveries d ON d.source_id=s.id WHERE d.job_id=$1`, [created.jobId])).rows[0].n;
      assert.equal(imported, 3);
      r.child.kill('SIGTERM');
      await r.exited;
      evidence.push({ scenario: 'kill-after-receipt', ledger: commands, deliveries: 3, imported });
    });

    await t.test('SIGTERM through procurement:stop is graceful and leaves a STOPPED heartbeat', async () => {
      const pidFile = join(directory, 'worker.pid');
      const w = startWorker('graceful', { PROCUREMENT_PID_FILE: pidFile });
      await waitFor('pid file', () => readFile(pidFile, 'utf8').then(Boolean, () => false));
      const stopped = await new Promise(resolve => execFile(process.execPath, ['scripts/procurement-stop.cjs'],
        { env: { PATH: process.env.PATH, PROCUREMENT_PID_FILE: pidFile } }, (error, stdout) => resolve({ error, stdout })));
      assert.equal(stopped.error, null);
      assert.match(stopped.stdout, /stopped/);
      assert.equal((await w.exited).code, 0);
      const beat = (await owner.query("SELECT state FROM procurement_worker_heartbeats WHERE worker_id='graceful'")).rows[0];
      assert.equal(beat.state, 'STOPPED');
      await assert.rejects(readFile(pidFile));
    });
    t.diagnostic('ledger evidence ' + JSON.stringify(evidence));
  });
