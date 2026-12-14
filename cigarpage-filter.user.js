// ==UserScript==
// @name         CigarPage Multi-Filter
// @namespace    cigarpage-filter
// @version      4.9.26
// @description  Floating filter panel for cigarpage.com — filter by price, gauge, length, brand and pack; loads the whole listing in the background; hide products by pack, line or brand; decode the cart's real prices onto the page in bulk (your cart is restored afterwards, and the script never checks out)
// @author       Shmshka
// @match        https://www.cigarpage.com/*
// @match        https://cigarpage.com/*
// @match        http://www.cigarpage.com/*
// @match        http://cigarpage.com/*
// @homepageURL  https://github.com/shmshka/cigarpage-multifilter-userscript
// @supportURL   https://github.com/shmshka/cigarpage-multifilter-userscript/issues
// @downloadURL  https://github.com/shmshka/cigarpage-multifilter-userscript/raw/main/cigarpage-filter.user.js
// @updateURL    https://github.com/shmshka/cigarpage-multifilter-userscript/raw/main/cigarpage-filter.user.js
// @noframes
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ---- src/model/parse.js ----
// Pure parsers: DOM in, plain data out. No network, no panel, no state.
//
// Every function here is exercised against a saved fixture in tests/unit/, so a
// silent CigarPage markup change fails a test instead of breaking the panel on
// someone's browser.

const TAB_CONFIG = [
  { id: 'general', label: 'General', type: 'range' },
  { id: 'brand', label: 'Brand', type: 'checkbox' },
  { id: 'pack', label: 'Packaging', type: 'checkbox' },
  { id: 'purged', label: 'Restore', type: 'managed' },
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
    plausible: [0, Infinity],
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
    plausible: [0.25, Infinity],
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
    plausible: [20, 100],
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
    plausible: [2, 15],
  },
];

// A parsed value inside the plausibility bounds. Sampler and assortment
// titles defeat the size parser ("MX2" reads as gauge 2, a sampler's first
// listed stick is not the pack's size), so out-of-bounds values are treated
// as not parsed at all rather than allowed to set the range.
function rangeValuePlausible(config, value) {
  if (!Number.isFinite(value)) return false;
  const bounds = config && config.plausible;
  if (!bounds) return true;
  return value >= bounds[0] && value <= bounds[1];
}

// A dimension is only offered when at least half the scanned rows carry a
// plausible value for it. Below that the surviving subset is not a
// representative sample — on a sampler listing the gauge range would be
// computed from a handful of misparsed titles — so the filter is greyed
// out instead of offering a confident-looking wrong range.
function dimensionAvailable(values, config) {
  let total = 0;
  let plausible = 0;
  for (const value of values || []) {
    total++;
    if (rangeValuePlausible(config, value)) plausible++;
  }
  return total > 0 && plausible / total >= 0.5;
}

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
    // Deal decoration ("~ Romeo 1875", ": Catchin' Deers") is not part of
    // the name; left in place it leaks into line labels and keys.
    .replace(/^\s*[~:]\s*/, '')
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
  'magnum',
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

// Brand-scoped quirky vitolas: size names a single house uses instead of the
// standard vocabulary above. They are matched only when the title begins with
// that house, because the same word is ordinary language elsewhere — "Majesty"
// is an Ashton Classic vitola (6x56) but part of a line name on other brands,
// and cutting there would saw a line in half. Each entry records its size and
// where the fact came from: a SearchSpring variant label with its SKU size
// code, the maker's own size list, or a trade report naming the vitola.
const BRAND_VITOLA_ENTRIES = [
  // Ashton Classic / VSG
  { brand: 'Ashton', vitola: 'majesty', size: '6.0x56', evidence: 'catalogue label K5-ACL6056' },
  { brand: 'Ashton', vitola: 'esquire', size: '4.2x32', evidence: 'catalogue label KB-ACL4232-20' },
  { brand: 'Ashton', vitola: 'monarch', size: '6.0x50', evidence: 'catalogue label K5-ACL6050-T' },
  {
    brand: 'Ashton',
    vitola: 'enchantment',
    size: '4.3x60',
    evidence: 'catalogue label K5-AHV4360',
  },
  { brand: 'Ashton', vitola: 'wizard', size: '6.0x56', evidence: 'catalogue label K5-AHV6056' },
  { brand: 'Ashton', vitola: 'sorcerer', size: '7.0x49', evidence: 'catalogue label K5-AHV7049' },
  { brand: 'Ashton', vitola: 'eclipse', size: '6.0x52', evidence: 'catalogue label K5-AHV6052' },
  { brand: 'Ashton', vitola: 'spellbound', size: '7.5x54', evidence: 'catalogue label K5-AHV7554' },
  // E.P. Carrillo lines whose sizes carry their own names
  {
    brand: 'E.P. Carrillo',
    vitola: 'chaperone',
    size: '6.2x58',
    evidence: 'catalogue label K5-EPG6258',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'confidant',
    size: '6.0x52',
    evidence: 'catalogue label K5-EPG6052',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'sidekick',
    size: '5.0x50',
    evidence: 'catalogue label K5-EPG5050',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'prequel',
    size: '5.0x50',
    evidence: 'Casa Carrillo Pledge size list',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'sojourn',
    size: '6.0x52',
    evidence: 'Casa Carrillo Pledge size list',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'apogee',
    size: '6.2x58',
    evidence: 'catalogue label K5-EPP6258',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'celestial',
    size: '6.1x50',
    evidence: 'catalogue label KB-EPA6150-20',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'valientes',
    size: '6.1x52',
    evidence: 'catalogue label K5-EPA6152',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'el primero',
    size: '6.9x54',
    evidence: 'Casa Carrillo Encore size list',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'el senador',
    size: '5.4x52',
    evidence: 'catalogue label K5-EPL5352',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'dona elena',
    size: '6.1x50',
    evidence: 'catalogue label K5-EPL6150',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: 'e iii',
    size: '6.9x54',
    evidence: 'catalogue label K5-EPL6854',
  },
  {
    brand: 'E.P. Carrillo',
    vitola: "regalias d'celia",
    size: '5.9x58',
    evidence: 'catalogue label K5-EPL5858',
  },
  // Padron 1964 Anniversary sizes (official size list; several are also
  // standard words elsewhere, hence the brand scope)
  {
    brand: 'Padron',
    vitola: 'diplomatico',
    size: '',
    evidence: 'padron.com 1964 Anniversary size list',
  },
  {
    brand: 'Padron',
    vitola: 'exclusivo',
    size: '',
    evidence: 'padron.com 1964 Anniversary size list',
  },
  {
    brand: 'Padron',
    vitola: 'imperial',
    size: '',
    evidence: 'padron.com 1964 Anniversary size list',
  },
  {
    brand: 'Padron',
    vitola: 'monarca',
    size: '',
    evidence: 'padron.com 1964 Anniversary size list',
  },
  {
    brand: 'Padron',
    vitola: 'piramide',
    size: '',
    evidence: 'padron.com 1964 Anniversary size list',
  },
  {
    brand: 'Padron',
    vitola: 'presidente',
    size: '',
    evidence: 'padron.com 1964 Anniversary size list',
  },
  {
    brand: 'Padron',
    vitola: 'principe',
    size: '',
    evidence: 'padron.com 1964 Anniversary size list',
  },
  {
    brand: 'Padron',
    vitola: 'soberano',
    size: '',
    evidence: 'padron.com 1964 Anniversary size list',
  },
  {
    brand: 'Padron',
    vitola: 'superior',
    size: '',
    evidence: 'padron.com 1964 Anniversary size list',
  },
  // Arturo Fuente: Hemingway vitolas and the named grandes
  {
    brand: 'Arturo Fuente',
    vitola: 'masterpiece',
    size: '9.0x52',
    evidence: 'catalogue label K5-AFM9052',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'work of art',
    size: '4.8x56',
    evidence: 'catalogue label K5-AFM4856',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'signature',
    size: '6.0x46',
    evidence: 'Arturo Fuente catalogue: Hemingway sizes',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'classic',
    size: '7.0x46',
    evidence: 'Arturo Fuente catalogue: Hemingway sizes',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'best seller',
    size: '4.5x43',
    evidence: 'Arturo Fuente catalogue: Hemingway sizes',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'short story',
    size: '4.0x42',
    evidence: 'Arturo Fuente catalogue: Hemingway sizes',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'between the lines',
    size: '4.5x45',
    evidence: 'Arturo Fuente catalogue: Hemingway sizes',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'untold story',
    size: '7.6x53',
    evidence: 'Arturo Fuente catalogue: Hemingway sizes',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'canones',
    size: '8.5x52',
    evidence: 'catalogue label K5-AFA8552',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'royal salute',
    size: '7.6x54',
    evidence: 'catalogue label (Arturo Fuente Royal Salute)',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'brevas royale',
    size: '5.5x42',
    evidence: 'catalogue label KB-AFA5542',
  },
  {
    brand: 'Arturo Fuente',
    vitola: 'spanish lonsdale',
    size: '6.5x42',
    evidence: 'catalogue label K5-AFA6542',
  },
  // Macanudo Cafe sizes carry English place names
  {
    brand: 'Macanudo',
    vitola: 'ascots',
    size: '4.2x32',
    evidence: 'catalogue label KB-MCA4232-100',
  },
  {
    brand: 'Macanudo',
    vitola: 'duke of york',
    size: '5.2x54',
    evidence: 'catalogue label K5-MCA5254',
  },
  {
    brand: 'Macanudo',
    vitola: 'duke of devon',
    size: '5.5x42',
    evidence: 'catalogue label K5-MCA5542',
  },
  {
    brand: 'Macanudo',
    vitola: 'prince of wales',
    size: '8.0x52',
    evidence: 'catalogue label K5-MCA8052',
  },
  {
    brand: 'Macanudo',
    vitola: 'prince philip',
    size: '7.5x49',
    evidence: 'catalogue label KB-MCA7549-10',
  },
  {
    brand: 'Macanudo',
    vitola: 'hyde park',
    size: '5.5x49',
    evidence: 'catalogue label K5-MCA5549',
  },
  {
    brand: 'Macanudo',
    vitola: 'diplomat',
    size: '4.5x60',
    evidence: 'catalogue label (Macanudo Cafe Diplomat)',
  },
  {
    brand: 'Macanudo',
    vitola: 'baron de rothschild',
    size: '6.5x42',
    evidence: 'catalogue label (Macanudo Cafe Baron de Rothschild)',
  },
  // Davidoff small format
  {
    brand: 'Davidoff',
    vitola: 'primeros',
    size: '4.1x34',
    evidence: 'catalogue label KB-DVL4134-6',
  },
  // Montecristo Espada sizes
  { brand: 'Montecristo', vitola: 'guard', size: '6.0x50', evidence: 'catalogue label K5-MTE6050' },
  {
    brand: 'Montecristo',
    vitola: 'ricasso',
    size: '5.0x54',
    evidence: 'catalogue label K5-MTE5054',
  },
  {
    brand: 'Montecristo',
    vitola: 'quillon',
    size: '7.0x56',
    evidence: 'catalogue label K5-MTE7056',
  },
  // Gurkha Ghost and Cellar Reserve sizes
  { brand: 'Gurkha', vitola: 'shadow', size: '5.0x52', evidence: 'catalogue label K5-GHH5052' },
  { brand: 'Gurkha', vitola: 'asura', size: '6.0x54', evidence: 'catalogue label K5-GHH6054' },
  { brand: 'Gurkha', vitola: 'exorcist', size: '6.0x60', evidence: 'catalogue label K5-GHH6060' },
  { brand: 'Gurkha', vitola: 'solara', size: '5.0x58', evidence: 'catalogue label K5-GFE5058' },
  { brand: 'Gurkha', vitola: 'hedonism', size: '6.0x58', evidence: 'catalogue label K5-GFE6058' },
  { brand: 'Gurkha', vitola: 'xo', size: '6.0x60', evidence: 'catalogue label K5-GHZ6060' },
  // Rocky Patel named sizes
  {
    brand: 'Rocky Patel',
    vitola: 'battalion',
    size: '6.0x60',
    evidence: 'catalogue label K5-RPE6060-M',
  },
  {
    brand: 'Rocky Patel',
    vitola: 'howitzer',
    size: '7.0x70',
    evidence: 'catalogue label K5-RPE7070-M',
  },
  { brand: 'Rocky Patel', vitola: 'sixty', size: '6.0x60', evidence: 'catalogue label K5-RPR6060' },
  {
    brand: 'Esteban Carreras',
    vitola: 'sixty',
    size: '6.0x60',
    evidence: 'catalogue label (Esteban Carreras Sixty)',
  },
  // Plasencia named sizes
  {
    brand: 'Plasencia',
    vitola: 'sixto i',
    size: '6.0x60',
    evidence: 'catalogue label K5-PSU6060-C',
  },
  {
    brand: 'Plasencia',
    vitola: 'sixto ii',
    size: '6.0x60',
    evidence: 'catalogue label K5-PSU6060-II',
  },
  {
    brand: 'Plasencia',
    vitola: 'travesia',
    size: '6.5x54',
    evidence: 'catalogue label K5-PSA6554',
  },
  {
    brand: 'Plasencia',
    vitola: 'guajiro',
    size: '5.5x54',
    evidence: 'catalogue label K5-PSA5554-BP',
  },
  // Punch Clasico / Gran Puro sizes
  { brand: 'Punch', vitola: 'pita', size: '6.1x50', evidence: 'catalogue label K5-PUA6150' },
  { brand: 'Punch', vitola: 'pitas', size: '6.1x50', evidence: 'catalogue label KB-PUA6150' },
  { brand: 'Punch', vitola: 'elite', size: '5.2x45', evidence: 'catalogue label K5-PUA5245' },
  { brand: 'Punch', vitola: 'champion', size: '4.5x60', evidence: 'catalogue label K5-PUA4560' },
  { brand: 'Punch', vitola: 'champions', size: '4.5x60', evidence: 'catalogue label KB-PUA4560' },
  { brand: 'Punch', vitola: 'rancho', size: '5.5x54', evidence: 'catalogue label K5-PUH5554' },
  // Illusione Epernay vitolas are shape names in French
  {
    brand: 'Illusione',
    vitola: 'le ferme',
    size: '5.2x48',
    evidence: 'catalogue label K5-ILE5248',
  },
  {
    brand: 'Illusione',
    vitola: 'le grande',
    size: '6.0x46',
    evidence: 'catalogue label K5-ILE6046',
  },
  {
    brand: 'Illusione',
    vitola: 'le monde',
    size: '6.2x52',
    evidence: 'catalogue label K5-ILE6252',
  },
  {
    brand: 'Illusione',
    vitola: 'le taureau',
    size: '5.5x56',
    evidence: 'catalogue label K5-ILE5556',
  },
  {
    brand: 'Illusione',
    vitola: 'le petit',
    size: '4.5x44',
    evidence: 'catalogue label K5-ILE4544',
  },
  // AJ Fernandez Last Call sizes are Spanish diminutives
  {
    brand: 'AJ Fernandez',
    vitola: 'chiquitas',
    size: '3.5x50',
    evidence: 'catalogue label K5-SOL3550-H',
  },
  {
    brand: 'AJ Fernandez',
    vitola: 'corticas',
    size: '4.0x52',
    evidence: 'catalogue label K5-SOL4052-H',
  },
  {
    brand: 'AJ Fernandez',
    vitola: 'geniales',
    size: '4.5x48',
    evidence: 'catalogue label K5-SOL4548-H',
  },
  {
    brand: 'AJ Fernandez',
    vitola: 'pequenas',
    size: '5.0x46',
    evidence: 'catalogue label K5-SOL5046-H',
  },
  {
    brand: 'AJ Fernandez',
    vitola: 'flaquitas',
    size: '6.0x46',
    evidence: 'catalogue label K5-SOL6046-H',
  },
  // RoMa Craft CroMagnon sizes
  {
    brand: 'ROMA CRAFT',
    vitola: 'anthropology',
    size: '5.7x46',
    evidence: 'catalogue label K5-RCP5746',
  },
  {
    brand: 'ROMA CRAFT',
    vitola: 'cranium',
    size: '6.0x54',
    evidence: 'catalogue label K5-RCP6054',
  },
  {
    brand: 'ROMA CRAFT',
    vitola: 'knuckle dragger',
    size: '4.0x52',
    evidence: 'catalogue label K5-RCA4052',
  },
  { brand: 'ROMA CRAFT', vitola: 'mode 5', size: '5.0x50', evidence: 'catalogue label K5-RCP5050' },
  {
    brand: 'ROMA CRAFT',
    vitola: 'pestera muierilor',
    size: '4.0x46',
    evidence: 'catalogue label K5-RCP4046',
  },
  // Drew Estate MUWAT Kentucky Fire Cured sizes are quoted nicknames
  {
    brand: 'Drew Estate',
    vitola: 'chunky',
    size: '4.0x46',
    evidence: 'catalogue label K5-MUK4046',
  },
  {
    brand: 'Drew Estate',
    vitola: 'fat molly',
    size: '5.0x56',
    evidence: 'catalogue label K5-MUK5056',
  },
  {
    brand: 'Drew Estate',
    vitola: 'just a friend',
    size: '6.0x52',
    evidence: 'catalogue label K5-MUK6052',
  },
  {
    brand: 'Drew Estate',
    vitola: 'ponies',
    size: '4.0x32',
    evidence: 'catalogue label KB-MUK4032-50',
  },
  // La Flor Dominicana shaped vitolas
  {
    brand: 'La Flor Dominicana',
    vitola: 'chisel',
    size: '6.0x54',
    evidence: 'catalogue label K5-LFA6054-C',
  },
  {
    brand: 'La Flor Dominicana',
    vitola: 'chiselito',
    size: '5.0x44',
    evidence: 'catalogue label K5-LFD5044-M',
  },
  {
    brand: 'La Flor Dominicana',
    vitola: 'valiente',
    size: '6.2x60',
    evidence: 'catalogue label K5-LFB6260',
  },
  // Perdomo / Joya / Oliva / All Saints / La Aroma / JC Newman named sizes
  { brand: 'Perdomo', vitola: 'epicure', size: '6.0x54', evidence: 'catalogue label K5-PEC6054' },
  {
    brand: 'Joya de Nicaragua',
    vitola: 'consul',
    size: '4.5x52',
    evidence: 'catalogue label K5-JDN4552',
  },
  {
    brand: 'Joya de Nicaragua',
    vitola: 'gran consul',
    size: '4.7x60',
    evidence: 'catalogue label K5-JDN4760',
  },
  {
    brand: 'Oliva',
    vitola: 'special figurado',
    size: '6.0x60',
    evidence: 'catalogue label K5-OLV6060-F',
  },
  {
    brand: 'All Saints',
    vitola: 'huge',
    size: '6.0x60',
    evidence: 'catalogue label (All Saints Huge)',
  },
  {
    brand: 'All Saints',
    vitola: 'mitre',
    size: '5.0x54',
    evidence: 'catalogue label (All Saints Mitre)',
  },
  {
    brand: 'All Saints',
    vitola: 'commandant',
    size: '6.5x52',
    evidence: 'catalogue label (All Saints Commandant)',
  },
  {
    brand: 'All Saints',
    vitola: 'berkley',
    size: '5.5x50',
    evidence: 'catalogue label (All Saints Berkley)',
  },
  {
    brand: 'La Aroma de Cuba',
    vitola: 'monarch',
    size: '6.0x52',
    evidence: 'catalogue label K5-LDC6052',
  },
  {
    brand: 'JC Newman',
    vitola: 'mighty mighty',
    size: '6.2x60',
    evidence: 'catalogue label (Brick House Mighty Mighty)',
  },
  // Nickname vitolas observed on live sale pages (2026-12 audit): the word
  // is the size's marketing name, so it must not ride into the line.
  { brand: 'Rocky Patel', vitola: 'fifty five', size: '5.5x55', evidence: 'catalogue label KB-RP25555-20-B' },
  { brand: 'Drew Estate', vitola: 'gran templar', size: '6.0x50', evidence: 'catalogue label KB-DER6050-20-B' },
  { brand: 'Romeo y Julieta', vitola: 'exhibicion', size: '6.0x50', evidence: 'catalogue label KB-ROA6050-10-QA1' },
  { brand: 'Crowned Heads', vitola: 'topes', size: '4.8x56', evidence: 'catalogue label KB-CHI4856-21-QA1' },
  { brand: 'Crowned Heads', vitola: 'edmundo', size: '5.3x52', evidence: 'catalogue label KB-CHO5352-21-QA1' },
  { brand: 'Crowned Heads', vitola: 'magicos', size: '4.5x52', evidence: 'catalogue label KB-CHL4552-21-QA1' },
  { brand: 'Crowned Heads', vitola: 'dukes', size: '5.5x54', evidence: 'catalogue label KB-CHL5554-21-QA1' },
  { brand: 'Don Diego', vitola: 'babies', size: '5.2x33', evidence: 'catalogue label KB-DDO5233-QA1' },
  { brand: 'Zino Platinum', vitola: 'grand master', size: '5.5x52', evidence: 'catalogue label KB-ZPS5552-20-B' },
  { brand: 'Ferio Tego', vitola: 'epicure', size: '5.0x50', evidence: 'catalogue label KB-FMP5050-20-B' },
  { brand: 'Joya de Nicaragua', vitola: 'la niveladora', size: '6.0x52', evidence: 'catalogue label KB-JDA6052' },
  { brand: 'Penn Standard', vitola: 'delicado', size: '5.6x46', evidence: 'catalogue label KB-PNG5646' },
  { brand: 'Penn Standard', vitola: '942', size: '9.0x42', evidence: 'catalogue label KB-PNS9042-20-B (9x42)' },
  { brand: 'Romeo y Julieta', vitola: 'clemenceau', size: '6.0x50', evidence: 'catalogue label KB-ROA6050-T-10-QA1' },
  { brand: 'Aging Room', vitola: 'rapido', size: '5.0x48', evidence: 'catalogue label KB-BBS5048 (sale census)' },
  { brand: 'Romeo by Romeo y Julieta', vitola: 'piramides', size: '6.1x52', evidence: 'catalogue label KB-ROY6152-QA1 (sale census)' },
];

// Brand-scoped vitolas by brandKey, split into single words and phrases. Built
// once, at load, the same way the line override table is. Each brand is also
// registered under its space-squashed key ("JC Newman" vs the directory's
// "J.C. Newman"), because a title's leading brand may be spelled either way.
const BRAND_VITOLAS = (() => {
  const map = new Map();
  for (const entry of BRAND_VITOLA_ENTRIES) {
    const keys = [brandKey(entry.brand), brandKey(entry.brand).replace(/ /g, '')];
    for (const key of keys) {
      if (!map.has(key)) map.set(key, { words: [], phrases: [] });
      const bucket = map.get(key);
      if (entry.vitola.includes(' ')) bucket.phrases.push(entry.vitola);
      else bucket.words.push(entry.vitola);
    }
  }
  return map;
})();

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
  let result = String(text == null ? '' : text)
      // Leading deal decoration ("~ Romeo 1875") is not part of the name.
      .replace(/^\s*[~:]\s*/, '')
      // Gift appendages joined onto sampler names ("… Sampler - + Cutter",
      // "… Series + Torch", "… Sampler and Wine Key", "… & Flask",
      // "… w/ Gift Box") describe the bundle, not the line.
      .replace(/\s*-\s*\+.*$/, ' ')
      .replace(/\s+\+\s+.*\b(?:torch|cutter|punch|lighter)\b.*$/i, ' ')
      .replace(/\s+(?:and|&|with|w\/)\s+(?:a\s+)?(?:free\s+)?.*\b(?:wine\s*key|flask)\b.*$/i, ' ')
      .replace(/\s+(?:w\/|with)\s+gift\s+box\s*$/i, ' ')
      .replace(/\s+gift\s+box\s*$/i, ' ')
      .replace(/\s+assorted\s+(?:ashtray|torch|cutter|lighter)\b.*$/i, ' ')
      .replace(/\s+treasure\s+box\s*$/i, ' ')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      // A mixed fraction is one dimension ("5 1/2x54", "7 1/2\" x 52"). It has
      // to go before the plain NxN rule, which would otherwise consume the
      // "2x54" tail and leave "5 1/" behind.
      .replace(/\b\d+(?:\s+|-\s*)\d+\s*\/\s*\d+\s*(?:"|“|”|'|‘|’|in(?:ches)?)?\s*[x×]\s*\d+\b/gi, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:"|“|”|'|‘|’|in(?:ches)?)\s*[x×]\s*\d+\b/gi, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*[x×]\s*\d+\b/g, ' ')
      // Packaging counts ("[Mazo/25]", "5pk", "20 Cigars", "Box of 10"). A packaging
      // word only counts when a quantity follows or it ends the name: "Box-Pressed"
      // is a shape, not a pack.
      .replace(
        /\b(?:box|mazo|mazos|tin|tins|bundle|bundles|wheel|wheels|pack|packs|pk|fiver|fivers|sampler|samplers)\b(?:\s*(?:of|\/)\s*\d+|\s+\d+)/gi,
        ' '
      )
      .replace(/\bset\s+of\s+\d+\b/gi, ' ')
      // "Collection II" at the end is the pack's edition number, not name.
      // This runs before the quantity rule below, which would eat the
      // word "Collection" and leave the numeral stranded.
      .replace(/\s+collections?\s+(?:i{1,3}|iv|2|3|4)\s*$/gi, ' ')
      // Quantity-led pack phrases sit mid-title ("Perdomo Connoisseur
      // 12-Cigar Sampler Collection Connecticut"): the whole phrase is
      // packaging, whatever wrapper word follows it.
      .replace(
        /\b\d+\s*[- ]?\s*cigars?\s+(?:(?:samplers?|flights?|collections?|assortments?|combos?|grips?|stackers?|sixers?)\s+)+/gi,
        ' '
      )
      .replace(/\b(?:samplers?|flights?)\s+(?:collections?|assortments?|combos?)\b/gi, ' ')
      .replace(/\bflights?\s+samplers?\b/gi, ' ')
      .replace(/\b(?:dime|quarter)\s+packs?\b/gi, ' ')
      .replace(/\bstacked\s+packs?\b/gi, ' ')
      // "5pk", "10-pack", "20ct" and "12-Cigar" put the quantity first. This
      // runs before the trailing-word rule, or "5-Pack" loses only "Pack".
      .replace(/\b\d+\s*[- ]?\s*(?:pk|packs?|ct|count)\b/gi, ' ')
      .replace(/\b\d+\s*[- ]?\s*(?:cigars?)\b/gi, ' ')
      // A digit-star rating ("5-Star", "15-Star") is not part of the line.
      .replace(/\s*\b\d+\s*-\s*star\b/gi, ' ')
      // "Fresh Packs" describes the packaging, not the line.
      .replace(/\bfresh\s*packs?\b/gi, ' ')
      .replace(/\b\d+\s*\/\s*\d+\b/g, ' ')
      // Trailing dash first: a dangling "-" would shield the word before it
      // from the end-anchored strip below ("Sampler - Box/6" leaves
      // "Sampler" once the pack count is gone).
      .replace(/\s*[-–—]\s*$/g, ' ');
  // Trailing pack phrases repeat ("Tubos Grip", "Sampler Collection",
  // "… Dime"), and a strip can leave a dangling connector or separator
  // behind ("… w/"), so peel until the name stops changing. "Selection"
  // is deliberately absent: it ends real lines ("Premium Selection").
  const trailingPack =
    /\b(?:box|mazo|mazos|tin|tins|bundle|bundles|wheel|wheels|packs?|pk|fivers?|samplers?|grip|gift|flights?|dime|collections?|assortments?|combos?|stackers?|sixers?|tubos?|deluxe|ultimate|treasure)\s*$/i;
  for (;;) {
    const next = result
      .replace(/\s*#\d+\s*$/, ' ')
      .replace(trailingPack, ' ')
      .replace(/\s+(?:w\/|and|&|with|\+)\s*$/i, ' ')
      .replace(/[\s\-–—,;:/"']+$/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (next === result) break;
    result = next;
  }
  // A quantity pack stripped from the front can leave its colon behind
  // ("3-Pack: …"), which is not part of the name either.
  return result.replace(/^[~:\-–—,;\/\s]+/, '').trim();
}

// Where a bare dimension ("6\"x52", "5.5 x 44") starts in a title, or -1.
// Hyphens normalised like vitolaIndex so offsets stay in original coords.
function dimensionIndexOf(text) {
  const lower = String(text || '')
    .toLowerCase()
    .replace(/([a-z])-([a-z])/g, '$1 $2');
  const match =
    /(?:^|[\s\-/(])\d+(?:\.\d+)?\s*(?:"|“|”|'|‘|’|in(?:ches)?)?\s*(?:x|×)\s*\d{2,3}(?=$|[\s\-/,)])/i.exec(
      lower
    );
  if (!match) return -1;
  const separator = match[0].length - match[0].replace(/^[\s\-/(["']/, '').length;
  return match.index + separator;
}

// Where the vitola starts in a cleaned name, or -1 when none is recognised.
//
// `options.avoidBrandWords` refuses a match that lands inside a leading brand name,
// which is how a house called "El Titan de Bronze" stops producing a line called
// "El". The brand list is supplied by the caller (see lineNameFor) because this
// file must not depend on src/model/brand.js.
// `options.onlyBrandScoped` skips the global tiers and considers only the
// brand-scoped quirky sizes: the catalogue-path cut in resolveParentLine
// must not saw a reviewed family name at an ordinary vitola word that
// happens to sit inside a sub-brand name ("Scratch Blends El Titan…").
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
    const separator = match[0].length - match[0].replace(/^[\s\-/(["']/, '').length;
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

  if (!opts.onlyBrandScoped) {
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
  }

  // Brand-scoped quirky sizes ("Ashton Classic Majesty"). The house is the
  // leading brand span the guard above already computes; outside that house
  // the same word is ordinary language and must not cut. Quote boundaries are
  // included because some houses quote their size names ("Fat Molly").
  if (opts.avoidBrandWords) {
    const span =
      typeof opts.avoidBrandWords === 'number' ? opts.avoidBrandWords : brandSpanFor(text);
    let quirky = null;
    if (span > 0) {
      const leading = brandKey(String(text).slice(0, span));
      quirky = BRAND_VITOLAS.get(leading) || BRAND_VITOLAS.get(leading.replace(/ /g, ''));
    }
    if (!quirky) {
      // The leading-brand span missed a punctuation variant ("EP Carrillo" for
      // "E.P. Carrillo"): fall back to a squashed-prefix match on the title.
      const squashedTitle = brandKey(text).replace(/ /g, '');
      for (const [key, bucket] of BRAND_VITOLAS) {
        if (squashedTitle.startsWith(key.replace(/ /g, ''))) {
          quirky = bucket;
          break;
        }
      }
    }
    if (quirky) {
      const escape = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      for (const phrase of quirky.phrases) {
        const pattern = new RegExp(
          '(?:^|[\\s\\-/(("])' + phrase.split(' ').map(escape).join('\\s+') + '(?:$|[\\s\\-/,)"])',
          'i'
        );
        const match = pattern.exec(lower);
        if (match && !insideBrand(match.index)) consider(match);
      }
      for (const word of quirky.words) {
        const pattern = new RegExp('(?:^|[\\s\\-/(("])' + escape(word) + '(?:$|[\\s\\-/,)"])', 'i');
        const match = pattern.exec(lower);
        if (match && !insideBrand(match.index)) consider(match);
      }
    }
  }

  // Cuban numbering ("No. 3", "No 2") is itself a size designation.
  if (!opts.onlyBrandScoped) {
    const numbered = /(?:^|[\s\-/(])no\.?\s*\d+(?=$|[\s\-/,)])/i.exec(lower);
    if (numbered && !insideBrand(numbered.index)) consider(numbered);
  }

  // Three-digit vitola codes ("Nub 460", "Flathead 660"). Four-digit years in a
  // line name ("Vintage 1990") are deliberately not treated as sizes. A bare
  // code is only a fallback: numbers also live inside line names (La Aurora
  // 107, La Aurora 100 Anos), so an obvious vitola word anywhere to the right
  // outranks one. Explicit numbering ("No. 3") above stays in the main tier.
  let bestCode = -1;
  const considerCode = match => {
    if (!match) return;
    const separator = match[0].length - match[0].replace(/^[\s\-/(["']/, '').length;
    const index = match.index + separator;
    if (bestCode === -1 || index < bestCode) bestCode = index;
  };
  const code = /(?:^|[\s\-/(])[1-9]\d{2}(?=$|[\s\-/,)])/i.exec(lower);
  if (!opts.onlyBrandScoped && code && !insideBrand(code.index)) considerCode(code);

  return best !== -1 ? best : bestCode;
}

// The product line a title belongs to: everything before its size qualifier.
//
// Returns '' when the title names no recognisable vitola, because a line purge
// built on a guess would hide products the user never pointed at. A bare
// dimension with only packaging after it is the one exception: the text
// before it is the line (see the fallback below).
//
// A vitola word inside a house's own name is not a size: "El Titan de Bronze"
// contains "titan", "Room 101" contains "room". Cutting there produced a line
// called "El" and a button offering to hide every El Titan de Bronze cigar as
// "El". The guard is a fact rather than a heuristic — the word is one the brand
// directory uses — so it needs no brand detection in the title.
// A trailing shape word ("Box-Pressed", "BP") comes off a derived line only
// when a wrapper word already differentiates it: in "Cain Nub Box-Pressed"
// the shape IS the distinguisher (reviewed), in "Oliva Serie O Maduro
// BOX-PRESSED" it is redundant. Mirrors resolveParentLine in lines.js.
const WRAPPER_TOKEN_SET_FOR_SHAPE = new Set(
  WRAPPER_WORDS.map(word => String(word).toLowerCase().replace(/[^a-z0-9]/g, ''))
);

// A trailing wrapper abbreviation expands to the word its spelled-out
// siblings carry ("Kristoff Hab." → "Kristoff Habano"), so the same line
// cannot split across two keys by spelling. Shared by both derivation
// paths (lines.js resolveParentLine and lineNameFor below).
const WRAPPER_ABBREV_EXPANSION = {
  hab: 'Habano',
  mad: 'Maduro',
  nat: 'Natural',
  conn: 'Connecticut',
};

function expandTrailingWrapperAbbrev(text) {
  return String(text || '').replace(
    /\b(hab|mad|nat|conn)\.?$/i,
    (match, token) => WRAPPER_ABBREV_EXPANSION[token.toLowerCase()] || match
  );
}

function stripTrailingShape(text) {
  const stripped = String(text || '')
    .replace(/\s*\b(?:bp|box[-\s]?pressed)\s*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return text;
  const hasWrapper = stripped
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .some(token => WRAPPER_TOKEN_SET_FOR_SHAPE.has(token.toLowerCase()));
  return hasWrapper ? stripped : text;
}

// The same abbreviation replacement for a name's leading brand, through the
// panel's brand index when one exists ("Penn Std Gold Standard" → "Penn
// Standard Gold Standard"). Without an index the text passes through.
function canonicalBrandPrefix(text) {
  try {
    const index = typeof brandIndex !== 'undefined' ? brandIndex : null;
    return index && typeof index.canonicalizeLeadingBrand === 'function'
      ? index.canonicalizeLeadingBrand(text)
      : text;
  } catch (_) {
    return text;
  }
}

// Whether any directory brand appears in the text, through the panel's
// brand index when one exists. A title-derived candidate with no brand in
// it is a retailer series name ("30-Rack Stacked Pack"), not a line.
// Without an index the question cannot be asked, so the text passes.
function hasDirectoryBrand(text) {
  try {
    const index = typeof brandIndex !== 'undefined' ? brandIndex : null;
    if (!index || typeof index.resolveTitle !== 'function') return true;
    if (index.resolveTitle(text)) return true;
    // Punctuation variants ("EP Carrillo" for "E.P. Carrillo") miss the
    // padded match above; a squashed prefix match still names the house.
    if (typeof index.names === 'function') {
      const squashedText = brandKey(text).replace(/ /g, '');
      return index
        .names()
        .some(name => squashedText.startsWith(brandKey(name).replace(/ /g, '')));
    }
    return false;
  } catch (_) {
    return true;
  }
}

// Whether a title-derived candidate is a retailer series prefix rather
// than a product line: no directory brand in it, and it wears the series
// shape (a digit-led pack phrase, or "… Stacked Pack"). A real brand the
// directory has not caught up with ("The Griffin's Classic") passes: its
// name is a proper-name sequence, not a pack phrase.
function isBrandlessSeriesCandidate(text) {
  if (hasDirectoryBrand(text)) return false;
  const t = String(text || '');
  return (
    /^\d+\s*[- ]?\s*(?:rack|pack|ct|count|cigars?)\b/i.test(t) || /\bstacked pack\b/i.test(t)
  );
}

function lineNameFor(rawName) {
  const cleaned = stripNameDecorations(
    String(rawName == null ? '' : rawName)
      .replace(/\s+/g, ' ')
      .trim()
  );
  if (!cleaned) return '';
  const canonicalCleaned = canonicalBrandPrefix(cleaned);
  const index = vitolaIndex(canonicalCleaned, { avoidBrandWords: true });
  if (index === 0) return '';
  if (index < 0) {
    // No vitola word survived stripping. Two narrower evidences can still
    // name the line, in order:
    //
    // 1. The title named its size as a bare dimension ("Rough Cuts
    //    Halfpint Natural (4.7\"x32)"): the text before it is the line,
    //    only when everything after it is packaging the stripper removes.
    //    A sampler or trailing edition word would otherwise publish a
    //    guessed line — or worse, the real family's key — from one bundle
    //    row. A dimension inside a leading brand name does not count, and
    //    a candidate that is only the brand is no line.
    // 2. The cleaned text itself ("Oliva Serie V Sampler" → "Oliva Serie
    //    V"): a directory brand leads it, more than the brand alone
    //    remains, no bundle wording survives stripping, and no second
    //    house is named. A mixed sampler keeps no line rather than
    //    minting one from its longest name.
    const raw = String(rawName == null ? '' : rawName);
    // "Collection" is absent on purpose: after stripping it survives only
    // as a name word ("Summer Collection"), never as packaging.
    const bundleWord = /\b(samplers?|assorted|flights?|megatron|throwdown)\b/i;
    const packEvidence =
      /\b(samplers?|flights?|collections?|assortments?|combos?|grips?|dime|stackers?|sixers?|fivers?|gift\s*box|tubos?)\b|\bbox\s+of\s+\d+|\d+\s*[- ]?\s*cigars?\b/i.test(
        raw
      );
    const at = dimensionIndexOf(raw);
    const span = brandSpanFor(raw);
    let dimensionLine = '';
    if (at > 0 && !(span > 0 && at < span) && !bundleWord.test(raw.slice(0, at))) {
      const suffix = stripNameDecorations(raw.slice(at))
        .replace(/^[^a-z0-9]+/i, '')
        .replace(/[^a-z0-9]+$/i, '');
      if (!suffix) {
        const candidate = stripNameDecorations(raw.slice(0, at))
          .replace(/[\s\-–—,;:/"'(]+$/, '')
          .trim();
        if (
          candidate &&
          /\s/.test(candidate.trim()) &&
          !VITOLA_WORDS.includes(brandKey(candidate)) &&
          !isBrandlessSeriesCandidate(candidate)
        ) {
          dimensionLine =
            typeof resolveParentLine === 'function'
              ? resolveParentLine(candidate, false)
              : candidate;
        }
      }
    }
    if (dimensionLine) return dimensionLine;
    // The cleaned-text fallback inherits the dimension suffix rule: when the
    // raw title states a dimension, text after it must clean to packaging
    // only, or the cleaned name still carries post-size words.
    const suffixClean =
      at <= 0 ||
      !stripNameDecorations(raw.slice(at))
        .replace(/^[^a-z0-9]+/i, '')
        .replace(/[^a-z0-9]+$/i, '');
    const cspan = brandSpanFor(canonicalCleaned);
    // A pack name that cleans down to the brand alone ("Oscar Valladares
    // Collection - Box of 12") still names its line: the raw title's pack
    // wording is the evidence, so the brand-only remainder is allowed.
    const brandOnlyPack = cspan > 0 && cspan === canonicalCleaned.length && packEvidence;
    // No directory brand leads the cleaned name ("Full & Fulsome … Grip",
    // "Hammersmith Combo Pack"): the pack wording in the raw title is the
    // evidence instead. Retailer series titles (digit-led "30-Rack …",
    // "… Stacked Pack") and curated bundles ("Best of …", "Build Your
    // Own …") name no single line, a stated dimension belongs to the
    // dimension fallback above, and a lone vitola word is a size.
    const cleanedTokens = canonicalCleaned.split(/[^A-Za-z0-9]+/).filter(Boolean);
    const spanlessPack =
      cspan === 0 &&
      at <= 0 &&
      packEvidence &&
      !/^\s*\d+\s*[- ]?\s*(?:rack|pack|ct|count|cigars?)\b/i.test(raw) &&
      !/\bstacked\s+pack\b/i.test(raw) &&
      !/^\s*(?:best\s+of|build\s+your\s+own|pick\s+your\s+own)\b/i.test(raw) &&
      (cleanedTokens.length > 1 || !VITOLA_WORDS.includes(brandKey(canonicalCleaned)));
    if (
      suffixClean &&
      ((cspan > 0 && (cspan < canonicalCleaned.length || brandOnlyPack)) || spanlessPack)
    ) {
      const rest = canonicalCleaned.slice(cspan).trim();
      const restTokens = rest
        .split(/[^A-Za-z0-9.]+/)
        .map(token => token.toLowerCase().replace(/[^a-z0-9]/g, ''))
        .filter(Boolean);
      // Origin words describe leaf, not line ("El Titan de Bronze
      // Nicaragua" is the brand alone); a remainder of only those is none.
      const originWords = new Set([
        'nicaragua',
        'nicaraguan',
        'dominican',
        'honduras',
        'honduran',
        'cuba',
        'cuban',
        'mexico',
        'mexican',
        'peru',
        'brazil',
        'indonesia',
        'philippines',
      ]);
      const onlyWrapperWords =
        restTokens.length > 0 &&
        restTokens.every(
          token => WRAPPER_TOKEN_SET_FOR_SHAPE.has(token) || originWords.has(token)
        );
      if (
        (rest || brandOnlyPack) &&
        !onlyWrapperWords &&
        !bundleWord.test(rest) &&
        !/\b(vs\.?|versus)\b/i.test(canonicalCleaned)
      ) {
        let multi = false;
        try {
          const idx = typeof brandIndex !== 'undefined' ? brandIndex : null;
          if (cspan > 0 && idx && typeof idx.brandsInTitle === 'function' && typeof idx.resolve === 'function') {
            const primary = idx.resolve(canonicalCleaned.slice(0, cspan), '');
            multi = idx.brandsInTitle(canonicalCleaned, primary).length > 0;
          }
        } catch (_) {}
        if (!multi) {
          return typeof resolveParentLine === 'function'
            ? resolveParentLine(canonicalCleaned, false)
            : canonicalCleaned;
        }
      }
    }
    return '';
  }
  // Re-strip the cut prefix: a packaging word that sat mid-title before the
  // vitola ("Ashton VSG Sampler Robusto") is trailing once cut.
  const cut = stripNameDecorations(canonicalCleaned.slice(0, index))
    .replace(/[\s\-–—,;:/"']+$/g, '')
    .replace(/\s+\d+(?:-\d+)?\+?\s+rated\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  // A shape word mid-name ("Florida Man Box Pressed Casa Antigua") is
  // packaging once more name follows it; a trailing shape stays for
  // stripTrailingShape to judge by the wrapper-word rule.
  const midShape = cut
    .replace(/\b(?:bp|box[-\s]?pressed)\b(?=\s+\S)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const result = expandTrailingWrapperAbbrev(stripTrailingShape(midShape));
  return isBrandlessSeriesCandidate(result) ? '' : result;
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
  // data-name omits the vitola size the title element carries
  // ("...Robusto (Box/10)" vs "...Robusto (5.2\"x52) - Box of 10"). Fall back
  // to the title text for whichever half the name did not parse, or the
  // Gauge/Length filters starve on pages whose names never carry a size.
  if (size.sizeGauge == null || size.sizeLength == null) {
    const fromTitle = parseSize(textOf(card.querySelector('.card-title')));
    if (size.sizeGauge == null) size.sizeGauge = fromTitle.sizeGauge;
    if (size.sizeLength == null) size.sizeLength = fromTitle.sizeLength;
  }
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

  // ---- src/model/brand.js ----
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
  'penn std': 'Penn Standard',
  'penn standard': 'Penn Standard',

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

  // Replace an abbreviated leading brand ("Penn Std Gold Standard") with
  // its declared spelling, so the same house cannot split a line family
  // across two keys. Already-canonical prefixes pass through unchanged,
  // as do punctuation variants ("JC Newman" for "J.C. Newman"): only a
  // genuinely different word sequence (an abbreviation) is rewritten.
  function canonicalizeLeadingBrand(text) {
    const str = String(text || '');
    if (!str) return str;
    const squashed = value => brandKey(value).replace(/ /g, '');
    const span = leadingBrandSpan(str);
    if (span > 0) {
      const resolved = resolve(str.slice(0, span), '');
      if (
        resolved &&
        resolved !== 'Unknown' &&
        squashed(str.slice(0, span)) !== squashed(resolved)
      ) {
        return resolved + str.slice(span);
      }
      return str;
    }
    const words = str.trim().split(/\s+/);
    for (let i = 1; i <= words.length; i++) {
      const declared = houseDisplay.get(houseKey(words.slice(0, i).join(' ')));
      if (!declared) continue;
      const consumed = words.slice(0, i).join(' ');
      if (squashed(consumed) === squashed(declared)) return str;
      const at = str.indexOf(consumed);
      return at === 0 ? declared + str.slice(consumed.length) : str;
    }
    return str;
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
    canonicalizeLeadingBrand,
    brandsInTitle,
    // Directory membership only. A fold target the directory does not publish
    // (Undercrown, Cigar Page) is a valid label but not a directory brand.
    has: raw => {
      const key = brandKey(raw);
      return byKey.has(key) || bySlug.has(brandSlug(raw));
    },
  };
}

  // ---- src/model/lines.js ----
// Product lines the storefront files under a more specific name than the line a
// smoker would use.
//
// The storefront publishes one parent product per wrapper variation, so the same
// family appears several times: "Rocky Patel The Edge Habano", "...Maduro",
// "...Corojo" and "...Connecticut". Wrapper variants are discrete lines, so a
// stated wrapper word stays part of the line (see lineForParentName). This table
// records the remaining reviewed decisions per parent name, verified one product
// at a time against the catalogue (see tests/unit/line-table.test.cjs).
//
// A key is the parent name exactly as the storefront writes it; the value is the
// line before any stated wrapper word is kept. Keys are compared with brandKey,
// so casing and punctuation drift cannot silently disable an entry. Names that
// are not listed use their own name after packaging and size decorations are
// removed.
//
// Entries also fix the storefront's own typos: "Macanduo" -> "Macanudo",
// "Quorom" -> "Quorum", "Swisher Sweet" -> "Swisher Sweets".

const LINE_OVERRIDES = {
  '1875 Romeo y Julieta': 'Romeo 1875',
  '2012 by Oscar Corojo': '2012 by Oscar',
  '2012 by Oscar Maduro': '2012 by Oscar',
  '2012 by Oscar Sumatra': '2012 by Oscar',
  "ADVentura Blue Eyed Jack's Revenge Maduro": "ADVentura Blue Eyed Jack's Revenge",
  'Aganorsa Leaf Aniversario Connecticut': 'Aganorsa Leaf Aniversario',
  'Aganorsa Leaf Aniversario Maduro': 'Aganorsa Leaf Aniversario',
  'Aganorsa Leaf La Validacion Connecticut': 'Aganorsa Leaf La Validacion',
  'Aganorsa Leaf La Validacion Corojo': 'Aganorsa Leaf La Validacion',
  'Aganorsa Leaf La Validacion Habano': 'Aganorsa Leaf La Validacion',
  'Aganorsa Leaf La Validacion Maduro': 'Aganorsa Leaf La Validacion',
  'Aganorsa Leaf New Cuba Connecticut': 'Aganorsa Leaf New Cuba',
  'Aganorsa Leaf New Cuba Corojo': 'Aganorsa Leaf New Cuba',
  'Aganorsa Leaf New Cuba Maduro': 'Aganorsa Leaf New Cuba',
  'Aganorsa Leaf Rare Leaf Maduro': 'Aganorsa Leaf Rare Leaf',
  'Aganorsa Leaf Signature Selection Maduro': 'Aganorsa Leaf Signature Selection',
  'Aging Room Core Connecticut': 'Aging Room Core',
  'AJ Fernandez Last Call Habano': 'AJ Fernandez Last Call',
  'AJ Fernandez Last Call Maduro': 'AJ Fernandez Last Call',
  'AJ Fernandez New World Cameroon': 'AJ Fernandez New World',
  'AJ Fernandez New World Connecticut': 'AJ Fernandez New World',
  'AJ Fernandez New World Oscuro': 'AJ Fernandez New World',
  'AJ Fernandez San Lotano Requiem Connecticut': 'AJ Fernandez San Lotano Requiem',
  'AJ Fernandez San Lotano Requiem Habano': 'AJ Fernandez San Lotano Requiem',
  'AJ Fernandez San Lotano Requiem Maduro': 'AJ Fernandez San Lotano Requiem',
  'Aksum Claro': 'Aksum',
  'Aksum Maduro': 'Aksum',
  'Alec Bradley Chunk Maduro': 'Alec Bradley Chunk',
  'Alec Bradley Project 40 Maduro': 'Alec Bradley Project 40',
  'Alec Bradley Texas Lancero': 'Alec Bradley Texas',
  'All Saints Dedicacion Habano': 'All Saints Dedicacion',
  'Arturo Fuente Chateau Natural': 'Arturo Fuente Chateau',
  'Arturo Fuente Claro Candela': 'Arturo Fuente Claro',
  'Arturo Fuente Hemingway Maduro': 'Arturo Fuente Hemingway',
  'Arturo Fuente Rosado Sungrown 52 Magnum R 52': 'Arturo Fuente Rosado Sungrown Magnum R',
  'Arturo Fuente Seleccion Dor': "Arturo Fuente Seleccion D'Oro",
  'Asylum 13 Medulla Maduro': 'Asylum 13 Medulla',
  'Asylum 13 Oblongata Maduro': 'Asylum 13 Oblongata',
  'Asylum 867 Zero Robusto': 'Asylum 867 Zero',
  'Asylum Insanity Later Maduro': 'Asylum Insanity Later',
  'Asylum Insidious Connecticut': 'Asylum Insidious',
  'Asylum Insidious Maduro': 'Asylum Insidious',
  'Asylum Schizo Maduro': 'Asylum Schizo',
  'Asylum Schizo Natural': 'Asylum Schizo',
  'Asylum Serenity Now Connecticut': 'Asylum Serenity Now',
  'Belstaff Shade': 'Belstaff Bugatti',
  'Belstaff Sun Grown': 'Belstaff Bugatti',
  'Bolivar Cofradia Oscuro': 'Bolivar Cofradia',
  'Bugatti B5 Dual Torch Lighter': '',
  'Build Your Own 10-Cigar Dime Pack: pick 10 different singles only $45': '',
  'Bush League All-Stars Samplers': '',
  'Cain Daytona Box-Pressed': 'Cain Daytona',
  'Cain Nub Habano by Oliva': 'Cain Nub Habano',
  'Cain Nub Maduro by Oliva': 'Cain Nub Maduro',
  'Caldwell 22 Minutes to Midnight Connecticut': 'Caldwell 22 Minutes to Midnight',
  'Caldwell 22 Minutes to Midnight Criollo': 'Caldwell 22 Minutes to Midnight',
  'Caldwell 22 Minutes to Midnight Habano': 'Caldwell 22 Minutes to Midnight',
  'Caldwell 22 Minutes to Midnight Maduro': 'Caldwell 22 Minutes to Midnight',
  "Caldwell Blind Man's Bluff Connecticut": "Caldwell Blind Man's Bluff",
  "Caldwell Blind Man's Bluff Maduro": "Caldwell Blind Man's Bluff",
  'Caldwell Long Live the Queen Maduro': 'Caldwell Long Live the Queen',
  'Caldwell Lost & Found Blue Collar Habano': 'Caldwell Lost & Found Blue Collar',
  'Caldwell Lost & Found Blue Collar Maduro': 'Caldwell Lost & Found Blue Collar',
  'Camacho Scorpion Fumas Connecticut': 'Camacho Scorpion Fumas',
  'Camacho Scorpion Fumas Sungrown': 'Camacho Scorpion Fumas',
  'Casa 1910 Mexigars Colorado': 'Casa 1910 Mexigars',
  'Casa Fernandez Miami Reserva Corojo': 'Casa Fernandez Miami Reserva',
  'Casa Fernandez Miami Reserva Maduro': 'Casa Fernandez Miami Reserva',
  "Chillin' Moose Bull Moose Maduro": "Chillin' Moose Bull Moose",
  'Class 34 Blend No. 06 Nicaraguan 4x60': 'Class 34 Blend No. 06 Nicaraguan',
  'Costa Sunglasses': '',
  'Crowned Heads Mil Dias Maduro': 'Crowned Heads Mil Dias',
  'Crux Epicure Habano': 'Crux Epicure',
  'Crux Epicure Maduro': 'Crux Epicure',
  'Crux Marblehead Maduro': 'Crux Marblehead',
  'Cuesta Rey Centenario Maduro': 'Cuesta Rey Centenario',
  'Curivari Reserve Limitada Cafe': 'Curivari Reserva Limitada Cafe',
  'Dapper El Borracho Maduro': 'Dapper El Borracho',
  'Dapper El Borracho Natural': 'Dapper El Borracho',
  'Dapper La Madrina Habano': 'Dapper La Madrina',
  'Dapper La Madrina Shade': 'Dapper La Madrina',
  'Davidoff Classic Dominican Maduro Primeros': 'Davidoff Classic Dominican Maduro',
  'Davidoff Classic Dominican Primeros': 'Davidoff Classic Dominican',
  'DBL El Final Cameroon': 'DBL El Final',
  'DBL El Final Connecticut': 'DBL El Final',
  'Dentuso Original Folding Knife': '',
  'Diesel Vintage Series Maduro': 'Diesel Vintage Series',
  'Dominican Overruns Cameroon': 'Dominican Overruns',
  'Dominican Overruns Connecticut': 'Dominican Overruns',
  'Dominican Overruns Habano': 'Dominican Overruns',
  'Dominican Overruns Maduro': 'Dominican Overruns',
  'Drew Estate Chateau Real Maduro': 'Drew Estate Chateau Real',
  'Drew Estate Cigarillos Tins': '',
  'Drew Estate Factory Smokes Connecticut Shade': 'Drew Estate Factory Smokes',
  'Drew Estate Factory Smokes Maduro Bundles': 'Drew Estate Factory Smokes',
  'Drew Estate Factory Smokes Sun Grown': 'Drew Estate Factory Smokes',
  'Drew Estate Factory Smokes Sweet': 'Drew Estate Factory Smokes',
  'Drew Estate Isla Del Sol Maduro': 'Drew Estate Isla Del Sol',
  'Drew Estate Isla Del Sol Sun Grown': 'Drew Estate Isla Del Sol',
  'Drew Estate Liga Undercrown Maduro': 'Drew Estate Liga Undercrown',
  'Drew Estate Liga Undercrown Shade': 'Drew Estate Liga Undercrown',
  'Dunbarton Red Meat Lovers Beef Stick': 'Dunbarton Red Meat Lovers',
  'Dunbarton Red Meat Lovers Filet Mignon': 'Dunbarton Red Meat Lovers',
  'Dunbarton Red Meat Lovers Ribeye': 'Dunbarton Red Meat Lovers',
  'E.P. Carrillo Essence Connecticut': 'E.P. Carrillo Essence',
  'E.P. Carrillo Essence Maduro': 'E.P. Carrillo Essence',
  'E.P. Carrillo Essence Sumatra': 'E.P. Carrillo Essence',
  'E.P. Carrillo Inch Maduro': 'E.P. Carrillo Inch',
  'El Galan Habano Campestre': 'El Galan Campestre',
  'El Titan de Bronze Seleccion de La Casa Connecticut': 'El Titan de Bronze Seleccion de La Casa',
  'El Titan de Bronze Seleccion de La Casa Habano': 'El Titan de Bronze Seleccion de La Casa',
  'El Titan de Bronze Seleccion de La Casa Maduro': 'El Titan de Bronze Seleccion de La Casa',
  'El Viejo Continente Maduro': 'El Viejo Continente',
  'Emilio Cigars Suave Maduro': 'Emilio Cigars Suave',
  'Espinosa Knuckle Sandwich Connecticut': 'Espinosa Knuckle Sandwich',
  'Espinosa Knuckle Sandwich Habano': 'Espinosa Knuckle Sandwich',
  'Espinosa Knuckle Sandwich Maduro': 'Espinosa Knuckle Sandwich',
  'Esteban Carreras 10 Anos Maduro': 'Esteban Carreras 10 Anos',
  'Esteban Carreras Bloodline Habano': 'Esteban Carreras Bloodline',
  'Esteban Carreras Bloodline Maduro': 'Esteban Carreras Bloodline',
  'Esteban Carreras Chupacabra Habano': 'Esteban Carreras Chupacabra',
  'Esteban Carreras Chupacabra Maduro': 'Esteban Carreras Chupacabra',
  'Esteban Carreras Covenant Maduro': 'Esteban Carreras Covenant',
  "Esteban Carreras Dictator's Hand Maduro": "Esteban Carreras Dictator's Hand",
  'Esteban Carreras Mr. Brownstone Maduro': 'Esteban Carreras Mr. Brownstone',
  'Esteban Carreras Mr. Brownstone Natural': 'Esteban Carreras Mr. Brownstone',
  'Excalibur Robusto 12-Cigar Fresh Packs': 'Hoyo de Monterrey Excalibur',
  'Factory Direct Reserva Habano': 'Factory Direct Reserva',
  'Ferio Tego Metropolitan Connecticut': 'Ferio Tego Metropolitan',
  'Ferio Tego Metropolitan Habano': 'Ferio Tego Metropolitan',
  'Ferio Tego Metropolitan Maduro': 'Ferio Tego Metropolitan',
  'Ferio Tego Metropolitan Selection Host': '',
  'Ferio Tego Metropolitan Selection Host Hobart Maduro': '',
  'Flor de las Antillas Maduro': 'Flor de las Antillas',
  'Flor de Oliva Gigante': 'Flor de Oliva',
  'Fugazi Cigar of the Year - Compare to Cuban Cohiba Behike': 'Fugazi Cigar of the Year',
  'Game by Garcia y Vega Cigarillos': 'Game by Garcia y Vega',
  'Gold Standard': 'Penn Standard Gold Standard',
  'Grande y Gordo Nicaragua Connecticut': 'Grande y Gordo Nicaragua',
  'Grande y Gordo Nicaragua Habano': 'Grande y Gordo Nicaragua',
  'Grande y Gordo Nicaragua Maduro': 'Grande y Gordo Nicaragua',
  'Graycliff Artisan Pinstripe Connecticut': 'Graycliff Artisan Pinstripe',
  'Graycliff Artisan Triple-Wrapper': '',
  'Graycliff Nicaragua Maduro': 'Graycliff Nicaragua',
  'Gurkha Crest Connecticut': 'Gurkha Crest',
  'Gurkha Crest Maduro': 'Gurkha Crest',
  'Gurkha Ghost Connecticut': 'Gurkha Ghost',
  'Gurkha Legend Maduro': 'Gurkha Legend',
  'Gurkha Master Select Maduro': 'Gurkha Master Select',
  'Gurkha Royal Challenge Connecticut': 'Gurkha Royal Challenge',
  'Gurkha Royal Challenge Maduro': 'Gurkha Royal Challenge',
  'Gurkha Triple Black Maduro': 'Gurkha Triple Black',
  'H. Upmann 1844 Vintage Cameroon': 'H. Upmann 1844 Vintage',
  'H. Upmann Nicaragua Heritage by AJ Fernandez Corona':
    'H. Upmann Nicaragua Heritage by AJ Fernandez',
  'Havana Q by Quorom': 'Havana Q by Quorum',
  'Hoyo de Monterrey Excalibur Maduro': 'Hoyo de Monterrey Excalibur',
  'HVC Cerro Maduro': 'HVC Cerro',
  'HVC Cerro Natural': 'HVC Cerro',
  'HVC Hot Cake Connecticut': 'HVC Hot Cake',
  'HVC Hot Cake Maduro': 'HVC Hot Cake',
  'HVC Seleccion No.1 Maduro': 'HVC Seleccion No.1',
  'Illusione Cigares Prive Corojo': 'Illusione Cigares Prive',
  'Illusione Classic Cruzado': 'Illusione Cruzado',
  'Illusione Gigantes Connecticut': 'Illusione Gigantes',
  'Illusione Original Documents Corojo': 'Illusione Original Documents',
  'Illusione Original Documents Habano': 'Illusione Original Documents',
  'Illusione Original Documents Maduro': 'Illusione Original Documents',
  'Illusione Rothchildes Connecticut': 'Illusione Rothchildes',
  'Jaime Garcia Reserva Especial Connecticut': 'Jaime Garcia Reserva Especial',
  'Jas Sum Kral Toothpick 2.0 Connecticut': 'Jas Sum Kral Toothpick 2.0',
  'Jas Sum Kral Tyrannical Buc Maduro': 'Jas Sum Kral Tyrannical Buc',
  'JFR 20th Anniversary Maduro': 'JFR 20th Anniversary',
  'JFR Lunatic Habano': 'JFR Lunatic',
  'JFR Lunatic Loco Maduro': 'JFR Lunatic Loco',
  'JFR Lunatic Maduro': 'JFR Lunatic',
  'Kristoff Kristania Maduro': 'Kristoff Kristania',
  'Kristoff Premium Selection Maduro': 'Kristoff Premium Selection',
  'Kristoff Premium Selection Natural': 'Kristoff Premium Selection',
  'Kristoff Signature Series PCA': 'Kristoff Signature Series',
  'La Aurora 100 Anos Connecticut Broadleaf': 'La Aurora 100 Anos',
  'La Aurora 100 Anos Corojo': 'La Aurora 100 Anos',
  'La Aurora Cazadores Claro': 'La Aurora Cazadores',
  'La Aurora Cazadores Maduro': 'La Aurora Cazadores',
  'La Aurora Preferidos 1903 Tubos': 'La Aurora Preferidos 1903',
  'La Flor Dominicana Air Bender Maduro': 'La Flor Dominicana Air Bender',
  'La Flor Dominicana Oro Natural': 'La Flor Dominicana Oro',
  'La Flor Dominicana Reserve Especial Maduro': 'La Flor Dominicana Reserve Especial',
  'La Flor Dominicana Suave (Old Packaging)': 'La Flor Dominicana Suave',
  'La Flor Dominicana Tins': 'La Flor Dominicana El Carajos',
  'La Flor Dominicana El Carajon': 'La Flor Dominicana El Carajos',
  'La Gloria Cubana Serie R Black Maduro': 'La Gloria Cubana Serie R Black',
  'La Gloria Cubana Serie R Esteli Maduro': 'La Gloria Cubana Serie R Esteli',
  'La Gloria Cubana Serie R Maduro': 'La Gloria Cubana Serie R',
  'La Gloria Cubana Serie R Natural': 'La Gloria Cubana Serie R',
  'La Gloria Cubana Serie S Maduro': 'La Gloria Cubana Serie S',
  'La Palina 90+ Rated 2nds Habano': 'La Palina 90+ Rated 2nds',
  'La Palina 90+ Rated 2nds Maduro': 'La Palina 90+ Rated 2nds',
  'Leaf by Oscar Connecticut': 'Leaf by Oscar',
  'Leaf by Oscar Corojo': 'Leaf by Oscar',
  'Leaf by Oscar Maduro': 'Leaf by Oscar',
  'Leaf by Oscar Sumatra': 'Leaf by Oscar',
  'Les Fines Lames Le Feu Brick': '',
  'Liga Privada Unico Serie Dirty Rat': 'Liga Privada Unico Serie',
  'M by Macanduo Espresso': 'M by Macanudo Espresso',
  'Mayflower Dawn of America Toro Tubo': 'Mayflower Dawn of America',
  'Ministry of Cigars': '',
  'Ministry of Cigars: Alec Bradley Project 40 Robusto': '',
  'Ministry of Cigars: Blackened M81 Grip': '',
  'Ministry of Cigars: Kristoff Vengeance Toro': '',
  'Ministry of Cigars: The Natural Prime Grip': '',
  'Ministry of Cigars: West Tampa Tobacco Co. Black Grip': '',
  'Montecristo 1935 Anniversary Edición Doble Diamante Red':
    'Montecristo 1935 Anniversary Edición Doble Diamante',
  'Montecristo Espada Conquistador': 'Montecristo Espada',
  'Montecristo White Toro': 'Montecristo White',
  'NACSA Overruns Connecticut': 'NACSA Overruns',
  'Nica Rustica by Drew Estate Connecticut Broadleaf': 'Nica Rustica by Drew Estate',
  'Nica Rustica by Drew Estate Connecticut Shade': 'Nica Rustica by Drew Estate',
  'Nicaraguan Overruns Connecticut': 'Nicaraguan Overruns',
  'Nicaraguan Overruns Habano': 'Nicaraguan Overruns',
  'Nicaraguan Overruns Maduro': 'Nicaraguan Overruns',
  'Nub Box-Pressed': '',
  'Nub Nuance Double Roast (Café Macchiato)': 'Nub Nuance Double Roast',
  'Nub Nuance Single Roast (Café Cappuccino)': 'Nub Nuance Single Roast',
  'Nub Nuance Triple Roast (Café Espresso)': 'Nub Nuance Triple Roast',
  'Nub Tubos': '',
  'Oakley Sunglasses': '',
  'Oliva 2nds Habano 2HAB': 'Oliva 2nds Habano',
  'Oliva Serie G Maduro': 'Oliva Serie G',
  'Oliva Serie O Maduro': 'Oliva Serie O',
  'Oliva Serie V Maduro': 'Oliva Serie V',
  'Oliva Serie V Melanio Maduro': 'Oliva Serie V Melanio',
  'Oliveros Gran Retorno Connecticut': 'Oliveros Gran Retorno',
  'Oliveros Gran Retorno Habano': 'Oliveros Gran Retorno',
  'Oliveros Gran Retorno Maduro': 'Oliveros Gran Retorno',
  'Oscar Valladares McFly Natural': 'Oscar Valladares McFly',
  'Oscar Valladares Super Fly Connecticut': 'Oscar Valladares Super Fly',
  'Padilla Fumas Connecticut': 'Padilla Fumas',
  'Padilla Fumas Habano': 'Padilla Fumas',
  'Padilla Fumas Maduro': 'Padilla Fumas',
  'Padilla La Terraza Connecticut': 'Padilla La Terraza',
  'Padilla La Terraza Maduro': 'Padilla La Terraza',
  'Padilla Reserva Oscuro': 'Padilla Reserva',
  'Padilla San Andres Dirty Dozen': 'Padilla San Andres',
  Partagas: 'Partagas Classic',
  'Partagas Maduro': 'Partagas Classic',
  'PDR 1878 Recordando a Santiago Maduro': 'PDR 1878 Recordando a Santiago',
  'PDR 1878 Recordando a Santiago Natural': 'PDR 1878 Recordando a Santiago',
  'PDR 1878 Recordando a Santiago Sun Grown': 'PDR 1878 Recordando a Santiago',
  'Penn Standard Double Standard': '',
  'Penn Standard LE Stars &amp; Stripes Salamone': 'Penn Standard LE Stars & Stripes',
  'Perdomo 20th Anniversary Connecticut': 'Perdomo 20th Anniversary',
  'Perdomo 20th Anniversary Maduro': 'Perdomo 20th Anniversary',
  'Perdomo 20th Anniversary Sun Grown': 'Perdomo 20th Anniversary',
  'Perdomo 30th Anniversary Connecticut': 'Perdomo 30th Anniversary',
  'Perdomo 30th Anniversary Maduro': 'Perdomo 30th Anniversary',
  'Perdomo 30th Anniversary Sun Grown': 'Perdomo 30th Anniversary',
  'Perdomo Champagne': 'Perdomo Reserve Champagne',
  'Perdomo Double Aged 12 Year Vintage Connecticut': 'Perdomo Double Aged 12 Year Vintage',
  'Perdomo Double Aged 12 Year Vintage Maduro': 'Perdomo Double Aged 12 Year Vintage',
  'Perdomo Double Aged 12 Year Vintage Sun Grown': 'Perdomo Double Aged 12 Year Vintage',
  'Perdomo Habano Bourbon Barrel-Aged Connecticut': 'Perdomo Habano Bourbon Barrel-Aged',
  'Perdomo Habano Bourbon Barrel-Aged Maduro': 'Perdomo Habano Bourbon Barrel-Aged',
  'Perdomo Habano Bourbon Barrel-Aged Sun Grown': 'Perdomo Habano Bourbon Barrel-Aged',
  'Perdomo Inmenso Seventy Maduro': 'Perdomo Inmenso Seventy',
  'Perdomo Legacy Connecticut': 'Perdomo Legacy',
  'Perdomo Legacy Maduro': 'Perdomo Legacy',
  'Perdomo Legacy Shade Grown': 'Perdomo Legacy',
  'Perdomo Lot 23 Connecticut': 'Perdomo Lot 23',
  'Perdomo Lot 23 Maduro': 'Perdomo Lot 23',
  'Perdomo Lot 23 Natural Sun Grown': 'Perdomo Lot 23',
  'Perdomo Reserve 10th Anniversary Box-Pressed Maduro':
    'Perdomo Reserve 10th Anniversary Box-Pressed',
  'Perdomo Reserve 10th Anniversary Box-Pressed Sun Grown':
    'Perdomo Reserve 10th Anniversary Box-Pressed',
  'Pichardo Clasico Maduro': 'Pichardo Clasico',
  'Pichardo Clasico Natural': 'Pichardo Clasico',
  'Pichardo Clasico Sumatra': 'Pichardo Clasico',
  'Plasencia Alma Fuerte Colorado': 'Plasencia Alma Fuerte',
  'Punch Clasico Maduro': 'Punch Clasico',
  'Punch Knuckle Buster Maduro': 'Punch Knuckle Buster',
  'Punch Knuckle Buster Shade': 'Punch Knuckle Buster',
  'Pure Craft Salomon': 'Pure Craft',
  'Puros Indios Connecticut': 'Puros Indios',
  'Puros Indios Habano': 'Puros Indios',
  'Puros Indios Maduro': 'Puros Indios',
  'Quesada Reserva Privada Oscuro': 'Quesada Reserva Privada',
  'Rare Fare Friday! Log in for Page Plus exclusive pricing.': '',
  'Ray-Ban Sunglasses': '',
  'Rocky Patel Catch 22 Connecticut': 'Rocky Patel Catch 22',
  'Rocky Patel Shade Connecticut': 'Rocky Patel Shade',
  'Rocky Patel Special-Aged Tubo': '',
  'Rocky Patel The Edge 2nds Connecticut': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge 2nds Corojo': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge 2nds Habano': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge 2nds Maduro': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge 2nds Sumatra': 'Rocky Patel The Edge 2nds',
  'Rocky Patel The Edge Connecticut': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Connecticut Robusto Extra': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Corojo': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Habano': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Maduro': 'Rocky Patel The Edge',
  'Rocky Patel The Edge Sumatra': 'Rocky Patel The Edge',
  'Rocky Patel Twentieth Cigars': 'Rocky Patel Twentieth',
  'RoMa Craft CroMagnon PA Broadleaf': 'RoMa Craft CroMagnon PA',
  'Romeo y Julieta Aniversario Connecticut': 'Romeo y Julieta Aniversario',
  'Saint Luis Rey Serie G Maduro': 'Saint Luis Rey Serie G',
  'Saint Luis Rey Serie G Natural': 'Saint Luis Rey Serie G',
  'Scratch Blends Retrohale Serie': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Retrohale Series #1 - (6"x52)': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Retrohale Series #2 - (6"x52)': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Retrohale Series #3 - (6"x52)': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Serie Retrohale: #1': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Serie Retrohale: #2': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Serie Retrohale: #3': 'Scratch Blends Serie Retrohale',
  'Scratch Blends Volume 1 - (5.2"x50)': 'Scratch Blends Volume 1',
  'Scratch Blends Volume 12 - (6"x54)': 'Scratch Blends Volume 12',
  'Scratch Blends Volume 13 - (6.5"x54)': 'Scratch Blends Volume 13',
  'Scratch Blends Volume 14 - (6"x54)': 'Scratch Blends Volume 14',
  'Scratch Blends Volume 15 - (6"x54)': 'Scratch Blends Volume 15',
  'Scratch Blends Volume 16 - (6.5"x55)': 'Scratch Blends Volume 16',
  'Scratch Blends Volume 17 - (6"x54)': 'Scratch Blends Volume 17',
  'Scratch Blends Volume 18 - (5"x56)': 'Scratch Blends Volume 18',
  'Scratch Blends Volume 2 - (6"x52)': 'Scratch Blends Volume 2',
  'Scratch Blends Volume 3 - (6"x52)': 'Scratch Blends Volume 3',
  'Scratch Blends Volume 7 - (6"x54) Box Pressed': 'Scratch Blends Volume 7',
  'Scratch Blends Volume 8 - (6"x56)': 'Scratch Blends Volume 8',
  'Scratch Blends Volume 9 - (6"x54)': 'Scratch Blends Volume 9',
  'Swisher Sweet Original': 'Swisher Sweets Original',
  'Tatuaje Cojonu 2015 Broadleaf': 'Tatuaje Cojonu 2015',
  'Tatuaje Cojonu 2018 Broadleaf': 'Tatuaje Cojonu 2018',
  'Tatuaje Nicaragua 7th Broadleaf': 'Tatuaje Nicaragua 7th',
  'The Oscar Connecticut': 'The Oscar',
  'The Oscar Habano': 'The Oscar',
  'The Oscar Maduro': 'The Oscar',
  'The Wise Man Corojo': 'The Wise Man',
  'The Wise Man Maduro': 'The Wise Man',
  'Tres Amigos Habano Dirty Dozen Pack': 'Tres Amigos Habano',
  'Vector Guardian': '',
  'Vega Magna': 'Casa Magna Vega',
  'Vega Magna Toro': 'Casa Magna Vega',
  'Warped Corto Maduro': 'Warped Corto',
  'Warped Isla del Cocodrilo Blanco': 'Warped Isla del Cocodrilo',
  'Wild Hunter by Oscar Oscuro': 'Wild Hunter by Oscar',
  'Yeti Rambler Tumbler': '',
};

// Lookup by the same comparator brand names use, built once.
const LINE_OVERRIDE_BY_KEY = (() => {
  const map = new Map();
  for (const [name, line] of Object.entries(LINE_OVERRIDES)) {
    map.set(brandKey(name), line);
  }
  return map;
})();

// Words that name a wrapper, normalised the way nameTokens below reads them.
// WRAPPER_WORDS lives in parse.js, which the build ships first; the guard keeps
// this file readable on its own if it is ever loaded outside that order.
const WRAPPER_TOKEN_SET = new Set(
  (typeof WRAPPER_WORDS !== 'undefined' ? WRAPPER_WORDS : []).map(word =>
    String(word)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
  )
);

function nameTokens(text) {
  return String(text == null ? '' : text)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

// Wrapper words the parent states that the reviewed line dropped, in the order
// the parent states them. "Oliva Serie G Maduro" reviewed as "Oliva Serie G"
// becomes "Oliva Serie G Maduro" again: the Maduro is a different line from the
// bare Serie G, and the title fallback (lineNameFor) already kept it that way.
function withWrapperWords(parentName, line) {
  if (!line) return line;
  const kept = new Set(nameTokens(line).map(token => token.toLowerCase()));
  const missing = [];
  for (const token of nameTokens(parentName)) {
    const key = token.toLowerCase();
    if (!WRAPPER_TOKEN_SET.has(key) || kept.has(key)) continue;
    kept.add(key);
    // Canonical case, so a lower-cased or shouted parent name does not leak
    // into the line ("Rocky Patel The Edge habano").
    missing.push(key.charAt(0).toUpperCase() + key.slice(1));
  }
  return missing.length ? line + ' ' + missing.join(' ') : line;
}

function resolveParentLine(parentName, keepWrapperWords) {
  const raw = cleanBrand(String(parentName == null ? '' : parentName))
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  // Check the stated name before stripping packaging. Some reviewed decisions are
  // "no line" precisely because the name says "Samplers" or "Tins".
  const name = stripNameDecorations(raw);
  if (!name) return '';
  // A trailing wrapper abbreviation expands to the word its spelled-out
  // siblings carry ("Kristoff Hab." → "Kristoff Habano"). Applied to the
  // name itself so wrapper re-append below sees the expanded token.
  const expandedName = expandTrailingWrapperAbbrev(name);
  const direct = LINE_OVERRIDE_BY_KEY.get(brandKey(raw));
  const line =
    direct !== undefined
      ? direct
      : (() => {
          const override = LINE_OVERRIDE_BY_KEY.get(brandKey(name));
          if (override !== undefined) return override;
          // No reviewed decision: trailing packaging words on the family
          // name itself describe the pack, not the line. Reviewed entries
          // above keep their exact values. A trailing shape word
          // ("Box-Pressed", "BP") is stripped only when a wrapper word
          // already differentiates the line: in "Cain Nub Box-Pressed"
          // (reviewed passthrough) the shape IS the distinguisher, in
          // "Oliva Serie O Maduro BOX-PRESSED" it is redundant.
          let cleanedLine = expandedName;
          // Trailing pack phrases repeat ("Flight Sampler", "Tubo
          // Sampler"); stripNameDecorations already took most, this
          // catches the rest (and "Gift", which only this path strips).
          const packTail =
            /\b(?:samplers?|flights?|tubos?|gift(?:\s+set)?|combos?|assortments?|collections?|dime|stackers?|sixers?)\s*$/i;
          while (packTail.test(cleanedLine)) {
            const next = cleanedLine
              .replace(packTail, '')
              .replace(/[\s\-–—,;:/"']+$/g, '')
              .replace(/\s+/g, ' ')
              .trim();
            if (next === cleanedLine) break;
            cleanedLine = next;
          }
          // Canonicalize an abbreviated leading brand ("Penn Std …") before
          // the cuts below, so brand-scoped vitola lookup and the published
          // key agree with the spelled-out siblings.
          cleanedLine = canonicalBrandPrefix(cleanedLine);
          // A trailing retailer rating ("90+ Rated", "92-95 Rated") is not
          // part of the line. Reviewed entries above keep theirs
          // ('La Palina 90+ Rated 2nds').
          cleanedLine = cleanedLine
            .replace(/\s+\d+(?:-\d+)?\+?\s+rated\b.*$/i, '')
            .replace(/\s+/g, ' ')
            .trim();
          const shapeStripped = cleanedLine
            .replace(/\s*\b(?:bp|box[-\s]?pressed)\s*$/gi, '')
            .replace(/\s+/g, ' ')
            .trim();
          if (
            shapeStripped &&
            nameTokens(shapeStripped).some(token => WRAPPER_TOKEN_SET.has(token.toLowerCase()))
          ) {
            cleanedLine = shapeStripped;
          }
          // A vitola nickname the catalogue baked into the family name
          // ("…Fifty-Five", "…Exhibicion", "…942") is a size, not line:
          // cut there, mirroring the title path. Reviewed entries above
          // are never cut (a line can legitimately end in "Magnum"), and
          // neither is a name whose remainder is only the brand plus the
          // vitola ("Rocky Patel Fifty-Five" is its own reviewed line).
          cleanedLine = cleanedLine
            .replace(/\s+/g, ' ')
            .trim();
          if (typeof vitolaIndex === 'function') {
            const at = vitolaIndex(cleanedLine, {
              avoidBrandWords: true,
              onlyBrandScoped: true,
            });
            if (at > 0) {
              const prefix = cleanedLine
                .slice(0, at)
                .replace(/[\s\-–—,;:/"']+$/g, '')
                .replace(/\s+/g, ' ')
                .trim();
              if (prefix.split(' ').filter(Boolean).length >= 3) {
                cleanedLine = prefix;
              }
            }
          }
          // A plain size word baked into the family name ("Camacho Corojo
          // Robusto", "… BOX-PRESSED Toro") is a size, not line. Only the
          // trailing word cuts, and only when at least two name tokens
          // remain, so a brand-plus-size name ("Rocky Patel Fifty-Five")
          // stands. Reviewed entries above already returned, never cut,
          // and neither does a numbered limited edition ("… LE #2 …
          // Toro"), which reviewers kept as its own line.
          if (
            typeof VITOLA_WORDS !== 'undefined' &&
            typeof VITOLA_PHRASES !== 'undefined' &&
            !/#\d/.test(cleanedLine)
          ) {
            for (;;) {
              const tokens = cleanedLine.split(/\s+/).filter(Boolean);
              let cut = 0;
              for (const phrase of VITOLA_PHRASES) {
                const words = phrase.split(' ');
                if (
                  tokens.length - words.length >= 2 &&
                  tokens.slice(-words.length).join(' ').toLowerCase() === phrase
                ) {
                  cut = words.length;
                  break;
                }
              }
              if (!cut && tokens.length > 2) {
                const last = tokens[tokens.length - 1].toLowerCase().replace(/[^a-z0-9]/g, '');
                if (VITOLA_WORDS.includes(last)) cut = 1;
              }
              if (!cut) break;
              cleanedLine = tokens.slice(0, tokens.length - cut).join(' ');
            }
            // Cutting the size can expose a trailing pack or shape word
            // ("… Sampler Robusto", "… Maduro BOX-PRESSED Toro"), and a
            // shape word mid-name ("Florida Man Box Pressed Casa
            // Antigua") is packaging once more name follows it. A
            // trailing shape stays for stripTrailingShape to judge.
            cleanedLine = stripNameDecorations(cleanedLine);
            cleanedLine = cleanedLine
              .replace(/\b(?:bp|box[-\s]?pressed)\b(?=\s+\S)/gi, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            cleanedLine = stripTrailingShape(cleanedLine);
          }
          return cleanedLine;
        })();
  return keepWrapperWords ? withWrapperWords(expandedName, line) : line;
}

// The line for a parent product name: the reviewed correction when there is one,
// otherwise the storefront's own name for the product family. A wrapper word the
// parent states stays part of the line, so wrapper variants are discrete lines.
function lineForParentName(parentName) {
  return resolveParentLine(parentName, true);
}

// The same resolution without the wrapper word. Only the panel's legacy purge
// check uses it, so a line hidden before wrapper variants were split stays
// hidden instead of silently reappearing.
function foldedLineForParentName(parentName) {
  return resolveParentLine(parentName, false);
}

  // ---- src/model/price.js ----
// Price arithmetic and the deal-tier reader.
//
// Two price kinds exist now and they are not interchangeable:
//   page  — what the listing shows.
//   cart  — what CigarPage actually charges, which a server-side adjustment
//           applies only after items are in the cart.
// Nothing here invents a cart price. When the tier is unknown the answer is
// "no tier", and the panel shows the page price.

// The live feed states a quantity tier in the deal headline for a minority of
// groups ("...price drops to $19.99 on 4+", "$15 each on 5+"). Flat prices and
// "from $X" ranges are not tiers, and returning null for them is correct.
function parseTierFromTitle(title) {
  const text = String(title == null ? '' : title)
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  const money = '(\\$\\s?\\d+(?:[.,]\\d+)?)';
  const qty = '(\\d+)';

  const fixed =
    text.match(
      new RegExp(money + '\\s*(?:each|apiece|per)\\s*(?:on|at|for)?\\s*' + qty + '\\+', 'i')
    ) ||
    text.match(
      new RegExp(money + '\\s*(?:each|apiece|per)?\\s*(?:on|at|for)\\s*' + qty + '\\s*\\+', 'i')
    );
  if (fixed) {
    return {
      kind: 'fixed',
      minQty: parseInt(fixed[2], 10),
      unitPrice: parseFloat(fixed[1].replace(/[^0-9.]/g, '')),
      evidence: fixed[0],
    };
  }

  const percent = text.match(
    new RegExp('(\\d+(?:\\.\\d+)?)\\s*%\\s*off[^0-9]{0,20}' + qty + '\\s*\\+', 'i')
  );
  if (percent) {
    return {
      kind: 'percent',
      minQty: parseInt(percent[2], 10),
      percentOff: parseFloat(percent[1]),
      evidence: percent[0],
    };
  }

  return null;
}

// Stated tier applied to an item's page price. Only whole quantities at or
// above the threshold qualify; below it the page price stands.
function tierUnitPrice(tier, pagePrice, qty) {
  if (!tier || !Number.isFinite(pagePrice)) return null;
  if (!Number.isFinite(qty) || qty < tier.minQty) return null;
  if (tier.kind === 'fixed') return tier.unitPrice;
  if (tier.kind === 'percent') return roundMoney(pagePrice * (1 - tier.percentOff / 100));
  return null;
}

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

// Per-stick price from a pack price. Returns null rather than dividing by a
// pack count the page did not state.
function perStickPrice(packPrice, packSize) {
  if (!Number.isFinite(packPrice) || !Number.isFinite(packSize) || packSize <= 0) return null;
  return roundMoney(packPrice / packSize);
}

// The cart line that corresponds to a probe, matched on the normalised SKU so
// a pack line is found even when the cart echoes a different name. A product
// id identifies the product, not the pack, so it is only a fallback when the
// candidate line carries no SKU to compare.
function findCartLine(cart, sku, productId) {
  const items = cart && cart.lineItems && cart.lineItems.physicalItems;
  if (!Array.isArray(items)) return null;
  const wanted = normalizeSku(sku);
  if (wanted) {
    const bySku = items.find(item => normalizeSku(item.sku) === wanted);
    if (bySku) return bySku;
  }
  if (productId != null) {
    const byId = items.filter(item => String(item.productId) === String(productId));
    if (!wanted) return byId.length === 1 ? byId[0] : null;
    const withoutSku = byId.filter(item => !normalizeSku(item.sku));
    return withoutSku.length === 1 ? withoutSku[0] : null;
  }
  return null;
}

// A cart probe is only believable when the cart still holds exactly the lines
// that were put there. Extra lines mean someone else's cart, so the price is
// not this item's price.
function cartProbeIsTrustworthy(before, after) {
  const count = cart => {
    const items = cart && cart.lineItems && cart.lineItems.physicalItems;
    return Array.isArray(items) ? items.length : 0;
  };
  return count(after) > count(before);
}

// The srcset candidate that actually has to load: the smallest one covering
// the target width (displayed CSS width × devicePixelRatio), or the largest
// when none covers it. Picking by displayed size keeps a retry from pulling
// a 2560w original for a 300px thumbnail. A candidate equal to excludeUrl is
// skipped: a retry must never re-select the resource that just failed.
function pickSrcsetUrl(srcset, targetWidth, excludeUrl) {
  const target = Number.isFinite(Number(targetWidth)) ? Number(targetWidth) : 0;
  let bestCover = null;
  let bestCoverWidth = Infinity;
  let largest = '';
  let largestWidth = -1;
  for (const part of String(srcset || '').split(',')) {
    const bits = part.trim().split(/\s+/);
    const url = bits[0];
    if (!url || url === excludeUrl) continue;
    const parsed = parseFloat(bits[1] || '');
    const width = Number.isFinite(parsed) ? parsed : 0;
    if (width > largestWidth) {
      largestWidth = width;
      largest = url;
    }
    if (width >= target && width < bestCoverWidth) {
      bestCoverWidth = width;
      bestCover = url;
    }
  }
  return bestCover || largest;
}

function formatStackMoney(value) {
  return '$' + roundMoney(value).toFixed(2);
}

// The price lines the panel always renders, in ascending order — lowest
// first, ties keeping cart-before-listed order. MSRP is not built here:
// it lives in its own node beside the price and stays exactly as the site
// shows it. A line exists only when its price is known — a cart price only
// once measured — except the listed price, which is the page's own number
// and is always known when the row parsed one. Measuring the cart strikes
// and unbolds the listed line, because the cart number supersedes it.
function buildPriceStack(input) {
  const options = input || {};
  const lines = [];
  const cartPrice = Number(options.cartPrice);
  const hasCart = Number.isFinite(cartPrice) && options.cartPrice != null;
  if (hasCart) {
    const percentOff = Number(options.cartPercentOff);
    const percentSuffix =
      Number.isFinite(percentOff) && percentOff >= 1 ? ' (-' + Math.round(percentOff) + '%)' : '';
    lines.push({
      kind: 'cart',
      label: 'Cart',
      amount: formatStackMoney(cartPrice) + (options.cartQty > 1 ? ' ea' : '') + percentSuffix,
      strike: false,
      bold: true,
    });
  }
  const listedPrice = Number(options.listedPrice);
  if (Number.isFinite(listedPrice) && options.listedPrice != null) {
    lines.push({
      kind: 'listed',
      label:
        typeof options.listedLabel === 'string' && options.listedLabel
          ? options.listedLabel
          : options.listedIsSpecial
            ? 'Special'
            : 'Listed',
      amount: formatStackMoney(listedPrice),
      strike: hasCart,
      bold: !hasCart,
    });
  }
  // Ascending by amount, lowest first. Ties keep the build order above
  // (cart before listed), via the explicit index tiebreak.
  const valueOf = line => (line.kind === 'cart' ? cartPrice : listedPrice);
  return lines
    .map((line, index) => ({ line, index, value: valueOf(line) }))
    .sort((a, b) => a.value - b.value || a.index - b.index)
    .map(entry => entry.line);
}

  // ---- src/model/price-cache.js ----
/* global module */
// A cache of decoded cart prices, scoped to the sale page that produced them.
//
// A decoded price does not belong to a SKU alone: the same pack can be $19.99
// on one sale page and $24.99 on the next, so the sale URL is part of the key.
// Query and hash are not: they carry pager and filter state, and splitting on
// them would fragment the cache across the page's own controls.
//
// Storage is best effort. A missing, expired, corrupt or full store reads as a
// miss, never as an error the panel has to handle.

const PRICE_CACHE_KEY = 'cigarpage-decoded-prices';
const PRICE_CACHE_VERSION = 1;
const PRICE_CACHE_MAX_SALES = 20;
const PRICE_CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;

// Origin plus pathname, or '' when the URL cannot identify a sale. A relative
// URL has no origin, so it is refused rather than scoped to the wrong site.
function saleScopeKey(url) {
  try {
    if (url && typeof url === 'object') {
      const origin = String(url.origin || '');
      const pathname = String(url.pathname || '');
      return origin && pathname ? origin + pathname : '';
    }
    const parsed = new URL(String(url == null ? '' : url));
    return parsed.origin + parsed.pathname;
  } catch (_) {
    return '';
  }
}

// A row SKU, a cart SKU and a cache key must agree, so this folds the same
// decorations normalizeSku folds: surrounding whitespace, leading underscores,
// and the -QARR suffix the deal pages carry but the catalogue does not.
function normalizePriceCacheSku(value) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/^_+/, '')
    .replace(/-QARR$/i, '')
    .trim();
}

function isPrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// One stored measurement. `at` fills in a missing timestamp for a fresh
// measurement; a stored timestamp is kept, so merging does not make an old
// entry look new. A read passes no fallback, so a stored entry without one is
// corruption rather than an ageless entry that could be reused forever.
function cleanEntry(raw, at) {
  if (!raw || typeof raw !== 'object') return null;
  const timestamp = raw.timestamp == null ? at : raw.timestamp;
  if (!isPrice(raw.unitPrice) || !isPrice(raw.pagePrice)) return null;
  if (!Number.isInteger(raw.qty) || raw.qty <= 0) return null;
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp < 0) return null;
  return {
    unitPrice: raw.unitPrice,
    pagePrice: raw.pagePrice,
    qty: raw.qty,
    timestamp,
  };
}

// Measurements are an object keyed by SKU or a list of { sku, ... }. The key in
// the object form wins so a caller can group rows by SKU without repeating it.
function measurementPairs(measurements) {
  if (!measurements) return [];
  if (Array.isArray(measurements)) {
    return measurements.map(item => [item && item.sku, item]);
  }
  if (typeof measurements !== 'object') return [];
  return Object.keys(measurements).map(key => [key, measurements[key]]);
}

// The stored sales map, or an empty one. Corrupt JSON or a shape this version
// does not understand discards the whole cache instead of guessing at its parts.
function readSales(storage) {
  try {
    const raw =
      storage && typeof storage.getItem === 'function' ? storage.getItem(PRICE_CACHE_KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const sales = parsed.sales;
    if (!sales || typeof sales !== 'object' || Array.isArray(sales)) return {};
    return sales;
  } catch (_) {
    return {};
  }
}

function saleTimestamp(sale) {
  const at = sale && sale.at;
  return typeof at === 'number' && Number.isFinite(at) ? at : 0;
}

// Keep the newest sale URLs. A sale page written now is never the one dropped
// unless the limit is zero, and callers cannot set that.
function pruneSales(sales, keep) {
  const scopes = Object.keys(sales);
  if (scopes.length <= keep) return;
  scopes.sort((a, b) => saleTimestamp(sales[b]) - saleTimestamp(sales[a]));
  for (const scope of scopes.slice(keep)) delete sales[scope];
}

// One write, then progressively smaller ones if the store is full. The newest
// sale URL is always the last one left, so a quota failure can only cost the
// older pages, never the measurement being written now.
function persistSales(storage, sales, entries) {
  const scopes = Object.keys(sales);
  const write = () => {
    try {
      storage.setItem(PRICE_CACHE_KEY, JSON.stringify({ version: PRICE_CACHE_VERSION, sales }));
      return true;
    } catch (_) {
      return false;
    }
  };

  if (write()) return { ok: true, entries, sales: scopes.length };

  while (scopes.length > 1) {
    let oldest = scopes[0];
    for (const scope of scopes) {
      if (saleTimestamp(sales[scope]) < saleTimestamp(sales[oldest])) oldest = scope;
    }
    delete sales[oldest];
    scopes.splice(scopes.indexOf(oldest), 1);
    if (write()) return { ok: true, entries, sales: scopes.length };
  }

  // A single page can still be too large. Report the miss; the next visit
  // decodes the prices again rather than the panel seeing a quota exception.
  return { ok: false, entries, sales: scopes.length };
}

// The measurements for one sale URL, filtered by age. An empty object is the
// only answer for a missing, expired or corrupt scope.
function readPriceCache(storage, url, now, ttlMs) {
  const scope = saleScopeKey(url);
  if (!scope) return {};
  const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const ttl =
    typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : PRICE_CACHE_TTL_MS;

  const sales = readSales(storage);
  const sale = sales[scope];
  if (
    !sale ||
    typeof sale !== 'object' ||
    Array.isArray(sale) ||
    !sale.entries ||
    typeof sale.entries !== 'object' ||
    Array.isArray(sale.entries)
  ) {
    return {};
  }

  const entries = {};
  for (const key of Object.keys(sale.entries)) {
    const sku = normalizePriceCacheSku(key);
    const entry = cleanEntry(sale.entries[key]);
    if (!sku || !entry) continue;
    if (at - entry.timestamp > ttl) continue;
    entries[sku] = entry;
  }
  return entries;
}

// Replace one sale URL's measurements. Keys are normalised, invalid
// measurements are dropped, and an empty map clears the scope. Returns the
// entries actually offered to the store and whether it accepted them.
function writePriceCache(storage, url, entries, now, options) {
  const opts = options || {};
  const keep =
    Number.isInteger(opts.maxSales) && opts.maxSales > 0 ? opts.maxSales : PRICE_CACHE_MAX_SALES;
  const scope = saleScopeKey(url);
  const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const cleaned = mergePriceEntries({}, entries, at);
  if (!scope || !storage || typeof storage.setItem !== 'function') {
    return { ok: false, entries: cleaned, sales: 0 };
  }

  const sales = readSales(storage);
  if (Object.keys(cleaned).length) sales[scope] = { at, entries: cleaned };
  else delete sales[scope];
  pruneSales(sales, keep);
  return persistSales(storage, sales, cleaned);
}

// Existing measurements with fresh ones layered on top. A new measurement for a
// SKU replaces the old one outright: unit price and quantity are read together,
// so keeping one from each measurement would invent a discount nobody saw.
function mergePriceEntries(existing, measurements, now) {
  const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const merged = {};

  const previous = existing && typeof existing === 'object' ? existing : {};
  for (const key of Object.keys(previous)) {
    const sku = normalizePriceCacheSku(key);
    const entry = cleanEntry(previous[key]);
    if (sku && entry) merged[sku] = entry;
  }

  for (const pair of measurementPairs(measurements)) {
    const sku = normalizePriceCacheSku(pair[0]);
    const entry = cleanEntry(pair[1], at);
    if (sku && entry) merged[sku] = entry;
  }
  return merged;
}

// Read, merge and write one sale URL. Expired entries are not carried forward;
// only measurements still fresh enough to trust are preserved.
function mergePriceCache(storage, url, measurements, now, options) {
  const opts = options || {};
  const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const ttl =
    typeof opts.ttl === 'number' && Number.isFinite(opts.ttl) && opts.ttl >= 0
      ? opts.ttl
      : PRICE_CACHE_TTL_MS;
  const existing = readPriceCache(storage, url, at, ttl);
  const merged = mergePriceEntries(existing, measurements, at);
  const result = writePriceCache(storage, url, merged, at, opts);
  return { ok: result.ok, entries: merged, sales: result.sales };
}

// Only entries whose page price is the price the row shows now. Cents are the
// unit of comparison, so a float artefact does not hide a match, and a changed
// sale price hides every old measurement instead of reusing it.
function matchingPagePriceEntries(entries, pagePrice) {
  const matched = {};
  if (typeof pagePrice !== 'number' || !Number.isFinite(pagePrice)) return matched;
  const wanted = Math.round(pagePrice * 100);
  const source = entries && typeof entries === 'object' ? entries : {};
  for (const key of Object.keys(source)) {
    const sku = normalizePriceCacheSku(key);
    const entry = cleanEntry(source[key]);
    if (!sku || !entry) continue;
    if (Math.round(entry.pagePrice * 100) !== wanted) continue;
    matched[sku] = entry;
  }
  return matched;
}

// The source files are concatenated into the userscript's IIFE, but this module
// is also loaded directly by its unit test, so expose the same API when Node
// provides a CommonJS module object.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PRICE_CACHE_KEY,
    PRICE_CACHE_MAX_SALES,
    PRICE_CACHE_TTL_MS,
    saleScopeKey,
    normalizePriceCacheSku,
    readPriceCache,
    writePriceCache,
    mergePriceEntries,
    mergePriceCache,
    matchingPagePriceEntries,
  };
}

  // ---- src/model/sort.js ----
// Ordering for the Alphabetize action: brand first, then product name.
//
// The brand compared here is the canonical one the panel displays, not the raw
// `data-product-brand`. That matters because aliases fold a sub-brand into its
// house: sorting on the raw value would file "Acid" under A while the panel
// lists it under "Drew Estate", and the list would look unsorted against the
// Brand tab.

// Resolved products always come before unresolved ones, so the named brands stay
// together at the top instead of being split by an "Unknown" run.
const COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function compareProductEntries(a, b) {
  const left = a || {};
  const right = b || {};
  const leftUnknown = !left.brand || left.brand === 'Unknown';
  const rightUnknown = !right.brand || right.brand === 'Unknown';
  if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;

  const byBrand = COLLATOR.compare(String(left.brand || ''), String(right.brand || ''));
  if (byBrand !== 0) return byBrand;
  return COLLATOR.compare(String(left.name || ''), String(right.name || ''));
}

  // ---- src/model/index.js ----
// The enrichment index: the bridge between the two ID spaces.
//
// A category card identifies a parent product (data-product-id = SearchSpring
// uid). A deal row identifies a pack (data-entity-id + data-member-price-sku).
// Those two spaces never meet directly. SearchSpring's per-product variant list
// is the join: it maps every pack SKU back to its parent product and therefore
// to a brand.
//
// Unresolved IDs are recorded, never guessed. A product the index cannot place
// keeps brand null so the panel can say so.

function createEnrichmentIndex() {
  const productsById = new Map();
  const productsBySku = new Map();
  const variantsBySku = new Map();
  const productNamesBySku = new Map();
  const unresolved = new Set();
  let complete = false;
  let expected = 0;

  // Accepts either a raw SearchSpring hit or an already-normalised product, so
  // a cached index round-trips without being parsed twice. Returns whether a new
  // unique product was inserted: a repeated page must not look like progress,
  // or a short catalogue reports itself complete.
  function addHit(hit) {
    const product =
      hit &&
      hit.variants &&
      hit.layout === undefined &&
      hit.productId !== undefined &&
      hit.categories
        ? hit
        : parseSearchSpringHit(hit);
    if (!product || !product.productId) return false;
    const isNew = !productsById.has(product.productId);
    productsById.set(product.productId, product);
    const parentSku = normalizeSku(product.sku);
    if (parentSku) productsBySku.set(parentSku, product);
    for (const variant of product.variants || []) {
      if (!variant.sku) continue;
      // Keyed by the normalised SKU, the same form resolve() looks up: a raw
      // key would miss whenever the catalogue SKU carries a suffix the row
      // SKU does not (or the other way round).
      const key = normalizeSku(variant.sku);
      if (!key) continue;
      variantsBySku.set(key, {
        productId: product.productId,
        brand: product.brand,
        name: product.name,
        price: variant.price,
        msrp: variant.msrp,
        quantity: variant.quantity,
        available: variant.available,
        optionId: variant.optionId,
        optionValue: variant.optionValue,
        optionLabel: variant.optionLabel,
      });
      // A few catalogue SKUs are shared by two parents. Keep every candidate so
      // the row title can choose the right family instead of load order deciding.
      if (!productNamesBySku.has(key)) productNamesBySku.set(key, []);
      const candidates = productNamesBySku.get(key);
      if (!candidates.some(candidate => candidate.productId === product.productId)) {
        candidates.push({ productId: product.productId, name: product.name });
      }
    }
    return isNew;
  }

  // Local packs reuse the catalogue code+size under a different pack prefix:
  // K1- singles (K1-OLN5052-5-B) and KX- 10-packs (KX-ACL6056) are the K5-/KB-
  // sticks the catalogue lists. The meaningful tail (-M, -C, -BP) stays: it is
  // what separates the Maduro from the Natural variant.
  function singlesAliases(sku) {
    const key = normalizeSku(sku);
    const match = /^K(?:1|X)-(.+)$/i.exec(key);
    if (!match) return [];
    const rest = match[1].replace(/-5-B$/i, '');
    return ['K5-' + rest, 'KB-' + rest].filter(alias => normalizeSku(alias) !== key);
  }

  // A product row on any layout, resolved to a brand. `by` states what the
  // lookup used, so the panel can distinguish "site told us" from "index says".
  // `productId` is the parent the SKU belongs to, so a caller holding a pack SKU
  // can ask this index for that parent's variants.
  function resolve(row) {
    if (!row) return { brand: null, sku: null, productId: null, source: 'none' };

    if (row.brand) {
      return {
        brand: row.brand,
        sku: row.sku || null,
        productId: row.productId == null ? null : String(row.productId),
        source: 'dom',
      };
    }

    const rawSku = normalizeSku(row.sku);
    if (rawSku) {
      const variant = variantsBySku.get(rawSku);
      if (variant) {
        return {
          brand: variant.brand,
          sku: rawSku,
          productId: variant.productId,
          source: 'variant',
        };
      }
      const product = productsBySku.get(rawSku);
      if (product) {
        return {
          brand: product.brand,
          sku: rawSku,
          productId: product.productId,
          source: 'product',
        };
      }
      for (const alias of singlesAliases(rawSku)) {
        const aliasVariant = variantsBySku.get(alias);
        if (aliasVariant) {
          return {
            brand: aliasVariant.brand,
            sku: rawSku,
            productId: aliasVariant.productId,
            source: 'variant',
          };
        }
        const aliasProduct = productsBySku.get(alias);
        if (aliasProduct) {
          return {
            brand: aliasProduct.brand,
            sku: rawSku,
            productId: aliasProduct.productId,
            source: 'product',
          };
        }
      }
      unresolved.add('sku:' + rawSku);
      return { brand: null, sku: rawSku, productId: null, source: 'unresolved' };
    }

    const id = row.productId == null ? '' : String(row.productId);
    if (id) {
      const product = productsById.get(id);
      if (product) {
        return { brand: product.brand, sku: product.sku || null, productId: id, source: 'uid' };
      }
      unresolved.add('id:' + id);
      return { brand: null, sku: null, productId: null, source: 'unresolved' };
    }

    unresolved.add('row:unknown');
    return { brand: null, sku: null, productId: null, source: 'unresolved' };
  }

  // The pack-level option list for a parent product, used when a category card
  // is expanded into its variants.
  function variantsFor(productId) {
    const product = productsById.get(String(productId));
    return product ? product.variants : [];
  }

  // The canonical product behind a parent ID, for callers that need its name.
  function productFor(productId) {
    return productsById.get(String(productId)) || null;
  }

  // The parent product a pack SKU belongs to, or '' when it cannot be identified.
  // When a SKU is shared, the row title chooses between the candidate parents.
  //
  // The parent's `name` is the storefront's own title for the product family —
  // "Oliva Serie V Melanio" — which is what a shopper calls the line. A row's own
  // title carries the size and packaging on top of it, so the family name is the
  // better authority when the catalogue knows the pack.
  // Choose among shared-SKU candidate parents by how much of the row title
  // each name accounts for. An ambiguous SKU with no matching title is not
  // evidence for any parent.
  function pickCandidateByTitle(candidates, title) {
    const titleKey = brandKey(title);
    if (!titleKey) return '';
    let best = null;
    let bestScore = 0;
    for (const candidate of candidates) {
      const nameKey = brandKey(candidate.name);
      if (!nameKey) continue;
      const score =
        titleKey === nameKey
          ? nameKey.length + 1
          : titleKey.startsWith(nameKey + ' ')
            ? nameKey.length
            : 0;
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    return best && best.name ? best.name : '';
  }

  function productNameForSku(sku, title) {
    const key = normalizeSku(sku);
    if (!key) return '';
    const candidates = productNamesBySku.get(key) || [];
    if (candidates.length === 1) return candidates[0].name || '';
    if (candidates.length > 1) return pickCandidateByTitle(candidates, title);
    const variant = variantsBySku.get(key);
    if (variant && variant.name) return variant.name;
    const product = productsBySku.get(key);
    if (product && product.name) return product.name;
    for (const alias of singlesAliases(key)) {
      const aliasCandidates = productNamesBySku.get(alias) || [];
      if (aliasCandidates.length === 1) return aliasCandidates[0].name || '';
      if (aliasCandidates.length > 1) {
        // Shared alias SKU: the title chooses, as on the exact path. Falling
        // back to the last-loaded variant here picks whichever product was
        // indexed last, which can be a different family entirely.
        const picked = pickCandidateByTitle(aliasCandidates, title);
        if (picked) return picked;
      }
      const aliasVariant = variantsBySku.get(alias);
      if (aliasVariant && aliasVariant.name) return aliasVariant.name;
      const aliasProduct = productsBySku.get(alias);
      if (aliasProduct && aliasProduct.name) return aliasProduct.name;
    }
    return '';
  }

  return {
    addHit,
    resolve,
    variantsFor,
    productFor,
    productNameForSku,
    get size() {
      return productsById.size;
    },
    get variantSize() {
      return variantsBySku.size;
    },
    get unresolved() {
      return [...unresolved];
    },
    get complete() {
      return complete;
    },
    get expected() {
      return expected;
    },
    markStarted(count) {
      expected = Number(count) || 0;
    },
    markComplete() {
      complete = true;
    },
  };
}

// The cache shape for one catalogue product.
//
// The parsed hit is ~4 KB and the catalogue is 2,537 parents, so the full index
// (~10 MB) cannot be written to sessionStorage at all: the write throws and the
// cache silently never exists. Only the fields resolution and row labelling read
// are kept, which is a few hundred bytes per product. Variants are positional
// (`[sku, productId, optionLabel]`) because their field names would otherwise be
// repeated thousands of times; `expandCompactIndexProduct` restores the object.
function compactIndexProduct(product) {
  if (!product || !product.productId) return null;
  return {
    productId: String(product.productId),
    sku: String(product.sku || ''),
    name: String(product.name || ''),
    brand: String(product.brand || ''),
    categories: Array.isArray(product.categories) ? product.categories.slice() : [],
    variants: (product.variants || []).map(variant => [
      String(variant.sku || ''),
      variant.productId == null ? String(product.productId) : String(variant.productId),
      String(variant.optionLabel || ''),
    ]),
  };
}

// The inverse of compactIndexProduct, so a cache hit feeds addHit the same shape
// a fresh API hit does. Named variants are accepted too, for a cache written by
// an older build.
function expandCompactIndexProduct(compact) {
  if (!compact || !compact.productId) return null;
  return {
    productId: String(compact.productId),
    sku: String(compact.sku || ''),
    name: String(compact.name || ''),
    brand: String(compact.brand || ''),
    categories: Array.isArray(compact.categories) ? compact.categories.slice() : [],
    variants: (compact.variants || []).map(variant =>
      Array.isArray(variant)
        ? { sku: variant[0], productId: variant[1], optionLabel: variant[2] }
        : variant
    ),
  };
}

// The catalogue is 2,537 parents at 100 per page. Fetching it is 26 requests, so
// the loader is explicit about progress and about shortfall: a partial index is
// usable but must be reported, never presented as complete.
async function loadCatalogue(index, options) {
  const opts = options || {};
  const origin = opts.origin || 'https://h6158n.a.searchspring.io';
  const siteId = opts.siteId || 'h6158n';
  const perPage = 100;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const pause = Number(opts.pauseMs) >= 0 ? Number(opts.pauseMs) : 120;

  const url = page =>
    origin +
    '/api/search/search.json?siteId=' +
    encodeURIComponent(siteId) +
    '&resultsFormat=native&resultsPerPage=' +
    perPage +
    '&page=' +
    page;

  const first = await fetchJson(url(1));
  if (!first || !first.pagination) throw new Error('catalogue: unexpected response');
  index.markStarted(first.pagination.totalResults);

  let fetched = 0;
  const onHit = typeof opts.onHit === 'function' ? opts.onHit : null;
  const consume = payload => {
    const results = Array.isArray(payload.results) ? payload.results : [];
    for (const hit of results) {
      const product = parseSearchSpringHit(hit);
      if (index.addHit(product)) {
        fetched++;
        if (onHit) onHit(product);
      }
    }
    return results.length;
  };

  let pageSize = consume(first);
  if (onProgress) onProgress(fetched, first.pagination.totalResults);

  const totalPages = Math.max(1, Math.ceil(Number(first.pagination.totalResults) / perPage));
  for (let page = 2; page <= totalPages; page++) {
    if (pause) await delay(pause);
    let payload;
    try {
      payload = await fetchJson(url(page));
    } catch (err) {
      // One failed page leaves a hole; stop rather than pretend the rest covers.
      throw new Error(
        'catalogue: page ' + page + ' failed: ' + (err && err.message ? err.message : err)
      );
    }
    pageSize = consume(payload);
    if (onProgress) onProgress(fetched, first.pagination.totalResults);
    if (pageSize === 0) break;
  }

  // Completeness is unique products, not pages consumed: a repeated or short
  // page leaves the index incomplete and it must say so rather than mark itself
  // finished because the loop ran out of pages.
  const expectedTotal = Number(first.pagination.totalResults);
  const complete = fetched >= expectedTotal;
  if (complete) index.markComplete();
  return {
    fetched,
    expected: expectedTotal,
    complete,
  };
}

async function fetchJson(url) {
  const response = await fetch(url, {
    credentials: 'omit',
    // The panel marker exempts these paginated fetches from the site-pager
    // block, so the index can load alongside (or after) an armed fill.
    headers: { Accept: 'application/json', 'X-CP-Panel': '1' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

  // ---- src/adapters/dealList.js ----
// Deal page, list layout: tr.deals-card rows inside #grouped-list.
function createDealListAdapter() {
  return {
    layout: 'deal-list',
    // The only table on a deal page is #grouped-list, so scoping to it keeps
    // this from picking up unrelated rows.
    rows() {
      return Array.from(document.querySelectorAll('#grouped-list tr.deals-card'));
    },
    parse(row) {
      return parseDealRow(row);
    },
    hideTargetFor(row) {
      return row;
    },
    // A table row is already the appendable unit.
    wrapperFor(row) {
      return row;
    },
    // The deals feed states this group's exact product count, so a complete
    // listing is verifiable instead of guessed from scroll timing.
    expectedCount(group) {
      return group && Array.isArray(group.products) ? group.products.length : null;
    },
  };
}

  // ---- src/adapters/dealGrid.js ----
// Deal page, grid layout: article.card[data-member-price-sku].
//
// Each card sits inside its own `li.product`. The list item is the unit that
// must be hidden and moved: hiding the article alone leaves an empty cell, and
// sorting the article cannot reorder anything because every card is the only
// child of its own parent.
function createDealGridAdapter() {
  return {
    layout: 'deal-grid',
    rows() {
      // Recommendation carousels reuse the card shape; they are not rows of the
      // listing and must not be filtered, sorted or walked as if they were.
      return Array.from(document.querySelectorAll('article.card[data-member-price-sku]')).filter(
        card => !recommendationWrapperFor(card)
      );
    },
    parse(card) {
      return parseDealCard(card);
    },
    hideTargetFor(card) {
      return card.closest('li.product') || card.closest('[class*="col-"]') || card;
    },
    // The element that must be cloned to append another card of this layout.
    wrapperFor(card) {
      return card.closest('li.product') || card;
    },
    expectedCount(group) {
      return group && Array.isArray(group.products) ? group.products.length : null;
    },
  };
}

  // ---- src/adapters/categoryListing.js ----
// Category listing: article.card[data-product-id], infinite scroll, no brand,
// no SKU, no stock, no total count. Everything the filters need comes from the
// enrichment index, which is why the panel can run here at all.
//
// Cards are wrapped in `li.product`, so that is the unit to hide and move; see
// the note in dealGrid.js.
//
// Scope matters. The same `article.card[data-product-id]` shape is used by the
// recommendation carousels on the cart, 404 and home pages, and those are not
// listings: treating one as a category page made the panel append the whole
// 2,587-product catalogue to a 404. Only the site's real results containers count.
const CATEGORY_LISTING_SCOPE =
  '#searchspring-content, #product-listing-container, ul.productGrid.ss__results';

function categoryListingRoot(doc) {
  const d = doc || document;
  for (const root of d.querySelectorAll(CATEGORY_LISTING_SCOPE)) {
    if (root.querySelector('article.card[data-product-id]')) return root;
  }
  return null;
}

function createCategoryAdapter() {
  return {
    layout: 'category',
    rows() {
      const root = categoryListingRoot(document);
      if (!root) return [];
      return Array.from(root.querySelectorAll('article.card[data-product-id]'));
    },
    parse(card) {
      return parseCategoryCard(card);
    },
    hideTargetFor(card) {
      return card.closest('li.product') || card.closest('[class*="col-"]') || card;
    },
    wrapperFor(card) {
      return card.closest('li.product') || card;
    },
    // No published total: only scroll exhaustion is available, and this page has
    // no end, so the adapter never claims completeness.
    expectedCount() {
      return null;
    },
  };
}

  // ---- src/adapters/detect.js ----
// Layout detection and the shared infinite-scroll machinery.
//
// Detection is by selector, never by URL: CigarPage serves deal pages from
// extensionless paths and category pages from several nested shapes.

// Recommendation carousels render the same deal card shape but are not listings.
// Treating one as a deal grid made a 404 or cart page a pager target and could
// walk `?page=N` against a page that has no pages.
const DEAL_GRID_NON_LISTING =
  '.ss__carousel, .ss__recommendation, [class*="carousel"], [class*="recommend"]';

function recommendationWrapperFor(node) {
  return node && node.closest ? node.closest(DEAL_GRID_NON_LISTING) : null;
}

// The first card that belongs to a real deal listing, never a carousel.
function dealGridCard(doc) {
  const d = doc || document;
  for (const card of d.querySelectorAll('article.card[data-member-price-sku]')) {
    if (recommendationWrapperFor(card)) continue;
    return card;
  }
  return null;
}

// Exactly one adapter matches a page, or none. Deal layouts are tested first
// because a deal-grid card also satisfies the category card's selector shape.
function detectPage(doc) {
  const d = doc || document;
  if (d.querySelector('#grouped-list tr.deals-card')) return createDealListAdapter();
  if (dealGridCard(d)) return createDealGridAdapter();
  if (categoryListingRoot(d)) return createCategoryAdapter();
  return null;
}

// One observer for every layout. Infinite scroll is the only loading mechanism
// left on the site, so this replaces the old per-page polling.
//
// New rows are hidden immediately on arrival, before the 120 ms debounce that
// registers them. Without that, any row the site adds renders unfiltered for a
// frame or two — visible as items appearing and vanishing again while scrolling
// with a brand filter active. They start hidden and the normal filter pass
// reveals the ones that pass.
const PENDING_HIDE = 'cp-row-pending';

function hidePendingRow(row) {
  const unit = row.closest && row.closest('li.product') ? row.closest('li.product') : row;
  if (unit && unit.classList) unit.classList.add(PENDING_HIDE);
}

// Only rows the active adapter reports belong to the listing. Recommendation
// carousels and other `article.card` widgets match the same tag shape; hiding
// them with the pending class left them invisible forever, because the filter
// pass only ever clears rows the adapter owns.
function scopedListingRows(adapter, candidates) {
  if (!candidates.length) return [];
  const listed = new Set(adapter.rows());
  return candidates.filter(row => listed.has(row));
}

function observeNewRows(adapter, isTracked, onNewRows) {
  let scheduled = null;
  let pendingForce = false;
  const schedule = force => {
    pendingForce = pendingForce || force;
    if (scheduled !== null) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      const fresh = adapter.rows().filter(row => !isTracked(row));
      const force = pendingForce;
      pendingForce = false;
      if (!fresh.length && !force) return;
      // Hand the rows over while still hidden; the caller's filter pass decides
      // which of them should actually show.
      onNewRows(fresh);
    }, 120);
  };

  const listedRowFor = node => {
    const element = node && node.nodeType === 1 ? node : node && node.parentElement;
    const row = element && element.closest ? element.closest('tr.deals-card, article.card') : null;
    return row && adapter.rows().indexOf(row) !== -1 ? row : null;
  };

  const observer = new MutationObserver(mutations => {
    const candidates = [];
    let titleChanged = false;
    for (const mutation of mutations) {
      if (mutation.type === 'characterData') {
        const target = mutation.target && mutation.target.parentElement;
        if (
          target &&
          target.closest &&
          target.closest('.product-name, .card-title') &&
          listedRowFor(target)
        ) {
          titleChanged = true;
        }
      } else if (
        mutation.type === 'childList' &&
        mutation.target &&
        mutation.target.closest &&
        mutation.target.closest('.product-name, .card-title') &&
        listedRowFor(mutation.target)
      ) {
        titleChanged = true;
      }
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches && node.matches('tr.deals-card, article.card')) candidates.push(node);
        if (node.querySelectorAll) {
          for (const row of node.querySelectorAll('tr.deals-card, article.card')) {
            candidates.push(row);
          }
        }
      }
    }
    const rows = scopedListingRows(adapter, candidates);
    const freshRows = rows.filter(row => !isTracked(row));
    if (!freshRows.length && !titleChanged) return;
    // Hide on arrival, then let the debounced pass register and filter.
    for (const row of freshRows) hidePendingRow(row);
    schedule(!freshRows.length && titleChanged);
  });

  observer.observe(document.body || document.documentElement, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  return {
    disconnect() {
      if (scheduled !== null) {
        clearTimeout(scheduled);
        scheduled = null;
      }
      observer.disconnect();
    },
  };
}

// Scroll-free loading has replaced every caller of this. It is not kept for the
// e2e suites either: they fetch, and a dead function with a comment claiming
// otherwise is a trap for the next reader.

  // ---- src/load.js ----
// Loading the rest of a listing without moving the page.
//
// Every layout here loads more products as you scroll, and scrolling the window
// is visible to the user, which is not acceptable for a background fill. Each
// layout has a scroll-free route:
//
//   deal pages      the pager is server-rendered, so ?page=N returns real rows
//                   that can be parsed and appended.
//   category pages  the rows come from SearchSpring, whose public API accepts
//                   the same `filter.<field>=<value>` the page's controller was
//                   built with, so the remaining pages can be fetched directly.
//
// Nothing here scrolls, and nothing here re-renders the site's own components:
// new rows are cloned from the fetched document and appended, then handed to the
// normal scan path so filters, counts and the price probe treat them like any
// other row.

// The SearchSpring query the current category page was built from. Reading it
// from the controller is what makes the filter set exact; guessing a slug is not.
//
// `query`, `sorts` and `background` are part of that query too: a search-results
// page or a sorted listing has no facet filters of its own, so dropping them
// rebuilt the wrong request (with the guard then treating the page as unscoped).
function currentSearchParams() {
  try {
    const controller =
      window.searchspring &&
      window.searchspring.controller &&
      window.searchspring.controller.search;
    const params = controller && controller.params;
    if (!params || !Array.isArray(params.filters)) return null;
    const filters = params.filters
      .filter(filter => filter && filter.field && filter.value != null)
      .map(filter => ({
        field: String(filter.field),
        value: filter.value,
        type: filter.type == null ? '' : String(filter.type),
        background: filter.background === true,
      }));
    const query = params.query != null ? params.query : params.q;
    // Verified against the site's own urlManager: the controller stores sort in
    // `sorts`, and an older `sort` token is kept as a fallback.
    const sorts = Array.isArray(params.sorts)
      ? params.sorts
      : params.sort == null
        ? []
        : Array.isArray(params.sort)
          ? params.sort
          : [params.sort];
    return {
      filters,
      query: query == null ? '' : String(query),
      sorts,
    };
  } catch (_) {
    return null;
  }
}

// One filter as the site's own urlManager writes it:
//   - a range is two keys: `filter.price.low=5&filter.price.high=20`
//   - multiple values repeat the key: `filter.brand=Oliva&filter.brand=AJ`
//   - a background filter (categories, hidden flags) uses `bgfilter.`
// Each was verified live; the comma/`low-high` forms answer HTTP 400 or the
// wrong listing.
function filterWireParams(filter) {
  const prefix = filter.background ? 'bgfilter.' : 'filter.';
  const key = prefix + encodeURIComponent(filter.field);
  const value = filter.value;
  const params = [];

  if (filter.type === 'range' || (value && typeof value === 'object' && !Array.isArray(value))) {
    const pick = (object, first, second) =>
      object[first] != null ? object[first] : object[second];
    const low = Array.isArray(value) ? value[0] : value ? pick(value, 'low', 'min') : null;
    const high = Array.isArray(value) ? value[1] : value ? pick(value, 'high', 'max') : null;
    if (low != null) params.push(key + '.low=' + encodeURIComponent(String(low)));
    if (high != null) params.push(key + '.high=' + encodeURIComponent(String(high)));
    return params;
  }

  const values = Array.isArray(value) ? value : [value];
  for (const part of values) {
    if (part == null || part === '') continue;
    params.push(key + '=' + encodeURIComponent(String(part)));
  }
  return params;
}

function searchSpringUrl(params, page, perPage) {
  const parts = [
    'siteId=h6158n',
    'resultsFormat=native',
    'resultsPerPage=' + (perPage || 100),
    'page=' + page,
  ];
  if (params.query) parts.push('q=' + encodeURIComponent(params.query));

  // `sort.<field>=<direction>`, from the controller's `sorts` array.
  for (const sort of params.sorts) {
    if (!sort) continue;
    if (typeof sort === 'string') {
      parts.push('sort=' + encodeURIComponent(sort));
      continue;
    }
    if (sort.field && sort.direction) {
      parts.push(
        'sort.' + encodeURIComponent(sort.field) + '=' + encodeURIComponent(sort.direction)
      );
    }
  }

  for (const filter of params.filters) parts.push(...filterWireParams(filter));
  return 'https://h6158n.a.searchspring.io/api/search/search.json?' + parts.join('&');
}

// Where new items belong: the parent of an item already on the page.
//
// This beats any selector because it cannot pick the wrong container on a page
// that renders more than one grid, and it follows the site's own structure —
// `tbody` for table rows, the `ul` that holds the `li.product` wrappers for
// grids.
function appendContainerFor() {
  const first = adapter.rows()[0];
  if (!first) return null;
  const wrapper = adapter.wrapperFor ? adapter.wrapperFor(first) : first;
  return wrapper && wrapper.parentNode ? wrapper.parentNode : null;
}

// The canonical URL of the group being viewed, with pagination removed.
//
// This is the fix for a real bug: the loader used to derive its page URLs from
// `location.href`. Arriving on `?page=3` therefore made it walk 4, 5, 6… and
// never request pages 1–2, so the listing could never be complete — the earlier
// pages simply were not in the document. Stripping the pager from the current URL
// makes the walk independent of how the user got here.
function baseListingUrl() {
  const url = new URL(location.href);
  url.searchParams.delete('page');
  url.searchParams.delete('p');
  url.hash = '';
  return url.toString();
}

function listingPageUrl(pageNumber) {
  const url = new URL(baseListingUrl());
  url.searchParams.set('page', String(pageNumber));
  return url.toString();
}

// The page the document was served with, or 1 when it is not paginated.
function currentPageNumber() {
  const url = new URL(location.href);
  const raw = url.searchParams.get('page') || url.searchParams.get('p') || '1';
  const page = parseInt(raw, 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}

// Fetch one additional page of a deal listing and append the rows that are not
// already present. Returns how many were added and how many the page actually
// held, because those differ for a page the browser is already showing.
async function appendDealPage(pageNumber) {
  const response = await fetch(listingPageUrl(pageNumber), {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'text/html', 'X-CP-Panel': '1' },
  });
  if (!response.ok) throw new Error('page ' + pageNumber + ': HTTP ' + response.status);
  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');

  const selector =
    adapter.layout === 'deal-list'
      ? '#grouped-list tr.deals-card'
      : 'article.card[data-member-price-sku]';

  const container = appendContainerFor();
  // The fetched document can carry recommendation cards that use the same shape;
  // only real listing cards belong in the listing container.
  const incoming = Array.from(doc.querySelectorAll(selector)).filter(
    node => !recommendationWrapperFor(node)
  );
  if (!container) return { added: 0, total: incoming.length };

  return { added: appendUniqueRows(container, incoming), total: incoming.length };
}

// The product node inside a row or an item wrapper.
function productNodeIn(node) {
  if (!node) return null;
  if (node.matches && node.matches('article.card, tr.deals-card')) return node;
  return node.querySelector ? node.querySelector('article.card, tr.deals-card') : null;
}

function rowKeyOf(node) {
  const product = productNodeIn(node);
  if (!product) return '';
  if (adapter.layout === 'deal-list') {
    return (
      product.getAttribute('data-member-price-sku') || product.getAttribute('data-entity-id') || ''
    );
  }
  if (adapter.layout === 'deal-grid') {
    return (
      product.getAttribute('data-member-price-sku') || product.getAttribute('data-entity-id') || ''
    );
  }
  return product.getAttribute('data-product-id') || '';
}

// The DOM level to clone when appending. Grid layouts wrap each card in its own
// `li.product`; appending the bare article would put it outside that wrapper, so
// sorting (which moves each item within its own parent) could never reorder it
// and the grid's own styling would not apply.
function appendableUnit(node) {
  if (node.closest && node.closest('li.product')) return node.closest('li.product');
  return node;
}

// Appended rows are clones of fetched markup. Their images were rendered by
// a document the theme never ran on: lazy attributes still point at the real
// files, but nothing promotes them. Promoting here makes the clone load like
// a site-rendered row, and a one-shot error retry replaces a dead candidate
// with the size-appropriate srcset entry instead of leaving a permanent
// broken icon.
function retryBrokenImage(img) {
  if (!img || img.getAttribute('data-cp-img-retry')) return;
  // An untouched lazy image reports complete with naturalWidth 0 before the
  // browser has attempted anything (currentSrc empty): nothing failed yet,
  // and retrying it would strip the responsive set the loader is about to use.
  const failed = img.currentSrc || '';
  if (!failed) return;
  img.setAttribute('data-cp-img-retry', '1');
  let targetWidth = 0;
  try {
    const displayed =
      (img.getBoundingClientRect && img.getBoundingClientRect().width) || img.clientWidth || 0;
    targetWidth = displayed * ((typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  } catch (_) {}
  // Never re-select the candidate that just failed: after promotion it is
  // exactly what the size-appropriate pick would return again.
  const fallback =
    pickSrcsetUrl(
      img.getAttribute('data-srcset') || img.getAttribute('srcset') || '',
      targetWidth,
      failed
    ) ||
    img.getAttribute('data-src') ||
    '';
  const current = img.getAttribute('src') || '';
  if (fallback && fallback !== failed) {
    img.setAttribute('src', fallback);
    // A present srcset outranks src in candidate selection, so leaving a
    // failed srcset in place would keep the broken candidate selected.
    img.removeAttribute('srcset');
  } else if (current) {
    img.removeAttribute('src');
    img.removeAttribute('srcset');
    setTimeout(() => img.setAttribute('src', current), 0);
  }
}

function srcsetMaxWidth(srcset) {
  let max = 0;
  for (const part of String(srcset || '').split(',')) {
    const match = /(\d+)w\s*$/.exec(part.trim());
    if (match) max = Math.max(max, parseInt(match[1], 10) || 0);
  }
  return max;
}

function reviveImage(img) {
  // Only a missing/placeholder src needs promotion from data-src.
  const src = img.getAttribute('src') || '';
  const dataSrc = img.getAttribute('data-src');
  if (dataSrc && (!src || src.indexOf('data:') === 0)) img.setAttribute('src', dataSrc);
  // Appended clones are never registered with the theme's lazy loader, so
  // the placeholder srcset it leaves behind (the smallest candidates) is
  // never promoted: rows render blurry and the enlarge view has nothing
  // bigger to show. Promote the full responsive set here, at the measured
  // display width when the row is already laid out, and let native lazy
  // loading defer the offscreen fetches. The theme has nothing left to
  // re-placeholder once data-srcset is consumed. Trade-offs: sizes is a
  // static snapshot (a later reflow keeps the old candidate), and a row
  // measured at width 0 gets no sizes, so the browser applies the 100vw
  // default and may fetch the largest candidate when the row is revealed.
  const dataSrcset = img.getAttribute('data-srcset');
  const srcset = img.getAttribute('srcset') || '';
  if (dataSrcset && srcsetMaxWidth(dataSrcset) > srcsetMaxWidth(srcset)) {
    img.setAttribute('srcset', dataSrcset);
    let displayed =
      (img.getBoundingClientRect && img.getBoundingClientRect().width) || img.clientWidth || 0;
    if (!displayed && img.closest) {
      const box = img.closest('.card-img-container, figure, li.product');
      if (box && box.getBoundingClientRect) displayed = box.getBoundingClientRect().width || 0;
    }
    const dataSizes = img.getAttribute('data-sizes');
    if (displayed > 0) img.setAttribute('sizes', Math.max(1, Math.round(displayed)) + 'px');
    else if (dataSizes && dataSizes !== 'auto') img.setAttribute('sizes', dataSizes);
    img.removeAttribute('data-srcset');
  }
  if (!img.getAttribute('loading')) img.setAttribute('loading', 'lazy');
  if (img.getAttribute('data-cp-img-revive')) return;
  img.setAttribute('data-cp-img-revive', '1');
  img.addEventListener('error', () => retryBrokenImage(img), { once: true });
}

function reviveAppendedImages(unit) {
  if (!unit) return;
  const imgs =
    unit.tagName === 'IMG'
      ? [unit]
      : unit.querySelectorAll
        ? Array.from(unit.querySelectorAll('img'))
        : [];
  imgs.forEach(reviveImage);
}

// Finished-but-broken images (complete with no natural size) are permanent
// until something retries them. Sweeping after each appended batch rescues
// both fresh clones and earlier rows whose first attempt died.
function sweepBrokenImages(root) {
  const scope = root && root.querySelectorAll ? root : document;
  if (!scope.querySelectorAll) return;
  scope.querySelectorAll('article.card img, tr.deals-card img').forEach(img => {
    // currentSrc empty means the browser has not attempted this lazy image
    // yet: complete with naturalWidth 0 is its untouched state, not a
    // failure. Retrying it would strip the promoted srcset mid-fill.
    if (img.complete && img.naturalWidth === 0 && img.currentSrc) retryBrokenImage(img);
  });
}

// The theme binds enlarge clicks per element at load and exports the binder
// for exactly this: appended clones carry no handlers, so their images look
// dead until the binder runs again. Rebinding also rebinds site-rendered
// rows; the theme sets the same modal content twice, which is invisible.
function rebindEnlargeListeners(attach) {
  const binder =
    attach || (typeof window !== 'undefined' ? window.attachEnlargeImageListeners : null);
  if (typeof binder !== 'function') return false;
  try {
    binder();
    return true;
  } catch (_) {
    return false;
  }
}

function appendUniqueRows(container, nodes) {
  const seen = new Set();
  for (const existing of adapter.rows()) {
    const key = rowKeyOf(adapter.wrapperFor ? adapter.wrapperFor(existing) : existing);
    if (key) seen.add(key);
  }

  let added = 0;
  for (const node of nodes) {
    const unit = appendableUnit(node);
    const key = rowKeyOf(unit);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const clone = document.importNode(unit, true);
    container.appendChild(clone);
    reviveAppendedImages(clone);
    added++;
  }
  if (added > 0) {
    // Enlarge rebinding happens once per fill (autoLoadAll), not per batch:
    // the theme binder attaches to every image, so per-batch calls would
    // stack dozens of duplicate handlers on site-rendered rows.
    sweepBrokenImages(container);
  }
  return added;
}

// Category pages: build the same markup the site renders from the API payload.
//
// The wrapper is cloned, not the card, so an appended item is structurally
// identical to one the site rendered itself: same `li.product`, same inner
// `article.card`, so the adapter hides and sorts it like any other.
function buildCategoryCard(hit, wrapperTemplate) {
  const wrapper = wrapperTemplate.cloneNode(true);
  const card =
    wrapper.matches && wrapper.matches('article.card')
      ? wrapper
      : wrapper.querySelector('article.card') || wrapper;

  card.setAttribute('data-product-id', String(hit.uid));
  // A clone inherits the template's identity attributes, which would make every
  // appended card claim the same product. They are overwritten or removed here.
  card.setAttribute('data-entity-id', String(hit.uid));
  card.setAttribute('data-name', hit.custom_name_alternative || hit.name || '');
  card.removeAttribute('data-product-brand');
  card.removeAttribute('data-product-price');
  if (wrapper !== card && wrapper.removeAttribute) {
    wrapper.removeAttribute('data-product-id');
    wrapper.removeAttribute('data-entity-id');
  }

  // Every nested identity reference follows the new card. Leaving one behind
  // makes the card's own controls act on the template product: the image link
  // opens it, and "Compare" selects it.
  for (const el of card.querySelectorAll('[data-entity-id]'))
    el.setAttribute('data-entity-id', String(hit.uid));
  for (const el of card.querySelectorAll('[data-product-id]'))
    el.setAttribute('data-product-id', String(hit.uid));
  for (const el of card.querySelectorAll('[data-live-for]'))
    el.setAttribute('data-live-for', String(hit.uid));
  for (const compare of card.querySelectorAll('input[name="products[]"]'))
    compare.value = String(hit.uid);
  for (const label of card.querySelectorAll('label[for^="compare-"]')) {
    label.setAttribute('for', 'compare-' + hit.uid);
    const input = label.querySelector('input');
    if (input) input.id = 'compare-' + hit.uid;
  }

  // The hidden details block belongs to the template product. Category cards
  // publish no trustworthy blend data for another product, so remove it rather
  // than let Details show the wrong cigar.
  for (const node of card.querySelectorAll('.information-show-details-box, .blend-info'))
    node.remove();

  // One product URL for every link on the card: image, title, and CTA.
  for (const anchor of card.querySelectorAll(
    '.card-figure__link, .card-title a, .card-actions a, a[data-event-type="product-click"]'
  )) {
    if (hit.url) anchor.setAttribute('href', hit.url);
    else anchor.removeAttribute('href');
  }

  const brandText = card.querySelector('.card-text.brand');
  if (brandText) brandText.textContent = hit.brand || '';

  const titleLink = card.querySelector('.card-title a') || card.querySelector('.card-title');
  if (titleLink) {
    const name = hit.custom_name_alternative || hit.name || '';
    titleLink.textContent = name;
    if (hit.url) titleLink.setAttribute('href', hit.url);
  }

  const priceNode = card.querySelector('.price-section--primary');
  if (priceNode) priceNode.textContent = 'Starting at: $' + Number(hit.price).toFixed(2);

  const live = card.querySelector('[data-live-amount]');
  if (live) live.setAttribute('data-live-amount', String(hit.price));
  const liveMsrp = card.querySelector('[data-live-msrp]');
  if (liveMsrp) {
    if (Number(hit.msrp)) liveMsrp.setAttribute('data-live-msrp', String(hit.msrp));
    else liveMsrp.removeAttribute('data-live-msrp');
  }
  const msrp = card.querySelector('.live-price__msrp');
  if (msrp) {
    if (Number(hit.msrp)) msrp.innerHTML = 'MSRP: <s>$' + Number(hit.msrp).toFixed(2) + '</s>';
    else msrp.remove();
  }

  const image = card.querySelector('img');
  if (image) {
    if (hit.imageUrl) {
      image.setAttribute('src', hit.imageUrl);
    } else {
      // The template's image is a different cigar. With no image for this hit,
      // showing the template's is worse than showing none.
      image.removeAttribute('src');
      const figure = card.querySelector('.card-figure');
      if (figure) figure.style.display = 'none';
    }
    image.setAttribute('alt', hit.custom_name_alternative || hit.name || '');
    image.setAttribute('title', hit.custom_name_alternative || hit.name || '');
    // A lazy loader would restore the template's image from these.
    image.removeAttribute('data-src');
    image.removeAttribute('srcset');
    image.removeAttribute('data-srcset');
  }
  // Any further images (mobile/desktop variants, badges) still carry the
  // template product's lazy attributes; revival would promote them to the
  // wrong asset, so strip the lazy identity from them too.
  card.querySelectorAll('img').forEach((extra, index) => {
    if (index === 0) return;
    extra.removeAttribute('src');
    extra.removeAttribute('data-src');
    extra.removeAttribute('srcset');
    extra.removeAttribute('data-srcset');
  });

  const ctaLink = card.querySelector('.card-actions a');
  if (ctaLink && hit.url) {
    ctaLink.setAttribute('href', hit.url);
    ctaLink.setAttribute('data-href', hit.url);
    ctaLink.setAttribute('data-product-id', String(hit.uid));
  }
  return wrapper;
}

// Append one page of category results.
//
// `startPage` follows the same rule as the deal walk: when the document opened on
// a later page, the earlier pages are not in the DOM and must be fetched too.
async function appendCategoryPage(params, page, wrapperTemplate) {
  const response = await fetch(searchSpringUrl(params, page, 100), {
    credentials: 'omit',
    // The marker keeps this fetch working after the site's pager is blocked:
    // a re-render triggers a refill, and without it the block would refuse the
    // panel's own pagination request and stall the walk forever.
    headers: { Accept: 'application/json', 'X-CP-Panel': '1' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('search page ' + page + ': HTTP ' + response.status);
  const payload = await response.json();
  const results = Array.isArray(payload.results) ? payload.results : [];
  if (!results.length) return { added: 0, exhausted: true, received: 0 };

  // Append into the list that already holds the site's own items, so the new
  // ones join the same grid rather than landing beside it.
  const container = appendContainerFor() || document.body;

  const cards = results.map(hit => buildCategoryCard(hit, wrapperTemplate));
  const added = appendUniqueRows(container, cards);

  const pagination = payload.pagination || {};
  const atEnd = Number(pagination.currentPage) >= Number(pagination.totalPages);
  return { added, exhausted: atEnd, received: results.length };
}

// Stop the storefront's own scroll-to-load, at the source.
//
// The script has already fetched the whole listing, so the site's loader has
// nothing to add. Leaving it armed actively harms: filtering down to one brand
// makes the page short, which arms the scroll listener, which then appends pages
// the panel already holds.
//
// Hiding the sentinel was not enough — the theme's handler also runs on a scroll
// tick and can call the controller directly, so each practical layer is closed:
//
//   1. the sentinel is removed from layout, so lenient threshold checks never fire
//   2. the page's scroll listener is detached wholesale, which is the only
//      reliable way to stop a handler whose identity we do not know; unrelated
//      event types are left alone
//   3. the SearchSpring controller is told the listing is exhausted and its page
//      setter is pinned to the last page
//   4. paginated network requests are refused: SearchSpring `search.json` on
//      category pages and the same-path `?page=N` HTML on deal pages
//   5. a guard re-runs on every mutation, because the theme rebuilds this markup
//      when it re-renders results
const SCROLL_EVENTS = ['scroll'];

// Paginated fetches come in two shapes. Category listings ask SearchSpring for
// search.json?page=N; deal pages are server-rendered and ask for the same path
// with ?page=N. Refusing both is the only reliable stop: the listener's identity
// is inside a minified bundle, so it cannot be detached, and it may already be
// bound before this script runs.
//
// Only pagination requests are blocked — page 1 and unrelated traffic pass
// through untouched, so nothing else on the site breaks. The panel's own page
// fetches carry a marker header and are exempt.
const SEARCH_API = /search\.json/i;
const PANEL_REQUEST_HEADER = 'X-CP-Panel';

function isBlockedPaginationRequest(url, method, init) {
  if (!sitePaginationBlocked) return false;
  // The panel's own page fetches carry this marker. The block exists to stop the
  // storefront's loader, not the fill that is replacing it.
  if (init && init.headers && init.headers[PANEL_REQUEST_HEADER] === '1') return false;
  try {
    const parsed = new URL(url, location.href);
    const page = parseInt(
      parsed.searchParams.get('page') || parsed.searchParams.get('p') || '1',
      10
    );
    if (!Number.isFinite(page) || page <= 1) return false;

    // SearchSpring paginates category listings through search.json.
    if (SEARCH_API.test(parsed.pathname)) return true;

    // Deal pages are server-rendered: the loader fetches the same path with
    // ?page=N and appends the HTML. That is what must be refused too.
    if (adapter && adapter.layout !== 'category' && parsed.origin === location.origin) {
      const here = location.pathname.replace(/\/+$/, '') || '/';
      const path = parsed.pathname.replace(/\/+$/, '') || '/';
      if (path === here) return true;
    }
    return false;
  } catch (_) {
    return false;
  }
  void method;
}

let sitePaginationBlocked = false;
let networkBlockInstalled = false;
let networkBlockOriginals = null;

function installNetworkBlock() {
  if (networkBlockInstalled) return;
  networkBlockInstalled = true;

  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch;
    networkBlockOriginals = Object.assign(networkBlockOriginals || {}, { fetch: originalFetch });
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const method = (init && init.method) || (input && input.method) || 'GET';
      if (isBlockedPaginationRequest(url, method, init)) {
        // A never-resolving promise stalls the plugin without throwing into the
        // theme's error path, which would retry.
        return new Promise(() => {});
      }
      return originalFetch.apply(this, arguments);
    };
  }

  if (window.XMLHttpRequest) {
    const originalOpen = window.XMLHttpRequest.prototype.open;
    networkBlockOriginals = Object.assign(networkBlockOriginals || {}, { xhrOpen: originalOpen });
    window.XMLHttpRequest.prototype.open = function (method, url) {
      if (isBlockedPaginationRequest(String(url), String(method))) {
        // Point at a URL that cannot answer, and record the block. Every other
        // `open` argument (async, user, password) has to survive: dropping
        // `async` turns a synchronous caller asynchronous and it reads an empty
        // response.
        const args = Array.prototype.slice.call(arguments);
        args[1] = 'about:blank';
        return originalOpen.apply(this, args);
      }
      return originalOpen.apply(this, arguments);
    };
  }
}

function disableSiteInfiniteScroll() {
  sitePaginationBlocked = true;
  installNetworkBlock();
  installScrollBlockers(document);
  guardAgainstRerender();
}

// Undo the block when a fill that armed it early goes on to fail: the site's
// own loader is the only remaining way to reach the rest of the listing, and
// leaving the block armed would strand the page at whatever rendered. The
// sentinel style and network refusal are restored, dropped scroll
// registrations are replayed, and the wrapper gates on the blocked flag from
// now on so later registrations pass through.
function reenableSiteInfiniteScroll() {
  sitePaginationBlocked = false;
  const style = document.getElementById('cigarpage-filter-no-scroll-load');
  if (style) style.remove();
  if (networkBlockOriginals) {
    if (networkBlockOriginals.fetch) window.fetch = networkBlockOriginals.fetch;
    if (networkBlockOriginals.xhrOpen && window.XMLHttpRequest) {
      window.XMLHttpRequest.prototype.open = networkBlockOriginals.xhrOpen;
    }
    networkBlockOriginals = null;
  }
  networkBlockInstalled = false;
  // Replay scroll registrations dropped while the block was armed. The
  // wrapper checks sitePaginationBlocked dynamically, so registrations made
  // after this point pass through on their own.
  try {
    const dropped = (window.__cpScrollBlocked && window.__cpScrollBlocked.dropped) || [];
    for (const entry of dropped) {
      try {
        entry.target.addEventListener(entry.type, entry.listener, entry.options);
      } catch (_) {}
    }
    if (window.__cpScrollBlocked) window.__cpScrollBlocked.dropped = [];
  } catch (_) {}
}

// Detach the scroll listener the page registers.
//
// `addEventListener` is wrapped from now on so a listener registered later is
// dropped too. This is deliberately blunt: the handler's identity is inside a
// minified bundle, so it cannot be removed by name. Only `scroll` is dropped:
// `resize` and `touchmove` belong to unrelated site features (responsive layout,
// drawers, lazy loading) and blocking them breaks those without helping paging.
//
// The panel's own registrations are exempt, and it never binds `scroll` anyway;
// the exemption exists so a future panel feature cannot be broken by this.
const CP_LISTENER_FLAG = '__cpListener';

function installScrollBlockers(doc) {
  const w = doc.defaultView || window;
  if (!w.__cpScrollBlocked) {
    w.__cpScrollBlocked = { removed: 0, dropped: [] };

    for (const proto of [
      w.EventTarget && w.EventTarget.prototype,
      w.Window && w.Window.prototype,
    ].filter(Boolean)) {
      const original = proto.addEventListener;
      if (!original || original.__cpWrapped) continue;
      const wrapped = function (type, listener, options) {
        if (
          sitePaginationBlocked &&
          typeof type === 'string' &&
          SCROLL_EVENTS.indexOf(type) !== -1
        ) {
          if (!(options && options[CP_LISTENER_FLAG])) {
            w.__cpScrollBlocked.removed++;
            // Recorded so a rollback (reenableSiteInfiniteScroll) can replay
            // these registrations instead of leaving the feature dead.
            w.__cpScrollBlocked.dropped.push({ target: this, type, listener, options });
            if (w.__cpScrollBlocked.dropped.length > 200) {
              w.__cpScrollBlocked.dropped.shift();
            }
            return undefined;
          }
        }
        return original.call(this, type, listener, options);
      };
      wrapped.__cpWrapped = true;
      try {
        proto.addEventListener = wrapped;
      } catch (_) {
        /* frozen prototype */
      }
    }
  }

  if (!doc.getElementById('cigarpage-filter-no-scroll-load')) {
    const style = doc.createElement('style');
    style.id = 'cigarpage-filter-no-scroll-load';
    // Remove the sentinel from layout, and stop the theme's own loading spinner
    // from reserving space that would keep the page scrollable.
    style.textContent =
      '[data-infinite-scroll-status]{display:none !important;}' +
      '.infinite-scroll-status{display:none !important;}';
    (doc.head || doc.documentElement).appendChild(style);
  }

  // Tell the search controller there is nothing after the current page.
  try {
    const controller =
      w.searchspring && w.searchspring.controller && w.searchspring.controller.search;
    const pagination = controller && controller.store && controller.store.pagination;
    if (pagination && pagination.totalPages != null) {
      pagination.currentPage = pagination.totalPages;
      pagination.nextPage = null;
    }
    if (controller && controller.page && typeof controller.page === 'object') {
      controller.page.next = null;
    }
  } catch (_) {
    /* the listener block above is the primary mechanism */
  }
}

// The theme re-renders the listing (and its sentinel) when results change, which
// can re-bind a fresh listener. Re-applying on mutation keeps it closed.
let scrollGuardInstalled = false;

function guardAgainstRerender() {
  if (scrollGuardInstalled) return;
  scrollGuardInstalled = true;

  let scheduled = null;
  const observer = new MutationObserver(() => {
    if (scheduled !== null) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      installScrollBlockers(document);
    }, 250);
  });
  observer.observe(document.documentElement || document, { childList: true, subtree: true });
}

// Fill a listing to its end, without touching the scroll position, then leave
// the storefront's own scroll loader switched off.

// Fill from the deals feed any product the pages do not render.
//
// The pager is not always complete: a group can list products that none of its
// pages render (three on /multi-brand-map-avoiding-roundup, 55 on a 535-product
// Black Friday group). The feed is the authority on a group's membership, so it
// supplies the missing rows.
//
// Each row is cloned for structure only. Everything that describes the template
// product is removed first: its blend fields, description, image, brand, stock
// and MSRP belong to a different cigar. Identity is then rewritten everywhere
// the storefront reads it, including the Add to Cart button and quantity input,
// so buying a backfilled row cannot add the template's product.
function feedRowFor(groupEntry) {
  // A recommendation carousel can precede the listing in document order, and its
  // card is not the row shape the listing uses.
  const template = Array.from(
    document.querySelectorAll('#grouped-list tr.deals-card, article.card[data-member-price-sku]')
  ).find(node => !recommendationWrapperFor(node));
  if (!template) return null;
  // A grid card is only half the row: the site's own unit is the `li.product`
  // wrapper, and sorting moves that wrapper. Cloning the card alone appended a
  // bare article beside the wrappers, where grid styling and sorting miss it.
  const templateUnit = appendableUnit(template);
  const unit = templateUnit.cloneNode(true);
  const row = templateUnit === template ? unit : productNodeIn(unit) || unit;
  // The template carries the panel's verdicts for its own product. A backfilled
  // row is a different cigar, so inheriting them left it marked with the
  // template's line — and a purge of that line then looked like it had missed it.
  for (const node of unit === row ? [row] : [unit, row]) {
    node.removeAttribute('data-cp-line');
    node.removeAttribute('data-cp-brand');
    node.removeAttribute('data-cp-hidden');
    node.classList.remove('cp-row-hidden', 'cp-row-pending');
  }

  const productId = String(groupEntry.productId || '');
  const sku = String(groupEntry.sku || '');
  const name = lookupNameForSku(sku);
  const label = name || sku;
  const price = Number(groupEntry.price);

  stripTemplateContent(row);
  rewriteRowIdentity(row, { productId, sku, label, price });
  for (const node of unit === row ? [unit] : [unit, row]) node.classList.add('cp-row-feed-only');

  if (!name) {
    for (const node of unit === row ? [unit] : [unit, row]) node.classList.add('cp-row-unnamed');
  }
  return unit;
}

// Remove the template product's own facts from a cloned row.
function stripTemplateContent(row) {
  for (const node of row.querySelectorAll(
    '.blend-info, .information-show-details-box, .card-text.brand, sv-product-loyalty-points,' +
      ' .product-status-message, .card-figcaption label, .card-figcaption input,' +
      ' .rrp-price--withoutTax, .live-price__msrp, [data-product-rrp-price-without-tax],' +
      ' .information-blend-info, .information-show-details'
  )) {
    node.remove();
  }

  // The image is the template's product. Hide it rather than show the wrong cigar.
  const figure = row.querySelector('.card-figure, .information-image');
  if (figure) figure.style.display = 'none';

  for (const stock of row.querySelectorAll('.stock')) stock.textContent = '';

  // A pack column ("20 CIGARS", "5-PACK", "BOX/10") is not part of the feed
  // record either.
  for (const cell of row.querySelectorAll('td')) {
    if (cell.querySelector('button, input, [data-product-price-without-tax]')) continue;
    const text = String(cell.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (/\d/.test(text) && /\b(cigars?|packs?|box|tins?|mazo|bundle|wheel)\b/i.test(text)) {
      cell.textContent = '';
    }
  }
}

// Point every identity-bearing attribute at the feed product. The storefront's
// own cart handler reads these, so leaving the template's values makes the buy
// button add a different cigar.
function rewriteRowIdentity(row, identity) {
  const { productId, sku, label, price } = identity;

  row.setAttribute('data-member-price-sku', sku);
  row.setAttribute('data-entity-id', productId);
  row.setAttribute('data-name', label);
  row.removeAttribute('data-product-brand');
  row.removeAttribute('data-position');
  row.removeAttribute('data-test');

  for (const el of row.querySelectorAll('[data-entity-id]'))
    el.setAttribute('data-entity-id', productId);
  for (const el of row.querySelectorAll('[data-product-id]'))
    el.setAttribute('data-product-id', productId);
  for (const el of row.querySelectorAll('[data-live-for]'))
    el.setAttribute('data-live-for', productId);
  for (const el of row.querySelectorAll('[data-product-sku]'))
    el.setAttribute('data-product-sku', sku);
  for (const el of row.querySelectorAll('[data-product-url]'))
    el.removeAttribute('data-product-url');

  const suffixFor = id => {
    const match = String(id || '').match(/-(mobile|desktop|grid)$/);
    return match ? '-' + match[1] : '';
  };
  const renamedInputs = new Map();
  for (const input of row.querySelectorAll('input[type="number"], .quantity-input')) {
    const oldId = input.id;
    const nextId = 'deal-quantity-' + productId + suffixFor(oldId);
    if (oldId) renamedInputs.set(oldId, nextId);
    input.id = nextId;
    input.setAttribute('data-id', productId);
  }
  for (const button of row.querySelectorAll('[data-quantity-input-id]')) {
    const oldId = button.getAttribute('data-quantity-input-id');
    const nextId = renamedInputs.get(oldId);
    if (nextId) button.setAttribute('data-quantity-input-id', nextId);
    else button.removeAttribute('data-quantity-input-id');
  }

  // The storefront binds its add handler to the nodes it rendered, and the feed
  // ID is not a storefront product ID, so a cloned buy button cannot work. Do not
  // present a false affordance: the sale advertises this SKU but the page does
  // not render a purchasable product for it.
  for (const button of row.querySelectorAll('button.add-to-cart-button')) {
    button.textContent = 'Unavailable';
    button.disabled = true;
    button.classList.add('cp-feed-only-unavailable');
    button.removeAttribute('data-quantity-input-id');
    button.title = 'This sale advertises this SKU but the storefront does not render it.';
  }

  for (const anchor of row.querySelectorAll('a[href]')) {
    if (/cart\.php/i.test(anchor.getAttribute('href') || '')) {
      anchor.removeAttribute('href');
      anchor.textContent = 'Unavailable';
      anchor.setAttribute('aria-disabled', 'true');
    } else {
      anchor.removeAttribute('href');
    }
  }
  for (const compare of row.querySelectorAll('input[name="products[]"]')) compare.value = productId;

  const nameCell = row.querySelector('.information-data .product-name, .card-title');
  if (nameCell) nameCell.textContent = label;
  for (const image of row.querySelectorAll('img')) {
    image.setAttribute('alt', label);
    image.setAttribute('title', label);
  }

  if (Number.isFinite(price)) {
    row.setAttribute('data-product-price', String(price));
    for (const cell of row.querySelectorAll(
      '[data-product-price-without-tax], .price-section--primary, [data-live-amount]'
    )) {
      if (cell.hasAttribute('data-live-amount'))
        cell.setAttribute('data-live-amount', String(price));
      else cell.textContent = '$' + price.toFixed(2);
    }
  } else {
    row.removeAttribute('data-product-price');
  }
}

// The options a catalogue entry was listed under, so the group's own page can
// name the pack a SKU belongs to.
function lookupNameForSku(sku) {
  if (!enrichment) return '';
  const resolved = enrichment.resolve({ brand: null, sku, productId: null });
  if (!resolved || !resolved.productId) return '';
  const variants = enrichment.variantsFor(resolved.productId);
  const match = variants.find(variant => normalizeSku(variant.sku) === normalizeSku(sku));
  if (match && match.optionLabel) return match.optionLabel;
  const product = enrichment.productFor(resolved.productId);
  return product ? product.name : '';
}

// Backfill anything the walk did not deliver, using the feed as the authority.
//
// Two guards matter here:
//   - only groups the feed actually advertises have members to backfill;
//   - a product the site renders but the walk missed is normally *not* missing at
//     all — it is on a page the walk skipped or will still load. Backfilling
//     those creates duplicates, so this runs only for SKUs the DOM does not
//     contain after a settle check.
function backfillFromFeed() {
  if (!dealGroup || !Array.isArray(dealGroup.products) || !dealGroup.products.length) return 0;
  const container = appendContainerFor();
  if (!container) return 0;

  const have = new Set();
  for (const row of adapter.rows()) {
    const key = normalizeSku(rowKeyOf(row));
    if (key) have.add(key);
  }

  const rows = [];
  for (const entry of dealGroup.products) {
    const key = normalizeSku(entry.sku);
    if (!key || have.has(key)) continue;
    const row = feedRowFor(entry);
    if (row) rows.push(row);
  }
  const added = appendUniqueRows(container, rows);
  return added;
}

// Whether the deal fill may replace the site's pager with the network block.
//
// Only a walk that reached the end of the listing and produced rows the site did
// not already have qualifies. Anything else (failed page, cap, echoed page) left
// real rows unfetched, so the site's own pager must stay usable as recovery.
function dealFillCanReplacePager(finish, added, backfilled) {
  const finished = finish === 'end-of-listing' || finish === 'feed-complete';
  return finished && (added > 0 || backfilled > 0);
}

async function loadWholeListing(options) {
  if (!adapter) return { added: 0, skipped: 'no-adapter' };
  const opts = options || {};
  // The cap is a runaway guard, not a page budget: a 508-product sale is 43
  // pages, so a fixed ceiling below that would silently truncate it. The walk
  // ends on the feed's product count or on an empty page, whichever comes first.
  const maxPages = Number(opts.maxPages) > 0 ? Number(opts.maxPages) : 500;
  let added = 0;
  let backfilled = 0;
  let finish = 'cap';

  try {
    if (adapter.layout === 'category') {
      const searchParams = currentSearchParams();
      if (!searchParams) return { added: 0, skipped: 'no-search-params' };
      // A category fill rebuilds the page's query. With only the site's internal
      // flag there is no query to rebuild, and walking the API would append the
      // entire catalogue to whatever page happened to be open. A text query is a
      // scope in its own right: it is what a search-results page was built from.
      // The category hierarchy is a background filter on category pages, but it
      // IS the scope there: without it no plain category page ever fills.
      const scoped =
        !!searchParams.query ||
        searchParams.filters.some(
          filter =>
            filter.field === 'categories_hierarchy' ||
            (!filter.background && filter.field !== 'ss_exclude_hidden')
        );
      if (!scoped) return { added: 0, skipped: 'unscoped-search' };
      const firstCard = adapter.rows()[0];
      if (!firstCard) return { added: 0, skipped: 'no-template' };
      const wrapperTemplate = adapter.wrapperFor ? adapter.wrapperFor(firstCard) : firstCard;

      // Start at page 1, not page 2: the API is asked for 100 per page while the
      // site renders 12, so the first API page already contains most of the
      // listing and rows already on screen are skipped as duplicates.
      let complete = false;
      let received = 0;
      for (let page = 1; page <= maxPages; page++) {
        const result = await appendCategoryPage(searchParams, page, wrapperTemplate);
        added += result.added;
        received += result.received || 0;
        if (result.exhausted) {
          complete = true;
          break;
        }
        if (result.added === 0 && page > 1) break;
      }
      return { added, rows: adapter.rows().length, complete, received };
    }

    // Deal pages: the server renders every page, so walk the pager.
    //
    // The pager block is deliberately not armed here: a failed first page would
    // leave the site's own pagination dead with nothing to replace it. It is
    // armed in the finally block only once the walk itself finished and the
    // panel holds rows (or a backfill) the site does not.
    //
    // Two rules make this correct rather than merely plausible:
    //   - start at page 1 when the document did not open on page 1, because
    //     arriving on `?page=3` means pages 1–2 are absent from the document;
    //   - keep going past one page that yields nothing new. The page the browser
    //     is already showing is entirely duplicates by definition, so treating
    //     the first "no new rows" page as end-of-listing stopped the walk at the
    //     current page and left everything after it unloaded.
    //
    // A second duplicate page in a row is different: the pages after the one in
    // the document cannot both be that page unless the server is echoing it, and
    // walking a 500-page cap of identical responses is not a listing fetch.
    //
    // An empty response is the site's real end-of-listing signal. The feed count,
    // when there is one, ends the walk early once every advertised product is in
    // the DOM. No page-size assumption is involved: a change in how many rows the
    // site renders per page cannot truncate the walk.
    const expected = adapter.expectedCount(dealGroup);
    const startPage = currentPageNumber() > 1 ? 1 : 2;
    // How the walk ended, so a caller can tell a complete listing from one that
    // stopped for another reason. "Added rows" is not enough: the feed backfill
    // below can supply a row a page never rendered, which is legitimate, while a
    // walk that hit a page cap left real pages unfetched, which is not.
    let pagesWalked = 0;
    let duplicatePages = 0;
    // Rows already in the document when the walk began. A second fill on the same
    // page starts at the total and finishes in one page; that is complete, and the
    // starting count is what makes the report say so rather than look truncated.
    const startRows = adapter.rows().length;

    for (let page = startPage; page <= maxPages; page++) {
      let result;
      try {
        result = await appendDealPage(page);
      } catch (err) {
        console.log(
          '[CigarPage Filter] page ' + page + ' failed:',
          err && err.message ? err.message : err
        );
        finish = 'page-failed';
        break;
      }
      pagesWalked++;
      added += result.added;
      // A page with rows but nothing new is the current page or a repeat; a page
      // with no rows at all is beyond the end of the listing.
      if (result.total === 0) {
        finish = 'end-of-listing';
        break;
      }
      if (result.added === 0) {
        duplicatePages++;
        if (duplicatePages >= 2) {
          finish = 'duplicate-page';
          break;
        }
      } else {
        duplicatePages = 0;
      }
      if (expected && adapter.rows().length >= expected) {
        finish = 'feed-complete';
        break;
      }
    }

    // The pager is not always complete: a group can list products that none of
    // its pages render. Fill those from the feed so the panel covers the group
    // the sale actually advertises.
    backfilled = backfillFromFeed();
    if (backfilled) {
      added += backfilled;
      console.log('[CigarPage Filter] fed ' + backfilled + ' row(s) the pages did not render');
    }

    return {
      added,
      expected,
      startRows,
      startPage,
      pagesWalked,
      backfilled,
      finish,
      rows: adapter.rows().length,
      // A cap or a failed page means real pages were left unfetched. That is the
      // condition a completeness test must be able to see; the backfill cannot
      // hide it because it only adds what the feed names.
      complete: finish === 'end-of-listing' || finish === 'feed-complete',
    };
  } finally {
    // The listing is the panel's to manage only when it actually replaced what
    // the site would have loaded. A page failure (or a cap/echo stop) leaves real
    // rows unfetched, and taking pagination away then strands them: the site's
    // own pager is the recovery path.
    //
    // Category pages are the exception: their catalog index is fetched after the
    // listing and uses the same search endpoint, so the block is armed by the
    // caller once indexing is done. Arming it here would leave the index stuck
    // at page 1 and every card unresolved.
    const replaced = opts.forceDisable || dealFillCanReplacePager(finish, added, backfilled);
    if (replaced && adapter.layout !== 'category') disableSiteInfiniteScroll();
  }
}

  // ---- src/cart.js ----
// Cart access and price probing.
//
// CigarPage's cart is a BigCommerce Storefront cart with one wrinkle that shapes
// this whole file: the cart does not charge the tier price until a separate
// deal service is told to adjust it. A line can sit at $25 while the deal says
// $19.99 on 4+, and only POST …/pub/cart/{id}/adjust moves it.
//
// Rules this file exists to enforce:
//   - A cart price is never inferred from a page price.
//   - The session cart is reused, never recreated (creation fails once one
//     exists).
//   - A probe leaves the cart exactly as it found it.
//   - No checkout, ever.

const CART_API = '/api/storefront';
const DEALS_BASE = 'https://deals.brandshopper.com';
const DEALS_ID = '2-1';

// BigCommerce rejects an add that would take the cart past 600 products with
// HTTP 422 "Item limit reached". A sale larger than that is decoded across more
// than one run, and the panel reports how many rows are left.
const CART_ITEM_LIMIT = 600;

// Before a wipe, the customer's lines are copied here. It is cleared only after
// the restored cart has been read back with the same products and quantities.
const CART_RECOVERY_KEY = 'cigarpage-cart-recovery';

function cartHeaders(extra) {
  return Object.assign({ Accept: 'application/json' }, extra || {});
}

// Cloudflare fronts the storefront and answers 429 with error 1015 and a
// retry-after measured in minutes. Every extra request during that window is
// another 429, so callers must stop rather than retry or fall back to
// per-item requests.
function retryAfterSeconds(response) {
  const raw =
    response && response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('retry-after')
      : null;
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds);
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return null;
  return Math.max(1, Math.ceil((at - Date.now()) / 1000));
}

function formatWait(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return seconds + ' second' + (seconds === 1 ? '' : 's');
  const minutes = Math.ceil(seconds / 60);
  return minutes + ' minute' + (minutes === 1 ? '' : 's');
}

function cartRateLimitError(response, label) {
  const seconds = retryAfterSeconds(response);
  const error = new Error(
    (label || 'cart request') +
      ' rate limited' +
      (seconds ? ': retry in ' + formatWait(seconds) : ': try again later')
  );
  error.status = response && response.status;
  error.retryAfter = seconds;
  error.rateLimited = true;
  return error;
}

function isRateLimited(err) {
  return !!(err && (err.rateLimited || err.status === 429));
}

async function readCart() {
  const response = await fetch(CART_API + '/cart', { headers: cartHeaders(), cache: 'no-store' });
  if (response.status === 429) throw cartRateLimitError(response, 'cart read');
  if (!response.ok) throw new Error('cart read failed: HTTP ' + response.status);
  const body = await response.json();
  // The endpoint returns [] when the session has no cart yet.
  return Array.isArray(body) ? body[0] || null : body || null;
}

// A fresh session has no cart at all. `POST /carts` is unreliable here (the
// storefront rejects it with 422 when a session cart already exists, and has
// been seen to reject it on a clean session too), so the probe primes the cart
// through the storefront's own add endpoint, which is what a real click does.
//
// Returns the cart plus whether the priming add already put the requested line
// in it: on a fresh session it does, and adding again would merge into it.
async function ensureCartFor(productId, qty) {
  const existing = await readCart();
  if (existing) return { cart: existing, primed: false };

  // A null read can race cart creation. Confirming before priming keeps the
  // probe from treating a real customer cart as "ours alone" and deleting it.
  const confirmed = await readCart();
  if (confirmed) return { cart: confirmed, primed: false };

  const response = await fetch(
    '/cart.php?action=add&product_id=' +
      encodeURIComponent(productId) +
      '&qty=' +
      encodeURIComponent(qty || 1),
    {
      credentials: 'same-origin',
      redirect: 'follow',
    }
  );
  if (response.status === 429) throw cartRateLimitError(response, 'cart prime');
  if (!response.ok) throw new Error('cart prime failed: HTTP ' + response.status);

  const primed = await readCart();
  if (!primed) throw new Error('cart prime produced no cart');
  return { cart: primed, primed: true };
}

function cartLines(cart) {
  const items = cart && cart.lineItems && cart.lineItems.physicalItems;
  return Array.isArray(items) ? items : [];
}

async function addLine(cartId, line) {
  const response = await fetch(CART_API + '/carts/' + encodeURIComponent(cartId) + '/items', {
    method: 'POST',
    headers: cartHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ lineItems: [line] }),
  });
  if (response.status === 429) throw cartRateLimitError(response, 'cart add');
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      body && (body.detail || body.title) ? body.detail || body.title : 'HTTP ' + response.status;
    throw new Error(detail);
  }
  return body;
}

// One request for every line the bulk probe needs. The storefront accepts a
// lineItems array, so a page's worth of measurements costs one write instead of
// one per row.
async function addLines(cartId, lines) {
  const response = await fetch(CART_API + '/carts/' + encodeURIComponent(cartId) + '/items', {
    method: 'POST',
    headers: cartHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ lineItems: lines }),
  });
  if (response.status === 429) throw cartRateLimitError(response, 'cart add');
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      body && (body.detail || body.title) ? body.detail || body.title : 'HTTP ' + response.status;
    throw new Error(detail);
  }
  return body;
}

async function removeLine(cartId, itemId) {
  const response = await fetch(
    CART_API + '/carts/' + encodeURIComponent(cartId) + '/items/' + encodeURIComponent(itemId),
    {
      method: 'DELETE',
      headers: cartHeaders({ 'X-Requested-With': 'XMLHttpRequest' }),
    }
  );
  if (response.status === 429) throw cartRateLimitError(response, 'cart remove');
  if (!response.ok) throw new Error('cart remove failed: HTTP ' + response.status);
  return true;
}

// Deletes the session cart in one request. Emptying a 70-line cart one DELETE
// at a time is exactly what trips the storefront's rate limit, so the panel's
// empty control uses this instead. A 404 means the cart is already gone.
async function deleteCart(cartId) {
  const response = await fetch(CART_API + '/carts/' + encodeURIComponent(cartId), {
    method: 'DELETE',
    headers: cartHeaders({ 'X-Requested-With': 'XMLHttpRequest' }),
  });
  if (response.status === 429) throw cartRateLimitError(response, 'empty cart');
  if (!response.ok && response.status !== 404) {
    throw new Error('empty cart failed: HTTP ' + response.status);
  }
  return true;
}

// The customer's lines as create-cart needs them. The decode always wipes and
// recreates the cart, so cart-level state that create-cart cannot write back
// (coupons, gift wrapping, account binding) is lost; the panel warns before a
// decode starts. The recovery snapshot keeps the lines themselves.
function cartSnapshotLines(cart) {
  if (!cart) return null;
  const items = cart.lineItems || {};
  const source = cartLines(cart).concat(
    Array.isArray(items.digitalItems) ? items.digitalItems : []
  );
  const snapshot = [];
  for (const line of source) {
    const productId = Number(line.productId);
    const quantity = Number(line.quantity);
    if (!Number.isFinite(productId) || productId <= 0) return null;
    if (!Number.isInteger(quantity) || quantity < 1) return null;
    const variantId = Number(line.variantId);
    snapshot.push({
      productId,
      variantId: Number.isFinite(variantId) && variantId > 0 ? variantId : null,
      quantity,
    });
  }
  return snapshot;
}

function cartLineIdentity(line) {
  return (
    line.productId + ':' + (line.variantId == null ? '' : line.variantId) + ':' + line.quantity
  );
}

// One create-cart request puts the customer's lines back. variantId was verified
// live to restore the exact variant, quantity and tier price.
async function createCartWithLines(lines) {
  const response = await fetch(CART_API + '/carts', {
    method: 'POST',
    headers: cartHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      lineItems: lines.map(line => {
        const item = { productId: line.productId, quantity: line.quantity };
        if (line.variantId != null) item.variantId = line.variantId;
        return item;
      }),
    }),
  });
  if (response.status === 429) throw cartRateLimitError(response, 'cart restore');
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      body && (body.detail || body.title) ? body.detail || body.title : 'HTTP ' + response.status;
    throw new Error('cart restore failed: ' + detail);
  }
  return body;
}

function saveCartRecovery(lines) {
  try {
    localStorage.setItem(CART_RECOVERY_KEY, JSON.stringify({ at: Date.now(), lines }));
  } catch (_) {
    // A full store must not stop the restore attempt.
  }
}

function clearCartRecovery() {
  try {
    localStorage.removeItem(CART_RECOVERY_KEY);
  } catch (_) {
    // Nothing to clear.
  }
}

// Empty the session cart through the same Storefront API the probes use. The
// operation is serialized with probes so a decode cannot restore a line after
// the customer has deliberately removed it.
async function emptyCart() {
  return serializedCartRun(async () => {
    let cart;
    try {
      cart = await readCart();
    } catch (err) {
      return { ok: false, removed: 0, error: err && err.message ? err.message : String(err) };
    }
    if (!cart || !cart.id) return { ok: true, removed: 0, error: null };
    const count = cartLines(cart).length;
    try {
      await deleteCart(cart.id);
    } catch (err) {
      return { ok: false, removed: 0, error: err && err.message ? err.message : String(err) };
    }
    return { ok: true, removed: count, error: null };
  });
}

async function updateLine(cartId, itemId, quantity, productId, variantId) {
  // BigCommerce rejects a line update without productId ("Missing required
  // fields: productId"), so every update sends the identity back with the
  // quantity rather than only the number that changed.
  const lineItem = { quantity: Number(quantity) };
  if (productId != null && productId !== '') lineItem.productId = Number(productId);
  if (variantId != null && variantId !== '') lineItem.variantId = Number(variantId);
  const response = await fetch(
    CART_API + '/carts/' + encodeURIComponent(cartId) + '/items/' + encodeURIComponent(itemId),
    {
      method: 'PUT',
      headers: cartHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ lineItem }),
    }
  );
  if (response.status === 429) throw cartRateLimitError(response, 'cart update');
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const detail =
      body && (body.detail || body.title) ? body.detail || body.title : 'HTTP ' + response.status;
    throw new Error('cart update failed: ' + detail);
  }
  return true;
}

// Asks the deal service to re-price the cart. This is the only call that turns a
// list price into a real cart price, and it is idempotent per cart state.
async function adjustCart(cartId) {
  const response = await fetch(DEALS_BASE + '/pub/cart/' + encodeURIComponent(cartId) + '/adjust', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  if (response.status === 429) throw cartRateLimitError(response, 'cart adjust');
  if (!response.ok) throw new Error('cart adjust failed: HTTP ' + response.status);
  return response.json().catch(() => null);
}

async function readDealGroups() {
  const response = await fetch(DEALS_BASE + '/pub/deals/' + DEALS_ID, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('deals feed failed: HTTP ' + response.status);
  const body = await response.json();
  return Array.isArray(body && body.data) ? body.data.map(parseDealGroup).filter(Boolean) : [];
}

// The group whose page is currently open, matched on the slug in the page URL.
// Extensionless deal paths are the only ones the feed names.
function currentDealGroup(groups) {
  const segments = location.pathname.split('/').filter(Boolean);
  if (!segments.length) return null;
  const slug = segments[segments.length - 1].replace(/\.html$/i, '');
  const direct = groups.find(group => group.groupName === slug);
  if (direct) return direct;
  // Deal pages also appear under /deals/<slug> and /deals/<slug>/.
  return groups.find(group => segments.indexOf(group.groupName) !== -1) || null;
}

function lineQuantity(line) {
  const value = Number(line && line.quantity);
  return Number.isFinite(value) ? value : 1;
}

function cartLineById(cart, itemId) {
  if (itemId == null) return null;
  return cartLines(cart).find(line => String(line.id) === String(itemId)) || null;
}

// One probe at a time. Two menu clicks otherwise interleave an add, an adjust
// and a remove in the same cart; the deal service can then price the wrong
// tuple, and one probe can remove the line the other is reading.
let cartProbeChain = Promise.resolve();

function serializedCartRun(run) {
  const queued = cartProbeChain.then(run, run);
  cartProbeChain = queued.then(
    () => undefined,
    () => undefined
  );
  return queued;
}

function probeCartPrice(request) {
  return serializedCartRun(() => probeCartPriceUnlocked(request));
}

// Measure what the cart actually charges for one pack at one quantity.
//
// The cart is snapshotted first and any pre-existing lines are left untouched;
// the probe adds one line, adjusts, reads it, and removes only its own line.
// The result is always a measured number or an explicit failure.
async function probeCartPriceUnlocked(request) {
  const result = {
    ok: false,
    productId: request.productId == null ? null : String(request.productId),
    sku: request.sku || '',
    qty: Number(request.qty) || 1,
    pagePrice: Number(request.pagePrice),
    unitPrice: null,
    lineTotal: null,
    cartAmount: null,
    error: null,
    adjustment: null,
  };

  let cart;
  let primed = false;
  try {
    const ensured = await ensureCartFor(request.productId, result.qty);
    cart = ensured.cart;
    primed = ensured.primed;
  } catch (err) {
    result.error = 'cart-unavailable: ' + (err && err.message ? err.message : err);
    return result;
  }
  if (!cart || !cart.id) {
    result.error = 'no-cart';
    return result;
  }
  const cartId = cart.id;
  const before = cartLines(cart);
  const beforeQuantities = new Map();
  for (const beforeLine of before) {
    if (beforeLine && beforeLine.id != null) {
      beforeQuantities.set(String(beforeLine.id), lineQuantity(beforeLine));
    }
  }
  // A line for the same product may already be in the customer's cart. It must
  // survive the probe: measuring by merging a second copy and then deleting the
  // merged line would silently remove the customer's own item. A primed cart is
  // ours alone, so its line is removed rather than restored.
  const existingLine = primed ? null : findCartLine(cart, result.sku, result.productId);
  const restoreQuantity = existingLine ? lineQuantity(existingLine) : null;

  const line = { quantity: result.qty, productId: Number(request.productId) };
  // Variant selection is mandatory for products with options; passing it
  // through is what lets a category card be priced at all.
  if (Array.isArray(request.optionSelections) && request.optionSelections.length) {
    line.optionSelections = request.optionSelections;
  }

  let added = null;
  let addAttempted = false;
  try {
    // When the priming add already put this line in the cart, adopting it is
    // both cheaper and more accurate than adding a second copy, which the
    // storefront merges into the same line and can renumber. If the add is not
    // visible yet, wait for it; adding a second copy is what leaked a line.
    if (primed) {
      let primingLine = findCartLine(cart, result.sku, result.productId);
      for (let attempt = 0; !primingLine && attempt < 6; attempt++) {
        await delay(250);
        cart = await readCart();
        primingLine = findCartLine(cart, result.sku, result.productId);
      }
      if (!primingLine) {
        result.error = 'prime-line-not-visible';
        return result;
      }
      added = primingLine;
      if (Number(primingLine.quantity) !== result.qty) {
        await updateLine(
          cartId,
          primingLine.id,
          result.qty,
          primingLine.productId,
          primingLine.variantId
        );
      }
    } else if (existingLine) {
      added = existingLine;
      if (Number(existingLine.quantity) !== result.qty) {
        await updateLine(
          cartId,
          existingLine.id,
          result.qty,
          existingLine.productId,
          existingLine.variantId
        );
      }
    }

    if (!added) {
      addAttempted = true;
      const addedCart = await addLine(cartId, line);
      cart =
        addedCart && findCartLine(addedCart, result.sku, result.productId)
          ? addedCart
          : await readCart();
      // The storefront updates the cart asynchronously after accepting an add,
      // so poll briefly rather than trusting the first read.
      for (
        let attempt = 0;
        attempt < 6 && !findCartLine(cart, result.sku, result.productId);
        attempt++
      ) {
        await delay(250);
        cart = await readCart();
      }
      added = findCartLine(cart, result.sku, result.productId);
    }

    if (!added) {
      result.error = 'line-not-added';
      return result;
    }

    await adjustCart(cartId);

    cart = await readCart();
    const priced = findCartLine(cart, result.sku, result.productId);
    if (!priced) {
      const held = cartLines(cart)
        .map(line => (line.sku || '?') + '@' + line.productId)
        .join(', ');
      result.error = 'line-vanished-after-adjust: cart holds [' + held + ']';
      return result;
    }
    result.unitPrice = priced.salePrice;
    result.lineTotal = priced.salePrice * priced.quantity;
    result.cartAmount = cart.cartAmount;
    result.adjustment = cart.discountAmount;
    result.ok = Number.isFinite(priced.salePrice);
  } finally {
    // Cleanup must run whether or not the probe found its line. A line that
    // appeared late, or an add that was accepted before a read failed, is still
    // the probe's line and must not be left in the customer's cart.
    try {
      const current = await readCart();
      const currentLine =
        (added && cartLineById(current, added.id)) ||
        findCartLine(current, result.sku, result.productId);
      if (restoreQuantity !== null) {
        // The line was already the customer's. Put its quantity back; never
        // delete it.
        if (!currentLine) throw new Error('customer line not found');
        if (Number(currentLine.quantity) !== restoreQuantity) {
          await updateLine(
            cartId,
            currentLine.id,
            restoreQuantity,
            currentLine.productId,
            currentLine.variantId
          );
        }
      } else if (currentLine) {
        const baseline = beforeQuantities.get(String(currentLine.id));
        if (baseline !== undefined && !primed) {
          // The add merged into a line the customer already had. Restore its
          // quantity instead of deleting the customer's item.
          if (Number(currentLine.quantity) !== baseline) {
            await updateLine(
              cartId,
              currentLine.id,
              baseline,
              currentLine.productId,
              currentLine.variantId
            );
          }
        } else {
          await removeLine(cartId, currentLine.id);
        }
      } else if (addAttempted && !primed) {
        throw new Error('probe line not found');
      }
      // adjustCart reprices the whole cart. Re-run it after our line is gone or
      // its quantity is back, or the customer's own lines keep the probe tier.
      if (restoreQuantity !== null || (before.length > 0 && !primed)) {
        await adjustCart(cartId);
      }
    } catch (err) {
      result.error =
        result.error || 'cart-restore-failed: ' + (err && err.message ? err.message : err);
      result.ok = false;
    }
  }

  return result;
}

// --- bulk probe -------------------------------------------------------------

// One visit to the cart for a whole page of rows. Every requested line is added
// at quantity 1, adjusted once, and read from the real cart; cleanup then puts
// the customer's cart back, deleting only lines the probe created.
//
// A row that cannot be added is reported and skipped, not fatal: the accepted
// lines are still measured, and every accepted line is still removed or
// restored.
//
// The Storefront cart loses updates when mutations run concurrently (verified
// live for both adds and deletes), so adds and cleanup stay sequential.

function probeItemKey(item) {
  return normalizeSku(item && item.sku) || String((item && item.productId) || '');
}

function probeItemError(item, message) {
  return {
    sku: (item && item.sku) || '',
    productId: item && item.productId != null ? String(item.productId) : null,
    error: message,
  };
}

// Rows can repeat on a listing, and two rows with the same normalised SKU are
// the same cart line. Measuring it twice would merge the quantity or delete a
// line another row still needs, so the batch keeps one entry per key.
function normalizeProbeItems(items) {
  const unique = [];
  const errors = [];
  const seen = new Set();
  let requested = 0;

  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw) continue;
    const key = probeItemKey(raw);
    if (!key) {
      requested++;
      errors.push(probeItemError(raw, 'missing-product-id'));
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    requested++;

    const productId = Number(raw.productId);
    if (!Number.isFinite(productId) || productId <= 0) {
      errors.push(probeItemError(raw, 'missing-product-id'));
      continue;
    }
    unique.push({
      key,
      sku: raw.sku || '',
      productId: raw.productId,
      optionSelections: Array.isArray(raw.optionSelections) ? raw.optionSelections : null,
    });
  }

  return { requested, unique, errors };
}

function bulkLineFor(item) {
  const line = { quantity: 1, productId: Number(item.productId) };
  // Variant selection is mandatory for products with options.
  if (item.optionSelections && item.optionSelections.length) {
    line.optionSelections = item.optionSelections;
  }
  return line;
}

// The priming add can be refused for one row, so try the candidates until a
// cart exists. The item that primed it is returned: that line is the probe's,
// not the customer's, even though it is already in the cart.
async function ensureBulkCart(items) {
  let lastError = null;
  for (const item of items) {
    try {
      const ensured = await ensureCartFor(item.productId, 1);
      return { cart: ensured.cart, primed: ensured.primed, primeItem: item };
    } catch (err) {
      // A 429 is not a bad product: trying the next candidate would multiply
      // requests during the block.
      if (isRateLimited(err)) throw err;
      lastError = err;
    }
  }
  throw lastError || new Error('no cart candidate');
}

// The storefront updates the cart asynchronously after accepting an add. Wait
// for every accepted line once, rather than once per row.
async function waitForProbeLines(records, cart) {
  const missing = () =>
    records.some(
      record => !record.failed && !findCartLine(cart, record.item.sku, record.item.productId)
    );
  for (let attempt = 0; attempt < 6 && missing(); attempt++) {
    await delay(250);
    const next = await readCart();
    if (next) cart = next;
  }
  for (const record of records) {
    const line = findCartLine(cart, record.item.sku, record.item.productId);
    if (line) record.lineId = line.id;
  }
  return cart;
}

async function runBulkProbe(normalized, state, result) {
  if (!normalized.unique.length) return;

  const ensured = await ensureBulkCart(normalized.unique);
  const cart = ensured.cart;
  if (!cart || !cart.id) throw new Error('cart read produced no id');

  state.cartId = cart.id;
  state.primed = !!ensured.primed;
  state.before = cartLines(cart);
  // A primed cart was empty before the probe, so its one line is the probe's and
  // must not be restored. Only a customer's own lines belong in the snapshot.
  state.restoreLines = ensured.primed ? [] : cartSnapshotLines(cart);
  state.touched = !!ensured.primed;
  state.beforeQuantities = new Map();
  for (const beforeLine of state.before) {
    if (beforeLine && beforeLine.id != null) {
      state.beforeQuantities.set(String(beforeLine.id), lineQuantity(beforeLine));
    }
  }

  state.records = normalized.unique.map(item => ({
    item,
    lineId: null,
    customerQuantity: null,
    addAttempted: false,
    failed: false,
  }));

  let current = cart;

  // A primed cart's line belongs to the probe. Adopt it rather than adding a
  // second copy, which the storefront would merge into the same line.
  if (state.primed) {
    const primeRecord = state.records.find(record => record.item === ensured.primeItem);
    let primeLine = primeRecord
      ? findCartLine(current, primeRecord.item.sku, primeRecord.item.productId)
      : null;
    for (let attempt = 0; !primeLine && attempt < 6; attempt++) {
      await delay(250);
      current = (await readCart()) || current;
      primeLine = primeRecord
        ? findCartLine(current, primeRecord.item.sku, primeRecord.item.productId)
        : null;
    }
    if (primeRecord && !primeLine) {
      primeRecord.failed = true;
      result.errors.push(probeItemError(primeRecord.item, 'prime-line-not-visible'));
    }
  }

  const pending = [];
  for (const record of state.records) {
    if (record.failed) continue;
    const line = findCartLine(current, record.item.sku, record.item.productId);
    if (!line) {
      pending.push(record);
      continue;
    }
    record.lineId = line.id;
    // A primed cart was empty before the probe, so its line is the probe's and
    // is removed later. Every other line is the customer's and goes back to its
    // original quantity, never away.
    if (!state.primed) record.customerQuantity = lineQuantity(line);
    if (Number(line.quantity) !== 1) {
      try {
        await updateLine(state.cartId, line.id, 1, line.productId, line.variantId);
        line.quantity = 1;
        state.touched = true;
      } catch (err) {
        record.failed = true;
        result.errors.push(
          probeItemError(
            record.item,
            'quantity-update-failed: ' + (err && err.message ? err.message : err)
          )
        );
      }
    }
  }

  // Never ask for more products than the cart can hold. The prime line and the
  // customer's own lines already count against the 600-product ceiling.
  const capacity = Math.max(0, CART_ITEM_LIMIT - state.before.length);
  if (pending.length > capacity) {
    for (const record of pending.slice(capacity)) record.failed = true;
    result.skipped = pending.length - capacity;
    pending.length = capacity;
  }

  if (pending.length) {
    for (const record of pending) record.addAttempted = true;
    state.touched = true;

    // One add for every pending row, then halve any rejected group. A single bad
    // row costs O(log n) requests instead of one request per row, which matters
    // because Cloudflare rate-limits the storefront per IP. A 429 aborts the
    // whole add: retrying during that window only deepens the block.
    let rateLimited = null;
    const addGroup = async group => {
      if (rateLimited || !group.length) return;
      if (group.length > 1) result.bulkAdds++;
      else result.singleAdds++;
      try {
        const addedCart = await addLines(
          state.cartId,
          group.map(record => bulkLineFor(record.item))
        );
        if (addedCart && cartLines(addedCart).length) current = addedCart;
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        result.bulkErrors.push({ size: group.length, error: message });
        if (isRateLimited(err)) {
          rateLimited = err;
          return;
        }
        if (group.length === 1) {
          const record = group[0];
          record.failed = true;
          result.errors.push(probeItemError(record.item, message));
          return;
        }
        const mid = Math.ceil(group.length / 2);
        await addGroup(group.slice(0, mid));
        await addGroup(group.slice(mid));
      }
    };
    await addGroup(pending);

    if (rateLimited) {
      for (const record of pending) record.failed = true;
      // First in the list: the panel reports errors[0], and the block is the
      // reason nothing else ran.
      result.errors.unshift({
        sku: '',
        productId: null,
        error: rateLimited.message,
      });
      return;
    }
    current = await waitForProbeLines(state.records, current);
  }

  try {
    await adjustCart(state.cartId);
  } catch (err) {
    for (const record of state.records) {
      if (record.failed) continue;
      record.failed = true;
      result.errors.push(
        probeItemError(
          record.item,
          'cart-adjust-failed: ' + (err && err.message ? err.message : err)
        )
      );
    }
    return;
  }

  current = (await readCart()) || current;
  for (const record of state.records) {
    if (record.failed) continue;
    const line = findCartLine(current, record.item.sku, record.item.productId);
    if (!line) {
      record.failed = true;
      result.errors.push(probeItemError(record.item, 'line-not-found-after-adjust'));
      continue;
    }
    record.lineId = line.id;
    const unitPrice = Number(line.salePrice);
    if (!Number.isFinite(unitPrice)) {
      record.failed = true;
      result.errors.push(probeItemError(record.item, 'price-not-measured'));
      continue;
    }
    result.prices.set(record.item.key, unitPrice);
    result.measured++;
  }
  result.cartAmount = current.cartAmount;
  result.adjustment = current.discountAmount;
}

// Cleanup is best effort per line: a failed delete must not strand every later
// probe line in the customer's cart.
async function restoreBulkProbe(state) {
  // Nothing was added or re-quantified: the customer's cart is already exactly
  // as the probe found it, so there is nothing to wipe or restore.
  if (!state.touched) return;

  // The customer's cart is simple enough to recreate. Wipe the probe lines and
  // the customer lines together, then restore the snapshot in one request. The
  // snapshot is written before the wipe and kept if the read-back differs.
  if (state.restoreLines && state.restoreLines.length) {
    saveCartRecovery(state.restoreLines);
    await deleteCart(state.cartId);
    const created = await createCartWithLines(state.restoreLines);
    const restored = created && cartLines(created).length ? created : await readCart();
    const wanted = state.restoreLines.map(cartLineIdentity).sort();
    const got = cartLines(restored).map(cartLineIdentity).sort();
    if (JSON.stringify(wanted) !== JSON.stringify(got)) {
      throw new Error(
        'cart restore mismatch; the snapshot is kept at localStorage key ' + CART_RECOVERY_KEY
      );
    }
    clearCartRecovery();
    try {
      await adjustCart(restored.id);
    } catch (err) {
      throw new Error('cart reprice failed: ' + (err && err.message ? err.message : String(err)));
    }
    return;
  }

  const current = await readCart();
  if (!current) throw new Error('cart disappeared');

  // If the probe started with no customer lines and every line in the cart now
  // belongs to the probe, deleting the cart restores the starting state in one
  // request. Removing 70 lines one at a time is what triggers the storefront's
  // Cloudflare rate limit and can leave a decode unable to clean up after itself.
  const currentLines = cartLines(current);
  const isProbeLine = line =>
    state.records.some(
      record =>
        (record.lineId != null && String(record.lineId) === String(line.id)) ||
        (record.item &&
          record.item.sku &&
          normalizeSku(line.sku) === normalizeSku(record.item.sku)) ||
        (record.item && String(line.productId) === String(record.item.productId))
    );
  if (
    (state.primed || state.before.length === 0) &&
    currentLines.length &&
    currentLines.every(isProbeLine)
  ) {
    await deleteCart(state.cartId);
    return;
  }

  const handled = new Set();
  const failures = [];
  for (const record of state.records) {
    const line =
      cartLineById(current, record.lineId) ||
      findCartLine(current, record.item.sku, record.item.productId);
    if (!line || handled.has(String(line.id))) continue;
    handled.add(String(line.id));

    try {
      if (record.customerQuantity !== null) {
        if (Number(line.quantity) !== record.customerQuantity) {
          await updateLine(
            state.cartId,
            line.id,
            record.customerQuantity,
            line.productId,
            line.variantId
          );
        }
        continue;
      }

      const baseline = state.beforeQuantities.get(String(line.id));
      if (baseline !== undefined && !state.primed) {
        // An add merged into a line the customer already had even though the
        // snapshot did not match it. Restore the quantity; never delete.
        if (Number(line.quantity) !== baseline) {
          await updateLine(state.cartId, line.id, baseline, line.productId, line.variantId);
        }
        continue;
      }

      await removeLine(state.cartId, line.id);
    } catch (err) {
      const label = record.item.sku || record.item.productId;
      failures.push(label + ': ' + (err && err.message ? err.message : err));
    }
  }

  // Repricing after the probe is not cosmetic: the customer's own lines were
  // adjusted at the probe quantity, so they keep the probe tier until the deal
  // service runs again with their real quantities back.
  try {
    if (!state.primed && state.before.length > 0) await adjustCart(state.cartId);
  } catch (err) {
    failures.push('reprice: ' + (err && err.message ? err.message : err));
  }

  if (failures.length) throw new Error(failures.join('; '));
}

function probeCartPrices(request) {
  return serializedCartRun(() => probeCartPricesUnlocked(request));
}

// Panel-facing shape. The probe keeps a Map internally because that is what a
// SKU lookup wants; the panel gets a plain object keyed by normalizeSku(sku).
// `ok` means at least one price was measured: a batch with one refused row still
// carries every price it did measure. `error` is set only when nothing was
// measured; the counts and `errors` list carry the partial detail.
async function decodeCartPrices(requests) {
  const result = await probeCartPrices(requests);
  const prices = {};
  for (const [sku, unitPrice] of result.prices) prices[sku] = unitPrice;
  const error =
    result.measured > 0 ? null : result.errors.length ? result.errors[0].error : 'no-items';
  const cleanupFailure = result.errors.find(entry => /cart-restore-failed/.test(entry.error));
  return {
    ok: result.measured > 0 && !cleanupFailure,
    error: cleanupFailure ? cleanupFailure.error : error,
    prices,
    requested: result.requested,
    measured: result.measured,
    failed: result.failed,
    errors: result.errors,
    bulkAdds: result.bulkAdds,
    singleAdds: result.singleAdds,
    bulkErrors: result.bulkErrors,
    skipped: result.skipped,
    cartLimit: CART_ITEM_LIMIT,
    cartAmount: result.cartAmount,
    adjustment: result.adjustment,
  };
}

async function probeCartPricesUnlocked(request) {
  const normalized = normalizeProbeItems(
    Array.isArray(request) ? request : request && request.items
  );
  const result = {
    ok: false,
    prices: new Map(),
    requested: normalized.requested,
    measured: 0,
    failed: 0,
    errors: normalized.errors.slice(),
    bulkAdds: 0,
    singleAdds: 0,
    bulkErrors: [],
    skipped: 0,
    cartAmount: null,
    adjustment: null,
  };
  const state = {
    cartId: null,
    primed: false,
    before: [],
    restoreLines: null,
    touched: false,
    beforeQuantities: new Map(),
    records: [],
  };

  try {
    await runBulkProbe(normalized, state, result);
  } catch (err) {
    result.errors.push({
      sku: '',
      productId: null,
      error: 'bulk-probe-failed: ' + (err && err.message ? err.message : err),
    });
  } finally {
    if (state.cartId) {
      try {
        await restoreBulkProbe(state);
      } catch (err) {
        result.errors.push({
          sku: '',
          productId: null,
          error: 'cart-restore-failed: ' + (err && err.message ? err.message : err),
        });
      }
    }
    result.failed = Math.max(0, result.requested - result.measured);
    result.ok = result.requested > 0 && result.failed === 0 && result.errors.length === 0;
  }

  return result;
}

  // ---- src/styles.js ----
// Panel styling. Injected once as a single <style> element.
//
// Kept as a template string rather than a stylesheet file because the
// userscript has to ship as one file with no fetches. Class names are all
// cp-prefixed so nothing collides with the storefront's own CSS.

const PANEL_CSS = `
#cp-filter-panel {
  position: fixed;
  bottom: 20px;
  right: 20px;
  width: 284px;
  max-width: calc(100vw - 16px);
  max-height: 70vh;
  background: #fff;
  border: 1px solid #ccc;
  border-radius: 6px;
  box-shadow: 0 2px 14px rgba(0,0,0,0.18);
  z-index: 999999;
  font-family: Arial, Helvetica, sans-serif;
  font-size: 12px;
  color: #333;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  -webkit-user-select: none;
  user-select: none;
}
#cp-filter-panel.cp-collapsed {
  width: auto;
  max-height: none;
  overflow: visible;
}
#cp-filter-panel.cp-collapsed .cp-tab-bar,
#cp-filter-panel.cp-collapsed .cp-actions,
#cp-filter-panel.cp-collapsed .cp-controls,
#cp-filter-panel.cp-collapsed .cp-tab-content,
#cp-filter-panel.cp-collapsed .cp-footer,
#cp-filter-panel.cp-collapsed .cp-price-status {
  display: none;
}
#cp-filter-panel .cp-drag-handle {
  cursor: move;
  touch-action: none;
  display: flex;
  align-items: center;
  padding: 6px 8px;
  border-bottom: 1px solid #ddd;
  background: #f5f5f5;
  border-radius: 6px 6px 0 0;
  gap: 4px;
  flex-shrink: 0;
  min-height: 32px;
}
#cp-filter-panel.cp-collapsed .cp-drag-handle {
  border-radius: 6px;
  border-bottom: none;
}
#cp-filter-panel .cp-collapse-btn,
#cp-filter-panel .cp-copy-btn,
#cp-filter-panel .cp-cart-btn,
#cp-filter-panel .cp-action-btn,
#cp-filter-panel .cp-font-btn {
  cursor: pointer;
  background: none;
  border: 1px solid #ccc;
  border-radius: 3px;
  padding: 2px 6px;
  font-size: 11px;
  line-height: 1.4;
  color: #555;
  white-space: nowrap;
}
#cp-filter-panel .cp-collapse-btn:hover,
#cp-filter-panel .cp-copy-btn:hover,
#cp-filter-panel .cp-cart-btn:hover,
#cp-filter-panel .cp-action-btn:hover,
#cp-filter-panel .cp-font-btn:hover {
  background: #e8e8e8;
}
#cp-filter-panel .cp-font-controls {
  display: flex;
  gap: 2px;
  align-items: center;
}
#cp-filter-panel .cp-font-controls .cp-font-btn {
  flex-shrink: 0;
}
#cp-filter-panel .cp-action-btn.cp-active {
  background: #2e7d32;
  color: #fff;
  border-color: #1b5e20;
}
#cp-filter-panel .cp-action-btn.cp-active:hover {
  background: #1b5e20;
}
#cp-filter-panel .cp-action-btn.cp-enabled-btn {
  min-width: 38px;
  font-weight: 700;
}
#cp-filter-panel .cp-tab-bar {
  display: flex;
  overflow-x: auto;
  border-bottom: 1px solid #ddd;
  background: #fafafa;
  flex-shrink: 0;
}
#cp-filter-panel .cp-tab {
  padding: 6px 10px;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  color: #666;
  border-bottom: 2px solid transparent;
  transition: color 0.15s, border-color 0.15s;
}
#cp-filter-panel .cp-overall-count {
  margin-left: auto;
  padding: 0 2px;
  display: flex;
  align-items: center;
  font-size: 11px;
  line-height: 1.4;
  font-weight: 400;
  opacity: 0.7;
  white-space: nowrap;
  text-align: right;
  flex-shrink: 0;
}
#cp-filter-panel .cp-tab:hover {
  color: #1976D2;
}
#cp-filter-panel .cp-tab.active {
  color: #1565C0;
  border-bottom-color: #1E88E5;
}
#cp-filter-panel .cp-actions {
  display: flex;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid #ddd;
  flex-wrap: wrap;
  flex-shrink: 0;
}
#cp-filter-panel .cp-controls {
  display: flex;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid #ddd;
  flex-shrink: 0;
}
#cp-filter-panel .cp-controls button {
  flex: 1;
  font-size: 11px;
  padding: 3px 0;
  cursor: pointer;
  background: none;
  border: 1px solid #ccc;
  border-radius: 3px;
  color: #555;
}
#cp-filter-panel .cp-controls button:hover {
  background: #e8e8e8;
}
#cp-filter-panel .cp-tab-content {
  overflow-y: auto;
  max-height: 300px;
  flex: 1;
  padding: 4px 0;
}
#cp-filter-panel .cp-checkbox-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  cursor: pointer;
  font-size: 11px;
}
#cp-filter-panel .cp-checkbox-item:hover {
  background: #f0f4f8;
}
#cp-filter-panel .cp-checkbox-item.cp-zero-visible {
  opacity: 0.45;
}
#cp-filter-panel .cp-checkbox-item input[type="checkbox"] {
  margin: 0;
  flex-shrink: 0;
}
#cp-filter-panel .cp-value-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#cp-filter-panel .cp-checkbox-item .filter-count {
  font-size: 10px;
  color: #888;
  flex-shrink: 0;
}
#cp-filter-panel .cp-range-section {
  padding: 6px 10px;
  border-bottom: 1px solid #eee;
}
#cp-filter-panel .cp-range-section.cp-range-unavailable {
  opacity: 0.45;
}
#cp-filter-panel .cp-range-title {
  font-weight: 600;
  font-size: 11px;
  margin-bottom: 4px;
}
#cp-filter-panel .cp-range-values {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #666;
  margin-bottom: 4px;
}
#cp-filter-panel .cp-range-only {
  font-size: 10px;
  color: #666;
  margin-bottom: 4px;
}
#cp-filter-panel .cp-range-wrapper {
  position: relative;
  height: 22px;
  margin: 2px 7px 6px;
  touch-action: none;
}
#cp-filter-panel .cp-range-track {
  position: absolute;
  left: 0;
  right: 0;
  top: 9px;
  height: 4px;
  border-radius: 2px;
  background: #d5d5d5;
  cursor: pointer;
}
#cp-filter-panel .cp-range-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 2px;
  background: #1E88E5;
}
#cp-filter-panel .cp-range-thumb {
  position: absolute;
  top: 4px;
  width: 14px;
  height: 14px;
  margin: 0;
  padding: 0;
  border: 1px solid #1565C0;
  background: #1E88E5;
  cursor: ew-resize;
  z-index: 2;
}
#cp-filter-panel .cp-range-min {
  border-radius: 50% 0 0 50%;
}
#cp-filter-panel .cp-range-max {
  border-radius: 0 50% 50% 0;
  z-index: 3;
}
#cp-filter-panel .cp-range-thumb:hover,
#cp-filter-panel .cp-range-thumb:focus-visible {
  background: #1565C0;
  outline: 2px solid rgba(30,136,229,0.35);
  outline-offset: 1px;
}
#cp-filter-panel .cp-range-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
#cp-filter-panel .cp-range-actions button,
#cp-filter-panel .cp-decode-btn {
  font-size: 10px;
  padding: 2px 6px;
  cursor: pointer;
  background: none;
  border: 1px solid #ccc;
  border-radius: 3px;
  color: #555;
}
#cp-filter-panel .cp-range-actions button:hover {
  background: #e8e8e8;
}
#cp-filter-panel .cp-range-actions .cp-range-default {
  margin-left: auto;
}
#cp-filter-panel .cp-range-actions button.cp-active {
  background: #2e7d32;
  border-color: #1b5e20;
  color: #fff;
}
#cp-filter-panel .cp-range-actions .cp-decode-btn {
  margin-left: auto;
  position: relative;
  padding: 2px 22px;
  text-align: center;
  background: #6A1B9A;
  border-color: #4A148C;
  color: #fff;
  font-weight: 600;
}
#cp-filter-panel .cp-decode-btn:hover:not(:disabled) {
  background: #4A148C;
}
#cp-filter-panel .cp-decode-btn:disabled {
  cursor: wait;
  opacity: 0.8;
}
#cp-filter-panel .cp-decode-btn:disabled::after {
  content: '';
  position: absolute;
  right: 7px;
  top: 50%;
  width: 10px;
  height: 10px;
  margin-top: -5px;
  border: 2px solid rgba(255,255,255,0.35);
  border-top-color: #fff;
  border-radius: 50%;
  animation: cp-decode-spin 0.8s linear infinite;
}
#cp-filter-panel .cp-decode-btn.cp-decode-done {
  background: #9a9a9a;
  border-color: #777;
  cursor: default;
  opacity: 0.75;
}
#cp-filter-panel .cp-decode-btn.cp-decode-done::after {
  content: none;
}
@keyframes cp-decode-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  #cp-filter-panel .cp-decode-btn:disabled::after { animation: none; }
}
#cp-filter-panel .cp-no-data {
  padding: 10px;
  font-size: 11px;
  color: #888;
  text-align: center;
}
#cp-filter-panel .cp-purged-header,
#cp-filter-panel .cp-ignored-header {
  padding: 6px 10px 2px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #888;
  border-top: 1px solid #eee;
}
#cp-filter-panel button.cp-purged-header {
  display: block;
  width: 100%;
  background: none;
  border-left: none;
  border-right: none;
  border-bottom: none;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
#cp-filter-panel .cp-purged-item .cp-value-label {
  color: #999;
  text-decoration: line-through;
}
#cp-filter-panel .cp-restore-btn {
  font-size: 10px;
  padding: 1px 5px;
  cursor: pointer;
  background: none;
  border: 1px solid #ccc;
  border-radius: 3px;
  color: #555;
}
#cp-filter-panel .cp-footer {
  display: flex;
  gap: 8px;
  padding: 5px 8px;
  border-top: 1px solid #ddd;
  font-size: 11px;
  flex-shrink: 0;
}
#cp-filter-panel .cp-footer a {
  color: #1976D2;
  text-decoration: none;
}
#cp-filter-panel .cp-footer a:hover {
  text-decoration: underline;
}
#cp-filter-panel .cp-preview-chip {
  background: #1565C0;
  color: #fff;
  border-radius: 3px;
  padding: 2px 6px;
  font-size: 10px;
  cursor: pointer;
  white-space: nowrap;
  max-width: 90px;
  overflow: hidden;
  text-overflow: ellipsis;
}
#cp-filter-panel .cp-price-status {
  padding: 4px 8px;
  color: #6A1B9A;
  font-size: 10px;
  border-top: 1px solid #ddd;
  flex-shrink: 0;
}
#cp-filter-panel .cp-price-status.cp-price-error {
  color: #c62828;
}
#cp-filter-panel .cp-unknown {
  opacity: 0.6;
  font-style: italic;
}
.cp-injected-details {
  margin: 6px 0 4px;
  padding: 6px 8px;
  border-left: 3px solid #1E88E5;
  background: #f5f8fc;
  font-size: 11px;
  line-height: 1.45;
  color: #444;
}
.cp-injected-details-fields {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 1px 8px;
  margin: 0 0 4px;
}
.cp-injected-details-fields dt {
  font-weight: 700;
  color: #555;
}
.cp-injected-details-fields dd {
  margin: 0;
}
.cp-injected-details-description {
  margin: 0;
}
#cp-context-menu {
  position: fixed;
  background: #fff;
  border: 1px solid #bbb;
  border-radius: 4px;
  box-shadow: 0 2px 10px rgba(0,0,0,0.2);
  z-index: 1000000;
  font-family: Arial, Helvetica, sans-serif;
  font-size: 11px;
  padding: 3px 0;
  min-width: 150px;
  display: none;
}
#cp-context-menu .cp-context-item {
  padding: 4px 12px;
  cursor: pointer;
  white-space: nowrap;
}
#cp-context-menu .cp-context-item:hover {
  background: #f0f4f8;
}
#cp-context-menu .cp-context-danger {
  color: #c62828;
}
#cp-context-menu .cp-context-warn {
  color: #e65100;
}
#cp-context-menu .cp-context-heading {
  padding: 4px 12px 2px;
  color: #888;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
#cp-context-menu .cp-context-sku {
  padding: 2px 12px 5px;
  color: #333;
  font-family: monospace;
  font-size: 10px;
  border-bottom: 1px solid #eee;
  margin-bottom: 2px;
}
#cp-context-menu .cp-context-disabled {
  color: #999;
  cursor: default;
}
#cp-context-menu .cp-context-disabled:hover {
  background: none;
}
#cp-filter-panel .cp-price-patched,
.cp-price-patched {
  color: #6A1B9A;
}
.cp-price-line {
  display: block;
  white-space: nowrap;
}
`;

function injectStyles() {
  if (document.getElementById('cigarpage-filter-styles')) return;
  const style = document.createElement('style');
  style.id = 'cigarpage-filter-styles';
  style.textContent = PANEL_CSS;
  (document.head || document.documentElement).appendChild(style);
}

  // ---- src/panel.js ----
// Panel UI: state, filters, sorting, both purge modes, and the price controls.
//
// Everything here is a function over the model layer. The DOM is only touched
// to build controls and to show/hide rows, so the filtering rules stay testable
// and the layout quirks stay in the adapters.

const STORAGE_KEY = 'cigarpage-filter-state';
const BRAND_CACHE_KEY = 'cigarpage-brand-cache-v2';
const INDEX_CACHE_KEY = 'cigarpage-index-cache-v2';
const BRAND_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INDEX_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function freshUnchecked() {
  const unchecked = {};
  for (const tab of TAB_CONFIG) {
    if (tab.type === 'checkbox') unchecked[tab.id] = [];
  }
  return unchecked;
}

const defaults = {
  pos: { x: null, y: null },
  collapsed: false,
  activeTab: 'general',
  unchecked: freshUnchecked(),
  purgedBrands: [],
  ignoredBrands: [],
  purgedSkus: [],
  // Display names for SKU purges, so the panel can list "CAO Brazilia Gol 5pk"
  // instead of "K5-CAB5056". Purely cosmetic: the SKU stays the identity.
  purgedSkuNames: {},
  priceRange: { min: null, max: null },
  pricePerStickRange: { min: null, max: null },
  gaugeRange: { min: null, max: null },
  lengthRange: { min: null, max: null },
  rangeDefaults: {},
  hideSoldOut: false,
  filtersEnabled: true,
  // Panel font-size scale as a percentage (100 = default).
  fontSize: 100,
  // Product lines hidden by name ("Montecristo"), not by brand or pack.
  purgedLines: [],
};

let state = loadState();
let rowData = new Map();
let panel = null;
let tabContents = {};
let adapter = null;
let brandIndex = null;
let enrichment = null;
let dealGroup = null;
let previewBrand = null;
let contextMenu = null;
let alphabeticalOrder = null;
let detailsExpanded = false;
// Status updates share one sequence number.
let probeClock = 0;
let priceProbe = { status: 'idle', message: '', prices: new Map(), seq: 0 };
// Per-dimension availability from the last range recompute: false means the
// listing carries no representative data for that dimension (see
// dimensionAvailable), so its filter is greyed out and ignored.
let rangeAvailability = new Map();
let decodeInProgress = false;
// Set while the background listing fetch is running. A cart measurement waits for
// it, because the storefront's own cart handlers run during that window and can
// leave the cart empty between the probe's add and its read.
let listingLoad = null;

// How the last listing fill ended, published on window so the e2e suite can assert
// on the walk rather than only on its row count. A count cannot distinguish a
// complete listing from one truncated by a page cap and then padded by the feed.
let lastListingFill = null;

// Rows in the storefront's own listing are not always a complete record. The
// panel never mutates page data, but it does need one place to remember what a
// row resolved to so counts, sorting and purges agree.
state.unchecked = freshUnchecked();
if (!Array.isArray(state.purgedBrands)) state.purgedBrands = [];
if (!Array.isArray(state.ignoredBrands)) state.ignoredBrands = [];
if (!Array.isArray(state.purgedSkus)) state.purgedSkus = [];
if (!Array.isArray(state.purgedLines)) state.purgedLines = [];
if (!state.purgedLineNames || typeof state.purgedLineNames !== 'object') state.purgedLineNames = {};
if (!state.purgedSkuNames || typeof state.purgedSkuNames !== 'object') state.purgedSkuNames = {};

// Older versions kept "hide always" and "hide when not bundled" as separate
// lists. There is one hiding rule now, so any legacy entries join the one list and
// the old list is emptied on the next save.
for (const brand of state.ignoredBrands) {
  if (state.purgedBrands.indexOf(brand) === -1) state.purgedBrands.push(brand);
}
state.ignoredBrands = [];

// A purge is stored as the canonical display name, so a name this version
// resolves differently would leave the purge inert and the brand visible again.
// Rename what is stored, then dedupe, because two old spellings can now be one
// house.
//
// A name this version does not know is kept, not dropped: a purge saved for a
// brand that is not on today's page must still apply when that brand appears
// later, and the directory is the only source of truth for which labels exist.
function tableEntry(table, key) {
  // Own properties only: a purged brand called "constructor" must not pick up
  // Object.prototype.
  return table && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

// A purge saved before a label was folded under its house still has the old
// label. Follow the same fold chain the resolver uses, then take the house's
// declared display name; without this the purge can never match brandOf again.
function foldRenameFor(name) {
  const sourceKey = brandKey(name);
  let key = sourceKey;
  let target = tableEntry(BRAND_FOLD, key);
  const seen = new Set();
  while (target) {
    if (seen.has(key)) break;
    seen.add(key);
    key = brandKey(target);
    target = tableEntry(BRAND_FOLD, key);
  }
  if (key === sourceKey) return '';
  return tableEntry(BRAND_CANONICAL, key) || '';
}

const renamedBrands = [];
for (const brand of state.purgedBrands) {
  // A hand-edited or older value may carry stray whitespace; trim before the
  // lookup so the rename still applies. Non-strings are dropped, because a
  // purge is compared against a display name.
  if (typeof brand !== 'string') continue;
  const stored = brand.trim();
  if (!stored) continue;
  const renamed = tableEntry(BRAND_RENAMES, stored) || foldRenameFor(stored) || stored;
  if (renamedBrands.indexOf(renamed) === -1) renamedBrands.push(renamed);
}
state.purgedBrands = renamedBrands;

// Stored SKU keys are normalised, because filtering compares them against
// normalised row values. A key saved by an earlier version may still carry the
// -QARR suffix or an underscore prefix.
state.purgedSkus = [...new Set(state.purgedSkus.map(normalizeSku).filter(Boolean))];
for (const key of Object.keys(state.purgedSkuNames)) {
  const normalized = normalizeSku(key);
  if (normalized === key) continue;
  if (!state.purgedSkuNames[normalized])
    state.purgedSkuNames[normalized] = state.purgedSkuNames[key];
  delete state.purgedSkuNames[key];
}
if (!state.purgedSkuNames || typeof state.purgedSkuNames !== 'object') state.purgedSkuNames = {};
if (!state.rangeDefaults || typeof state.rangeDefaults !== 'object') state.rangeDefaults = {};
for (const config of RANGE_CONFIG) {
  state[config.stateKey] = { min: null, max: null };
  const saved = state.rangeDefaults[config.id];
  if (!saved || typeof saved !== 'object') {
    delete state.rangeDefaults[config.id];
    continue;
  }
  const min = Number.isFinite(saved.min) ? saved.min : null;
  const max = Number.isFinite(saved.max) ? saved.max : null;
  if (min === null && max === null) delete state.rangeDefaults[config.id];
  else state.rangeDefaults[config.id] = { min, max };
}
const appliedRangeDefaults = new Set();
state.hideSoldOut = false;
state.filtersEnabled = state.filtersEnabled !== false;
if (!Number.isFinite(state.fontSize) || state.fontSize < 50 || state.fontSize > 200)
  state.fontSize = 100;
// A saved position from an older or damaged state must not break panel build.
if (
  !state.pos ||
  typeof state.pos !== 'object' ||
  !Number.isFinite(state.pos.x) ||
  !Number.isFinite(state.pos.y)
) {
  state.pos = { x: null, y: null };
}
if (TAB_CONFIG.find(t => t.id === state.activeTab) === undefined) state.activeTab = 'general';
// Older states stored a price-mode toggle and a quantity box that no longer
// exist. A measured price is always shown, and the quantity comes from the sale.
delete state.priceMode;
delete state.cartQty;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return Object.assign({}, defaults, parsed, {
        unchecked: Object.assign({}, defaults.unchecked, parsed.unchecked || {}),
      });
    }
  } catch (_) {
    /* corrupt state is discarded rather than breaking the page */
  }
  return JSON.parse(JSON.stringify(defaults));
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (_) {
    /* storage full or blocked: the panel still works for this visit */
  }
}

// --- row scanning -----------------------------------------------------------

function sortedRowUnit(entry, row) {
  return entry.hideTarget || entry.row || row || null;
}

function rememberSortedRow(node) {
  if (alphabeticalOrder !== null && node) alphabeticalOrder.push(node);
}

function replaceSortedRow(previous, node) {
  if (alphabeticalOrder === null || !node) return;
  const index = alphabeticalOrder.indexOf(previous);
  if (index === -1) alphabeticalOrder.push(node);
  else alphabeticalOrder[index] = node;
}

function forgetSortedRow(node) {
  if (alphabeticalOrder === null || !node) return;
  const index = alphabeticalOrder.indexOf(node);
  if (index !== -1) alphabeticalOrder.splice(index, 1);
}

let scanCompletedOnce = false;

function scanRows() {
  if (!adapter) return false;
  const found = adapter.rows();

  // One row per product, always.
  //
  // The storefront can append its own rows on scroll — for example after a
  // filter makes the page short enough to re-trigger its loader. Those arrive
  // as second copies of products the panel already manages, which read as
  // duplicates and as rows that ignore the active filter.
  //
  // A repeated key means one of two very different things, and telling them apart
  // is the difference between discarding a duplicate and deleting the listing:
  //
  //   - the tracked row is still in the document: this new node is the duplicate,
  //     so it is removed;
  //   - the tracked row is gone: the theme re-rendered the listing, so the *new*
  //     node is the real row and has to be adopted, carrying the caches that
  //     describe it (a purged SKU, a measured price) across.
  //
  // Treating the second case as a duplicate emptied the panel: the new node was
  // removed, the old one was then dropped as stale, and the page kept rendering
  // while the panel counted nothing.
  const trackedByKey = new Map();
  for (const [row, entry] of rowData) {
    const key = entry.key || (entry.key = rowKeyOf(entry.hideTarget || entry.row));
    if (key) trackedByKey.set(key, row);
  }
  const isAttached = row => !!(row && row.parentNode);

  const known = new Set(rowData.keys());
  const freshRevive = [];
  for (const row of found) {
    if (known.has(row)) continue;
    const key = rowKeyOf(row);
    if (key && trackedByKey.has(key)) {
      const previous = trackedByKey.get(key);
      const previousAttached =
        isAttached(previous) ||
        isAttached(adapter.wrapperFor ? adapter.wrapperFor(previous) : previous);
      if (previousAttached) {
        const unit = adapter.wrapperFor ? adapter.wrapperFor(row) : row;
        if (unit && unit.parentNode) unit.remove();
        continue;
      }
      const carried = rowData.get(previous);
      const carriedUnit = sortedRowUnit(carried, previous);
      rowData.delete(previous);
      const parsed = adapter.parse(row);
      if (!parsed) {
        forgetSortedRow(carriedUnit);
        continue;
      }
      const nextEntry = Object.assign({}, carried, {
        data: parsed,
        hideTarget: adapter.hideTargetFor(row),
        key,
        row,
      });
      // The old price node is gone. Carrying its cache across would patch a
      // detached element; the new row has its own price markup.
      nextEntry.elPrice = null;
      nextEntry.originalHtml = null;
      nextEntry.listedIsSpecial = null;
      nextEntry.listedLabelKind = null;
      nextEntry.originalPriceStyle = null;
      rowData.set(row, nextEntry);
      freshRevive.push(row);
      replaceSortedRow(carriedUnit, sortedRowUnit(nextEntry, row));
      trackedByKey.set(key, row);
      continue;
    }
    const parsed = adapter.parse(row);
    if (!parsed) continue;
    const wrapper = adapter.wrapperFor ? adapter.wrapperFor(row) : row;
    const entry = {
      data: parsed,
      hideTarget: adapter.hideTargetFor(row),
      key: key || rowKeyOf(wrapper),
    };
    rowData.set(row, entry);
    freshRevive.push(row);
    rememberSortedRow(sortedRowUnit(entry, row));
    if (key) trackedByKey.set(key, row);
  }

  // Rows the storefront removed (a re-render) must not linger in counts.
  for (const row of Array.from(rowData.keys())) {
    if (found.indexOf(row) !== -1) continue;
    const entry = rowData.get(row);
    forgetSortedRow(sortedRowUnit(entry, row));
    rowData.delete(row);
  }
  recomputeRanges();
  saveState();
  // A scan is the one place every adoption path passes through. Sorting here
  // keeps a fill or a late storefront append sorted even when its caller only
  // scans (the observer's normal onNewRows path also refreshes sorting).
  if (alphabeticalOrder !== null) sortRowsByBrand();
  // Rows the storefront appended itself were never registered with the
  // theme's lazy loader either; revive their images like fill appends.
  // The first scan registers the site-rendered rows, which the loader owns.
  if (scanCompletedOnce) {
    for (const row of freshRevive) reviveAppendedImages(row);
  }
  scanCompletedOnce = true;
  return rowData.size > 0;
}

function rangeValueFor(entry, config) {
  if (!entry || !entry.data) return NaN;
  if (config.id === 'price' || config.id === 'pricePerStick') {
    const measured = measuredPriceFor(entry);
    const packagePrice = measured ? measured.unitPrice : entry.data.price;
    if (config.id === 'price') return packagePrice;
    return perStickPrice(packagePrice, packCountFromPack(entry.data.pack));
  }
  return entry.data[config.dataKey];
}

function boundedRange(config, which, value, range, minBound, maxBound) {
  const current = range || { min: minBound, max: maxBound };
  const min = Number.isFinite(current.min) ? current.min : minBound;
  const max = Number.isFinite(current.max) ? current.max : maxBound;
  if (!Number.isFinite(value)) return { min, max };
  const rounded = roundRangeValue(value, config.step, which === 'min' ? 'down' : 'up');
  if (which === 'min') return { min: Math.max(minBound, Math.min(rounded, max)), max };
  return { min, max: Math.min(maxBound, Math.max(rounded, min)) };
}

function recomputeRanges() {
  const stats = new Map(
    RANGE_CONFIG.map(config => [config.id, { min: Infinity, max: -Infinity, values: [] }])
  );
  for (const [, entry] of rowData) {
    for (const config of RANGE_CONFIG) {
      const value = rangeValueFor(entry, config);
      const bucket = stats.get(config.id);
      bucket.values.push(value);
      if (!rangeValuePlausible(config, value)) continue;
      if (value < bucket.min) bucket.min = value;
      if (value > bucket.max) bucket.max = value;
    }
  }
  rangeAvailability = new Map(
    RANGE_CONFIG.map(config => [config.id, dimensionAvailable(stats.get(config.id).values, config)])
  );
  for (const config of RANGE_CONFIG) {
    const bucket = stats.get(config.id);
    state[config.minKey] =
      bucket.min !== Infinity ? roundRangeValue(bucket.min, config.step, 'down') : null;
    state[config.maxKey] =
      bucket.max !== -Infinity ? roundRangeValue(bucket.max, config.step, 'up') : null;
    const saved = state.rangeDefaults[config.id];
    if (
      rangeAvailability.get(config.id) &&
      !appliedRangeDefaults.has(config.id) &&
      saved &&
      Number.isFinite(state[config.minKey]) &&
      Number.isFinite(state[config.maxKey])
    ) {
      const min = Math.max(
        state[config.minKey],
        Math.min(saved.min ?? state[config.minKey], state[config.maxKey])
      );
      const max = Math.min(state[config.maxKey], Math.max(saved.max ?? state[config.maxKey], min));
      state[config.stateKey] = { min, max };
      appliedRangeDefaults.add(config.id);
    }
  }
}

function roundRangeValue(value, step, direction) {
  const quotient = value / step;
  const epsilon = 1e-9;
  const rounded =
    direction === 'down' ? Math.floor(quotient + epsilon) : Math.ceil(quotient - epsilon);
  return Number((rounded * step).toFixed(10));
}

// The brand a row belongs to, resolved once and cached on the entry.
//
// Order is deliberate: the site's own attribute first, the catalog index second,
// then the row's own title as a last resort — a sale can stock a product the
// catalog does not list (K5-RP47048 on /cp-swanky-soiree-redux is one), and its
// title still names the house. "Unknown" now means no source named any brand.
//
// The title is passed with the brand because some marcas only exist there: the
// site files every Undercrown and Tabak Especial product under Drew Estate, and
// the product title is the only evidence of the marque.
function brandOf(entry) {
  if (entry.brand !== undefined) return entry.brand;
  const resolved =
    enrichment && typeof enrichment.resolve === 'function'
      ? enrichment.resolve(entry.data)
      : { brand: entry.data.brand, sku: entry.data.sku, source: entry.data.brand ? 'dom' : 'none' };

  const title = entry.data && entry.data.name ? entry.data.name : '';
  let canonical = resolved.brand
    ? brandIndex.resolve(resolved.brand, title)
    : brandIndex.resolveTitle(title);
  // "Unknown" is the sort sentinel and an honest label: it must be returned
  // when no source names a brand, never an empty string.
  if (!canonical) canonical = 'Unknown';

  entry.resolved = resolved;
  entry.brand = canonical;
  entry.sku = resolved.sku || entry.data.sku || null;
  return canonical;
}

// Every brand a row carries, primary first. A mixed pack lists more than one, and
// that is the only reason brand hiding needs the full list.
//
// The marque's own house is excluded: an Undercrown row belongs to Undercrown,
// not also to Drew Estate, or hiding Undercrown could never hide anything. Only
// a genuine second house named in the title ("Nub & Cain") adds an entry.
function brandsOf(entry) {
  if (entry.brands !== undefined) return entry.brands;
  const primary = brandOf(entry);
  const title = String(entry.data.name || '');
  const brands = [primary];
  for (const name of brandIndex.brandsInTitle(title, primary)) brands.push(name);
  entry.brands = brands;
  return brands;
}

function skuOf(entry) {
  if (entry.sku === undefined) brandOf(entry);
  return entry.sku;
}

// The line a product belongs to, resolved once and cached like its brand.
//
// The line is the storefront's own name for the product family — the title of the
// product page, "Oliva Serie V Melanio" — because that is what a shopper calls the
// line. Reading it out of a row's title instead is what produced the previous
// errors: the title carries size and packaging on top, and stripping those back
// dropped or mangled parts of the name ("La Aurora" for "La Aurora 107 Nicaragua",
// "Perdomo Lot" for "Perdomo Lot 23", "JCN Diamond Crown" for "Diamond Crown").
//
// The family name comes from the catalogue index when the pack is known. A
// category card is itself a product family, so its own name is the answer. Only
// when neither is available does it fall back to reading the title, which is what
// a sale advertises for a product the catalogue does not list.
// The brand plus the first wrapper word the row's title states, for rows
// whose derived line is only the brand. Wrapper variants are discrete
// lines in this panel, so "Nicaraguan Overruns" + title "…Robusto Maduro…"
// is "Nicaraguan Overruns Maduro", matching its catalogued siblings.
// Returns '' when the title states no wrapper word.
const WRAPPER_ABBREV_DISPLAY = { hab: 'Habano', mad: 'Maduro', nat: 'Natural' };

function wrapperAppendedLine(entry, brand) {
  const wrapperSet = new Set(
    (typeof WRAPPER_WORDS !== 'undefined' ? WRAPPER_WORDS : []).map(word =>
      String(word)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
    )
  );
  const brandTokens = new Set(lineKey(brand).split(' ').filter(Boolean));
  const texts = [entry.data && entry.data.name ? String(entry.data.name) : ''];
  try {
    const host = entry.hideTarget || entry.row;
    const titleEl = host && host.querySelector ? host.querySelector('.card-title') : null;
    if (titleEl && titleEl.textContent) texts.push(String(titleEl.textContent));
  } catch (_) {}
  const displayFor = core =>
    WRAPPER_ABBREV_DISPLAY[core] || core.charAt(0).toUpperCase() + core.slice(1);
  for (const text of texts) {
    const tokens = text
      .split(/[^A-Za-z0-9.]+/)
      .map(token => token.toLowerCase().replace(/[^a-z0-9]/g, ''))
      .filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      const pair = tokens[i] + ' ' + (tokens[i + 1] || '');
      if (pair === 'shade grown' || pair === 'sun grown') {
        return brand + ' ' + displayFor(tokens[i]) + ' Grown';
      }
      if (brandTokens.has(tokens[i])) continue;
      if (wrapperSet.has(tokens[i])) return brand + ' ' + displayFor(tokens[i]);
    }
  }
  return '';
}

function lineOf(entry) {
  if (entry.line !== undefined) return entry.line;
  const row = entry.data || {};
  const name = row.name ? String(row.name) : '';
  const parent = parentNameOf(entry);
  // Title parsing needs the brand directory's size-word guard. Before the
  // directory lands, "El Titan de Bronze" would be cut at "Titan" and offer a
  // purge named "El". Wait for the guard instead of publishing a false line.
  const canReadTitle =
    brandIndex && brandIndex.size > 0 && typeof brandIndex.leadingBrandSpan === 'function';
  let lineName = parent ? lineForParentName(parent) : canReadTitle ? lineNameFor(name) : '';
  if (!lineName && !parent && canReadTitle) {
    // The row name can omit the size the card title carries ("Rough Cuts
    // Halfpint Natural [mazo/20]" over "(4.7\"x32) - 20 Cigars"); the title
    // is the last evidence for a line.
    const host = entry.hideTarget || entry.row;
    const titleEl = host && host.querySelector ? host.querySelector('.card-title') : null;
    const domTitle = titleEl ? String(titleEl.textContent || '') : '';
    if (domTitle && domTitle !== name) lineName = lineNameFor(domTitle);
  }
  // A two-blend bundle ("Alpha vs Beta") has no single line: naming the pair
  // would hide exactly one SKU under a "line" label. Offer no line at all.
  if (/\b(vs\.?|versus)\b/i.test(lineName)) lineName = '';
  // The pre-split folded key, kept only so a line purge saved before wrapper
  // variants became discrete lines still hides its variants.
  let foldedName = parent ? foldedLineForParentName(parent) : lineName;
  if (/\b(vs\.?|versus)\b/i.test(foldedName)) foldedName = '';
  // A candidate that is only the brand would split a wrapper family when
  // siblings carry the wrapper ("Nicaraguan Overruns" beside "…Maduro"):
  // prepend the brand to the wrapper word the title states so the row
  // joins its siblings. With no wrapper stated the brand-only line stands
  // (it is the reviewed purge key for "Montecristo Robusto" &c). A
  // brand-plus-shape candidate ("… Box-Pressed" with the wrapper dropped)
  // is the same defect one word longer and gets the same treatment.
  if (brandIndex) {
    let brand = '';
    try {
      brand = brandOf(entry);
    } catch (_) {}
    if (brand && brand !== 'Unknown') {
      const brandKeyVal = lineKey(brand);
      const brandOnly = value => !!value && lineKey(value) === brandKeyVal;
      const brandPlusShapeOnly = value => {
        if (!value) return false;
        const key = lineKey(value);
        if (!key.startsWith(brandKeyVal + ' ')) return false;
        const rest = key.slice(brandKeyVal.length + 1).split(' ').filter(Boolean);
        return (
          rest.length > 0 && rest.every(token => token === 'bp' || token === 'box' || token === 'pressed')
        );
      };
      const needsWrapper = value => brandOnly(value) || brandPlusShapeOnly(value);
      if (needsWrapper(lineName) || needsWrapper(foldedName)) {
        const wrapped = wrapperAppendedLine(entry, brand);
        if (wrapped) {
          if (needsWrapper(lineName)) lineName = wrapped;
          if (needsWrapper(foldedName)) foldedName = wrapped;
        }
      }
    }
  }
  entry.lineName = lineName;
  entry.line = lineName ? lineKey(lineName) : '';
  entry.foldedLine = foldedName ? lineKey(foldedName) : entry.line;
  return entry.line;
}

// Whether a saved line purge hides this entry, under its discrete key or under
// the folded key a purge saved before wrapper variants were split.
function lineIsPurged(entry) {
  const line = lineOf(entry);
  if (!line) return false;
  if (state.purgedLines.indexOf(line) !== -1) return true;
  const folded = entry.foldedLine;
  return !!folded && folded !== line && state.purgedLines.indexOf(folded) !== -1;
}

// The product family a row belongs to, or '' when neither the catalogue nor the
// page states one.
function parentNameOf(entry) {
  const row = entry.data || {};
  // A category card is itself a parent product. Its card title can carry a size
  // and pack, so the catalogue's parent name is the authority when the ID resolves.
  if (row.layout === 'category') {
    if (enrichment && row.productId && enrichment.productFor) {
      const product = enrichment.productFor(row.productId);
      if (product && product.name) return String(product.name);
    }
    return row.name ? String(row.name) : '';
  }
  if (!enrichment || !row.sku) return '';
  const parent = enrichment.productNameForSku(row.sku, row.name || '');
  return parent || '';
}

// A readable label for a purged line, taken from a row on the page when possible.
function lineLabelFor(key) {
  if (state.purgedLineNames && state.purgedLineNames[key]) return state.purgedLineNames[key];
  for (const [, entry] of rowData) {
    if (lineOf(entry) === key && entry.lineName) return entry.lineName;
  }
  return key;
}

function refreshResolvedBrands() {
  for (const [, entry] of rowData) {
    delete entry.brand;
    delete entry.brands;
    delete entry.sku;
    delete entry.resolved;
    delete entry.line;
    delete entry.lineName;
    delete entry.foldedLine;
  }
  // A preview is keyed by canonical name, so a resolver change orphans it.
  previewBrand = null;
}

// --- filtering --------------------------------------------------------------

function getUniqueValues(tabId) {
  const values = new Set();
  for (const [, entry] of rowData) {
    if (tabId === 'brand') {
      values.add(brandOf(entry));
      continue;
    }
    const v = entry.data[tabId];
    if (v !== undefined && v !== null && v !== '') values.add(v);
  }
  return [...values].sort((a, b) => String(a).localeCompare(String(b)));
}

function isTabValueUnchecked(tabId, entry) {
  const unchecked = state.unchecked[tabId];
  if (!unchecked || unchecked.length === 0) return false;
  if (tabId === 'brand') return unchecked.includes(brandOf(entry));
  const rowVal = entry.data[tabId];
  if (rowVal === undefined || rowVal === null || rowVal === '') return false;
  return unchecked.includes(rowVal);
}

function rowPassesFilters(entry, skipTabId) {
  if (!state.filtersEnabled) return true;
  if (previewBrand !== null && brandOf(entry) !== previewBrand) return false;
  if (previewBrand === null && state.hideSoldOut && entry.data.soldOut) return false;

  // A hidden brand hides a product whose brand it is. A mixed multi-brand bundle
  // carries more than one brand, so hiding one of its brands leaves it visible
  // until its SKU is purged.
  const entryBrands = brandsOf(entry);
  const allBrandsHidden = entryBrands.every(brand => state.purgedBrands.indexOf(brand) !== -1);
  if (allBrandsHidden) return false;
  // SKU purges compare on the normalised form. The stored key has the -QARR
  // suffix and underscore prefix stripped, so comparing it against the raw row
  // value never matched and the purge silently did nothing.
  const sku = normalizeSku(skuOf(entry));
  if (sku && state.purgedSkus.indexOf(sku) !== -1) return false;

  // A hidden line hides every product in that line, and only that line: the
  // key is the full text before the vitola, so a collaboration whose line has
  // its own name stays visible. A purge saved under the old folded key (before
  // wrapper variants were split) still hides every variant.
  if (lineIsPurged(entry)) return false;

  for (const config of RANGE_CONFIG) {
    // A dimension the listing cannot supply (see dimensionAvailable) never
    // filters, whatever range an earlier page saved as its default.
    if (rangeAvailability.get(config.id) === false) continue;
    const range = state[config.stateKey];
    const value = rangeValueFor(entry, config);
    if (!rangeValuePlausible(config, value)) continue;
    if (range.min !== null && value < range.min) return false;
    if (range.max !== null && value > range.max) return false;
  }

  for (const tab of TAB_CONFIG) {
    if (tab.id === skipTabId) continue;
    if (tab.type !== 'checkbox') continue;
    if (isTabValueUnchecked(tab.id, entry)) return false;
  }
  return true;
}

// Hiding a row must be durable: the storefront re-renders rows and can reset an
// inline `display`. A class plus an attribute survives that, and a
// stylesheet rule with !important wins over the site's own styles.
const HIDDEN_CLASS = 'cp-row-hidden';
const HIDDEN_ATTR = 'data-cp-hidden';

function ensureHiddenRule() {
  if (document.getElementById('cigarpage-filter-hide-rule')) return;
  const style = document.createElement('style');
  style.id = 'cigarpage-filter-hide-rule';
  style.textContent =
    '.' +
    HIDDEN_CLASS +
    '{display:none !important;}' +
    // A row the site just added is hidden until the next filter pass judges it,
    // so it can never flash unfiltered while a filter is active.
    '.cp-row-pending{display:none !important;}';
  (document.head || document.documentElement).appendChild(style);
}

function applyFilters() {
  ensureHiddenRule();
  for (const [, entry] of rowData) {
    const hide = !rowPassesFilters(entry, null);
    const target = entry.hideTarget;
    if (!target) continue;
    // Record the canonical brand the panel decided on. The raw
    // data-product-brand is not the same thing (aliases fold Acid and Liga
    // Privada into Drew Estate), so anything inspecting a row needs this.
    const brand = brandOf(entry);
    if (brand && target.getAttribute('data-cp-brand') !== brand) {
      target.setAttribute('data-cp-brand', brand);
    }
    const line = lineOf(entry);
    if (line && target.getAttribute('data-cp-line') !== line) {
      target.setAttribute('data-cp-line', line);
    } else if (!line && target.hasAttribute('data-cp-line')) {
      // A row can arrive carrying a line it does not own, so the attribute must be
      // cleared when this row has none rather than left to describe the old one.
      target.removeAttribute('data-cp-line');
    }
    // Rows arriving from the site are marked pending by the observer so they
    // never render unfiltered; this pass decides their real state.
    target.classList.remove('cp-row-pending');
    const wasHidden = target.classList.contains(HIDDEN_CLASS) || target.style.display === 'none';
    // Keep the inline style in step with the class so anything reading
    // style.display (including the copy action) still sees the truth.
    if (hide) {
      target.classList.add(HIDDEN_CLASS);
      target.setAttribute(HIDDEN_ATTR, '1');
      target.style.display = 'none';
    } else if (wasHidden) {
      target.classList.remove(HIDDEN_CLASS);
      target.removeAttribute(HIDDEN_ATTR);
      target.style.display = '';
    }
    // A row measured while hidden was patched on whichever price copy the DOM
    // offered first, often the mobile one. Once the row is visible, move the
    // patch (or restore it) using the copy actually on screen.
    if (!hide && (wasHidden || (entry.elPrice && !nodeHasBox(entry.elPrice)))) {
      resetPriceNode(entry);
      applyDecodedPrice(entry);
    }
  }
}

function getCountsFor(tabId, value) {
  let visible = 0;
  let total = 0;
  for (const [, entry] of rowData) {
    const matches = tabId === 'brand' ? brandOf(entry) === value : entry.data[tabId] === value;
    if (!matches) continue;
    total++;
    // Count how many rows would show if this tab's value were selected. Passing
    // the tab id keeps the value's own unchecked state from forcing 0/N.
    if (rowPassesFilters(entry, tabId)) visible++;
  }
  return { visible, total };
}

// --- sorting ----------------------------------------------------------------

// The name the shopper actually sees. A theme update can replace a row's title
// after the first scan, so the cached parse is only a fallback.
function displayNameFor(entry) {
  const row = entry && (entry.hideTarget || entry.row);
  if (row && row.querySelector) {
    const selector =
      entry.data && entry.data.layout === 'deal-list'
        ? '.information-data .product-name'
        : '.card-title';
    const node = row.querySelector(selector);
    if (node) {
      const text = String(node.textContent || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (text) return text;
    }
  }
  return String((entry && entry.data && entry.data.name) || '');
}

// Sorting is by brand, then item name. The comparator itself lives in
// src/model/sort.js so it can be tested without a browser.
function getSortGroups() {
  const groups = new Map();
  for (const [, entry] of rowData) {
    // The sortable unit is the row's hide target: a table row, or the `li`
    // that wraps a grid card. Moving the card alone would not reorder a grid
    // where every card is the only child of its own parent.
    const node = entry.hideTarget || entry.row;
    if (!node) continue;
    const parent = node.parentNode;
    if (!parent) continue;
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push({
      node,
      brand: String(brandOf(entry) || ''),
      name: displayNameFor(entry),
    });
  }
  return groups;
}

function sortRowsByBrand() {
  const groups = getSortGroups();
  if (alphabeticalOrder === null) {
    alphabeticalOrder = [];
    for (const [, list] of groups) {
      for (const item of list) alphabeticalOrder.push(item.node);
    }
  }
  for (const [parent, list] of groups) {
    list.sort(compareProductEntries);
    for (const item of list) parent.appendChild(item.node);
  }
}

function restoreRowOrder() {
  if (alphabeticalOrder === null) return;
  for (const node of alphabeticalOrder) {
    const parent = node.parentNode;
    if (parent) parent.appendChild(node);
  }
  alphabeticalOrder = null;
}

function refreshSorting() {
  if (alphabeticalOrder !== null) sortRowsByBrand();
}

// --- purge actions ----------------------------------------------------------

function refreshAfterPurge() {
  saveState();
  exitPreview();
  // A purge changes both the list it came from and the Hidden tab, so both are
  // redrawn rather than guessing which one is on screen.
  renderTab('brand');
  renderTab('purged');
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
}

// Hiding a brand, with one behaviour rather than two.
//
// The old pair ("Hide Always" and "Hide When Not Bundled") asked the panel to
// decide whether a row was a bundle, and bundle detection is guesswork. In
// practice both modes meant: hide this brand's products, leave mixed multi-brand
// packs alone — which is what SKU purging covers. So there is one rule now: a
// hidden brand hides a product that belongs to that brand, and a product carrying
// several brands is a bundle that stays until its SKU is purged.
function purgeBrand(brand) {
  state.ignoredBrands = state.ignoredBrands.filter(b => b !== brand);
  if (!state.purgedBrands.includes(brand)) state.purgedBrands.push(brand);
  refreshAfterPurge();
}

function restoreBrand(brand) {
  state.purgedBrands = state.purgedBrands.filter(b => b !== brand);
  state.ignoredBrands = state.ignoredBrands.filter(b => b !== brand);
  // A brand can be purged while its own checkbox is unchecked. Restoring the
  // purge must not leave that stale unchecked value hiding the rows forever.
  if (Array.isArray(state.unchecked.brand)) {
    state.unchecked.brand = state.unchecked.brand.filter(value => value !== brand);
  }
  refreshAfterPurge();
}

// A SKU purge records the SKU as identity and the pack's display name for the
// list in the panel. If no name is known the SKU is shown instead, so a purge is
// never listed as a blank row.
function purgeSku(sku, displayName) {
  const key = normalizeSku(sku);
  if (!key) return false;
  if (!state.purgedSkus.includes(key)) state.purgedSkus.push(key);
  const name = String(displayName || '').trim();
  if (name) state.purgedSkuNames[key] = name;
  refreshAfterPurge();
  return true;
}

function restoreSku(sku) {
  state.purgedSkus = state.purgedSkus.filter(s => s !== sku);
  if (state.purgedSkuNames[sku]) delete state.purgedSkuNames[sku];
  refreshAfterPurge();
}

// Hiding a line records the key it compares on and the readable name it lists
// under, so the Hidden tab can show "Montecristo" rather than a normalised key.
function purgeLine(lineKey, displayName) {
  if (!lineKey) return false;
  if (!state.purgedLines.includes(lineKey)) state.purgedLines.push(lineKey);
  state.purgedLineNames = state.purgedLineNames || {};
  const name = String(displayName || '').trim();
  if (name) state.purgedLineNames[lineKey] = name;
  refreshAfterPurge();
  return true;
}

function restoreLine(lineKey) {
  state.purgedLines = state.purgedLines.filter(l => l !== lineKey);
  if (state.purgedLineNames) delete state.purgedLineNames[lineKey];
  refreshAfterPurge();
}

// The label for a purged SKU: its display name, or the SKU when none is known.
function skuLabelFor(sku) {
  const name = state.purgedSkuNames[sku];
  return name ? name : sku;
}

// A SKU purged before names were recorded has none stored. Recover it from a row
// currently on the page when possible, so an old purge is not listed as a raw SKU.
function backfillPurgedSkuNames() {
  let changed = false;
  for (const sku of state.purgedSkus) {
    if (state.purgedSkuNames[sku]) continue;
    for (const [, entry] of rowData) {
      if (normalizeSku(skuOf(entry)) !== sku) continue;
      const name = String(entry.data.name || '').trim();
      if (!name) continue;
      state.purgedSkuNames[sku] = name;
      changed = true;
      break;
    }
  }
  if (changed) saveState();
  return changed;
}

function isBrandPurged(brand) {
  return state.purgedBrands.includes(brand);
}

// --- preview ----------------------------------------------------------------

function exitPreview() {
  if (previewBrand === null) return;
  previewBrand = null;
  updatePanelPreviewUi();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
}

function startPreview(brand) {
  previewBrand = brand;
  updatePanelPreviewUi();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
}

// --- price probing ----------------------------------------------------------

// How many units a measurement should add to the cart.
//
// The quantity box is gone, so the quantity has to come from something the sale
// states. A deal headline is the authority: "price drops to $19.99 on 4+" means
// the discount only exists at 4, and measuring at 1 would report the page price
// forever. Sales without a stated tier fall back to FALLBACK_MEASURE_QTY, the
// site's own most common 4+ threshold; if the cart applies no reduction there,
// the measured price simply equals the page price, which is reported honestly.
const FALLBACK_MEASURE_QTY = 4;

function measurementQuantity() {
  const tier = dealGroup && dealGroup.title ? parseTierFromTitle(dealGroup.title) : null;
  if (tier && Number.isFinite(tier.minQty) && tier.minQty > 1) return tier.minQty;
  return FALLBACK_MEASURE_QTY;
}

// Both probes touch the same cart, so both must wait for the storefront's own
// listing load: during that window its cart handlers can empty or rewrite the
// cart between the probe's add and its read.
async function awaitListingLoad() {
  if (!listingLoad) return;
  try {
    await listingLoad;
  } catch (_) {
    /* a failed load must not block a measurement */
  }
}

// Cart prices are measured one product at a time, on request. A page with 500
// rows cannot afford 500 cart writes, and an invented number is worse than an
// honest "page price".
async function probePriceFor(entry, qtyOverride) {
  const row = entry.data;
  if (!row || !row.productId) {
    setProbeStatus(priceProbe, 'error', 'No product ID for this row');
    return null;
  }

  if (listingLoad) {
    setProbeStatus(priceProbe, 'loading', 'Waiting for the listing to finish loading…');
    await awaitListingLoad();
  }

  setProbeStatus(priceProbe, 'loading', 'Measuring cart price…');

  try {
    const qty = Number.isFinite(qtyOverride) ? qtyOverride : measurementQuantity();
    const result = await probeCartPrice({
      productId: row.productId,
      sku: row.sku,
      qty,
      pagePrice: row.price,
      optionSelections: [],
    });

    if (!result.ok) {
      setProbeStatus(priceProbe, 'error', result.error || 'Probe failed');
      return null;
    }

    const key = row.sku || row.productId;
    priceProbe.prices.set(key, result);
    setProbeStatus(
      priceProbe,
      'ready',
      'Cart price $' +
        Number(result.unitPrice).toFixed(2) +
        (result.qty > 1 ? ' ea @ ' + result.qty + '×' : '')
    );
    applyDecodedPrices();
    return result;
  } catch (err) {
    setProbeStatus(priceProbe, 'error', err && err.message ? err.message : String(err));
    return null;
  }
}

// The decode button locks once every measurable pack on the page has a
// decoded price shown: there is nothing left for a click to do until the
// cache expires or a shown price changes under it.
function decodeButtonState() {
  if (decodeInProgress) return { disabled: true, text: 'Decoding…' };
  let measurable = 0;
  for (const [, entry] of rowData) {
    if (!canMeasureEntry(entry) || entry.data.soldOut) continue;
    if (!Number.isFinite(Number(entry.data.price))) continue;
    measurable++;
    if (!measuredPriceFor(entry)) return { disabled: false, text: 'Decode Cart Pricing' };
  }
  return measurable > 0
    ? { disabled: true, text: 'Cart prices already decoded' }
    : { disabled: false, text: 'Decode Cart Pricing' };
}

function refreshDecodeButton() {
  const button = panel && panel.querySelector('#cp-decode-prices-btn');
  if (!button) return;
  if (adapter && adapter.layout === 'category') return;
  const state = decodeButtonState();
  button.disabled = state.disabled;
  button.textContent = state.text;
  button.classList.toggle('cp-decode-done', state.disabled && !decodeInProgress);
}

// Every measurable pack on the page, hidden rows included: a price hidden
// behind a filter is still worth remembering for the next visit.
function decodeRequests() {
  const requests = [];
  for (const [, entry] of rowData) {
    if (!canMeasureEntry(entry)) continue;
    if (entry.data.soldOut) continue;
    // A row that already has a price is measured. Skipping it lets a capped
    // pass continue with the rows it could not reach instead of spending
    // the cart's capacity on the same rows again.
    if (measuredPriceFor(entry)) continue;
    const pagePrice = Number(entry.data.price);
    if (!Number.isFinite(pagePrice)) continue;
    requests.push({
      productId: entry.data.productId,
      sku: skuOf(entry),
      pagePrice,
      optionSelections: entry.data.optionSelections,
    });
  }
  return requests;
}

async function decodeAllPrices() {
  if (decodeInProgress) return;
  const button = panel && panel.querySelector('#cp-decode-prices-btn');
  if (!decodeRequests().length) {
    const state = decodeButtonState();
    setProbeStatus(
      priceProbe,
      state.disabled ? 'ready' : 'error',
      state.disabled ? 'Cart prices already decoded' : 'No in-stock packs can be decoded'
    );
    refreshDecodeButton();
    return;
  }

  if (
    typeof window.confirm === 'function' &&
    !window.confirm('After decoding, coupon codes in your cart may need to be re-added. Continue?')
  ) {
    return;
  }

  decodeInProgress = true;
  if (button) {
    button.disabled = true;
    button.textContent = 'Decoding…';
    button.classList.remove('cp-decode-done');
  }
  if (listingLoad) {
    setProbeStatus(priceProbe, 'loading', 'Waiting for the listing to finish loading…');
    await awaitListingLoad();
  }
  const totalRequested = decodeRequests().length;
  let totalDecoded = 0;
  let lastError = null;
  try {
    // One pass usually covers a page; a page bigger than the cart limit
    // takes another pass over whatever is still unmeasured. A pass that
    // measures nothing stops the loop instead of spinning on refusals.
    for (let pass = 0; pass < 10; pass++) {
      const pending = decodeRequests();
      if (!pending.length) break;
      setProbeStatus(priceProbe, 'loading', 'Decoding ' + pending.length + ' cart prices…');
      let decodedNow = 0;
      if (pending.length === 1) {
        const request = pending[0];
        const entry = [...rowData.values()].find(
          candidate => normalizeSku(skuOf(candidate)) === normalizeSku(request.sku)
        );
        const result = entry ? await probePriceFor(entry, 1) : null;
        if (!result || !result.ok) {
          lastError = (result && result.error) || 'Cart decode failed';
          break;
        }
        priceProbe.prices.set(
          request.sku || request.productId,
          Object.assign({}, result, { bulk: true })
        );
        cacheDecodedPrices([request], { [normalizePriceCacheSku(request.sku)]: result.unitPrice });
        decodedNow = 1;
      } else {
        const result = await decodeCartPrices(pending);
        if (!result || !result.ok) {
          lastError = (result && result.error) || 'Cart decode failed';
          break;
        }
        for (const request of pending) {
          const key = normalizeSku(request.sku);
          const unitPrice = result.prices && result.prices[key];
          if (!Number.isFinite(unitPrice)) continue;
          priceProbe.prices.set(request.sku || request.productId, {
            ok: true,
            unitPrice,
            qty: 1,
            pagePrice: request.pagePrice,
            measuredAt: Date.now(),
            bulk: true,
          });
          decodedNow++;
        }
        cacheDecodedPrices(pending, result.prices);
      }
      totalDecoded += decodedNow;
      applyDecodedPrices();
      refreshRangeFilters();
      if (!decodedNow) break;
    }
    const remaining = decodeRequests().length;
    if (totalDecoded === 0 && lastError) {
      setProbeStatus(priceProbe, 'error', lastError);
    } else {
      setProbeStatus(
        priceProbe,
        'ready',
        'Decoded ' +
          totalDecoded +
          ' of ' +
          totalRequested +
          ' cart prices' +
          (remaining ? '; ' + remaining + ' could not be decoded' : '')
      );
    }
  } catch (err) {
    setProbeStatus(priceProbe, 'error', err && err.message ? err.message : String(err));
  } finally {
    decodeInProgress = false;
    refreshDecodeButton();
  }
}

async function emptyCartFromPanel(event) {
  if (event && event.preventDefault) event.preventDefault();
  if (
    typeof window.confirm !== 'function' ||
    !window.confirm('Empty your CigarPage cart? Applied coupons are removed too.')
  ) {
    return;
  }
  const button = event && event.currentTarget;
  if (button) button.disabled = true;
  setProbeStatus(priceProbe, 'loading', 'Emptying cart…');
  try {
    const result = await emptyCart();
    setProbeStatus(
      priceProbe,
      result.ok ? 'ready' : 'error',
      result.ok ? 'Cart emptied' : result.error || 'Could not empty the cart'
    );
  } catch (err) {
    setProbeStatus(priceProbe, 'error', err && err.message ? err.message : String(err));
  } finally {
    if (button) button.disabled = false;
  }
}

// Probe status is shown in one small line under the panel, so the user can see
// what is happening without a mode switch.
function setProbeStatus(probe, status, message) {
  probe.status = status;
  probe.message = message;
  // Which probe spoke last decides what the shared status line says. The clock is
  // shared: two independent counters tie after one report each.
  probe.seq = ++probeClock;
  renderPriceStatus();
}

// Render the always-on price stack into a row's price node: cart price
// (only once measured), then the listed page price, lowest first. MSRP
// lives in a sibling node and is never touched.
// The node's original HTML is remembered so a reset restores the storefront
// markup exactly, and so re-rendering never stacks on a previous patch.
function applyDecodedPrice(entry) {
  renderPriceStack(entry);
}

function applyDecodedPrices() {
  for (const [, entry] of rowData) applyDecodedPrice(entry);
  refreshDecodeButton();
}

// Decoded prices belong to the sale URL that produced them. The same SKU can
// carry a different secret price on another sale, so the cache key includes the
// page path and a cached measurement is ignored when the shown price changes.
function restoreDecodedPriceCache() {
  const cached = readPriceCache(localStorage, location, Date.now());
  let restored = 0;
  for (const [sku, entry] of Object.entries(cached)) {
    if (priceProbe.prices.has(sku)) continue;
    priceProbe.prices.set(sku, {
      ok: true,
      unitPrice: entry.unitPrice,
      qty: entry.qty,
      pagePrice: entry.pagePrice,
      measuredAt: entry.timestamp,
      bulk: true,
      cached: true,
    });
    restored++;
  }
  return restored;
}

function cacheDecodedPrices(requests, prices) {
  const measurements = {};
  const now = Date.now();
  for (const request of requests) {
    const sku = normalizePriceCacheSku(request.sku);
    const unitPrice = prices && prices[sku];
    if (!sku || !Number.isFinite(unitPrice)) continue;
    measurements[sku] = {
      unitPrice,
      pagePrice: Number(request.pagePrice),
      qty: 1,
      timestamp: now,
    };
  }
  return mergePriceCache(localStorage, location, measurements, now);
}

// The best price known for a row, or null.
//
// A price is shown only after the bulk decoder measured that exact pack.
function measuredPriceFor(entry) {
  const key = entry.data.sku || entry.data.productId;
  const direct = priceProbe.prices.get(key) || priceProbe.prices.get(normalizeSku(key));
  if (!direct || !direct.ok) return null;
  if (
    direct.cached &&
    Number.isFinite(direct.pagePrice) &&
    Number.isFinite(Number(entry.data.price)) &&
    Math.round(direct.pagePrice * 100) !== Math.round(Number(entry.data.price) * 100)
  ) {
    return null;
  }
  return {
    unitPrice: direct.unitPrice,
    qty: direct.qty,
    pagePrice: Number.isFinite(direct.pagePrice) ? direct.pagePrice : entry.data.price,
    percentOff: percentOffFor(entry.data.price, direct.unitPrice),
    source: 'pack',
    bulk: direct.bulk === true,
  };
}

function percentOffFor(pagePrice, unitPrice) {
  // Number(null) and Number('') are 0, so a missing price would read as a 100%
  // discount rather than "unknown". Callers guard today; the arithmetic itself
  // must not depend on that.
  if (
    pagePrice === null ||
    pagePrice === undefined ||
    unitPrice === null ||
    unitPrice === undefined
  ) {
    return null;
  }
  const page = Number(pagePrice);
  const unit = Number(unitPrice);
  if (!Number.isFinite(page) || !Number.isFinite(unit) || page <= 0) return null;
  return ((page - unit) / page) * 100;
}

function priceSelectorFor(entry) {
  return entry.data && entry.data.layout === 'deal-list'
    ? '[data-product-price-without-tax]'
    : '.price-section--primary, [data-live-amount]';
}

function nodeHasBox(node) {
  try {
    return !!(node && node.getClientRects && node.getClientRects().length > 0);
  } catch (_) {
    return false;
  }
}

function entryContainsNode(entry, node) {
  if (!node) return false;
  const source = entry.hideTarget || entry.row;
  if (!source) return !!node.parentNode;
  if (source === node) return true;
  if (source.contains) return source.contains(node);
  return !!node.parentNode;
}

// Restore the page's own price markup and forget the node. Used when the site
// replaced the row, or when a hidden mobile copy must give way to the visible
// desktop copy.
function resetPriceNode(entry) {
  const node = entry.elPrice;
  if (node && entry.originalHtml) {
    node.innerHTML = entry.originalHtml;
    node.title = '';
    node.classList.remove('cp-price-patched');
  }
  entry.elPrice = null;
  entry.originalHtml = null;
  entry.listedIsSpecial = null;
  entry.listedLabelKind = null;
  entry.originalPriceStyle = null;
}

function priceNodeOf(entry) {
  const cached = entry.elPrice;
  if (cached) {
    if (!entryContainsNode(entry, cached)) {
      resetPriceNode(entry);
    } else if (!nodeHasBox(cached)) {
      // A hidden row's first price node is often the off-screen mobile copy.
      // Re-resolve as soon as a visible copy exists so the patch lands on it.
      const replacement = findAnyPriceNode(entry);
      if (replacement && replacement !== cached && nodeHasBox(replacement)) resetPriceNode(entry);
    }
  }
  if (!entry.elPrice) entry.elPrice = findAnyPriceNode(entry);
  return entry.elPrice || null;
}

// The node the stack replaces. `.final-price` is the container that holds the
// labels and the value on every layout (grid, list, category) while MSRP sits
// in a sibling block, so patching it can never wipe the MSRP. The older
// per-layout selectors remain as fallbacks for markup without `.final-price`.
function findAnyPriceNode(entry) {
  return findPriceNode(entry, '.final-price') || findPriceNode(entry, priceSelectorFor(entry));
}

function findPriceNode(entry, selector) {
  const source = entry.hideTarget || entry.row;
  if (!source || !source.querySelectorAll) return null;
  const nodes = source.querySelectorAll(selector);
  // Deal rows carry the same price twice: once in the mobile block and once in
  // the desktop cell. Patching the first (hidden) copy makes the measurement
  // invisible at desktop width.
  for (const node of nodes) {
    if (node.getClientRects().length > 0) return node;
  }
  return nodes[0] || null;
}

// Remember the storefront's own price presentation before the first patch:
// its HTML (for reset), whether it labelled the price "Special", and the
// colour the value rendered in, which the listed line keeps.
function captureOriginalPrice(entry, node) {
  if (entry.originalHtml == null) entry.originalHtml = node.innerHTML;
  if (entry.listedLabelKind == null) {
    let kind = 'listed';
    const source = entry.hideTarget || entry.row;
    if (source && source.querySelectorAll) {
      source
        .querySelectorAll('.price-now-label, .price-label, [data-special-price-label]')
        .forEach(label => {
          if (/special/i.test(label.textContent || '')) kind = 'special';
        });
    }
    // Category cards price from a variant ("Starting at: $X"); that wording
    // is the listed line's label there, not a plain listing price.
    if (/starting at/i.test(node.textContent || '')) kind = 'starting';
    entry.listedLabelKind = kind;
    entry.listedIsSpecial = kind === 'special';
  }
  if (!entry.originalPriceStyle) {
    let color = '';
    try {
      const valueNode = node.querySelector('[data-product-price-without-tax]') || node;
      color = window.getComputedStyle(valueNode).color || '';
    } catch (_) {}
    entry.originalPriceStyle = { color };
  }
}

function priceLineHtml(line, entry) {
  const text = escapeHtml(line.label) + ': ' + escapeHtml(line.amount);
  if (line.kind === 'cart') {
    return (
      '<div class="cp-price-line">' +
      '<strong style="color:#6A1B9A" title="Measured in cart">' +
      text +
      '</strong></div>'
    );
  }
  const original = entry.originalPriceStyle || {};
  let style = '';
  if (original.color) style += 'color:' + original.color + ';';
  style += 'font-weight:' + (line.bold ? '700' : '400') + ';';
  if (line.strike) style += 'text-decoration:line-through;opacity:.65;';
  return '<div class="cp-price-line" style="' + style + '">' + text + '</div>';
}

function renderPriceStack(entry) {
  const node = priceNodeOf(entry);
  if (!node) return;
  captureOriginalPrice(entry, node);
  const cart = measuredPriceFor(entry);
  const lines = buildPriceStack({
    cartPrice: cart ? cart.unitPrice : null,
    cartQty: cart ? cart.qty : 1,
    cartPercentOff: cart ? cart.percentOff : null,
    listedPrice: Number.isFinite(Number(entry.data.price)) ? Number(entry.data.price) : null,
    listedIsSpecial: !!entry.listedIsSpecial,
    listedLabel:
      entry.listedLabelKind === 'starting'
        ? 'Starting at'
        : entry.listedLabelKind === 'special'
          ? 'Special'
          : 'Listed',
  });
  if (!lines.length) {
    restoreRowPrice(entry);
    return;
  }
  node.innerHTML = lines.map(line => priceLineHtml(line, entry)).join('');
  node.classList.add('cp-price-patched');
  node.title = cart ? 'Cart price measured in cart' : '';
}

function restoreRowPrice(entry) {
  resetPriceNode(entry);
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// --- panel construction -----------------------------------------------------

function buildPanel() {
  const existing = document.getElementById('cp-filter-panel');
  if (existing) existing.remove();

  const container = document.createElement('div');
  container.id = 'cp-filter-panel';
  if (state.collapsed) container.classList.add('cp-collapsed');

  container.appendChild(buildDragHandle());
  container.appendChild(buildTabBar());
  container.appendChild(buildActions());
  container.appendChild(buildControls());

  tabContents = {};
  for (const cfg of TAB_CONFIG) {
    const div = document.createElement('div');
    div.className = 'cp-tab-content';
    div.dataset.tabId = cfg.id;
    if (cfg.id !== state.activeTab) div.style.display = 'none';
    tabContents[cfg.id] = div;
    container.appendChild(div);
  }

  container.appendChild(buildPriceStatus());
  container.appendChild(buildFooterLinks());

  if (state.pos.x !== null && state.pos.y !== null) {
    const x = Math.max(0, Math.min(state.pos.x, window.innerWidth - 40));
    const y = Math.max(0, Math.min(state.pos.y, window.innerHeight - 32));
    container.style.left = x + 'px';
    container.style.top = y + 'px';
    container.style.right = 'auto';
    container.style.bottom = 'auto';
  }

  (document.body || document.documentElement).appendChild(container);
  panel = container;

  setupDrag(container.querySelector('.cp-drag-handle'), container);
  container.addEventListener('contextmenu', onPanelContextMenu);

  renderAllTabs();
  updateBadgeText();
  updatePanelPreviewUi();
  updateEnabledToggleUi();
  updateTabCounts();
  applyFontSize();
  renderPriceStatus();
  return container;
}

function buildDragHandle() {
  const dragHandle = document.createElement('div');
  dragHandle.className = 'cp-drag-handle';

  const fontControls = document.createElement('span');
  fontControls.className = 'cp-font-controls';
  const increaseBtn = document.createElement('button');
  increaseBtn.className = 'cp-font-btn';
  increaseBtn.textContent = 'A+';
  increaseBtn.title = 'Increase font size';
  increaseBtn.addEventListener('click', () => adjustFontSize(1.05));
  const decreaseBtn = document.createElement('button');
  decreaseBtn.className = 'cp-font-btn';
  decreaseBtn.textContent = 'A-';
  decreaseBtn.title = 'Decrease font size';
  decreaseBtn.addEventListener('click', () => adjustFontSize(1 / 1.05));
  fontControls.appendChild(increaseBtn);
  fontControls.appendChild(decreaseBtn);

  const spacer = document.createElement('span');
  spacer.style.cssText = 'flex:1;';

  const enabledBtn = document.createElement('button');
  enabledBtn.className = 'cp-action-btn cp-enabled-btn';
  enabledBtn.title = 'Toggle all filters on/off';
  enabledBtn.addEventListener('click', toggleFilters);

  const cartBtn = document.createElement('button');
  cartBtn.className = 'cp-cart-btn';
  cartBtn.textContent = '\u{1F6D2}';
  cartBtn.title = 'Empty cart';
  cartBtn.setAttribute('aria-label', 'Empty cart');
  cartBtn.addEventListener('click', emptyCartFromPanel);

  const previewChip = document.createElement('span');
  previewChip.className = 'cp-preview-chip';
  previewChip.title = 'Exit preview (Esc)';
  previewChip.style.display = 'none';
  previewChip.addEventListener('click', () => exitPreview());

  const copyBtn = document.createElement('button');
  copyBtn.className = 'cp-copy-btn';
  copyBtn.textContent = '\u{1F4CB}';
  copyBtn.title = 'Copy visible list';
  copyBtn.addEventListener('click', copyVisibleList);

  const collapseBtn = document.createElement('button');
  collapseBtn.className = 'cp-collapse-btn';
  collapseBtn.textContent = state.collapsed ? '\u{1F537}' : '\u274C';
  collapseBtn.title = state.collapsed ? 'Expand' : 'Collapse';
  collapseBtn.addEventListener('click', () => {
    state.collapsed = !state.collapsed;
    saveState();
    panel.classList.toggle('cp-collapsed', state.collapsed);
    collapseBtn.textContent = state.collapsed ? '\u{1F537}' : '\u274C';
    collapseBtn.title = state.collapsed ? 'Expand' : 'Collapse';
    updateBadgeText();
  });

  dragHandle.appendChild(fontControls);
  dragHandle.appendChild(spacer);
  dragHandle.appendChild(enabledBtn);
  dragHandle.appendChild(cartBtn);
  dragHandle.appendChild(previewChip);
  dragHandle.appendChild(copyBtn);
  dragHandle.appendChild(collapseBtn);
  return dragHandle;
}

function buildTabBar() {
  const tabBar = document.createElement('div');
  tabBar.className = 'cp-tab-bar';
  for (const cfg of TAB_CONFIG) {
    const tab = document.createElement('div');
    tab.className = 'cp-tab';
    tab.dataset.tabId = cfg.id;
    tab.textContent = cfg.label;
    if (cfg.id === state.activeTab) tab.classList.add('active');
    tab.addEventListener('click', () => switchTab(cfg.id));
    tabBar.appendChild(tab);
  }
  return tabBar;
}

// Category cards publish no description, and the parser never gives them one, so
// the action would only rewrite its own tooltip. A deal page can hydrate details
// later, so it stays enabled even while no current row has one.
function detailsAvailability() {
  if (adapter && adapter.layout === 'category') {
    return { available: false, reason: 'Category listings have no product descriptions' };
  }
  return { available: true, reason: '' };
}

function buildActions() {
  const actions = document.createElement('div');
  actions.className = 'cp-actions';

  const alphaBtn = document.createElement('button');
  alphaBtn.className = 'cp-action-btn';
  alphaBtn.id = 'cp-alphabetize-btn';
  alphaBtn.textContent = 'Alphabetize';
  alphaBtn.title = 'Sort products by brand, then title (click again to restore original order)';
  alphaBtn.addEventListener('click', () => {
    if (alphabeticalOrder === null) {
      sortRowsByBrand();
      alphaBtn.classList.add('cp-active');
    } else {
      restoreRowOrder();
      alphaBtn.classList.remove('cp-active');
    }
  });

  const expandBtn = document.createElement('button');
  expandBtn.className = 'cp-action-btn';
  expandBtn.id = 'cp-details-btn';
  expandBtn.textContent = 'Details';
  expandBtn.title = 'Expand blend info for all products (click again to collapse)';
  const details = detailsAvailability();
  if (!details.available) {
    expandBtn.disabled = true;
    expandBtn.classList.add('cp-unavailable');
    expandBtn.title = details.reason;
  }
  expandBtn.addEventListener('click', showAllDetails);

  const soldOutBtn = document.createElement('button');
  soldOutBtn.className = 'cp-action-btn';
  soldOutBtn.id = 'cp-soldout-btn';
  soldOutBtn.textContent = 'Stock';
  soldOutBtn.title = 'Show only in-stock items';
  soldOutBtn.addEventListener('click', () => {
    exitPreview();
    state.hideSoldOut = !state.hideSoldOut;
    saveState();
    soldOutBtn.classList.toggle('cp-active', state.hideSoldOut);
    applyFilters();
    updateAllCheckboxCounts();
    updateBadgeText();
  });
  if (state.hideSoldOut) soldOutBtn.classList.add('cp-active');

  actions.appendChild(alphaBtn);
  actions.appendChild(expandBtn);
  actions.appendChild(soldOutBtn);

  const overallCount = document.createElement('span');
  overallCount.className = 'cp-overall-count';
  actions.appendChild(overallCount);
  return actions;
}

function buildControls() {
  const controls = document.createElement('div');
  controls.className = 'cp-controls';
  // Select All / Deselect All only apply to a checkbox tab.
  const active = TAB_CONFIG.find(t => t.id === state.activeTab);
  controls.style.display = active && active.type === 'checkbox' ? '' : 'none';
  const selectAllBtn = document.createElement('button');
  selectAllBtn.textContent = 'Select All';
  selectAllBtn.addEventListener('click', () => setAllChecked(state.activeTab, true));
  const deselectAllBtn = document.createElement('button');
  deselectAllBtn.textContent = 'Deselect All';
  deselectAllBtn.addEventListener('click', () => setAllChecked(state.activeTab, false));
  controls.appendChild(selectAllBtn);
  controls.appendChild(deselectAllBtn);
  return controls;
}

// One status line, not a control bar.
//
// There is no Page/Cart switch and no quantity box: a measured price always
// replaces the page price, and the quantity used is the saved one. What remains
// is feedback, so a measurement that failed or is still running is visible.
function buildPriceStatus() {
  const status = document.createElement('div');
  status.className = 'cp-price-status';
  status.id = 'cp-price-status';
  // Nothing to say until something is measured or fails.
  status.style.display = 'none';
  return status;
}

function renderPriceStatus() {
  if (!panel) return;
  const status = panel.querySelector('#cp-price-status');
  if (!status) return;

  const loading = priceProbe.status === 'loading';
  status.classList.toggle('cp-price-error', priceProbe.status === 'error');

  let message = '';
  if (priceProbe.status === 'error') message = priceProbe.message;
  else if (loading) message = priceProbe.message || 'Decoding…';
  else if (priceProbe.status === 'ready') message = priceProbe.message;

  status.textContent = message;
  status.style.display = message ? '' : 'none';
}

function buildFooterLinks() {
  const footer = document.createElement('div');
  footer.className = 'cp-footer';
  const share = document.createElement('a');
  share.href = 'https://github.com/shmshka/cigarpage-multifilter-userscript';
  share.target = '_blank';
  share.rel = 'noopener noreferrer';
  share.textContent = '\u{1F4E2} Share this script';
  const buy = document.createElement('a');
  buy.href = 'https://www.paypal.me/shmshka';
  buy.target = '_blank';
  buy.rel = 'noopener noreferrer';
  buy.textContent = '\u{1F4B8} Buy me a smoke.';
  footer.appendChild(share);
  footer.appendChild(buy);
  return footer;
}

// --- tabs -------------------------------------------------------------------

function renderAllTabs() {
  for (const cfg of TAB_CONFIG) renderTab(cfg.id);
}

function renderTab(tabId) {
  const body = tabContents[tabId];
  if (!body) return;
  body.innerHTML = '';

  if (tabId === 'general') {
    renderGeneralTab(body);
    return;
  }
  // Purges live in their own tab, so a hidden brand never sits at the bottom of
  // the list it was hidden from.
  if (tabId === 'purged') {
    renderPurgedTab(body);
    return;
  }

  // A hidden brand is managed on the Hidden tab, so it must not also appear as a
  // checkbox here where unchecking it would do nothing visible.
  const values = getUniqueValues(tabId).filter(
    v => tabId !== 'brand' || state.purgedBrands.indexOf(v) === -1
  );

  if (values.length === 0) {
    const msg = document.createElement('div');
    msg.className = 'cp-no-data';
    msg.textContent = 'No values found';
    body.appendChild(msg);
    return;
  }

  const unchecked = state.unchecked[tabId] || [];
  for (const raw of values) body.appendChild(buildCheckboxItem(tabId, raw, unchecked));
}

// Everything the user has hidden, grouped by the kind of purge. Each group
// header collapses its list; the choice is session state, so a re-render (a
// restore, say) keeps the groups as the user left them.
const collapsedHiddenSections = new Set();

function renderPurgedTab(body) {
  const brands = [...new Set([...state.purgedBrands, ...state.ignoredBrands])].sort((a, b) =>
    a.localeCompare(b)
  );
  const lines = [...state.purgedLines].sort((a, b) =>
    lineLabelFor(a).localeCompare(lineLabelFor(b))
  );
  const skus = [...state.purgedSkus].sort((a, b) => {
    const left = skuLabelFor(a);
    const right = skuLabelFor(b);
    return left.localeCompare(right) || a.localeCompare(b);
  });

  if (!brands.length && !lines.length && !skus.length) {
    const msg = document.createElement('div');
    msg.className = 'cp-no-data';
    msg.textContent = 'Nothing is hidden yet';
    body.appendChild(msg);
    return;
  }

  const section = (key, title, build) => {
    const divider = document.createElement('button');
    divider.type = 'button';
    divider.className = 'cp-purged-header cp-hidden-section-header';
    const container = document.createElement('div');
    container.className = 'cp-hidden-section';
    const renderTitle = () => {
      const collapsed = collapsedHiddenSections.has(key);
      divider.textContent = (collapsed ? '\u25B8 ' : '\u25BE ') + title;
      divider.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      container.style.display = collapsed ? 'none' : '';
    };
    renderTitle();
    divider.addEventListener('click', () => {
      if (collapsedHiddenSections.has(key)) collapsedHiddenSections.delete(key);
      else collapsedHiddenSections.add(key);
      renderTitle();
    });
    body.appendChild(divider);
    body.appendChild(container);
    build(container);
  };

  if (brands.length) {
    section('brands', 'Hidden brands (' + brands.length + ')', container => {
      for (const brand of brands) {
        container.appendChild(
          buildManagedBrandRow(brand, brand + ' — hidden. Click Restore to show again.')
        );
      }
    });
  }

  if (lines.length) {
    section('lines', 'Hidden lines (' + lines.length + ')', container => {
      for (const line of lines) container.appendChild(buildManagedLineRow(line));
    });
  }

  if (skus.length) {
    section('skus', 'Hidden SKUs (' + skus.length + ')', container => {
      for (const sku of skus) container.appendChild(buildManagedSkuRow(sku));
    });
  }
}

function buildManagedBrandRow(brand, tooltip) {
  const row = document.createElement('div');
  row.className = 'cp-checkbox-item cp-purged-item';
  row.dataset.brand = brand;
  const label = document.createElement('span');
  label.className = 'cp-value-label';
  label.textContent = brand;
  label.title = tooltip;
  const restoreBtn = document.createElement('button');
  restoreBtn.className = 'cp-restore-btn';
  restoreBtn.textContent = 'Restore';
  restoreBtn.addEventListener('click', e => {
    e.stopPropagation();
    restoreBrand(brand);
  });
  row.appendChild(label);
  row.appendChild(restoreBtn);
  return row;
}

function buildManagedLineRow(lineKeyValue) {
  const row = document.createElement('div');
  row.className = 'cp-checkbox-item cp-purged-item';
  row.dataset.line = lineKeyValue;
  const label = document.createElement('span');
  label.className = 'cp-value-label';
  label.textContent = lineLabelFor(lineKeyValue);
  label.title =
    lineLabelFor(lineKeyValue) +
    ' — every product in this line is hidden. Click Restore to show again.';
  const restoreBtn = document.createElement('button');
  restoreBtn.className = 'cp-restore-btn';
  restoreBtn.textContent = 'Restore';
  restoreBtn.addEventListener('click', e => {
    e.stopPropagation();
    restoreLine(lineKeyValue);
  });
  row.appendChild(label);
  row.appendChild(restoreBtn);
  return row;
}

function buildManagedSkuRow(sku) {
  const row = document.createElement('div');
  row.className = 'cp-checkbox-item cp-purged-item';
  row.dataset.sku = sku;
  const label = document.createElement('span');
  label.className = 'cp-value-label';
  label.textContent = skuLabelFor(sku);
  // The SKU stays available on hover, since it is what identifies the purge.
  label.title = skuLabelFor(sku) + ' — ' + sku + ' — always hidden. Click Restore to show again.';
  const restoreBtn = document.createElement('button');
  restoreBtn.className = 'cp-restore-btn';
  restoreBtn.textContent = 'Restore';
  restoreBtn.addEventListener('click', e => {
    e.stopPropagation();
    restoreSku(sku);
  });
  row.appendChild(label);
  row.appendChild(restoreBtn);
  return row;
}

function buildCheckboxItem(tabId, raw, unchecked) {
  const item = document.createElement('label');
  item.className = 'cp-checkbox-item';

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.dataset.rawValue = String(raw);
  cb.checked = !unchecked.includes(raw);
  cb.addEventListener('change', () => onCheckboxChange(tabId, raw, cb.checked));

  const label = document.createElement('span');
  label.className = 'cp-value-label';
  label.textContent = raw;
  label.title = String(raw);

  const count = document.createElement('span');
  count.className = 'filter-count';
  const counts = getCountsFor(tabId, raw);
  count.textContent = counts.visible + '/' + counts.total;
  if (counts.visible === 0) item.classList.add('cp-zero-visible');

  item.appendChild(cb);
  item.appendChild(label);
  item.appendChild(count);
  return item;
}

function renderGeneralTab(body) {
  for (const config of RANGE_CONFIG) body.appendChild(renderRangeControl(config));
}

function renderRangeControl(config) {
  const section = document.createElement('div');
  section.className = 'cp-range-section';
  section.dataset.rangeId = config.id;
  section.dataset.step = String(config.step);

  const minBound = state[config.minKey];
  const maxBound = state[config.maxKey];

  const title = document.createElement('div');
  title.className = 'cp-range-title';
  title.textContent = config.label;
  section.appendChild(title);

  if (rangeAvailability.get(config.id) === false) {
    const msg = document.createElement('div');
    msg.className = 'cp-no-data';
    msg.textContent = 'Not available for this listing';
    section.appendChild(msg);
    section.classList.add('cp-range-unavailable');
    return section;
  }

  if (!Number.isFinite(minBound) || !Number.isFinite(maxBound)) {
    const msg = document.createElement('div');
    msg.className = 'cp-no-data';
    msg.textContent = 'No ' + config.label.toLowerCase() + ' range available';
    section.appendChild(msg);
    return section;
  }

  const values = document.createElement('div');
  values.className = 'cp-range-values';
  section.appendChild(values);

  if (minBound !== maxBound) {
    section.appendChild(buildRangeBar(config, minBound, maxBound, values));
  } else {
    const onlyValue = document.createElement('div');
    onlyValue.className = 'cp-range-only';
    onlyValue.textContent = 'Only: ' + config.format(minBound);
    section.appendChild(onlyValue);
  }

  section.appendChild(buildRangeActions(config, minBound, maxBound));
  updateRangeValues(config, values);
  return section;
}

function buildRangeActions(config, minBound, maxBound) {
  const actions = document.createElement('div');
  actions.className = 'cp-range-actions';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.textContent = 'Clear Range';
  clearBtn.addEventListener('click', () => {
    state[config.stateKey] = { min: null, max: null };
    saveState();
    refreshRangeFilters();
  });

  actions.appendChild(clearBtn);

  if (config.id === 'price') {
    actions.appendChild(buildDecodePricesButton());
    return actions;
  }

  const defaultBtn = document.createElement('button');
  defaultBtn.type = 'button';
  defaultBtn.className = 'cp-range-default';
  defaultBtn.textContent = 'Set Default';
  defaultBtn.title = 'Save this range and apply it automatically on future visits';
  defaultBtn.addEventListener('click', () => {
    const range = state[config.stateKey];
    state.rangeDefaults[config.id] = {
      min: range.min !== null ? range.min : minBound,
      max: range.max !== null ? range.max : maxBound,
    };
    appliedRangeDefaults.add(config.id);
    saveState();
    defaultBtn.classList.add('cp-active');
    defaultBtn.textContent = 'Default Set';
    setTimeout(() => {
      defaultBtn.classList.remove('cp-active');
      defaultBtn.textContent = 'Set Default';
    }, 900);
  });

  actions.appendChild(defaultBtn);
  return actions;
}

function buildDecodePricesButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'cp-decode-prices-btn';
  button.className = 'cp-decode-btn';
  button.textContent = 'Decode Cart Pricing';
  button.title =
    'Add in-stock packs to the cart at quantity 1, read their cart prices, then restore the cart. Hidden packs are included.';
  if (adapter && adapter.layout === 'category') {
    button.disabled = true;
    button.classList.add('cp-unavailable');
    button.title = 'Category cards do not identify a specific pack to decode';
  }
  button.addEventListener('click', decodeAllPrices);
  return button;
}

function buildRangeBar(config, minBound, maxBound, valuesElement) {
  const wrapper = document.createElement('div');
  wrapper.className = 'cp-range-wrapper';

  const track = document.createElement('div');
  track.className = 'cp-range-track';
  track.setAttribute('aria-hidden', 'true');
  const fill = document.createElement('div');
  fill.className = 'cp-range-fill';
  track.appendChild(fill);

  const minThumb = document.createElement('button');
  minThumb.type = 'button';
  minThumb.className = 'cp-range-thumb cp-range-min';
  minThumb.setAttribute('role', 'slider');
  minThumb.setAttribute('aria-label', config.label + ' minimum');
  minThumb.setAttribute('aria-orientation', 'horizontal');

  const maxThumb = document.createElement('button');
  maxThumb.type = 'button';
  maxThumb.className = 'cp-range-thumb cp-range-max';
  maxThumb.setAttribute('role', 'slider');
  maxThumb.setAttribute('aria-label', config.label + ' maximum');
  maxThumb.setAttribute('aria-orientation', 'horizontal');

  wrapper.appendChild(track);
  wrapper.appendChild(minThumb);
  wrapper.appendChild(maxThumb);

  let activeWhich = null;
  let activePointer = null;

  const paint = () => {
    const range = state[config.stateKey];
    const min = range.min !== null ? range.min : minBound;
    const max = range.max !== null ? range.max : maxBound;
    const span = maxBound - minBound;
    const minPercent = span ? ((min - minBound) / span) * 100 : 0;
    const maxPercent = span ? ((max - minBound) / span) * 100 : 0;
    minThumb.style.left = 'calc(' + minPercent + '% - 14px)';
    maxThumb.style.left = maxPercent + '%';
    fill.style.left = minPercent + '%';
    fill.style.width = maxPercent - minPercent + '%';
    minThumb.setAttribute('aria-valuemin', String(minBound));
    minThumb.setAttribute('aria-valuemax', String(max));
    minThumb.setAttribute('aria-valuenow', String(min));
    minThumb.setAttribute('aria-valuetext', config.format(min));
    maxThumb.setAttribute('aria-valuemin', String(min));
    maxThumb.setAttribute('aria-valuemax', String(maxBound));
    maxThumb.setAttribute('aria-valuenow', String(max));
    maxThumb.setAttribute('aria-valuetext', config.format(max));
  };

  const setValue = (which, value) => {
    state[config.stateKey] = boundedRange(
      config,
      which,
      value,
      state[config.stateKey],
      minBound,
      maxBound
    );
    paint();
    updateRangeValues(config, valuesElement);
  };

  const valueAt = event => {
    const rect = track.getBoundingClientRect();
    const ratio = rect.width
      ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
      : 0;
    return minBound + ratio * (maxBound - minBound);
  };

  const start = (which, event, thumb) => {
    activeWhich = which;
    activePointer = event.pointerId;
    try {
      thumb.setPointerCapture(event.pointerId);
    } catch (_) {
      /* synthetic events may not own an active pointer */
    }
    setValue(which, valueAt(event));
    event.preventDefault();
  };

  const move = event => {
    if (event.pointerId !== activePointer || !activeWhich) return;
    setValue(activeWhich, valueAt(event));
    event.preventDefault();
  };

  const end = event => {
    if (event.pointerId !== activePointer) return;
    activeWhich = null;
    activePointer = null;
    applyRangeFilter();
  };

  const wireThumb = (which, thumb) => {
    thumb.addEventListener('pointerdown', event => start(which, event, thumb));
    thumb.addEventListener('pointermove', move);
    thumb.addEventListener('pointerup', end);
    thumb.addEventListener('pointercancel', end);
    thumb.addEventListener('keydown', event => {
      const range = state[config.stateKey];
      const current = which === 'min' ? (range.min ?? minBound) : (range.max ?? maxBound);
      let next = current;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next -= config.step;
      else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next += config.step;
      else if (event.key === 'Home') next = which === 'min' ? minBound : (range.min ?? minBound);
      else if (event.key === 'End') next = which === 'min' ? (range.max ?? maxBound) : maxBound;
      else return;
      event.preventDefault();
      setValue(which, next);
      applyRangeFilter();
    });
  };

  wireThumb('min', minThumb);
  wireThumb('max', maxThumb);
  track.addEventListener('pointerdown', event => {
    const value = valueAt(event);
    const range = state[config.stateKey];
    const min = range.min ?? minBound;
    const max = range.max ?? maxBound;
    const which = Math.abs(value - min) <= Math.abs(value - max) ? 'min' : 'max';
    start(which, event, which === 'min' ? minThumb : maxThumb);
  });

  paint();
  return wrapper;
}

function updateRangeValues(config, valuesElement) {
  const range = state[config.stateKey];
  const minValue = range.min !== null ? range.min : state[config.minKey];
  const maxValue = range.max !== null ? range.max : state[config.maxKey];
  valuesElement.innerHTML = '';
  const minLabel = document.createElement('span');
  minLabel.textContent = 'Min: ' + config.format(minValue);
  const maxLabel = document.createElement('span');
  maxLabel.textContent = 'Max: ' + config.format(maxValue);
  valuesElement.appendChild(minLabel);
  valuesElement.appendChild(maxLabel);
}

function refreshRangeFilters() {
  recomputeRanges();
  if (tabContents.general) renderTab('general');
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
}

function applyRangeFilter() {
  exitPreview();
  saveState();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
}

function onCheckboxChange(tabId, raw, checked) {
  exitPreview();
  if (!state.unchecked[tabId]) state.unchecked[tabId] = [];
  if (checked) {
    state.unchecked[tabId] = state.unchecked[tabId].filter(v => v !== raw);
  } else if (!state.unchecked[tabId].includes(raw)) {
    state.unchecked[tabId].push(raw);
  }
  saveState();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
}

function switchTab(tabId) {
  const tabConfig = TAB_CONFIG.find(tab => tab.id === tabId);
  if (!tabConfig) return;
  exitPreview();
  state.activeTab = tabId;
  saveState();
  for (const t of panel.querySelectorAll('.cp-tab')) {
    t.classList.toggle('active', t.dataset.tabId === tabId);
  }
  for (const cfg of TAB_CONFIG) {
    const body = tabContents[cfg.id];
    if (body) body.style.display = cfg.id === tabId ? '' : 'none';
  }
  const controls = panel.querySelector('.cp-controls');
  if (controls) controls.style.display = tabConfig.type === 'checkbox' ? '' : 'none';
  // The Hidden tab lists live state, so it is rebuilt on entry rather than
  // showing whatever it held when the panel was last redrawn.
  if (tabConfig.type === 'managed') renderTab(tabId);
  updateAllCheckboxCounts();
}

function setAllChecked(tabId, checked) {
  const tabConfig = TAB_CONFIG.find(tab => tab.id === tabId);
  if (!tabConfig || tabConfig.type !== 'checkbox') return;
  exitPreview();
  if (!state.unchecked[tabId]) state.unchecked[tabId] = [];
  state.unchecked[tabId] = checked ? [] : getUniqueValues(tabId);
  saveState();
  renderTab(tabId);
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
}

// --- counts, toggles, chrome ------------------------------------------------

function updateAllCheckboxCounts() {
  if (!panel || !panel.parentNode) return;
  const activeTabId = state.activeTab;
  const tabBody = tabContents[activeTabId];
  if (tabBody) {
    for (const cb of tabBody.querySelectorAll('input[type="checkbox"]')) {
      const rawValue = cb.dataset.rawValue;
      const counts = getCountsFor(activeTabId, rawValue);
      const item = cb.closest('.cp-checkbox-item');
      const countSpan = cb.parentElement.querySelector('.filter-count');
      if (countSpan) countSpan.textContent = counts.visible + '/' + counts.total;
      if (item) item.classList.toggle('cp-zero-visible', counts.visible === 0);
    }
  }
  updateTabCounts();
}

function getOverallCounts() {
  let visible = 0;
  for (const [, entry] of rowData) {
    if (rowPassesFilters(entry, null)) visible++;
  }
  return { visible, total: rowData.size };
}

function updateTabCounts() {
  if (!panel) return;
  const countEl = panel.querySelector('.cp-overall-count');
  if (!countEl) return;
  const counts = getOverallCounts();
  countEl.textContent = counts.visible + '/' + counts.total;
}

function updateBadgeText() {
  // The collapsed badge was removed at the user's request; the collapsed state
  // is the drag bar alone. Kept as a no-op so call sites stay valid.
}

function toggleFilters() {
  if (previewBrand !== null) exitPreview();
  state.filtersEnabled = !state.filtersEnabled;
  saveState();
  updateEnabledToggleUi();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
}

function updateEnabledToggleUi() {
  if (!panel) return;
  const btn = panel.querySelector('.cp-enabled-btn');
  if (!btn) return;
  btn.textContent = state.filtersEnabled ? 'ON' : 'OFF';
  btn.classList.toggle('cp-active', state.filtersEnabled);
}

function updatePanelPreviewUi() {
  const chip = panel ? panel.querySelector('.cp-preview-chip') : null;
  if (!chip) return;
  if (previewBrand !== null) {
    chip.textContent = '\u2715 ' + previewBrand;
    chip.style.display = '';
    chip.classList.add('cp-active');
  } else {
    chip.style.display = 'none';
    chip.classList.remove('cp-active');
  }
}

function compareDocumentOrder(left, right) {
  if (!left || !right || left === right || !left.compareDocumentPosition) return 0;
  const relation = left.compareDocumentPosition(right);
  if (relation & 4) return -1; // right follows left
  if (relation & 2) return 1; // left follows right
  return 0;
}

function visibleListLines() {
  const rows = [];
  for (const [, entry] of rowData) {
    // The filter decision is the source of truth, in step with what the page
    // shows: a row hidden by a General range, an unchecked tab value or a
    // purge is not copied even if its DOM state has not caught up yet.
    if (!rowPassesFilters(entry, null)) continue;
    const target = entry.hideTarget || entry.row;
    if (target && (target.classList.contains(HIDDEN_CLASS) || target.style.display === 'none'))
      continue;
    const name = displayNameFor(entry) || entry.data.sku || entry.data.productId;
    if (!name) continue;
    rows.push({ entry, name: String(name), node: target });
  }
  // The copy is what the page shows. Map insertion order diverges from the DOM
  // after Alphabetize and after re-rendered rows are re-adopted at the end.
  rows.sort((left, right) => compareDocumentOrder(left.node, right.node));
  return rows.map(({ entry, name }) => {
    const size =
      Number.isFinite(entry.data.sizeLength) && Number.isFinite(entry.data.sizeGauge)
        ? entry.data.sizeLength + ' x ' + entry.data.sizeGauge
        : '';
    return name + '\t' + size;
  });
}

function copyVisibleList() {
  const lines = visibleListLines();
  if (lines.length) copyTextToClipboard(lines.join('\n'));
}

// Safari rejects the async Clipboard API outside a user gesture. The copy button
// is not a user gesture by the time the write resolves, so Safari takes the
// synchronous selection fallback. The other engines prefer the async API.
const IS_SAFARI_LIKE = (() => {
  const ua = navigator.userAgent || '';
  return /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR/i.test(ua);
})();

function copyTextToClipboard(text) {
  if (IS_SAFARI_LIKE) {
    fallbackCopyText(text);
    return;
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => fallbackCopyText(text));
      return;
    }
  } catch (_) {
    /* fall through to the selection fallback */
  }
  fallbackCopyText(text);
}

function fallbackCopyText(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  } catch (_) {
    /* nothing else to try; the caller never depends on this */
  }
}

// --- font size --------------------------------------------------------------

const ZOOM_SUPPORTED = (() => {
  try {
    return typeof CSS !== 'undefined' && !!CSS.supports && CSS.supports('zoom', '1');
  } catch (_) {
    return false;
  }
})();

function applyFontSize() {
  if (!panel) return;
  const scale = state.fontSize / 100;
  if (ZOOM_SUPPORTED) {
    panel.style.zoom = String(scale);
    return;
  }
  if (scale === 1) {
    panel.style.transform = '';
    return;
  }
  if (!panel.style.left && !panel.style.top) {
    const rect = panel.getBoundingClientRect();
    panel.style.left = Math.max(0, rect.left) + 'px';
    panel.style.top = Math.max(0, rect.top) + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }
  panel.style.transformOrigin = '0 0';
  panel.style.transform = 'scale(' + scale + ')';
}

function adjustFontSize(factor) {
  let next = state.fontSize * factor;
  next = Math.max(50, Math.min(200, next));
  if (next === state.fontSize) return;
  state.fontSize = next;
  saveState();
  applyFontSize();
}

// --- details ----------------------------------------------------------------

function showAllDetails() {
  if (!detailsAvailability().available) return;
  const btn = panel ? panel.querySelector('#cp-details-btn') : null;
  if (detailsExpanded) {
    removeInjectedDetails();
    if (btn) btn.classList.remove('cp-active');
    detailsExpanded = false;
    return;
  }
  const injected = injectAllDetails();
  if (!injected && btn) {
    // Category listings publish no description at all; say so instead of
    // showing an "on" button that does nothing.
    btn.title = 'This page has no product descriptions';
    return;
  }
  if (btn) btn.classList.add('cp-active');
  detailsExpanded = true;
}

// Details are injected rather than toggled.
//
// The storefront's Show Details control drives a jQuery animation queue. Clicking
// 134 rows in a loop queues 134 animations whose final state is not the state
// requested — measured directly: synchronous clicks left every box hidden, spaced
// clicks left 124 of 134 open, and clicking again to collapse re-opened rows
// instead. Driving that queue is not something to depend on.
//
// Instead the description text is read out of the row and written into a block we
// own. Deterministic, reversible, and independent of the site's handlers.
const INJECTED_DETAILS_CLASS = 'cp-injected-details';

// Everything the storefront knows about a product, in one block.
//
// The site splits this across two places: the always-visible `.blend-info`
// (pack, size, strength, origin, wrapper, filler) and a hidden
// `.information-show-details-box` that adds the SKU and the description. The grid
// layout has no inline blend pane at all, so its fields exist only in the hidden
// box.
//
// Details therefore injects the union: every labelled field the box carries, plus
// the description. The product's own name is skipped because it is already in the
// row, and injecting it would read as a duplicate.
function detailsFor(entry) {
  const target = entry.hideTarget || entry.row;
  if (!target || !target.querySelector) return null;

  const box = target.querySelector('.information-show-details-box');
  const fields = [];
  const seenLabels = new Set();

  if (box) {
    for (const field of box.querySelectorAll('.product-custom-field')) {
      const labelEl = field.querySelector('strong');
      const label = labelEl
        ? labelEl.textContent.replace(/\s+/g, ' ').trim().replace(/:$/, '')
        : '';
      const text = labelEl
        ? field.textContent.slice(
            field.textContent.indexOf(labelEl.textContent) + labelEl.textContent.length
          )
        : field.textContent;
      const value = String(text).replace(/\s+/g, ' ').trim();
      // An unlabelled custom field is the product name; it is redundant here.
      if (!label || !value) continue;
      if (seenLabels.has(label.toLowerCase())) continue;
      seenLabels.add(label.toLowerCase());
      fields.push({ label, value });
    }
  }

  // Fill any gap from the inline blend pane, which is present on every list row.
  for (const field of target.querySelectorAll('.blend-info .product-custom-field')) {
    const labelEl = field.querySelector('strong');
    if (!labelEl) continue;
    const label = labelEl.textContent.replace(/\s+/g, ' ').trim().replace(/:$/, '');
    if (!label || seenLabels.has(label.toLowerCase())) continue;
    const span = field.querySelector('span');
    const value = span ? span.textContent.replace(/\s+/g, ' ').trim() : '';
    if (!value) continue;
    seenLabels.add(label.toLowerCase());
    fields.push({ label, value });
  }

  const descriptionNode =
    target.querySelector('.information-show-details-box .description') ||
    target.querySelector('.description');
  const description = descriptionNode
    ? descriptionNode.textContent.replace(/\s+/g, ' ').trim()
    : '';

  if (!fields.length && !description) return null;
  return { fields, description };
}

function injectAllDetails() {
  let injected = 0;
  for (const [, entry] of rowData) {
    const target = entry.hideTarget || entry.row;
    if (!target || !target.querySelector) continue;
    if (target.querySelector('.' + INJECTED_DETAILS_CLASS)) continue;

    const details = detailsFor(entry);
    if (!details) continue;

    const block = document.createElement('div');
    block.className = INJECTED_DETAILS_CLASS;

    if (details.fields.length) {
      const list = document.createElement('dl');
      list.className = INJECTED_DETAILS_CLASS + '-fields';
      for (const field of details.fields) {
        const term = document.createElement('dt');
        term.textContent = field.label;
        const value = document.createElement('dd');
        value.textContent = field.value;
        list.appendChild(term);
        list.appendChild(value);
      }
      block.appendChild(list);
    }

    if (details.description) {
      const text = document.createElement('p');
      text.className = INJECTED_DETAILS_CLASS + '-description';
      text.textContent = details.description;
      block.appendChild(text);
    }

    // Sit the block directly under the product's own info so it reads as part of
    // the row, not as a floating panel.
    const anchor =
      target.querySelector('.information-data') || target.querySelector('.card-body') || target;
    anchor.appendChild(block);
    injected++;
  }
  return injected;
}

function removeInjectedDetails() {
  let removed = 0;
  for (const block of document.querySelectorAll('.' + INJECTED_DETAILS_CLASS)) {
    block.remove();
    removed++;
  }
  return removed;
}

// --- drag -------------------------------------------------------------------

function setupDrag(handle, container) {
  if (!handle) return;
  let dragging = false;
  let startX, startY, elStartX, elStartY;

  function getZoom(el) {
    const z = parseFloat(getComputedStyle(el).zoom);
    return Number.isFinite(z) && z > 0 ? z : 1;
  }

  function onMouseDown(e) {
    const t = e.target;
    if (t && t.closest && t.closest('button, input')) return;
    if (t && (t.tagName === 'BUTTON' || t.tagName === 'INPUT')) return;
    if (e.isPrimary === false) return;
    dragging = true;
    const rect = container.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    elStartX = rect.left;
    elStartY = rect.top;
    e.preventDefault();
  }

  function onMouseMove(e) {
    if (!dragging) return;
    const zoom = getZoom(container);
    const visualX = elStartX + (e.clientX - startX);
    const visualY = elStartY + (e.clientY - startY);
    container.style.left = Math.max(0, visualX / zoom) + 'px';
    container.style.top = Math.max(0, visualY / zoom) + 'px';
    container.style.right = 'auto';
    container.style.bottom = 'auto';
  }

  function onMouseUp() {
    if (!dragging) return;
    dragging = false;
    state.pos = { x: container.offsetLeft, y: container.offsetTop };
    saveState();
  }

  const supportsPointer = typeof window.PointerEvent === 'function';
  handle.addEventListener(supportsPointer ? 'pointerdown' : 'mousedown', onMouseDown);
  document.addEventListener(supportsPointer ? 'pointermove' : 'mousemove', onMouseMove);
  document.addEventListener(supportsPointer ? 'pointerup' : 'mouseup', onMouseUp);
}

// --- context menu -----------------------------------------------------------

// Right-click routing. A brand checkbox always opens the brand menu, because it
// is not a product. A product row opens whichever menu the mode bar selects.
function onPanelContextMenu(e) {
  if (!e.target || !e.target.closest) return;

  const item = e.target.closest('.cp-checkbox-item');
  if (item) {
    // A brand row only exists in the Brand tab; the Hidden tab's managed rows
    // carry their own Restore buttons and no menu.
    if (state.activeTab !== 'brand') return;
    if (!item.querySelector('input[type="checkbox"]')) {
      if (!item.dataset.brand) return;
      e.preventDefault();
      openMenu({ kind: 'brand', brand: item.dataset.brand }, e.clientX, e.clientY);
      return;
    }
    const cb = item.querySelector('input[type="checkbox"]');
    e.preventDefault();
    openMenu({ kind: 'brand', brand: cb.dataset.rawValue }, e.clientX, e.clientY);
    return;
  }
}

// Product-row right-click. Attached to the page, not the panel, because the rows
// belong to the storefront.
//
// Always targets the SKU: a right-click on a product is an act on that product,
// so it must not reach for the whole brand. Brand purges live in the Brand tab,
// where a right-click on a brand checkbox opens the brand menu.
function onPageContextMenu(e) {
  if (!e.target || !e.target.closest || !adapter) return;
  const row = e.target.closest(
    'tr.deals-card, article.card[data-product-id], article.card[data-member-price-sku]'
  );
  if (!row) return;
  const entry = rowData.get(row);
  if (!entry) return;

  e.preventDefault();
  openMenu(
    {
      kind: 'sku',
      sku: skuOf(entry) || null,
      brand: brandOf(entry),
      name: entry.data.name,
      productId: entry.data.productId,
      entry,
    },
    e.clientX,
    e.clientY
  );
}

function ensureContextMenu() {
  if (contextMenu && contextMenu.parentNode) return contextMenu;
  contextMenu = document.createElement('div');
  contextMenu.id = 'cp-context-menu';
  (document.body || document.documentElement).appendChild(contextMenu);
  return contextMenu;
}

// A feed-only row has no storefront product ID, so a cart probe cannot add it.
// Measuring would spend a cart write to learn that, so the action is not offered.
function canMeasureEntry(entry) {
  if (!entry || !entry.data || !entry.data.productId) return false;
  // A category card is a parent product with no chosen pack, so a single cart
  // price would describe a variant the user did not point at. Deal rows carry a
  // pack SKU, which is the identity a cart line actually has.
  if (!entry.data.sku) return false;
  const row = entry.hideTarget || entry.row;
  if (!row) return true;
  if (row.classList && row.classList.contains('cp-row-feed-only')) return false;
  return !(row.querySelector && row.querySelector('.cp-row-feed-only'));
}

function menuItem(text, handler, extraClass) {
  const item = document.createElement('div');
  item.className = 'cp-context-item' + (extraClass ? ' ' + extraClass : '');
  item.textContent = text;
  item.addEventListener('click', handler);
  return item;
}

function clampMenu(menu, x, y) {
  menu.style.visibility = 'hidden';
  menu.style.display = 'block';
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.max(0, Math.min(x, window.innerWidth - rect.width - 4)) + 'px';
  menu.style.top = Math.max(0, Math.min(y, window.innerHeight - rect.height - 4)) + 'px';
  menu.style.visibility = '';
}

function openMenu(target, x, y) {
  const menu = ensureContextMenu();
  menu.innerHTML = '';

  if (target.kind === 'sku') {
    // No heading and no product name: the row under the pointer is the context,
    // and repeating its name and SKU only made the menu taller. Only actions that
    // can actually work are listed — a greyed-out "Measure" on a card that has no
    // pack still reads as an offer.
    const entry = target.entry;
    let actions = 0;

    const purgeKey = normalizeSku(target.sku);
    if (purgeKey) {
      const skuHidden = state.purgedSkus.indexOf(purgeKey) !== -1;
      menu.appendChild(
        menuItem(
          skuHidden ? '\u21A9 Restore this SKU' : '\u{1F6AB} Hide This SKU',
          () => {
            closeMenu();
            if (skuHidden) restoreSku(purgeKey);
            else purgeSku(target.sku, target.name);
          },
          'cp-context-danger'
        )
      );
      actions++;
    }

    const lineKeyValue = entry ? lineOf(entry) : '';
    if (lineKeyValue) {
      const foldedKeyValue = entry.foldedLine || lineKeyValue;
      const lineHidden = lineIsPurged(entry);
      menu.appendChild(
        menuItem(
          lineHidden
            ? '\u21A9 Restore this line'
            : '\u{1F6AB} Hide This Line (' + (entry.lineName || lineKeyValue) + ')',
          () => {
            closeMenu();
            if (lineHidden) {
              restoreLine(lineKeyValue);
              if (foldedKeyValue !== lineKeyValue) restoreLine(foldedKeyValue);
            } else purgeLine(lineKeyValue, entry.lineName);
          },
          'cp-context-danger'
        )
      );
      actions++;
    }

    if (!actions) {
      menu.appendChild(
        menuItem('Nothing can be done with this row yet', () => closeMenu(), 'cp-context-disabled')
      );
    }

    clampMenu(menu, x, y);
    return;
  }

  // Brand menu, opened from a brand checkbox in the Brand tab.
  const brand = target.brand;
  const hiddenBrand = isBrandPurged(brand);

  menu.appendChild(
    menuItem('\u{1F50D} Focus', () => {
      closeMenu();
      startPreview(brand);
    })
  );

  menu.appendChild(
    menuItem(
      hiddenBrand ? '\u21A9 Un-hide' : '\u{1F6AB} Hide Brand',
      () => {
        closeMenu();
        if (hiddenBrand) restoreBrand(brand);
        else purgeBrand(brand);
      },
      'cp-context-danger'
    )
  );

  clampMenu(menu, x, y);
}

function closeMenu() {
  if (contextMenu) contextMenu.style.display = 'none';
}

document.addEventListener('click', e => {
  if (contextMenu && !contextMenu.contains(e.target)) closeMenu();
});
document.addEventListener('contextmenu', e => {
  if (contextMenu && contextMenu.contains(e.target)) return;
  onPageContextMenu(e);
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  closeMenu();
  exitPreview();
});

  // ---- src/main.js ----
// Bootstrap and lifecycle.
//
// Order: detect the layout, build the panel from whatever rows exist, then load
// the two supporting datasets in the background. The panel is usable before
// either dataset lands: deal pages already publish brand and SKU, and a category
// card resolves to an explicit "Unknown" until the index arrives.

function readBrandCache() {
  try {
    const raw = localStorage.getItem(BRAND_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.entries)) return null;
    if (Date.now() - Number(parsed.at || 0) > BRAND_CACHE_TTL_MS) return null;
    return parsed.entries;
  } catch (_) {
    return null;
  }
}

function writeBrandCache(entries) {
  try {
    localStorage.setItem(BRAND_CACHE_KEY, JSON.stringify({ at: Date.now(), entries }));
  } catch (_) {
    /* cache is best effort; the directory refetches next visit */
  }
}

// The storefront's brand directory. Reading the rendered links is more reliable
// than guessing slugs, and it is the only source that publishes every brand the
// site recognises.
async function loadBrandDirectory() {
  const cached = readBrandCache();
  if (cached) {
    brandIndex = createBrandIndex(cached);
    refreshResolvedBrands();
    return brandIndex;
  }

  try {
    const response = await fetch('/brands.html', { credentials: 'omit', cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const entries = [];
    for (const anchor of doc.querySelectorAll('a[href]')) {
      const match = String(anchor.getAttribute('href')).match(/\/brands\/([a-z0-9-]+)\/?$/);
      if (!match) continue;
      const name = String(anchor.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!name) continue;
      if (entries.some(entry => entry.slug === match[1])) continue;
      entries.push({ name, slug: match[1] });
    }
    if (!entries.length) throw new Error('directory returned no brands');
    writeBrandCache(entries);
    brandIndex = createBrandIndex(entries);
    refreshResolvedBrands();
    return brandIndex;
  } catch (err) {
    // A missing directory must not disable the panel: the site's own brand
    // strings still resolve, only without canonical spelling.
    if (!brandIndex) brandIndex = createBrandIndex([]);
    console.log(
      '[CigarPage Filter] brand directory unavailable:',
      err && err.message ? err.message : err
    );
    return brandIndex;
  }
}

function readIndexCache() {
  try {
    const raw = sessionStorage.getItem(INDEX_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.hits)) return null;
    if (Date.now() - Number(parsed.at || 0) > INDEX_CACHE_TTL_MS) return null;
    return parsed.hits;
  } catch (_) {
    return null;
  }
}

function writeIndexCache(hits) {
  try {
    sessionStorage.setItem(INDEX_CACHE_KEY, JSON.stringify({ at: Date.now(), hits }));
  } catch (_) {
    /* quota is small for this; a miss only costs one refetch */
  }
}

// Category listings cannot filter or purge without brand and SKU, so the index
// is what makes the panel useful there. Deal pages are already complete and do
// not wait for it.
async function loadEnrichmentIndex() {
  enrichment = createEnrichmentIndex();

  const cached = readIndexCache();
  if (cached) {
    const cachedHits = cached.map(expandCompactIndexProduct).filter(Boolean);
    for (const hit of cachedHits) enrichment.addHit(hit);
    // The cache states how much it holds. Without this the index reports an
    // expected count of 0, so a complete cache reads as a shortfall everywhere
    // that compares size to expected.
    enrichment.markStarted(cachedHits.length);
    enrichment.markComplete();
    refreshResolvedBrands();
    return enrichment;
  }

  const hits = [];
  try {
    const summary = await loadCatalogue(enrichment, {
      pauseMs: 120,
      onProgress: (fetched, total) => {
        if (!panel) return;
        const status = panel.querySelector('#cp-price-status');
        // Only while nothing else is reporting: a measurement in flight owns it.
        if (status && priceProbe.status === 'idle') {
          status.style.display = '';
          status.textContent = 'Indexing catalog ' + fetched + '/' + total + '…';
        }
      },
      onHit: hit => {
        // Only the compact shape goes to the cache: the parsed hit is ~4 KB and
        // the catalogue does not fit in sessionStorage at that size.
        const cachedHit = compactIndexProduct(hit);
        if (cachedHit) hits.push(cachedHit);
      },
    });
    if (summary.complete) writeIndexCache(hits);
    else
      console.log(
        '[CigarPage Filter] catalog index incomplete:',
        summary.fetched + '/' + summary.expected
      );
  } catch (err) {
    console.log(
      '[CigarPage Filter] catalog index unavailable:',
      err && err.message ? err.message : err
    );
  }

  // Indexing is progress, not a result: it must not outlive the work it describes.
  if (panel && priceProbe.status === 'idle') {
    const status = panel.querySelector('#cp-price-status');
    if (status) {
      status.textContent = '';
      status.style.display = 'none';
    }
  }

  refreshResolvedBrands();
  return enrichment;
}

// --- lifecycle --------------------------------------------------------------

function onNewRows() {
  const hadPanel = panel !== null;
  // Scanning and the observer own the DOM; the loader only appends.
  scanRows();
  if (!hadPanel) {
    bootstrapPanel();
    return;
  }
  // While a fill is appending batches, reveal each batch as it lands:
  // filtering is the cheap half of the completion pass, and holding every
  // appended row pending until the walk ends reads as a hang (the page sits
  // at its first rows for the whole walk). Sorting still waits for the
  // completion pass, so it does not churn under the scroll position
  // mid-fill; counts track every batch and tab lists rebuild at most every
  // couple of seconds in between.
  if (listingLoad) {
    applyFilters();
    const now = Date.now();
    if (now - lastFillTabRenderAt > 1500) {
      lastFillTabRenderAt = now;
      renderAllTabs();
    }
    updateAllCheckboxCounts();
    if (
      priceProbe.status === 'idle' ||
      /Loading listing/.test(priceProbe.message || '')
    ) {
      setProbeStatus(priceProbe, 'loading', 'Loading listing… ' + rowData.size + ' rows');
    }
    updateBadgeText();
    return;
  }
  refreshSorting();
  renderAllTabs();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
  applyDecodedPrices();
  if (detailsExpanded) injectAllDetails();
  maybeRefillListing();
}

function waitForRows(maxAttempts, interval, callback) {
  let attempts = 0;
  const check = () => {
    // Detection is retried with the rows. A deal page whose grid hydrates after
    // this script runs has no adapter yet, and nothing else ever assigns one, so
    // waiting without re-detecting could only ever time out.
    if (!adapter) adapter = detectPage();
    if (adapter && adapter.rows().length > 0) {
      callback(true);
    } else if (attempts < maxAttempts) {
      attempts++;
      setTimeout(check, interval);
    } else {
      callback(false);
    }
  };
  check();
}

function bootstrapPanel() {
  if (panel) return;
  if (!scanRows()) return;
  buildPanel();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
  // The panel marks its own registration as exempt so a future blocked event type
  // cannot silently break it.
  window.addEventListener('resize', () => refreshSorting(), { __cpListener: true });
}

// Fill the listing in the background without moving the page.
//
// Replaces scrolling entirely: the old approach drove a scroll listener, which
// the user could see. Each layout now has a fetch path, so the viewport never
// moves and the panel keeps working while pages arrive.
async function autoLoadAll() {
  if (!adapter) return null;

  // Arm the site-paging block before the walk on deal pages. The storefront's
  // own scroll loader fetches the same pages the walk is fetching; left armed
  // while the user scrolls, it appends its own copies mid-fill and the scan
  // then removes one set — visible as rows flickering out and back in. The
  // panel's fetches carry the exemption header, so they are unaffected.
  // Category pages arm later, after enrichment, because the catalog index
  // rides the same paginated endpoint (see startSession). A failed walk
  // disarms again so the site loader remains as the fallback.
  const armEarly = adapter.layout !== 'category';
  if (armEarly) disableSiteInfiniteScroll();

  let summary;
  try {
    // No page cap is passed: the walk is bounded by the deals feed's product
    // count (or an empty page), because a fixed ceiling would silently truncate
    // a large sale. A 508-product page is 43 pages.
    summary = await loadWholeListing({});
  } catch (err) {
    if (armEarly) reenableSiteInfiniteScroll();
    console.log('[CigarPage Filter] listing load failed:', err && err.message ? err.message : err);
    return null;
  }

  // Published for the e2e suite: a completeness test needs to know how the walk
  // ended, not only how many rows it produced. Rows alone cannot distinguish a
  // complete listing from a truncated one hidden by the feed backfill.
  lastListingFill = Object.assign({ layout: adapter.layout }, summary);
  // A test cannot read a closure variable, so the fill report is exposed. It holds
  // no product data: layout, counts and how the walk ended.
  try {
    window.__cpListingFill = lastListingFill;
  } catch (_) {
    /* frozen window */
  }

  if (!summary.added) {
    if (summary.skipped) console.log('[CigarPage Filter] listing load skipped:', summary.skipped);
    return summary;
  }

  // Appended clones carry no theme click handlers. Rebind the enlarge-image
  // listeners once per completed fill — not per appended batch, which would
  // stack duplicate handlers on site-rendered rows.
  rebindEnlargeListeners();

  scanRows();
  if (priceProbe.status === 'loading' && /Loading listing/.test(priceProbe.message || '')) {
    setProbeStatus(priceProbe, 'idle', '');
  }
  if (!panel) return summary;
  refreshSorting();
  renderAllTabs();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
  if (detailsExpanded) injectAllDetails();
  const expected = adapter.layout === 'category' ? null : adapter.expectedCount(dealGroup);
  if (expected != null && rowData.size < expected) {
    console.log('[CigarPage Filter] partial listing:', rowData.size + '/' + expected + ' rows');
  }
  return summary;
}

// A theme re-render replaces the listing container, which removes every row the
// panel appended. The fill is otherwise one-shot, leaving one page of a long
// listing with no way to get the rest. Re-run only when a completed fill's rows
// are missing, and never while a fill is already running.
//
// The one-row tolerance matters: a price/stock re-render that replaces a single
// row must not trigger a full re-walk.
function shouldRefillListing(currentRows, report, isBusy) {
  if (isBusy || !report || report.skipped) return false;
  if (!Number.isFinite(report.rows) || report.rows <= 0) return false;
  if (report.complete !== true) return false;
  return currentRows + 1 < report.rows;
}

let refillTimer = null;
let lastFillTabRenderAt = 0;

function maybeRefillListing() {
  if (refillTimer !== null || !adapter) return;
  if (!shouldRefillListing(adapter.rows().length, lastListingFill, listingLoad !== null)) return;
  // Let the theme finish its own render before paying for a walk.
  refillTimer = setTimeout(() => {
    refillTimer = null;
    if (!adapter || listingLoad) return;
    if (!shouldRefillListing(adapter.rows().length, lastListingFill, false)) return;
    refillListing();
  }, 750);
}

async function refillListing() {
  if (listingLoad) return;
  listingLoad = autoLoadAll();
  try {
    await listingLoad;
  } finally {
    listingLoad = null;
  }
}

// Whether the fill may replace the site's own pager with the network block.
//
// A skipped fill means the panel never fetched the listing: arming the block then
// strands the page at whatever it already rendered, with no way to load the rest.
// A failed fill returns null from autoLoadAll for the same reason.
function shouldDisableSitePaging(summary, layout) {
  if (layout !== 'category' || !summary || summary.skipped) return false;
  // The API must have answered this page's query with rows: a zero-row "success"
  // is the signature of a mismatched query, and arming there would strand the
  // listing at whatever the storefront already rendered.
  return summary.complete === true && Number(summary.received) > 0;
}

async function startSession() {
  brandIndex = createBrandIndex([]);
  scanRows();
  restoreDecodedPriceCache();

  if (adapter.rows().length > 0) bootstrapPanel();

  // Deal pages publish their own group metadata; category pages do not.
  if (adapter.layout !== 'category') {
    try {
      const groups = await readDealGroups();
      dealGroup = currentDealGroup(groups);
    } catch (err) {
      console.log(
        '[CigarPage Filter] deal feed unavailable:',
        err && err.message ? err.message : err
      );
    }
  }

  // The observer owns new rows for the life of the page: it is the only thing
  // that adopts rows the storefront appends, so its handle is intentionally kept
  // for the page's lifetime rather than stored and never read.
  observeNewRows(adapter, row => rowData.has(row), onNewRows);

  waitForRows(120, 250, found => {
    if (!found) {
      console.log('[CigarPage Filter] Waiting for rows.');
      return;
    }
    bootstrapPanel();
  });

  await loadBrandDirectory();
  refreshResolvedBrands();
  if (panel) {
    renderAllTabs();
    applyFilters();
    updateAllCheckboxCounts();
    updateBadgeText();
  }

  // The catalog index loads alongside the fill, never ahead of it: making
  // the fill wait out a 27-page index walk strands the page at its first
  // rows for ~25s, which reads as a hang. Rows label from DOM/feed facts
  // first and are corrected when the index lands (refreshResolvedBrands
  // inside the loader, re-rendered here). The index fetches carry the panel
  // marker, so the pager block armed for the fill lets them through.
  const indexLoad = loadEnrichmentIndex()
    .then(() => {
      if (!panel) return;
      renderAllTabs();
      applyFilters();
      updateAllCheckboxCounts();
      updateBadgeText();
      applyDecodedPrices();
    })
    .catch(() => {});

  // Fill the listing.
  let fillSummary = null;
  listingLoad = autoLoadAll();
  try {
    fillSummary = await listingLoad;
  } finally {
    listingLoad = null;
  }

  await indexLoad;
  if (adapter.layout === 'category') {
    // The scroll-load block is armed only after the index has finished —
    // and only when the fill itself actually ran.
    if (shouldDisableSitePaging(fillSummary, adapter.layout)) disableSiteInfiniteScroll();
  }
  if (panel) {
    // A SKU purged in an earlier version has no stored display name. Now that the
    // rows are enriched, recover one so the panel does not list a raw SKU.
    backfillPurgedSkuNames();
    renderAllTabs();
    applyFilters();
    updateAllCheckboxCounts();
    updateBadgeText();
    applyDecodedPrices();
  }
}

let sessionStarted = false;

async function init() {
  if (sessionStarted) return;
  sessionStarted = true;
  injectStyles();


  adapter = detectPage();
  if (!adapter) {
    // Not terminal: a deal page whose rows hydrate late is picked up by the
    // retry, which re-detects before giving up.
    waitForRows(40, 250, found => {
      if (!found) {
        console.log('[CigarPage Filter] No product rows on this page.');
        return;
      }
      startSession().catch(err =>
        console.log('[CigarPage Filter] startup failed:', err && err.message ? err.message : err)
      );
    });
    return;
  }

  await startSession();
}

// @noframes covers compliant managers; guard the rest so the panel and the
// observer never attach inside a subframe. Reading window.top throws in a
// cross-origin subframe, so bail there too.
try {
  if (window.top !== window) {
    // Not the top document: do nothing.
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
} catch (_) {
  /* cross-origin subframe: nothing to do */
}
})();
