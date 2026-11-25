// Pure parsers: DOM in, plain data out. No network, no panel, no state.
//
// Every function here is exercised against a saved fixture in tests/unit/, so a
// silent CigarPage markup change fails a test instead of breaking the panel on
// someone's browser.

const TAB_CONFIG = [
  { id: 'general', label: 'General', type: 'range' },
  { id: 'brand', label: 'Brand', type: 'checkbox' },
  { id: 'pack', label: 'Packaging', type: 'checkbox' },
];

const RANGE_CONFIG = [
  { id: 'price', label: 'Price', dataKey: 'price', minKey: 'priceMin', maxKey: 'priceMax', stateKey: 'priceRange', step: 0.25, format: value => '$' + value.toFixed(2) },
  { id: 'gauge', label: 'Gauge', dataKey: 'sizeGauge', minKey: 'gaugeMin', maxKey: 'gaugeMax', stateKey: 'gaugeRange', step: 1, format: value => String(value) },
  { id: 'length', label: 'Length', dataKey: 'sizeLength', minKey: 'lengthMin', maxKey: 'lengthMax', stateKey: 'lengthRange', step: 0.05, format: value => Number(value.toFixed(2)).toString() + '"' },
];

// Money as displayed, with the site's own whitespace and currency symbol noise
// removed. Returns NaN rather than 0 so "no price" never looks like "free".
function parseMoney(text) {
  const match = String(text == null ? '' : text).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return match ? parseFloat(match[0]) : NaN;
}

function textOf(el) {
  return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
}

// Packaging descriptors collapse so equivalent packagings share one filter
// value. Non-box packaging of N cigars becomes "N Cigars"; BOX stays distinct
// as "Box of N" because buyers treat a box as a different purchase.
function normalizePack(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const lower = s.toLowerCase();
  const isBox = /\bbox\b/.test(lower);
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
  const isBox = /\bbox\b/.test(lower);
  const m = lower.match(/(\d+)\s*[- ]?\s*(?:cigars?|packs?|samplers?|box|bundle|mazo|wheel|fivers?|tins?|pk)\b|(?:cigars?|packs?|samplers?|box|bundle|mazo|wheel|fivers?|tins?|pk)s?\s*[/ ]\s*of\s*(\d+)|(?:box)\s*\/\s*(\d+)/);
  const count = m ? parseInt(m[1] || m[2] || m[3], 10) : null;
  if (isBox) return count !== null ? 'Box of ' + count : 'Box';
  if (count !== null) return count + ' Cigars';
  return '';
}

// "Size: (6 x 60)" and "5.5\"x52" both yield length + ring gauge.
function parseSize(raw) {
  const text = String(raw == null ? '' : raw);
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
  const tokens = raw.toLowerCase().split(',').map(t => t.trim()).filter(Boolean)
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
    .replace(/\s+/g, ' ')
    .trim();
}

// The brands a row belongs to.
//
// A normal product belongs to exactly one brand, which the panel uses for
// grouping, counts and sorting. A mixed multi-brand pack belongs to several, and
// that only matters for one rule: hiding a brand must not hide a bundle that
// merely contains it. So the list holds the site's brand plus any other known
// brand named in the product title, and stays a single entry for ordinary rows.
function brandsForProduct(row, index) {
  const primary = row.brand ? index.resolve(row.brand) : null;
  const found = [];
  if (primary) found.push(primary);

  // Only titles are consulted, and only for the bundle case: the directory is the
  // authority on which names are brands, so a random capitalised word cannot
  // invent one.
  const title = String(row.name || '');
  if (title && index && typeof index.names === 'function') {
    const key = brandKey(title);
    for (const name of index.names()) {
      if (found.indexOf(name) !== -1) continue;
      const nameKey = brandKey(name);
      if (nameKey.length < 4) continue;
      if (key.indexOf(nameKey) === -1) continue;
      found.push(name);
    }
  }

  return found.length ? found : [];
}

// SKUs appear in three notations that must compare equal:
//   - leading underscores from SearchSpring variant data (`_K5-CAB5056`)
//   - a `-QARR` suffix the deal pages carry but the catalog's variant SKUs do
//     not (`K5-RP0555-QARR` vs `K5-RP0555`). Without stripping it, every
//     sale-bundle row on a page like /cp-swanky-soiree-redux fails to resolve and
//     is filed under "Unknown".
//   - trailing whitespace
// Comparing without any of them is what lets a deal row resolve to its parent.
function normalizeSku(value) {
  return String(value == null ? '' : value)
    .replace(/^_+/, '')
    .replace(/-QARR$/i, '')
    .trim();
}

// Deal page, list layout: tr.deals-card inside #grouped-list.
function parseDealRow(row) {
  if (!row) return null;
  const fields = readCustomFields(row);
  const name = textOf(row.querySelector('.information-data .product-name'))
    || cleanBrand(row.getAttribute('data-name'));
  const button = row.querySelector('button.add-to-cart-button');
  const size = parseSize(fields.Size || name);
  const strength = parseStrength(row.querySelector('.strength-bar-content'));
  const sku = cleanBrand(
    row.getAttribute('data-member-price-sku')
    || (button && button.getAttribute('data-product-sku'))
    || (fields.SKU || '').replace(/^SKU:\s*/i, '')
  );
  const stockText = textOf(row.querySelector('.stock'));
  const priceEl = row.querySelector('td [data-product-price-without-tax]')
    || row.querySelector('[data-product-price-without-tax]');
  const msrpEl = row.querySelector('td [data-product-rrp-price-without-tax]')
    || row.querySelector('[data-product-rrp-price-without-tax]');
  return {
    layout: 'deal-list',
    productId: cleanBrand(row.getAttribute('data-entity-id') || (button && button.getAttribute('data-product-id'))),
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
  const name = cleanBrand(card.getAttribute('data-name'))
    || textOf(card.querySelector('.card-title'));
  const size = parseSize(name);
  const priceEl = card.querySelector('.price-section--primary');
  const msrpEl = card.querySelector('.live-price__msrp, .price--rrp');
  const link = card.querySelector('.card-title a') || card.querySelector('a[href]');
  // Grid cards publish stock as text and omit the buy button when out of stock.
  // The old parser hard-coded soldOut:false, so the Stock toggle never hid one.
  const hasBuyButton = !!card.querySelector('.add-to-cart-button');
  const soldOut = !hasBuyButton && /out of stock|sold out/i.test(textOf(card));
  const inStock = soldOut ? false : (hasBuyButton ? true : null);
  return {
    layout: 'deal-grid',
    productId: cleanBrand(card.getAttribute('data-entity-id') || card.getAttribute('data-product-id')),
    sku: cleanBrand(card.getAttribute('data-member-price-sku')),
    name,
    brand: cleanBrand(card.getAttribute('data-product-brand')),
    pack: derivePackFromName(name),
    packRaw: '',
    // data-product-price is the authoritative number; the text is a fallback.
    price: parseMoney(card.getAttribute('data-product-price')) || parseMoney(priceEl && priceEl.textContent),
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
    price: liveAmount ? parseFloat(liveAmount.getAttribute('data-live-amount')) : parseMoney(priceEl && priceEl.textContent),
    msrp: msrpEl ? parseMoney(msrpEl.textContent) : (card.querySelector('[data-live-msrp]')
      ? parseFloat(card.querySelector('[data-live-msrp]').getAttribute('data-live-msrp'))
      : NaN),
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
  const decoded = String(raw).replace(/&quot;/g, '"').replace(/&amp;/g, '&');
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
