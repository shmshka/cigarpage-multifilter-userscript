// Brand identity, resolved from the site's own directory instead of a
// hand-maintained name list. CigarPage publishes its brand directory at
// /brands.html and stamps data-product-brand on every product; the only
// remaining job is making those two spellings agree.
//
// Three separate problems live here, and they need separate tables:
//
//   - the site tags one house under several strings (Dunbarton, JC Newman,
//     West Tampa), which is a spelling problem: BRAND_FOLD and BRAND_CANONICAL.
//   - the site tags a product line as if it were the house (Charter Oak,
//     Kristoff Original Maduro), which is a folding decision: BRAND_FOLD.
//   - some marcas exist only inside a product title and carry no brand string
//     at all (Undercrown, Tabak Especial), which needs the title: MARCA_BY_TITLE.

// One comparator for every brand string in the app. The source data mixes
// "Acid", "acid", "ACID" and "Black &amp; Mild", so comparison happens on this
// key and never on the raw value. Apostrophes are deleted rather than
// hyphenated, so "Pirate's Gold" and "Pirates Gold" agree.
function brandKey(value) {
  return String(value == null ? '' : value)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .toLowerCase()
    .replace(/['\u2018\u2019\u201A\u201B"]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Two keys are needed for different jobs.
//
// brandKey answers "are these the same string". houseKey answers "are these the
// same house", which also has to ignore two things the site varies freely:
//
//   - the conjunction: the directory writes "Dunbarton Tobacco and Trust" and
//     the brand writes "Dunbarton Tobacco & Trust".
//   - periods inside an initialism: the site emits both "E.P. Carrillo" and
//     "EP Carrillo", and "JC Newman" for "J.C. Newman". Dropping a period merges
//     two words into one, so the comparison collapses runs of single letters
//     instead: "e p carrillo" and "ep carrillo" both become "ep carrillo".
function houseKey(value) {
  const words = brandKey(value)
    .replace(/\band\b/g, ' ')
    .split(' ')
    .filter(Boolean);

  const joined = [];
  for (const word of words) {
    const previous = joined.length ? joined[joined.length - 1] : '';
    // A single letter joins the run of single letters before it, so "e p" and
    // "ep" compare equal.
    if (word.length === 1 && previous && /^[a-z]+$/.test(previous) && previous.length < 4) {
      joined[joined.length - 1] = previous + word;
      continue;
    }
    joined.push(word);
  }
  return joined.join(' ');
}

// The directory's slug rule, verified against all 391 entries: lowercase, drop
// apostrophes/quotes, then hyphenate every other non-alphanumeric run. Deleting
// the apostrophe is what makes "Pirate's Gold" -> pirates-gold rather than
// pirate-s-gold, which the site does for 9 of its 391 names.
function brandSlug(value) {
  return String(value == null ? '' : value)
    .replace(/&amp;/g, 'and')
    .toLowerCase()
    .replace(/['\u2018\u2019\u201A\u201B"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Every label the site uses for one house, mapped to the key of the house it
// belongs to. Keys are brandKey() output, so an entry here is a decision about
// identity, not about casing.
//
// Two kinds of entry:
//   - a spelling the site also emits for the same house (Dunbarton, EPC, Oscar)
//   - a product line or sub-brand the site tags as its own brand. Folding it is
//     a product decision: a line is folded only when it is thin. Lines with
//     their own merchandising mass stay separate so they remain filterable,
//     which is why Liga Privada, Undercrown, JFR and 601 are deliberately
//     absent from this table.
const BRAND_FOLD = {
  // Drew Estate marcas kept folded: each is thin, or its rows are already
  // reported under the house.
  acid: 'drew estate',
  deadwood: 'drew estate',
  'isla del sol': 'drew estate',
  'chateau real': 'drew estate',
  'factory smokes': 'drew estate',
  '20 acre farm': 'drew estate',
  'blackened by drew estate': 'blackened',
  'java by drew estate': 'java',
  // The directory publishes this as a brand of its own, and it is only ever
  // the line prefix on Herrera Esteli products.
  'drew estate herrera esteli': 'herrera esteli',

  murcielago: 'espinosa',

  'guardian of the farm': 'aganorsa leaf',
  'casa fernandez': 'aganorsa leaf',

  // Foundation's lines are all thin on their own; the house is the identity.
  // 'foundation' also absorbs rows already folded to the bare literal by an
  // earlier version, which the directory does not publish.
  foundation: 'foundation cigar co',
  'charter oak': 'foundation cigar co',
  'the tabernacle': 'foundation cigar co',
  'the upsetters': 'foundation cigar co',
  'the wise man': 'foundation cigar co',

  'casa magna': 'quesada',
  'vega magna': 'quesada',
  fonseca: 'quesada',

  avanti: 'toscano',
  toscanello: 'toscano',

  'flor de las antillas': 'my father',
  'jaime garcia': 'my father',
  'don pepin': 'my father',
  'don pepin garcia': 'my father',

  excalibur: 'hoyo de monterrey',
  'hoyo la amistad': 'hoyo de monterrey',

  hondurenos: 'cle',

  // Same owner (Oveja Negra), different blend family, and only Killer Bee is
  // sold under it. Kept as one entry with Black Label rather than split.
  'black works studio': 'black label trading co',

  joya: 'joya de nicaragua',

  '1875 romeo y julieta': 'romeo y julieta',
  'romeo y julieta 1875': 'romeo y julieta',
  'romeo y julieta reserva': 'romeo y julieta',

  // "Pirate's Gold" and "Pirates Gold" already share a key, so the directory
  // spelling wins without a fold entry.
  'vega fina': 'vegafina',
  'la gloria': 'la gloria cubana',

  'ozgener family cigars': 'oz family cigars',
  'ozgener family': 'oz family cigars',
  'oz family': 'oz family cigars',

  // The directory publishes "Cigar Co." while every product is tagged
  // "Tobacco Co."; the house calls itself West Tampa Tobacco Co.
  'west tampa cigar co': 'west tampa tobacco co',
  'west tampa tobacco': 'west tampa tobacco co',
  'west tampa cigar': 'west tampa tobacco co',

  cigarpage: 'cigar page',

  // Shorthand the site uses for one house. A fold whose target has the same
  // house key is a no-op and must not be declared, because the comparator
  // already treats the two spellings as one house.
  epc: 'e p carrillo',
  // The catalogue writes the initials with no separator at all, which the
  // comparator cannot split without guessing at capitalisation.
  epcarrillo: 'e p carrillo',
  'ace prime': 'ace prime cigars',
  dunbarton: 'dunbarton tobacco and trust',
  jcnewman: 'j c newman',
  'el viejo': 'el viejo continente',
  emilio: 'emilio cigars',
  lofb: 'league of fat bastards',
  'viva la vida': 'aj fernandez',
  'liga privada unico serie': 'liga privada',
  'dime bank': 'preemption cigar co',
  oscar: 'oscar valladares',
  'ttt trinidad': 'trinidad',
  'kristoff original maduro': 'kristoff',

  // Thin lines whose own rows are outnumbered by the same line already filed
  // under the parent: 601 has 5 distinct SKUs against 67 Espinosa rows, and
  // Lost & Found has 4 against 361 Caldwell rows. Keeping them separate split
  // one line across two Brand-tab entries.
  601: 'espinosa',
  'caldwell lost found': 'caldwell',

  // Lines the directory publishes as brands but that never carry rows of their
  // own: every occurrence is the line word inside another house's title, e.g.
  // "Partagas Clasico Robusto" or "AJ Fernandez San Lotano Requiem". A label
  // with no rows would otherwise appear in the Brand tab and filter nothing.
  clasico: 'joya de nicaragua',
  'san lotano': 'aj fernandez',
  'swag black': 'swag',
  sarzedas: 'j c newman',
  napoleon: 'montesino',
  'ramon allones': 'aj fernandez',
  bdl: 'roma craft',
  'la boheme': 'aging room',
};

// The name to show for a house. One entry per house, keyed by the same house
// key the fold table targets. The directory decides which houses exist; this
// decides how each one is written, because the site's own spelling is often not
// the brand's.
//
// Every fold target must have an entry, or a fold would render the raw string
// the site gave us: "Ace Prime" instead of "Ace Prime Cigars", and worse, a
// fold to a house with no rows at all.
const BRAND_CANONICAL = {
  'e p carrillo': 'E.P. Carrillo',
  'h upmann': 'H. Upmann',
  avo: 'AVO',
  'j c newman': 'J.C. Newman',
  'dunbarton tobacco and trust': 'Dunbarton Tobacco & Trust',
  'el rey del mundo': 'El Rey del Mundo',
  'oscar valladares': 'Oscar Valladares',
  'west tampa tobacco co': 'West Tampa Tobacco Co.',

  'drew estate': 'Drew Estate',
  espinosa: 'Espinosa',
  'aganorsa leaf': 'Aganorsa Leaf',
  'foundation cigar co': 'Foundation Cigar Co.',
  quesada: 'Quesada',
  toscano: 'Toscano',
  'my father': 'My Father',
  'hoyo de monterrey': 'Hoyo de Monterrey',
  cle: 'CLE',
  'black label trading co': 'Black Label Trading Co.',
  'joya de nicaragua': 'Joya de Nicaragua',
  'romeo y julieta': 'Romeo y Julieta',
  vegafina: 'VegaFina',
  'la gloria cubana': 'La Gloria Cubana',
  'oz family cigars': 'OZ Family Cigars',
  'cigar page': 'Cigar Page',
  'ace prime cigars': 'Ace Prime Cigars',
  'el viejo continente': 'El Viejo Continente',
  'emilio cigars': 'Emilio Cigars',
  'league of fat bastards': 'League of Fat Bastards',
  'aj fernandez': 'AJ Fernandez',
  'liga privada': 'Liga Privada',
  'preemption cigar co': 'Preemption Cigar Co.',
  trinidad: 'Trinidad',
  kristoff: 'Kristoff',
  undercrown: 'Undercrown',
  'tabak especial': 'Tabak Especial',
  blackened: 'Blackened',
  java: 'Java',
  'herrera esteli': 'Herrera Esteli',
  'nica rustica': 'Nica Rustica',
  // The site emits both "QI" and "qi" for the same distributor; title case
  // would otherwise invent a second label "Qi".
  qi: 'QI',
};

// Marcas that appear only in a product title, under a parent house. A title
// match promotes the row out of the house, but only when the row already
// belongs to that house, so a stray word in an unrelated title cannot invent a
// brand.
//
// Every pattern is word-bounded: "java" must not match inside another word.
const MARCA_BY_TITLE = [
  // The site files Undercrown under Liga Privada, so Liga Privada is a parent
  // here as well as a marque of its own.
  {
    key: 'undercrown',
    display: 'Undercrown',
    parents: ['drew estate', 'liga privada'],
    pattern: /\bundercrown\b/i,
  },
  {
    key: 'tabak especial',
    display: 'Tabak Especial',
    parents: ['drew estate'],
    pattern: /\btabak\b/i,
  },
  { key: 'java', display: 'Java', parents: ['drew estate'], pattern: /\bjava\b/i },
  { key: 'blackened', display: 'Blackened', parents: ['drew estate'], pattern: /\bblackened\b/i },
  {
    key: 'herrera esteli',
    display: 'Herrera Esteli',
    parents: ['drew estate'],
    pattern: /\bherrera esteli\b/i,
  },
  {
    key: 'nica rustica',
    display: 'Nica Rustica',
    parents: ['drew estate'],
    pattern: /\bnica rustica\b/i,
  },
  {
    key: 'liga privada',
    display: 'Liga Privada',
    parents: ['drew estate'],
    pattern: /\bliga privada\b/i,
  },
];

// A brand that is its own label but still belongs to a parent house. Used only
// by the mixed-pack rule, so a row naming its own parent is not counted as a
// bundle. Established from the data, not by parentage: JFR is the only line
// whose own rows name Aganorsa Leaf, and Java's rows name Drew Estate.
//
// 601 and Caldwell Lost & Found were tried here and removed: each is thin in
// its own right (5 and 4 distinct SKUs, while 67 and 361 rows of the same line
// already sit under Espinosa and Caldwell), so they are folded rather than
// listed. BRAND_PARENT is not a place to park a duplicate label.
const BRAND_PARENT = {
  jfr: 'aganorsa leaf',
  java: 'drew estate',
};

// An accessory title is not a bundle of cigars, whatever brands it names. The
// storefront sells lighters and cutters "with Punch" or "w/ Punch Cutter", and
// the cutter word is not the Punch cigar house.
const ACCESSORY_PATTERN =
  /\b(?:lighter|torch|flame|cutter|punch\s+cutter|guillotine|ashtray|spittoon|humidor|case|pouch|holster|knife)\b/i;

// Labels the site uses for mixed or non-cigar listings. They are real directory
// entries, but they describe the packaging rather than a house, so they are
// labelled for what they are instead of being folded.
const NON_HOUSE_BRANDS = {
  'cigar sampler': 'Cigar Samplers',
  'cigar samplers': 'Cigar Samplers',
  sampler: 'Cigar Samplers',
  samplers: 'Cigar Samplers',
  'smash pack': 'Cigar Samplers',
  'smash packs': 'Cigar Samplers',
  // Sampler series the site tags as its own brand. Each is a bundle of other
  // houses' cigars, so none of them is a house.
  root: 'Cigar Samplers',
  discord: 'Cigar Samplers',
  '12 angry men': 'Cigar Samplers',
  'ministry of cigars': 'Cigar Samplers',
  // An accounting artifact, not a brand: these rows are wholesale orders.
  'purchase order': 'Cigar Samplers',
  unknown: 'Unknown',
};

// Display names an earlier version saved into state, mapped to the name this
// version resolves them to. A purge is stored as a display string, so without
// this a rename would silently un-hide a brand.
const BRAND_RENAMES = {
  Foundation: 'Foundation Cigar Co.',
  'Drew Estate Herrera Esteli': 'Herrera Esteli',
  'Liga Privada Unico Serie': 'Liga Privada',
  EPC: 'E.P. Carrillo',
  'E.P.Carrillo': 'E.P. Carrillo',
  Avo: 'AVO',
  'H.Upmann': 'H. Upmann',
  'Jc Newman': 'J.C. Newman',
  Oscar: 'Oscar Valladares',
  'El Viejo': 'El Viejo Continente',
  Emilio: 'Emilio Cigars',
  LOFB: 'League of Fat Bastards',
  'Viva La Vida': 'AJ Fernandez',
  'Romeo y Julieta Reserva': 'Romeo y Julieta',
  'Don Pepin Garcia': 'My Father',
  'Dime Bank': 'Preemption Cigar Co.',
  601: 'Espinosa',
  'Caldwell Lost & Found': 'Caldwell',
  'Kristoff Original Maduro': 'Kristoff',
  'Ace Prime': 'Ace Prime Cigars',
  'West Tampa Cigar Co.': 'West Tampa Tobacco Co.',
  'El Rey Del Mundo': 'El Rey del Mundo',
  Dunbarton: 'Dunbarton Tobacco & Trust',
  'TTT Trinidad': 'Trinidad',
  Sampler: 'Cigar Samplers',
  Samplers: 'Cigar Samplers',
  'Smash Pack': 'Cigar Samplers',
  'Smash Packs': 'Cigar Samplers',
  Root: 'Cigar Samplers',
  Discord: 'Cigar Samplers',
  '12 Angry Men': 'Cigar Samplers',
  'Ministry of Cigars': 'Cigar Samplers',
};
// Cain and Nub stay separate brands on purpose: Oliva splits are wanted, so
// folding them into Oliva would collapse filters the user relies on.

// Case for display. The catalog publishes brands in inconsistent case
// ("ace prime", "cohiba", "ROMA CRAFT"), so anything that is shouting or
// lowercase gets a readable title case.
//
// Two things are left exactly as written, because the casing carries meaning:
//   - a short all-caps token (CAO, ACID, CLE, HVC, JFR, BDL) is an acronym
//   - a word inside the name mixes case on purpose (ADVentura, AyC), or runs an
//     initialism into a word (E.P.Carrillo)
const PROPERCASE_SMALL_WORDS = new Set([
  'de',
  'del',
  'la',
  'las',
  'el',
  'los',
  'y',
  'e',
  'of',
  'the',
  'and',
  'a',
  'an',
  'in',
  'on',
  'at',
  'to',
  'for',
  'by',
  'van',
  'von',
  'da',
  'di',
]);

// How one whitespace-delimited word is capitalised.
function wordCase(word) {
  const letters = word.replace(/[^A-Za-z]/g, '');
  if (!letters) return 'none';
  if (letters === letters.toLowerCase()) return 'lower';
  if (letters === letters.toUpperCase()) return 'upper';
  const runs = word.match(/[A-Za-z]+/g) || [];
  const isTitle = runs.every(run => /^[A-Z][a-z]*$/.test(run));
  return isTitle ? 'title' : 'mixed';
}

function isDeliberateCasing(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return true;
  // A whole name that is one short all-caps token is an acronym.
  if (text.length <= 5 && /^[A-Z0-9&.\s-]+$/.test(text) && /[A-Z]/.test(text)) return true;
  const words = text.split(/\s+/).filter(Boolean);
  return words.some(word => wordCase(word) === 'mixed');
}

function toProperCase(value) {
  const text = String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  if (isDeliberateCasing(text)) return text;

  const words = text.toLowerCase().split(' ');
  return words
    .map((word, index) => {
      if (!word) return word;
      // Capitalise at the start and after internal punctuation, so "o'neil" and
      // "h.upmann" read correctly.
      const rebuilt = word.replace(
        /(^|['\-./])([a-z0-9])/g,
        (match, sep, ch) => sep + ch.toUpperCase()
      );
      if (index > 0 && PROPERCASE_SMALL_WORDS.has(word) && !/[\d]/.test(word)) return word;
      return rebuilt;
    })
    .join(' ');
}

// The house that owns a label, or the label itself when nothing owns it. A
// marque is owned by its parent house; a standalone label may have a declared
// parent (601 belongs to Espinosa even though it stays its own Brand entry).
function houseKeyOf(key) {
  const house = houseKey(key);
  for (const marca of MARCA_BY_TITLE) {
    if (houseKey(marca.key) !== house) continue;
    const parent = marca.parents.find(candidate => houseKey(candidate) !== house);
    return parent ? houseKey(parent) : house;
  }
  const declared = tableGet(BRAND_PARENT, house);
  return declared ? houseKey(declared) : house;
}

// Table lookups must not see Object.prototype: the site controls these keys, and
// a brand literally called "constructor" would otherwise return a function.
function tableGet(table, key) {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

function createBrandIndex(entries) {
  const byKey = new Map();
  const bySlug = new Map();

  for (const entry of entries || []) {
    const name = entry && entry.name ? entry.name : '';
    if (!name) continue;
    byKey.set(brandKey(name), name);
    bySlug.set(entry.slug || brandSlug(name), name);
  }

  // House-key lookups, built once. The display and directory scans would
  // otherwise run across ~391 entries for every row on the page.
  const houseDirectory = new Map();
  for (const [entryKey, name] of byKey) {
    const key = houseKey(entryKey);
    if (!houseDirectory.has(key)) houseDirectory.set(key, name);
  }
  const houseDisplay = new Map();
  for (const [declaredKey, name] of Object.entries(BRAND_CANONICAL)) {
    houseDisplay.set(houseKey(declaredKey), name);
  }

  // Follow a fold to its last target. The chain is walked rather than assumed
  // one hop, so a fold declared to a name that is itself folded still lands on
  // the house; a cycle is broken rather than thrown, because a table mistake
  // must not take the whole panel down.
  //
  // The table is keyed by house key, because a fold target is a house and the
  // directory's "and" and the brand's "&" are the same house.
  function foldKey(key) {
    let current = houseKey(key);
    const seen = new Set();
    let target = tableGet(BRAND_FOLD, current);
    while (target) {
      if (seen.has(current)) break;
      seen.add(current);
      current = houseKey(target);
      target = tableGet(BRAND_FOLD, current);
    }
    return current === houseKey(key) ? '' : current;
  }

  // The marque a title names, but only when the row already belongs to that
  // marque's parent house.
  function marcaForTitle(title, parentHouse) {
    if (!title) return '';
    const text = String(title);
    for (const marca of MARCA_BY_TITLE) {
      const parents = marca.parents.map(houseKey);
      if (parents.indexOf(parentHouse) === -1) continue;
      if (!marca.pattern.test(text)) continue;
      return marca.display;
    }
    return '';
  }

  // The name to show for a house key. A declared name always wins: every fold
  // target has one, so a fold can never render the raw string that happened to
  // trigger it.
  function displayFor(key, raw) {
    const house = houseKey(key);
    const declared = houseDisplay.get(house);
    if (declared) return declared;
    const directoryName = houseDirectory.get(house);
    if (directoryName) return directoryName;
    // An undeclared house: fall back to the site's spelling, made readable.
    return toProperCase(raw);
  }

  // The house a raw brand string belongs to, before any title promotion.
  //
  // Resolution order matters. A declared fold is a decision and wins outright;
  // then the directory's own spelling, matched on the house key so "and" and
  // "&" agree; then the slug, for a name published only as a URL.
  function houseKeyFor(cleaned) {
    const folded = foldKey(cleaned);
    if (folded) return folded;

    const house = houseKey(cleaned);
    if (houseDirectory.has(house)) return house;

    const slug = brandSlug(cleaned);
    if (bySlug.has(slug)) return houseKey(bySlug.get(slug));
    return house;
  }

  // Resolves one brand string, optionally with the product title that carried
  // it. The title is what promotes a marque out of its parent house.
  function resolve(raw, title) {
    const cleaned = String(raw == null ? '' : raw)
      .replace(/&amp;/g, '&')
      .trim();
    if (!cleaned) return 'Unknown';

    const key = brandKey(cleaned);
    const nonHouse = tableGet(NON_HOUSE_BRANDS, key);
    if (nonHouse) return nonHouse;

    const house = houseKeyFor(cleaned);
    const marca = marcaForTitle(title, house);
    if (marca) return marca;

    return displayFor(house, cleaned);
  }

  // Every canonical name the resolver can produce, plus every directory entry,
  // deduplicated. Fold sources are deliberately absent: a title containing
  // "Charter Oak" must resolve to Foundation, not to a second label.
  //
  // Deduplication uses the house key, not the brand key, because the directory
  // writes "Dunbarton Tobacco and Trust" and the brand writes "& Trust". Those
  // are one house and must not become two labels.
  const canonicalNames = (() => {
    const seen = new Map();
    const add = name => {
      const key = houseKey(name);
      if (!key || seen.has(key)) return;
      seen.set(key, name);
    };
    for (const entry of entries || []) {
      const name = entry && entry.name ? entry.name : '';
      if (!name) continue;
      const key = brandKey(name);
      if (tableGet(NON_HOUSE_BRANDS, key)) continue;
      add(resolve(name));
    }
    for (const name of Object.values(BRAND_CANONICAL)) add(name);
    for (const name of Object.values(NON_HOUSE_BRANDS)) add(name);
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  })();

  // Canonical names pre-keyed once. brandKey over ~385 names on every row was
  // the hot path for a 500-row page.
  //
  // Two characters is the floor: "QI" is a real label, and the padded
  // word-boundary test below is what prevents a short name matching inside
  // ordinary prose.
  const canonicalIndex = canonicalNames
    .map(name => ({
      name,
      key: brandKey(name),
      house: houseKeyOf(brandKey(name)),
    }))
    .filter(entry => entry.key.length >= 2);

  // Fold sources are deliberately absent from canonicalNames so the Brand tab
  // lists one label per house. A title still names the house they fold into, so
  // "Acid Kuba Kuba" and "Charter Oak Maduro" resolve here without becoming
  // labels of their own.
  const titleIndex = canonicalIndex.concat(
    Object.keys(BRAND_FOLD)
      .map(source => ({
        key: brandKey(source),
        name: resolve(source),
        house: houseKeyOf(brandKey(source)),
        folded: true,
      }))
      .filter(
        entry =>
          entry.key.length >= 2 && !canonicalIndex.some(canonical => canonical.key === entry.key)
      )
  );

  // The brand a title names, when no source supplied one. Longest canonical
  // name wins, word-bounded, so "Rocky Patel" beats a shorter brand contained
  // in it and "CAO" does not match inside a longer word.
  //
  // Two characters would match ordinary prose; three is the shortest real marca
  // in the directory (CAO, Nub, AVO, HVC, CLE, JFR).
  function resolveTitle(title) {
    const key = brandKey(title);
    if (!key) return '';
    const padded = ' ' + key + ' ';
    let best = null;
    for (const entry of titleIndex) {
      if (padded.indexOf(' ' + entry.key + ' ') === -1) continue;
      if (!best || entry.key.length > best.key.length) best = entry;
    }
    if (!best) return '';
    if (best.folded) return best.name;
    return marcaForTitle(title, best.house) || best.name;
  }

  // The character offset at which a leading brand name ends, or 0 when the text
  // does not begin with one.
  //
  // A vitola word inside a house's own name is not a size — "El Titan de Bronze"
  // contains "titan", "Room 101" contains "room" — so a line purge must not cut
  // there. This answers only "how many characters does the leading brand occupy",
  // which is all the caller needs: a wrong label with the right span is harmless,
  // because nothing downstream depends on which house was named.
  //
  // The word lists are facts from the directory, not a guess from the title.
  function leadingBrandSpan(text) {
    const cleaned = String(text == null ? '' : text).trim();
    const key = brandKey(cleaned);
    if (!key) return 0;
    const candidates = canonicalIndex.slice().sort((a, b) => b.key.length - a.key.length);
    for (const entry of candidates) {
      if (key === entry.key) return cleaned.length;
      if (key.startsWith(entry.key + ' ')) {
        // Map the key prefix back to a character offset by consuming the same
        // words in order, so a punctuation-only difference cannot land mid-word.
        const words = cleaned.split(/\s+/);
        let accumulated = '';
        for (let i = 0; i < words.length; i++) {
          accumulated = brandKey(words.slice(0, i + 1).join(' '));
          if (accumulated === entry.key) {
            return words.slice(0, i + 1).join(' ').length;
          }
        }
        return 0;
      }
    }
    return 0;
  }

  // The other houses a title names, for the mixed-pack rule. This is the only
  // place the rule matters: hiding a brand must not hide a bundle that merely
  // contains it.
  //
  // Every house the primary label answers to is excluded, not just its own name.
  // An Undercrown row names Drew Estate and a JFR row names Aganorsa Leaf; those
  // are the label's own parent, not a second house, and counting them would make
  // the label impossible to hide.
  //
  // A sampler answers to nothing: it is packaging, so the houses named in its
  // title are the contents. Listing them would let a bundle escape every hide,
  // which is what a sampler purge is for.
  //
  // An accessory is not a bundle either. A torch lighter sold "with Punch
  // Cutter" names the Punch house only because the tool is a punch cutter, so
  // treating it as a second brand would make a lighter survive hiding Punch.
  function brandsInTitle(title, primary) {
    const out = [];
    if (!title || !primary || primary === 'Unknown') return out;
    const primaryKey = brandKey(primary);
    if (tableGet(NON_HOUSE_BRANDS, primaryKey)) return out;
    if (ACCESSORY_PATTERN.test(String(title))) return out;
    const ownHouses = new Set([houseKey(primaryKey), houseKeyOf(primaryKey)]);
    const padded = ' ' + brandKey(title) + ' ';
    for (const entry of canonicalIndex) {
      if (entry.key === primaryKey) continue;
      if (tableGet(NON_HOUSE_BRANDS, entry.key)) continue;
      // entry.house is houseKeyOf(name), which already covers both the label's
      // own house and the house that owns it, so no second comparison is needed.
      if (ownHouses.has(entry.house)) continue;
      if (padded.indexOf(' ' + entry.key + ' ') === -1) continue;
      if (out.indexOf(entry.name) === -1) out.push(entry.name);
    }
    return out;
  }

  return {
    size: byKey.size,
    // Every label this index can name from the directory plus the declared
    // tables. It is deliberately not exhaustive: a row can carry a house the
    // directory omits (Jetline, Hammersmith, Opus Tactical), and the panel
    // builds the Brand tab from the row values it actually has, not from here.
    names: () => canonicalNames.slice(),
    resolve,
    resolveTitle,
    leadingBrandSpan,
    brandsInTitle,
    // Directory membership only. A fold target the directory does not publish
    // (Undercrown, Cigar Page) is a valid label but not a directory brand.
    has: raw => {
      const key = brandKey(raw);
      return byKey.has(key) || bySlug.has(brandSlug(raw));
    },
  };
}
