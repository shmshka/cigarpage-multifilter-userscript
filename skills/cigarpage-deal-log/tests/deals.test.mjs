import test from 'node:test';
import assert from 'node:assert/strict';

import { openDb, startRun, finishRun, upsertSource, insertSourceRun, finishSourceRun } from '../scripts/lib/db.mjs';
import { validateDeal, pendingDeals, reviewDeals, applyDeal, promoHash } from '../scripts/lib/deals.mjs';

const PROMO = "Get your Monte's worth! Fivers $25 each on 3+ — Buy-more-save-more: grab any fiver for $29, grapple 3 or more 5-packs at $25.";

function seedRun(db, { promoText = PROMO, complete = 1, url = 'https://www.cigarpage.com/deal.html' } = {}) {
  const runId = startRun(db, 'test');
  const sourceId = upsertSource(db, { url });
  const sourceRunId = insertSourceRun(db, {
    runId, sourceId, finalUrl: url, httpStatus: 200, title: 'Deal', dealGroupId: '123',
    promoText, layout: 'table',
  });
  finishSourceRun(db, sourceRunId, {
    finalUrl: url, httpStatus: 200, title: 'Deal', dealGroupId: '123', layout: 'table',
    eol: true, batches: 1, rowsLoaded: 1, rowsParsed: 1, buttons: 1, soldOut: 0,
    uniqueProducts: 1, complete,
  });
  finishRun(db, runId, complete ? 'complete' : 'partial');
  return { runId, sourceId, sourceRunId };
}

test('validateDeal accepts a cited fixed rule and rejects invented numbers', () => {
  const ok = validateDeal({
    promoText: PROMO, dealType: 'quantity-tier', quote: 'Fivers $25 each on 3+',
    rule: { kind: 'fixed', minQty: 3, unitPriceCents: 2500 },
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.rule, { kind: 'fixed', minQty: 3, unitPriceCents: 2500, percent: null });

  const invented = validateDeal({
    promoText: PROMO, dealType: 'quantity-tier', quote: 'Fivers $25 each on 3+',
    rule: { kind: 'fixed', minQty: 3, unitPriceCents: 1900 },
  });
  assert.equal(invented.ok, false);
  assert.match(invented.errors.join(' '), /does not appear in the quote/);

  const uncited = validateDeal({
    promoText: PROMO, dealType: 'quantity-tier', quote: 'buy 5 for $19',
    rule: { kind: 'fixed', minQty: 5, unitPriceCents: 1900 },
  });
  assert.equal(uncited.ok, false);
  assert.match(uncited.errors.join(' '), /not a verbatim substring/);
});

test('validateDeal handles percent rules and non-tier deal types', () => {
  const percent = validateDeal({
    promoText: 'Bundle up: 12+ get 15% off every box.',
    dealType: 'quantity-tier', quote: '12+ get 15% off',
    rule: { kind: 'percent', minQty: 12, percent: 15 },
  });
  assert.equal(percent.ok, true);
  assert.equal(percent.rule.percent, 15);

  const list = validateDeal({
    promoText: '73% off at da Page', dealType: 'list-price', quote: '73% off',
  });
  assert.equal(list.ok, true);

  const ruleOnList = validateDeal({
    promoText: '73% off at da Page', dealType: 'list-price', quote: '73% off',
    rule: { kind: 'percent', minQty: 3, percent: 10 },
  });
  assert.equal(ruleOnList.ok, false);
});

test('pending deals group duplicate copy and apply writes the rule', () => {
  const db = openDb(':memory:');
  const first = seedRun(db);
  const second = seedRun(db, { url: 'https://www.cigarpage.com/deal2.html' });
  const pending = pendingDeals(db);
  assert.equal(pending.length, 1);
  assert.deepEqual(pending[0].sourceRunIds.sort(), [first.sourceRunId, second.sourceRunId].sort());
  assert.equal(pending[0].promoHash, promoHash(PROMO));

  const result = applyDeal(db, {
    promoHash: promoHash(PROMO), dealType: 'quantity-tier',
    quote: 'Fivers $25 each on 3+',
    rule: { kind: 'fixed', minQty: 3, unitPriceCents: 2500 },
    confidence: 0.95, model: 'test',
  });
  assert.equal(result.applied, 2);
  assert.equal(pendingDeals(db).length, 0);

  const rule = db.prepare('SELECT kind, min_qty, unit_price_cents FROM tier_rules WHERE source_run_id = ?')
    .get(first.sourceRunId);
  assert.deepEqual({ ...rule }, { kind: 'fixed', min_qty: 3, unit_price_cents: 2500 });
  const deal = db.prepare('SELECT deal_type, deal_source FROM source_runs WHERE id = ?').get(first.sourceRunId);
  assert.deepEqual({ ...deal }, { deal_type: 'quantity-tier', deal_source: 'agent' });
  db.close();
});

test('apply rejects a proposal whose quote is not in the copy', () => {
  const db = openDb(':memory:');
  const { sourceRunId } = seedRun(db);
  const result = applyDeal(db, {
    sourceRunId, dealType: 'quantity-tier', quote: '3 for $10',
    rule: { kind: 'fixed', minQty: 3, unitPriceCents: 1000 },
  });
  assert.equal(result.applied, 0);
  assert.equal(result.skipped.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tier_rules').get().n, 0);
  db.close();
});

test('a new deal type needs a question and is surfaced for review', () => {
  const db = openDb(':memory:');
  const { sourceRunId } = seedRun(db, { promoText: 'Spend $100 and shipping is free on every order.' });

  const missing = validateDeal({
    promoText: 'Spend $100 and shipping is free on every order.',
    dealType: 'needs-review', quote: 'Spend $100',
  });
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join(' '), /requires a question/);

  const result = applyDeal(db, {
    sourceRunId, dealType: 'needs-review', quote: 'Spend $100',
    question: 'Is the free-shipping threshold per order or per brand?',
    confidence: 0.6, model: 'test',
  });
  assert.equal(result.applied, 1);
  assert.equal(pendingDeals(db).length, 0);

  const review = reviewDeals(db);
  assert.equal(review.length, 1);
  assert.match(review[0].question, /per order or per brand/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tier_rules').get().n, 0);

  const resolved = applyDeal(db, {
    promoHash: promoHash('Spend $100 and shipping is free on every order.'),
    dealType: 'list-price', quote: 'shipping is free',
  });
  assert.equal(resolved.applied, 1);
  assert.equal(reviewDeals(db).length, 0);
  db.close();
});

test('bundle and gift-threshold rules validate against their quote', () => {
  const royal = "Here's how it works: regulation pricing is shown per vitola, but the beauty part is when you buy 4 fivers they ALL drop to just $18.75 per.";
  const bundle = validateDeal({
    promoText: royal, dealType: 'bundle',
    quote: 'buy 4 fivers they ALL drop to just $18.75 per',
    rule: { minDistinct: 4, unitPriceCents: 1875 },
  });
  assert.equal(bundle.ok, true);
  assert.deepEqual(bundle.rule, { kind: 'bundle', minDistinct: 4, unitPriceCents: 1875 });

  const wrongPrice = validateDeal({
    promoText: royal, dealType: 'bundle',
    quote: 'buy 4 fivers they ALL drop to just $18.75 per',
    rule: { minDistinct: 4, unitPriceCents: 1700 },
  });
  assert.equal(wrongPrice.ok, false);

  const halloween = 'FREE Oktoberfest Chimp Bobblehead on orders $89 or more';
  const gift = validateDeal({
    promoText: halloween, dealType: 'gift-threshold',
    quote: 'FREE Oktoberfest Chimp Bobblehead on orders $89 or more',
    rule: { thresholdCents: 8900, gift: 'Oktoberfest Chimp Bobblehead' },
  });
  assert.equal(gift.ok, true);
  assert.deepEqual(gift.rule, {
    kind: 'gift-threshold', thresholdCents: 8900, gift: 'Oktoberfest Chimp Bobblehead',
  });

  const wrongGift = validateDeal({
    promoText: halloween, dealType: 'gift-threshold',
    quote: 'FREE Oktoberfest Chimp Bobblehead on orders $89 or more',
    rule: { thresholdCents: 8900, gift: 'Christmas ashtray' },
  });
  assert.equal(wrongGift.ok, false);
});
