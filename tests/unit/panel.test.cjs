// Decisions that live inside panel.js.
//
// These had no automated test at all. They sat behind a 2,000-line file that only
// the live browser suite could reach, so proving a rule took a ten-minute run
// against a site that rotates its sale pages daily.
//
// Nothing was moved to make this possible. The bundle is evaluated with a stubbed
// browser, which is what the userscript actually ships: a copy of a function in
// src/model/ would be a second implementation that tests could pass while the
// shipped one stayed wrong.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { loadSources, passthroughBrandIndex } = require('./bundle.cjs');

const EXPOSE = [
  'rowPassesFilters',
  'measuredPriceFor',
  'percentOffFor',
  'measurementQuantity',
  'lineOf',
  'rangeValueFor',
  'boundedRange',
  'recomputeRanges',
  'loadState',
  'freshUnchecked',
  'roundRangeValue',
  'brandsOf',
  'brandOf',
];

// A fresh panel per test: `brandOf` caches on the entry and `state` is a module
// binding, so a shared instance would let one test's scenario leak into the next.
async function panel(saved) {
  const api = await loadSources({
    expose: EXPOSE,
    storage: saved ? { 'cigarpage-filter-state': JSON.stringify(saved) } : {},
  });
  api.setBrandIndex(passthroughBrandIndex());
  return api;
}

// An entry as the panel holds it. `rowData` maps a DOM node to this shape.
function entry(data) {
  return { data: Object.assign({ brand: 'Oliva', sku: 'SKU-1', price: 20 }, data) };
}

function applyState(api, overrides) {
  const state = api.getState();
  Object.assign(
    state,
    {
      filtersEnabled: true,
      hideSoldOut: false,
      purgedBrands: [],
      purgedSkus: [],
      purgedLines: [],
      unchecked: { brand: [], pack: [] },
      priceRange: { min: null, max: null },
      gaugeRange: { min: null, max: null },
      lengthRange: { min: null, max: null },
    },
    overrides || {}
  );
  return state;
}

// --- roundRangeValue --------------------------------------------------------
//
// It gates every range filter: a "down" that rounds the wrong way silently drops
// the cheapest row from the list, and nothing else in the suite covered it.

test('roundRangeValue rounds outward, so a range never clips a real row', async () => {
  const api = await panel();
  // Paired assertions in one test so a regression cannot pass by breaking both
  // directions symmetrically.
  assert.strictEqual(api.roundRangeValue(19.99, 0.25, 'down'), 19.75);
  assert.strictEqual(api.roundRangeValue(19.99, 0.25, 'up'), 20);
  assert.strictEqual(api.roundRangeValue(5.51, 0.05, 'down'), 5.5);
  assert.strictEqual(api.roundRangeValue(5.51, 0.05, 'up'), 5.55);
  assert.strictEqual(api.roundRangeValue(52, 1, 'down'), 52);
  assert.strictEqual(api.roundRangeValue(52, 1, 'up'), 52);
});

test('roundRangeValue treats a value already on the step as on the step', async () => {
  // Floating-point division makes an exact multiple land a hair below or above the
  // integer. Without an epsilon, the cheapest row of a page whose minimum is
  // exactly on a step boundary disappears from its own range.
  const api = await panel();
  assert.strictEqual(api.roundRangeValue(0.3, 0.1, 'down'), 0.3);
  assert.strictEqual(api.roundRangeValue(0.3, 0.1, 'up'), 0.3);
  assert.strictEqual(api.roundRangeValue(19.75, 0.25, 'down'), 19.75);
  assert.strictEqual(api.roundRangeValue(19.75, 0.25, 'up'), 19.75);
});

// --- percentOffFor ----------------------------------------------------------

test('percentOffFor reports a reduction and refuses a nonsensical one', async () => {
  const api = await panel();
  assert.ok(Math.abs(api.percentOffFor(25, 19.99) - 20.04) < 0.001);
  assert.strictEqual(api.percentOffFor(25, 25), 0);
  // A zero or missing page price cannot express a percentage, and returning 0
  // would claim "no discount" for a row that was never measured.
  assert.strictEqual(api.percentOffFor(0, 1), null);
  assert.strictEqual(api.percentOffFor(null, 1), null);
  assert.strictEqual(api.percentOffFor(25, null), null);
  assert.strictEqual(api.percentOffFor(NaN, 10), null);
});

// --- measurementQuantity ----------------------------------------------------

test('measurementQuantity reads the deal tier and falls back to 4', async () => {
  const api = await panel();

  api.setDealGroup({ title: '54+ ring bulk fivers only: price drops to $19.99 on 4+' });
  assert.strictEqual(api.measurementQuantity(), 4);

  api.setDealGroup({ title: 'Bite-sized 5-Pack edition: $15 each on 5+' });
  assert.strictEqual(api.measurementQuantity(), 5);

  // No stated tier: measuring at 1 would only ever report the page price, so the
  // site's own most common threshold is used.
  api.setDealGroup({ title: '$3 and under: handmade premiums, top brands.' });
  assert.strictEqual(api.measurementQuantity(), 4);

  api.setDealGroup(null);
  assert.strictEqual(api.measurementQuantity(), 4);

  // A "1+" tier is not a tier: quantity 1 is what the page already charges.
  api.setDealGroup({ title: '$20 each on 1+' });
  assert.strictEqual(api.measurementQuantity(), 4);
});

// --- rowPassesFilters -------------------------------------------------------

test('a hidden brand hides its own rows, and only its own', async () => {
  const api = await panel();
  applyState(api, { purgedBrands: ['Oliva'] });

  assert.strictEqual(api.rowPassesFilters(entry({ brand: 'Oliva' }), null), false);
  assert.strictEqual(api.rowPassesFilters(entry({ brand: 'Nub' }), null), true);
});

test('a mixed pack survives hiding one of the brands it mentions', async () => {
  const api = await panel();
  // The bundle rule: hiding a brand must not hide a bundle that merely contains
  // it. The row's own brand is what the purge compares.
  const api2 = await loadSources({ expose: EXPOSE });
  api2.setBrandIndex({
    resolve: raw => String(raw || 'Unknown'),
    resolveTitle: () => 'Unknown',
    // A genuine second house named in the title.
    brandsInTitle: title => (/Nub & Cain/.test(title) ? ['Cain'] : []),
    names: () => [],
  });
  applyState(api2, { purgedBrands: ['Cain'] });

  const mixed = {
    data: { brand: 'Nub', sku: 'X', price: 20, name: 'Nub & Cain 16-Cigar Sampler' },
  };
  assert.deepStrictEqual(api2.brandsOf(mixed), ['Nub', 'Cain']);
  // Cain is hidden, Nub is not: every brand must be hidden before the row goes.
  assert.strictEqual(api2.rowPassesFilters(mixed, null), true);

  applyState(api2, { purgedBrands: ['Nub', 'Cain'] });
  assert.strictEqual(api2.rowPassesFilters(mixed, null), false);

  void api;
});

test('a SKU purge compares on the normalised key', async () => {
  const api = await panel();
  applyState(api, { purgedSkus: ['K5-RP0555'] });

  // The stored key has the sale suffix and underscore prefix stripped. A raw
  // comparison against the row's own notation never matched, so the purge looked
  // inert; both notations the site emits must hit the same entry.
  assert.strictEqual(
    api.rowPassesFilters(entry({ brand: 'Rocky Patel', sku: 'K5-RP0555' }), null),
    false
  );
  assert.strictEqual(
    api.rowPassesFilters(entry({ brand: 'Rocky Patel', sku: 'K5-RP0555-QARR' }), null),
    false
  );
  assert.strictEqual(
    api.rowPassesFilters(entry({ brand: 'Rocky Patel', sku: '_K5-RP0555' }), null),
    false
  );
  assert.strictEqual(
    api.rowPassesFilters(entry({ brand: 'Rocky Patel', sku: 'K5-RP0556' }), null),
    true
  );
});

test('a line purge is exact', async () => {
  const api = await panel();
  // The line is the name before the vitola, so a collaboration with its own name
  // is a different line.
  applyState(api, { purgedLines: ['montecristo'] });

  assert.strictEqual(
    api.rowPassesFilters(
      entry({ brand: 'Montecristo', sku: 'A', name: 'Montecristo Robusto' }),
      null
    ),
    false
  );
  assert.strictEqual(
    api.rowPassesFilters(
      entry({ brand: 'Montecristo', sku: 'B', name: 'Montecristo No. 3 (5.5"x44) - 5 Cigars' }),
      null
    ),
    false
  );
  assert.strictEqual(
    api.rowPassesFilters(
      entry({
        brand: 'Montecristo',
        sku: 'C',
        name: 'Montecristo Nicaragua by AJ Fernandez Robusto',
      }),
      null
    ),
    true
  );
});

test('a purge saved under the old folded key still hides every wrapper', async () => {
  const api = await panel();
  const parents = {
    'SKU-HAB': 'Rocky Patel The Edge Habano',
    'SKU-MAD': 'Rocky Patel The Edge Maduro',
  };
  api.setEnrichment({
    productNameForSku: sku => parents[String(sku || '').trim()] || '',
    productFor: () => null,
    resolve: () => ({ brand: null, sku: null, source: 'none' }),
  });
  const habano = () => entry({ sku: 'SKU-HAB', name: 'Rocky Patel The Edge Habano Robusto' });
  const maduro = () => entry({ sku: 'SKU-MAD', name: 'Rocky Patel The Edge Maduro Robusto' });

  applyState(api, { purgedLines: ['rocky patel the edge'] });
  assert.strictEqual(api.rowPassesFilters(habano(), null), false);
  assert.strictEqual(api.rowPassesFilters(maduro(), null), false);

  applyState(api, { purgedLines: ['rocky patel the edge habano'] });
  assert.strictEqual(api.rowPassesFilters(habano(), null), false);
  assert.strictEqual(api.rowPassesFilters(maduro(), null), true);
});

test('ranges exclude rows outside them and keep unmeasured rows', async () => {
  const api = await panel();
  applyState(api, { priceRange: { min: 10, max: 20 } });

  assert.strictEqual(api.rowPassesFilters(entry({ price: 10 }), null), true);
  assert.strictEqual(api.rowPassesFilters(entry({ price: 20 }), null), true);
  assert.strictEqual(api.rowPassesFilters(entry({ price: 9.99 }), null), false);
  assert.strictEqual(api.rowPassesFilters(entry({ price: 20.01 }), null), false);
  // A row with no price is not a row cheap enough to include, and excluding it
  // would hide a product the user never filtered on.
  assert.strictEqual(api.rowPassesFilters(entry({ price: NaN }), null), true);
});

test('range handles may meet but never cross', async () => {
  const api = await panel();
  const config = { step: 1 };
  assert.deepStrictEqual(api.boundedRange(config, 'min', 25, { min: 10, max: 20 }, 0, 30), {
    min: 20,
    max: 20,
  });
  assert.deepStrictEqual(api.boundedRange(config, 'max', 5, { min: 10, max: 20 }, 0, 30), {
    min: 10,
    max: 10,
  });
  assert.deepStrictEqual(api.boundedRange(config, 'min', 12, { min: 10, max: 20 }, 0, 30), {
    min: 12,
    max: 20,
  });
});

test('saved range defaults load and clamp to the current catalogue bounds', async () => {
  const api = await panel({
    rangeDefaults: {
      price: { min: 10, max: 20 },
      pricePerStick: { min: 1, max: 3 },
    },
  });
  const rows = [
    entry({ sku: 'A', price: 5, pack: '10 Cigars', sizeGauge: 50, sizeLength: 5 }),
    entry({ sku: 'B', price: 25, pack: '5 Cigars', sizeGauge: 60, sizeLength: 6 }),
  ];
  api.setRowData(new Map(rows.map(row => [row, row])));
  api.recomputeRanges();
  assert.deepStrictEqual(api.getState().priceRange, { min: 10, max: 20 });
  assert.deepStrictEqual(api.getState().pricePerStickRange, { min: 1, max: 3 });
});

test('price per stick uses the pack count and a measured price when present', async () => {
  const api = await panel();
  const config = { id: 'pricePerStick' };
  const row = entry({ sku: 'A', price: 20, pack: '10 Cigars' });
  assert.strictEqual(api.rangeValueFor(row, config), 2);
  api.getPriceProbe().prices.set('A', { ok: true, unitPrice: 15, qty: 1, pagePrice: 20 });
  assert.strictEqual(api.rangeValueFor(row, config), 1.5);
  assert.strictEqual(api.rangeValueFor(row, { id: 'price' }), 15);
});

test('price per stick filters packages by their unit cost', async () => {
  const api = await panel();
  applyState(api, { pricePerStickRange: { min: 1, max: 2 } });
  assert.strictEqual(api.rowPassesFilters(entry({ price: 20, pack: '10 Cigars' }), null), true);
  assert.strictEqual(api.rowPassesFilters(entry({ price: 30, pack: '10 Cigars' }), null), false);
  assert.strictEqual(api.rowPassesFilters(entry({ price: 30, pack: '20 Cigars' }), null), true);
});

test('an unchecked value hides only rows that carry it', async () => {
  const api = await panel();
  applyState(api, { unchecked: { brand: [], pack: ['5 Cigars'] } });

  assert.strictEqual(api.rowPassesFilters(entry({ pack: '5 Cigars' }), null), false);
  assert.strictEqual(api.rowPassesFilters(entry({ pack: '20 Cigars' }), null), true);
  // A row that does not publish the filtered field is not a row that was skipped.
  assert.strictEqual(api.rowPassesFilters(entry({ pack: '' }), null), true);
});

test('the sold-out toggle and preview do not leak into each other', async () => {
  const api = await panel();
  applyState(api, { hideSoldOut: true });

  assert.strictEqual(api.rowPassesFilters(entry({ soldOut: true }), null), false);
  assert.strictEqual(api.rowPassesFilters(entry({ soldOut: false }), null), true);

  // A preview narrows to one brand regardless of the sold-out toggle, so the
  // "focus" action shows a brand's whole picture rather than a filtered subset.
  api.setPreviewBrand('Nub');
  assert.strictEqual(api.rowPassesFilters(entry({ brand: 'Nub', soldOut: true }), null), true);
  assert.strictEqual(api.rowPassesFilters(entry({ brand: 'Oliva', soldOut: false }), null), false);
});

test('filters off means nothing is hidden', async () => {
  const api = await panel();
  applyState(api, { filtersEnabled: false, purgedBrands: ['Oliva'], purgedSkus: ['SKU-1'] });

  assert.strictEqual(api.rowPassesFilters(entry({ brand: 'Oliva' }), null), true);
});

test('skipping a tab lets its own counts ignore that tab', async () => {
  const api = await panel();
  applyState(api, { unchecked: { brand: [], pack: ['5 Cigars'] } });

  const row = entry({ pack: '5 Cigars' });
  // The Brand tab's counts ask "how many rows of this brand would show", which
  // must not be zero merely because Packaging is unchecked.
  assert.strictEqual(api.rowPassesFilters(row, 'pack'), true);
  assert.strictEqual(api.rowPassesFilters(row, null), false);
});

// --- measuredPriceFor -------------------------------------------------------

test('a direct measurement is the only price source', async () => {
  const api = await panel();
  applyState(api, {});

  api.getPriceProbe().prices.set('SKU-1', { ok: true, unitPrice: 10, qty: 1, pagePrice: 25 });
  const direct = api.measuredPriceFor(entry({ brand: 'Oliva', sku: 'SKU-1', price: 25 }));
  assert.strictEqual(direct.source, 'pack');
  assert.strictEqual(direct.unitPrice, 10);
  assert.strictEqual(
    api.measuredPriceFor(entry({ brand: 'Oliva', sku: 'OTHER', price: 25 })),
    null
  );
});

test('decoded price cache is scoped to the sale URL and current page price', async () => {
  const now = Date.now();
  const storage = {
    'cigarpage-decoded-prices': JSON.stringify({
      version: 1,
      sales: {
        'https://www.cigarpage.com/sale-a': {
          at: now,
          entries: {
            'K5-AAA': { unitPrice: 8, pagePrice: 10, qty: 1, timestamp: now },
          },
        },
        'https://www.cigarpage.com/sale-b': {
          at: now,
          entries: {
            'K5-AAA': { unitPrice: 7, pagePrice: 10, qty: 1, timestamp: now },
          },
        },
      },
    }),
  };
  const api = await loadSources({
    expose: ['restoreDecodedPriceCache', 'measuredPriceFor'],
    storage,
    href: 'https://www.cigarpage.com/sale-a',
    pathname: '/sale-a',
  });
  api.setBrandIndex(passthroughBrandIndex());

  assert.strictEqual(api.restoreDecodedPriceCache(), 1);
  assert.strictEqual(api.measuredPriceFor(entry({ sku: 'K5-AAA-QARR', price: 10 })).unitPrice, 8);
  assert.strictEqual(api.measuredPriceFor(entry({ sku: 'K5-AAA', price: 12 })), null);
});

test('decoded prices are written under the current sale URL only', async () => {
  const api = await loadSources({
    expose: ['cacheDecodedPrices'],
    storage: {},
    href: 'https://www.cigarpage.com/sale-a',
    pathname: '/sale-a',
  });
  api.cacheDecodedPrices([{ sku: 'K5-AAA', pagePrice: 10 }], { 'K5-AAA': 8 });
  api.env.location.pathname = '/sale-b';
  api.cacheDecodedPrices([{ sku: 'K5-AAA', pagePrice: 10 }], { 'K5-AAA': 7 });

  const stored = JSON.parse(api.env.store.getItem('cigarpage-decoded-prices'));
  assert.deepStrictEqual(Object.keys(stored.sales).sort(), [
    'https://www.cigarpage.com/sale-a',
    'https://www.cigarpage.com/sale-b',
  ]);
  assert.strictEqual(
    stored.sales['https://www.cigarpage.com/sale-a'].entries['K5-AAA'].unitPrice,
    8
  );
  assert.strictEqual(
    stored.sales['https://www.cigarpage.com/sale-b'].entries['K5-AAA'].unitPrice,
    7
  );
});

test('a row that already has a price is left out of the next decode', async () => {
  const api = await loadSources({ expose: ['visibleDecodeRequests'] });
  api.setBrandIndex(passthroughBrandIndex());
  const first = entry({ sku: 'SKU-1', productId: '1', price: 10 });
  const second = entry({ sku: 'SKU-2', productId: '2', price: 20 });
  api.setRowData(
    new Map([
      [{}, first],
      [{}, second],
    ])
  );
  api.getPriceProbe().prices.set('SKU-1', { ok: true, unitPrice: 8, qty: 1, pagePrice: 10 });

  const requests = api.visibleDecodeRequests();

  assert.deepStrictEqual(
    requests.map(request => request.sku),
    ['SKU-2'],
    'the capped run continues with the rows still missing a price'
  );
});

test('no measurement means no price, never an invented one', async () => {
  const api = await panel();
  applyState(api, {});
  assert.strictEqual(api.measuredPriceFor(entry({ brand: 'Unmeasured', sku: 'NONE' })), null);
});

// --- the status line --------------------------------------------------------

test('the status line tracks the latest decode state', async () => {
  const api = await loadSources({ expose: ['setProbeStatus'] });

  api.setProbeStatus(api.getPriceProbe(), 'error', 'line-vanished-after-adjust');
  assert.strictEqual(api.getPriceProbe().status, 'error');
  assert.strictEqual(api.getPriceProbe().message, 'line-vanished-after-adjust');

  api.setProbeStatus(api.getPriceProbe(), 'ready', 'Decoded 12 cart prices');
  assert.strictEqual(api.getPriceProbe().status, 'ready');
  assert.strictEqual(api.getPriceProbe().message, 'Decoded 12 cart prices');
});

test('an idle panel has no status to show', async () => {
  const api = await loadSources({ expose: [] });
  assert.strictEqual(api.getPriceProbe().status, 'idle');
});

// --- row scanning -----------------------------------------------------------

test('a repeated row key is a duplicate when the tracked row is still present', async () => {
  // The storefront's own loader can append a second copy of a product the panel
  // already manages. That node must be removed, not tracked twice.
  const { buildRows, runScan } = require('./scan-harness.cjs');

  const world = buildRows([{ sku: 'SKU-A' }, { sku: 'SKU-B' }]);
  const api = await runScan(world);
  assert.strictEqual(api.scanned(), true, 'the first scan tracks both rows');
  assert.strictEqual(api.tracked(), 2);
  assert.strictEqual(api.alive(), 2);

  // A duplicate arrives while the original is still on the page.
  world.append({ sku: 'SKU-A', duplicate: true });
  assert.strictEqual(api.scanned(), true);
  assert.strictEqual(api.tracked(), 2, 'the product is still tracked once');
  assert.strictEqual(api.alive(), 2, 'the duplicate node was removed');
});

test('a re-render with unchanged keys is adopted, not discarded', async () => {
  // The theme can replace every row node while rendering the same products. The
  // new nodes are the real listing. Discarding them as duplicates — which is what
  // comparing keys alone did — left the panel tracking nothing while the page
  // still showed products.
  const { buildRows, runScan } = require('./scan-harness.cjs');

  const world = buildRows([{ sku: 'SKU-A' }, { sku: 'SKU-B' }]);
  const api = await runScan(world);
  assert.strictEqual(api.tracked(), 2);

  // A re-render: the storefront detaches the old nodes and inserts new ones.
  world.replaceAll([{ sku: 'SKU-A' }, { sku: 'SKU-B' }]);
  assert.strictEqual(api.scanned(), true);
  assert.strictEqual(api.tracked(), 2, 'the new nodes are tracked');
  assert.strictEqual(api.alive(), 2, 'no row was deleted from the page');
});

test('a re-render keeps what the panel knew about the product', async () => {
  // A purge, a measurement and a resolved brand are decisions about the product,
  // not about the node. Re-deriving them would silently re-show a hidden row.
  const { buildRows, runScan } = require('./scan-harness.cjs');

  const world = buildRows([{ sku: 'SKU-A' }]);
  const api = await runScan(world);
  api.markFirst({ brand: 'Oliva', line: 'oliva serie v', hidden: true });

  world.replaceAll([{ sku: 'SKU-A' }]);
  api.scanned();

  const entry = api.first();
  assert.strictEqual(entry.brand, 'Oliva', 'the resolved brand survived');
  assert.strictEqual(entry.line, 'oliva serie v', 'the resolved line survived');
  assert.strictEqual(entry.hidden, true, 'the row keeps its hidden state');
});

test('a row the storefront dropped is no longer tracked', async () => {
  const { buildRows, runScan } = require('./scan-harness.cjs');

  const world = buildRows([{ sku: 'SKU-A' }, { sku: 'SKU-B' }]);
  const api = await runScan(world);
  assert.strictEqual(api.tracked(), 2);

  // The product genuinely left the listing (a facet was applied): the panel must
  // forget it so its counts describe the page.
  world.replaceAll([{ sku: 'SKU-A' }]);
  api.scanned();
  assert.strictEqual(api.tracked(), 1);
  assert.strictEqual(api.alive(), 1);
});

// --- clipboard ---------------------------------------------------------------

test('Safari takes the synchronous copy path, other engines prefer the async API', async () => {
  // Safari rejects clipboard.writeText outside a user gesture, and a promise
  // resolved after the click handler returns is not a gesture any more. The copy
  // button therefore routes Safari through execCommand instead. That branch was
  // dropped in an earlier rebuild and nothing caught it.
  const { runCopyProbe } = require('./bundle.cjs');

  const safari = runCopyProbe('Mozilla/5.0 (Macintosh) Version/17.0 Safari/605.1.15');
  assert.strictEqual(safari.execCommand, 1, 'Safari uses execCommand');
  assert.strictEqual(safari.writeText, 0, 'Safari does not call the async API');

  const chrome = runCopyProbe('Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36');
  assert.strictEqual(chrome.writeText, 1, 'Chrome uses the async API');
  assert.strictEqual(chrome.execCommand, 0, 'Chrome does not fall back needlessly');
});

// --- product lines ----------------------------------------------------------
//
// A line is the storefront's own name for the product family, not a string parsed
// out of a row title. The title carries size and packaging, and stripping those
// back is what produced wrong lines ("La Aurora" for "La Aurora 107 Nicaragua").

function fakeEnrichment(bySku) {
  return {
    productNameForSku: sku => bySku[String(sku || '').trim()] || '',
  };
}

test('a line comes from the catalogue family when the pack is known', async () => {
  const api = await loadSources({ expose: ['lineOf', 'lineNameFor'] });
  api.setEnrichment(
    fakeEnrichment({
      'K5-OLN4546': 'Oliva Serie V Melanio',
      'KB-ALP6062-20-B': 'Alec Bradley Prensado Double T',
    })
  );

  const entry = {
    data: {
      layout: 'deal-list',
      sku: 'K5-OLN4546',
      name: 'Oliva Serie V Melanio Natural No. 4 5pk',
    },
  };
  assert.strictEqual(api.lineOf(entry), 'oliva serie v melanio');
  assert.strictEqual(entry.lineName, 'Oliva Serie V Melanio');
});

test('a reviewed family name keeps its wrapper as its line', async () => {
  const api = await loadSources({ expose: ['lineOf'] });
  api.setEnrichment(fakeEnrichment({ 'KB-LP94032-50': 'Rocky Patel The Edge Habano' }));

  const entry = {
    data: {
      layout: 'deal-list',
      sku: 'KB-LP94032-50',
      name: 'Rocky Patel The Edge Habano Robusto',
    },
  };
  api.lineOf(entry);
  assert.strictEqual(entry.lineName, 'Rocky Patel The Edge Habano');
  assert.strictEqual(entry.line, 'rocky patel the edge habano');
  assert.strictEqual(entry.foldedLine, 'rocky patel the edge');
});

test('a category card is its own family, so it has a line', async () => {
  // A category card is a parent product with no pack chosen. Previously it could
  // never offer a line, because its title carries no size to cut at.
  const api = await loadSources({ expose: ['lineOf'] });
  const entry = { data: { layout: 'category', sku: null, name: 'Oliva Serie V Melanio' } };
  api.lineOf(entry);
  assert.strictEqual(entry.lineName, 'Oliva Serie V Melanio');
  assert.strictEqual(entry.line, 'oliva serie v melanio');
});

test('a category card uses the catalogue parent name, not its sized title', async () => {
  const api = await loadSources({ expose: ['lineOf'] });
  api.setEnrichment({
    productNameForSku: () => '',
    productFor: id => (id === 'uid-1' ? { name: 'Oliva Serie V Melanio' } : null),
    resolve: () => ({ brand: null, sku: null, source: 'none' }),
  });
  const entry = {
    data: {
      layout: 'category',
      productId: 'uid-1',
      name: 'Oliva Serie V Melanio Natural No. 4 5pk',
    },
  };
  api.lineOf(entry);
  assert.strictEqual(entry.lineName, 'Oliva Serie V Melanio');
  assert.strictEqual(entry.line, 'oliva serie v melanio');
});

test('a category card applies the reviewed line to its catalogue parent', async () => {
  const api = await loadSources({ expose: ['lineOf'] });
  api.setEnrichment({
    productNameForSku: () => '',
    productFor: id => (id === 'uid-2' ? { name: 'Rocky Patel The Edge Habano' } : null),
    resolve: () => ({ brand: null, sku: null, source: 'none' }),
  });
  const entry = {
    data: { layout: 'category', productId: 'uid-2', name: 'Rocky Patel The Edge Habano' },
  };
  api.lineOf(entry);
  assert.strictEqual(entry.lineName, 'Rocky Patel The Edge Habano');
});

test('a category card without a catalogue hit still loses packaging', async () => {
  const api = await loadSources({ expose: ['lineOf'] });
  api.setEnrichment({
    productNameForSku: () => '',
    productFor: () => null,
    resolve: () => ({ brand: null, sku: null, source: 'none' }),
  });
  const entry = {
    data: { layout: 'category', productId: 'uid-3', name: 'Oliva Serie V Melanio 5pk' },
  };
  api.lineOf(entry);
  assert.strictEqual(entry.lineName, 'Oliva Serie V Melanio');
});

test('a pack the catalogue does not know falls back to reading the title', async () => {
  const api = await loadSources({ expose: ['lineOf', 'lineNameFor'] });
  api.setBrandIndex(passthroughBrandIndex());
  api.setEnrichment(fakeEnrichment({}));
  const entry = { data: { layout: 'deal-list', sku: 'UNKNOWN-SKU', name: 'Montecristo Robusto' } };
  api.lineOf(entry);
  assert.strictEqual(entry.lineName, api.lineNameFor('Montecristo Robusto'));
});

test('no title fallback line is offered before the brand guard is ready', async () => {
  const api = await loadSources({ expose: ['lineOf'] });
  api.setBrandIndex(Object.assign(passthroughBrandIndex(), { size: 0, leadingBrandSpan: () => 0 }));
  api.setEnrichment(fakeEnrichment({}));
  const entry = {
    data: { layout: 'deal-list', sku: 'UNKNOWN-SKU', name: 'El Titan de Bronze Nicaragua Robusto' },
  };
  api.lineOf(entry);
  assert.strictEqual(entry.lineName, '');
  assert.strictEqual(entry.line, '');
});

test('a shared sku passes the row title to the catalogue lookup', async () => {
  const api = await loadSources({ expose: ['lineOf'] });
  let seen;
  api.setEnrichment({
    productNameForSku: (sku, title) => {
      seen = { sku, title };
      return 'Flor de Oliva Gigante';
    },
    resolve: () => ({ brand: 'Oliva', sku: 'KB-OLE5060', source: 'dom' }),
  });
  const entry = {
    data: {
      layout: 'deal-list',
      sku: 'KB-OLE5060',
      name: 'Flor de Oliva Gigante 860 [mazo/8]',
    },
  };
  api.lineOf(entry);
  assert.deepStrictEqual(seen, {
    sku: 'KB-OLE5060',
    title: 'Flor de Oliva Gigante 860 [mazo/8]',
  });
  assert.strictEqual(entry.lineName, 'Flor de Oliva');
});

test('a line is resolved once and cached on the entry', async () => {
  const api = await loadSources({ expose: ['lineOf'] });
  let calls = 0;
  api.setEnrichment({
    productNameForSku: () => {
      calls++;
      return 'Gurkha Ghost';
    },
  });
  const entry = {
    data: { layout: 'deal-list', sku: 'KB-1', name: 'Gurkha Ghost Connecticut Robusto' },
  };
  api.lineOf(entry);
  api.lineOf(entry);
  api.lineOf(entry);
  assert.strictEqual(calls, 1, 'the catalogue is consulted once per row');
});

// --- state migration --------------------------------------------------------
//
// A purge is stored as a display name, so a rename silently un-hides a brand if
// the stored value is not carried forward. None of this had a test.

test('a stored brand purge is migrated to the current label', async () => {
  const api = await panel({
    purgedBrands: ['EPC', 'Foundation', '  Drew Estate Herrera Esteli  ', '601'],
    ignoredBrands: ['Liga Privada Unico Serie'],
  });
  const state = api.getState();
  assert.deepStrictEqual(state.purgedBrands, [
    'E.P. Carrillo',
    'Foundation Cigar Co.',
    'Herrera Esteli',
    'Espinosa',
    'Liga Privada',
  ]);
  // The two-list era is over; nothing may stay in the old list.
  assert.deepStrictEqual(state.ignoredBrands, []);
});

test('a purge this version does not know is kept, not dropped', async () => {
  const api = await panel({ purgedBrands: ['Some Future Brand'] });
  assert.deepStrictEqual(api.getState().purgedBrands, ['Some Future Brand']);
});

test('junk and prototype names in stored state cannot break the panel', async () => {
  const api = await panel({ purgedBrands: [null, 42, '   ', 'Oliva', 'constructor'] });
  // Non-strings and blanks are dropped; a real name and a prototype-colliding name
  // both survive, because a brand called "constructor" is a valid string.
  assert.deepStrictEqual(api.getState().purgedBrands, ['Oliva', 'constructor']);
});

test('stored SKUs are normalised and their display names follow', async () => {
  const api = await panel({
    purgedSkus: ['  K5-RP0555-QARR  ', '_K5-CAB5056', 'K5-RP0555'],
    purgedSkuNames: { '  K5-RP0555-QARR  ': 'Rocky Patel 5pk' },
  });
  const state = api.getState();
  // Two notations of one pack are one purge, not two entries.
  assert.deepStrictEqual(state.purgedSkus, ['K5-RP0555', 'K5-CAB5056']);
  assert.strictEqual(state.purgedSkuNames['K5-RP0555'], 'Rocky Patel 5pk');
});

test('a corrupt saved state falls back to defaults instead of breaking', async () => {
  const api = await loadSources({
    expose: EXPOSE,
    storage: { 'cigarpage-filter-state': '{not json' },
  });
  const state = api.getState();
  assert.deepStrictEqual(state.purgedBrands, []);
  assert.strictEqual(state.filtersEnabled, true);
});

test('a saved position that is not a pair of numbers is discarded', async () => {
  const api = await panel({ pos: { x: 'left', y: null } });
  assert.deepStrictEqual(api.getState().pos, { x: null, y: null });
});

test('a checkbox filter resets on every visit, by design', async () => {
  // Checkbox and range filters are deliberately not restored: a page must never
  // open with products silently missing. Only hiding and layout persist.
  const api = await panel({ unchecked: { brand: ['Oliva'], pack: ['5 Cigars'] } });
  assert.deepStrictEqual(api.getState().unchecked, { brand: [], pack: [] });
});

test('a stored purge of a folded source label becomes the current house', async () => {
  const api = await panel({
    purgedBrands: ['Acid', 'Deadwood', 'Charter Oak', 'Some Future Brand'],
  });
  // Old states could store a label the fold table later moved under its house.
  // Keeping "Acid" verbatim left the purge inert against "Drew Estate".
  assert.deepStrictEqual(api.getState().purgedBrands, [
    'Drew Estate',
    'Foundation Cigar Co.',
    'Some Future Brand',
  ]);
});

// --- cart probing -----------------------------------------------------------
//
// The cart is the only place a real price exists. These tests mock every write so
// a failed probe can be checked against the cart it is required to leave behind.

function jsonResponse(body, status) {
  const code = status || 200;
  return { ok: code >= 200 && code < 300, status: code, json: async () => body };
}

function cartBody(line) {
  return { id: 'c1', lineItems: { physicalItems: line ? [line] : [] }, cartAmount: 0 };
}

const CART_READ = '/api/storefront/cart';

test('a late priming line is adopted and removed instead of adding a second', async () => {
  let reads = 0;
  const calls = [];
  const line = { id: 'L1', sku: 'SKU-1', productId: 1, quantity: 2, salePrice: 10 };
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    calls.push(method + ' ' + url);
    if (url === CART_READ) {
      reads++;
      // Two null reads confirm the session has no cart; the second is the
      // guard that stops a stale empty response from priming a real cart.
      if (reads <= 2) return jsonResponse([]);
      if (reads === 3) return jsonResponse(cartBody(null));
      return jsonResponse(cartBody(line));
    }
    if (url.startsWith('/cart.php')) return jsonResponse({});
    if (url.includes('/adjust')) return jsonResponse({});
    if (url.includes('/items')) return jsonResponse({});
    return jsonResponse({}, 500);
  };

  const api = await loadSources({ expose: ['probeCartPrice'], fetch });
  const result = await api.probeCartPrice({
    productId: 1,
    sku: 'SKU-1',
    qty: 2,
    pagePrice: 10,
  });

  assert.strictEqual(result.ok, true);
  assert.strictEqual(
    calls.filter(call => /^POST .*\/items$/.test(call)).length,
    0,
    'the priming line must not be added a second time'
  );
  assert.strictEqual(
    calls.filter(call => call.startsWith('DELETE ')).length,
    1,
    'the probe line is removed'
  );
});

test('a second empty read cannot prime over a customer cart', async () => {
  let reads = 0;
  let primed = false;
  let quantity = 2;
  const line = { id: 'L1', sku: 'SKU-1', productId: 1, quantity: 2, salePrice: 10 };
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    if (url === CART_READ) {
      reads++;
      if (reads === 1) return jsonResponse([]);
      return jsonResponse(cartBody({ ...line, quantity }));
    }
    if (url.startsWith('/cart.php')) {
      primed = true;
      return jsonResponse({});
    }
    if (method === 'PUT') {
      quantity = Number(JSON.parse(init.body).lineItem.quantity);
      return jsonResponse({});
    }
    if (url.includes('/adjust')) return jsonResponse({});
    if (method === 'DELETE') return jsonResponse({});
    return jsonResponse({}, 500);
  };

  const api = await loadSources({ expose: ['probeCartPrice'], fetch });
  const result = await api.probeCartPrice({
    productId: 1,
    sku: 'SKU-1',
    qty: 4,
    pagePrice: 10,
  });

  assert.strictEqual(result.ok, true);
  assert.strictEqual(primed, false, 'the cart was already there');
  assert.strictEqual(quantity, 2, 'the customer quantity is preserved');
});

test('a line added by the probe is removed when the first read cannot find it', async () => {
  let reads = 0;
  const calls = [];
  const line = { id: 'L1', sku: 'SKU-1', productId: 1, quantity: 4, salePrice: 10 };
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    calls.push(method + ' ' + url);
    if (url === CART_READ) {
      reads++;
      if (reads === 1) return jsonResponse(cartBody(null));
      if (reads <= 8) return jsonResponse(cartBody(null));
      return jsonResponse(cartBody(line));
    }
    if (url.includes('/adjust')) return jsonResponse({});
    if (url.includes('/items')) return jsonResponse({});
    return jsonResponse({}, 500);
  };

  const api = await loadSources({ expose: ['probeCartPrice'], fetch });
  const result = await api.probeCartPrice({
    productId: 1,
    sku: 'SKU-1',
    qty: 4,
    pagePrice: 10,
  });

  assert.strictEqual(result.error, 'line-not-added');
  assert.strictEqual(
    calls.filter(call => call.startsWith('DELETE ')).length,
    1,
    'the line is cleaned up even though the add response did not name it'
  );
});

test('measuring an existing line restores its quantity and cart price', async () => {
  let quantity = 2;
  let salePrice = 25;
  let adjustments = 0;
  const calls = [];
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    calls.push(method + ' ' + url);
    if (url === CART_READ) {
      return jsonResponse(cartBody({ id: 'L1', sku: 'SKU-1', productId: 1, quantity, salePrice }));
    }
    if (method === 'PUT') {
      quantity = Number(JSON.parse(init.body).lineItem.quantity);
      return jsonResponse({});
    }
    if (url.includes('/adjust')) {
      adjustments++;
      salePrice = quantity === 4 ? 20 : 25;
      return jsonResponse({});
    }
    if (method === 'DELETE') return jsonResponse({});
    return jsonResponse({}, 500);
  };

  const api = await loadSources({ expose: ['probeCartPrice'], fetch });
  const result = await api.probeCartPrice({
    productId: 1,
    sku: 'SKU-1',
    qty: 4,
    pagePrice: 25,
  });

  assert.strictEqual(result.ok, true);
  assert.strictEqual(quantity, 2, 'the customer quantity is restored');
  assert.strictEqual(adjustments, 2, 'the cart is re-priced after the quantity returns');
  assert.strictEqual(salePrice, 25, 'the customer price is restored, not left at the probe tier');
});

test('two probes never interleave their cart writes', async () => {
  let active = 0;
  let maxActive = 0;
  let quantity = 1;
  const fetch = async (url, init) => {
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      await new Promise(resolve => setTimeout(resolve, 2));
      const method = (init && init.method) || 'GET';
      if (url === CART_READ) {
        return jsonResponse(
          cartBody({ id: 'L1', sku: 'SKU-1', productId: 1, quantity, salePrice: 10 })
        );
      }
      if (method === 'PUT') {
        quantity = Number(JSON.parse(init.body).lineItem.quantity);
        return jsonResponse({});
      }
      if (url.includes('/adjust')) return jsonResponse({});
      if (method === 'DELETE') return jsonResponse({});
      return jsonResponse({}, 500);
    } finally {
      active--;
    }
  };

  const api = await loadSources({ expose: ['probeCartPrice'], fetch });
  const request = qty => ({ productId: 1, sku: 'SKU-1', qty, pagePrice: 10 });
  const [first, second] = await Promise.all([
    api.probeCartPrice(request(2)),
    api.probeCartPrice(request(3)),
  ]);

  assert.strictEqual(first.ok, true);
  assert.strictEqual(second.ok, true);
  assert.strictEqual(maxActive, 1, 'cart writes are serialized');
  assert.strictEqual(quantity, 1, 'the second probe also restores the customer quantity');
});

test('bulk decode waits for the listing fill before touching the cart', async () => {
  let fetches = 0;
  let release;
  const fetch = async () => {
    fetches++;
    return jsonResponse({}, 500);
  };
  const api = await loadSources({ expose: ['decodeVisiblePrices'], fetch });
  api.setBrandIndex(passthroughBrandIndex());
  api.setRowData(
    new Map([
      [
        {},
        {
          data: { brand: 'Oliva', sku: 'SKU-1', productId: '1', price: 10, name: 'Row' },
          hideTarget: {
            style: {},
            classList: { contains: () => false },
            querySelector: () => null,
          },
        },
      ],
    ])
  );
  api.setListingLoad(
    new Promise(resolve => {
      release = resolve;
    })
  );

  const decoding = api.decodeVisiblePrices();
  assert.strictEqual(fetches, 0, 'no cart read before the fill resolves');
  release();
  await decoding;
  assert.ok(fetches > 0, 'the decode continues after the fill resolves');
});

test('decode asks before it may drop a coupon', async () => {
  let fetches = 0;
  let asked = '';
  const fetch = async () => {
    fetches++;
    return jsonResponse({}, 500);
  };
  const api = await loadSources({ expose: ['decodeVisiblePrices'], fetch });
  api.setBrandIndex(passthroughBrandIndex());
  api.setRowData(new Map([[{}, entry({ sku: 'SKU-1', productId: '1', price: 10 })]]));
  api.env.window.confirm = message => {
    asked = message;
    return false;
  };

  await api.decodeVisiblePrices();
  assert.strictEqual(fetches, 0, 'a cancelled decode never touches the cart');
  assert.match(asked, /coupon codes/);

  api.env.window.confirm = () => true;
  await api.decodeVisiblePrices();
  assert.ok(fetches > 0, 'confirming lets the decode run');
});

test('a successful pack measurement leaves a visible status message', async () => {
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    if (url === CART_READ) {
      return jsonResponse(
        cartBody({ id: 'L1', sku: 'SKU-1', productId: 1, quantity: 4, salePrice: 8 })
      );
    }
    if (method === 'PUT') return jsonResponse({});
    if (url.includes('/adjust')) return jsonResponse({});
    if (method === 'DELETE') return jsonResponse({});
    return jsonResponse({}, 500);
  };
  const api = await loadSources({ expose: ['probePriceFor'], fetch });
  api.setBrandIndex(passthroughBrandIndex());
  const entry = { data: { productId: '1', sku: 'SKU-1', price: 10, name: 'Row' } };
  api.setRowData(new Map([[{}, entry]]));

  const result = await api.probePriceFor(entry);

  assert.strictEqual(result.ok, true);
  assert.match(api.getPriceProbe().message, /\$8\.00/);
});

// --- panel state and UI -----------------------------------------------------

test('counts for a checkbox tab ignore that tab own unchecked values', async () => {
  const api = await loadSources({ expose: ['getCountsFor'] });
  api.setBrandIndex(passthroughBrandIndex());
  api.setRowData(
    new Map([[{}, { data: { brand: 'Oliva', sku: 'SKU-1', pack: '5 Cigars', price: 10 } }]])
  );
  const state = api.getState();
  state.unchecked = { brand: ['Nub'], pack: ['5 Cigars'] };
  state.filtersEnabled = true;

  // The pack value itself must not hide its own count; the unrelated brand
  // filter still applies.
  assert.deepStrictEqual(api.getCountsFor('pack', '5 Cigars'), { visible: 1, total: 1 });
  // Packaging still hides an Oliva row when counting unrelated brands.
  assert.deepStrictEqual(api.getCountsFor('brand', 'Oliva'), { visible: 0, total: 1 });
});

test('restoring a brand clears its unchecked filter', async () => {
  const api = await loadSources({ expose: ['restoreBrand'] });
  api.setBrandIndex(passthroughBrandIndex());
  const state = api.getState();
  state.purgedBrands = ['Oliva'];
  state.unchecked = { brand: ['Oliva'], pack: [] };

  api.restoreBrand('Oliva');

  assert.deepStrictEqual(state.purgedBrands, []);
  assert.deepStrictEqual(state.unchecked.brand, []);
});

test('a cached price node is re-resolved when its row was re-rendered', async () => {
  const oldPrice = {
    innerHTML: '$10.00',
    textContent: '$10.00',
    title: '',
    classList: { add: () => {}, remove: () => {} },
    getClientRects: () => [{}],
  };
  const newPrice = {
    innerHTML: '$10.00',
    textContent: '$10.00',
    title: '',
    classList: { add: () => {}, remove: () => {} },
    getClientRects: () => [{}],
  };
  const source = {
    querySelector: () => null,
    querySelectorAll: selector => (String(selector).includes('price-section') ? [newPrice] : []),
    contains: node => node === newPrice,
  };
  const entry = {
    data: { sku: 'SKU-1', price: 10, name: 'Row' },
    row: source,
    hideTarget: source,
    elPrice: oldPrice,
    originalHtml: '$10.00',
    labelNode: null,
    originalLabel: '',
  };

  const api = await loadSources({ expose: ['applyDecodedPrices'] });
  api.setBrandIndex(passthroughBrandIndex());
  api.setRowData(new Map([[{}, entry]]));
  api.getPriceProbe().prices.set('SKU-1', {
    ok: true,
    unitPrice: 8,
    qty: 4,
    pagePrice: 10,
  });

  api.applyDecodedPrices();

  assert.strictEqual(entry.elPrice, newPrice, 'the live node replaced the detached one');
  assert.match(newPrice.innerHTML, /\$8\.00/);
});

test('bulk decode inserts a purple Cart Price only when the price changed', async () => {
  const price = {
    innerHTML: '$10.00',
    textContent: '$10.00',
    title: '',
    classList: { add: () => {}, remove: () => {} },
    getClientRects: () => [{}],
  };
  const source = {
    querySelector: () => null,
    querySelectorAll: selector =>
      String(selector).includes('data-product-price-without-tax') ? [price] : [],
    contains: node => node === price,
  };
  const entry = {
    data: { layout: 'deal-list', sku: 'SKU-1', price: 10, name: 'Row' },
    row: source,
    hideTarget: source,
  };
  const api = await loadSources({ expose: ['applyDecodedPrices'] });
  api.setBrandIndex(passthroughBrandIndex());
  api.setRowData(new Map([[{}, entry]]));
  api.getPriceProbe().prices.set('SKU-1', {
    ok: true,
    unitPrice: 8,
    qty: 1,
    pagePrice: 10,
    bulk: true,
  });

  api.applyDecodedPrices();
  assert.match(price.innerHTML, /text-decoration:line-through/);
  assert.match(price.innerHTML, /Cart Price: \$8\.00/);
  assert.match(price.innerHTML, /#6A1B9A/);
});

test('bulk decode leaves an unchanged price untouched', async () => {
  const price = {
    innerHTML: '$10.00',
    textContent: '$10.00',
    title: '',
    classList: { add: () => {}, remove: () => {} },
    getClientRects: () => [{}],
  };
  const source = {
    querySelector: () => null,
    querySelectorAll: selector =>
      String(selector).includes('data-product-price-without-tax') ? [price] : [],
    contains: node => node === price,
  };
  const entry = {
    data: { layout: 'deal-list', sku: 'SKU-1', price: 10, name: 'Row' },
    row: source,
    hideTarget: source,
  };
  const api = await loadSources({ expose: ['applyDecodedPrices'] });
  api.setBrandIndex(passthroughBrandIndex());
  api.setRowData(new Map([[{}, entry]]));
  api.getPriceProbe().prices.set('SKU-1', {
    ok: true,
    unitPrice: 10,
    qty: 1,
    pagePrice: 10,
    bulk: true,
  });

  api.applyDecodedPrices();
  assert.strictEqual(price.innerHTML, '$10.00');
});

test('a measurement moves from a hidden price copy to the visible one', async () => {
  function priceNode(visible, html) {
    return {
      innerHTML: html,
      textContent: html,
      title: '',
      classList: { add: () => {}, remove: () => {} },
      getClientRects: () => (visible ? [{}] : []),
    };
  }
  const mobile = priceNode(false, '$10.00');
  const desktop = priceNode(false, '$10.00');
  const hidden = new Set(['cp-row-hidden']);
  const target = {
    style: {},
    classList: {
      add: value => hidden.add(value),
      remove: value => hidden.delete(value),
      contains: value => hidden.has(value),
    },
    querySelector: () => null,
    querySelectorAll: selector =>
      String(selector).includes('price-section') ? [mobile, desktop] : [],
    contains: node => node === mobile || node === desktop,
    getAttribute: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    hasAttribute: () => false,
  };
  const entry = {
    data: { brand: 'Oliva', sku: 'SKU-1', price: 10, name: 'Row' },
    row: target,
    hideTarget: target,
  };

  const api = await loadSources({ expose: ['applyFilters', 'applyDecodedPrices'] });
  api.setBrandIndex(passthroughBrandIndex());
  api.setRowData(new Map([[{}, entry]]));
  api.getState().purgedBrands = [];
  api.getPriceProbe().prices.set('SKU-1', {
    ok: true,
    unitPrice: 8,
    qty: 4,
    pagePrice: 10,
  });

  // The row is hidden, so every copy has no box; the first (mobile) copy takes
  // the patch.
  api.applyDecodedPrices();
  assert.strictEqual(entry.elPrice, mobile);

  desktop.getClientRects = () => [{}];
  api.applyFilters();

  assert.strictEqual(entry.elPrice, desktop, 'the visible copy is selected after unhide');
  assert.match(desktop.innerHTML, /\$8\.00/);
  assert.strictEqual(mobile.innerHTML, '$10.00', 'the hidden copy is restored');
});

test('sort and copy names come from the current row title when it changed', async () => {
  const api = await loadSources({ expose: ['displayNameFor'] });
  const entry = {
    data: { name: 'Hoyo de Monterrey Excalibur Epicures Maduro (Box/20)' },
    row: {
      querySelector: () => ({ textContent: 'Excalibur Epicure  Maduro (5.2"x50) - Box of 20' }),
    },
  };
  assert.strictEqual(api.displayNameFor(entry), 'Excalibur Epicure Maduro (5.2"x50) - Box of 20');
  entry.row.querySelector = () => null;
  assert.strictEqual(api.displayNameFor(entry), entry.data.name);
});

test('a scan keeps a row appended after alphabetize sorted', async () => {
  const { buildRows, runScan } = require('./scan-harness.cjs');
  const world = buildRows([{ sku: 'SKU-B' }, { sku: 'SKU-A' }, { sku: 'SKU-C' }], { shared: true });
  const api = await runScan(world);
  api.sort();
  assert.deepStrictEqual(api.order(), ['SKU-A', 'SKU-B', 'SKU-C']);

  // Alphabetize was clicked before the fill finished; the scan that adopts the
  // new row must sort it, not leave it at the bottom.
  world.append({ sku: 'SKU-0' });
  api.scanned();
  assert.deepStrictEqual(api.order(), ['SKU-0', 'SKU-A', 'SKU-B', 'SKU-C']);
});

test('a scan keeps re-adopted rows sorted after alphabetize', async () => {
  const { buildRows, runScan } = require('./scan-harness.cjs');
  const world = buildRows([{ sku: 'SKU-B' }, { sku: 'SKU-A' }, { sku: 'SKU-C' }], { shared: true });
  const api = await runScan(world);
  api.sort();

  world.replaceAll([{ sku: 'SKU-C' }, { sku: 'SKU-A' }, { sku: 'SKU-0' }]);
  api.scanned();
  assert.deepStrictEqual(api.order(), ['SKU-0', 'SKU-A', 'SKU-C']);
});

test('alphabetize restores the original order after a row is added', async () => {
  const { buildRows, runScan } = require('./scan-harness.cjs');
  const world = buildRows([{ sku: 'SKU-B' }, { sku: 'SKU-A' }, { sku: 'SKU-C' }], { shared: true });
  const api = await runScan(world);
  assert.deepStrictEqual(api.order(), ['SKU-B', 'SKU-A', 'SKU-C']);

  api.sort();
  assert.deepStrictEqual(api.order(), ['SKU-A', 'SKU-B', 'SKU-C']);

  world.append({ sku: 'SKU-D' });
  api.scanned();
  api.sort();
  api.restore();
  assert.deepStrictEqual(api.order(), ['SKU-B', 'SKU-A', 'SKU-C', 'SKU-D']);
});

test('alphabetize carries the snapshot across a re-render', async () => {
  const { buildRows, runScan } = require('./scan-harness.cjs');
  const world = buildRows([{ sku: 'SKU-B' }, { sku: 'SKU-A' }, { sku: 'SKU-C' }], { shared: true });
  const api = await runScan(world);
  api.sort();

  world.replaceAll([{ sku: 'SKU-B' }, { sku: 'SKU-A' }, { sku: 'SKU-C' }, { sku: 'SKU-D' }]);
  api.scanned();
  api.sort();
  api.restore();
  assert.deepStrictEqual(api.order(), ['SKU-B', 'SKU-A', 'SKU-C', 'SKU-D']);
});

test('copy order follows the visible DOM, not rowData insertion order', async () => {
  const node = order => ({
    _order: order,
    style: {},
    classList: { contains: () => false },
    compareDocumentPosition(other) {
      return this._order < other._order ? 4 : 2;
    },
  });
  const first = node(0);
  const second = node(1);
  const api = await loadSources({ expose: ['visibleListLines'] });
  api.setBrandIndex(passthroughBrandIndex());
  api.setRowData(
    new Map([
      [{}, { data: { name: 'Second', sizeLength: null, sizeGauge: null }, hideTarget: second }],
      [
        {},
        {
          data: { name: '', sku: 'SKU-FIRST', sizeLength: null, sizeGauge: null },
          hideTarget: first,
        },
      ],
    ])
  );

  const lines = api.visibleListLines().map(line => line.split('\t')[0]);
  assert.deepStrictEqual(lines, ['SKU-FIRST', 'Second']);
});

test('the managed tab is labelled Hidden', async () => {
  const api = await loadSources({ expose: ['TAB_CONFIG'] });
  assert.deepStrictEqual(
    api.TAB_CONFIG.map(tab => tab.label),
    ['General', 'Brand', 'Packaging', 'Hidden']
  );
});

test('copy lists only rows that pass every filter', async () => {
  const node = order => ({
    _order: order,
    style: {},
    classList: { contains: () => false },
    compareDocumentPosition(other) {
      return this._order < other._order ? 4 : 2;
    },
  });
  const api = await loadSources({ expose: ['visibleListLines'] });
  api.setBrandIndex(passthroughBrandIndex());
  applyState(api, {
    purgedSkus: ['SKU-HIDDEN'],
    priceRange: { min: 100, max: null },
  });
  api.setRowData(
    new Map([
      [
        {},
        {
          data: { name: 'Visible', sku: 'SKU-VIS', price: 150, sizeLength: null, sizeGauge: null },
          hideTarget: node(0),
        },
      ],
      [
        {},
        {
          data: {
            name: 'Too Cheap',
            sku: 'SKU-CHEAP',
            price: 10,
            sizeLength: null,
            sizeGauge: null,
          },
          hideTarget: node(1),
        },
      ],
      [
        {},
        {
          data: {
            name: 'Purged One',
            sku: 'SKU-HIDDEN',
            price: 150,
            sizeLength: null,
            sizeGauge: null,
          },
          hideTarget: node(2),
        },
      ],
    ])
  );

  const lines = api.visibleListLines().map(line => line.split('\t')[0]);
  assert.deepStrictEqual(lines, ['Visible']);
});

test('details are unavailable on a category page and available where they can load', async () => {
  const api = await loadSources({ expose: ['detailsAvailability'] });
  api.setBrandIndex(passthroughBrandIndex());
  api.setAdapter({ layout: 'category' });
  assert.strictEqual(api.detailsAvailability().available, false);
  assert.match(api.detailsAvailability().reason, /no product descriptions/i);

  // A deal page's rows can hydrate their descriptions later, so the button must
  // stay enabled even when no row currently has one.
  api.setAdapter({ layout: 'deal-list' });
  assert.strictEqual(api.detailsAvailability().available, true);
});
