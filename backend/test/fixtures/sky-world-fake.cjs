const http = require('node:http');
const { createHash } = require('node:crypto');

const apiVersion = '2026-12-05';
const partnerPrefix = '/api/partner';
const microCoin = 1_000_000n;
const requestIdPattern = /^[A-Za-z0-9._-]{16,128}$/;
const orderFields = new Set(['productId', 'variantId', 'quantity', 'days', 'requestId', 'maxCoins']);

const defaults = () => ({
  balance: 350.5,
  deliveryDelayMs: 0,
  bulkDiscountBps: 0,
  badKeyLimit: 5,
  failure: null,
  afterFailure: 503,
  paused: false,
  rf: false,
});

const defaultProducts = () => [
  { id: 'key-credit-pool', label: 'Key Credit Pool API', description: 'Fixture POOL key', pool: true,
    variants: [{ id: '10', label: '10 USD', coins: 12.125001, stock: 20, dollars: 10 }] },
  { id: 'fixture-item', label: 'Món thử', description: 'Hàng thử', coins: 2.5, stock: 25,
    translations: { en: { label: 'Fixture item', description: 'Fixture goods' } } },
];

function toMicro(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Invalid coin');
  // Expand exponent notation exactly, using the JSON number's shortest decimal representation.
  const [decimal, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = decimal.split('.');
  const digits = (whole + fraction).replace(/^0+/, '') || '0';
  const shift = 6 + Number(exponent) - fraction.length;
  if (shift < 0 || digits.replace(/0+$/, '').length > 15) throw new Error('Invalid coin');
  return BigInt(digits) * 10n ** BigInt(shift);
}

function coin(value) {
  if (value < 0n) throw new Error('Invalid coin total');
  const decimal = (value / microCoin) + '.' + (value % microCoin).toString().padStart(6, '0');
  const number = Number(decimal);
  if (toMicro(number) !== value) throw new Error('Invalid coin total');
  return number;
}

function createSkyWorld({ bearer = 'fixture-sky-bearer', products = defaultProducts(), ...options } = {}) {
  const settings = { ...defaults(), ...options };
  const catalog = structuredClone(products);
  for (const product of catalog) {
    for (const item of product.variants ?? [product]) item.price = toMicro(item.coins);
  }
  let balance = toMicro(settings.balance);
  let revision = 0;
  let balanceRevision = 0;
  let productsRevision = 0;
  let badKeys = 0;
  const orders = new Map();
  const byReference = new Map();
  const keys = new Map();
  const ledger = [];
  const timers = new Map();
  const now = () => Math.floor(Date.now() / 1000);

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'x-sky-api-version': apiVersion, ...headers });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const error = (res, status, code, details, headers) =>
    json(res, status, { code, error: code, ...details }, headers);
  const etag = (req, res, body) => {
    const value = '"' + createHash('sha256').update(JSON.stringify(body)).digest('hex') + '"';
    return req.headers['if-none-match'] === value ? json(res, 304, undefined, { etag: value })
      : json(res, 200, body, { etag: value });
  };
  const changeBalance = (amount) => {
    const nextBalance = balance + amount;
    coin(nextBalance);
    balance = nextBalance;
    balanceRevision = ++revision;
  };
  const changeOrder = (order) => { order.revision = ++revision; };
  const availability = (product, item) => {
    const paused = settings.paused || product.paused || item.paused;
    const max = Math.min(50, item.maxBuyQuantity ?? 50, item.stock ?? 50);
    const state = paused ? 'paused' : max === 0 ? 'soldOut' : 'selling';
    return {
      state, maxBuyQuantity: state === 'selling' ? max : 0,
      ...(item.stock === undefined ? (state === 'selling' ? { unlimited: true } : {}) : { stock: item.stock }),
    };
  };
  const stock = () => catalog.flatMap(product => (product.variants ?? [product]).map(item => ({
    productId: product.id, ...(item === product ? {} : { variantId: item.id }), ...availability(product, item),
  })));
  const productList = (lang) => catalog.flatMap(product => {
    const view = (item) => {
      const { state, ...available } = availability(product, item);
      if (state !== 'selling') return null;
      const translation = item.translations?.[lang];
      return { id: item.id, label: translation?.label ?? item.label,
        description: translation?.description ?? item.description ?? product.description,
        coins: coin(item.price), ...available };
    };
    if (!product.variants) {
      const row = view(product);
      return row ? [row] : [];
    }
    const variants = product.variants.map(view).filter(Boolean);
    if (!variants.length) return [];
    const { id, label, description } = product;
    const display = product.translations?.[lang] ?? {};
    const { id: _variant, label: _label, description: _description, ...summary } = variants[0];
    return [{ id, label: display.label ?? label, description: display.description ?? description, ...summary, variants }];
  });

  const orderView = (order) => {
    const { revision: _revision, cost, item: _item, product: _product, days: _days, refundedCoins, ...fields } = order;
    return { ...fields, coinsSpent: coin(cost), balance: coin(balance), ...(refundedCoins ? { refundedCoins } : {}) };
  };
  function settle(order, forceCancel, rf = settings.rf) {
    if (!order || order.status !== 'processing') return false;
    clearTimeout(timers.get(order.id));
    timers.delete(order.id);
    if (forceCancel || rf) {
      order.refundedCoins = coin(order.cost);
      changeBalance(order.cost);
    }
    if (forceCancel) {
      order.status = 'cancelled';
    } else {
      order.status = 'delivered';
      order.deliveredAt = now();
      order.files = [];
      if (rf) {
        order.content = 'RF';
      } else if (order.product.pool) {
        const key = 'sk-fixture-' + order.id;
        order.content = key + '\nFixture POOL key';
        keys.set(order.id, { id: order.id, key, dollars: order.item.dollars, quotaUsed: 0,
          expiresAt: now() + order.days * 86400, status: 'active' });
      } else {
        order.content = 'Fixture delivery ' + order.id;
      }
    }
    changeOrder(order);
    return true;
  }
  function control(patch) {
    const itemPatch = ['price', 'stock'].some(key => Object.hasOwn(patch, key)) ||
      (patch.productId && Object.hasOwn(patch, 'paused'));
    const product = catalog.find(row => row.id === (patch.productId ?? catalog[0]?.id));
    const item = product?.variants ? product.variants.find(row => row.id === (patch.variantId ?? product.variants[0]?.id)) : product;
    if (itemPatch && !item) throw new Error('Unknown fixture product');
    const newBalance = Object.hasOwn(patch, 'balance') ? toMicro(patch.balance) : null;
    const newPrice = Object.hasOwn(patch, 'price') ? toMicro(patch.price) : null;
    if (Object.hasOwn(patch, 'stock') && patch.stock !== null &&
        (!Number.isSafeInteger(patch.stock) || patch.stock < 0)) throw new Error('Invalid fixture stock');
    for (const [key, max] of [['deliveryDelayMs', 2_147_483_647], ['bulkDiscountBps', 10_000], ['badKeyLimit', Number.MAX_SAFE_INTEGER]]) {
      if (Object.hasOwn(patch, key) && (!Number.isSafeInteger(patch[key]) || patch[key] < 0 || patch[key] > max)) {
        throw new Error('Invalid fixture control');
      }
    }
    if (newBalance !== null) changeBalance(newBalance - balance);
    if (newPrice !== null) item.price = newPrice;
    if (Object.hasOwn(patch, 'stock')) item.stock = patch.stock ?? undefined;
    if (Object.hasOwn(patch, 'paused')) {
      if (patch.productId) item.paused = patch.paused;
      else settings.paused = patch.paused;
    }
    for (const key of ['failure', 'afterFailure', 'deliveryDelayMs', 'bulkDiscountBps', 'rf', 'badKeyLimit']) {
      if (Object.hasOwn(patch, key)) settings[key] = patch[key];
    }
    if (itemPatch || Object.hasOwn(patch, 'paused')) productsRevision = ++revision;
    if (patch.deliver) settle(orders.get(patch.deliver), false);
    if (patch.cancel) settle(orders.get(patch.cancel), true);
  }

  function create(res, input) {
    const failure = settings.failure;
    settings.failure = null;
    if (failure === 'before') return error(res, 503, 'source_unavailable', {}, { 'retry-after': '2' });
    if (failure === 'hang') return;
    if (failure === 'oversize') return json(res, 200, { padding: 'x'.repeat(2 * 1024 * 1024) });
    if (failure === 'malformed') {
      res.writeHead(200, { 'content-type': 'application/json', 'x-sky-api-version': apiVersion });
      return res.end('{not JSON');
    }
    if (failure === 'redirect') return json(res, 302, undefined, { location: partnerPrefix + '/balance' });

    if (!input || Array.isArray(input) || typeof input !== 'object' ||
        Object.keys(input).some(key => !orderFields.has(key))) return error(res, 400, 'invalid_request');
    const { productId, variantId, quantity, requestId, maxCoins, days = 1 } = input;
    if (typeof requestId !== 'string' || !requestIdPattern.test(requestId)) return error(res, 400, 'invalid_request_id');
    const signature = JSON.stringify(Object.entries(input).sort(([left], [right]) => left.localeCompare(right)));
    const previous = byReference.get(requestId);
    if (previous) {
      return previous.signature === signature ? json(res, 200, orderView(previous.order))
        : error(res, 409, 'request_id_conflict');
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) return error(res, 400, 'invalid_quantity');
    let ceiling;
    try {
      ceiling = maxCoins === undefined ? null : toMicro(maxCoins);
    } catch {
      return error(res, 400, 'invalid_max_coins');
    }
    const product = catalog.find(row => row.id === productId);
    if (!product) return error(res, 404, 'product_not_found');
    if (product.variants && (typeof variantId !== 'string' || !variantId)) return error(res, 400, 'variant_required');
    const item = product.variants ? product.variants.find(row => row.id === variantId) : product;
    if (!item) return error(res, 404, 'product_not_found');
    if ((!product.pool && Object.hasOwn(input, 'days')) || (!product.variants && variantId !== undefined) ||
        !Number.isInteger(days) || days < 1 || days > 365) return error(res, 400, 'invalid_request');

    const available = availability(product, item);
    if (available.state === 'paused') return error(res, 409, 'sales_paused');
    if (quantity > available.maxBuyQuantity) return error(res, 409, 'sold_out');
    const unitPrice = (item.price * BigInt(10 + 3 * (days - 1)) + 5n) / 10n;
    const gross = unitPrice * BigInt(quantity);
    const discount = quantity > 1 ? gross * BigInt(settings.bulkDiscountBps) / 10_000n : 0n;
    const cost = gross - discount;
    coin(cost);
    if (ceiling !== null && cost > ceiling) return error(res, 409, 'price_changed', { current: coin(cost) });
    if (cost > balance) return error(res, 402, 'shortfall', { needed: coin(cost), have: coin(balance), short: coin(cost - balance) });

    changeBalance(-cost);
    if (item.stock !== undefined) {
      item.stock -= quantity;
      productsRevision = ++revision;
    }
    const order = { id: 'buy_' + (orders.size + 1).toString(16).padStart(24, '0'), requestId, status: 'processing',
      productId, ...(variantId === undefined ? {} : { variantId }), label: item === product ? product.label : product.label + ' · ' + item.label,
      quantity, cost, item, product, days, createdAt: now() };
    changeOrder(order);
    orders.set(order.id, order);
    byReference.set(requestId, { signature, order });
    if (settings.deliveryDelayMs > 0) {
      const timer = setTimeout(() => settle(order, false), settings.deliveryDelayMs);
      timer.unref();
      timers.set(order.id, timer);
    } else {
      settle(order, false);
    }

    if (failure === 'after') {
      if (settings.afterFailure === 'drop') return res.destroy();
      if (settings.afterFailure === 504) return json(res, 504, { error: 'Gateway timeout' });
      return error(res, 503, 'purchase_unconfirmed', {}, { 'retry-after': '2' });
    }
    if (failure === 'unknownStatus') return json(res, 201, { ...orderView(order), status: 'fixture_unknown' });
    return json(res, 201, orderView(order));
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://fixture');
      const method = req.method;
      const path = url.pathname;
      const suppliedBearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
      const redact = (value) => [bearer, suppliedBearer].filter(Boolean).reduce((clean, secret) => clean
        .replaceAll(secret, '[redacted]').replaceAll(encodeURIComponent(secret), '[redacted]'), value);
      const received = { method, path: redact(path), requestId: null };
      ledger.push(received);
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > 8192) return error(res, 400, 'invalid_request');
      }
      let input;
      try {
        input = body ? JSON.parse(body) : {};
      } catch {
        input = null;
      }
      if (typeof input?.requestId === 'string') received.requestId = redact(input.requestId);

      if (path === '/__ledger' && method === 'GET' && !url.search) {
        return json(res, 200, { ledger, balance: coin(balance), orders: [...orders.values()].map(order => ({
          ...orderView(order), requestId: redact(order.requestId),
        })) });
      }
      if (path === '/__control' && method === 'POST' && !url.search) {
        if (!input || typeof input !== 'object' || Array.isArray(input)) return error(res, 400, 'invalid_request');
        control(input);
        return json(res, 200, { ok: true });
      }
      const endpoint = path.startsWith(partnerPrefix + '/') ? path.slice(partnerPrefix.length) : '';
      const orderPath = /^\/orders\/([^/]+)$/.exec(endpoint);
      const queries = method === 'GET' ? {
        '/balance': [], '/products': ['lang'], '/stock': [], '/orders': ['page', 'pageSize', 'query', 'status', 'productId', 'variantId'],
        '/pool-keys': [], '/watch': ['since', 'wait'],
      }[endpoint] ?? (orderPath ? [] : undefined) : method === 'POST' && endpoint === '/orders' ? [] : undefined;
      if (!queries || [...url.searchParams.keys()].some(key => !queries.includes(key))) return error(res, 404, 'unknown_endpoint');
      if (req.headers.authorization !== 'Bearer ' + bearer) {
        badKeys++;
        return badKeys > settings.badKeyLimit
          ? error(res, 429, 'too_many_bad_keys', {}, { 'retry-after': '2' })
          : error(res, 401, 'invalid_key');
      }
      if (endpoint === '/balance') return json(res, 200, { accountId: 'acc_fixture', balance: coin(balance) });
      if (endpoint === '/products') {
        const lang = url.searchParams.get('lang') ?? 'vi';
        if (!['vi', 'en', 'ru', 'pt'].includes(lang)) return error(res, 400, 'invalid_query');
        return etag(req, res, { products: productList(lang) });
      }
      if (endpoint === '/stock') return etag(req, res, { items: stock() });
      if (endpoint === '/pool-keys') return json(res, 200, { keys: [...keys.values()], now: now() });
      if (endpoint === '/orders' && method === 'POST') return create(res, input);
      if (orderPath) {
        const order = orders.get(decodeURIComponent(orderPath[1]));
        return order ? json(res, 200, orderView(order)) : error(res, 404, 'order_not_found');
      }
      if (endpoint === '/orders') {
        const positive = (key, fallback, max) => {
          const raw = url.searchParams.get(key);
          if (raw === null) return fallback;
          const value = Number(raw);
          if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > max) throw new Error();
          return value;
        };
        const page = positive('page', 1, Number.MAX_SAFE_INTEGER);
        const pageSize = positive('pageSize', 50, 200);
        const query = url.searchParams.get('query');
        const status = url.searchParams.get('status');
        const rows = [...orders.values()].reverse().filter(order =>
          (!query || order.id === query || order.requestId === query) &&
          (!status || status === 'all' || order.status === status) &&
          ['productId', 'variantId'].every(key => !url.searchParams.has(key) || url.searchParams.get(key) === order[key]));
        return json(res, 200, { orders: rows.slice((page - 1) * pageSize, page * pageSize).map(orderView),
          total: rows.length, page, pageSize });
      }
      const since = url.searchParams.get('since');
      const cursor = /^fixture\.(\d+)$/.exec(since ?? '');
      const previous = cursor && Number(cursor[1]) <= revision ? Number(cursor[1]) : -1;
      const changed = [];
      const changedOrders = [...orders.values()].filter(order => order.revision > previous)
        .map(({ id, status }) => ({ id, status }));
      if (productsRevision > previous) changed.push('products');
      if (balanceRevision > previous) changed.push('balance');
      if (changedOrders.length || previous === -1) changed.push('orders');
      if (previous === -1) changed.push('api');
      return json(res, 200, { cursor: 'fixture.' + revision, changed, balance: coin(balance), orders: changedOrders,
        ...(changed.includes('products') ? { stock: stock(), stockFull: true } : {}), apiVersion });
    } catch {
      if (!res.headersSent) error(res, 400, 'invalid_request');
      else res.destroy();
    }
  });

  return {
    server,
    listen: () => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise(resolve => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      server.close(resolve);
      server.closeAllConnections();
    }),
    control,
    get ledger() { return ledger; },
    get orders() { return [...orders.values()].map(orderView); },
  };
}

module.exports = { createSkyWorld, defaults };

if (require.main === module) {
  const supplier = createSkyWorld();
  supplier.listen().then(port => process.stdout.write(`Sky World fixture listening on http://127.0.0.1:${port}\n`));
  const stop = () => supplier.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
