// Fake supplier HTTP server with a command ledger. Test and QA use only; never a real supplier.
// Standalone: node test/fixtures/procurement-supplier.cjs --port 3171 [--host 127.0.0.1] [--ledger ./ledger.json]
//   GET  /__ledger            -> { ledger, orders, wallets }
//   POST /__control           -> merge scenario controls (see defaults below), returns the effective controls
//   POST /__reset             -> clear orders/ledger, restore wallets and controls
//   GET  /catalog             -> Task 3.8 read-only catalog listing (control: catalog, catalogStatus)
//   GET  /items/:ref/verify   -> B03 re-verification of a delivered item or a verifyRefs reference
const http = require('node:http');
const { writeFileSync } = require('node:fs');

const defaults = () => ({
  unitMinor: '1000',          // price per unit, minor units
  feeMinor: '0',
  discountMinor: '0',
  currency: 'USD',
  quoteTtlMs: 60000,          // quote expiry
  delivery: 'full',           // full | partial | none | late
  deliverCount: null,         // partial: units delivered
  defects: 0,                 // delivered items with a wrong SKU
  expired: 0,                 // delivered items already expired
  duplicates: 0,              // delivered items repeating item 1's credential
  sharedQuota: false,         // all items on one quota resource
  extraItems: 0,              // items beyond the ordered quantity
  lateMs: 0,                  // late: order stays PENDING this long
  validitySeconds: 30 * 86400,
  overrunMinor: '0',          // deliberate supplier misbehaviour: charged above the quoted total and the max
  reject: false,              // definitive 422 rejection
  createFailure: null,        // 'before' (500, nothing recorded) | 'after' (500 after recording and charging)
  hang: {},                   // { balance: true, quote: true, createBefore: true, createAfter: true, lookup: true }
  lookupStatus: null,         // forces an HTTP status on lookup (e.g. 503)
  hideCharge: false,          // order views report chargedMinor null (charge not yet known)
  markRejected: false,        // existing orders report status REJECTED
  rejectReason: 'OUT_OF_STOCK', // reason text on a definitive rejection (may be arbitrary supplier text)
  itemMetadata: null,         // extra fields merged into each delivered item (connector must ignore them)
  requireQuote: true,         // create must carry a known, unexpired quoteRef bound to account/SKU/quantity/currency/total
  balanceDelayMs: 0,          // delay the balance response (quote may expire meanwhile)
  // B03 (R5) re-verification: GET /items/:ref/verify for delivered items and for verifyRefs (MANUAL Sources).
  verifyRefs: [],             // extra references the fixture knows (Owner-enrolled MANUAL Sources)
  verifyResult: 'VALID',      // VALID | INVALID
  verifyReason: 'REVOKED',    // reason on INVALID (may be arbitrary supplier text)
  verifyValiditySeconds: null, // VALID: validUntil = now + this; null = the item's own validity (or validitySeconds)
  verifyStatus: null,         // forces an HTTP status on verify (e.g. 503)
  // Task 3.8: GET /catalog listing (read-only).
  catalog: [{ code: 'SKU-1', category: 'Seats', title: 'Fixture seat', unitMinor: '1000', currency: 'USD', minorScale: 2 }],
  catalogStatus: null,        // forces an HTTP status on the catalog listing
});

function createSupplier({ wallets = { 'wallet-1': { availableMinor: '100000', currency: 'USD' } }, ledgerFile = null } = {}) {
  const initialWallets = JSON.parse(JSON.stringify(wallets));
  let state;
  const reset = () => {
    state = { wallets: JSON.parse(JSON.stringify(initialWallets)), orders: {}, quotes: {}, ledger: [], control: defaults(), seq: 0 };
  };
  reset();
  const hung = new Set();
  const record = (command, detail) => {
    state.ledger.push({ seq: ++state.seq, at: new Date().toISOString(), command, ...detail });
    if (ledgerFile) writeFileSync(ledgerFile, JSON.stringify(state.ledger, null, 1));
  };
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const hang = (res) => { hung.add(res); res.on('close', () => hung.delete(res)); };
  const items = (order) => {
    const c = state.control;
    let count = order.quantity;
    if (c.delivery === 'none') count = 0;
    if (c.delivery === 'partial') count = Math.min(order.quantity, Number(c.deliverCount ?? Math.ceil(order.quantity / 2)));
    if (c.delivery === 'late' && Date.now() < order.createdAt + c.lateMs) count = 0;
    count += Number(c.extraItems || 0);
    const list = [];
    for (let i = 1; i <= count; i++) {
      const defect = i <= Number(c.defects || 0);
      const expired = !defect && i <= Number(c.defects || 0) + Number(c.expired || 0);
      const duplicate = i > 1 && i <= 1 + Number(c.duplicates || 0);
      list.push({
        itemId: `${order.orderId}-${i}`,
        sku: defect ? 'WRONG-SKU' : order.sku,
        upstreamAccount: `acct-${order.orderId}-${i}`,
        quotaResource: c.sharedQuota ? `shared-${order.reference}` : `quota-${order.orderId}-${i}`,
        // Stable per order so a re-fetch reports identical receipts.
        validUntil: new Date(expired ? order.createdAt - 1000 : order.createdAt + c.validitySeconds * 1000).toISOString(),
        secret: `fixture-secret-${order.orderId}-${duplicate ? 1 : i}`,
        ...(c.itemMetadata ?? {}),
      });
    }
    return list;
  };
  const status = (order) => {
    const c = state.control;
    if (order.rejected || c.markRejected) return 'REJECTED';
    if (c.delivery === 'late' && Date.now() < order.createdAt + c.lateMs) return 'PENDING';
    if (c.delivery === 'none') return 'PENDING';
    return c.delivery === 'partial' ? 'PARTIAL' : 'DELIVERED';
  };
  const view = (order) => ({ found: true, orderId: order.orderId, status: status(order),
    chargedMinor: state.control.hideCharge ? null : order.chargedMinor });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fixture');
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = body ? JSON.parse(body) : {};
    const c = state.control;
    try {
      if (url.pathname === '/__ledger') return json(res, 200, { ledger: state.ledger, orders: state.orders, wallets: state.wallets });
      if (url.pathname === '/__control' && req.method === 'POST') {
        state.control = { ...state.control, ...input, hang: { ...(input.hang ?? state.control.hang) } };
        if (input.release) for (const pending of hung) { pending.destroy(); }
        return json(res, 200, state.control);
      }
      if (url.pathname === '/__reset' && req.method === 'POST') { reset(); return json(res, 200, { ok: true }); }
      if (url.pathname === '/catalog' && req.method === 'GET') {
        record('catalog', {});
        if (c.catalogStatus) return json(res, c.catalogStatus, { error: 'forced' });
        return json(res, 200, { observedAt: new Date().toISOString(), items: c.catalog });
      }
      if (url.pathname === '/quote' && req.method === 'POST') {
        record('quote', { account: input.account, sku: input.sku, quantity: input.quantity });
        if (c.hang.quote) return hang(res);
        const total = BigInt(c.unitMinor) * BigInt(input.quantity) + BigInt(c.feeMinor) - BigInt(c.discountMinor);
        const now = Date.now();
        // R2-05: a quote is bound to the account, SKU, quantity, currency and total it was issued for.
        state.quotes['q-' + state.seq] = { expiresAt: now + c.quoteTtlMs, totalMinor: total.toString(), quantity: Number(input.quantity),
          account: input.account, sku: input.sku, currency: c.currency };
        return json(res, 200, { unitMinor: c.unitMinor, feeMinor: c.feeMinor, discountMinor: c.discountMinor,
          totalMinor: total.toString(), currency: c.currency, quoteRef: 'q-' + state.seq, validitySeconds: c.validitySeconds,
          observedAt: new Date(now).toISOString(), expiresAt: new Date(now + c.quoteTtlMs).toISOString() });
      }
      if (url.pathname === '/balance') {
        const wallet = state.wallets[url.searchParams.get('wallet')];
        record('balance', { wallet: url.searchParams.get('wallet') });
        if (c.hang.balance) return hang(res);
        if (c.balanceDelayMs) await new Promise(resolve => setTimeout(resolve, c.balanceDelayMs));
        if (!wallet) return json(res, 404, { error: 'unknown wallet' });
        return json(res, 200, { availableMinor: wallet.availableMinor, currency: wallet.currency,
          observedAt: new Date().toISOString(),
          reflectedReferences: Object.values(state.orders).filter(o => o.wallet === url.searchParams.get('wallet') && !o.rejected).map(o => o.reference) });
      }
      if (url.pathname === '/orders' && req.method === 'POST') {
        record('create-received', { reference: input.reference, quantity: input.quantity, quoteRef: input.quoteRef,
          expectedTotalMinor: input.expectedTotalMinor });
        if (c.hang.createBefore) return hang(res);
        if (c.createFailure === 'before') return json(res, 500, { error: 'temporary' });
        const existing = state.orders[input.reference];
        if (existing) {
          record('create-duplicate', { reference: input.reference, orderId: existing.orderId });
          return json(res, 409, view(existing));
        }
        if (c.reject) {
          record('create-rejected', { reference: input.reference });
          return json(res, 422, { rejected: true, reason: c.rejectReason });
        }
        // R2-05: the contract a connector's supplier must honour before any debit (the fixture models it; no
        // real supplier behaviour is implied): the quote is known, unexpired and bound to this account, SKU,
        // quantity and currency; the expected total equals the quoted total; the current price still equals
        // it, in the quoted currency (R4: an amount is compared together with its currency, never as a bare
        // number of minor units); the wallet to debit holds that currency; and the total does not exceed the
        // stated maximum. Otherwise the create is refused without charge.
        const quoted = state.quotes[input.quoteRef];
        const current = BigInt(c.unitMinor) * BigInt(input.quantity) + BigInt(c.feeMinor) - BigInt(c.discountMinor);
        const refuse = reason => {
          record('create-rejected', { reference: input.reference, reason });
          return json(res, 422, { rejected: true, reason });
        };
        if (c.requireQuote) {
          if (!quoted || quoted.expiresAt <= Date.now()) return refuse('QUOTE_EXPIRED');
          if (quoted.account !== input.account || quoted.sku !== input.sku || quoted.quantity !== Number(input.quantity)
            || quoted.currency !== input.currency || String(input.expectedTotalMinor) !== quoted.totalMinor
            || current.toString() !== quoted.totalMinor || c.currency !== quoted.currency) return refuse('QUOTE_MISMATCH');
        }
        // The current price is in c.currency; a request in another currency is never priced by its bare number.
        if (c.currency !== input.currency) return refuse('CURRENCY_MISMATCH');
        if (input.maxTotalMinor === undefined || current > BigInt(input.maxTotalMinor)) return refuse('INVALID_REQUEST');
        // overrunMinor deliberately breaks the contract (tests of stop-new and accounting).
        const total = current + BigInt(c.overrunMinor);
        const wallet = state.wallets[input.wallet];
        // R4: the debit is made in the wallet's currency, which must be the currency of the quote and request.
        if (wallet && (wallet.currency !== input.currency || (quoted && wallet.currency !== quoted.currency))) return refuse('CURRENCY_MISMATCH');
        if (!wallet || BigInt(wallet.availableMinor) < total) {
          record('create-rejected', { reference: input.reference, reason: 'INSUFFICIENT_FUNDS' });
          return json(res, 422, { rejected: true, reason: 'INSUFFICIENT_FUNDS' });
        }
        wallet.availableMinor = (BigInt(wallet.availableMinor) - total).toString();
        const order = { orderId: 'o' + (Object.keys(state.orders).length + 1) + '-' + input.reference.slice(-6),
          reference: input.reference, wallet: input.wallet, account: input.account, sku: input.sku,
          quantity: Number(input.quantity), chargedMinor: total.toString(), createdAt: Date.now() };
        state.orders[input.reference] = order;
        record('create', { reference: input.reference, orderId: order.orderId, chargedMinor: order.chargedMinor,
          quoteRef: input.quoteRef, expectedTotalMinor: input.expectedTotalMinor });
        if (c.hang.createAfter) return hang(res);
        if (c.createFailure === 'after') return json(res, 500, { error: 'temporary' });
        return json(res, 201, view(order));
      }
      const verify = /^\/items\/([^/]+)\/verify$/.exec(url.pathname);
      if (verify && req.method === 'GET') {
        const reference = decodeURIComponent(verify[1]);
        record('verify', { reference });
        if (c.hang.verify) return hang(res);
        if (c.verifyStatus) return json(res, c.verifyStatus, { error: 'forced' });
        const delivered = Object.values(state.orders).flatMap(order => items(order)).find(item => item.itemId === reference);
        if (!delivered && !(c.verifyRefs ?? []).includes(reference)) return json(res, 404, { found: false });
        const now = Date.now();
        if (c.verifyResult === 'INVALID') return json(res, 200, { status: 'INVALID', reason: c.verifyReason,
          observedAt: new Date(now).toISOString() });
        const validUntil = c.verifyValiditySeconds !== null ? new Date(now + c.verifyValiditySeconds * 1000).toISOString()
          : delivered ? delivered.validUntil : new Date(now + c.validitySeconds * 1000).toISOString();
        return json(res, 200, { status: 'VALID', observedAt: new Date(now).toISOString(), validUntil });
      }
      const match = /^\/orders\/([^/]+)(\/items)?$/.exec(url.pathname);
      if (match && req.method === 'GET') {
        const reference = decodeURIComponent(match[1]);
        record(match[2] ? 'items' : 'lookup', { reference });
        if (c.hang.lookup) return hang(res);
        if (c.lookupStatus) return json(res, c.lookupStatus, { error: 'forced' });
        const order = state.orders[reference];
        if (!order) return json(res, 404, { found: false });
        if (!match[2]) return json(res, 200, view(order));
        return json(res, 200, { items: items(order), complete: ['DELIVERED', 'PARTIAL'].includes(status(order)) });
      }
      json(res, 404, { error: 'not found' });
    } catch (error) {
      json(res, 400, { error: 'bad request' });
    }
  });
  return {
    server,
    listen: (port = 0, host = '127.0.0.1') => new Promise(resolve => server.listen(port, host, () => resolve(server.address().port))),
    close: () => new Promise(resolve => { for (const pending of hung) pending.destroy(); server.closeAllConnections?.(); server.close(() => resolve()); }),
    control: (patch) => { state.control = { ...state.control, ...patch, hang: { ...(patch.hang ?? state.control.hang) } }; },
    releaseHung: () => { for (const pending of hung) pending.destroy(); },
    get ledger() { return state.ledger; },
    get orders() { return state.orders; },
    get wallets() { return state.wallets; },
    commands: (name) => state.ledger.filter(entry => entry.command === name),
    reset,
  };
}

module.exports = { createSupplier, defaults };

if (require.main === module) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
  const port = Number(option('--port', process.env.PROCUREMENT_FIXTURE_PORT ?? '3171'));
  const host = option('--host', '127.0.0.1');
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('Fixture supplier binds to loopback only');
  const wallets = JSON.parse(option('--wallets', '{"wallet-1":{"availableMinor":"100000","currency":"USD"}}'));
  const supplier = createSupplier({ wallets, ledgerFile: option('--ledger', null) });
  supplier.listen(port, host).then(p => console.log(`Fixture supplier listening on http://${host}:${p}`));
  const stop = () => supplier.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
