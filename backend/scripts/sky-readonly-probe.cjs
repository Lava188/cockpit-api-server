#!/usr/bin/env node
'use strict';

const { constants } = require('node:fs');
const { createHash, randomBytes } = require('node:crypto');
const { open, readFile } = require('node:fs/promises');
const { canonicalDigest } = require('../dist/procurement/profile/engine/index.js');
const { ReadOnlyExecutor } = require('../dist/procurement/profile/read-only.js');
const { createProfileTransport } = require('../dist/procurement/profile/registry.js');
const { SecureTransport } = require('../dist/procurement/profile/transport/index.js');
const { TransportFailure } = require('../dist/procurement/profile/contract.js');

const fieldNames = new Set([
  'accountId', 'balance', 'products', 'variants', 'id', 'label', 'description', 'coins', 'stock', 'unlimited',
  'maxBuyQuantity', 'orders', 'total', 'page', 'pageSize', 'status', 'productId', 'variantId', 'requestId', 'quantity',
  'coinsSpent', 'refundedCoins', 'createdAt', 'deliveredAt', 'content', 'files', 'name', 'mime', 'complaint',
  'keys', 'key', 'dollars', 'quotaUsed', 'expiresAt', 'now', 'email', 'code', 'error',
]);
const orderStatuses = new Set(['processing', 'delivered', 'cancelled']);

function shape(value, depth = 0) {
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (depth >= 6) return { type };
  if (type === 'array') {
    const variants = new Map();
    for (const row of value) {
      const item = shape(row, depth + 1);
      const key = JSON.stringify(item);
      if (!variants.has(key) && variants.size >= 50) continue;
      const variant = variants.get(key) ?? { shape: item, count: 0 };
      variant.count++;
      variants.set(key, variant);
    }
    return { type, count: value.length, variants: [...variants.values()] };
  }
  if (type === 'object') {
    const keys = Object.keys(value).sort();
    const known = keys.filter(key => fieldNames.has(key));
    return { type, fields: Object.fromEntries(known.map(key => [key, shape(value[key], depth + 1)])),
      unknownFieldCount: keys.length - known.length };
  }
  return { type };
}

function summarize(response, operation, requestId, multiQuantityOrders) {
  const { body, status, headers } = response;
  const version = headers['x-sky-api-version'];
  const result = { operation, httpStatus: status, apiVersion: /^\d{4}-\d{2}-\d{2}$/.test(version) ? version : null,
    shape: shape(body) };
  if (operation === 'balance') {
    const value = body?.balance;
    const present = typeof value === 'number' && Number.isFinite(value);
    const [coefficient, exponent = 0] = present ? String(value).split('e') : [];
    result.balance = { present: Object.hasOwn(body ?? {}, 'balance'),
      decimalPlaces: present ? Math.max(0, (coefficient.split('.')[1]?.length ?? 0) - Number(exponent)) : null };
  }
  if (operation === 'orders' || operation === 'reference') {
    const orders = Array.isArray(body?.orders) ? body.orders : [];
    if (operation === 'orders') {
      multiQuantityOrders.clear();
      for (const row of orders) {
        if (typeof row?.id === 'string' && Number.isSafeInteger(row.quantity) && row.quantity > 1) {
          multiQuantityOrders.set(row.id, row.quantity);
        }
      }
    }
    result.orderStatuses = [...new Set(orders.map(row => row?.status).filter(value => orderStatuses.has(value)))].sort();
    result.unknownOrderStatusCount = orders.filter(row => !orderStatuses.has(row?.status)).length;
    result.refundedCoinsFieldCount = orders.filter(row => row && Object.hasOwn(row, 'refundedCoins')).length;
    if (operation === 'reference') {
      result.exactMatchCount = orders.filter(row => row?.requestId === requestId).length;
      result.completePage = Number.isSafeInteger(body?.total) && body.total >= 0 && body.total === orders.length
        && Number.isSafeInteger(body.pageSize) && body.pageSize > 0 && orders.length <= body.pageSize;
    }
  }
  if (operation === 'poolKeys') {
    const counts = new Map();
    for (const row of Array.isArray(body?.keys) ? body.keys : []) {
      if (typeof row?.id === 'string') counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
    }
    result.repeatedOrderIdCount = [...counts.values()].filter(count => count > 1).length;
    result.maxRowsPerOrder = [...counts.values()].reduce((max, count) => Math.max(max, count), 0);
    result.multiQuantityOrderSamples = [...multiQuantityOrders].map(([id, quantity]) => ({
      quantity, poolRowCount: counts.get(id) ?? 0,
    }));
  }
  return result;
}

async function readKey(path) {
  if (constants.O_NOFOLLOW === undefined || process.getuid === undefined) throw new Error('SECURE_FILE_UNAVAILABLE');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o7777) !== 0o600 || stat.uid !== process.getuid()) {
      throw new Error('KEY_FILE_REQUIRES_MODE_0600');
    }
    const buffer = Buffer.alloc(4097);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const key = buffer.subarray(0, length).toString('utf8').trim();
    if (length === buffer.length || !/^[!-~]{8,512}$/.test(key)) throw new Error('INVALID_KEY_FILE');
    return key;
  } finally { await file.close(); }
}

async function runProbe({ profilePath, keyPath, outputPath, requestId, testOnlyLoopbackHttp }) {
  if (!profilePath || !keyPath || !outputPath ||
    (requestId !== undefined && !/^[A-Za-z0-9._-]{16,128}$/.test(requestId))) throw new Error('INVALID_ARGUMENTS');
  const profile = JSON.parse(await readFile(profilePath, 'utf8'));
  const origin = profile.transport?.baseUrl;
  if (!testOnlyLoopbackHttp && origin !== 'https://sky-sky-sky.com/api/partner') throw new Error('INVALID_SKY_ORIGIN');

  const listProfile = structuredClone(profile);
  listProfile.operations.lookup.REFERENCE.request.query = { page: 1, pageSize: 5 };
  const transport = testOnlyLoopbackHttp ? new SecureTransport({ testOnlyLoopbackHttp: true }) : createProfileTransport().transport;
  const key = await readKey(keyPath);
  const environment = testOnlyLoopbackHttp ? 'FIXTURE' : 'LIVE';
  const host = new URL(origin).hostname;
  const salt = randomBytes(32);
  const target = { supplier: 'sky-world', connector: 'sky-world', environment, account: 'sky-probe',
    wallet: 'sky-probe', currency: 'COIN' };
  const results = [];
  const multiQuantityOrders = new Map();
  const resolve = async (ref, scope) => {
    if (ref !== 'sky-probe' || scope.host !== host || scope.supplier !== target.supplier
      || scope.account !== target.account || scope.environment !== environment
      || !['balance', 'catalog', 'lookup', 'verify'].includes(scope.operation)) throw new Error('SECRET_SCOPE_DENIED');
    return key;
  };
  async function capture(operation, document, path, expectedQuery, run) {
    let result;
    const executor = new ReadOnlyExecutor({
      name: target.connector, revisionId: 'sky-probe', document, digest: canonicalDigest(document),
      secretRef: 'sky-probe', environment, testOnlyLoopbackHttp,
      secrets: { resolve, version: async (ref, scope) => createHash('sha256').update(salt)
        .update(await resolve(ref, scope)).digest('hex').slice(0, 32) },
      transport: { async send(destination, request, secret, signal, beforeWrite) {
        const query = Object.fromEntries(request.query);
        if (destination.baseUrl !== origin || request.method !== 'GET' || request.body !== null || request.path !== path
          || request.auth.kind !== 'bearer' || request.auth.name !== 'Authorization'
          || request.query.length !== Object.keys(expectedQuery).length
          || Object.entries(expectedQuery).some(([field, value]) => query[field] !== value)) {
          throw new TransportFailure('DESTINATION_REJECTED', false);
        }
        const response = await transport.send(destination, request, secret, signal, beforeWrite);
        result = summarize(response, operation, requestId, multiQuantityOrders);
        return response;
      } },
    });
    try { await run(executor, AbortSignal.timeout(30_000)); } catch { /* Only report transport metadata and shapes. */ }
    results.push(result ?? { operation, httpStatus: null });
  }

  await capture('balance', profile, '/balance', {}, (executor, signal) => executor.balance(target, signal));
  await capture('products', profile, '/products', { lang: 'vi' }, (executor, signal) => executor.catalog(target, signal));
  // The unfiltered list uses the same lookup transport route. Its mapping
  // result is discarded since there is no reference to match.
  await capture('orders', listProfile, '/orders', { page: '1', pageSize: '5' },
    (executor, signal) => executor.lookup(target, { reference: 'probe-shape-only' }, signal));
  await capture('poolKeys', profile, '/pool-keys', {},
    (executor, signal) => executor.verify(target, 'probe-shape-only', signal));
  if (requestId !== undefined) {
    await capture('reference', profile, '/orders', { page: '1', pageSize: '50', query: requestId },
      (executor, signal) => executor.lookup(target, { reference: requestId }, signal));
  }
  const report = await open(outputPath, 'wx', 0o600);
  try {
    await report.chmod(0o600);
    await report.writeFile(JSON.stringify(results, null, 2) + '\n');
  } finally { await report.close(); }
  return results;
}

if (require.main === module) {
  const [profilePath, keyPath, outputPath, requestId, ...extra] = process.argv.slice(2);
  if (extra.length || !profilePath || !keyPath || !outputPath) {
    console.error('Usage: node scripts/sky-readonly-probe.cjs PROFILE KEY_FILE OUTPUT_JSON [REQUEST_ID]');
    process.exitCode = 1;
  } else {
    runProbe({ profilePath, keyPath, outputPath, requestId }).then(
      results => { console.log(JSON.stringify(results, null, 2)); },
      error => {
        console.error(error.message === 'KEY_FILE_REQUIRES_MODE_0600' ? error.message : 'SKY_PROBE_FAILED');
        process.exitCode = 1;
      },
    );
  }
}

module.exports = { runProbe };
