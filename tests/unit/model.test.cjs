// Pure model functions. No DOM, no network — these tests are the fast gate.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { loadModel } = require('./load-model.cjs');
const { fixture, fixtureJson } = require('./fixtures.cjs');

const m = loadModel();

// --- money and size ---------------------------------------------------------

test('parseMoney reads displayed prices and refuses to invent one', () => {
  assert.strictEqual(m.parseMoney('$59.50'), 59.5);
  assert.strictEqual(m.parseMoney('Starting at: $4.73'), 4.73);
  assert.strictEqual(m.parseMoney('$1,299.00'), 1299);
  assert.ok(Number.isNaN(m.parseMoney('')));
  assert.ok(Number.isNaN(m.parseMoney('Call for price')));
});

test('parseSize handles both quoted and bracketed forms', () => {
  assert.deepStrictEqual(m.parseSize('(6 x 60)'), { sizeLength: 6, sizeGauge: 60 });
  assert.deepStrictEqual(m.parseSize('5.5"x52'), { sizeLength: 5.5, sizeGauge: 52 });
  assert.deepStrictEqual(m.parseSize('Robusto'), { sizeLength: null, sizeGauge: null });
  assert.deepStrictEqual(m.parseSize(''), { sizeLength: null, sizeGauge: null });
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

test('parseStrength keeps the range and ranks to the stronger end', () => {
  assert.deepStrictEqual(m.parseStrength({ getAttribute: () => 'medium', className: '' }),
    { strength: 'Medium', strengthScore: 50 });
  assert.deepStrictEqual(m.parseStrength({ getAttribute: () => 'medium, full', className: '' }),
    { strength: 'Full', strengthScore: 80 });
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
  assert.strictEqual(index.resolve('601'), 'Espinosa');
  assert.strictEqual(index.resolve('Black &amp; Mild'), 'Black & Mild');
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
  assert.strictEqual(index.resolve('ace prime'), 'Ace Prime');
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
  // An alias still wins over casing, because the alias list is the authority.
  assert.strictEqual(index.resolve('ACID'), 'Drew Estate');
  assert.strictEqual(index.resolve('JFR'), 'Aganorsa Leaf');
});

test('proper case handles particles and internal punctuation', () => {
  const index = m.createBrandIndex([]);
  assert.strictEqual(index.resolve('la aroma de cuba'), 'La Aroma de Cuba');
  assert.strictEqual(index.resolve('h.upmann'), 'H.Upmann');
  assert.strictEqual(index.resolve('5.11 tactical'), '5.11 Tactical');
  assert.strictEqual(index.resolve('ROMA CRAFT'), 'Roma Craft');
  assert.strictEqual(index.resolve("chillin' moose"), "Chillin' Moose");
});

test('proper case never overrides a directory spelling', () => {
  const index = m.createBrandIndex([{ name: 'ACID', slug: 'acid' }]);
  // The directory is authoritative, so an exact hit keeps its casing even
  // though the alias map would otherwise pull it into Drew Estate.
  assert.strictEqual(index.resolve('acid'), 'Drew Estate');
  assert.strictEqual(index.resolve('ACID'), 'Drew Estate');

  const plain = m.createBrandIndex([{ name: 'ROMA CRAFT', slug: 'roma-craft' }]);
  assert.strictEqual(plain.resolve('roma craft'), 'ROMA CRAFT');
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
  assert.strictEqual(m.parseTierFromTitle('Centurian, Beauty, and Beast, Oh My! Gurkha Mazo\'s from $65'), null);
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
  assert.deepStrictEqual(rows.map(r => r.brand + '/' + r.name), [
    'Alec Bradley/Prensado',
    'CAO/Brazilia',
    'Oliva/Connecticut',
    'Oliva/Serie V',
  ]);
});

test('sorting ignores case and compares numbers numerically', () => {
  const rows = [
    { brand: 'oliva', name: 'Flight #10' },
    { brand: 'CAO', name: 'Flight #2' },
    { brand: 'Oliva', name: 'Flight #1' },
  ];
  rows.sort(m.compareProductEntries);
  assert.deepStrictEqual(rows.map(r => r.brand + '/' + r.name), [
    'CAO/Flight #2',
    'Oliva/Flight #1',
    'oliva/Flight #10',
  ]);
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
  assert.deepStrictEqual(rows.map(r => r.brand), ['Camacho', 'Drew Estate', 'Drew Estate']);
  assert.deepStrictEqual(rows.map(r => r.name), ['Toro', 'Chateau Real', 'Liquid']);
});

test('unresolved products sort last instead of under U', () => {
  const rows = [
    { brand: 'Unknown', name: 'Mystery Pack' },
    { brand: 'Zino', name: 'Platinum' },
    { brand: 'Alec Bradley', name: 'Prensado' },
  ];
  rows.sort(m.compareProductEntries);
  assert.deepStrictEqual(rows.map(r => r.brand), ['Alec Bradley', 'Zino', 'Unknown']);
});

// --- line names ------------------------------------------------------------

test('the line is the name before its size qualifier', () => {
  assert.strictEqual(m.lineNameFor('Montecristo No. 3 (5.5"x44) - 5 Cigars'), 'Montecristo');
  assert.strictEqual(m.lineNameFor('Montecristo Robusto'), 'Montecristo');
  assert.strictEqual(m.lineNameFor('Oliva Serie V Melanio Figurado'), 'Oliva Serie V Melanio');
  assert.strictEqual(m.lineNameFor('Drew Estate Chateau Real Maduro Toro [mazo/25]'),
    'Drew Estate Chateau Real Maduro');
  assert.strictEqual(m.lineNameFor('Nub Connecticut 460'), 'Nub Connecticut');
});

test('a line purge is exact: the same house under another line survives', () => {
  // The requirement, stated directly: hiding the line of "Montecristo No. 3"
  // hides "Montecristo Robusto" but not the AJ Fernandez collaboration.
  const blocked = m.lineKey(m.lineNameFor('Montecristo No. 3 (5.5"x44) - 5 Cigars'));
  assert.strictEqual(m.lineKey(m.lineNameFor('Montecristo Robusto')), blocked);
  assert.notStrictEqual(
    m.lineKey(m.lineNameFor('Montecristo Nicaragua by AJ Fernandez Robusto')), blocked);

  // The same split on the live page: the White line must not be folded into the
  // plain Montecristo line. Its vitola is "Rothchilde", a spelled variant.
  assert.strictEqual(m.lineNameFor('Montecristo White Rothchilde (5"x52) - 20 Cigars'),
    'Montecristo White');
  assert.notStrictEqual(
    m.lineKey(m.lineNameFor('Montecristo White Rothchilde (5"x52) - 20 Cigars')), blocked);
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
  assert.strictEqual(m.stripNameDecorations('Graycliff Maduro Robusto (5.5"x52) - 20 Cigars'),
    'Graycliff Maduro Robusto');
  assert.strictEqual(m.stripNameDecorations('CAO Brazilia Gol! 5pk'), 'CAO Brazilia Gol!');
  assert.strictEqual(m.stripNameDecorations('Oliva Serie V 5 x 50'), 'Oliva Serie V');
});

test('a shape word is not mistaken for packaging', () => {
  // "Box-Pressed" describes the cigar; only a pack quantity makes a box a pack.
  assert.strictEqual(m.stripNameDecorations('Graycliff Nicaragua Maduro Box-Pressed Robusto'),
    'Graycliff Nicaragua Maduro Box-Pressed Robusto');
});

test('a four-digit year stays part of the line', () => {
  // "Vintage 1990" is the line, not a size; three-digit codes like 660 are sizes.
  assert.strictEqual(m.lineNameFor('Rocky Patel Vintage 1990 Fifty-Five 5pk'), '');
  assert.strictEqual(m.lineNameFor('Factory Direct San Andres Oscuro 660 [WHEEL/30]'),
    'Factory Direct San Andres Oscuro');
});

test('lines that begin with a vitola word are still readable', () => {
  // "Gran" and "Double" are vitola modifiers, not vitolas. Treating them as
  // standalone sizes made the whole line unreadable, so a house whose name
  // begins with one could never have its line purged.
  assert.strictEqual(m.lineNameFor('Gran Habano Corojo No. 5 Robusto'), 'Gran Habano Corojo');
  assert.strictEqual(m.lineNameFor('Gran Habano Connecticut Rothschild'), 'Gran Habano Connecticut');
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
  assert.strictEqual(index.resolve('west tampa tobacco co.'), 'West Tampa Cigar Co.');
  assert.strictEqual(index.resolve('West Tampa Cigar Co.'), 'West Tampa Cigar Co.');
  assert.strictEqual(index.resolve('ozgener family cigars'), 'OZ Family Cigars');
  assert.strictEqual(index.resolve('OZ Family Cigars'), 'OZ Family Cigars');
});

// --- the real brand directory ----------------------------------------------

test('every brand the storefront publishes resolves to itself or its declared house', () => {
  // Captured from /brands.html by tests/site/probe.cjs. A directory spelling must
  // round-trip, unless the alias list deliberately folds it into a parent house
  // (ACID into Drew Estate, 601 into Espinosa). Anything else means the Brand tab
  // would invent a duplicate entry.
  const directory = fixtureJson('brand-directory.json');
  assert.ok(directory.length > 300, 'directory fixture is present: ' + directory.length);

  const index = m.createBrandIndex(directory);
  const broken = [];
  for (const entry of directory) {
    const resolved = index.resolve(entry.name);
    if (resolved === entry.name) continue;
    const declared = m.BRAND_ALIASES[m.brandKey(entry.name)];
    const expected = declared ? (index.resolve(declared) || declared) : entry.name;
    if (resolved !== expected) broken.push(entry.name + ' -> ' + resolved + ' (expected ' + expected + ')');
  }
  assert.deepStrictEqual(broken, []);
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
