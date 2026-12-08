// Product lines, checked against a reviewed catalogue.
//
// The line a purge uses must be the product family a shopper names. The storefront
// publishes one parent product per wrapper variation ("Rocky Patel The Edge
// Habano", "...Maduro", "...Corojo"), and each wrapper variant is its own line:
// hiding Oliva Serie G must not hide Oliva Serie G Maduro. A wrapper word the
// parent states stays in the line; the reviewed table still governs typos,
// renames and products that have no line. `tests/unit/fixtures/line-cases.json`
// is every parent product, reviewed one at a time, with the line it must
// resolve to.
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

test('the override table contains no identity entries', () => {
  for (const [parent, line] of Object.entries(m.LINE_OVERRIDES)) {
    assert.notStrictEqual(m.brandKey(parent), m.brandKey(line), parent);
  }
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

test('wrapper splits are discrete lines', () => {
  // The storefront sells each wrapper as its own product, and each is its own
  // line: hiding one wrapper must not hide the others.
  assert.strictEqual(
    m.lineForParentName('Rocky Patel The Edge Habano'),
    'Rocky Patel The Edge Habano'
  );
  assert.strictEqual(
    m.lineForParentName('Rocky Patel The Edge Maduro'),
    'Rocky Patel The Edge Maduro'
  );
  assert.strictEqual(
    m.lineForParentName('Rocky Patel The Edge Corojo'),
    'Rocky Patel The Edge Corojo'
  );
  assert.strictEqual(
    m.lineForParentName('Rocky Patel The Edge Connecticut'),
    'Rocky Patel The Edge Connecticut'
  );
  assert.strictEqual(
    m.lineForParentName('Rocky Patel The Edge Sumatra'),
    'Rocky Patel The Edge Sumatra'
  );
  assert.strictEqual(m.lineForParentName('Oliva Serie V Maduro'), 'Oliva Serie V Maduro');
  assert.strictEqual(m.lineForParentName('Gurkha Ghost Connecticut'), 'Gurkha Ghost Connecticut');
  assert.strictEqual(m.lineForParentName('Oliva Serie G'), 'Oliva Serie G');
  assert.strictEqual(m.lineForParentName('Oliva Serie G Maduro'), 'Oliva Serie G Maduro');
  // Different keys, so a purge covers only the wrapper it named.
  assert.notStrictEqual(
    m.lineKey(m.lineForParentName('Rocky Patel The Edge Habano')),
    m.lineKey(m.lineForParentName('Rocky Patel The Edge Corojo'))
  );
  assert.notStrictEqual(
    m.lineKey(m.lineForParentName('Oliva Serie G')),
    m.lineKey(m.lineForParentName('Oliva Serie G Maduro'))
  );
});

test('the folded line is still available for purges saved before the split', () => {
  assert.strictEqual(m.foldedLineForParentName('Oliva Serie G Maduro'), 'Oliva Serie G');
  assert.strictEqual(
    m.foldedLineForParentName('Rocky Patel The Edge Habano'),
    'Rocky Patel The Edge'
  );
  assert.strictEqual(m.foldedLineForParentName('Oliva Serie G'), 'Oliva Serie G');
  assert.strictEqual(m.foldedLineForParentName('Ministry of Cigars'), '');
});

test('a wrapper that names the line is not folded away', () => {
  // Reviewers kept these separate on purpose: the wrapper is part of the name.
  assert.strictEqual(m.lineForParentName('Cohiba Black'), 'Cohiba Black');
  assert.strictEqual(m.lineForParentName('Camacho Connecticut'), 'Camacho Connecticut');
  assert.strictEqual(m.lineForParentName('Nub Maduro'), 'Nub Maduro');
  assert.strictEqual(m.lineForParentName('Ashton Aged Maduro'), 'Ashton Aged Maduro');
});

test('a line is not collapsed into a brand with other lines', () => {
  // These are marketed lines, not wrapper aliases for the bare house. Collapsing
  // them made "Hide This Line" behave like "Hide Brand" and hid unrelated cigars.
  const cases = [
    ['Arturo Fuente Claro Candela', 'Arturo Fuente Claro Candela'],
    ['Arturo Fuente Maduro', 'Arturo Fuente Maduro'],
    ['Arturo Fuente Sun Grown', 'Arturo Fuente Sun Grown'],
    ['CLE Connecticut', 'CLE Connecticut'],
    ['CLE Corojo', 'CLE Corojo'],
    ['CLE Habano', 'CLE Habano'],
    ['CLE Maduro', 'CLE Maduro'],
    ['Blackwatch Habano', 'Blackwatch Habano'],
    ['Blackwatch Maduro', 'Blackwatch Maduro'],
    ['Cain Nub Habano by Oliva', 'Cain Nub Habano'],
    ['Cain Nub Maduro by Oliva', 'Cain Nub Maduro'],
    ['Casa Magna Colorado', 'Casa Magna Colorado'],
    ['Casa Magna Connecticut', 'Casa Magna Connecticut'],
    ['Casa Magna Maduro', 'Casa Magna Maduro'],
    ['Flor de Oliva Maduro', 'Flor de Oliva Maduro'],
    ['Flor de Oliva Corojo', 'Flor de Oliva Corojo'],
    ['Perla del Mar Shade', 'Perla del Mar Shade'],
    ['Perla del Mar Corojo', 'Perla del Mar Corojo'],
    ['Perla del Mar Maduro', 'Perla del Mar Maduro'],
  ];
  for (const [parent, expected] of cases) {
    assert.strictEqual(m.lineForParentName(parent), expected, parent);
  }
});

test('limited editions and distinct wrapper lines keep their own names', () => {
  const cases = [
    'Rocky Patel Seed to Smoke Shade',
    'Rocky Patel Seed to Smoke Classic',
    'Scratch Blends El Titan de Bronze LE #2 San Andres Toro',
    'Scratch Blends El Titan de Bronze LE #4 Habano Oscuro Toro',
    'Scratch Blends El Titan de Bronze LE #5 Habano Claro Robusto',
    'The Tabernacle Broadleaf Maduro',
    'Olmec Claro',
    'Olmec Maduro',
    'Factory Throwouts Natural',
    'Factory Throwouts Sweet',
    'Unclaimed Habano',
    'Unclaimed Maduro',
  ];
  for (const parent of cases) assert.strictEqual(m.lineForParentName(parent), parent, parent);
  assert.strictEqual(m.lineForParentName('Vega Magna'), 'Casa Magna Vega');
  assert.strictEqual(m.lineForParentName('Vega Magna Toro'), 'Casa Magna Vega');
  assert.strictEqual(m.lineForParentName('Belstaff Shade'), 'Belstaff Bugatti Shade');
  assert.strictEqual(m.lineForParentName('Belstaff Sun Grown'), 'Belstaff Bugatti Sun Grown');
  assert.strictEqual(m.lineForParentName('Partagas'), 'Partagas Classic');
  assert.strictEqual(m.lineForParentName('Partagas Maduro'), 'Partagas Classic Maduro');
});

test('a parent name loses packaging and size decorations', () => {
  assert.strictEqual(
    m.lineForParentName('Oliva Serie V Melanio (5.5"x44)'),
    'Oliva Serie V Melanio'
  );
  assert.strictEqual(m.lineForParentName('Oliva Serie V Melanio 5pk'), 'Oliva Serie V Melanio');
  assert.strictEqual(
    m.lineForParentName('Oliva Serie V Melanio [Mazo/25]'),
    'Oliva Serie V Melanio'
  );
});

test('a stated vitola at the end of a parent name is not part of the line', () => {
  assert.strictEqual(
    m.lineForParentName('Penn Standard LE Stars &amp; Stripes Salamone'),
    'Penn Standard LE Stars & Stripes'
  );
  assert.strictEqual(m.lineForParentName('Montecristo Espada Conquistador'), 'Montecristo Espada');
  assert.strictEqual(m.lineForParentName('Flor de Oliva Gigante'), 'Flor de Oliva');
  assert.strictEqual(m.lineForParentName('Alec Bradley Texas Lancero'), 'Alec Bradley Texas');
});

test('a one-off Ministry of Cigars product has no line', () => {
  assert.strictEqual(m.lineForParentName('Ministry of Cigars: Kristoff Vengeance Toro'), '');
  assert.strictEqual(
    m.lineForParentName('Ministry of Cigars: Alec Bradley Project 40 Robusto'),
    ''
  );
  assert.strictEqual(m.lineForParentName('Ministry of Cigars: The Natural Prime Grip'), '');
});

test('seconds and mixed parents keep the line the storefront actually sells', () => {
  assert.strictEqual(m.lineForParentName('Oliva 2nds Habano 2HAB'), 'Oliva 2nds Habano');
  assert.strictEqual(m.lineForParentName('Cain Nub Box-Pressed'), 'Cain Nub Box-Pressed');
  assert.strictEqual(m.lineForParentName('Kristoff Ligero Criollo'), 'Kristoff Ligero Criollo');
  assert.strictEqual(m.lineForParentName('Kristoff Ligero Maduro'), 'Kristoff Ligero Maduro');
  assert.strictEqual(m.lineForParentName('Kristoff Original Criollo'), 'Kristoff Original Criollo');
  assert.strictEqual(m.lineForParentName('Kristoff Original Maduro'), 'Kristoff Original Maduro');
  assert.strictEqual(m.lineForParentName('Asylum 13 Connecticut'), 'Asylum 13 Connecticut');
  assert.strictEqual(m.lineForParentName('Asylum 13 Corojo'), 'Asylum 13 Corojo');
});

test('storefront wording is corrected without dropping series words', () => {
  assert.strictEqual(
    m.lineForParentName('Montecristo 1935 Anniversary Edición Doble Diamante Red'),
    'Montecristo 1935 Anniversary Edición Doble Diamante'
  );
  assert.strictEqual(
    m.lineForParentName('Arturo Fuente Rosado Sungrown 52 Magnum R 52'),
    'Arturo Fuente Rosado Sungrown Magnum R'
  );
  assert.strictEqual(m.lineForParentName('Illusione Classic Cruzado'), 'Illusione Cruzado');
  assert.strictEqual(
    m.lineForParentName('La Flor Dominicana Tins'),
    'La Flor Dominicana El Carajos'
  );
  assert.strictEqual(
    m.lineForParentName('La Flor Dominicana El Carajon'),
    'La Flor Dominicana El Carajos'
  );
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
  assert.strictEqual(
    m.lineForParentName('rocky patel the edge habano'),
    'Rocky Patel The Edge Habano'
  );
  assert.strictEqual(
    m.lineForParentName('  ROCKY PATEL THE EDGE HABANO  '),
    'Rocky Patel The Edge Habano'
  );
  assert.strictEqual(
    m.lineForParentName('Rocky  Patel  The  Edge  Habano'),
    'Rocky Patel The Edge Habano'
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
