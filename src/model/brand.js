// Brand identity, resolved from the site's own directory instead of a
// hand-maintained name list. CigarPage publishes 391 brands at /brands.html and
// stamps data-product-brand on every product; the only remaining job is making
// those two spellings agree.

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
    return fold(cleaned);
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
