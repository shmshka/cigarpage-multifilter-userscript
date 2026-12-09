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
  const numbered = /(?:^|[\s\-/(])no\.?\s*\d+(?=$|[\s\-/,)])/i.exec(lower);
  if (numbered && !insideBrand(numbered.index)) consider(numbered);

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
  if (code && !insideBrand(code.index)) considerCode(code);

  return best !== -1 ? best : bestCode;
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
    .replace(/[\s\-–—,;:/"']+$/g, '')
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
