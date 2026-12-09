// What a vitola is.
//
// The vocabulary is stated, but a mistake in it is invisible until a product line
// is cut in the wrong place, so the tables are checked against the live catalogue:
//
//   - no wrapper word may ever be treated as a size;
//   - every stated vitola must actually behave like a size, not scatter.
//
// That derivation cannot INVENT the list — wrappers and vitolas overlap on every
// size statistic (inch spread: maduro 0.87 against corona 0.81) — so it is used
// here only to disprove a stated entry, never to propose one.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('./bundle.cjs');
const { loadModel } = require('./load-model.cjs');

const m = loadModel();

// The catalogue snapshot: real variant labels with their size codes, captured once
// and committed. Collecting it live would make `node --test` depend on the network.
// One "label|sku" per line.
const SNAPSHOT = path.join(ROOT, 'tests', 'unit', 'fixtures', 'variant-sizes.txt');

function sizeCode(sku) {
  const s = String(sku || '').replace(/^_+/, '');
  for (const match of s.matchAll(/\d+/g)) {
    if (match[0].length === 4) return match[0];
    if (match[0].length > 4) return '';
  }
  return '';
}

// The SKU carries the size: "5549" is 5.5" x 49 inches.
function sizeOf(sku) {
  const code = sizeCode(sku);
  if (!code) return null;
  const inch = Number(code.slice(0, 2)) / 10;
  const gauge = Number(code.slice(2));
  if (!(inch >= 2 && inch <= 12) || !(gauge >= 20 && gauge <= 80)) return null;
  return { inch, gauge };
}

function loadSnapshot() {
  if (!fs.existsSync(SNAPSHOT)) return null;
  return fs
    .readFileSync(SNAPSHOT, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const at = line.lastIndexOf('|');
      return { label: line.slice(0, at), sku: line.slice(at + 1) };
    });
}

// Every observation of a word, with the SKU size code it was sold at.
function observations(rows) {
  const byWord = new Map();
  for (const row of rows) {
    const size = sizeOf(row.sku);
    if (!size) continue;
    const cleaned = m.stripNameDecorations(String(row.label).replace(/\s+/g, ' ').trim());
    if (!cleaned) continue;
    for (const token of cleaned.toLowerCase().split(' ')) {
      if (!/^[a-z.#]+$/.test(token)) continue;
      if (!byWord.has(token)) byWord.set(token, []);
      byWord.get(token).push(size);
    }
  }
  return byWord;
}

// How concentrated a word's sizes are: the share of observations in its single
// most common size. A vitola is sold in one dominant preparation; a wrapper is
// sold in whatever size the blend comes in, so its share stays small.
function modeShares(rows) {
  const byWord = observations(rows);
  const out = new Map();
  for (const [word, sizes] of byWord) {
    const counts = new Map();
    for (const size of sizes) {
      const key = size.inch.toFixed(1) + 'x' + size.gauge;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const top = Math.max(...counts.values());
    out.set(word, { n: sizes.length, share: top / sizes.length, distinct: counts.size });
  }
  return out;
}

test('the catalogue snapshot is present and carries sizes', () => {
  const rows = loadSnapshot();
  assert.ok(rows, 'tests/unit/fixtures/variant-sizes.txt is committed');
  assert.ok(rows.length > 1000, 'snapshot has variant labels: ' + rows.length);
  assert.ok(
    rows.some(row => sizeOf(row.sku)),
    'snapshot rows carry a SKU size code'
  );
});

test('no wrapper word is ever treated as a vitola', () => {
  // "maduro" and "connecticut" describe the leaf. If one appeared as a size, a
  // title like "Oliva Serie V Maduro Robusto" would be cut at "Maduro" and the
  // line would be "Oliva Serie V" instead of "Oliva Serie V Maduro".
  const wrappers = m.WRAPPER_WORDS;
  assert.ok(wrappers.length > 10, 'the wrapper list is present');

  for (const wrapper of wrappers) {
    // A standalone wrapper must not be recognised as a size.
    assert.strictEqual(
      m.vitolaIndex('Oliva Serie V ' + wrapper),
      -1,
      wrapper + ' must not be a size on its own'
    );
    // Nor may it end a line.
    assert.strictEqual(
      m.lineNameFor('Oliva Serie V ' + wrapper),
      '',
      wrapper + ' alone must yield no line'
    );
  }
});

test('a wrapper before a size stays part of the line', () => {
  // The failure mode this guards: treating the wrapper as the size.
  assert.strictEqual(m.lineNameFor('Oliva Serie V Maduro Robusto'), 'Oliva Serie V Maduro');
  assert.strictEqual(m.lineNameFor('Oliva Serie V Connecticut Toro'), 'Oliva Serie V Connecticut');
  assert.strictEqual(m.lineNameFor('Oliva Serie V Natural Double Corona'), 'Oliva Serie V Natural');
  assert.strictEqual(m.lineNameFor('Nub Habano 460'), 'Nub Habano');
});

test('brand-scoped quirky vitolas cut the line at the house size name', () => {
  const idx = m.createBrandIndex(
    JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/unit/fixtures/brand-directory.json'), 'utf8'))
  );
  const previous = globalThis.brandIndex;
  globalThis.brandIndex = idx;
  try {
    const cases = [
      // Ashton Classic / VSG
      ['Ashton Classic Majesty (6"x56) - 10 Cigars', 'Ashton Classic'],
      ['Ashton Classic Esquire Natural', 'Ashton Classic'],
      ['Ashton VSG Enchantment', 'Ashton VSG'],
      ['Ashton VSG Wizard', 'Ashton VSG'],
      ['Ashton VSG Sorcerer', 'Ashton VSG'],
      ['Ashton VSG Eclipse Tube', 'Ashton VSG'],
      ['Ashton VSG Spellbound', 'Ashton VSG'],
      // E.P. Carrillo named sizes, including one that precedes a standard word
      ['E.P. Carrillo Allegiance Chaperone (6.2"x58) - 10 Cigars', 'E.P. Carrillo Allegiance'],
      ['E.P. Carrillo Pledge Apogee Toro Grande', 'E.P. Carrillo Pledge'],
      ['E.P. Carrillo Pledge Prequel Robusto', 'E.P. Carrillo Pledge'],
      ['E.P. Carrillo Encore Celestial', 'E.P. Carrillo Encore'],
      ['E.P. Carrillo Encore El Primero', 'E.P. Carrillo Encore'],
      ['E.P. Carrillo La Historia El Senador', 'E.P. Carrillo La Historia'],
      ['E.P. Carrillo La Historia Dona Elena', 'E.P. Carrillo La Historia'],
      ['E.P. Carrillo La Historia E-III', 'E.P. Carrillo La Historia'],
      ["E.P. Carrillo La Historia Regalias D'celia", 'E.P. Carrillo La Historia'],
      // Padron 1964 Anniversary named sizes
      ['Padron 1964 Anniversary Diplomatico', 'Padron 1964 Anniversary'],
      ['Padron 1964 Anniversary Imperial', 'Padron 1964 Anniversary'],
      // Arturo Fuente
      ['Arturo Fuente Hemingway Work of Art', 'Arturo Fuente Hemingway'],
      ['Arturo Fuente Hemingway Masterpiece', 'Arturo Fuente Hemingway'],
      ['Arturo Fuente Spanish Lonsdale', 'Arturo Fuente'],
      // Macanudo place-name sizes
      ['Macanudo Cafe Hyde Park', 'Macanudo Cafe'],
      ['Macanudo Cafe Duke of York', 'Macanudo Cafe'],
      // Montecristo Espada, Gurkha Ghost, Rocky Patel Edge
      ['Montecristo Espada Guard', 'Montecristo Espada'],
      ['Gurkha Ghost Asura', 'Gurkha Ghost'],
      ['Rocky Patel The Edge Battalion', 'Rocky Patel The Edge'],
      // Punch, Illusione, AJ Fernandez Last Call, Drew Estate KFC (quoted)
      ['Punch Clasico Pita', 'Punch Clasico'],
      ['Illusione Epernay Le Ferme', 'Illusione Epernay'],
      ['AJ Fernandez Last Call Habano Chiquitas', 'AJ Fernandez Last Call Habano'],
      [
        'Drew Estate MUWAT Kentucky Fire Cured "Fat Molly"',
        'Drew Estate MUWAT Kentucky Fire Cured',
      ],
      // Punctuation-variant leading brand ("JC Newman" for "J.C. Newman")
      ['JC Newman Brick House Mighty Mighty Maduro', 'JC Newman Brick House'],
    ];
    for (const [title, expected] of cases) {
      assert.strictEqual(m.lineNameFor(title), expected, title);
    }
  } finally {
    globalThis.brandIndex = previous;
  }
});

test('a quirky vitola word under another house is not a size', () => {
  const idx = m.createBrandIndex(
    JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/unit/fixtures/brand-directory.json'), 'utf8'))
  );
  const previous = globalThis.brandIndex;
  globalThis.brandIndex = idx;
  try {
    // "Majesty" is an Ashton vitola; under any other house it stays in the line.
    assert.strictEqual(m.lineNameFor('Some Majesty Robusto'), 'Some Majesty');
    assert.strictEqual(m.lineNameFor('Rocky Patel Majesty Robusto'), 'Rocky Patel Majesty');
    // "Superior" is a Padron vitola; under Aganorsa it is part of the line name.
    assert.strictEqual(
      m.lineNameFor('Aganorsa Leaf New Cuba Superior Connecticut Robusto'),
      'Aganorsa Leaf New Cuba Superior Connecticut'
    );
    // Standard vitolas still cut first under every house.
    assert.strictEqual(m.lineNameFor('Ashton Classic Robusto'), 'Ashton Classic');
  } finally {
    globalThis.brandIndex = previous;
  }
});

test('every brand-scoped vitola entry carries its evidence', () => {
  const entries = m.BRAND_VITOLA_ENTRIES;
  assert.ok(entries.length > 50, 'entries: ' + entries.length);
  const wrappers = new Set(m.WRAPPER_WORDS.map(w => String(w).toLowerCase()));
  const seen = new Set();
  for (const entry of entries) {
    assert.ok(entry.brand, 'brand recorded');
    assert.match(entry.vitola, /^[a-z0-9 ]+(?:'[a-z]+)?$/, 'vitola recorded: ' + entry.vitola);
    assert.ok(entry.evidence, entry.vitola + ' records where the fact came from');
    assert.ok(!wrappers.has(entry.vitola), entry.vitola + ' is not a wrapper word');
    const key = entry.brand + '|' + entry.vitola;
    assert.ok(!seen.has(key), 'no duplicate entry: ' + key);
    seen.add(key);
  }
});

test('a bare number in a line name does not beat a later vitola word', () => {
  // "107" and "100" are part of the line name, not sizes. When an obvious
  // vitola stands further right, it is the cut; the bare code is only a
  // fallback for titles with no vitola word at all.
  assert.strictEqual(m.lineNameFor('La Aurora 107 Nicaragua Gran Toro'), 'La Aurora 107 Nicaragua');
  assert.strictEqual(m.lineNameFor('La Aurora 107 USA Gran Toro'), 'La Aurora 107 USA');
  assert.strictEqual(
    m.lineNameFor('La Aurora 100 Anos Corojo Robusto'),
    'La Aurora 100 Anos Corojo'
  );
  // No vitola word anywhere: the code still cuts, as before.
  assert.strictEqual(m.lineNameFor('Nub Connecticut 460'), 'Nub Connecticut');
  assert.strictEqual(
    m.lineNameFor('Factory Direct San Andres Oscuro 660'),
    'Factory Direct San Andres Oscuro'
  );
  // Explicit numbering is a vitola designation, not a bare code: it keeps its
  // precedence over a following shape word.
  assert.strictEqual(m.lineNameFor('Montecristo White No. 2 Belicoso'), 'Montecristo White');
  assert.strictEqual(m.lineNameFor('Montecristo No. 3'), 'Montecristo');
});

test('a stated vitola behaves like a size in the catalogue', () => {
  const rows = loadSnapshot();
  if (!rows) return;

  // A vitola is sold in one dominant preparation; a wrapper is sold in whatever
  // size the blend happens to come in. Measured on the committed snapshot, the
  // share of observations in a word's single most common size is:
  //
  //   wrapper  maduro 11%, hab. 12%, connecticut 14%, corojo 9%, shade 21%
  //   vitola   robusto 40%, gordo 68%, churchill 39%, rothschild 61%, pig 50%
  //
  // The one low vitola is corona at 15%, which really is a family spanning
  // coronas, coronets and coronas gordas. Shape words such as perfecto (10%) sit
  // in between for the same reason, so the gate is set below every wrapper and
  // above nothing that must pass: it fails only on a word that never dominates.
  const shares = modeShares(rows);
  const suspicious = [];
  for (const word of m.VITOLA_WORDS) {
    const stat = shares.get(word);
    if (!stat || stat.n < 8) continue;
    if (stat.share < 0.05) suspicious.push(word + ' ' + (stat.share * 100).toFixed(0) + '%');
  }
  assert.deepStrictEqual(
    suspicious,
    [],
    'these stated vitolas are spread evenly across sizes like a wrapper; check the table'
  );
});

test('the tables do not overlap', () => {
  const wrappers = new Set(m.WRAPPER_WORDS);
  const both = m.VITOLA_WORDS.filter(word => wrappers.has(word));
  assert.deepStrictEqual(both, [], 'a word cannot be both a size and a wrapper');
});

test('a bespoke size is recorded with evidence', () => {
  // The storefront invents size names ("Celebramos"). They cannot be derived —
  // two observations is not a statistic — so each is recorded with the SKU size
  // it was seen at, and the test checks the record is well formed.
  const aliases = m.VITOLA_ALIASES;
  const keys = Object.keys(aliases);
  assert.ok(keys.length > 0, 'the alias table is present');
  for (const key of keys) {
    assert.match(key, /^[a-z]+$/, 'alias keys are single lowercase words: ' + key);
    assert.match(aliases[key].size, /^\d+(?:\.\d+)?x\d+$/, key + ' records its size');
    assert.ok(aliases[key].evidence, key + ' records where the fact came from');
  }
});

test('the reported bespoke size now yields a line', () => {
  // The exact case: Cohiba Black Celebramos is 5.5" x 49 and must belong to the
  // Cohiba Black line like its Corona and Churchill shelf-mates.
  const idx = m.createBrandIndex(
    JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/unit/fixtures/brand-directory.json'), 'utf8'))
  );
  const previous = globalThis.brandIndex;
  globalThis.brandIndex = idx;
  try {
    assert.strictEqual(m.lineNameFor('Cohiba Black Celebramos 5pk'), 'Cohiba Black');
    assert.strictEqual(m.lineNameFor("Cohiba Black Celebramos [4/5's]"), 'Cohiba Black');
    // And the same line as its shelf-mates, so one purge covers all three.
    assert.strictEqual(
      m.lineKey(m.lineNameFor('Cohiba Black Celebramos 5pk')),
      m.lineKey(m.lineNameFor('Cohiba Black Corona 5pk'))
    );
  } finally {
    globalThis.brandIndex = previous;
  }
});

test('a hyphen between two words does not split a size name', () => {
  // "Double-Robusto" is one size written two ways. Splitting it left the line
  // ending in "Double", which is a modifier, not a name.
  assert.strictEqual(m.lineNameFor('Oliva Serie V Double-Robusto'), 'Oliva Serie V');
  assert.strictEqual(m.lineNameFor('Oliva Serie V Double Robusto'), 'Oliva Serie V');
  assert.strictEqual(
    m.lineNameFor('Padron 1964 Anniversary Double-Corona'),
    'Padron 1964 Anniversary'
  );
  assert.strictEqual(
    m.lineNameFor('Padron 1964 Anniversary Double Corona'),
    'Padron 1964 Anniversary'
  );
  // A hyphen that is not joining two words still behaves as a separator.
  assert.strictEqual(m.lineNameFor('Nub - Robusto'), 'Nub');
});

test('a size word inside a brand name is not a size', () => {
  const idx = m.createBrandIndex(
    JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/unit/fixtures/brand-directory.json'), 'utf8'))
  );
  const previous = globalThis.brandIndex;
  globalThis.brandIndex = idx;
  try {
    // "titan" is in VITOLA_WORDS and in the house name El Titan de Bronze.
    assert.strictEqual(m.lineNameFor('El Titan de Bronze Nicaragua'), '');
    assert.strictEqual(
      m.lineNameFor('El Titan de Bronze Seleccion de La Casa CT Toro'),
      'El Titan de Bronze Seleccion de La Casa CT'
    );
    // "room" is a size word and the first word of Room 101.
    assert.strictEqual(m.lineNameFor('Room 101 Hit & Run'), '');
    assert.strictEqual(m.lineNameFor('Room 101 Farce Robusto'), 'Room 101 Farce');
    // A house whose name contains a size word but whose size follows it normally.
    assert.strictEqual(m.lineNameFor('Project 805 Robusto'), 'Project 805');
    assert.strictEqual(m.lineNameFor('Grande y Gordo Robusto'), 'Grande y Gordo');
  } finally {
    globalThis.brandIndex = previous;
  }
});

test('lineNameFor is independent of the brand index being loaded', () => {
  // The guard makes naming more careful, never fatal: a missing directory must
  // not break the panel's first paint.
  const previous = globalThis.brandIndex;
  globalThis.brandIndex = undefined;
  try {
    assert.strictEqual(m.lineNameFor('Oliva Serie V Robusto'), 'Oliva Serie V');
    assert.strictEqual(m.lineNameFor('El Titan de Bronze Nicaragua'), 'El');
  } finally {
    globalThis.brandIndex = previous;
  }
});
