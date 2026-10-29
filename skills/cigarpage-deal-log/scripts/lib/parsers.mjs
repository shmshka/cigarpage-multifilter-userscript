// Pure normalization helpers shared by the browser extraction scripts and the
// Node collector. Browser-only DOM extraction lives in page-scripts.mjs.

import { toCents } from './util.mjs';

const PACK_RE = /(\d+)\s*(?:-|\s)?(?:pack|pk|cigars?|count|ct)\b/i;
const CIGAR_HYPHEN_RE = /(\d+)\s*-\s*cigars?\b/i;

export function packCount(label) {
  if (!label) return null;
  const text = String(label).replace(/earn\s+\d+\s+cigar\s+points?/gi, '');
  const boxed = text.match(/(?:box|pack|bundle|carton)\s+of\s+(\d+)/i);
  const wheel = text.match(/wheel\s+of\s+(\d+)/i);
  const match = boxed || wheel || text.match(PACK_RE) || text.match(CIGAR_HYPHEN_RE);
  if (!match) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parsePriceCents(value) {
  return toCents(value);
}

// Browser rows are already extracted: {productId, sku, name, pagePrice,
// packLabel, inStock, maxQty, soldOut, raw}. Convert once here so every write
// path uses the same money and pack rules.
export function normalizeSaleRow(row, position) {
  const priceCents = parsePriceCents(row.pagePrice);
  const count = packCount(row.packLabel) ?? packCount(row.name);
  const productId = Number(row.productId);
  return {
    position,
    productId: Number.isFinite(productId) && productId > 0 ? productId : null,
    sku: row.sku || null,
    name: row.name || null,
    packLabel: row.packLabel || null,
    packCount: count,
    shape: row.shape || null,
    size: row.size || null,
    origin: row.origin || null,
    wrapper: row.wrapper || null,
    filler: row.filler || null,
    strength: row.strength || null,
    strengthScore: row.strengthScore == null ? null : Number(row.strengthScore),
    description: row.description || null,
    contents: row.contents || null,
    imageUrl: row.imageUrl || null,
    productUrl: row.productUrl || null,
    pagePriceCents: priceCents,
    msrpCents: parsePriceCents(row.msrp),
    pricePerCigarCents: priceCents != null && count ? Math.round(priceCents / count) : null,
    inStock: row.inStock !== false && row.inStock !== 0 && !row.soldOut,
    maxQty: row.maxQty == null ? null : Number(row.maxQty),
    rawJson: row.raw ? JSON.stringify(row.raw) : null,
  };
}

export function normalizeCatalogHit(hit) {
  const price = hit.price && hit.price.USD && hit.price.USD.default;
  const formatted = hit.price && hit.price.USD && hit.price.USD.default_formated;
  const rawImage = hit.image_url || hit.thumbnail_url || null;
  const imageUrl = rawImage && rawImage.startsWith('//') ? `https:${rawImage}` : rawImage;
  const maxPrice = (() => {
    const m = String(formatted || '').match(/\$[\d,.]+ - \$([\d,.]+)/);
    return m ? toCents('$' + m[1]) : toCents(price);
  })();
  return {
    objectId: String(hit.objectID),
    productId: Number.isFinite(Number(hit.objectID)) ? Number(hit.objectID) : null,
    name: hit.name || null,
    url: hit.url || null,
    typeId: hit.type_id || null,
    shape: null,
    size: null,
    origin: null,
    wrapper: null,
    filler: null,
    strength: null,
    strengthScore: null,
    description: null,
    contents: null,
    imageUrl,
    productUrl: hit.url || null,
    priceCents: toCents(price),
    priceMaxCents: maxPrice,
    priceFormatted: formatted || null,
    inStock: hit.in_stock == null ? null : Boolean(hit.in_stock),
    visibility: hit.visibility_search == null ? null : Number(hit.visibility_search),
    categoriesJson: hit.categories ? JSON.stringify(hit.categories) : null,
    rawJson: null,
  };
}

// Tier classification. Each sample is one item measured at its own base price
// and at qty 2 / qty 4. A fixed tier produces the same unit price for every
// item; a percentage tier produces the same ratio; anything else is unknown.
export function classifyTier(samples) {
  const usable = (samples || []).filter(s =>
    s && s.baseCents > 0 && s.qty2Cents != null && s.qty4Cents != null);
  if (usable.length < 2) return { kind: 'unknown', reason: 'need two items with different base prices' };

  const q2 = new Set(usable.map(s => s.qty2Cents));
  const q4 = new Set(usable.map(s => s.qty4Cents));
  const bases = new Set(usable.map(s => s.baseCents));
  if (q2.size === 1 && q4.size === 1) {
    return {
      kind: 'fixed',
      uniformBase: bases.size === 1,
      qty2Cents: usable[0].qty2Cents,
      qty4Cents: usable[0].qty4Cents,
      reason: bases.size === 1
        ? 'uniform base price; fixed and percentage rules coincide for every observed item'
        : 'same unit price across items',
    };
  }

  const ratios2 = usable.map(s => s.qty2Cents / s.baseCents);
  const ratios4 = usable.map(s => s.qty4Cents / s.baseCents);
  const close = (a, b) => Math.abs(a - b) <= 0.005;
  if (ratios2.every(r => close(r, ratios2[0])) && ratios4.every(r => close(r, ratios4[0]))) {
    return {
      kind: 'percent',
      qty2Ratio: ratios2[0],
      qty4Ratio: ratios4[0],
      reason: 'unit price scales with base price',
    };
  }
  return { kind: 'unknown', reason: 'neither fixed nor common percentage' };
}

// The sale pages state their quantity deals in the deal header, for example
// "Fivers $25 each on 3+" or "10% off when you buy 10+". The list price stays on
// each sale row; this parser only recovers the stated discount rule.
export function parseStatedTier(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const money = clean.match(
    /\$\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(?:each|ea)\b[^.]{0,24}?\b(\d+)\s*\+/i);
  if (money) {
    const unitPriceCents = toCents(`$${money[1]}`);
    const minQty = Number.parseInt(money[2], 10);
    if (Number.isFinite(unitPriceCents) && minQty > 1) {
      return { kind: 'fixed', minQty, unitPriceCents, percent: null, matched: money[0] };
    }
  }
  const percent = clean.match(
    /(\d{1,2}(?:\.\d+)?)\s*%\s*off\b[^.]{0,24}?\b(\d+)\s*\+/i) ||
    clean.match(/\b(\d+)\s*\+\s*(?:get|gets|save[s]?|take[s]?)\s*(\d{1,2}(?:\.\d+)?)\s*%\s*off/i);
  if (percent) {
    const firstIsQty = /^\d+\s*\+/.test(percent[0]);
    const pct = Number.parseFloat(firstIsQty ? percent[2] : percent[1]);
    const minQty = Number.parseInt(firstIsQty ? percent[1] : percent[2], 10);
    if (Number.isFinite(pct) && pct > 0 && pct < 100 && minQty > 1) {
      return { kind: 'percent', minQty, unitPriceCents: null, percent: pct, matched: percent[0] };
    }
  }
  return null;
}
