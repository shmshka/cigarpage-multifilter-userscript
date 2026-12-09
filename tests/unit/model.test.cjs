// Pure model functions. No DOM, no network — these tests are the fast gate.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { loadModel } = require('./load-model.cjs');
const { fixtureJson } = require('./fixtures.cjs');

const m = loadModel();

// --- money and size ---------------------------------------------------------

test('parseMoney reads displayed prices and refuses to invent one', () => {
  assert.strictEqual(m.parseMoney('$59.50'), 59.5);
  assert.strictEqual(m.parseMoney('Starting at: $4.73'), 4.73);
  assert.strictEqual(m.parseMoney('$1,299.00'), 1299);
  assert.ok(Number.isNaN(m.parseMoney('')));
  assert.ok(Number.isNaN(m.parseMoney('Call for price')));
});

test('names drop zero-width spacing before whitespace is collapsed', () => {
  assert.strictEqual(m.cleanBrand('Excalibur Epicure\u200B  Maduro'), 'Excalibur Epicure Maduro');
});

test('parseSize handles both quoted and bracketed forms', () => {
  assert.deepStrictEqual(m.parseSize('(6 x 60)'), { sizeLength: 6, sizeGauge: 60 });
  assert.deepStrictEqual(m.parseSize('5.5"x52'), { sizeLength: 5.5, sizeGauge: 52 });
  assert.deepStrictEqual(m.parseSize('Robusto'), { sizeLength: null, sizeGauge: null });
  assert.deepStrictEqual(m.parseSize(''), { sizeLength: null, sizeGauge: null });
});

test('parseSize reads fractional lengths without reading their last digit', () => {
  assert.deepStrictEqual(m.parseSize('Nicaraguan Overruns 5 1/2x54 Robusto'), {
    sizeLength: 5.5,
    sizeGauge: 54,
  });
  assert.deepStrictEqual(m.parseSize('7 1/2" x 52'), { sizeLength: 7.5, sizeGauge: 52 });
  assert.deepStrictEqual(m.parseSize('4 1/2 x 42'), { sizeLength: 4.5, sizeGauge: 42 });
});

test('normalizePack collapses packaging but keeps boxes distinct', () => {
  assert.strictEqual(m.normalizePack('20 CIGARS'), '20 Cigars');
  assert.strictEqual(m.normalizePack('Bundle of 10'), '10 Cigars');
  assert.strictEqual(m.normalizePack('WHEEL OF 30'), '30 Cigars');
  assert.strictEqual(m.normalizePack('Box/10'), 'Box of 10');
  assert.strictEqual(m.normalizePack('AMMO CAN OF 30'), '30 Cigars');
  assert.strictEqual(m.normalizePack(''), '');
});

test('derivePackFromName only reads a unit the name states', () => {
  assert.strictEqual(m.derivePackFromName('CAO Brazilia Gol 5pk'), '5 Cigars');
  assert.strictEqual(m.derivePackFromName('10-Cigar Smash Pack No. 3'), '10 Cigars');
  assert.strictEqual(m.derivePackFromName('Oliva Serie V Melanio (Box/10)'), 'Box of 10');
  assert.strictEqual(m.derivePackFromName('Nicaraguan Overruns Habano'), '');
});

test('a box-pressed shape is not packaging', () => {
  // "Box-Pressed" names the shape. Reading its "Box" as packaging invented a
  // "Box" entry for Cain Daytona, Cain Nub and Nub parents.
  assert.strictEqual(m.derivePackFromName('Cain Daytona Box-Pressed'), '');
  assert.strictEqual(
    m.derivePackFromName('Perdomo Reserve 10th Anniversary Box-Pressed Maduro'),
    ''
  );
  assert.strictEqual(m.normalizePack('Box-Pressed'), '');
  // A real box count beside the shape is still a box.
  assert.strictEqual(m.derivePackFromName('Cain Daytona Box-Pressed (Box/10)'), 'Box of 10');
});

test('range filters distinguish package price from price per stick', () => {
  const ids = m.RANGE_CONFIG.map(config => config.id);
  assert.deepStrictEqual(ids, ['price', 'pricePerStick', 'gauge', 'length']);
  assert.strictEqual(m.RANGE_CONFIG[0].label, 'Price per Package');
  assert.strictEqual(m.RANGE_CONFIG[1].label, 'Price per Stick');
  assert.strictEqual(m.packCountFromPack('Box of 20'), 20);
  assert.strictEqual(m.packCountFromPack('5 Cigars'), 5);
  assert.strictEqual(m.packCountFromPack(''), null);
});

test('parseStrength keeps the range and ranks to the stronger end', () => {
  assert.deepStrictEqual(m.parseStrength({ getAttribute: () => 'medium', className: '' }), {
    strength: 'Medium',
    strengthScore: 50,
  });
  assert.deepStrictEqual(m.parseStrength({ getAttribute: () => 'medium, full', className: '' }), {
    strength: 'Full',
    strengthScore: 80,
  });
  assert.deepStrictEqual(m.parseStrength(null), { strength: '', strengthScore: null });
});

// --- brand identity ---------------------------------------------------------

test('brandKey folds the casing and entity variants the site emits', () => {
  assert.strictEqual(m.brandKey('Acid'), m.brandKey('acid'));
  assert.strictEqual(m.brandKey('Black &amp; Mild'), m.brandKey('Black & Mild'));
  assert.strictEqual(m.brandKey("Pirate's Gold"), m.brandKey('Pirates Gold'));
  assert.strictEqual(m.brandKey('  A. Flores  '), 'a flores');
});

test('brandSlug deletes apostrophes, matching the live directory', () => {
  // Verified against all 391 entries on /brands.html.
  assert.strictEqual(m.brandSlug("Pirate's Gold"), 'pirates-gold');
  assert.strictEqual(m.brandSlug("Canaria d'Oro"), 'canaria-doro');
  assert.strictEqual(m.brandSlug("Crane's"), 'cranes');
  assert.strictEqual(m.brandSlug('Drew Estate'), 'drew-estate');
});

test('brand index resolves directory spellings and folds aliases', () => {
  const index = m.createBrandIndex([
    { name: 'Drew Estate', slug: 'drew-estate' },
    { name: 'Acid', slug: 'acid' },
    { name: 'Black & Mild', slug: 'black-mild' },
    { name: 'Espinosa', slug: 'espinosa' },
    { name: '601', slug: '601' },
  ]);

  assert.strictEqual(index.resolve('Drew Estate'), 'Drew Estate');
  assert.strictEqual(index.resolve('drew estate'), 'Drew Estate');
  assert.strictEqual(index.resolve('Acid'), 'Drew Estate');
  assert.strictEqual(index.resolve('acid'), 'Drew Estate');
  // 601 is thin on its own (5 distinct SKUs) and the same line already sits
  // under Espinosa, so it folds rather than splitting the line.
  assert.strictEqual(index.resolve('601'), 'Espinosa');
  assert.strictEqual(index.resolve('Black &amp; Mild'), 'Black & Mild');
});

test('a marque with its own mass stays separate from its house', () => {
  // The fold table keeps these because each is large enough to filter on. The
  // decision is data, not parentage: see the row counts in the README.
  const index = m.createBrandIndex([
    { name: 'Drew Estate', slug: 'drew-estate' },
    { name: 'Liga Privada', slug: 'liga-privada' },
    { name: 'JFR', slug: 'jfr' },
    { name: 'Caldwell', slug: 'caldwell' },
    { name: 'Caldwell Lost & Found', slug: 'caldwell-lost-found' },
  ]);
  assert.strictEqual(index.resolve('Liga Privada'), 'Liga Privada');
  assert.strictEqual(index.resolve('liga privada'), 'Liga Privada');
  assert.strictEqual(index.resolve('JFR'), 'JFR');
  // Lost & Found is 4 distinct SKUs against 361 Caldwell rows of the same line,
  // so it folds: one line must not appear under two labels.
  assert.strictEqual(index.resolve('Caldwell Lost & Found'), 'Caldwell');
});

test('brand index keeps packaging brands distinct from houses', () => {
  const index = m.createBrandIndex([{ name: 'Cigar Sampler', slug: 'cigar-sampler' }]);
  assert.strictEqual(index.resolve('Cigar Sampler'), 'Cigar Samplers');
  assert.strictEqual(index.resolve('cigar samplers'), 'Cigar Samplers');
});

test('brand index never folds Cain or Nub into Oliva', () => {
  // A deliberate product decision: Oliva splits are wanted.
  const index = m.createBrandIndex([{ name: 'Oliva', slug: 'oliva' }]);
  assert.strictEqual(index.resolve('Cain'), 'Cain');
  assert.strictEqual(index.resolve('Nub'), 'Nub');
});

test('brand index reports unknowns instead of dropping them', () => {
  const index = m.createBrandIndex([{ name: 'Oliva', slug: 'oliva' }]);
  assert.strictEqual(index.resolve('Some New House'), 'Some New House');
  assert.strictEqual(index.resolve(''), 'Unknown');
  assert.strictEqual(index.has('Some New House'), false);
  assert.strictEqual(index.has('Oliva'), true);
});

test('unresolved brands are shown in proper case, not as typed', () => {
  // 72 of the catalog's 257 brand spellings miss the directory entirely, and
  // many are lowercase in the source data.
  const index = m.createBrandIndex([]);
  assert.strictEqual(index.resolve('ace prime'), 'Ace Prime Cigars');
  assert.strictEqual(index.resolve('cohiba'), 'Cohiba');
  assert.strictEqual(index.resolve('trinidad'), 'Trinidad');
  assert.strictEqual(index.resolve('montcristo'), 'Montcristo');
  assert.strictEqual(index.resolve('ROMA CRAFT'), 'Roma Craft');
  assert.strictEqual(index.resolve('yosemite'), 'Yosemite');
});

test('proper case keeps acronyms and deliberate casing', () => {
  const index = m.createBrandIndex([]);
  // Short all-caps tokens are acronyms.
  assert.strictEqual(index.resolve('CAO'), 'CAO');
  assert.strictEqual(index.resolve('CLE'), 'CLE');
  assert.strictEqual(index.resolve('HVC'), 'HVC');
  assert.strictEqual(index.resolve('BDL'), 'BDL');
  // Internal capitals mean the author chose the case.
  assert.strictEqual(index.resolve('ADVentura'), 'ADVentura');
  assert.strictEqual(index.resolve('AyC'), 'AyC');
  // A declared fold still wins over casing, because the fold table is the
  // authority on identity.
  assert.strictEqual(index.resolve('ACID'), 'Drew Estate');
});

test('canonical names override the directory where the site spells a house wrong', () => {
  const index = m.createBrandIndex([
    { name: 'H.Upmann', slug: 'h-upmann' },
    { name: 'E.P.Carrillo', slug: 'e-p-carrillo' },
    { name: 'Avo', slug: 'avo' },
    { name: 'J.C. Newman', slug: 'j-c-newman' },
    { name: 'Dunbarton Tobacco and Trust', slug: 'dunbarton-tobacco-and-trust' },
  ]);
  assert.strictEqual(index.resolve('H. Upmann'), 'H. Upmann');
  assert.strictEqual(index.resolve('h. upmann'), 'H. Upmann');
  assert.strictEqual(index.resolve('E.P. Carrillo'), 'E.P. Carrillo');
  assert.strictEqual(index.resolve('E.P.Carrillo'), 'E.P. Carrillo');
  assert.strictEqual(index.resolve('AVO'), 'AVO');
  // The site's JC Newman spelling never matches the directory's key, which is
  // why this used to surface as "Jc Newman".
  assert.strictEqual(index.resolve('JC Newman'), 'J.C. Newman');
  assert.strictEqual(index.resolve('jc newman'), 'J.C. Newman');
  assert.strictEqual(index.resolve('Dunbarton'), 'Dunbarton Tobacco & Trust');
});

test('proper case handles particles and internal punctuation', () => {
  const index = m.createBrandIndex([]);
  assert.strictEqual(index.resolve('la aroma de cuba'), 'La Aroma de Cuba');
  // A declared name beats the site's punctuation even with no directory entry.
  assert.strictEqual(index.resolve('h.upmann'), 'H. Upmann');
  assert.strictEqual(index.resolve('5.11 tactical'), '5.11 Tactical');
  assert.strictEqual(index.resolve('ROMA CRAFT'), 'Roma Craft');
  assert.strictEqual(index.resolve("chillin' moose"), "Chillin' Moose");
});

test('proper case never overrides a directory spelling', () => {
  const index = m.createBrandIndex([{ name: 'ACID', slug: 'acid' }]);
  // The directory is authoritative for which brands exist, so an exact hit keeps
  // its casing even though the fold table sends it to Drew Estate.
  assert.strictEqual(index.resolve('acid'), 'Drew Estate');
  assert.strictEqual(index.resolve('ACID'), 'Drew Estate');

  const plain = m.createBrandIndex([{ name: 'ROMA CRAFT', slug: 'roma-craft' }]);
  assert.strictEqual(plain.resolve('roma craft'), 'ROMA CRAFT');
});

test('a marque named only in the title is promoted out of its house', () => {
  // The site files every Undercrown and Tabak Especial product under Drew
  // Estate; the title is the only evidence of the marque.
  const index = m.createBrandIndex([{ name: 'Drew Estate', slug: 'drew-estate' }]);
  assert.strictEqual(
    index.resolve('Drew Estate', 'Drew Estate Undercrown Maduro Gran Toro'),
    'Undercrown'
  );
  assert.strictEqual(
    index.resolve('Drew Estate', 'Drew Estate Tabak Especial Dulce Toro'),
    'Tabak Especial'
  );
  assert.strictEqual(index.resolve('Drew Estate', 'Drew Estate Java Mint Toro'), 'Java');
  assert.strictEqual(
    index.resolve('Drew Estate', 'Drew Estate Blackened M81 Robusto'),
    'Blackened'
  );
  assert.strictEqual(
    index.resolve('Drew Estate', 'Drew Estate Nica Rustica Broadleaf Gordo'),
    'Nica Rustica'
  );
  assert.strictEqual(
    index.resolve('Drew Estate', 'Herrera Esteli Toro Especial'),
    'Herrera Esteli'
  );
});

test('a title only promotes a marque inside its own house', () => {
  const index = m.createBrandIndex([]);
  // A different house's title must not be promoted, and an unrelated word must
  // not match a marque.
  assert.strictEqual(index.resolve('Oliva', 'Oliva Serie V Melanio'), 'Oliva');
  assert.strictEqual(
    index.resolve('Rocky Patel', 'Rocky Patel Java something else'),
    'Rocky Patel'
  );
  // Word-bounded: "Java" must not match inside another word.
  assert.strictEqual(index.resolve('Drew Estate', 'Drew Estate Javana something'), 'Drew Estate');
});

test('title promotion also fixes the Liga Privada bucket the site mislabels', () => {
  // 360 Undercrown rows are tagged Liga Privada by the site. The title wins, so
  // Liga Privada keeps its own 80 SKUs and Undercrown becomes filterable.
  const index = m.createBrandIndex([
    { name: 'Drew Estate', slug: 'drew-estate' },
    { name: 'Liga Privada', slug: 'liga-privada' },
  ]);
  assert.strictEqual(
    index.resolve('Liga Privada', 'Drew Estate Undercrown Maduro Gran Toro'),
    'Undercrown'
  );
  assert.strictEqual(index.resolve('Liga Privada', 'Liga Privada No. 9 Robusto'), 'Liga Privada');
  // A title with no house name at all still resolves through the marque list.
  assert.strictEqual(index.resolveTitle('Drew Estate Undercrown Shade Robusto'), 'Undercrown');
});

test('a title names the brand when no source supplied one', () => {
  const index = m.createBrandIndex([
    { name: 'Rocky Patel', slug: 'rocky-patel' },
    { name: 'Nub', slug: 'nub' },
    { name: 'CAO', slug: 'cao' },
    { name: 'AVO', slug: 'avo' },
  ]);
  // Short marcas were skipped by an earlier version's 4-character floor.
  assert.strictEqual(index.resolveTitle('CAO Brazilia Gol 5pk'), 'CAO');
  assert.strictEqual(index.resolveTitle('Nub Connecticut 460'), 'Nub');
  assert.strictEqual(index.resolveTitle('AVO Syncro Nicaragua Toro'), 'AVO');
  // Longest match wins, and matching is word-bounded.
  assert.strictEqual(index.resolveTitle('Rocky Patel Vintage 1990 Robusto'), 'Rocky Patel');
  assert.strictEqual(index.resolveTitle('Some Unbranded Product 5pk'), '');
  assert.strictEqual(index.resolveTitle(''), '');
});

test('a title-only brand includes marcas that fold into a house', () => {
  // Fold sources are deliberately absent from the Brand tab, but the title
  // fallback still has to name the house they belong to.
  const index = m.createBrandIndex(fixtureJson('brand-directory.json'));
  assert.strictEqual(index.resolveTitle('Acid Kuba Kuba Robusto'), 'Drew Estate');
  assert.strictEqual(index.resolveTitle('Charter Oak Maduro Toro'), 'Foundation Cigar Co.');
  assert.strictEqual(index.resolveTitle('Deadwood Tobacco Sweet Jane'), 'Drew Estate');
  assert.strictEqual(index.resolveTitle('601 Blue Label Robusto'), 'Espinosa');
});

test('a mixed pack lists every house it names, but not its own parent', () => {
  const index = m.createBrandIndex([
    { name: 'Nub', slug: 'nub' },
    { name: 'Cain', slug: 'cain' },
    { name: 'Drew Estate', slug: 'drew-estate' },
  ]);
  assert.deepStrictEqual(index.brandsInTitle('Nub & Cain 16-Cigar Sampler', 'Nub').sort(), [
    'Cain',
  ]);
  // The marque's own house is not a second entry, or hiding the marque could
  // never hide anything.
  assert.deepStrictEqual(
    index.brandsInTitle('Drew Estate Undercrown Shade Toro', 'Undercrown'),
    []
  );
});

test('a label that belongs to a parent house does not list that house as a bundle', () => {
  // JFR stays its own Brand entry but belongs to Aganorsa Leaf. Its rows name
  // the parent in the title, and counting that as a second house would make JFR
  // impossible to hide.
  const index = m.createBrandIndex([
    { name: 'Espinosa', slug: 'espinosa' },
    { name: 'Drew Estate', slug: 'drew-estate' },
    { name: 'Liga Privada', slug: 'liga-privada' },
    { name: 'Aganorsa Leaf', slug: 'aganorsa-leaf' },
    { name: 'JFR', slug: 'jfr' },
  ]);
  const row = 'Aganorsa Leaf JFR Lunatic Habano Robusto';
  assert.strictEqual(index.resolve('JFR', row), 'JFR');
  assert.deepStrictEqual(index.brandsInTitle(row, 'JFR'), []);
  // A genuine second house still registers.
  assert.deepStrictEqual(index.brandsInTitle('JFR & Espinosa 10-Cigar', 'JFR'), ['Espinosa']);
});

test('a sampler does not carry the houses it contains', () => {
  // A sampler is packaging. If its title listed its contents as brands, a
  // bundle would escape every brand hide, and hiding the brand whose sampler
  // it is would stop working.
  const index = m.createBrandIndex([
    { name: 'Drew Estate', slug: 'drew-estate' },
    { name: 'Oliva', slug: 'oliva' },
  ]);
  const sampled = index.resolve('Cigar Sampler', 'Drew Estate Mucho Duos 10-Cigar Smash Pack');
  assert.strictEqual(sampled, 'Cigar Samplers');
  assert.deepStrictEqual(
    index.brandsInTitle('Drew Estate Mucho Duos 10-Cigar Smash Pack', sampled),
    []
  );
});

test('a line the directory publishes without rows of its own folds into its house', () => {
  // Clasico, San Lotano, Napoleon and friends exist as directory entries but
  // never as a brand string; every occurrence is the line word inside another
  // house's title. Left alone they would be Brand-tab rows that filter nothing.
  const index = m.createBrandIndex([
    { name: 'Joya de Nicaragua', slug: 'joya-de-nicaragua' },
    { name: 'Clasico', slug: 'clasico' },
    { name: 'AJ Fernandez', slug: 'aj-fernandez' },
    { name: 'San Lotano', slug: 'san-lotano' },
    { name: 'Montesino', slug: 'montesino' },
    { name: 'Napoleon', slug: 'napoleon' },
  ]);
  assert.strictEqual(index.resolve('Clasico'), 'Joya de Nicaragua');
  assert.strictEqual(index.resolve('San Lotano'), 'AJ Fernandez');
  assert.strictEqual(index.resolve('Napoleon'), 'Montesino');
  assert.deepStrictEqual(
    index.brandsInTitle('Joya de Nicaragua Clasico Robusto', 'Joya de Nicaragua'),
    []
  );
});

test('names() returns canonical labels only, with no duplicates', () => {
  const directory = fixtureJson('brand-directory.json');
  const index = m.createBrandIndex(directory);
  const names = index.names();
  // One label per house: "and" and "&" are the same house, so they must not
  // both appear even though their brand keys differ.
  const keys = names.map(name => m.houseKey(name));
  assert.strictEqual(new Set(keys).size, keys.length, 'canonical names are unique per house');
  // A fold source must never appear as its own label.
  for (const from of Object.keys(m.BRAND_FOLD)) {
    const asLabel = names.some(name => m.houseKey(name) === m.houseKey(from));
    assert.strictEqual(asLabel, false, 'fold source is not a label: ' + from);
  }
});

test('a dropped period inside an initialism is the same house', () => {
  // The site emits "E.P. Carrillo" and "EP Carrillo", and "JC Newman" for
  // "J.C. Newman". Dropping a period merges two words into one, so the house
  // comparator has to treat both spellings as one house or the Brand tab lists
  // the same house twice.
  assert.strictEqual(m.houseKey('E.P. Carrillo'), m.houseKey('EP Carrillo'));
  assert.strictEqual(m.houseKey('E.P.Carrillo'), m.houseKey('EP Carrillo'));
  assert.strictEqual(m.houseKey('J.C. Newman'), m.houseKey('JC Newman'));
  assert.strictEqual(m.houseKey('B.G. Meyer'), m.houseKey('BG Meyer'));
  // ...while a longer real word is not swallowed by the letter run.
  assert.notStrictEqual(m.houseKey('E.P. Carrillo'), m.houseKey('E.P. Carrillos'));

  const index = m.createBrandIndex([{ name: 'E.P.Carrillo', slug: 'e-p-carrillo' }]);
  assert.strictEqual(index.resolve('EP Carrillo'), 'E.P. Carrillo');
  assert.strictEqual(index.resolve('E.P. Carrillo'), 'E.P. Carrillo');
  assert.strictEqual(index.resolve('EPCarrillo'), 'E.P. Carrillo');
});

test('no two directory entries collapse to one house', () => {
  // If two directory labels share a house key, the Brand tab would show two
  // filters for one house, which is the defect this work exists to remove.
  // This reads the raw directory, not names(): names() already dedupes, so a
  // test over it could not fail.
  const directory = fixtureJson('brand-directory.json');
  const seen = new Map();
  const dupes = [];
  for (const entry of directory) {
    const key = m.houseKey(entry.name);
    if (seen.has(key)) dupes.push(seen.get(key) + ' / ' + entry.name);
    else seen.set(key, entry.name);
  }
  assert.deepStrictEqual(dupes, []);
});

test('each house has exactly one declared display name', () => {
  // The index looks a display name up by house, so two entries for one house
  // would make the label depend on object order.
  const byHouse = new Map();
  const conflicts = [];
  for (const [key, name] of Object.entries(m.BRAND_CANONICAL)) {
    const house = m.houseKey(key);
    if (byHouse.has(house) && byHouse.get(house) !== name) {
      conflicts.push(house + ': ' + byHouse.get(house) + ' / ' + name);
    }
    byHouse.set(house, name);
  }
  assert.deepStrictEqual(conflicts, []);
});

// --- the shipped contract ---------------------------------------------------

test('every raw brand string the site emits resolves to its promised label', () => {
  // The fixture is every spelling the price log has ever recorded, with the
  // title that carried it, so this is the regression gate for a new spelling:
  // an unmapped one fails here rather than silently adding a Brand-tab entry.
  const fixtureCases = fixtureJson('brand-cases.json');
  const cases = fixtureCases.cases;
  assert.ok(cases.length > 100, 'brand cases are present: ' + cases.length);

  const index = m.createBrandIndex(fixtureJson('brand-directory.json'));
  const broken = [];
  for (const item of cases) {
    const actual = item.raw ? index.resolve(item.raw, item.title) : index.resolveTitle(item.title);
    const label = actual || 'Unknown';
    if (label !== item.expect) {
      broken.push(
        JSON.stringify(item.raw) +
          ' / ' +
          JSON.stringify(item.title) +
          ' -> ' +
          label +
          ' (expected ' +
          item.expect +
          ')'
      );
    }
  }
  assert.deepStrictEqual(broken, []);
});

test('the anti-merge list stays separate brands', () => {
  // Houses that look similar on a string comparison but must never fold. The
  // first pair is one letter apart and is the highest false-merge risk here.
  const fixtureCases = fixtureJson('brand-cases.json');
  const index = m.createBrandIndex(fixtureJson('brand-directory.json'));
  const labels = new Set(index.names().map(name => m.houseKey(name)));
  const missing = fixtureCases._antiMerge.filter(name => !labels.has(m.houseKey(name)));
  assert.deepStrictEqual(missing, []);
});

test('Black Swan stays a series, not a house', () => {
  // A CigarPage-exclusive series blended by at least five factories (Oliva,
  // Joya, E.P. Carrillo, Rocky Patel, El Titan). Any single-parent fold would
  // be wrong, so it must survive as its own label.
  const index = m.createBrandIndex(fixtureJson('brand-directory.json'));
  assert.strictEqual(index.resolve('Black Swan', 'OLIVA Black Swan Deluxe Tubos'), 'Black Swan');
  assert.strictEqual(
    index.resolve('Black Swan', 'JOYA DE NICARAGUA Black Swan Toro'),
    'Black Swan'
  );
});

// --- tiers ------------------------------------------------------------------

test('parseTierFromTitle reads the two tier shapes the feed uses', () => {
  assert.deepStrictEqual(
    m.parseTierFromTitle('54+ ring bulk fivers only: price drops to $19.99 on 4+'),
    { kind: 'fixed', minQty: 4, unitPrice: 19.99, evidence: '$19.99 on 4+' }
  );
  assert.deepStrictEqual(
    m.parseTierFromTitle('Bite-sized 5-Pack edition: Padilla buy-more-save-more: $15 each on 5+'),
    { kind: 'fixed', minQty: 5, unitPrice: 15, evidence: '$15 each on 5+' }
  );
});

test('parseTierFromTitle returns null for flat and range headlines', () => {
  // Eight of the ten live groups state no tier at all.
  assert.strictEqual(m.parseTierFromTitle('$3 and under: handmade premiums, top brands.'), null);
  assert.strictEqual(m.parseTierFromTitle('Crime in progress: Romeo 1875 boxes from $59'), null);
  assert.strictEqual(
    m.parseTierFromTitle("Centurian, Beauty, and Beast, Oh My! Gurkha Mazo's from $65"),
    null
  );
  assert.strictEqual(m.parseTierFromTitle(''), null);
});

test('tierUnitPrice only applies at or above the threshold', () => {
  const tier = { kind: 'fixed', minQty: 4, unitPrice: 19.99 };
  assert.strictEqual(m.tierUnitPrice(tier, 25, 3), null);
  assert.strictEqual(m.tierUnitPrice(tier, 25, 4), 19.99);
  assert.strictEqual(m.tierUnitPrice(null, 25, 4), null);

  const percent = { kind: 'percent', minQty: 10, percentOff: 10 };
  assert.strictEqual(m.tierUnitPrice(percent, 20, 10), 18);
  assert.strictEqual(m.tierUnitPrice(percent, 20, 9), null);
});

test('perStickPrice refuses an unknown pack size', () => {
  assert.strictEqual(m.perStickPrice(45, 10), 4.5);
  assert.strictEqual(m.perStickPrice(45, 0), null);
  assert.ok(Number.isNaN(m.perStickPrice(NaN, 10)) === false);
  assert.strictEqual(m.perStickPrice(NaN, 10), null);
});

// --- variants and hits ------------------------------------------------------

test('parseVariants decodes the escaped payload and strips sku prefixes', () => {
  const hit = fixtureJson('searchspring-hit.json');
  const variants = m.parseVariants(hit.ss_variants);
  assert.ok(variants.length > 0, 'fixture carries variants');
  for (const variant of variants) {
    assert.ok(!variant.sku.startsWith('_'), 'sku is normalised: ' + variant.sku);
    assert.ok(variant.productId, 'variant keeps its parent id');
  }
});

test('parseVariants survives a malformed payload', () => {
  assert.deepStrictEqual(m.parseVariants('not json'), []);
  assert.deepStrictEqual(m.parseVariants('{"not":"an array"}'), []);
  assert.deepStrictEqual(m.parseVariants(''), []);
  assert.deepStrictEqual(m.parseVariants(null), []);
});

test('parseSearchSpringHit normalises a real hit', () => {
  const hit = fixtureJson('searchspring-hit.json');
  const parsed = m.parseSearchSpringHit(hit);
  assert.strictEqual(parsed.productId, String(hit.uid));
  assert.ok(parsed.brand, 'brand present');
  assert.ok(parsed.name, 'name present');
  assert.strictEqual(typeof parsed.inStock, 'boolean');
  assert.ok(Array.isArray(parsed.categories));
});

test('parseSearchSpringHit refuses a null hit', () => {
  assert.strictEqual(m.parseSearchSpringHit(null), null);
});

// --- enrichment index -------------------------------------------------------

test('index joins a pack sku to its parent brand', () => {
  const hit = fixtureJson('searchspring-hit.json');
  const index = m.createEnrichmentIndex();
  index.addHit(hit);

  const variant = index.resolve({ brand: null, sku: null, productId: String(hit.uid) });
  assert.strictEqual(variant.source, 'uid');
  assert.ok(variant.brand);

  // A pack sku from the same product resolves through the variant table.
  const parent = index.resolve({ brand: null, sku: String(hit.sku), productId: null });
  assert.strictEqual(parent.source, 'product');
  assert.strictEqual(parent.brand, variant.brand);
});

test('a local single resolves to its catalogue stick', () => {
  const index = m.createEnrichmentIndex();
  const add = (productId, name, brand, sku, variantSku) =>
    index.addHit({
      productId,
      sku,
      name,
      brand,
      categories: [],
      variants: [{ sku: variantSku, optionLabel: name }],
    });
  add('uid-oln', 'Oliva Serie V Melanio', 'Oliva', 'KS-OLN', 'K5-OLN5052');
  add('uid-tbn', 'The Brand', 'The Brand', 'KS-TBN', 'KB-TBN6560-BP');
  add(
    'uid-ecw',
    'Esteban Carreras Mr. Brownstone Maduro',
    'Esteban Carreras',
    'KS-ECW-M',
    'K5-ECW6060-M'
  );
  add(
    'uid-ecw-nat',
    'Esteban Carreras Mr. Brownstone Natural',
    'Esteban Carreras',
    'KS-ECW',
    'K5-ECW6060'
  );
  add('uid-acl', 'Ashton Classic', 'Ashton', 'KS-ACL', 'K5-ACL6056');

  // K1- prefix and the trailing -5-B singles suffix, same code+size as K5-.
  const oln = index.resolve({ brand: null, sku: 'K1-OLN5052-5-B', productId: null });
  assert.strictEqual(oln.source, 'variant');
  assert.strictEqual(oln.brand, 'Oliva');
  assert.strictEqual(index.productNameForSku('K1-OLN5052-5-B'), 'Oliva Serie V Melanio');

  // The KB- prefix variant of the same alias.
  const tbn = index.resolve({ brand: null, sku: 'K1-TBN6560-BP-5-B', productId: null });
  assert.strictEqual(tbn.brand, 'The Brand');
  assert.strictEqual(index.productNameForSku('K1-TBN6560-BP-5-B'), 'The Brand');

  // The -M tail is meaningful: the Maduro single must not land on Natural.
  const ecw = index.resolve({ brand: null, sku: 'K1-ECW6060-M-5-B', productId: null });
  assert.strictEqual(ecw.productId, 'uid-ecw');
  assert.strictEqual(
    index.productNameForSku('K1-ECW6060-M-5-B'),
    'Esteban Carreras Mr. Brownstone Maduro'
  );

  // The KX- 10-pack prefix aliases the same way.
  const acl = index.resolve({ brand: null, sku: 'KX-ACL6056', productId: null });
  assert.strictEqual(acl.source, 'variant');
  assert.strictEqual(acl.brand, 'Ashton');
  assert.strictEqual(index.productNameForSku('KX-ACL6056'), 'Ashton Classic');

  // A single with no catalogue stick stays unresolved, never guessed.
  const missing = index.resolve({ brand: null, sku: 'K1-MGS5050', productId: null });
  assert.strictEqual(missing.source, 'unresolved');
  assert.strictEqual(missing.brand, null);
  assert.strictEqual(index.productNameForSku('K1-MGS5050'), '');
});

test('index prefers the page brand and never guesses an unknown', () => {
  const index = m.createEnrichmentIndex();
  const fromDom = index.resolve({ brand: 'Oliva', sku: 'KS-OLN', productId: '1' });
  assert.strictEqual(fromDom.source, 'dom');
  assert.strictEqual(fromDom.brand, 'Oliva');

  const missing = index.resolve({ brand: null, sku: 'NOPE-1', productId: null });
  assert.strictEqual(missing.source, 'unresolved');
  assert.strictEqual(missing.brand, null);
  assert.deepStrictEqual(index.unresolved, ['sku:NOPE-1']);
});

test('index reports completeness only when told', () => {
  const index = m.createEnrichmentIndex();
  index.markStarted(2537);
  assert.strictEqual(index.complete, false);
  index.markComplete();
  assert.strictEqual(index.complete, true);
  assert.strictEqual(index.expected, 2537);
});

test('a shared sku uses the row title to choose its parent line', () => {
  const index = m.createEnrichmentIndex();
  const add = (productId, name, sku) =>
    index.addHit({
      productId,
      sku,
      name,
      brand: 'Oliva',
      categories: [],
      variants: [{ sku, optionLabel: name }],
    });
  add('uid-flor', 'Flor de Oliva', 'KB-OLE5060');
  add('uid-gigante', 'Flor de Oliva Gigante', 'KB-OLE5060');

  assert.strictEqual(
    index.productNameForSku('KB-OLE5060', 'Flor de Oliva Gigante 860 [mazo/8]'),
    'Flor de Oliva Gigante'
  );
  assert.strictEqual(
    index.productNameForSku('KB-OLE5060', 'Flor de Oliva Corojo Robusto 5pk'),
    'Flor de Oliva'
  );
  assert.strictEqual(index.productNameForSku('KB-OLE5060'), '', 'no arbitrary parent');
});

// --- cart arithmetic --------------------------------------------------------

test('findCartLine matches on normalised sku before product id', () => {
  const cart = {
    lineItems: {
      physicalItems: [
        { sku: '_KB-CAB5056-20-B', productId: 1031134, name: 'CAO Brazilia' },
        { sku: 'K5-OTHER', productId: 999, name: 'Other' },
      ],
    },
  };
  assert.strictEqual(m.findCartLine(cart, 'KB-CAB5056-20-B', null).productId, 1031134);
  assert.strictEqual(m.findCartLine(cart, '', 999).name, 'Other');
  assert.strictEqual(m.findCartLine(cart, 'absent', null), null);
  assert.strictEqual(m.findCartLine(null, 'x', 1), null);
});

test('findCartLine normalises the sale sku before falling back to product id', () => {
  const cart = {
    lineItems: {
      physicalItems: [
        { sku: 'K5-RP0555-20', productId: 123, name: '20 pack' },
        { sku: 'K5-RP0555-5', productId: 123, name: '5 pack' },
      ],
    },
  };
  assert.strictEqual(m.findCartLine(cart, 'K5-RP0555-20-QARR', 123).name, '20 pack');
  assert.strictEqual(m.findCartLine(cart, '  K5-RP0555-5 ', 123).name, '5 pack');
  // A product id is not a pack id. When the requested pack is absent, do not
  // return a different pack that happens to share the product.
  assert.strictEqual(m.findCartLine(cart, 'K5-RP0555-30-QARR', 123), null);
});

test('cartProbeIsTrustworthy rejects a probe that added nothing', () => {
  const one = { lineItems: { physicalItems: [{ sku: 'a' }] } };
  const two = { lineItems: { physicalItems: [{ sku: 'a' }, { sku: 'b' }] } };
  assert.strictEqual(m.cartProbeIsTrustworthy(one, two), true);
  assert.strictEqual(m.cartProbeIsTrustworthy(one, one), false);
  assert.strictEqual(m.cartProbeIsTrustworthy(null, one), true);
});

// --- deal groups ------------------------------------------------------------

test('parseDealGroup keeps the facts the panel filters on', () => {
  const group = m.parseDealGroup({
    groupName: 'welcome-to-value-town',
    groupTitle: '$3 and under: handmade premiums, top brands.',
    layout: 'deal-list.html',
    isMarketingDeal: false,
    deal: { status: 'Active', startDate: 'a', endDate: 'b' },
    bcCategoryId: 6510,
    description: '<p>Man. It&rsquo;s <strong>hard</strong>.</p>',
    products: [{ id: 1, sku: 'KS-A', price: '25.00', productSortOrder: 2 }],
  });
  assert.strictEqual(group.groupName, 'welcome-to-value-town');
  assert.strictEqual(group.layout, 'deal-list.html');
  assert.strictEqual(group.bcCategoryId, '6510');
  assert.strictEqual(group.products.length, 1);
  assert.strictEqual(group.products[0].price, 25);
  assert.ok(!/[<>]/.test(group.description), 'description is plain text');
});

test('parseDealGroup refuses a null entry', () => {
  assert.strictEqual(m.parseDealGroup(null), null);
});

// --- alphabetize order ------------------------------------------------------

test('products sort by brand, then by name', () => {
  const rows = [
    { brand: 'Oliva', name: 'Serie V' },
    { brand: 'Alec Bradley', name: 'Prensado' },
    { brand: 'Oliva', name: 'Connecticut' },
    { brand: 'CAO', name: 'Brazilia' },
  ];
  rows.sort(m.compareProductEntries);
  assert.deepStrictEqual(
    rows.map(r => r.brand + '/' + r.name),
    ['Alec Bradley/Prensado', 'CAO/Brazilia', 'Oliva/Connecticut', 'Oliva/Serie V']
  );
});

test('sorting ignores case and compares numbers numerically', () => {
  const rows = [
    { brand: 'oliva', name: 'Flight #10' },
    { brand: 'CAO', name: 'Flight #2' },
    { brand: 'Oliva', name: 'Flight #1' },
  ];
  rows.sort(m.compareProductEntries);
  assert.deepStrictEqual(
    rows.map(r => r.brand + '/' + r.name),
    ['CAO/Flight #2', 'Oliva/Flight #1', 'oliva/Flight #10']
  );
});

test('the canonical brand decides order, so folded sub-brands stay with their house', () => {
  // ACID resolves to Drew Estate, so it must sort among the D's rather than the A's.
  const index = m.createBrandIndex([{ name: 'Drew Estate', slug: 'drew-estate' }]);
  const rows = [
    { brand: index.resolve('Acid'), name: 'Liquid' },
    { brand: index.resolve('Camacho'), name: 'Toro' },
    { brand: index.resolve('Drew Estate'), name: 'Chateau Real' },
  ];
  rows.sort(m.compareProductEntries);
  assert.deepStrictEqual(
    rows.map(r => r.brand),
    ['Camacho', 'Drew Estate', 'Drew Estate']
  );
  assert.deepStrictEqual(
    rows.map(r => r.name),
    ['Toro', 'Chateau Real', 'Liquid']
  );
});

test('unresolved products sort last instead of under U', () => {
  const rows = [
    { brand: 'Unknown', name: 'Mystery Pack' },
    { brand: 'Zino', name: 'Platinum' },
    { brand: 'Alec Bradley', name: 'Prensado' },
  ];
  rows.sort(m.compareProductEntries);
  assert.deepStrictEqual(
    rows.map(r => r.brand),
    ['Alec Bradley', 'Zino', 'Unknown']
  );
});

// --- line names ------------------------------------------------------------

test('the line is the name before its size qualifier', () => {
  assert.strictEqual(m.lineNameFor('Montecristo No. 3 (5.5"x44) - 5 Cigars'), 'Montecristo');
  assert.strictEqual(m.lineNameFor('Montecristo Robusto'), 'Montecristo');
  assert.strictEqual(m.lineNameFor('Oliva Serie V Melanio Figurado'), 'Oliva Serie V Melanio');
  assert.strictEqual(
    m.lineNameFor('Drew Estate Chateau Real Maduro Toro [mazo/25]'),
    'Drew Estate Chateau Real Maduro'
  );
  assert.strictEqual(m.lineNameFor('Nub Connecticut 460'), 'Nub Connecticut');
});

test('a series word named Especial is not a size qualifier', () => {
  assert.strictEqual(
    m.lineNameFor('Jaime Garcia Reserva Especial Robusto 5pk'),
    'Jaime Garcia Reserva Especial'
  );
  assert.strictEqual(m.lineNameFor('Drew Estate Tabak Especial Dulce Cafecita'), '');
  assert.strictEqual(
    m.lineNameFor('La Flor Dominicana Reserve Especial Robusto 5pk'),
    'La Flor Dominicana Reserve Especial'
  );
});

test('a line purge is exact: the same house under another line survives', () => {
  // The requirement, stated directly: hiding the line of "Montecristo No. 3"
  // hides "Montecristo Robusto" but not the AJ Fernandez collaboration.
  const blocked = m.lineKey(m.lineNameFor('Montecristo No. 3 (5.5"x44) - 5 Cigars'));
  assert.strictEqual(m.lineKey(m.lineNameFor('Montecristo Robusto')), blocked);
  assert.notStrictEqual(
    m.lineKey(m.lineNameFor('Montecristo Nicaragua by AJ Fernandez Robusto')),
    blocked
  );

  // The same split on the live page: the White line must not be folded into the
  // plain Montecristo line. Its vitola is "Rothchilde", a spelled variant.
  assert.strictEqual(
    m.lineNameFor('Montecristo White Rothchilde (5"x52) - 20 Cigars'),
    'Montecristo White'
  );
  assert.notStrictEqual(
    m.lineKey(m.lineNameFor('Montecristo White Rothchilde (5"x52) - 20 Cigars')),
    blocked
  );
});

test('a name with no size qualifier yields no line', () => {
  // A guess here would hide products the user never pointed at.
  assert.strictEqual(m.lineNameFor('La Aurora 20-Cigar Mystery Flight II'), '');
  assert.strictEqual(m.lineNameFor('Hammersmith Work Horse Quad-Flame Torch Lighter- Black'), '');
  assert.strictEqual(m.lineNameFor('JCN Brick House Mighty Mighty nat. 5pk'), '');
  assert.strictEqual(m.lineNameFor(''), '');
  assert.strictEqual(m.lineNameFor(null), '');
});

test('packaging and dimensions are stripped before the line is read', () => {
  assert.strictEqual(
    m.stripNameDecorations('Graycliff Maduro Robusto (5.5"x52) - 20 Cigars'),
    'Graycliff Maduro Robusto'
  );
  assert.strictEqual(m.stripNameDecorations('CAO Brazilia Gol! 5pk'), 'CAO Brazilia Gol!');
  assert.strictEqual(m.stripNameDecorations('Oliva Serie V 5 x 50'), 'Oliva Serie V');
});

test('fractional sizes and hyphenated pack counts are stripped whole', () => {
  assert.strictEqual(
    m.stripNameDecorations('Nicaraguan Overruns 5 1/2x54 Robusto'),
    'Nicaraguan Overruns Robusto'
  );
  assert.strictEqual(
    m.stripNameDecorations('Nicaraguan Overruns 5-1/2x54 Robusto'),
    'Nicaraguan Overruns Robusto'
  );
  assert.strictEqual(m.lineNameFor('Nicaraguan Overruns 5 1/2x54 Robusto'), 'Nicaraguan Overruns');
  assert.strictEqual(m.stripNameDecorations('CAO Brazilia Gol 5-Pack'), 'CAO Brazilia Gol');
  assert.strictEqual(
    m.stripNameDecorations('Rocky Patel The Edge 12-Cigar Fresh Packs'),
    'Rocky Patel The Edge'
  );
});

test('a shape word is not mistaken for packaging', () => {
  // "Box-Pressed" describes the cigar; only a pack quantity makes a box a pack.
  assert.strictEqual(
    m.stripNameDecorations('Graycliff Nicaragua Maduro Box-Pressed Robusto'),
    'Graycliff Nicaragua Maduro Box-Pressed Robusto'
  );
});

test('a four-digit year stays part of the line', () => {
  // "Vintage 1990" is the line, not a size; three-digit codes like 660 are sizes.
  assert.strictEqual(m.lineNameFor('Rocky Patel Vintage 1990 Fifty-Five 5pk'), '');
  assert.strictEqual(
    m.lineNameFor('Factory Direct San Andres Oscuro 660 [WHEEL/30]'),
    'Factory Direct San Andres Oscuro'
  );
});

test('lines that begin with a vitola word are still readable', () => {
  // "Gran" and "Double" are vitola modifiers, not vitolas. Treating them as
  // standalone sizes made the whole line unreadable, so a house whose name
  // begins with one could never have its line purged.
  assert.strictEqual(m.lineNameFor('Gran Habano Corojo No. 5 Robusto'), 'Gran Habano Corojo');
  assert.strictEqual(
    m.lineNameFor('Gran Habano Connecticut Rothschild'),
    'Gran Habano Connecticut'
  );
  assert.strictEqual(m.lineNameFor('Camacho Double Corona'), 'Camacho');
  assert.strictEqual(m.lineNameFor('Oliva Short Robusto'), 'Oliva');
});

test('a padded SKU still loses its sale suffix', () => {
  // The suffix strip ran before the trim, so trailing whitespace hid the suffix.
  assert.strictEqual(m.normalizeSku('  K5-RP0555-QARR  '), 'K5-RP0555');
  assert.strictEqual(m.normalizeSku('\t_K5-RP0555-QARR\n'), 'K5-RP0555');
});

// --- SKU notations ---------------------------------------------------------

test('SKUs compare equal across the notations the site uses', () => {
  // A deal row carries a -QARR suffix the catalog's variant SKUs do not, and
  // variant data adds leading underscores. Comparing raw strings filed 25 sale
  // rows under "Unknown" on pages like /cp-swanky-soiree-redux.
  assert.strictEqual(m.normalizeSku('K5-RP0555-QARR'), 'K5-RP0555');
  assert.strictEqual(m.normalizeSku('_K5-RP0555'), 'K5-RP0555');
  assert.strictEqual(m.normalizeSku('___KB-CAB5056-20-B'), 'KB-CAB5056-20-B');
  assert.strictEqual(m.normalizeSku('  K5-CAB5056  '), 'K5-CAB5056');
  assert.strictEqual(m.normalizeSku('k5-rp0555-qarr'), 'k5-rp0555');
  assert.strictEqual(m.normalizeSku(null), '');
});

test('a -QARR deal sku resolves to its catalog brand', () => {
  const index = m.createEnrichmentIndex();
  index.addHit({
    uid: '1030524',
    sku: 'KS-RP',
    name: 'Rocky Patel Vintage 1990',
    brand: 'Rocky Patel',
    ss_variants: JSON.stringify([
      {
        mappings: { core: { uid: 1030524, sku: '_K5-RP0555', price: 25, msrp: 50 } },
        attributes: { quantity: 5, available: true },
        options: { Child: { value: 'Rocky Patel Vintage 1990 5pk', optionValue: 1, optionId: 2 } },
      },
    ]),
  });
  const resolved = index.resolve({ brand: null, sku: 'K5-RP0555-QARR', productId: null });
  assert.strictEqual(resolved.brand, 'Rocky Patel');
  assert.strictEqual(resolved.source, 'variant');
});

test('houses the directory and catalog spell differently fold into one entry', () => {
  const index = m.createBrandIndex([
    { name: 'West Tampa Cigar Co.', slug: 'west-tampa-cigar-co' },
    { name: 'OZ Family Cigars', slug: 'oz-family-cigars' },
  ]);
  // The catalog tags products "west tampa tobacco co." and "ozgener family cigars".
  // The house's own name wins over the directory's, because the directory calls
  // it "Cigar Co." while every product is tagged "Tobacco Co.".
  assert.strictEqual(index.resolve('west tampa tobacco co.'), 'West Tampa Tobacco Co.');
  assert.strictEqual(index.resolve('West Tampa Cigar Co.'), 'West Tampa Tobacco Co.');
  assert.strictEqual(index.resolve('ozgener family cigars'), 'OZ Family Cigars');
  assert.strictEqual(index.resolve('OZ Family Cigars'), 'OZ Family Cigars');
});

// --- the real brand directory ----------------------------------------------

test('every brand the storefront publishes resolves to itself or its declared house', () => {
  // Captured from /brands.html by tests/site/probe.cjs. A directory spelling must
  // round-trip, unless the fold table deliberately sends it to another house
  // (ACID into Drew Estate, TTT Trinidad into Trinidad). Anything else means the
  // Brand tab would invent a duplicate entry.
  const directory = fixtureJson('brand-directory.json');
  assert.ok(directory.length > 300, 'directory fixture is present: ' + directory.length);

  const index = m.createBrandIndex(directory);
  const broken = [];
  for (const entry of directory) {
    const resolved = index.resolve(entry.name);
    if (resolved === entry.name) continue;
    const declared =
      m.BRAND_FOLD[m.brandKey(entry.name)] || m.BRAND_CANONICAL[m.brandKey(entry.name)];
    if (!declared) {
      broken.push(entry.name + ' -> ' + resolved + ' (undeclared fold)');
      continue;
    }
    const expected = m.BRAND_CANONICAL[m.brandKey(declared)] || index.resolve(declared) || declared;
    if (resolved !== expected)
      broken.push(entry.name + ' -> ' + resolved + ' (expected ' + expected + ')');
  }
  assert.deepStrictEqual(broken, []);
});

test('every fold lands on a house the resolver already returns', () => {
  // A fold declared to a name that nothing else resolves to would create a
  // label with no rows. This is the defect that produced the bare "Foundation"
  // and "PDR" entries in an earlier version.
  const directory = fixtureJson('brand-directory.json');
  const index = m.createBrandIndex(directory);
  const canonical = new Set(index.names().map(name => m.houseKey(name)));
  const orphans = Object.entries(m.BRAND_FOLD)
    .filter(([, to]) => !canonical.has(m.houseKey(to)))
    .map(([from, to]) => from + ' -> ' + to);
  assert.deepStrictEqual(orphans, []);

  // And no fold may point at itself or form a cycle.
  const looping = [];
  for (const from of Object.keys(m.BRAND_FOLD)) {
    const seen = new Set();
    let current = m.houseKey(from);
    while (m.BRAND_FOLD[current]) {
      if (seen.has(current)) {
        looping.push(from);
        break;
      }
      seen.add(current);
      current = m.houseKey(m.BRAND_FOLD[current]);
    }
  }
  assert.deepStrictEqual(looping, []);
});

test('every directory brand keeps readable casing through the resolver', () => {
  const directory = fixtureJson('brand-directory.json');
  const index = m.createBrandIndex(directory);
  const shouting = [];
  for (const entry of directory) {
    const resolved = index.resolve(entry.name);
    if (resolved.length > 6 && resolved === resolved.toUpperCase() && /[A-Z]/.test(resolved)) {
      shouting.push(resolved);
    }
  }
  assert.deepStrictEqual(shouting, []);
});
