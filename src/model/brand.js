// Brand identity, resolved from the site's own directory instead of a
// hand-maintained name list. CigarPage publishes its brand directory at
// /brands.html and stamps data-product-brand on every product; the only
// remaining job is making those two spellings agree.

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

// Sub-brands that the site lists as their own brand entry but that buyers treat
// as part of a parent house. Kept deliberately small and explicit: every entry
// must name a brand the directory actually publishes, and folding is a product
// decision recorded here rather than guessed from a title string.
const BRAND_ALIASES = {
  acid: 'Drew Estate',
  deadwood: 'Drew Estate',
  'java by drew estate': 'Drew Estate',
  'tabak especial': 'Drew Estate',
  'isla del sol': 'Drew Estate',
  undercrown: 'Drew Estate',
  'liga privada': 'Drew Estate',
  'liga undercrown': 'Drew Estate',
  'blackened by drew estate': 'Drew Estate',
  'herrera esteli': 'Drew Estate',
  'nica rustica': 'Drew Estate',
  'chateau real': 'Drew Estate',
  '601': 'Espinosa',
  murcielago: 'Espinosa',
  'charter oak': 'Foundation',
  'the tabernacle': 'Foundation',
  'the upsetters': 'Foundation',
  'the wise man': 'Foundation',
  'guardian of the farm': 'Aganorsa Leaf',
  'casa fernandez': 'Aganorsa Leaf',
  jfr: 'Aganorsa Leaf',
  'casa magna': 'Quesada',
  'vega magna': 'Quesada',
  fonseca: 'Quesada',
  avanti: 'Toscano',
  toscanello: 'Toscano',
  'flor de las antillas': 'My Father',
  'jaime garcia': 'My Father',
  excalibur: 'Hoyo de Monterrey',
  'hoyo la amistad': 'Hoyo de Monterrey',
  hondurenos: 'CLE',
  'black works studio': 'Black Label Trading Co.',
  'a flores': 'PDR',
  joya: 'Joya de Nicaragua',
  '1875 romeo y julieta': 'Romeo y Julieta',
  "pirates gold": "Pirate's Gold",
  'vega fina': 'VegaFina',
  'don pepin': 'Don Pepin Garcia',
  'la gloria': 'La Gloria Cubana',
  'romeo y julieta 1875': 'Romeo y Julieta',
  // The storefront publishes both spellings for its own house brand, which
  // otherwise appears twice in the Brand tab.
  'cigar page': 'Cigar Page',
  cigarpage: 'Cigar Page',
  // The storefront's directory and its catalog disagree on this house: the
  // directory publishes "West Tampa Cigar Co." while products are tagged
  // "West Tampa Tobacco Co.". Without a fold the Brand tab lists it twice.
  'west tampa tobacco co': 'West Tampa Cigar Co.',
  'west tampa cigar co': 'West Tampa Cigar Co.',
  'west tampa tobacco': 'West Tampa Cigar Co.',
  'west tampa cigar': 'West Tampa Cigar Co.',
  // Same split as West Tampa: the catalog tags products both "ozgener family
  // cigars" and "OZ Family Cigars" while the directory publishes only the latter.
  'ozgener family cigars': 'OZ Family Cigars',
  'ozgener family': 'OZ Family Cigars',
  'oz family': 'OZ Family Cigars',
};
// Cain and Nub stay separate brands on purpose: Oliva splits are wanted, so
// folding them into Oliva would collapse filters the user relies on.

// The brands that appear in data-product-brand for mixed or non-cigar listings.
// They are real directory entries, but they describe the packaging rather than
// a house, so they are labelled for what they are instead of being folded.
const NON_HOUSE_BRANDS = {
  'cigar sampler': 'Cigar Samplers',
  'cigar samplers': 'Cigar Samplers',
  unknown: 'Unknown',
};

// Case for display. The catalog publishes brands in inconsistent case
// ("ace prime", "cohiba", "ROMA CRAFT"), so anything that is shouting or
// lowercase gets a readable title case.
//
// Two things are left exactly as written, because the casing carries meaning:
//   - a short all-caps token (CAO, ACID, CLE, HVC, JFR, BDL) is an acronym
//   - a word inside the name mixes case on purpose (ADVentura, AyC), or runs an
//     initialism into a word (E.P.Carrillo)
const PROPERCASE_SMALL_WORDS = new Set([
  'de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'of', 'the', 'and', 'a',
  'an', 'in', 'on', 'at', 'to', 'for', 'by', 'van', 'von', 'da', 'di',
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
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (isDeliberateCasing(text)) return text;

  const words = text.toLowerCase().split(' ');
  return words.map((word, index) => {
    if (!word) return word;
    // Capitalise at the start and after internal punctuation, so "o'neil" and
    // "h.upmann" read correctly.
    const rebuilt = word.replace(/(^|['\-./])([a-z0-9])/g, (match, sep, ch) => sep + ch.toUpperCase());
    if (index > 0 && PROPERCASE_SMALL_WORDS.has(word) && !/[\d]/.test(word)) return word;
    return rebuilt;
  }).join(' ');
}

function createBrandIndex(entries) {
  const byKey = new Map();
  const bySlug = new Map();
  const display = new Map();

  for (const entry of entries || []) {
    const name = entry && entry.name ? entry.name : '';
    if (!name) continue;
    byKey.set(brandKey(name), name);
    const slug = entry.slug || brandSlug(name);
    bySlug.set(slug, name);
    display.set(name, name);
  }

  function resolve(raw) {
    const cleaned = String(raw == null ? '' : raw).replace(/&amp;/g, '&').trim();
    if (!cleaned) return 'Unknown';

    const key = brandKey(cleaned);
    if (NON_HOUSE_BRANDS[key]) return NON_HOUSE_BRANDS[key];

    // An exact directory hit is the common case and needs no folding.
    if (byKey.has(key)) return fold(byKey.get(key));

    // The site sometimes publishes a slug form where we hold a display name.
    const slug = brandSlug(cleaned);
    if (bySlug.has(slug)) return fold(bySlug.get(slug));

    // Unknown to the directory: still honour an alias, because the alias list is
    // the authority on house relationships, then fall back to the site's casing.
    return fold(toProperCase(cleaned));
  }

  function fold(name) {
    const alias = BRAND_ALIASES[brandKey(name)];
    if (!alias) return name;
    const aliasKey = brandKey(alias);
    // Prefer the directory's own spelling of the parent when it exists.
    return byKey.get(aliasKey) || alias;
  }

  return {
    size: byKey.size,
    names: () => [...byKey.values()].sort((a, b) => a.localeCompare(b)),
    resolve,
    has: raw => byKey.has(brandKey(raw)) || bySlug.has(brandSlug(raw)),
  };
}
