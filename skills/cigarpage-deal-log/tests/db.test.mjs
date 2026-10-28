import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openDb, startRun, finishRun, upsertSource, insertSourceRun, finishSourceRun,
  upsertProduct, upsertSaleItem, insertProbe,
} from '../scripts/lib/db.mjs';
import { toCents, normalizeUrl, slugFromUrl } from '../scripts/lib/util.mjs';

function seed(db, { complete = 1, price = 2500, sourceSuffix = '' } = {}) {
  const runId = startRun(db, 'test');
  const sourceId = upsertSource(db, { url: `https://www.cigarpage.com/sale${sourceSuffix}.html` });
  const sourceRunId = insertSourceRun(db, {
    runId, sourceId, requestedUrl: 'https://www.cigarpage.com/sale.html', finalUrl: 'https://www.cigarpage.com/sale.html',
    httpStatus: 200, title: 'Sale', dealGroupId: '123', layout: 'table',
  });
  upsertProduct(db, { productId: 111, sku: 'K5-TEST', name: 'Test Toro 5pk', url: null });
  upsertSaleItem(db, {
    sourceRunId, position: 1, productId: 111, rowKey: 'id:111', sku: 'K5-TEST', name: 'Test Toro 5pk',
    packLabel: '5-PACK', packCount: 5, pagePriceCents: 2500, inStock: 1,
  });
  finishSourceRun(db, sourceRunId, {
    finalUrl: 'https://www.cigarpage.com/sale.html', httpStatus: 200, title: 'Sale', dealGroupId: '123',
    layout: 'table', eol: true, batches: 1, rowsLoaded: 1, rowsParsed: 1, buttons: 1, soldOut: 0,
    uniqueProducts: 1, complete,
  });
  insertProbe(db, {
    runId, sourceRunId, sourceId, productId: 111, qty: 1, unitPriceCents: price,
    lineTotalCents: price, tierKind: 'qty1', success: 1, cartLinesBefore: 0, cartLinesAfter: 0,
  });
  finishRun(db, runId, complete ? 'complete' : 'partial');
  return { runId, sourceId, sourceRunId };
}

test('migrates an in-memory database', () => {
  const db = openDb(':memory:');
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sale_items'").get());
});

test('latest views ignore partial runs', () => {
  const db = openDb(':memory:');
  seed(db, { complete: 1, price: 2500, sourceSuffix: '-one' });
  seed(db, { complete: 0, price: 1900, sourceSuffix: '-one' });
  const latest = db.prepare('SELECT * FROM v_sale_items_latest').all();
  assert.equal(latest.length, 1);
  assert.equal(latest[0].page_price_cents, 2500);
});

test('best price uses the minimum observed probe', () => {
  const db = openDb(':memory:');
  seed(db, { complete: 1, price: 2500 });
  const runId = startRun(db, 'test');
  insertProbe(db, {
    runId, productId: 111, qty: 1, unitPriceCents: 1999, lineTotalCents: 1999,
    tierKind: 'qty1', success: 1, probedAt: '2026-10-28T00:00:00.000Z',
  });
  finishRun(db, runId, 'complete');
  const best = db.prepare('SELECT * FROM v_best_price WHERE product_id=111 AND qty=1').get();
  assert.equal(best.unit_price_cents, 1999);
});

test('money and URL helpers', () => {
  assert.equal(toCents('Special Price: $1,234.50'), 123450);
  assert.equal(toCents('$25.00'), 2500);
  assert.equal(normalizeUrl('https://www.cigarpage.com/foo.html?utm=x#y'), 'https://www.cigarpage.com/foo.html');
  assert.equal(slugFromUrl('https://www.cigarpage.com/foo.html'), 'foo.html');
});
