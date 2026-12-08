/* global module */
// A cache of decoded cart prices, scoped to the sale page that produced them.
//
// A decoded price does not belong to a SKU alone: the same pack can be $19.99
// on one sale page and $24.99 on the next, so the sale URL is part of the key.
// Query and hash are not: they carry pager and filter state, and splitting on
// them would fragment the cache across the page's own controls.
//
// Storage is best effort. A missing, expired, corrupt or full store reads as a
// miss, never as an error the panel has to handle.

const PRICE_CACHE_KEY = 'cigarpage-decoded-prices';
const PRICE_CACHE_VERSION = 1;
const PRICE_CACHE_MAX_SALES = 20;
const PRICE_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

// Origin plus pathname, or '' when the URL cannot identify a sale. A relative
// URL has no origin, so it is refused rather than scoped to the wrong site.
function saleScopeKey(url) {
  try {
    if (url && typeof url === 'object') {
      const origin = String(url.origin || '');
      const pathname = String(url.pathname || '');
      return origin && pathname ? origin + pathname : '';
    }
    const parsed = new URL(String(url == null ? '' : url));
    return parsed.origin + parsed.pathname;
  } catch (_) {
    return '';
  }
}

// A row SKU, a cart SKU and a cache key must agree, so this folds the same
// decorations normalizeSku folds: surrounding whitespace, leading underscores,
// and the -QARR suffix the deal pages carry but the catalogue does not.
function normalizePriceCacheSku(value) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/^_+/, '')
    .replace(/-QARR$/i, '')
    .trim();
}

function isPrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// One stored measurement. `at` fills in a missing timestamp for a fresh
// measurement; a stored timestamp is kept, so merging does not make an old
// entry look new. A read passes no fallback, so a stored entry without one is
// corruption rather than an ageless entry that could be reused forever.
function cleanEntry(raw, at) {
  if (!raw || typeof raw !== 'object') return null;
  const timestamp = raw.timestamp == null ? at : raw.timestamp;
  if (!isPrice(raw.unitPrice) || !isPrice(raw.pagePrice)) return null;
  if (!Number.isInteger(raw.qty) || raw.qty <= 0) return null;
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp < 0) return null;
  return {
    unitPrice: raw.unitPrice,
    pagePrice: raw.pagePrice,
    qty: raw.qty,
    timestamp,
  };
}

// Measurements are an object keyed by SKU or a list of { sku, ... }. The key in
// the object form wins so a caller can group rows by SKU without repeating it.
function measurementPairs(measurements) {
  if (!measurements) return [];
  if (Array.isArray(measurements)) {
    return measurements.map(item => [item && item.sku, item]);
  }
  if (typeof measurements !== 'object') return [];
  return Object.keys(measurements).map(key => [key, measurements[key]]);
}

// The stored sales map, or an empty one. Corrupt JSON or a shape this version
// does not understand discards the whole cache instead of guessing at its parts.
function readSales(storage) {
  try {
    const raw =
      storage && typeof storage.getItem === 'function' ? storage.getItem(PRICE_CACHE_KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const sales = parsed.sales;
    if (!sales || typeof sales !== 'object' || Array.isArray(sales)) return {};
    return sales;
  } catch (_) {
    return {};
  }
}

function saleTimestamp(sale) {
  const at = sale && sale.at;
  return typeof at === 'number' && Number.isFinite(at) ? at : 0;
}

// Keep the newest sale URLs. A sale page written now is never the one dropped
// unless the limit is zero, and callers cannot set that.
function pruneSales(sales, keep) {
  const scopes = Object.keys(sales);
  if (scopes.length <= keep) return;
  scopes.sort((a, b) => saleTimestamp(sales[b]) - saleTimestamp(sales[a]));
  for (const scope of scopes.slice(keep)) delete sales[scope];
}

// One write, then progressively smaller ones if the store is full. The newest
// sale URL is always the last one left, so a quota failure can only cost the
// older pages, never the measurement being written now.
function persistSales(storage, sales, entries) {
  const scopes = Object.keys(sales);
  const write = () => {
    try {
      storage.setItem(PRICE_CACHE_KEY, JSON.stringify({ version: PRICE_CACHE_VERSION, sales }));
      return true;
    } catch (_) {
      return false;
    }
  };

  if (write()) return { ok: true, entries, sales: scopes.length };

  while (scopes.length > 1) {
    let oldest = scopes[0];
    for (const scope of scopes) {
      if (saleTimestamp(sales[scope]) < saleTimestamp(sales[oldest])) oldest = scope;
    }
    delete sales[oldest];
    scopes.splice(scopes.indexOf(oldest), 1);
    if (write()) return { ok: true, entries, sales: scopes.length };
  }

  // A single page can still be too large. Report the miss; the next visit
  // decodes the prices again rather than the panel seeing a quota exception.
  return { ok: false, entries, sales: scopes.length };
}

// The measurements for one sale URL, filtered by age. An empty object is the
// only answer for a missing, expired or corrupt scope.
function readPriceCache(storage, url, now, ttlMs) {
  const scope = saleScopeKey(url);
  if (!scope) return {};
  const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const ttl =
    typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : PRICE_CACHE_TTL_MS;

  const sales = readSales(storage);
  const sale = sales[scope];
  if (
    !sale ||
    typeof sale !== 'object' ||
    Array.isArray(sale) ||
    !sale.entries ||
    typeof sale.entries !== 'object' ||
    Array.isArray(sale.entries)
  ) {
    return {};
  }

  const entries = {};
  for (const key of Object.keys(sale.entries)) {
    const sku = normalizePriceCacheSku(key);
    const entry = cleanEntry(sale.entries[key]);
    if (!sku || !entry) continue;
    if (at - entry.timestamp > ttl) continue;
    entries[sku] = entry;
  }
  return entries;
}

// Replace one sale URL's measurements. Keys are normalised, invalid
// measurements are dropped, and an empty map clears the scope. Returns the
// entries actually offered to the store and whether it accepted them.
function writePriceCache(storage, url, entries, now, options) {
  const opts = options || {};
  const keep =
    Number.isInteger(opts.maxSales) && opts.maxSales > 0 ? opts.maxSales : PRICE_CACHE_MAX_SALES;
  const scope = saleScopeKey(url);
  const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const cleaned = mergePriceEntries({}, entries, at);
  if (!scope || !storage || typeof storage.setItem !== 'function') {
    return { ok: false, entries: cleaned, sales: 0 };
  }

  const sales = readSales(storage);
  if (Object.keys(cleaned).length) sales[scope] = { at, entries: cleaned };
  else delete sales[scope];
  pruneSales(sales, keep);
  return persistSales(storage, sales, cleaned);
}

// Existing measurements with fresh ones layered on top. A new measurement for a
// SKU replaces the old one outright: unit price and quantity are read together,
// so keeping one from each measurement would invent a discount nobody saw.
function mergePriceEntries(existing, measurements, now) {
  const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const merged = {};

  const previous = existing && typeof existing === 'object' ? existing : {};
  for (const key of Object.keys(previous)) {
    const sku = normalizePriceCacheSku(key);
    const entry = cleanEntry(previous[key]);
    if (sku && entry) merged[sku] = entry;
  }

  for (const pair of measurementPairs(measurements)) {
    const sku = normalizePriceCacheSku(pair[0]);
    const entry = cleanEntry(pair[1], at);
    if (sku && entry) merged[sku] = entry;
  }
  return merged;
}

// Read, merge and write one sale URL. Expired entries are not carried forward;
// only measurements still fresh enough to trust are preserved.
function mergePriceCache(storage, url, measurements, now, options) {
  const opts = options || {};
  const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const ttl =
    typeof opts.ttl === 'number' && Number.isFinite(opts.ttl) && opts.ttl >= 0
      ? opts.ttl
      : PRICE_CACHE_TTL_MS;
  const existing = readPriceCache(storage, url, at, ttl);
  const merged = mergePriceEntries(existing, measurements, at);
  const result = writePriceCache(storage, url, merged, at, opts);
  return { ok: result.ok, entries: merged, sales: result.sales };
}

// Only entries whose page price is the price the row shows now. Cents are the
// unit of comparison, so a float artefact does not hide a match, and a changed
// sale price hides every old measurement instead of reusing it.
function matchingPagePriceEntries(entries, pagePrice) {
  const matched = {};
  if (typeof pagePrice !== 'number' || !Number.isFinite(pagePrice)) return matched;
  const wanted = Math.round(pagePrice * 100);
  const source = entries && typeof entries === 'object' ? entries : {};
  for (const key of Object.keys(source)) {
    const sku = normalizePriceCacheSku(key);
    const entry = cleanEntry(source[key]);
    if (!sku || !entry) continue;
    if (Math.round(entry.pagePrice * 100) !== wanted) continue;
    matched[sku] = entry;
  }
  return matched;
}

// The source files are concatenated into the userscript's IIFE, but this module
// is also loaded directly by its unit test, so expose the same API when Node
// provides a CommonJS module object.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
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
  };
}
