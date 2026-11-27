// The rules that decide which live page a suite runs against.
//
// The rules are pure, so they are tested here rather than by running a browser
// against a sale that may have retired. This is the layer that decides whether a
// failure means "the code broke" or "the environment moved", which is the failure
// mode that cost this repo the most time.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { layoutOf, productCount, rejectReason } = require('../e2e/targets.cjs');

// A feed entry shaped like the real one: layout is a file name and the deal facts
// are nested under `deal`.
function group(overrides) {
  return Object.assign(
    {
      groupName: 'some-sale',
      layout: 'deal-list.html',
      deal: { status: 'Active' },
      products: new Array(600).fill({}),
    },
    overrides || {}
  );
}

const LIST = { layout: 'deal-list', status: 'Active' };

test('a layout is read from the feed file name', () => {
  assert.strictEqual(layoutOf({ layout: 'deal-grid.html' }), 'deal-grid');
  assert.strictEqual(layoutOf({ layout: 'deal-list' }), 'deal-list');
  assert.strictEqual(layoutOf({}), '');
  // A future "grid-compact" must not satisfy a "grid" request by substring.
  assert.strictEqual(layoutOf({ layout: 'deal-grid-compact.html' }), 'deal-grid-compact');
});

test('the product count is the advertised membership', () => {
  assert.strictEqual(productCount({ products: [1, 2, 3] }), 3);
  assert.strictEqual(productCount({ products: null }), 0);
  assert.strictEqual(productCount({}), 0);
});

test('a usable group is accepted', () => {
  assert.strictEqual(rejectReason(group(), LIST), '');
});

test('the wrong layout is rejected, in both directions', () => {
  assert.strictEqual(rejectReason(group({ layout: 'deal-grid.html' }), LIST), 'layout deal-grid');
  assert.match(
    rejectReason(group(), { layout: 'deal-grid', status: 'Active' }),
    /layout deal-list/
  );
});

test('an easter egg and a marketing deal are not test targets', () => {
  // Both are allowed to look different from a normal sale. A failure there would
  // describe the page, not the code the suite is checking.
  assert.strictEqual(rejectReason(group({ isEasterEgg: true }), LIST), 'easter egg');
  assert.strictEqual(rejectReason(group({ isMarketingDeal: true }), LIST), 'marketing deal');
});

test('the status is read from where the feed actually puts it', () => {
  // `deal.status`, not `group.status`. Reading the wrong field returned undefined
  // for every group and disabled discovery entirely, which is how this rule became
  // worth a test.
  assert.strictEqual(rejectReason(group({ deal: { status: 'Active' } }), LIST), '');
  assert.strictEqual(rejectReason(group({ deal: { status: 'Ended' } }), LIST), 'status Ended');
  assert.strictEqual(rejectReason(group({ deal: null }), LIST), 'status null');
  // A top-level status is not what the feed publishes.
  assert.strictEqual(rejectReason(group({ status: 'Active', deal: null }), LIST), 'status null');
});

test('a size floor rejects a group that cannot test what the suite needs', () => {
  const small = group({ products: new Array(4).fill({}) });
  assert.strictEqual(rejectReason(small, LIST), '');
  assert.strictEqual(
    rejectReason(small, Object.assign({}, LIST, { minProducts: 480 })),
    '4 products'
  );
  assert.strictEqual(rejectReason(group(), Object.assign({}, LIST, { minProducts: 480 })), '');
});

test('a group with no name cannot become a URL', () => {
  assert.strictEqual(rejectReason(null, LIST), 'no group name');
  assert.strictEqual(rejectReason({}, LIST), 'no group name');
  assert.strictEqual(rejectReason({ groupName: '' }, LIST), 'no group name');
});

test('discovery returns the largest usable group, not merely a usable one', () => {
  // The ordering rule the picker applies, tested without a browser.
  const groups = [
    group({ groupName: 'small', products: new Array(50).fill({}) }),
    group({ groupName: 'biggest', products: new Array(900).fill({}) }),
    group({ groupName: 'egg', isEasterEgg: true, products: new Array(1200).fill({}) }),
    group({ groupName: 'middle', products: new Array(300).fill({}) }),
  ];
  const usable = groups
    .filter(entry => !rejectReason(entry, LIST))
    .sort((a, b) => productCount(b) - productCount(a));
  assert.deepStrictEqual(
    usable.map(entry => entry.groupName),
    ['biggest', 'middle', 'small']
  );
  // The easter egg is larger than everything but must never be chosen.
  assert.ok(usable.every(entry => entry.groupName !== 'egg'));
});
