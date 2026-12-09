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
      nextEntry.labelNode = null;
      nextEntry.originalLabel = '';
      rowData.set(row, nextEntry);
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
  const stats = new Map(RANGE_CONFIG.map(config => [config.id, { min: Infinity, max: -Infinity }]));
  for (const [, entry] of rowData) {
    for (const config of RANGE_CONFIG) {
      const value = rangeValueFor(entry, config);
      if (!Number.isFinite(value)) continue;
      const bucket = stats.get(config.id);
      if (value < bucket.min) bucket.min = value;
      if (value > bucket.max) bucket.max = value;
    }
  }
  for (const config of RANGE_CONFIG) {
    const bucket = stats.get(config.id);
    state[config.minKey] =
      bucket.min !== Infinity ? roundRangeValue(bucket.min, config.step, 'down') : null;
    state[config.maxKey] =
      bucket.max !== -Infinity ? roundRangeValue(bucket.max, config.step, 'up') : null;
    const saved = state.rangeDefaults[config.id];
    if (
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
  const resolved = enrichment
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
  const lineName = parent ? lineForParentName(parent) : canReadTitle ? lineNameFor(name) : '';
  entry.lineName = lineName;
  entry.line = lineName ? lineKey(lineName) : '';
  // The pre-split folded key, kept only so a line purge saved before wrapper
  // variants became discrete lines still hides its variants.
  const foldedName = parent ? foldedLineForParentName(parent) : lineName;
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
    const range = state[config.stateKey];
    const value = rangeValueFor(entry, config);
    if (!Number.isFinite(value)) continue;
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

function entryIsVisible(entry) {
  const target = entry && (entry.hideTarget || entry.row);
  if (!target) return true;
  return !(
    (target.classList && target.classList.contains(HIDDEN_CLASS)) ||
    target.style.display === 'none'
  );
}

function visibleDecodeRequests() {
  const requests = [];
  for (const [, entry] of rowData) {
    if (!entryIsVisible(entry) || !canMeasureEntry(entry)) continue;
    if (entry.data.soldOut) continue;
    // A row that already has a price is measured. Skipping it lets a second
    // Decode click work through the rows a capped run could not reach instead
    // of spending the cart's capacity on the same rows again.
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

async function decodeVisiblePrices() {
  if (decodeInProgress) return;
  const button = panel && panel.querySelector('#cp-decode-prices-btn');
  const requests = visibleDecodeRequests();
  if (!requests.length) {
    let measuredVisible = false;
    for (const [, entry] of rowData) {
      if (!entryIsVisible(entry) || !canMeasureEntry(entry) || entry.data.soldOut) continue;
      if (measuredPriceFor(entry)) {
        measuredVisible = true;
        break;
      }
    }
    setProbeStatus(
      priceProbe,
      measuredVisible ? 'ready' : 'error',
      measuredVisible
        ? 'All visible in-stock packs already have a decoded price'
        : 'No visible in-stock packs can be decoded'
    );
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
  }
  if (listingLoad) {
    setProbeStatus(priceProbe, 'loading', 'Waiting for the listing to finish loading…');
    await awaitListingLoad();
  }
  setProbeStatus(priceProbe, 'loading', 'Decoding ' + requests.length + ' visible cart prices…');
  try {
    if (requests.length === 1) {
      const request = requests[0];
      const entry = [...rowData.values()].find(
        candidate => normalizeSku(skuOf(candidate)) === normalizeSku(request.sku)
      );
      const result = entry ? await probePriceFor(entry, 1) : null;
      if (!result || !result.ok) {
        setProbeStatus(priceProbe, 'error', (result && result.error) || 'Cart decode failed');
        return;
      }
      priceProbe.prices.set(
        request.sku || request.productId,
        Object.assign({}, result, { bulk: true })
      );
      cacheDecodedPrices([request], { [normalizePriceCacheSku(request.sku)]: result.unitPrice });
      setProbeStatus(priceProbe, 'ready', 'Decoded 1 of 1 visible cart prices');
      applyDecodedPrices();
      refreshRangeFilters();
      return;
    }

    const result = await decodeCartPrices(requests);
    if (!result || !result.ok) {
      setProbeStatus(priceProbe, 'error', (result && result.error) || 'Cart decode failed');
      return;
    }
    let decoded = 0;
    for (const request of requests) {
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
      decoded++;
    }
    cacheDecodedPrices(requests, result.prices);
    const fallback = result.singleAdds
      ? '; ' + result.singleAdds + ' item(s) retried individually'
      : '';
    const remaining = result.skipped
      ? '; ' + result.skipped + ' left for the next run (' + result.cartLimit + '-item cart limit)'
      : '';
    const status =
      'Decoded ' +
      decoded +
      ' of ' +
      requests.length +
      ' visible cart prices' +
      remaining +
      fallback;
    setProbeStatus(priceProbe, 'ready', status);
    applyDecodedPrices();
    refreshRangeFilters();
  } catch (err) {
    setProbeStatus(priceProbe, 'error', err && err.message ? err.message : String(err));
  } finally {
    decodeInProgress = false;
    const current = panel && panel.querySelector('#cp-decode-prices-btn');
    if (current) {
      current.disabled = false;
      current.textContent = 'Decode Cart Pricing';
    }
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

// Overlay measured cart prices onto the page.
//
// A measured price is always shown: there is no page/cart switch any more, so any
// row with a real measurement keeps it and everything else keeps the storefront's
// own price. The original HTML is remembered so the patch can be re-applied
// without stacking struck-through copies.
function applyDecodedPrice(entry) {
  const result = measuredPriceFor(entry);
  if (!result) {
    restoreRowPrice(entry);
    return;
  }
  showMeasuredPrice(entry, result);
}

function applyDecodedPrices() {
  for (const [, entry] of rowData) applyDecodedPrice(entry);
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
  restorePriceLabel(entry);
  if (node && entry.originalHtml) {
    node.innerHTML = entry.originalHtml;
    node.title = '';
    node.classList.remove('cp-price-patched');
  }
  entry.elPrice = null;
  entry.originalHtml = null;
}

function priceNodeOf(entry) {
  const cached = entry.elPrice;
  if (cached) {
    if (!entryContainsNode(entry, cached)) {
      resetPriceNode(entry);
    } else if (!nodeHasBox(cached)) {
      // A hidden row's first price node is often the off-screen mobile copy.
      // Re-resolve as soon as a visible copy exists so the patch lands on it.
      const replacement = findPriceNode(entry, priceSelectorFor(entry));
      if (replacement && replacement !== cached && nodeHasBox(replacement)) resetPriceNode(entry);
    }
  }
  if (!entry.elPrice) entry.elPrice = findPriceNode(entry, priceSelectorFor(entry));
  return entry.elPrice || null;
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

function showMeasuredPrice(entry, result) {
  const node = priceNodeOf(entry);
  if (!node) return;
  // Re-measuring a row must start from the page's own price, not from the
  // previous patch, or the struck-through text accumulates.
  if (entry.originalHtml) node.innerHTML = entry.originalHtml;
  else entry.originalHtml = node.innerHTML;
  const originalText = node.textContent.trim();
  const page = Number.isFinite(result.pagePrice) ? result.pagePrice : entry.data.price;
  const changed = Number.isFinite(page) && Math.abs(page - result.unitPrice) > 0.005;
  const measured = '$' + result.unitPrice.toFixed(2) + (result.qty > 1 ? ' ea' : '');

  if (result.bulk) {
    restorePriceLabel(entry);
    if (!changed) {
      // An identical cart price is not a deal. Leave the storefront copy alone.
      resetPriceNode(entry);
      return;
    }
    node.innerHTML =
      '<span class="cp-price-original" style="text-decoration:line-through;opacity:.65">' +
      escapeHtml(originalText) +
      '</span> ' +
      '<strong style="color:#6A1B9A" title="Measured in cart">Cart Price: ' +
      escapeHtml(measured) +
      '</strong>';
    node.classList.add('cp-price-patched');
    return;
  }

  // The row's own label ("Special Price:", "Member Price:") sits beside the price.
  // A measured price is a cart price, so that label becomes "Cart". A label that
  // is detached or off-screen is not the one the user sees.
  if (
    entry.labelNode &&
    (!entryContainsNode(entry, entry.labelNode) || !nodeHasBox(entry.labelNode))
  ) {
    restorePriceLabel(entry);
  }
  if (!entry.labelNode) {
    entry.originalLabel = rewritePriceLabel(entry, 'Cart');
  }
  const label = 'cart @ ' + result.qty + '×';
  if (changed) {
    node.innerHTML =
      '<span class="cp-price-original" style="text-decoration:line-through;opacity:.65">' +
      escapeHtml(originalText) +
      '</span> ' +
      '<strong style="color:#6A1B9A" title="' +
      escapeHtml(label + ' — measured in cart') +
      '">' +
      measured +
      '</strong>';
  } else {
    // Striking through an identical number reads as a discount that is not there.
    const title = escapeHtml(label + ' — cart price matches the page');
    node.innerHTML =
      '<strong style="color:#6A1B9A" title="' + title + '">' + measured + '</strong>';
    node.title = 'Cart price matches the page price';
  }
  node.classList.add('cp-price-patched');
}

// Replace the storefront's price label text with "Cart".
//
// A row carries several label nodes (a hidden `.price-label` in the mobile block
// and the visible `.price-now-label`). `querySelector` returns the first in
// document order, which is the hidden one, so the rewrite has to pick the node
// actually on screen. The chosen node is remembered and restored by reference,
// because re-querying on restore would find the same wrong node.
function rewritePriceLabel(entry, text) {
  const source = entry.hideTarget || entry.row;
  if (!source || !source.querySelectorAll) return '';
  const nodes = source.querySelectorAll(
    '.price-now-label, .price-label, .member-price-label, [data-special-price-label], [data-member-price-label]'
  );
  if (!nodes.length) return '';
  let target = null;
  for (const node of nodes) {
    if (node.getClientRects().length > 0) {
      target = node;
      break;
    }
  }
  if (!target) target = nodes[0];
  entry.labelNode = target;
  const original = target.textContent;
  target.textContent = text;
  return original;
}

function restorePriceLabel(entry) {
  if (!entry.labelNode || entry.originalLabel === undefined) return;
  entry.labelNode.textContent = entry.originalLabel;
  entry.labelNode = null;
  entry.originalLabel = '';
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
    'Add visible in-stock packs to the cart at quantity 1, read their cart prices, then restore the cart';
  if (adapter && adapter.layout === 'category') {
    button.disabled = true;
    button.classList.add('cp-unavailable');
    button.title = 'Category cards do not identify a specific pack to decode';
  }
  button.addEventListener('click', decodeVisiblePrices);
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
