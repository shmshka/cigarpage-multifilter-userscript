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

test('a direct measurement wins over a brand inference', async () => {
  const api = await panel();
  applyState(api, {});

  api.getBrandPriceProbe().prices.set('Oliva', {
    percentOff: 20,
    qty: 4,
    unitPrice: 16,
    pagePrice: 20,
    sku: 'SAMPLE',
    measuredAt: 1,
  });
  const inferred = api.measuredPriceFor(entry({ brand: 'Oliva', sku: 'SKU-1', price: 25 }));
  assert.strictEqual(inferred.source, 'brand');
  assert.strictEqual(inferred.unitPrice, 20);
  assert.strictEqual(inferred.sampleSku, 'SAMPLE');

  // The pack's own measurement is the better fact and must override the ratio.
  api.getPriceProbe().prices.set('SKU-1', { ok: true, unitPrice: 10, qty: 4, pagePrice: 25 });
  const direct = api.measuredPriceFor(entry({ brand: 'Oliva', sku: 'SKU-1', price: 25 }));
  assert.strictEqual(direct.source, 'pack');
  assert.strictEqual(direct.unitPrice, 10);
});

test('no measurement means no price, never an invented one', async () => {
  const api = await panel();
  applyState(api, {});
  assert.strictEqual(api.measuredPriceFor(entry({ brand: 'Unmeasured', sku: 'NONE' })), null);
});

// --- the status line --------------------------------------------------------
//
// One line is shared by the pack probe and the brand probe. It must describe the
// most recent thing that happened: a stale failure masked a later success, so a
// brand measurement that re-priced 50 rows still read as an error.

test('the status line reports the probe that spoke last', async () => {
  const api = await loadSources({ expose: ['setProbeStatus', 'latestProbe'] });

  api.setProbeStatus(api.getPriceProbe(), 'error', 'line-vanished-after-adjust');
  assert.deepStrictEqual(api.latestProbe().probe.status, 'error');

  // A later success must win, or the failure is the only thing ever shown.
  api.setProbeStatus(api.getBrandPriceProbe(), 'ready', 'Gurkha 20.0% off');
  const latest = api.latestProbe();
  assert.strictEqual(latest.name, 'brand');
  assert.strictEqual(latest.probe.status, 'ready');
  assert.strictEqual(latest.probe.message, 'Gurkha 20.0% off');
});

test('an idle panel has no status to show', async () => {
  const api = await loadSources({ expose: ['latestProbe'] });
  assert.strictEqual(api.latestProbe(), null);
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

test('a reviewed family name is folded to its line', async () => {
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
  assert.strictEqual(entry.lineName, 'Rocky Patel The Edge');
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
  assert.strictEqual(entry.lineName, 'Rocky Patel The Edge');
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
  api.setEnrichment(fakeEnrichment({}));
  const entry = { data: { layout: 'deal-list', sku: 'UNKNOWN-SKU', name: 'Montecristo Robusto' } };
  api.lineOf(entry);
  assert.strictEqual(entry.lineName, api.lineNameFor('Montecristo Robusto'));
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
