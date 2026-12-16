// Task 3.10 migration 052: connector profiles, immutable revisions, reviews, account bindings and the job pin.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

const sha = text => createHash('sha256').update(text).digest('hex');
const capabilities = (extra = {}) => ({ catalog: true, balance: true, quote: 'CATALOG_CEILING', create: true, lookup: 'REFERENCE',
  deliveries: true, verify: false, createDeduplicates: true, idempotencyWindowSeconds: 86400, currency: 'COIN', minorScale: 6, ...extra });
const doc = (n, extra = {}) => ({ name: 'sky-world', version: n, transport: { baseUrl: 'https://sky-sky-sky.com/api/partner' },
  auth: { kind: 'bearer', name: 'Authorization', secretRef: 'sky.partner-key' }, ...extra });
// The engine is a separate worker's module; tests inject a validator that accepts with a digest of the document.
const fakeValidator = (caps = capabilities()) => ({
  validate: document => ({ ok: true, profile: document, digest: sha(JSON.stringify(document)), capabilities: caps, hosts: ['sky-sky-sky.com'] }),
});
const refusal = reason => error => error.reason === reason || (error.message === reason) || error.response?.reason === reason;
const sqlError = pattern => error => pattern.test(error.message);

test('3.10 connector profiles, reviews, bindings and job pin', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t, { name: 'shop_tns_connector_test' });
  const { owner, admin, worker, actor, supplierId, account, accountB, walletId, offer, value } = env;
  const db = { pool: admin, transaction: async run => {
    const client = await admin.connect();
    try { await client.query('BEGIN'); const result = await run(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } };
  const { ConnectorsAdmin, unwiredProfileValidator, connectorRefusalMessages } = await import('../dist/procurement/connectors-admin.js');
  const { procurementReasons } = await import('../dist/procurement/errors.js');
  const service = new ConnectorsAdmin(db, fakeValidator());
  const noCreate = new ConnectorsAdmin(db, fakeValidator(capabilities({ create: false, quote: null, createDeduplicates: false, idempotencyWindowSeconds: 0 })));
  const call = (sql, args) => value(admin, sql, args);
  const approve = (rev, scope, extra = {}) => service.review(actor, rev, { kind: 'APPROVED', environment: 'FIXTURE', scope, ...extra });
  const audits = async action => Number(await value(owner, 'SELECT count(*) AS result FROM admin_audit_logs WHERE action=$1', [action]));

  // Policies so jobs can be inserted for the fixture accounts.
  await env.approve({}, account);
  await env.approve({}, accountB);
  const accountC = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'acct-c','Account C') RETURNING id AS result", [supplierId, walletId]);
  await env.approve({}, accountC);
  async function insertJob(accountKey) {
    const policy = await value(owner, 'SELECT id AS result FROM procurement_policies WHERE account_id=$1 ORDER BY revision DESC LIMIT 1', [accountKey]);
    const quote = await value(owner, `INSERT INTO procurement_quotes(offer_id,account_id,quantity,unit_minor,fee_minor,discount_minor,total_minor,currency,
      supplier_quote_ref,observed_at,expires_at,requested_by) VALUES($1,$2,1,1000,0,0,1000,'VND',$3,clock_timestamp(),clock_timestamp()+interval '1 hour',$4)
      RETURNING id AS result`, [offer, accountKey, 'q-' + randomUUID().slice(0, 8), actor]);
    const intent = await value(owner, `INSERT INTO procurement_intents(kind,offer_id,account_id,policy_id,quote_id,quantity,max_total_minor,currency,expires_at,created_by)
      VALUES('ADMIN_BATCH',$1,$2,$3,$4,1,1000,'VND',clock_timestamp()+interval '1 hour',$5) RETURNING id AS result`, [offer, accountKey, policy, quote, actor]);
    return (await owner.query(`INSERT INTO procurement_jobs(intent_id,account_id,wallet_id,offer_id,policy_id,reference,quantity,max_total_minor,currency,state,deadline_at)
      VALUES($1,$2,$3,$4,$5,$6,1,1000,'VND','REQUESTED',clock_timestamp()+interval '1 hour') RETURNING *`,
      [intent, accountKey, walletId, offer, policy, 'tns-' + randomUUID().replaceAll('-', '')])).rows[0];
  }
  const sqlCreate = (supplier, document, digest, caps = capabilities(), hosts = ['sky-sky-sky.com']) =>
    call('SELECT procurement_connector_profile_create($1,$2,$3,$4,1,\'profile-v1\',$5,$6) AS result',
      [actor, supplier, JSON.stringify(document), digest, JSON.stringify(caps), hosts]);

  let profileId, rev1, rev2;

  await t.test('every refusal code has a short Vietnamese message and a known reason', () => {
    for (const code of Object.keys(connectorRefusalMessages)) {
      assert.ok(procurementReasons.includes(code), code);
      assert.ok(connectorRefusalMessages[code].length > 5);
    }
  });

  await t.test('the placeholder validator refuses every document and stores nothing', async () => {
    const placeholder = new ConnectorsAdmin(db, unwiredProfileValidator);
    const result = await placeholder.create(actor, { supplierId, document: doc(0) });
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].code, 'ENGINE_NOT_WIRED');
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM procurement_connector_profiles')), 0);
    const failing = new ConnectorsAdmin(db, { validate: () => ({ ok: false, errors: [{ path: '/auth', code: 'UNKNOWN_FIELD', message: 'Trường lạ' }] }) });
    assert.deepEqual((await failing.create(actor, { supplierId, document: doc(0) })).errors, [{ path: '/auth', code: 'UNKNOWN_FIELD', message: 'Trường lạ' }]);
    // The controller answers 422 with the field errors (the error filter would drop them from an exception).
    const { ConnectorsAdminController } = await import('../dist/procurement/connectors-admin.js');
    const res = { code: 200, status(code) { this.code = code; return this; } };
    const body = await new ConnectorsAdminController(placeholder).create({ admin: { id: actor } }, { supplierId, document: doc(0) }, res);
    assert.equal(res.code, 422);
    assert.equal(body.reason, 'PROFILE_INVALID');
    await assert.rejects(placeholder.create(actor, { supplierId, document: doc(0), extra: 1 }), error => error.status === 400);
    await assert.rejects(placeholder.create(actor, { supplierId, document: [] }), error => error.status === 400);
  });

  await t.test('create a profile from a document: revision 1, replay, one profile per supplier, audit without the document', async () => {
    const created = await service.create(actor, { supplierId, document: doc(1) });
    assert.equal(created.ok, true);
    assert.equal(created.replayed, false);
    assert.equal(created.revision.revision, 1);
    assert.equal(created.revision.digest, sha(JSON.stringify(doc(1))));
    assert.deepEqual(created.revision.hosts, ['sky-sky-sky.com']);
    profileId = created.profileId;
    rev1 = created.revision.id;
    const replay = await service.create(actor, { supplierId, document: doc(1) });
    assert.equal(replay.replayed, true);
    assert.equal(replay.revision.id, rev1);
    await assert.rejects(service.create(actor, { supplierId, document: doc(2) }), refusal('CONNECTOR_PROFILE_EXISTS'));
    assert.equal(await audits('procurement.connector.profile.create'), 1, 'a replay writes no second audit row');
    const meta = JSON.stringify((await owner.query("SELECT metadata FROM admin_audit_logs WHERE action LIKE 'procurement.connector.%'")).rows);
    assert.doesNotMatch(meta, /sky\.partner-key|transport|baseUrl/, 'audit metadata never contains the document');
    const manual = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment,purchase_mode) VALUES('handshop','Hand shop','manual','LIVE','MANUAL') RETURNING id AS result");
    await assert.rejects(service.create(actor, { supplierId: manual, document: doc(1) }), refusal('CONNECTOR_SUPPLIER_MANUAL'));
    const list = await service.list(actor);
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].latest.revision, 1);
    assert.equal(list.items[0].latest.document, undefined, 'the list carries no documents');
  });

  await t.test('digest, capabilities and hosts formats are checked by SQL', async () => {
    const other = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('other','Other','other','LIVE') RETURNING id AS result");
    for (const digest of ['abc', 'A'.repeat(64), 'g'.repeat(64), null]) {
      await assert.rejects(sqlCreate(other, doc(1), digest), sqlError(/CONNECTOR_DIGEST_INVALID/));
    }
    await assert.rejects(sqlCreate(other, doc(1), sha('x'), { ...capabilities(), extra: true }), sqlError(/CONNECTOR_CAPABILITIES_INVALID/));
    await assert.rejects(sqlCreate(other, doc(1), sha('x'), capabilities({ minorScale: 9 })), sqlError(/CONNECTOR_CAPABILITIES_INVALID/));
    await assert.rejects(sqlCreate(other, doc(1), sha('x'), capabilities({ quote: null })), sqlError(/CONNECTOR_CAPABILITIES_INVALID/),
      'create without a quote contract');
    await assert.rejects(sqlCreate(other, doc(1), sha('x'), capabilities({ createDeduplicates: false })), sqlError(/CONNECTOR_CAPABILITIES_INVALID/));
    for (const hosts of [[], ['127.0.0.1'], ['Sky-Sky-Sky.com'], ['localhost'], ['a.com', 'a.com'], ['https://a.com']]) {
      await assert.rejects(sqlCreate(other, doc(1), sha('x'), capabilities(), hosts), sqlError(/CONNECTOR_HOSTS_INVALID/), JSON.stringify(hosts));
    }
    await assert.rejects(sqlCreate(other, { big: 'x'.repeat(70000) }, sha('x')), sqlError(/CONNECTOR_DOCUMENT_INVALID/));
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM procurement_connector_profiles WHERE supplier_id=$1', [other])), 0);
  });

  await t.test('documents that look like secrets are refused, a secret reference name is fine', async () => {
    const other = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('secretive','Secretive','secretive','LIVE') RETURNING id AS result");
    for (const bad of [doc(1, { key: 'sk_live1234567890' }), doc(1, { header: 'Bearer abc' }), doc(1, { nested: { secret: 'x' } }),
      doc(1, { nested: [{ Secret: 'x' }] })]) {
      await assert.rejects(service.create(actor, { supplierId: other, document: bad }), refusal('CONNECTOR_DOCUMENT_SECRET'));
    }
    await assert.rejects(owner.query(`INSERT INTO procurement_connector_reviews(revision_id,kind,environment,evidence)
      VALUES($1,'READ_TEST_PASSED','FIXTURE','{"note":"sk_abcdefgh123"}')`, [rev1]), /check constraint/);
    // "secretRef" and a value equal to "secret" are not secret fields.
    const fine = await service.create(actor, { supplierId: other, document: doc(1, { label: 'secret', short: 'sk_x' }) });
    assert.equal(fine.ok, true);
  });

  await t.test('revisions: optimistic concurrency, replay, duplicate digest, concurrent adds', async () => {
    const second = await service.addRevision(actor, profileId, { expectedLatestRevision: 1, document: doc(2) });
    assert.equal(second.revision.revision, 2);
    rev2 = second.revision.id;
    assert.equal((await service.addRevision(actor, profileId, { expectedLatestRevision: 1, document: doc(2) })).replayed, true);
    await assert.rejects(service.addRevision(actor, profileId, { expectedLatestRevision: 1, document: doc(3) }), refusal('CONNECTOR_REVISION_CONFLICT'));
    await assert.rejects(service.addRevision(actor, profileId, { expectedLatestRevision: 2, document: doc(1) }), refusal('CONNECTOR_DIGEST_EXISTS'));
    const racing = await Promise.allSettled([4, 5, 6].map(n => service.addRevision(actor, profileId, { expectedLatestRevision: 2, document: doc(n) })));
    assert.equal(racing.filter(r => r.status === 'fulfilled').length, 1);
    assert.ok(racing.filter(r => r.status === 'rejected').every(r => r.reason.reason === 'CONNECTOR_REVISION_CONFLICT'));
    const detail = await service.detail(actor, profileId);
    assert.deepEqual(detail.revisions.map(r => r.revision), [3, 2, 1]);
    assert.ok(detail.revisions[0].document, 'the detail carries documents for diffs');
  });

  await t.test('revisions, profiles and reviews are immutable', async () => {
    await assert.rejects(owner.query("UPDATE procurement_connector_revisions SET hosts='{evil.example}' WHERE id=$1", [rev1]), /immutable|history/i);
    await assert.rejects(owner.query('DELETE FROM procurement_connector_revisions WHERE id=$1', [rev1]), /immutable|history/i);
    await assert.rejects(owner.query('UPDATE procurement_connector_profiles SET created_at=now() WHERE id=$1', [profileId]), /immutable|history/i);
    await call('SELECT procurement_connector_review_record($1,$2,\'READ_TEST_FAILED\',\'FIXTURE\',NULL,\'{}\',false,NULL) AS result', [actor, rev1]);
    await assert.rejects(owner.query("UPDATE procurement_connector_reviews SET kind='READ_TEST_PASSED'"), /immutable|history/i);
    await assert.rejects(owner.query('DELETE FROM procurement_connector_reviews'), /immutable|history/i);
  });

  await t.test('approval prerequisites: fresh read test, read before create, create capability, confirm and evidence', async () => {
    // rev1 has only a failed read test.
    await assert.rejects(approve(rev1, 'READ'), refusal('CONNECTOR_READ_TEST_REQUIRED'));
    // The Admin records read tests only for the fixture; the worker records sandbox and live ones.
    await assert.rejects(service.review(actor, rev2, { kind: 'READ_TEST_PASSED', environment: 'LIVE' }), refusal('CONNECTOR_READ_TEST_WORKER_ONLY'));
    // W8 #10: test evidence is written only by the leased test finish; the raw recorder is private.
    await assert.rejects(value(worker, 'SELECT procurement_connector_read_test_record($1,\'LIVE\',true,\'{}\') AS result', [rev2]), /permission denied/);
    const live = await value(owner, 'SELECT procurement_connector_read_test_record($1,\'LIVE\',true,\'{"operations":["balance"]}\') AS result', [rev2]);
    assert.equal(live.kind, 'READ_TEST_PASSED');
    // A passed test older than 7 days does not count.
    await owner.query(`INSERT INTO procurement_connector_reviews(revision_id,kind,environment,created_at)
      VALUES($1,'READ_TEST_PASSED','SANDBOX',clock_timestamp()-interval '8 days')`, [rev2]);
    await assert.rejects(service.review(actor, rev2, { kind: 'APPROVED', environment: 'SANDBOX', scope: 'READ' }), refusal('CONNECTOR_READ_TEST_STALE'));
    // Create cannot be approved before read.
    await assert.rejects(approve(rev2, 'CREATE', { confirm: true, evidenceRef: 'reports/fake-sky.md' }), refusal('CONNECTOR_READ_APPROVAL_REQUIRED'));
    await service.review(actor, rev2, { kind: 'READ_TEST_PASSED', environment: 'FIXTURE', evidence: { operations: ['catalog', 'balance'] } });
    const read = await approve(rev2, 'READ');
    assert.equal(read.replayed, false);
    assert.equal((await approve(rev2, 'READ')).replayed, true);
    await assert.rejects(approve(rev2, 'CREATE', { evidenceRef: 'reports/fake-sky.md' }), refusal('CONNECTOR_CONFIRM_REQUIRED'));
    await assert.rejects(approve(rev2, 'CREATE', { confirm: true }), refusal('CONNECTOR_EVIDENCE_REQUIRED'));
    const created = await approve(rev2, 'CREATE', { confirm: true, evidenceRef: 'reports/fake-sky.md' });
    assert.equal(created.scope, 'CREATE');
    // A revision whose capabilities say no create can never be approved for create.
    const manualProfile = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('readonly','Read only','readonly','FIXTURE') RETURNING id AS result");
    const ro = await noCreate.create(actor, { supplierId: manualProfile, document: doc(9) });
    await noCreate.review(actor, ro.revision.id, { kind: 'READ_TEST_PASSED', environment: 'FIXTURE' });
    await noCreate.review(actor, ro.revision.id, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'READ' });
    await assert.rejects(noCreate.review(actor, ro.revision.id, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'CREATE', confirm: true,
      evidenceRef: 'x' }), refusal('CONNECTOR_CREATE_UNSUPPORTED'));
    // A later failed read test blocks a new read approval on another environment.
    const detail = await service.detail(actor, profileId);
    assert.deepEqual(detail.revisions.find(r => r.id === rev2).approvals.FIXTURE, { read: true, create: true });
    assert.deepEqual(detail.revisions.find(r => r.id === rev2).approvals.LIVE, { read: false, create: false });
  });

  let binding, pinnedJob;
  await t.test('binding activation needs an approval of that scope; one active binding per account; replay', async () => {
    await assert.rejects(service.activateBinding(actor, { accountId: account, revisionId: rev1, secretRef: 'sky.partner-key', scope: 'READ' }),
      refusal('CONNECTOR_NOT_APPROVED'));
    await assert.rejects(service.activateBinding(actor, { accountId: account, revisionId: rev2, secretRef: 'SK-raw-key', scope: 'CREATE' }),
      error => error.status === 400 || error.getStatus?.() === 400);
    await assert.rejects(call('SELECT procurement_connector_binding_activate($1,$2,$3,$4,\'CREATE\') AS result', [actor, account, rev2, 'sk_live_value!']),
      sqlError(/CONNECTOR_SECRET_REF_INVALID/));
    // W8 blocker 2: the wallet's denomination must be the profile's (COIN at scale 6). An undeclared VND wallet and
    // a COIN wallet at scale 8 (same currency, other scale) are refused.
    await assert.rejects(service.activateBinding(actor, { accountId: account, revisionId: rev2, secretRef: 'sky.partner-key', scope: 'CREATE' }),
      refusal('CONNECTOR_DENOMINATION_MISMATCH'));
    const wallet8 = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'w-8','VND',0) RETURNING id AS result", [supplierId]);
    await service.declareNative(actor, wallet8, { currency: 'COIN', scale: 8 });
    const account8 = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'acct-8','Scale 8') RETURNING id AS result", [supplierId, wallet8]);
    await assert.rejects(service.activateBinding(actor, { accountId: account8, revisionId: rev2, secretRef: 'sky.partner-key', scope: 'READ' }),
      refusal('CONNECTOR_DENOMINATION_MISMATCH'));
    await service.declareNative(actor, walletId, { currency: 'COIN', scale: 6 });
    binding = await service.activateBinding(actor, { accountId: account, revisionId: rev2, secretRef: 'sky.partner-key', scope: 'CREATE' });
    assert.equal(binding.state, 'ACTIVE');
    assert.equal(binding.environment, 'FIXTURE');
    assert.equal(binding.replayed, false);
    assert.equal((await service.activateBinding(actor, { accountId: account, revisionId: rev2, secretRef: 'sky.partner-key', scope: 'CREATE' })).replayed, true);
    await assert.rejects(service.activateBinding(actor, { accountId: account, revisionId: rev2, secretRef: 'sky.other-key', scope: 'CREATE' }),
      refusal('CONNECTOR_BINDING_ACTIVE'));
    await assert.rejects(owner.query(`INSERT INTO procurement_account_bindings(account_id,environment,revision_id,secret_ref,scope,activated_by)
      VALUES($1,'FIXTURE',$2,'sky.other-key','READ',$3)`, [account, rev2, actor]), /procurement_account_binding_active/);
    // An account of another supplier cannot use this profile.
    const otherSupplier = await value(owner, 'SELECT id AS result FROM procurement_suppliers WHERE code=\'other\'');
    const otherWallet = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'w-o','VND',0) RETURNING id AS result", [otherSupplier]);
    const foreign = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'a-o','Other') RETURNING id AS result", [otherSupplier, otherWallet]);
    await assert.rejects(service.activateBinding(actor, { accountId: foreign, revisionId: rev2, secretRef: 'sky.partner-key', scope: 'READ' }),
      refusal('CONNECTOR_ACCOUNT_MISMATCH'));
    const meta = (await owner.query("SELECT metadata FROM admin_audit_logs WHERE action='procurement.connector.binding.activate'")).rows;
    assert.equal(meta.length, 1);
    assert.equal(meta[0].metadata.secretRef, 'sky.partner-key');
  });

  await t.test('job pin: filled from the active CREATE binding, immutable; worker read shows the pinned contract', async () => {
    const job = await insertJob(account);
    assert.equal(job.connector_binding_id, binding.id);
    assert.equal(job.connector_revision_id, rev2);
    await assert.rejects(owner.query('UPDATE procurement_jobs SET connector_binding_id=NULL,connector_revision_id=NULL WHERE id=$1', [job.id]), /pin is immutable/);
    await assert.rejects(owner.query('UPDATE procurement_jobs SET connector_revision_id=$2 WHERE id=$1', [job.id, rev1]), /pin is immutable/);
    await owner.query("UPDATE procurement_jobs SET last_reason='STATE' WHERE id=$1", [job.id]);
    // A caller cannot choose another pin at insert time: the trigger overwrites it.
    const pinned = await value(worker, 'SELECT procurement_job_connector($1) AS result', [job.id]);
    assert.equal(pinned.pinned, true);
    assert.equal(pinned.revision, 2);
    assert.equal(pinned.secretRef, 'sky.partner-key');
    assert.equal(pinned.bindingState, 'ACTIVE');
    assert.equal(pinned.scope, 'CREATE');
    assert.equal(pinned.digest, sha(JSON.stringify(doc(2))));
    assert.deepEqual(pinned.approved, { read: true, create: true });
    assert.deepEqual(pinned.document, doc(2));
    pinnedJob = job.id;
  });

  await t.test('READ binding blocks job creation; fixture and legacy accounts stay unpinned', async () => {
    await service.activateBinding(actor, { accountId: accountB, revisionId: rev2, secretRef: 'sky.read-key', scope: 'READ' });
    await assert.rejects(insertJob(accountB), sqlError(/^CONNECTOR_BINDING_READ_ONLY$/));
    const legacy = await insertJob(accountC);
    assert.equal(legacy.connector_binding_id, null);
    assert.equal(legacy.connector_revision_id, null);
    const unpinned = await value(worker, 'SELECT procurement_job_connector($1) AS result', [legacy.id]);
    assert.equal(unpinned.jobId, legacy.id);
    assert.equal(unpinned.pinned, false);
    // accountC shares the wallet that is now declared COIN/6 (W8 blocker 2 setup above).
    assert.deepEqual(unpinned.native, { currency: 'COIN', scale: 6 });
    await owner.query("UPDATE procurement_jobs SET state='CANCELLED' WHERE id=$1", [legacy.id]);
  });

  await t.test('revocation is final; the pinned job sees it; the account cannot fall back to the legacy path', async () => {
    const revoked = await service.revokeBinding(actor, binding.id, { reason: 'Khóa bị lộ' });
    assert.equal(revoked.state, 'REVOKED');
    assert.equal((await service.revokeBinding(actor, binding.id, { reason: 'Lần nữa' })).replayed, true);
    await assert.rejects(owner.query('UPDATE procurement_account_bindings SET revoked_at=NULL,revoked_by=NULL,revoke_reason=NULL WHERE id=$1', [binding.id]), /immutable/);
    await assert.rejects(owner.query("UPDATE procurement_account_bindings SET secret_ref='other.key' WHERE id=$1", [binding.id]), /immutable/);
    await assert.rejects(owner.query('DELETE FROM procurement_account_bindings WHERE id=$1', [binding.id]), /immutable/);
    const pinned = await value(worker, 'SELECT procurement_job_connector($1) AS result', [pinnedJob]);
    assert.equal(pinned.bindingState, 'REVOKED');
    assert.equal(pinned.bindingId, binding.id, 'the job keeps its pin after revocation');
    await assert.rejects(insertJob(account), sqlError(/^CONNECTOR_BINDING_REVOKED$/));
    // A new binding on the account is allowed after revocation.
    const again = await service.activateBinding(actor, { accountId: account, revisionId: rev2, secretRef: 'sky.partner-key2', scope: 'CREATE' });
    assert.equal(again.state, 'ACTIVE');
  });

  await t.test('revoking an approval revokes the bindings that relied on it', async () => {
    const result = await service.review(actor, rev2, { kind: 'REVOKED', environment: 'FIXTURE', scope: 'READ' });
    assert.equal(result.revokedBindings, 2, 'the CREATE binding of account A and the READ binding of account B');
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM procurement_account_bindings WHERE revoked_at IS NULL')), 0);
    const detail = await service.detail(actor, profileId);
    assert.deepEqual(detail.revisions.find(r => r.id === rev2).approvals.FIXTURE, { read: false, create: false });
    await assert.rejects(service.review(actor, rev2, { kind: 'REVOKED', environment: 'FIXTURE', scope: 'CREATE' }), refusal('CONNECTOR_NOT_APPROVED'));
    const revoked = detail.revisions.find(r => r.id === rev2);
    const blocked = { ok: false, reason: 'CONNECTOR_REVISION_REVOKED' };
    assert.deepEqual(revoked.eligibility.approveRead, blocked);
    assert.deepEqual(revoked.eligibility.approveCreate, blocked);
    await assert.rejects(approve(rev2, 'READ'), refusal('CONNECTOR_REVISION_REVOKED'));
    await assert.rejects(approve(rev2, 'CREATE', { confirm: true, evidenceRef: 'reports/fixture.md' }),
      refusal('CONNECTOR_REVISION_REVOKED'));
  });

  await t.test('privileges: non-admin actors refused, Gateway runtime and worker cannot reach Admin entry points', async () => {
    const stranger = randomUUID();
    await assert.rejects(service.list(stranger), error => error.status === 404 || error.getStatus?.() === 404);
    await assert.rejects(call('SELECT procurement_connector_detail($1,$2) AS result', [stranger, profileId]), /operator unavailable/);
    await assert.rejects(call('SELECT procurement_connector_binding_activate($1,$2,$3,\'x.key\',\'READ\') AS result', [stranger, account, rev2]), /operator unavailable/);
    const inactive = await value(owner, "INSERT INTO admin_users(id,login,password_hash,display_name,role,active) VALUES($1,'off@example.test','x','Off','ADMIN',false) RETURNING id AS result", [randomUUID()]);
    await assert.rejects(call('SELECT procurement_connector_list($1) AS result', [inactive]), /operator unavailable/);
    const gateway = new Pool({ connectionString: env.db.runtimeUrl });
    gateway.on('error', () => {});
    try {
      for (const sql of ['SELECT procurement_connector_list($1)', 'SELECT procurement_job_connector($1)', 'SELECT procurement_credit_reserve($1,1)',
        'SELECT procurement_credit_summary($1,$1)', 'SELECT procurement_connector_read_test_record($1,\'LIVE\',true,\'{}\')']) {
        await assert.rejects(gateway.query(sql, [actor]), /permission denied/, sql);
      }
      for (const table of ['procurement_connector_profiles', 'procurement_connector_revisions', 'procurement_connector_reviews',
        'procurement_account_bindings', 'procurement_native_wallets', 'procurement_credit_lots', 'procurement_credit_entries']) {
        await assert.rejects(gateway.query(`SELECT * FROM ${table}`), /permission denied/, table);
        await assert.rejects(admin.query(`SELECT * FROM ${table}`), /permission denied/, table);
        await assert.rejects(worker.query(`SELECT * FROM ${table}`), /permission denied/, table);
      }
      const { validateGatewayPrivileges } = await import('../dist/admin/privileges.js');
      await validateGatewayPrivileges(gateway);
    } finally { await gateway.end(); }
    await assert.rejects(worker.query('SELECT procurement_connector_list($1)', [actor]), /permission denied/);
    await assert.rejects(worker.query('SELECT procurement_credit_topup($1,$2,\'{}\')', [actor, walletId]), /permission denied/);
    await assert.rejects(admin.query('SELECT procurement_job_connector($1)', [actor]), /permission denied/);
    await assert.rejects(admin.query('SELECT procurement_credit_reserve($1,1)', [actor]), /permission denied/);
  });

  await t.test('W8 #17: server-computed approval eligibility; CREATE needs a fresh passing read test too', async () => {
    const latest = (await service.detail(actor, profileId)).revisions[0].revision;
    const added = await service.addRevision(actor, profileId, { expectedLatestRevision: latest, document: doc(40) });
    const rev = added.revision.id;
    const eligibility = async () => (await service.detail(actor, profileId)).revisions.find(r => r.id === rev).eligibility;
    assert.deepEqual(await eligibility(), { environment: 'FIXTURE',
      approveRead: { ok: false, reason: 'CONNECTOR_READ_TEST_REQUIRED' }, approveCreate: { ok: false, reason: 'CONNECTOR_READ_APPROVAL_REQUIRED' } });
    await service.review(actor, rev, { kind: 'READ_TEST_PASSED', environment: 'FIXTURE', evidence: { operations: ['balance'] } });
    assert.deepEqual((await eligibility()).approveRead, { ok: true, reason: null });
    await service.review(actor, rev, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'READ' });
    assert.deepEqual(await eligibility(), { environment: 'FIXTURE',
      approveRead: { ok: false, reason: 'CONNECTOR_ALREADY_APPROVED' }, approveCreate: { ok: true, reason: null } });
    // A failed test after READ approval blocks CREATE; so does a passing test older than 7 days.
    await service.review(actor, rev, { kind: 'READ_TEST_FAILED', environment: 'FIXTURE', evidence: { operations: ['balance'] } });
    assert.deepEqual((await eligibility()).approveCreate, { ok: false, reason: 'CONNECTOR_READ_TEST_REQUIRED' });
    const create = extra => service.review(actor, rev, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'CREATE', confirm: true,
      evidenceRef: 'reports/W6-wiring.md', ...extra });
    await assert.rejects(create(), refusal('CONNECTOR_READ_TEST_REQUIRED'));
    await owner.query(`INSERT INTO procurement_connector_reviews(revision_id,kind,environment,created_at)
      VALUES($1,'READ_TEST_PASSED','FIXTURE',clock_timestamp()-interval '8 days')`, [rev]);
    assert.deepEqual((await eligibility()).approveCreate, { ok: false, reason: 'CONNECTOR_READ_TEST_STALE' });
    await assert.rejects(create(), refusal('CONNECTOR_READ_TEST_STALE'));
    await service.review(actor, rev, { kind: 'READ_TEST_PASSED', environment: 'FIXTURE', evidence: { operations: ['balance'] } });

    // W8 #16: secret-looking evidence references are refused through the API; the audit keeps only the length.
    for (const evidenceRef of ['sk-live-abcdef', 'ticket sk_test_12345', 'Bearer abcdef', 'proof 9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddcc']) {
      await assert.rejects(create({ evidenceRef }), error => refusal('SENSITIVE_TEXT')(error) && error.getStatus() === 400, evidenceRef);
    }
    await assert.rejects(create({ evidence: { note: 'sk-key-in-review-note' } }), refusal('SENSITIVE_TEXT'));
    await assert.rejects(create({ evidenceRef: 'AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEfGh' }), refusal('SENSITIVE_TEXT'));
    const approved = await create({ evidenceRef: 'reports/W6-wiring.md task_3.10 ' + randomUUID() });
    assert.equal(approved.replayed, false);
    const meta = (await owner.query(`SELECT metadata FROM admin_audit_logs WHERE action='procurement.connector.review.approved'
      AND target_id=$1 ORDER BY created_at DESC LIMIT 1`, [rev])).rows[0].metadata;
    assert.equal(meta.evidenceRef, undefined);
    assert.equal(meta.evidenceRefLength, ('reports/W6-wiring.md task_3.10 ' + randomUUID()).length);
    const audit = JSON.stringify((await owner.query('SELECT metadata FROM admin_audit_logs')).rows);
    assert.doesNotMatch(audit, /reports\/W6-wiring/);
  });

  await t.test('W8 #16: secret refs, top-up evidence, notes and reasons that look like secrets are refused', async () => {
    const wallet = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'w-s','VND',0) RETURNING id AS result", [supplierId]);
    await service.declareNative(actor, wallet, { currency: 'COIN', scale: 6 });
    const acct = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'acct-s','S') RETURNING id AS result", [supplierId, wallet]);
    await assert.rejects(service.activateBinding(actor, { accountId: acct, revisionId: rev2, secretRef: 'sk-live-key', scope: 'READ' }),
      refusal('SENSITIVE_TEXT'));
    await assert.rejects(service.requestTest(actor, rev2, { kind: 'CONNECTION', environment: 'FIXTURE', secretRef: 'sk_partner' }),
      refusal('SENSITIVE_TEXT'));
    const topup = extra => service.topup(actor, wallet, { topupRef: 'S-' + randomUUID().slice(0, 8), vndPaid: '1000', nativeCreditedMinor: '1000000',
      creditedAt: new Date().toISOString(), evidenceRef: 'bank/1', ...extra });
    await assert.rejects(topup({ evidenceRef: 'Bearer abc' }), refusal('SENSITIVE_TEXT'));
    await assert.rejects(topup({ note: 'key ABCDEFGHIJ0123456789abcdefghij0123' }), refusal('SENSITIVE_TEXT'));
    const lot = await topup({});
    await assert.rejects(service.correct(actor, lot.id, { requestId: randomUUID(), nativeDeltaMinor: '1', vndDelta: '0',
      reason: 'sk_live_abcdefgh' }), refusal('SENSITIVE_TEXT'));
    const other = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('notes-test','Notes','sky','FIXTURE') RETURNING id AS result");
    const fresh = (await service.create(actor, { supplierId: other, document: doc(51) })).revision.id;
    await service.review(actor, fresh, { kind: 'READ_TEST_PASSED', environment: 'FIXTURE' });
    await approve(fresh, 'READ');
    const otherWallet = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'w-notes','VND',0) RETURNING id AS result", [other]);
    await service.declareNative(actor, otherWallet, { currency: 'COIN', scale: 6 });
    const otherAccount = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'notes','Notes') RETURNING id AS result", [other, otherWallet]);
    const bound = await service.activateBinding(actor, { accountId: otherAccount, revisionId: fresh, secretRef: 'sky.partner-key', scope: 'READ' });
    await assert.rejects(service.revokeBinding(actor, bound.id, { reason: 'leaked Bearer xyz' }), refusal('SENSITIVE_TEXT'));
  });

  await t.test('052 startup validation accepts the deployed grants and rejects drift', async () => {
    const { validateAdminPrivileges, validateProcurementWorkerPrivileges } = await import('../dist/admin/privileges.js');
    await validateAdminPrivileges(admin);
    await validateProcurementWorkerPrivileges(worker);
    await owner.query('GRANT EXECUTE ON FUNCTION procurement_credit_topup(uuid,uuid,jsonb) TO procurement_worker');
    await assert.rejects(validateProcurementWorkerPrivileges(worker), /function privileges/);
    await owner.query('REVOKE EXECUTE ON FUNCTION procurement_credit_topup(uuid,uuid,jsonb) FROM procurement_worker');
    await owner.query('ALTER TABLE procurement_jobs DISABLE TRIGGER procurement_job_connector_pin');
    await assert.rejects(validateAdminPrivileges(admin), /guards/);
    await owner.query('ALTER TABLE procurement_jobs ENABLE TRIGGER procurement_job_connector_pin');
    await owner.query('GRANT SELECT ON procurement_credit_lots TO source_admin');
    await assert.rejects(validateAdminPrivileges(admin), /privileges/);
    await owner.query('REVOKE SELECT ON procurement_credit_lots FROM source_admin');
    await validateAdminPrivileges(admin);
  });
});
