import test from 'node:test';
import assert from 'node:assert/strict';
import { packCount, normalizeSaleRow, normalizeCatalogHit, classifyTier, parseStatedTier } from '../scripts/lib/parsers.mjs';
import { toCents } from '../scripts/lib/util.mjs';

test('pack count parses labels and names', () => {
  assert.equal(packCount('5-PACK'), 5);
  assert.equal(packCount('BOX OF 20'), 20);
  assert.equal(packCount('10 CIGARS'), 10);
  assert.equal(packCount('4-Cigar Toro Sampler'), 4);
  assert.equal(packCount('Single'), null);
  assert.equal(packCount('Earn 35 Cigar Points'), null);
  assert.equal(packCount('WHEEL OF 30'), 30);
});

test('money prefers a dollar amount over a leading count', () => {
  assert.equal(toCents('2 for $25.00'), 2500);
  assert.equal(toCents('Save $5.00'), 500);
  assert.equal(toCents('$74.96 - $239.40'), 7496);
});

test('numeric zero stock is out of stock', () => {
  const row = normalizeSaleRow({ productId: 1, pagePrice: '$10', inStock: 0 }, 0);
  assert.equal(row.inStock, false);
});

test('sale row normalizes money, pack and per-cigar price', () => {
  const row = normalizeSaleRow({
    productId: '143887', sku: 'K5-SOG6050', name: 'AJ Fernandez New World Cameroon Toro 5pk',
    pagePrice: '25.00', packLabel: '5-PACK', inStock: true,
  }, 3);
  assert.equal(row.productId, 143887);
  assert.equal(row.pagePriceCents, 2500);
  assert.equal(row.packCount, 5);
  assert.equal(row.pricePerCigarCents, 500);
  assert.equal(row.inStock, true);
  assert.equal(row.position, 3);
  const detailed = normalizeSaleRow({
    productId: 1, pagePrice: '$54', packLabel: '10-Cigar',
    shape: 'Toro', size: '6" x 52', origin: 'Nicaragua', wrapper: 'Habano',
    filler: 'Nicaraguan', strength: 'Medium', strengthScore: 60,
    description: 'A blend description', contents: '2 each: Toro, Robusto',
    imageUrl: 'https://example/image.jpg', productUrl: 'https://example/product.html',
  }, 0);
  assert.equal(detailed.shape, 'Toro');
  assert.equal(detailed.strengthScore, 60);
  assert.equal(detailed.contents, '2 each: Toro, Robusto');
  assert.equal(detailed.imageUrl, 'https://example/image.jpg');
});

test('tier classification distinguishes fixed and percentage', () => {
  const fixed = classifyTier([
    { baseCents: 2500, qty2Cents: 2250, qty4Cents: 1999 },
    { baseCents: 1200, qty2Cents: 2250, qty4Cents: 1999 },
  ]);
  assert.equal(fixed.kind, 'fixed');
  assert.equal(fixed.qty2Cents, 2250);

  const percent = classifyTier([
    { baseCents: 1000, qty2Cents: 900, qty4Cents: 800 },
    { baseCents: 2000, qty2Cents: 1800, qty4Cents: 1600 },
  ]);
  assert.equal(percent.kind, 'percent');
  assert.equal(percent.qty2Ratio, 0.9);
  assert.equal(percent.qty4Ratio, 0.8);

  assert.equal(classifyTier([{ baseCents: 1000, qty2Cents: 900, qty4Cents: 800 }]).kind, 'unknown');

  const uniform = classifyTier([
    { baseCents: 2500, qty2Cents: 2250, qty4Cents: 1999 },
    { baseCents: 2500, qty2Cents: 2250, qty4Cents: 1999 },
  ]);
  assert.equal(uniform.kind, 'fixed');
  assert.equal(uniform.uniformBase, true);
});

test('catalog hit normalizes range price and categories', () => {
  const hit = normalizeCatalogHit({
    objectID: '200008',
    name: 'Montecristo 1935 Edicion Nicaragua Diamante',
    url: 'https://www.cigarpage.com/x.html',
    type_id: 'configurable',
    price: { USD: { default: 74.96, default_formated: '$74.96 - $239.40' } },
    in_stock: 1,
    visibility_search: 1,
    categories: { level0: ['Cigars'] },
    image_url: 'https://example/image.jpg',
    thumbnail_url: 'https://example/thumb.jpg',
  });
  assert.equal(hit.productId, 200008);
  assert.equal(hit.priceCents, 7496);
  assert.equal(hit.priceMaxCents, 23940);
  assert.equal(hit.visibility, 1);
  assert.equal(hit.imageUrl, 'https://example/image.jpg');
  assert.equal(hit.productUrl, 'https://www.cigarpage.com/x.html');
  assert.match(hit.categoriesJson, /Cigars/);
});

test('stated quantity deals parse from the deal header', () => {
  assert.deepEqual(
    (({ kind, minQty, unitPriceCents }) => ({ kind, minQty, unitPriceCents }))(
      parseStatedTier("Get your Monte's worth! Fivers $25 each on 3+")),
    { kind: 'fixed', minQty: 3, unitPriceCents: 2500 });
  assert.deepEqual(
    (({ kind, minQty, percent }) => ({ kind, minQty, percent }))(
      parseStatedTier('Save big: 10% off when you buy 10+')),
    { kind: 'percent', minQty: 10, percent: 10 });
  assert.deepEqual(
    (({ kind, minQty, percent }) => ({ kind, minQty, percent }))(
      parseStatedTier('Bundle up: 12+ get 15% off')),
    { kind: 'percent', minQty: 12, percent: 15 });
  assert.equal(parseStatedTier('Top-rated cigars start at $3.63'), null);
  assert.equal(parseStatedTier('73% off at da Page'), null);
  assert.equal(parseStatedTier(''), null);
});
