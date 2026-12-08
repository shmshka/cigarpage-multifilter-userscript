// Bulk cart-price decoding.
//
// The bulk probe writes to the same session cart a customer uses, so every test
// asserts the cart it leaves behind as well as the prices it returns. Every
// fetch here is mocked: no test may touch a real cart.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { loadSources } = require('./bundle.cjs');

const CART_READ = '/api/storefront/cart';

function jsonResponse(body, status) {
  const code = status || 200;
  return { ok: code >= 200 && code < 300, status: code, json: async () => body };
}

// A tiny storefront: one cart, additive line writes, and an adjust call that
// applies the tier price. The mock enforces the rule the real cart enforces:
// until adjust runs, salePrice is whatever the last adjustment left.
function makeShop(options) {
  const opts = options || {};
  const skus = opts.skus || {};
  const prices = opts.prices || {};

  const shop = {
    lines: (opts.lines || []).map((line, index) => ({
      id: line.id || 'L' + (index + 1),
      sku: line.sku,
      productId: line.productId,
      quantity: line.quantity == null ? 1 : line.quantity,
      variantId: line.variantId,
      salePrice: 0,
    })),
    hasCart: opts.hasCart == null ? (opts.lines || []).length > 0 : opts.hasCart,
    cartId: 'c1',
    nextId: 90,
    reject: new Set((opts.reject || []).map(String)),
    calls: [],
    adjustments: 0,
    bulkAdds: 0,
    singleAdds: 0,
    active: 0,
    maxActive: 0,
    delayMs: opts.delayMs || 0,
    failAdjust: !!opts.failAdjust,
    failBulk: !!opts.failBulk,
    failDelete: !!opts.failDelete,
    bulkFailuresRemaining: opts.failBulkOnce ? 1 : 0,
  };

  shop.priceFor = line => {
    const rule = prices[line.sku] || {};
    const one = rule.one == null ? 10 : rule.one;
    const tier = rule.tier == null ? one : rule.tier;
    return line.quantity >= 2 ? tier : one;
  };
  for (const line of shop.lines) line.salePrice = shop.priceFor(line);

  shop.add = (productId, quantity) => {
    const existing = shop.lines.find(line => String(line.productId) === String(productId));
    if (existing) {
      existing.quantity += quantity;
      return;
    }
    const sku = skus[String(productId)] || 'SKU-' + productId;
    shop.lines.push({
      id: 'L' + shop.nextId++,
      sku,
      productId,
      quantity,
      salePrice: shop.priceFor({ sku, quantity }),
    });
  };

  shop.cart = () => ({
    id: shop.cartId,
    lineItems: { physicalItems: shop.lines },
    cartAmount: shop.lines.reduce((sum, line) => sum + line.salePrice * line.quantity, 0),
    discountAmount: 0,
  });

  shop.fetch = async (url, init) => {
    shop.active++;
    shop.maxActive = Math.max(shop.maxActive, shop.active);
    try {
      if (shop.delayMs) await new Promise(resolve => setTimeout(resolve, shop.delayMs));
      const method = (init && init.method) || 'GET';
      shop.calls.push(method + ' ' + url);

      if (url === CART_READ) {
        return jsonResponse(shop.hasCart ? shop.cart() : []);
      }

      if (url.startsWith('/cart.php')) {
        const parsed = new URL(url, 'https://www.cigarpage.com');
        shop.hasCart = true;
        shop.add(
          parsed.searchParams.get('product_id'),
          Number(parsed.searchParams.get('qty') || 1)
        );
        return jsonResponse({});
      }

      if (url.includes('/adjust')) {
        if (shop.failAdjust) return jsonResponse({}, 500);
        shop.adjustments++;
        for (const line of shop.lines) line.salePrice = shop.priceFor(line);
        return jsonResponse({});
      }

      if (method === 'POST' && /\/items$/.test(url)) {
        const body = JSON.parse(init.body);
        const requested = body.lineItems || [];
        const rejected = requested.find(line => shop.reject.has(String(line.productId)));
        if (requested.length > 1) {
          shop.bulkAdds++;
          if (shop.bulkFailuresRemaining > 0) {
            shop.bulkFailuresRemaining--;
            return jsonResponse({ detail: 'bulk batch rejected' }, 400);
          }
        } else shop.singleAdds++;
        if (shop.failBulk || rejected) return jsonResponse({ detail: 'not available' }, 400);
        for (const line of requested) shop.add(line.productId, Number(line.quantity) || 1);
        return jsonResponse(shop.cart());
      }

      if (method === 'PUT') {
        const id = decodeURIComponent(url.split('/').pop());
        const line = shop.lines.find(entry => String(entry.id) === id);
        if (!line) return jsonResponse({ detail: 'missing line' }, 404);
        line.quantity = Number(JSON.parse(init.body).lineItem.quantity);
        return jsonResponse({});
      }

      if (method === 'DELETE') {
        if (shop.failDelete) return jsonResponse({ detail: 'delete failed' }, 500);
        const id = decodeURIComponent(url.split('/').pop());
        shop.lines = shop.lines.filter(entry => String(entry.id) !== id);
        return jsonResponse({});
      }

      return jsonResponse({}, 500);
    } finally {
      shop.active--;
    }
  };

  return shop;
}

async function cartApi(shop) {
  return loadSources({
    expose: ['probeCartPrices', 'probeCartPrice', 'decodeCartPrices', 'emptyCart'],
    fetch: shop.fetch,
  });
}

function postWrites(shop) {
  return shop.calls.filter(call => /^POST .*\/items$/.test(call));
}

// --- bulk prices ------------------------------------------------------------

test('one bulk add prices every row and leaves only the probe lines removed', async () => {
  const shop = makeShop({
    skus: { 1: 'K5-AAA', 2: 'K5-BBB', 3: 'K5-CCC' },
    prices: {
      'K5-AAA': { one: 10, tier: 9 },
      'K5-BBB': { one: 20, tier: 18 },
      'K5-CCC': { one: 30, tier: 27 },
    },
  });
  const api = await cartApi(shop);

  const result = await api.probeCartPrices([
    // Three SKU notations must resolve to the cart's own spelling.
    { sku: '_K5-AAA-QARR', productId: 1 },
    { sku: 'K5-BBB', productId: 2 },
    { sku: 'K5-CCC', productId: 3 },
  ]);

  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual([result.requested, result.measured, result.failed], [3, 3, 0]);
  assert.deepStrictEqual(
    [...result.prices.entries()],
    [
      ['K5-AAA', 10],
      ['K5-BBB', 20],
      ['K5-CCC', 30],
    ]
  );
  assert.strictEqual(postWrites(shop).length, 1, 'one bulk add request, not one per row');
  assert.strictEqual(shop.bulkAdds, 1);
  assert.strictEqual(shop.adjustments, 1, 'the batch is priced once');
  assert.deepStrictEqual(shop.lines, [], 'every probe line is removed');
  assert.strictEqual(
    shop.calls.filter(call => call.startsWith('DELETE ')).length,
    3,
    'cleanup removes exactly the lines the probe created'
  );
});

// --- customer cart restoration ---------------------------------------------

test('an existing line is measured at quantity 1 and restored with its own price', async () => {
  const shop = makeShop({
    lines: [{ sku: 'K5-AAA', productId: 1, quantity: 3 }],
    skus: { 1: 'K5-AAA', 2: 'K5-BBB' },
    prices: {
      'K5-AAA': { one: 30, tier: 27 },
      'K5-BBB': { one: 20, tier: 18 },
    },
  });
  const api = await cartApi(shop);

  const result = await api.probeCartPrices([
    { sku: 'K5-AAA', productId: 1 },
    { sku: 'K5-BBB', productId: 2 },
  ]);

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.prices.get('K5-AAA'), 30, 'the probe price is at quantity 1');
  assert.strictEqual(result.prices.get('K5-BBB'), 20);
  assert.strictEqual(shop.lines.length, 1, 'the added line is gone');
  assert.strictEqual(shop.lines[0].sku, 'K5-AAA');
  assert.strictEqual(shop.lines[0].quantity, 3, 'the customer quantity is restored');
  assert.strictEqual(shop.lines[0].salePrice, 27, 'the customer tier is repriced back');
  assert.strictEqual(shop.adjustments, 2, 'one adjustment to measure, one to restore');
});

// --- partial failures -------------------------------------------------------

test('the panel facade returns a plain price object and a null error', async () => {
  const shop = makeShop({
    skus: { 1: 'K5-AAA', 2: 'K5-BBB' },
    prices: {
      'K5-AAA': { one: 10 },
      'K5-BBB': { one: 20 },
    },
  });
  const api = await cartApi(shop);

  const result = await api.decodeCartPrices([
    { sku: 'K5-AAA-QARR', productId: 1, pagePrice: 12, optionSelections: [] },
    { sku: 'K5-BBB', productId: 2, pagePrice: 22, optionSelections: [] },
  ]);

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.error, null);
  assert.strictEqual(Object.getPrototypeOf(result.prices), Object.prototype);
  assert.deepStrictEqual(result.prices, { 'K5-AAA': 10, 'K5-BBB': 20 });
  assert.deepStrictEqual([result.requested, result.measured, result.failed], [2, 2, 0]);
  assert.deepStrictEqual(result.errors, []);
});

test('a cleanup failure makes the decode result fail even when a price was read', async () => {
  const shop = makeShop({
    skus: { 1: 'K5-AAA' },
    prices: { 'K5-AAA': { one: 10 } },
    failDelete: true,
  });
  const api = await cartApi(shop);

  const result = await api.decodeCartPrices([{ sku: 'K5-AAA', productId: 1 }]);

  assert.strictEqual(result.measured, 1);
  assert.strictEqual(result.ok, false);
  assert.match(result.error, /cart-restore-failed/);
});

test('a partial batch still returns the prices it measured', async () => {
  const shop = makeShop({
    skus: { 1: 'K5-AAA', 2: 'K5-BBB' },
    prices: {
      'K5-AAA': { one: 10 },
      'K5-BBB': { one: 20 },
    },
    reject: [2],
  });
  const api = await cartApi(shop);

  const result = await api.decodeCartPrices([
    { sku: 'K5-AAA', productId: 1 },
    { sku: 'K5-BBB', productId: 2 },
  ]);

  assert.strictEqual(result.ok, true, 'one measured price is still usable');
  assert.deepStrictEqual(result.prices, { 'K5-AAA': 10 });
  assert.strictEqual(result.error, null);
  assert.strictEqual(result.errors.length, 1);
  assert.deepStrictEqual([result.requested, result.measured, result.failed], [2, 1, 1]);
});

test('emptyCart removes every line and reports the count', async () => {
  const shop = makeShop({
    lines: [
      { sku: 'K5-AAA', productId: 1, quantity: 2 },
      { sku: 'K5-BBB', productId: 2, quantity: 1 },
    ],
  });
  const api = await cartApi(shop);

  const result = await api.emptyCart();

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.removed, 2);
  assert.deepStrictEqual(shop.lines, []);
});

test('emptyCart is a clean no-op when there is no cart', async () => {
  const shop = makeShop({ hasCart: false });
  const api = await cartApi(shop);

  const result = await api.emptyCart();

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.removed, 0);
});

test('bulk adds are chunked sequentially and avoid individual fallback', async () => {
  const skus = {};
  const prices = {};
  const requests = [];
  for (let i = 1; i <= 120; i++) {
    const sku = 'K5-' + i;
    skus[i] = sku;
    prices[sku] = { one: 10 + i };
    requests.push({ sku, productId: i, pagePrice: 20 + i });
  }
  const shop = makeShop({ skus, prices });
  const api = await cartApi(shop);

  const result = await api.decodeCartPrices(requests);

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.measured, 120);
  assert.strictEqual(result.bulkAdds, 3, '120 items use 50/50/20 chunks after priming');
  assert.strictEqual(result.singleAdds, 0);
  assert.deepStrictEqual(shop.lines, [], 'cleanup removes every probe line');
});

test('a 100-item decode stays in sequential 50-item chunks', async () => {
  const skus = {};
  const prices = {};
  const requests = [];
  for (let i = 1; i <= 100; i++) {
    const sku = 'K5-' + i;
    skus[i] = sku;
    prices[sku] = { one: 10 + i };
    requests.push({ sku, productId: i, pagePrice: 20 + i });
  }
  const shop = makeShop({ skus, prices });
  const api = await cartApi(shop);

  const result = await api.decodeCartPrices(requests);

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.measured, 100);
  assert.strictEqual(result.bulkAdds, 2, '100 items use two 50-item chunks after priming');
  assert.strictEqual(result.singleAdds, 0);
  assert.deepStrictEqual(shop.lines, []);
});

test('a rejected bulk chunk retries only that chunk individually', async () => {
  const skus = {};
  const prices = {};
  const requests = [];
  for (let i = 1; i <= 120; i++) {
    const sku = 'K5-' + i;
    skus[i] = sku;
    prices[sku] = { one: 10 + i };
    requests.push({ sku, productId: i, pagePrice: 20 + i });
  }
  const shop = makeShop({ skus, prices, failBulkOnce: true });
  const api = await cartApi(shop);

  const result = await api.decodeCartPrices(requests);

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.measured, 120);
  assert.strictEqual(result.bulkAdds, 3);
  assert.strictEqual(result.singleAdds, 50, 'only the first 50-item chunk falls back');
  assert.strictEqual(result.bulkErrors.length, 1);
  assert.deepStrictEqual(shop.lines, []);
});

test('a refused row costs only its own price, and every accepted line is restored', async () => {
  const shop = makeShop({
    lines: [{ sku: 'K5-AAA', productId: 1, quantity: 2 }],
    skus: { 1: 'K5-AAA', 2: 'K5-BBB', 3: 'K5-CCC' },
    prices: {
      'K5-AAA': { one: 30, tier: 27 },
      'K5-BBB': { one: 20, tier: 18 },
      'K5-CCC': { one: 40, tier: 36 },
    },
    reject: [3],
  });
  const api = await cartApi(shop);

  const result = await api.probeCartPrices([
    { sku: 'K5-AAA', productId: 1 },
    { sku: 'K5-BBB', productId: 2 },
    { sku: 'K5-CCC', productId: 3 },
  ]);

  assert.strictEqual(result.ok, false, 'a partial batch is not a complete measurement');
  assert.deepStrictEqual([result.requested, result.measured, result.failed], [3, 2, 1]);
  assert.strictEqual(result.prices.get('K5-AAA'), 30);
  assert.strictEqual(result.prices.get('K5-BBB'), 20);
  assert.strictEqual(result.prices.has('K5-CCC'), false);
  assert.strictEqual(result.errors.length, 1);
  assert.strictEqual(result.errors[0].sku, 'K5-CCC');
  assert.match(result.errors[0].error, /not available/);

  assert.strictEqual(shop.bulkAdds, 1, 'the batch is attempted first');
  assert.strictEqual(shop.singleAdds, 2, 'the refused batch is retried one line at a time');
  assert.strictEqual(shop.lines.length, 1, 'the accepted probe line is removed');
  assert.strictEqual(shop.lines[0].sku, 'K5-AAA');
  assert.strictEqual(shop.lines[0].quantity, 2, 'the customer quantity survives the failure');
  assert.strictEqual(shop.lines[0].salePrice, 27);
});

test('a failed adjust still removes every line the probe added', async () => {
  const shop = makeShop({
    skus: { 1: 'K5-AAA', 2: 'K5-BBB' },
    prices: {
      'K5-AAA': { one: 10 },
      'K5-BBB': { one: 20 },
    },
    failAdjust: true,
  });
  const api = await cartApi(shop);

  const result = await api.probeCartPrices([
    { sku: 'K5-AAA', productId: 1 },
    { sku: 'K5-BBB', productId: 2 },
  ]);

  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.measured, 0);
  assert.strictEqual(shop.lines.length, 0, 'cleanup does not depend on a successful measurement');
  assert.ok(
    result.errors.some(entry => /cart-adjust-failed/.test(entry.error)),
    'the adjust failure is reported'
  );
});

// --- serialization ----------------------------------------------------------

test('bulk and single probes share one cart lock', async () => {
  const shop = makeShop({
    lines: [{ sku: 'K5-AAA', productId: 1, quantity: 2 }],
    skus: { 1: 'K5-AAA' },
    prices: { 'K5-AAA': { one: 30, tier: 27 } },
    delayMs: 2,
  });
  const api = await cartApi(shop);

  const [first, second] = await Promise.all([
    api.probeCartPrice({ productId: 1, sku: 'K5-AAA', qty: 2, pagePrice: 30 }),
    api.probeCartPrices([{ sku: 'K5-AAA', productId: 1 }]),
  ]);

  assert.strictEqual(first.ok, true);
  assert.strictEqual(second.ok, true);
  assert.strictEqual(shop.maxActive, 1, 'cart writes never interleave');
  assert.strictEqual(shop.lines.length, 1);
  assert.strictEqual(shop.lines[0].quantity, 2, 'the last probe restores the customer quantity');
  assert.strictEqual(shop.adjustments, 4, 'each probe reprices after restoring');
});
