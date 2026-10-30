import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  openDb, startRun, finishRun, upsertSource, insertSourceRun, finishSourceRun,
  upsertProduct, upsertSaleItem, insertProbe, insertTierRule,
} from '../scripts/lib/db.mjs';

const QUERY = path.resolve(import.meta.dirname, '..', 'scripts', 'query.mjs');

function runQuery(db, args) {
  const result = spawnSync(process.execPath, [QUERY, ...args, '--db', db], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('query best ignores partial probes and falls back to the fixed tier rule', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'deal-log-query-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDb(dbPath);
  try {
    const runId = startRun(db, 'test');
    const sourceId = upsertSource(db, { url: 'https://www.cigarpage.com/sale.html' });
    const sourceRunId = insertSourceRun(db, {
      runId, sourceId, finalUrl: 'https://www.cigarpage.com/sale.html', httpStatus: 200,
      title: 'Sale', dealGroupId: '123', layout: 'table',
    });
    upsertProduct(db, { productId: 111, sku: 'K5-TEST', name: 'Test Toro 5pk' });
    upsertSaleItem(db, {
      sourceRunId, position: 1, productId: 111, rowKey: 'id:111', sku: 'K5-TEST',
      name: 'Test Toro 5pk', packLabel: '5-PACK', packCount: 5,
      pagePriceCents: 2500, inStock: 1,
    });
    finishSourceRun(db, sourceRunId, {
      finalUrl: 'https://www.cigarpage.com/sale.html', httpStatus: 200, title: 'Sale',
      dealGroupId: '123', layout: 'table', eol: true, batches: 1, rowsLoaded: 1,
      rowsParsed: 1, buttons: 1, soldOut: 0, uniqueProducts: 1, complete: 1,
    });
    insertProbe(db, {
      runId, sourceRunId, sourceId, productId: 111, qty: 1, unitPriceCents: 2500,
      tierKind: 'qty1', success: 1, probedAt: '2026-10-28T00:00:00.000Z',
    });
    insertTierRule(db, { sourceRunId, minQty: 2, maxQty: 3, unitPriceCents: 2250, kind: 'fixed' });
    insertTierRule(db, { sourceRunId, minQty: 4, maxQty: null, unitPriceCents: 1999, kind: 'fixed' });
    finishRun(db, runId, 'complete');

    const partial = startRun(db, 'test');
    insertProbe(db, {
      runId: partial, productId: 111, qty: 1, unitPriceCents: 1000,
      tierKind: 'qty1', success: 1, probedAt: '2026-10-29T00:00:00.000Z',
    });
    finishRun(db, partial, 'partial');

    const best1 = runQuery(dbPath, ['best', '--name', 'Test Toro', '--qty', '1']);
    assert.equal(best1[0].unitPriceCents, 2500);
    assert.equal(best1[0].basis, 'cart_probe');

    const best3 = runQuery(dbPath, ['best', '--name', 'Test Toro', '--qty', '3']);
    assert.equal(best3[0].unitPriceCents, 2250);
    assert.equal(best3[0].listPriceCents, 2500);
    assert.equal(best3[0].basis, 'tier_rule_fixed');

    const history = runQuery(dbPath, ['history', '--product-id', '111']);
    assert.equal(history.filter(row => row.channel === 'cart').length, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('query best applies a stated percent rule to the list price', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'deal-log-query-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDb(dbPath);
  try {
    const runId = startRun(db, 'test');
    const sourceId = upsertSource(db, { url: 'https://www.cigarpage.com/percent.html' });
    const sourceRunId = insertSourceRun(db, {
      runId, sourceId, finalUrl: 'https://www.cigarpage.com/percent.html', httpStatus: 200,
      title: 'Percent sale', dealGroupId: '456', layout: 'table',
    });
    upsertProduct(db, { productId: 222, sku: 'K5-PCT', name: 'Percent Toro 10pk' });
    upsertSaleItem(db, {
      sourceRunId, position: 1, productId: 222, rowKey: 'id:222', sku: 'K5-PCT',
      name: 'Percent Toro 10pk', packLabel: '10-PACK', packCount: 10,
      pagePriceCents: 10000, inStock: 1,
    });
    finishSourceRun(db, sourceRunId, {
      finalUrl: 'https://www.cigarpage.com/percent.html', httpStatus: 200, title: 'Percent sale',
      dealGroupId: '456', layout: 'table', eol: true, batches: 1, rowsLoaded: 1,
      rowsParsed: 1, buttons: 1, soldOut: 0, uniqueProducts: 1, complete: 1,
    });
    insertTierRule(db, {
      sourceRunId, minQty: 10, maxQty: null, unitPriceCents: null, kind: 'percent',
      evidence: { source: 'page', text: '10% off when you buy 10+', percent: 10 },
    });
    finishRun(db, runId, 'complete');

    const best10 = runQuery(dbPath, ['best', '--name', 'Percent Toro', '--qty', '10']);
    assert.equal(best10[0].unitPriceCents, 9000);
    assert.equal(best10[0].listPriceCents, 10000);
    assert.equal(best10[0].basis, 'tier_rule_percent');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('query best offers a conditional bundle price', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'deal-log-query-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDb(dbPath);
  try {
    const runId = startRun(db, 'test');
    const sourceId = upsertSource(db, { url: 'https://www.cigarpage.com/bundle.html' });
    const sourceRunId = insertSourceRun(db, {
      runId, sourceId, finalUrl: 'https://www.cigarpage.com/bundle.html', httpStatus: 200,
      title: 'Bundle', dealGroupId: '789', layout: 'table',
    });
    upsertProduct(db, { productId: 333, sku: 'K5-BND', name: 'Bundle Fiver' });
    upsertSaleItem(db, {
      sourceRunId, position: 1, productId: 333, rowKey: 'id:333', sku: 'K5-BND',
      name: 'Bundle Fiver', packLabel: '5-PACK', packCount: 5,
      pagePriceCents: 2500, inStock: 1, maxQty: 1,
    });
    finishSourceRun(db, sourceRunId, {
      finalUrl: 'https://www.cigarpage.com/bundle.html', httpStatus: 200, title: 'Bundle',
      dealGroupId: '789', layout: 'table', eol: true, batches: 1, rowsLoaded: 1,
      rowsParsed: 1, buttons: 1, soldOut: 0, uniqueProducts: 1, complete: 1,
    });
    db.prepare(`UPDATE source_runs SET deal_type = 'bundle', deal_source = 'agent',
                deal_rule = ? WHERE id = ?`)
      .run(JSON.stringify({ kind: 'bundle', minDistinct: 4, unitPriceCents: 1875 }), sourceRunId);
    finishRun(db, runId, 'complete');

    const best4 = runQuery(dbPath, ['best', '--name', 'Bundle Fiver', '--qty', '4']);
    assert.equal(best4[0].unitPriceCents, 1875);
    assert.equal(best4[0].listPriceCents, 2500);
    assert.equal(best4[0].basis, 'bundle_conditional');
    assert.match(best4[0].note, /4 distinct/);

    const best2 = runQuery(dbPath, ['best', '--name', 'Bundle Fiver', '--qty', '2']);
    assert.equal(best2[0].basis, 'max_qty_exceeded');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
