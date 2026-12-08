// Decoded-price cache: storage shape, sale scoping and quota behaviour.
//
// Everything here runs against a storage-like object and an explicit clock, so
// expiry and pruning are decided by the test, not by the machine's wall clock.
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  PRICE_CACHE_KEY,
  PRICE_CACHE_MAX_SALES,
  PRICE_CACHE_TTL_MS,
  saleScopeKey,
  normalizePriceCacheSku,
  readPriceCache,
  writePriceCache,
  mergePriceEntries,
  mergePriceCache,
  matchingPagePriceEntries,
} = require('../../src/model/price-cache.js');

const SALE = 'https://www.cigarpage.com/cp-fall-sale';
const NOW = 1700000000000;

function createStorage(options) {
  const opts = options || {};
  const data = new Map(Object.entries(opts.initial || {}));
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => {
      const text = String(value);
      if (opts.maxLength != null && text.length > opts.maxLength) {
        const error = new Error('QuotaExceededError');
        error.name = 'QuotaExceededError';
        throw error;
      }
      data.set(key, text);
    },
    peek: key => (data.has(key) ? data.get(key) : null),
  };
}

function measurement(unitPrice, pagePrice, qty) {
  return { unitPrice, pagePrice, qty };
}

test('the sale scope is origin plus pathname and ignores pager and filter state', () => {
  assert.strictEqual(saleScopeKey(SALE), SALE);
  assert.strictEqual(saleScopeKey(SALE + '?page=2&sort=price#top'), SALE);
  assert.strictEqual(saleScopeKey(SALE + '?page=3'), SALE);
  assert.notStrictEqual(saleScopeKey('https://www.cigarpage.com/cp-spring-sale'), SALE);
  assert.notStrictEqual(saleScopeKey('https://deals.cigarpage.com/cp-fall-sale'), SALE);
  assert.strictEqual(
    saleScopeKey({ origin: 'https://www.cigarpage.com', pathname: '/cp-fall-sale' }),
    SALE
  );
  assert.strictEqual(saleScopeKey('/cp-fall-sale'), '');
  assert.strictEqual(saleScopeKey(''), '');
});

test('SKU keys fold the same decorations a row and a cart line carry', () => {
  assert.strictEqual(normalizePriceCacheSku(' _K5-RP0555-QARR '), 'K5-RP0555');
  assert.strictEqual(normalizePriceCacheSku('K5-RP0555'), 'K5-RP0555');
  assert.strictEqual(normalizePriceCacheSku(null), '');
});

test('a written measurement round-trips with its page price, quantity and timestamp', () => {
  const storage = createStorage();
  const written = writePriceCache(
    storage,
    SALE,
    {
      ' _K5-RP0555-QARR ': measurement(19.99, 25, 4),
      'SKU-B': measurement(15.5, 20, 5),
    },
    NOW
  );

  assert.strictEqual(written.ok, true);
  assert.deepStrictEqual(Object.keys(written.entries).sort(), ['K5-RP0555', 'SKU-B']);

  const entries = readPriceCache(storage, SALE, NOW, PRICE_CACHE_TTL_MS);
  assert.deepStrictEqual(entries['K5-RP0555'], {
    unitPrice: 19.99,
    pagePrice: 25,
    qty: 4,
    timestamp: NOW,
  });
  assert.deepStrictEqual(entries['SKU-B'], {
    unitPrice: 15.5,
    pagePrice: 20,
    qty: 5,
    timestamp: NOW,
  });
});

test('a price decoded on one sale URL is never returned for another', () => {
  const storage = createStorage();
  writePriceCache(storage, SALE, { 'SKU-SHARED': measurement(19.99, 25, 4) }, NOW);

  assert.deepStrictEqual(
    readPriceCache(storage, 'https://www.cigarpage.com/cp-spring-sale', NOW, PRICE_CACHE_TTL_MS),
    {}
  );
  assert.deepStrictEqual(
    readPriceCache(storage, 'https://deals.cigarpage.com/cp-fall-sale', NOW, PRICE_CACHE_TTL_MS),
    {}
  );
  assert.strictEqual(
    Object.keys(readPriceCache(storage, SALE + '?page=2', NOW, PRICE_CACHE_TTL_MS)).length,
    1
  );
});

test('a fresh page URL replaces its own measurements instead of accumulating them', () => {
  const storage = createStorage();
  writePriceCache(storage, SALE, { 'SKU-A': measurement(19.99, 25, 4) }, NOW);
  writePriceCache(storage, SALE, { 'SKU-B': measurement(15.5, 20, 5) }, NOW + 1000);

  assert.deepStrictEqual(
    Object.keys(readPriceCache(storage, SALE, NOW + 1000, PRICE_CACHE_TTL_MS)),
    ['SKU-B']
  );
});

test('reads return empty for a missing, expired or corrupt cache', () => {
  const storage = createStorage();
  assert.deepStrictEqual(readPriceCache(storage, SALE, NOW, PRICE_CACHE_TTL_MS), {});

  writePriceCache(storage, SALE, { 'SKU-A': measurement(19.99, 25, 4) }, NOW);
  assert.deepStrictEqual(
    readPriceCache(storage, SALE, NOW + PRICE_CACHE_TTL_MS + 1, PRICE_CACHE_TTL_MS),
    {}
  );

  const brokenJson = createStorage({ initial: { [PRICE_CACHE_KEY]: '{not json' } });
  assert.deepStrictEqual(readPriceCache(brokenJson, SALE, NOW, PRICE_CACHE_TTL_MS), {});

  const brokenShape = createStorage({
    initial: { [PRICE_CACHE_KEY]: JSON.stringify({ sales: [] }) },
  });
  assert.deepStrictEqual(readPriceCache(brokenShape, SALE, NOW, PRICE_CACHE_TTL_MS), {});

  const brokenEntries = createStorage({
    initial: {
      [PRICE_CACHE_KEY]: JSON.stringify({ sales: { [SALE]: { at: NOW, entries: [] } } }),
    },
  });
  assert.deepStrictEqual(readPriceCache(brokenEntries, SALE, NOW, PRICE_CACHE_TTL_MS), {});
});

test('a malformed entry is dropped while a sound entry in the same scope survives', () => {
  const storage = createStorage({
    initial: {
      [PRICE_CACHE_KEY]: JSON.stringify({
        version: 1,
        sales: {
          [SALE]: {
            at: NOW,
            entries: {
              'SKU-GOOD': { unitPrice: 19.99, pagePrice: 25, qty: 4, timestamp: NOW },
              'SKU-STRING-PRICE': { unitPrice: '19.99', pagePrice: 25, qty: 4, timestamp: NOW },
              'SKU-NO-TIME': { unitPrice: 19.99, pagePrice: 25, qty: 4 },
              'SKU-ZERO-QTY': { unitPrice: 19.99, pagePrice: 25, qty: 0, timestamp: NOW },
            },
          },
        },
      }),
    },
  });

  const entries = readPriceCache(storage, SALE, NOW, PRICE_CACHE_TTL_MS);
  assert.deepStrictEqual(Object.keys(entries), ['SKU-GOOD']);
});

test('merge keeps other SKUs and lets a new measurement replace the whole old one', () => {
  const existing = {
    'SKU-A': { unitPrice: 19.99, pagePrice: 25, qty: 4, timestamp: NOW - 5000 },
    'SKU-KEEP': { unitPrice: 12.5, pagePrice: 18, qty: 10, timestamp: NOW - 5000 },
  };
  const merged = mergePriceEntries(
    existing,
    [
      { sku: 'SKU-A', unitPrice: 18.5, pagePrice: 24, qty: 6 },
      { sku: 'SKU-B', unitPrice: 10, pagePrice: 15, qty: 2 },
      { sku: '', unitPrice: 9, pagePrice: 12, qty: 2 },
      { sku: 'SKU-STRING', unitPrice: '9', pagePrice: 12, qty: 2 },
    ],
    NOW
  );

  assert.deepStrictEqual(merged['SKU-A'], {
    unitPrice: 18.5,
    pagePrice: 24,
    qty: 6,
    timestamp: NOW,
  });
  assert.deepStrictEqual(merged['SKU-KEEP'], existing['SKU-KEEP']);
  assert.deepStrictEqual(Object.keys(merged).sort(), ['SKU-A', 'SKU-B', 'SKU-KEEP']);
  assert.strictEqual(existing['SKU-A'].unitPrice, 19.99, 'the input map is not mutated');
});

test('the storage merge composes read, merge and write for one sale URL', () => {
  const storage = createStorage();
  writePriceCache(storage, SALE, { 'SKU-A': measurement(19.99, 25, 4) }, NOW);

  const result = mergePriceCache(storage, SALE, { 'SKU-B': measurement(15.5, 20, 5) }, NOW + 500);
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(Object.keys(result.entries).sort(), ['SKU-A', 'SKU-B']);

  const entries = readPriceCache(storage, SALE, NOW + 500, PRICE_CACHE_TTL_MS);
  assert.deepStrictEqual(entries['SKU-A'], {
    unitPrice: 19.99,
    pagePrice: 25,
    qty: 4,
    timestamp: NOW,
  });
  assert.deepStrictEqual(entries['SKU-B'], {
    unitPrice: 15.5,
    pagePrice: 20,
    qty: 5,
    timestamp: NOW + 500,
  });
});

test('selection keeps only entries whose page price is the row price now', () => {
  const entries = {
    'SKU-EXACT': { unitPrice: 19.99, pagePrice: 25, qty: 4, timestamp: NOW },
    'SKU-CENTS': { unitPrice: 19.99, pagePrice: 25.004, qty: 4, timestamp: NOW },
    'SKU-CHEAPER': { unitPrice: 18.99, pagePrice: 24.99, qty: 4, timestamp: NOW },
    'SKU-DEARER': { unitPrice: 22.99, pagePrice: 30, qty: 4, timestamp: NOW },
  };

  assert.deepStrictEqual(Object.keys(matchingPagePriceEntries(entries, 25)).sort(), [
    'SKU-CENTS',
    'SKU-EXACT',
  ]);
  assert.deepStrictEqual(matchingPagePriceEntries(entries, '25'), {});
  assert.deepStrictEqual(matchingPagePriceEntries(entries, NaN), {});
  assert.deepStrictEqual(matchingPagePriceEntries(entries, 40), {});
});

test('only the newest 20 sale URLs are kept', () => {
  const storage = createStorage();
  for (let index = 0; index < PRICE_CACHE_MAX_SALES + 2; index++) {
    writePriceCache(
      storage,
      SALE + '-' + index + '?page=2',
      { 'SKU-A': measurement(10 + index, 12 + index, 4) },
      NOW + index * 1000
    );
  }

  const stored = JSON.parse(storage.peek(PRICE_CACHE_KEY));
  assert.strictEqual(Object.keys(stored.sales).length, PRICE_CACHE_MAX_SALES);
  assert.deepStrictEqual(readPriceCache(storage, SALE + '-0', NOW + 22000, PRICE_CACHE_TTL_MS), {});
  assert.deepStrictEqual(readPriceCache(storage, SALE + '-1', NOW + 22000, PRICE_CACHE_TTL_MS), {});
  assert.strictEqual(
    Object.keys(readPriceCache(storage, SALE + '-2', NOW + 22000, PRICE_CACHE_TTL_MS)).length,
    1
  );
  assert.strictEqual(
    Object.keys(readPriceCache(storage, SALE + '-21', NOW + 22000, PRICE_CACHE_TTL_MS)).length,
    1
  );
});

test('a full store sheds older sale URLs rather than throwing', () => {
  const first = createStorage();
  writePriceCache(first, SALE + '-a', { 'SKU-A': measurement(19.99, 25, 4) }, NOW);
  const oneSaleLength = first.peek(PRICE_CACHE_KEY).length;

  const storage = createStorage({ maxLength: oneSaleLength + 20 });
  assert.strictEqual(
    writePriceCache(storage, SALE + '-a', { 'SKU-A': measurement(19.99, 25, 4) }, NOW).ok,
    true
  );
  const second = writePriceCache(
    storage,
    SALE + '-b',
    { 'SKU-B': measurement(15.5, 20, 5) },
    NOW + 1000
  );

  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.sales, 1);
  assert.deepStrictEqual(readPriceCache(storage, SALE + '-a', NOW + 1000, PRICE_CACHE_TTL_MS), {});
  assert.deepStrictEqual(
    Object.keys(readPriceCache(storage, SALE + '-b', NOW + 1000, PRICE_CACHE_TTL_MS)),
    ['SKU-B']
  );
});

test('a store too small for even one page reports failure without throwing', () => {
  const storage = createStorage({ maxLength: 10 });
  const result = writePriceCache(storage, SALE, { 'SKU-A': measurement(19.99, 25, 4) }, NOW);

  assert.strictEqual(result.ok, false);
  assert.strictEqual(storage.peek(PRICE_CACHE_KEY), null);
});

test('a corrupt existing cache is overwritten by the next write', () => {
  const storage = createStorage({ initial: { [PRICE_CACHE_KEY]: 'garbage' } });
  const result = writePriceCache(storage, SALE, { 'SKU-A': measurement(19.99, 25, 4) }, NOW);

  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(Object.keys(readPriceCache(storage, SALE, NOW, PRICE_CACHE_TTL_MS)), [
    'SKU-A',
  ]);
});

test('writing an empty map clears the sale scope', () => {
  const storage = createStorage();
  writePriceCache(storage, SALE, { 'SKU-A': measurement(19.99, 25, 4) }, NOW);
  writePriceCache(storage, SALE, {}, NOW + 1);

  assert.deepStrictEqual(readPriceCache(storage, SALE, NOW + 1, PRICE_CACHE_TTL_MS), {});
  const stored = JSON.parse(storage.peek(PRICE_CACHE_KEY));
  assert.deepStrictEqual(Object.keys(stored.sales), []);
});
