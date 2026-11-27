// Catalogue loader: pagination, shortfall reporting, and failure handling.
//
// The loader talks to one endpoint with a page parameter, so a stub fetch is
// enough to exercise every branch without touching the network.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { loadModel } = require('./load-model.cjs');

function makePage(total, page, perPage, results) {
  return {
    pagination: { totalResults: total, currentPage: page, perPage },
    results,
  };
}

test('loader pages through the whole catalogue and reports completeness', async () => {
  const total = 250;
  const calls = [];
  const fetchStub = async url => {
    calls.push(url);
    const page = Number(new URL(url).searchParams.get('page'));
    const start = (page - 1) * 100;
    const results = [];
    for (let i = start; i < Math.min(start + 100, total); i++) {
      results.push({
        uid: String(1000 + i),
        sku: 'KS-' + i,
        name: 'Product ' + i,
        brand: 'Brand ' + (i % 3),
        price: '10.00',
        msrp: '20.00',
        ss_in_stock: '1',
        ss_variants: '[]',
      });
    }
    return { ok: true, json: async () => makePage(total, page, 100, results) };
  };

  const m = loadModel({ fetch: fetchStub });
  const index = m.createEnrichmentIndex();
  const summary = await m.loadCatalogue(index, { pauseMs: 0 });

  assert.strictEqual(summary.fetched, 250);
  assert.strictEqual(summary.complete, true);
  assert.strictEqual(calls.length, 3, 'three pages requested');
  assert.strictEqual(index.size, 250);
  assert.strictEqual(index.complete, true);
});

test('loader stops and reports a failed page instead of pretending', async () => {
  let call = 0;
  const fetchStub = async () => {
    call++;
    if (call === 2) return { ok: false, status: 503, json: async () => ({}) };
    return {
      ok: true,
      json: async () =>
        makePage(250, call, 100, [
          { uid: String(call), sku: 'K' + call, name: 'n', brand: 'b', ss_variants: '[]' },
        ]),
    };
  };

  const m = loadModel({ fetch: fetchStub });
  const index = m.createEnrichmentIndex();
  await assert.rejects(() => m.loadCatalogue(index, { pauseMs: 0 }), /page 2 failed/);
  assert.strictEqual(index.complete, false, 'a failed page never marks the index complete');
});

test('loader reports a shortfall when the site returns fewer rows than promised', async () => {
  const fetchStub = async url => {
    const page = Number(new URL(url).searchParams.get('page'));
    // Claims 500 total but only ever returns one row per page.
    return {
      ok: true,
      json: async () =>
        makePage(500, page, 100, [
          { uid: String(page), sku: 'K' + page, name: 'n', brand: 'b', ss_variants: '[]' },
        ]),
    };
  };

  const m = loadModel({ fetch: fetchStub });
  const index = m.createEnrichmentIndex();
  const summary = await m.loadCatalogue(index, { pauseMs: 0 });
  assert.strictEqual(summary.expected, 500);
  assert.strictEqual(summary.complete, false, 'a shortfall is reported, not rounded up');
});

test('index accepts an already-normalised product from cache', () => {
  const m = loadModel();
  const index = m.createEnrichmentIndex();
  const normalised = {
    productId: '42',
    sku: 'KS-42',
    name: 'Cached',
    brand: 'Oliva',
    price: 10,
    msrp: 20,
    url: '',
    categories: [],
    variants: [{ sku: 'K5-42', productId: '42', price: 25, msrp: 30, available: true }],
  };
  assert.strictEqual(index.addHit(normalised), true);
  const resolved = index.resolve({ brand: null, sku: 'K5-42', productId: null });
  assert.strictEqual(resolved.brand, 'Oliva');
  assert.strictEqual(resolved.source, 'variant');
});
