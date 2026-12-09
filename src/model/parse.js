// Pure parsers: DOM in, plain data out. No network, no panel, no state.
//
// Every function here is exercised against a saved fixture in tests/unit/, so a
// silent CigarPage markup change fails a test instead of breaking the panel on
// someone's browser.

const TAB_CONFIG = [
  { id: 'general', label: 'General', type: 'range' },
  { id: 'brand', label: 'Brand', type: 'checkbox' },
  { id: 'pack', label: 'Packaging', type: 'checkbox' },
  { id: 'purged', label: 'Hidden', type: 'managed' },
];

const RANGE_CONFIG = [
  {
    id: 'price',
    label: 'Price per Package',
    dataKey: 'price',
    minKey: 'priceMin',
    maxKey: 'priceMax',
    stateKey: 'priceRange',
    step: 0.25,
    format: value => '$' + value.toFixed(2),
  },
  {
    id: 'pricePerStick',
    label: 'Price per Stick',
    dataKey: 'pricePerStick',
    minKey: 'pricePerStickMin',
    maxKey: 'pricePerStickMax',
    stateKey: 'pricePerStickRange',
    step: 0.05,
    format: value => '$' + value.toFixed(2),
  },
  {
    id: 'gauge',
    label: 'Gauge',
    dataKey: 'sizeGauge',
    minKey: 'gaugeMin',
    maxKey: 'gaugeMax',
    stateKey: 'gaugeRange',
    step: 1,
    format: value => String(value),
  },
  {
    id: 'length',
    label: 'Length',
    dataKey: 'sizeLength',
    minKey: 'lengthMin',
    maxKey: 'lengthMax',
    stateKey: 'lengthRange',
    step: 0.05,
    format: value => Number(value.toFixed(2)).toString() + '"',
  },
];

// Money as displayed, with the site's own whitespace and currency symbol noise
// removed. Returns NaN rather than 0 so "no price" never looks like "free".
function parseMoney(text) {
  const match = String(text == null ? '' : text)
    .replace(/,/g, '')
    .match(/-?\d+(?:\.\d+)?/);
  return match ? parseFloat(match[0]) : NaN;
}

function textOf(el) {
  return el
    ? String(el.textContent || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
}

// "Box-Pressed" names a shape, not a box. Reading its "Box" as packaging gave
// Cain Daytona and Nub parents a phantom "Box" entry.
function isBoxPackaging(lower) {
  return /\bbox\b/.test(lower.replace(/\bbox[\s-]*pressed\b/g, ' '));
}

// Packaging descriptors collapse so equivalent packagings share one filter
// value. Non-box packaging of N cigars becomes "N Cigars"; BOX stays distinct
// as "Box of N" because buyers treat a box as a different purchase.
function normalizePack(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const lower = s.toLowerCase();
  const isBox = isBoxPackaging(lower);
  const countMatch = lower.match(/(\d+)/);
  const count = countMatch ? parseInt(countMatch[1], 10) : null;
  if (isBox) return count !== null ? 'Box of ' + count : 'Box';
  if (count !== null) return count + ' Cigars';
  return '';
}

// Packaging when only the product name carries it ("- 20 Cigars", "5-Pack",
// "5pk", "Box of 10"). Used by layouts with no Pack field.
function derivePackFromName(name) {
  if (!name) return '';
  const lower = String(name).toLowerCase();
  const isBox = isBoxPackaging(lower);
  const m = lower.match(
    /(\d+)\s*[- ]?\s*(?:cigars?|packs?|samplers?|box|bundle|mazo|wheel|fivers?|tins?|pk)\b|(?:cigars?|packs?|samplers?|box|bundle|mazo|wheel|fivers?|tins?|pk)s?\s*[/ ]\s*of\s*(\d+)|(?:box)\s*\/\s*(\d+)/
  );
  const count = m ? parseInt(m[1] || m[2] || m[3], 10) : null;
  if (isBox) return count !== null ? 'Box of ' + count : 'Box';
  if (count !== null) return count + ' Cigars';
  return '';
}

function packCountFromPack(raw) {
  const match = String(raw == null ? '' : raw).match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
}

// "Size: (6 x 60)" and "5.5\"x52" both yield length + ring gauge. A mixed
// fraction ("5 1/2x54") is one length, so it is converted before matching;
// otherwise the length regex reads the "2" before the x.
function parseSize(raw) {
  const text = String(raw == null ? '' : raw).replace(
    /\b(\d+)(?:\s+|-\s*)(\d+)\s*\/\s*(\d+)/g,
    (match, whole, numerator, denominator) => {
      const divisor = Number(denominator);
      if (!divisor) return match;
      return String(Number(whole) + Number(numerator) / divisor);
    }
  );
  const lenMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:"|”|x|X)/);
  const gaugeMatch = text.match(/[xX]\s*(\d+)/);
  return {
    sizeLength: lenMatch ? parseFloat(lenMatch[1]) : null,
    sizeGauge: gaugeMatch ? parseInt(gaugeMatch[1], 10) : null,
  };
}

// The strength meter exposes its position as a comma-joined range
// ("mild, medium"). Keep the raw token list; the panel picks a single label.
function parseStrength(el) {
  if (!el) return { strength: '', strengthScore: null };
  const raw = String(el.getAttribute('data-strength') || el.className || '');
  const tokens = raw
    .toLowerCase()
    .split(',')
    .map(t => t.trim())
    .filter(Boolean)
    .filter(t => /^(mild|medium|full)$/.test(t));
  if (!tokens.length) return { strength: '', strengthScore: null };
  const rank = { mild: 0, medium: 1, full: 2 };
  const max = tokens.reduce((a, b) => (rank[b] > rank[a] ? b : a), tokens[0]);
  const score = { mild: 20, medium: 50, full: 80 }[max];
  return { strength: max.charAt(0).toUpperCase() + max.slice(1), strengthScore: score };
}

// Field pairs on a deal row: <div class="product-custom-field">
// <strong>Label:</strong> <span>value</span></div>.
function readCustomFields(root) {
  const fields = {};
  for (const field of root.querySelectorAll('.product-custom-field')) {
    const labelEl = field.querySelector('strong');
    if (!labelEl) continue;
    const label = textOf(labelEl).replace(/:$/, '');
    const span = field.querySelector('span');
    const value = span ? textOf(span) : textOf(field);
    if (label && !(label in fields)) fields[label] = value;
  }
  return fields;
}

function cleanBrand(raw) {
  return String(raw == null ? '' : raw)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// The brands a row belongs to are decided by the brand index (see
// brandsInTitle in src/model/brand.js). There is deliberately no second copy of
// that rule here: a title decides both which marque a row belongs to and which
// houses it is a bundle of, and the two answers must not drift apart.

// SKUs appear in three notations that must compare equal:
//   - leading underscores from SearchSpring variant data (`_K5-CAB5056`)
//   - a `-QARR` suffix the deal pages carry but the catalog's variant SKUs do
//     not (`K5-RP0555-QARR` vs `K5-RP0555`). Without stripping it, every
//     sale-bundle row on a page like /cp-swanky-soiree-redux fails to resolve and
//     is filed under "Unknown".
//   - trailing whitespace
// Comparing without any of them is what lets a deal row resolve to its parent.
function normalizeSku(value) {
  // Trim first: trailing whitespace would otherwise sit between the SKU and the
  // suffix, so the -QARR strip would miss it.
  return String(value == null ? '' : value)
    .trim()
    .replace(/^_+/, '')
    .replace(/-QARR$/i, '')
    .trim();
}

// The character offset at which a leading brand name ends.
//
// The brand list lives in src/model/brand.js, which loads after this file, so the
// lookup happens at call time through the index the panel already builds. When no
// index exists the guard is simply inactive: a missing brand list must not break
// line naming, only make it less careful.
function brandSpanFor(text) {
  try {
    const index = typeof brandIndex !== 'undefined' ? brandIndex : null;
    return index && typeof index.leadingBrandSpan === 'function' ? index.leadingBrandSpan(text) : 0;
  } catch (_) {
    return 0;
  }
}

// Vitola names, the "size category" that follows a product line in a title.
//
// A line purge has to be exact: hiding the line of "Montecristo No. 3" must hide
// "Montecristo Robusto" but not "Montecristo Nicaragua by AJ Fernandez Robusto".
// That only works if the line is the text before the vitola and the vitola is
// recognised from a stated vocabulary rather than guessed from capitalisation.
//
// The vocabulary is STATED, not inferred. A size-band derivation over the live
// catalogue was measured and cannot separate the two families: the inch spread of
// a wrapper ("maduro" 0.87) overlaps a real vitola's ("corona" 0.81), because the
// storefront sells every wrapper in every size. So membership is a recorded
// decision, and the catalogue is used to CHECK it (see panel.test.cjs), never to
// propose it.
//
// Only words that are a whole vitola on their own belong here. Modifiers such as
// "Gran", "Double" or "Short" are not sizes by themselves — "Gran Habano" is a
// line, not a size — so they live in VITOLA_PHRASES as part of a full vitola.
const VITOLA_WORDS = [
  'robusto',
  'toro',
  'gordo',
  'churchill',
  'corona',
  'panatela',
  'lonsdale',
  'torpedo',
  'belicoso',
  'perfecto',
  'salomon',
  'presidente',
  'piramide',
  'pyramid',
  'figurado',
  'diadema',
  'culebra',
  'lancero',
  'lanceros',
  'rothschild',
  'rothchilde',
  'sublime',
  'canonazo',
  'campana',
  'dalia',
  'exquisito',
  'ninfa',
  'laguito',
  'celestial',
  'wingman',
  'majestic',
  'regalia',
  'gigante',
  'hermoso',
  'coronas',
  'perlas',
  'montesco',
  'nacionales',
  'conquistador',
  'vikingo',
  'titan',
  'brindis',
  'armadas',
  'gigantor',
  'salamone',
  // Shapes the catalogue sells under their own name, confirmed against SKU size
  // codes rather than guessed: "pig" is 4.2"x60 (Under 5 / Flying Pig),
  // "mandible" 4.5"x60 (Asylum Insidious), "bully" 5"x50 (Drew Estate),
  // "gordito" 5.4"x60, "matador" 6.5"x56.
  'pig',
  'mandible',
  'bully',
  'gordito',
  'matador',
  'chubb',
];

// Wrapper, shade and priming words. These describe the leaf, not the size, and
// they are never evidence that a word is a vitola. They are listed so the test
// over the catalogue can assert that nothing here is ever treated as a size.
const WRAPPER_WORDS = [
  'maduro',
  'natural',
  'connecticut',
  'habano',
  'hab',
  'hab.',
  'mad',
  'nat',
  'nat.',
  'oscuro',
  'sumatra',
  'cameroon',
  'broadleaf',
  'corojo',
  'criollo',
  'colorado',
  'rosado',
  'shade',
  'grown',
  'sungrown',
  'sun',
  'negro',
  'claro',
  'candela',
  'ecuador',
];

// Size names that are not English vitola words, recorded as facts because no rule
// can derive one from two observations.
//
// "Celebramos" is the case that prompted this: Cohiba Black ships it as
// K5-CGK5549, i.e. 5.5" x 49 — the same band as the Cohiba Corona beside it.
// Each entry names the size the catalogue gives it, so a reviewer can check it.
const VITOLA_ALIASES = {
  celebramos: { size: '5.5x49', evidence: 'Cohiba Black Celebramos 5pk, SKU K5-CGK5549' },
};

// A multi-word vitola is matched before its parts, so "Double Corona" does not
// leave a dangling "Double". These also rescue the modifier-only words.
const VITOLA_PHRASES = [
  'double corona',
  'gran toro',
  'gran robusto',
  'gran churchill',
  'gran corona',
  'corona gorda',
  'petite corona',
  'petit corona',
  'short corona',
  'short robusto',
  'short churchill',
  'double robusto',
  'double churchill',
  'double toro',
  'doble robusto',
  'doble corona',
  'doble toro',
  'double perfecto',
  'super toro',
  'petite robusto',
  'petit robusto',
  'mini robusto',
  'wide churchill',
  'fat robusto',
  'slim panatela',
  'long corona',
];

// Packaging and size decorations that sit after the line and must not become part
// of it: '(5.5"x44)', '[Mazo/25]', '- 5 Cigars', '5pk', 'Box of 10'.
function stripNameDecorations(text) {
  return (
    String(text == null ? '' : text)
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      // A mixed fraction is one dimension ("5 1/2x54", "7 1/2\" x 52"). It has
      // to go before the plain NxN rule, which would otherwise consume the
      // "2x54" tail and leave "5 1/" behind.
      .replace(/\b\d+(?:\s+|-\s*)\d+\s*\/\s*\d+\s*(?:"|”|''|in(?:ches)?)?\s*[x×]\s*\d+\b/gi, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:"|”|''|in(?:ches)?)\s*[x×]\s*\d+\b/gi, ' ')
      .replace(/\b\d+\s*[x×]\s*\d+\b/g, ' ')
      // Packaging counts ("[Mazo/25]", "5pk", "20 Cigars", "Box of 10"). A packaging
      // word only counts when a quantity follows or it ends the name: "Box-Pressed"
      // is a shape, not a pack.
      .replace(
        /\b(?:box|mazo|mazos|tin|tins|bundle|bundles|wheel|wheels|pack|packs|pk|fiver|fivers|sampler|samplers)\b(?:\s*(?:of|\/)\s*\d+|\s+\d+)/gi,
        ' '
      )
      // "5pk", "10-pack", "20ct" and "12-Cigar" put the quantity first. This
      // runs before the trailing-word rule, or "5-Pack" loses only "Pack".
      .replace(/\b\d+\s*[- ]?\s*(?:pk|packs?|ct|count)\b/gi, ' ')
      .replace(/\b\d+\s*[- ]?\s*(?:cigars?)\b/gi, ' ')
      // "Fresh Packs" describes the packaging, not the line.
      .replace(/\bfresh\s*packs?\b/gi, ' ')
      .replace(
        /\b(?:box|mazo|mazos|tin|tins|bundle|bundles|wheel|wheels|pack|packs|fiver|fivers|sampler|samplers)\s*$/gi,
        ' '
      )
      .replace(/\b\d+\s*\/\s*\d+\b/g, ' ')
      .replace(/\s*[-–—]\s*$/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

// Where the vitola starts in a cleaned name, or -1 when none is recognised.
//
// `options.avoidBrandWords` refuses a match that lands inside a leading brand name,
// which is how a house called "El Titan de Bronze" stops producing a line called
// "El". The brand list is supplied by the caller (see lineNameFor) because this
// file must not depend on src/model/brand.js.
function vitolaIndex(text, options) {
  const opts = options || {};
  // A hyphen between two letters joins one size name and must not split it:
  // "Double-Robusto" is the phrase "Double Robusto", and reading it as
  // "Double" + "Robusto" left the line ending in a dangling modifier. Matching
  // happens with hyphens normalised to spaces; the substitution is character for
  // character, so an index here is an index in the original string.
  const lower = String(text || '')
    .toLowerCase()
    .replace(/([a-z])-([a-z])/g, '$1 $2');
  let best = -1;

  const consider = match => {
    if (!match) return;
    // A leading separator is part of the match, not of the vitola.
    const separator = match[0].length - match[0].replace(/^[\s\-/(]/, '').length;
    const index = match.index + separator;
    if (best === -1 || index < best) best = index;
  };

  // A word inside a leading brand name is not a size.
  const insideBrand = index => {
    if (!opts.avoidBrandWords) return false;
    const span =
      typeof opts.avoidBrandWords === 'number' ? opts.avoidBrandWords : brandSpanFor(text);
    return span > 0 && index < span;
  };

  for (const phrase of VITOLA_PHRASES) {
    const pattern = new RegExp(
      '(?:^|[\\s\\-/(])' + phrase.replace(/ /g, '\\s+') + '(?:$|[\\s\\-/,)])',
      'i'
    );
    const match = pattern.exec(lower);
    if (match && !insideBrand(match.index)) consider(match);
  }

  for (const word of VITOLA_WORDS) {
    const pattern = new RegExp('(?:^|[\\s\\-/(])' + word + '(?:$|[\\s\\-/,)])', 'i');
    const match = pattern.exec(lower);
    if (match && !insideBrand(match.index)) consider(match);
  }

  // A recorded bespoke size name. Same word-boundary treatment as a vitola word,
  // because that is exactly what it is: the storefront's own label for a size.
  for (const alias of Object.keys(VITOLA_ALIASES)) {
    const pattern = new RegExp('(?:^|[\\s\\-/(])' + alias + '(?:$|[\\s\\-/,)])', 'i');
    const match = pattern.exec(lower);
    if (match && !insideBrand(match.index)) consider(match);
  }

  // Cuban numbering ("No. 3", "No 2") is itself a size designation.
  const numbered = /(?:^|[\s\-/(])no\.?\s*\d+(?=$|[\s\-/,)])/i.exec(lower);
  if (numbered && !insideBrand(numbered.index)) consider(numbered);

  // Three-digit vitola codes ("Nub 460", "Flathead 660"). Four-digit years in a
  // line name ("Vintage 1990") are deliberately not treated as sizes.
  const code = /(?:^|[\s\-/(])[1-9]\d{2}(?=$|[\s\-/,)])/i.exec(lower);
  if (code && !insideBrand(code.index)) consider(code);

  return best;
}

// The product line a title belongs to: everything before its size qualifier.
//
// Returns '' when the title names no recognisable vitola, because a line purge
// built on a guess would hide products the user never pointed at.
//
// A vitola word inside a house's own name is not a size: "El Titan de Bronze"
// contains "titan", "Room 101" contains "room". Cutting there produced a line
// called "El" and a button offering to hide every El Titan de Bronze cigar as
// "El". The guard is a fact rather than a heuristic — the word is one the brand
// directory uses — so it needs no brand detection in the title.
function lineNameFor(rawName) {
  const cleaned = stripNameDecorations(
    String(rawName == null ? '' : rawName)
      .replace(/\s+/g, ' ')
      .trim()
  );
  if (!cleaned) return '';
  const index = vitolaIndex(cleaned, { avoidBrandWords: true });
  if (index <= 0) return '';
  return cleaned
    .slice(0, index)
    .replace(/[\s\-–—,;:/]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Identity for a line, compared the same way brand names are.
function lineKey(value) {
  return brandKey(value);
}

// Deal page, list layout: tr.deals-card inside #grouped-list.
function parseDealRow(row) {
  if (!row) return null;
  const fields = readCustomFields(row);
  const name =
    textOf(row.querySelector('.information-data .product-name')) ||
    cleanBrand(row.getAttribute('data-name'));
  const button = row.querySelector('button.add-to-cart-button');
  const size = parseSize(fields.Size || name);
  const strength = parseStrength(row.querySelector('.strength-bar-content'));
  const sku = cleanBrand(
    row.getAttribute('data-member-price-sku') ||
      (button && button.getAttribute('data-product-sku')) ||
      (fields.SKU || '').replace(/^SKU:\s*/i, '')
  );
  const stockText = textOf(row.querySelector('.stock'));
  const priceEl =
    row.querySelector('td [data-product-price-without-tax]') ||
    row.querySelector('[data-product-price-without-tax]');
  const msrpEl =
    row.querySelector('td [data-product-rrp-price-without-tax]') ||
    row.querySelector('[data-product-rrp-price-without-tax]');
  return {
    layout: 'deal-list',
    productId: cleanBrand(
      row.getAttribute('data-entity-id') || (button && button.getAttribute('data-product-id'))
    ),
    sku,
    name,
    brand: cleanBrand(row.getAttribute('data-product-brand')),
    pack: normalizePack(fields.Pack) || derivePackFromName(name),
    packRaw: fields.Pack || '',
    price: parseMoney(priceEl && priceEl.textContent),
    msrp: parseMoney(msrpEl && msrpEl.textContent),
    sizeLength: size.sizeLength,
    sizeGauge: size.sizeGauge,
    strength: strength.strength,
    strengthScore: strength.strengthScore,
    origin: fields.Origin || '',
    wrapper: fields.Wrapper || '',
    filler: fields.Filler || '',
    description: textOf(row.querySelector('.information-show-details-box .description')),
    soldOut: /out of stock/i.test(stockText),
    inStock: /in stock/i.test(stockText),
    url: (button && button.getAttribute('data-product-url')) || '',
    position: parseInt(row.getAttribute('data-position') || '0', 10) || null,
  };
}

// Deal page, grid layout: article.card[data-member-price-sku].
function parseDealCard(card) {
  if (!card) return null;
  const name =
    cleanBrand(card.getAttribute('data-name')) || textOf(card.querySelector('.card-title'));
  const size = parseSize(name);
  const priceEl = card.querySelector('.price-section--primary');
  const msrpEl = card.querySelector('.live-price__msrp, .price--rrp');
  const link = card.querySelector('.card-title a') || card.querySelector('a[href]');
  // Grid cards publish stock as text and omit the buy button when out of stock.
  // The old parser hard-coded soldOut:false, so the Stock toggle never hid one.
  const hasBuyButton = !!card.querySelector('.add-to-cart-button');
  const soldOut = !hasBuyButton && /out of stock|sold out/i.test(textOf(card));
  const inStock = soldOut ? false : hasBuyButton ? true : null;
  return {
    layout: 'deal-grid',
    productId: cleanBrand(
      card.getAttribute('data-entity-id') || card.getAttribute('data-product-id')
    ),
    sku: cleanBrand(card.getAttribute('data-member-price-sku')),
    name,
    brand: cleanBrand(card.getAttribute('data-product-brand')),
    pack: derivePackFromName(name),
    packRaw: '',
    // data-product-price is the authoritative number; the text is a fallback.
    price:
      parseMoney(card.getAttribute('data-product-price')) ||
      parseMoney(priceEl && priceEl.textContent),
    msrp: parseMoney(msrpEl && msrpEl.textContent),
    sizeLength: size.sizeLength,
    sizeGauge: size.sizeGauge,
    strength: '',
    strengthScore: null,
    origin: '',
    wrapper: '',
    filler: '',
    description: '',
    soldOut,
    inStock,
    url: link ? link.getAttribute('href') : '',
    position: parseInt(card.getAttribute('data-position') || '0', 10) || null,
  };
}

// Category listing: article.card[data-product-id]. Deliberately thin — the page
// publishes no brand, SKU or stock, so those stay null and the caller enriches.
function parseCategoryCard(card) {
  if (!card) return null;
  const name = textOf(card.querySelector('.card-title')) || '';
  const size = parseSize(name);
  const priceEl = card.querySelector('.price-section--primary, [data-live-amount]');
  const liveAmount = card.querySelector('[data-live-amount]');
  const msrpEl = card.querySelector('.live-price__msrp');
  const soldOut = /out of stock|sold out/i.test(textOf(card));
  return {
    layout: 'category',
    productId: cleanBrand(card.getAttribute('data-product-id')),
    sku: null,
    name,
    brand: null,
    pack: derivePackFromName(name),
    packRaw: '',
    price: liveAmount
      ? parseFloat(liveAmount.getAttribute('data-live-amount'))
      : parseMoney(priceEl && priceEl.textContent),
    msrp: msrpEl
      ? parseMoney(msrpEl.textContent)
      : card.querySelector('[data-live-msrp]')
        ? parseFloat(card.querySelector('[data-live-msrp]').getAttribute('data-live-msrp'))
        : NaN,
    sizeLength: size.sizeLength,
    sizeGauge: size.sizeGauge,
    strength: '',
    strengthScore: null,
    origin: '',
    wrapper: '',
    filler: '',
    description: '',
    soldOut,
    inStock: soldOut ? false : null,
    url: (link => (link ? link.getAttribute('href') : ''))(card.querySelector('.card-title a')),
    position: null,
  };
}

// SearchSpring parent product. ss_variants is HTML-escaped JSON inside a
// string; a malformed payload yields [] rather than throwing, because one bad
// record must not abort a 2,537-row index.
function parseVariant(rawVariant) {
  const core = rawVariant && rawVariant.mappings && rawVariant.mappings.core;
  if (!core) return null;
  const option = rawVariant.options && rawVariant.options.Child;
  return {
    sku: String(core.sku || '').replace(/^_+/, ''),
    productId: core.uid == null ? '' : String(core.uid),
    price: Number(core.price),
    msrp: Number(core.msrp),
    quantity: rawVariant.attributes ? Number(rawVariant.attributes.quantity) : null,
    available: rawVariant.attributes ? rawVariant.attributes.available !== false : null,
    optionValue: option ? String(option.optionValue) : '',
    optionId: option ? String(option.optionId) : '',
    optionLabel: option ? String(option.value || '') : '',
  };
}

function parseVariants(raw) {
  if (raw == null || raw === '') return [];
  const decoded = String(raw)
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
  let list;
  try {
    list = JSON.parse(decoded);
  } catch (_) {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    const parsed = parseVariant(entry);
    if (parsed && parsed.sku) out.push(parsed);
  }
  return out;
}

function parseSearchSpringHit(hit) {
  if (!hit) return null;
  return {
    productId: hit.uid == null ? '' : String(hit.uid),
    sku: String(hit.sku || ''),
    name: cleanBrand(hit.name),
    altName: cleanBrand(hit.custom_name_alternative),
    brand: cleanBrand(hit.brand),
    price: Number(hit.price),
    msrp: Number(hit.msrp),
    inStock: String(hit.ss_in_stock) === '1',
    onSale: String(hit.ss_on_sale) === '1',
    pctOff: Number(hit.ss_pct_off),
    url: String(hit.url || ''),
    imageUrl: String(hit.imageUrl || ''),
    description: stripHtml(hit.custom_uhc_event_desc_2),
    categories: Array.isArray(hit.categories_hierarchy) ? hit.categories_hierarchy.slice() : [],
    variants: parseVariants(hit.ss_variants),
  };
}

// Marketing copy arrives as HTML in one API and as text in another.
function stripHtml(value) {
  return String(value == null ? '' : value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&rsquo;/g, "'")
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Deal feed entry -> the group facts the panel needs.
function parseDealGroup(entry) {
  if (!entry) return null;
  return {
    groupName: cleanBrand(entry.groupName),
    title: cleanBrand(entry.groupTitle),
    layout: cleanBrand(entry.layout),
    isMarketing: entry.isMarketingDeal === true,
    isEasterEgg: entry.isEasterEgg === true,
    status: entry.deal ? cleanBrand(entry.deal.status) : '',
    startsAt: entry.deal ? entry.deal.startDate : '',
    endsAt: entry.deal ? entry.deal.endDate : '',
    bcCategoryId: entry.bcCategoryId == null ? null : String(entry.bcCategoryId),
    description: stripHtml(entry.description),
    products: Array.isArray(entry.products)
      ? entry.products.map(p => ({
          productId: p.id == null ? '' : String(p.id),
          sku: cleanBrand(p.sku),
          price: Number(p.price),
          sortOrder: Number(p.productSortOrder) || 0,
        }))
      : [],
  };
}
