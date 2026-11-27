// Product lines, checked against a reviewed catalogue.
//
// The line a purge uses must be the product family a shopper names. The storefront
// publishes one parent product per wrapper variation ("Rocky Patel The Edge
// Habano", "...Maduro", "...Corojo"), so a line is only right once those are folded
// back together. `tests/unit/fixtures/line-cases.json` is every parent product,
// reviewed one at a time, with the line it must resolve to.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('./bundle.cjs');
const { loadModel } = require('./load-model.cjs');
const { fixtureJson } = require('./fixtures.cjs');

const m = loadModel();
const CASES = fixtureJson('line-cases.json');

test('the reviewed line cases are present', () => {
  assert.ok(CASES.overrides.length > 300, 'override cases: ' + CASES.overrides.length);
  assert.ok(CASES.passthrough.length > 50, 'passthrough samples: ' + CASES.passthrough.length);
});

test('every reviewed parent resolves to its line', () => {
  const broken = [];
  for (const entry of CASES.overrides) {
    const actual = m.lineForParentName(entry.parent);
    if (m.brandKey(actual) !== m.brandKey(entry.line)) {
      broken.push(
        JSON.stringify(entry.parent) +
          ' -> ' +
          JSON.stringify(actual) +
          ' (expected ' +
          JSON.stringify(entry.line) +
          ')'
      );
    }
  }
  assert.deepStrictEqual(broken, []);
});

test('a parent that was reviewed as its own line passes through unchanged', () => {
  const broken = [];
  for (const entry of CASES.passthrough) {
    const actual = m.lineForParentName(entry.parent);
    if (m.brandKey(actual) !== m.brandKey(entry.parent)) {
      broken.push(JSON.stringify(entry.parent) + ' -> ' + JSON.stringify(actual));
    }
  }
  assert.deepStrictEqual(broken, []);
});

test('wrapper splits fold into one line', () => {
  // The storefront sells each wrapper as its own product. These must be one line,
  // or hiding The Edge hides only one of its five wrappers.
  assert.strictEqual(m.lineForParentName('Rocky Patel The Edge Habano'), 'Rocky Patel The Edge');
  assert.strictEqual(m.lineForParentName('Rocky Patel The Edge Maduro'), 'Rocky Patel The Edge');
  assert.strictEqual(m.lineForParentName('Rocky Patel The Edge Corojo'), 'Rocky Patel The Edge');
  assert.strictEqual(
    m.lineForParentName('Rocky Patel The Edge Connecticut'),
    'Rocky Patel The Edge'
  );
  assert.strictEqual(m.lineForParentName('Rocky Patel The Edge Sumatra'), 'Rocky Patel The Edge');
  assert.strictEqual(m.lineForParentName('Oliva Serie V Maduro'), 'Oliva Serie V');
  assert.strictEqual(m.lineForParentName('Gurkha Ghost Connecticut'), 'Gurkha Ghost');
  // The same key, so one purge covers the whole family.
  assert.strictEqual(
    m.lineKey(m.lineForParentName('Rocky Patel The Edge Habano')),
    m.lineKey(m.lineForParentName('Rocky Patel The Edge Corojo'))
  );
});

test('a wrapper that names the line is not folded away', () => {
  // Reviewers kept these separate on purpose: the wrapper is part of the name.
  assert.strictEqual(m.lineForParentName('Cohiba Black'), 'Cohiba Black');
  assert.strictEqual(m.lineForParentName('Camacho Connecticut'), 'Camacho Connecticut');
  assert.strictEqual(m.lineForParentName('Nub Maduro'), 'Nub Maduro');
  assert.strictEqual(m.lineForParentName('Ashton Aged Maduro'), 'Ashton Aged Maduro');
});

test('storefront typos are corrected', () => {
  assert.strictEqual(m.lineForParentName('M by Macanduo Espresso'), 'M by Macanudo Espresso');
  assert.strictEqual(m.lineForParentName('Havana Q by Quorom'), 'Havana Q by Quorum');
  assert.strictEqual(
    m.lineForParentName('Curivari Reserve Limitada Cafe'),
    'Curivari Reserva Limitada Cafe'
  );
  assert.strictEqual(m.lineForParentName('Swisher Sweet Original'), 'Swisher Sweets Original');
  assert.strictEqual(
    m.lineForParentName('Arturo Fuente Seleccion Dor'),
    "Arturo Fuente Seleccion D'Oro"
  );
});

test('a programme or an accessory offers no line', () => {
  // A line equal to the product name would be a button that hides one product and
  // reads like marketing copy.
  assert.strictEqual(
    m.lineForParentName('Rare Fare Friday! Log in for Page Plus exclusive pricing.'),
    ''
  );
  assert.strictEqual(m.lineForParentName('Ministry of Cigars'), '');
  assert.strictEqual(
    m.lineForParentName('Build Your Own 10-Cigar Dime Pack: pick 10 different singles only $45'),
    ''
  );
  assert.strictEqual(m.lineForParentName('Oakley Sunglasses'), '');
  assert.strictEqual(m.lineForParentName('Yeti Rambler Tumbler'), '');
});

test('casing and punctuation drift cannot disable an entry', () => {
  // Purges persist and names drift; the lookup uses the same comparator brands use.
  assert.strictEqual(m.lineForParentName('rocky patel the edge habano'), 'Rocky Patel The Edge');
  assert.strictEqual(
    m.lineForParentName('  ROCKY PATEL THE EDGE HABANO  '),
    'Rocky Patel The Edge'
  );
  assert.strictEqual(
    m.lineForParentName('Rocky  Patel  The  Edge  Habano'),
    'Rocky Patel The Edge'
  );
});

test('an empty or unknown name is not a line', () => {
  assert.strictEqual(m.lineForParentName(''), '');
  assert.strictEqual(m.lineForParentName(null), '');
  assert.strictEqual(
    m.lineForParentName('Some Cigar Nobody Has Reviewed'),
    'Some Cigar Nobody Has Reviewed'
  );
});

test('the override table ships with the script', () => {
  // The table is generated, so assert it is in the bundle rather than trusting it.
  const built = fs.readFileSync(path.join(ROOT, 'cigarpage-filter.user.js'), 'utf8');
  assert.ok(built.includes('LINE_OVERRIDES'), 'the bundled script carries the table');
  assert.ok(built.includes('lineForParentName'), 'the bundled script carries the lookup');
  // Quote style is the formatter's business; the pair is not.
  assert.match(
    built,
    /['"]Rocky Patel The Edge Habano['"]\s*:\s*['"]Rocky Patel The Edge['"]/,
    'a known merge is present in the bundle'
  );
});
