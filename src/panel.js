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
  gaugeRange: { min: null, max: null },
  lengthRange: { min: null, max: null },
  hideSoldOut: false,
  filtersEnabled: true,
  // Panel font-size scale as a percentage (100 = default).
  fontSize: 100,
  // Price display: 'page' or 'cart'. Cart is measured, never inferred.
  priceMode: 'page',
  cartQty: 1,
};

let state = loadState();
let rowData = new Map();
let panel = null;
let tabContents = {};
let observer = null;
let adapter = null;
let brandIndex = null;
let enrichment = null;
let dealGroup = null;
let previewBrand = null;
let contextMenu = null;
let contextTarget = null;
let alphabeticalOrder = null;
let detailsExpanded = false;
let detailsTimer = null;
let priceProbe = { status: 'idle', message: '', prices: new Map() };
// Set while the background listing fetch is running. A cart measurement waits for
// it, because the storefront's own cart handlers run during that window and can
// leave the cart empty between the probe's add and its read.
let listingLoad = null;

// Rows in the storefront's own listing are not always a complete record. The
// panel never mutates page data, but it does need one place to remember what a
// row resolved to so counts, sorting and purges agree.
state.unchecked = freshUnchecked();
if (!Array.isArray(state.purgedBrands)) state.purgedBrands = [];
if (!Array.isArray(state.ignoredBrands)) state.ignoredBrands = [];
if (!Array.isArray(state.purgedSkus)) state.purgedSkus = [];
if (!state.purgedSkuNames || typeof state.purgedSkuNames !== 'object') state.purgedSkuNames = {};

// Older versions kept "hide always" and "hide when not bundled" as separate
// lists. There is one hiding rule now, so any legacy entries join the one list and
// the old list is emptied on the next save.
for (const brand of state.ignoredBrands) {
  if (state.purgedBrands.indexOf(brand) === -1) state.purgedBrands.push(brand);
}
state.ignoredBrands = [];

// Stored SKU keys are normalised, because filtering compares them against
// normalised row values. A key saved by an earlier version may still carry the
// -QARR suffix or an underscore prefix.
state.purgedSkus = [...new Set(state.purgedSkus.map(normalizeSku).filter(Boolean))];
for (const key of Object.keys(state.purgedSkuNames)) {
  const normalized = normalizeSku(key);
  if (normalized === key) continue;
  if (!state.purgedSkuNames[normalized]) state.purgedSkuNames[normalized] = state.purgedSkuNames[key];
  delete state.purgedSkuNames[key];
}
if (!state.purgedSkuNames || typeof state.purgedSkuNames !== 'object') state.purgedSkuNames = {};
state.priceRange = { min: null, max: null };
state.gaugeRange = { min: null, max: null };
state.lengthRange = { min: null, max: null };
state.hideSoldOut = false;
state.filtersEnabled = state.filtersEnabled !== false;
if (!Number.isFinite(state.fontSize) || state.fontSize < 50 || state.fontSize > 200) state.fontSize = 100;
// A saved position from an older or damaged state must not break panel build.
if (!state.pos || typeof state.pos !== 'object'
  || !Number.isFinite(state.pos.x) || !Number.isFinite(state.pos.y)) {
  state.pos = { x: null, y: null };
}
if (TAB_CONFIG.find(t => t.id === state.activeTab) === undefined) state.activeTab = 'general';
if (state.priceMode !== 'page' && state.priceMode !== 'cart') state.priceMode = 'page';
if (!Number.isFinite(state.cartQty) || state.cartQty < 1) state.cartQty = 1;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return Object.assign({}, defaults, parsed, {
        unchecked: Object.assign({}, defaults.unchecked, parsed.unchecked || {}),
      });
    }
  } catch (_) { /* corrupt state is discarded rather than breaking the page */ }
  return JSON.parse(JSON.stringify(defaults));
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (_) { /* storage full or blocked: the panel still works for this visit */ }
}

// --- row scanning -----------------------------------------------------------

function scanRows() {
  if (!adapter) return false;
  const found = adapter.rows();

  // One row per product, always.
  //
  // The storefront can append its own rows on scroll — for example after a
  // filter makes the page short enough to re-trigger its loader. Those arrive
  // as second copies of products the panel already manages, which read as
  // duplicates and as rows that ignore the active filter. Any tracked key that
  // reappears is dropped from the DOM instead of being tracked twice.
  const trackedKeys = new Set();
  for (const [, entry] of rowData) {
    const key = entry.key || (entry.key = rowKeyOf(entry.hideTarget || entry.row));
    if (key) trackedKeys.add(key);
  }

  const known = new Set(rowData.keys());
  for (const row of found) {
    if (known.has(row)) continue;
    const key = rowKeyOf(row);
    if (key && trackedKeys.has(key)) {
      const unit = adapter.wrapperFor ? adapter.wrapperFor(row) : row;
      if (unit && unit.parentNode) unit.remove();
      continue;
    }
    const parsed = adapter.parse(row);
    if (!parsed) continue;
    const wrapper = adapter.wrapperFor ? adapter.wrapperFor(row) : row;
    rowData.set(row, {
      data: parsed,
      hideTarget: adapter.hideTargetFor(row),
      key: key || rowKeyOf(wrapper),
    });
    if (key) trackedKeys.add(key);
  }

  // Rows the storefront removed (a re-render) must not linger in counts.
  for (const row of Array.from(rowData.keys())) {
    if (found.indexOf(row) !== -1) continue;
    rowData.delete(row);
  }
  recomputeRanges();
  saveState();
  return rowData.size > 0;
}

function recomputeRanges() {
  const stats = new Map(RANGE_CONFIG.map(config => [config.id, { min: Infinity, max: -Infinity }]));
  for (const [, entry] of rowData) {
    for (const config of RANGE_CONFIG) {
      const value = entry.data[config.dataKey];
      if (!Number.isFinite(value)) continue;
      const bucket = stats.get(config.id);
      if (value < bucket.min) bucket.min = value;
      if (value > bucket.max) bucket.max = value;
    }
  }
  for (const config of RANGE_CONFIG) {
    const bucket = stats.get(config.id);
    state[config.minKey] = bucket.min !== Infinity ? roundRangeValue(bucket.min, config.step, 'down') : null;
    state[config.maxKey] = bucket.max !== -Infinity ? roundRangeValue(bucket.max, config.step, 'up') : null;
  }
}

function roundRangeValue(value, step, direction) {
  const quotient = value / step;
  const epsilon = 1e-9;
  const rounded = direction === 'down'
    ? Math.floor(quotient + epsilon)
    : Math.ceil(quotient - epsilon);
  return Number((rounded * step).toFixed(10));
}

// The brand a row belongs to, resolved once and cached on the entry.
//
// Order is deliberate: the site's own attribute first, the catalog index second,
// then the row's own title as a last resort — a sale can stock a product the
// catalog does not list (K5-RP47048 on /cp-swanky-soiree-redux is one), and its
// title still names the house. "Unknown" now means no source named any brand.
function brandOf(entry) {
  if (entry.brand !== undefined) return entry.brand;
  const resolved = enrichment
    ? enrichment.resolve(entry.data)
    : { brand: entry.data.brand, sku: entry.data.sku, source: entry.data.brand ? 'dom' : 'none' };

  let canonical = resolved.brand ? brandIndex.resolve(resolved.brand) : 'Unknown';
  if (canonical === 'Unknown') {
    const fromTitle = brandFromTitle(entry.data.name);
    if (fromTitle) canonical = fromTitle;
  }

  entry.resolved = resolved;
  entry.brand = canonical;
  entry.sku = resolved.sku || entry.data.sku || null;
  return canonical;
}

// The brand a product title names, if the directory recognises one. Longest first
// so "Rocky Patel" wins over a shorter brand contained in it.
function brandFromTitle(name) {
  const key = brandKey(name);
  if (!key) return '';
  const names = brandIndex.names().slice().sort((a, b) => b.length - a.length);
  for (const candidate of names) {
    const candidateKey = brandKey(candidate);
    if (candidateKey.length < 4) continue;
    if (key.indexOf(candidateKey) === -1) continue;
    return brandIndex.resolve(candidate);
  }
  return '';
}

// Every brand a row carries, primary first. A mixed pack lists more than one, and
// that is the only reason brand hiding needs the full list.
function brandsOf(entry) {
  if (entry.brands !== undefined) return entry.brands;
  const primary = brandOf(entry);
  const brands = [primary];
  const title = String(entry.data.name || '');
  if (title && primary !== 'Unknown') {
    const key = brandKey(title);
    for (const name of brandIndex.names()) {
      if (brands.indexOf(name) !== -1) continue;
      const nameKey = brandKey(name);
      if (nameKey.length < 4) continue;
      if (key.indexOf(nameKey) === -1) continue;
      brands.push(name);
    }
  }
  entry.brands = brands;
  return brands;
}

function skuOf(entry) {
  if (entry.sku === undefined) brandOf(entry);
  return entry.sku;
}

function refreshResolvedBrands() {
  for (const [, entry] of rowData) {
    delete entry.brand;
    delete entry.brands;
    delete entry.sku;
    delete entry.resolved;
  }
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

  for (const config of RANGE_CONFIG) {
    const range = state[config.stateKey];
    const value = entry.data[config.dataKey];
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
  style.textContent = '.' + HIDDEN_CLASS + '{display:none !important;}'
    // A row the site just added is hidden until the next filter pass judges it,
    // so it can never flash unfiltered while a filter is active.
    + '.cp-row-pending{display:none !important;}';
  (document.head || document.documentElement).appendChild(style);
}

function applyFilters() {
  ensureHiddenRule();
  for (const [, entry] of rowData) {
    const hide = !rowPassesFilters(entry, null);
    const target = entry.hideTarget;
    if (!target) continue;
    // Rows arriving from the site are marked pending by the observer so they
    // never render unfiltered; this pass decides their real state.
    target.classList.remove('cp-row-pending');
    // Keep the inline style in step with the class so anything reading
    // style.display (including the copy action) still sees the truth.
    if (hide) {
      target.classList.add(HIDDEN_CLASS);
      target.setAttribute(HIDDEN_ATTR, '1');
      target.style.display = 'none';
    } else if (target.classList.contains(HIDDEN_CLASS) || target.style.display === 'none') {
      target.classList.remove(HIDDEN_CLASS);
      target.removeAttribute(HIDDEN_ATTR);
      target.style.display = '';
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
    if (rowPassesFilters(entry, null)) visible++;
  }
  return { visible, total };
}

// --- sorting ----------------------------------------------------------------

// Sort order: brand, then item name. The comparator itself lives in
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
      name: String(entry.data.name || ''),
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
  renderTab('brand');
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

function isBrandPurged(brand) { return state.purgedBrands.includes(brand); }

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

// Cart prices are measured one product at a time, on request. A page with 500
// rows cannot afford 500 cart writes, and an invented number is worse than an
// honest "page price".
async function probePriceFor(entry) {
  const row = entry.data;
  if (!row || !row.productId) {
    priceProbe = { status: 'error', message: 'No product ID for this row', prices: priceProbe.prices };
    renderPriceBar();
    return null;
  }

  // Do not measure while the page is still pulling in rows: the storefront's own
  // handlers are active then and can clear the cart mid-probe.
  if (listingLoad) {
    priceProbe = { status: 'loading', message: 'Waiting for the listing to finish loading…', prices: priceProbe.prices };
    renderPriceBar();
    try { await listingLoad; } catch (_) { /* a failed load must not block a measurement */ }
  }

  priceProbe = { status: 'loading', message: 'Measuring cart price…', prices: priceProbe.prices };
  renderPriceBar();

  try {
    const result = await probeCartPrice({
      productId: row.productId,
      sku: row.sku,
      qty: state.cartQty,
      pagePrice: row.price,
      optionSelections: [],
    });

    if (!result.ok) {
      priceProbe = { status: 'error', message: result.error || 'Probe failed', prices: priceProbe.prices };
      renderPriceBar();
      return null;
    }

    const key = row.sku || row.productId;
    priceProbe.prices.set(key, result);
    priceProbe = { status: 'ready', message: '', prices: priceProbe.prices };
    renderPriceBar();
    applyDecodedPrices();
    return result;
  } catch (err) {
    priceProbe = {
      status: 'error',
      message: err && err.message ? err.message : String(err),
      prices: priceProbe.prices,
    };
    renderPriceBar();
    return null;
  }
}

// Overlay measured cart prices onto the page. Only rows with a real measurement
// change; everything else keeps the price the storefront printed. The original
// text is patched in place so turning the overlay off restores the page rather
// than rebuilding it.
function applyDecodedPrices() {
  const active = state.priceMode === 'cart';
  for (const [, entry] of rowData) {
    const key = entry.data.sku || entry.data.productId;
    const result = priceProbe.prices.get(key);
    if (!active || !result || !result.ok) {
      restoreRowPrice(entry);
      continue;
    }
    showCartPrice(entry, result);
  }
}

function priceNodeOf(entry) {
  const row = entry.data;
  if (row.layout === 'deal-list') {
    return entry.elPrice || (entry.elPrice = findPriceNode(entry, '[data-product-price-without-tax]'));
  }
  return entry.elPrice || (entry.elPrice = findPriceNode(entry, '.price-section--primary, [data-live-amount]'));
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

function showCartPrice(entry, result) {
  const node = priceNodeOf(entry);
  if (!node) return;
  // Re-measuring a row must start from the page's own price, not from the
  // previous patch, or the struck-through text accumulates.
  if (entry.originalHtml) node.innerHTML = entry.originalHtml;
  else entry.originalHtml = node.innerHTML;
  const originalText = node.textContent.trim();
  const label = 'cart @ ' + result.qty + '×';
  const page = Number.isFinite(result.pagePrice) ? result.pagePrice : entry.data.price;
  const changed = Number.isFinite(page) && Math.abs(page - result.unitPrice) > 0.005;
  const measured = '$' + result.unitPrice.toFixed(2) + (result.qty > 1 ? ' ea' : '');
  if (changed) {
    node.innerHTML = '<span class="cp-price-original" style="text-decoration:line-through;opacity:.65">'
      + escapeHtml(originalText) + '</span> '
      + '<strong style="color:#6A1B9A" title="' + escapeHtml(label + ' — measured in cart') + '">'
      + measured + '</strong>';
  } else {
    // Striking through an identical number reads as a discount that is not there.
    const title = escapeHtml(label + ' — cart price matches the page');
    node.innerHTML = '<strong style="color:#6A1B9A" title="' + title + '">' + measured + '</strong>';
    node.title = 'Cart price matches the page price';
  }
  node.classList.add('cp-price-patched');
}

function restoreRowPrice(entry) {
  const node = priceNodeOf(entry);
  if (!node || !entry.originalHtml) return;
  node.innerHTML = entry.originalHtml;
  node.title = '';
  node.classList.remove('cp-price-patched');
  entry.originalHtml = null;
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

  container.appendChild(buildPriceBar());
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
  renderPriceBar();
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
  const overallCount = document.createElement('span');
  overallCount.className = 'cp-tab-count';
  tabBar.appendChild(overallCount);
  return tabBar;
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
  return actions;
}

function buildControls() {
  const controls = document.createElement('div');
  controls.className = 'cp-controls';
  controls.style.display = state.activeTab === 'general' ? 'none' : '';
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

// Price bar: which price to show, at what quantity. The measurement is explicit
// and on demand; nothing on this row claims a cart price before it is measured.
function buildPriceBar() {
  const bar = document.createElement('div');
  bar.className = 'cp-price-bar';
  bar.id = 'cp-price-bar';

  const pageBtn = document.createElement('button');
  pageBtn.dataset.priceMode = 'page';
  pageBtn.textContent = 'Page $';
  pageBtn.title = 'Show the price the listing displays';
  pageBtn.addEventListener('click', () => {
    state.priceMode = 'page';
    saveState();
    renderPriceBar();
    applyDecodedPrices();
  });

  const cartBtn = document.createElement('button');
  cartBtn.dataset.priceMode = 'cart';
  cartBtn.textContent = 'Cart $';
  cartBtn.title = 'Measure the real cart price, one product at a time';
  cartBtn.addEventListener('click', () => {
    state.priceMode = 'cart';
    saveState();
    renderPriceBar();
    applyDecodedPrices();
  });

  const qtyLabel = document.createElement('span');
  qtyLabel.className = 'cp-mode-label';
  qtyLabel.textContent = 'qty';

  const qtyInput = document.createElement('input');
  qtyInput.type = 'number';
  qtyInput.min = '1';
  qtyInput.step = '1';
  qtyInput.value = String(state.cartQty);
  qtyInput.style.cssText = 'width:44px;font-size:10px;padding:1px 3px;';
  qtyInput.title = 'Quantity used when measuring a cart price';
  qtyInput.addEventListener('change', () => {
    const next = parseInt(qtyInput.value, 10);
    state.cartQty = Number.isFinite(next) && next >= 1 ? next : 1;
    qtyInput.value = String(state.cartQty);
    saveState();
  });

  const status = document.createElement('span');
  status.className = 'cp-price-status';
  status.id = 'cp-price-status';

  bar.appendChild(pageBtn);
  bar.appendChild(cartBtn);
  bar.appendChild(qtyLabel);
  bar.appendChild(qtyInput);
  bar.appendChild(status);
  return bar;
}

function renderPriceBar() {
  if (!panel) return;
  const bar = panel.querySelector('#cp-price-bar');
  if (!bar) return;
  for (const btn of bar.querySelectorAll('button[data-price-mode]')) {
    btn.classList.toggle('cp-active', btn.dataset.priceMode === state.priceMode);
  }
  const status = bar.querySelector('#cp-price-status');
  if (!status) return;
  status.classList.toggle('cp-price-error', priceProbe.status === 'error');
  if (priceProbe.status === 'loading') {
    status.textContent = priceProbe.message || 'Measuring…';
  } else if (priceProbe.status === 'error') {
    status.textContent = priceProbe.message || 'Measurement failed';
  } else if (state.priceMode === 'cart') {
    status.textContent = priceProbe.prices.size
      ? 'Right-click a product to measure its cart price'
      : 'Right-click a product to measure its cart price';
  } else {
    status.textContent = '';
  }
}

// Mode bar removed: right-clicking a product always purges that SKU, and brands
// are purged by right-clicking a brand checkbox in the Brand tab.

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

  const purged = tabId === 'brand' ? state.purgedBrands : [];
  // A brand hidden under the old two-mode scheme was stored separately. Both
  // lists mean the same thing now, so they are merged on read; the next save
  // drops the legacy list.
  const legacyIgnored = tabId === 'brand' ? state.ignoredBrands : [];
  const hidden = [...new Set([...purged, ...legacyIgnored])];
  const values = getUniqueValues(tabId).filter(v => hidden.indexOf(v) === -1);

  if (values.length === 0 && hidden.length === 0) {
    const msg = document.createElement('div');
    msg.className = 'cp-no-data';
    msg.textContent = 'No values found';
    body.appendChild(msg);
    return;
  }

  const unchecked = state.unchecked[tabId] || [];
  for (const raw of values) body.appendChild(buildCheckboxItem(tabId, raw, unchecked));

  if (hidden.length > 0) {
    const divider = document.createElement('div');
    divider.className = 'cp-purged-header';
    divider.textContent = 'Hidden brands';
    body.appendChild(divider);
    for (const brand of [...hidden].sort((a, b) => a.localeCompare(b))) {
      body.appendChild(buildManagedBrandRow(brand, brand + ' — hidden. Click Restore to show again.'));
    }
  }

  if (tabId === 'brand' && state.purgedSkus.length > 0) {
    const divider = document.createElement('div');
    divider.className = 'cp-purged-header';
    divider.textContent = 'Hidden SKUs';
    body.appendChild(divider);
    // Listed by display name, because a SKU like "K5-CAB5056" does not tell you
    // which cigar it is. Falls back to the SKU when no name was recorded.
    const skus = [...state.purgedSkus].sort((a, b) => {
      const left = skuLabelFor(a);
      const right = skuLabelFor(b);
      return left.localeCompare(right) || a.localeCompare(b);
    });
    for (const sku of skus) {
      body.appendChild(buildManagedSkuRow(sku));
    }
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

  const range = state[config.stateKey];
  const currentMin = range.min !== null ? range.min : minBound;
  const currentMax = range.max !== null ? range.max : maxBound;

  if (minBound === maxBound) {
    const onlyValue = document.createElement('div');
    onlyValue.className = 'cp-range-values';
    onlyValue.textContent = 'Only: ' + config.format(minBound);
    section.appendChild(onlyValue);
    return section;
  }

  const values = document.createElement('div');
  values.className = 'cp-range-values';
  const wrapper = document.createElement('div');
  wrapper.className = 'cp-range-wrapper';

  const rangeMin = document.createElement('input');
  rangeMin.type = 'range';
  rangeMin.min = String(minBound);
  rangeMin.max = String(maxBound);
  rangeMin.step = String(config.step);
  rangeMin.value = String(currentMin);
  rangeMin.setAttribute('aria-label', config.label + ' minimum');

  const rangeMax = document.createElement('input');
  rangeMax.type = 'range';
  rangeMax.min = String(minBound);
  rangeMax.max = String(maxBound);
  rangeMax.step = String(config.step);
  rangeMax.value = String(currentMax);
  rangeMax.setAttribute('aria-label', config.label + ' maximum');

  rangeMin.addEventListener('input', () => {
    handleRangeInput(config, 'min', parseFloat(rangeMin.value), rangeMin, rangeMax, values);
  });
  rangeMax.addEventListener('input', () => {
    handleRangeInput(config, 'max', parseFloat(rangeMax.value), rangeMin, rangeMax, values);
  });
  rangeMin.addEventListener('change', applyRangeFilter);
  rangeMax.addEventListener('change', applyRangeFilter);

  wrapper.appendChild(rangeMin);
  wrapper.appendChild(rangeMax);

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.textContent = 'Clear Range';
  clearBtn.addEventListener('click', () => {
    state[config.stateKey] = { min: null, max: null };
    saveState();
    applyFilters();
    updateAllCheckboxCounts();
    updateBadgeText();
    if (tabContents.general) renderTab('general');
  });

  section.appendChild(wrapper);
  section.appendChild(values);
  section.appendChild(clearBtn);
  updateRangeValues(config, values);
  return section;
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

function handleRangeInput(config, which, value, rangeMin, rangeMax, valuesElement) {
  const range = state[config.stateKey];
  const defaultMin = state[config.minKey];
  const defaultMax = state[config.maxKey];
  const otherValue = which === 'min'
    ? (range.max !== null ? range.max : defaultMax)
    : (range.min !== null ? range.min : defaultMin);

  value = roundRangeValue(value, config.step, which === 'min' ? 'down' : 'up');
  if (which === 'min') {
    range.min = Math.min(value, otherValue);
    rangeMin.value = String(range.min);
  } else {
    range.max = Math.max(value, otherValue);
    rangeMax.value = String(range.max);
  }
  updateRangeValues(config, valuesElement);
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
  const countEl = panel.querySelector('.cp-tab-count');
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

function copyVisibleList() {
  const lines = [];
  for (const [, entry] of rowData) {
    const target = entry.hideTarget || entry.row;
    if (target && (target.classList.contains(HIDDEN_CLASS) || target.style.display === 'none')) continue;
    const name = entry.data.name;
    if (!name) continue;
    const size = Number.isFinite(entry.data.sizeLength) && Number.isFinite(entry.data.sizeGauge)
      ? entry.data.sizeLength + ' x ' + entry.data.sizeGauge
      : '';
    lines.push(name + '\t' + size);
  }
  if (lines.length) copyTextToClipboard(lines.join('\n'));
}

const IS_SAFARI_LIKE = (() => {
  const ua = navigator.userAgent || '';
  return /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR/i.test(ua);
})();

function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => fallbackCopyText(text));
      return;
    }
  } catch (_) { /* fall through to the selection fallback */ }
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
  } catch (_) { /* nothing else to try; the caller never depends on this */ }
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
  const btn = panel ? panel.querySelector('#cp-details-btn') : null;
  if (detailsExpanded) {
    if (detailsTimer !== null) { clearTimeout(detailsTimer); detailsTimer = null; }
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
      const label = labelEl ? labelEl.textContent.replace(/\s+/g, ' ').trim().replace(/:$/, '') : '';
      const text = labelEl
        ? field.textContent.slice(field.textContent.indexOf(labelEl.textContent) + labelEl.textContent.length)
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

  const descriptionNode = target.querySelector('.information-show-details-box .description')
    || target.querySelector('.description');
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
    const anchor = target.querySelector('.information-data')
      || target.querySelector('.card-body')
      || target;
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
  const row = e.target.closest('tr.deals-card, article.card[data-product-id], article.card[data-member-price-sku]');
  if (!row) return;
  const entry = rowData.get(row);
  if (!entry) return;

  e.preventDefault();
  openMenu({
    kind: 'sku',
    sku: skuOf(entry) || null,
    brand: brandOf(entry),
    name: entry.data.name,
    productId: entry.data.productId,
    entry,
  }, e.clientX, e.clientY);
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

function openMenu(target, x, y) {
  contextTarget = target;
  const menu = ensureContextMenu();
  menu.innerHTML = '';

  if (target.kind === 'sku') {
    const heading = document.createElement('div');
    heading.className = 'cp-context-heading';
    heading.textContent = 'Purge this SKU';
    menu.appendChild(heading);

    const nameLine = document.createElement('div');
    nameLine.className = 'cp-context-sku';
    nameLine.textContent = target.name || '(unnamed product)';
    menu.appendChild(nameLine);

    const skuLine = document.createElement('div');
    skuLine.className = 'cp-context-sku';
    skuLine.textContent = target.sku ? 'SKU ' + target.sku : 'SKU not known yet';
    menu.appendChild(skuLine);

    // Measuring is a separate, explicit action. It writes to the cart and then
    // removes its own line, so it must never happen on a stray right-click.
    if (canMeasureEntry(target.entry)) {
      const measure = document.createElement('div');
      measure.className = 'cp-context-item';
      measure.textContent = '\u{1F4B0} Measure cart price @ ' + state.cartQty;
      measure.addEventListener('click', () => {
        const entry = target.entry;
        closeMenu();
        state.priceMode = 'cart';
        saveState();
        renderPriceBar();
        probePriceFor(entry).then(result => {
          if (result) {
            showCartPrice(entry, result);
          } else if (panel) {
            const status = panel.querySelector('#cp-price-status');
            if (status) status.textContent = priceProbe.message || 'Measurement failed';
          }
        });
      });
      menu.appendChild(measure);
    }

    if (target.sku) {
      const purgeKey = normalizeSku(target.sku);
      const already = state.purgedSkus.indexOf(purgeKey) !== -1;
      const purge = document.createElement('div');
      purge.className = 'cp-context-item cp-context-danger';
      purge.textContent = already ? 'Restore this SKU' : '\u{1F6AB} Hide this SKU always';
      purge.addEventListener('click', () => {
        const sku = target.sku;
        const displayName = target.name;
        closeMenu();
        if (already) restoreSku(purgeKey);
        else purgeSku(sku, displayName);
      });
      menu.appendChild(purge);
    } else {
      // No SKU means no exact identity. Purging by name would hide siblings the
      // user did not point at, so this state offers the brand instead.
      const unknown = document.createElement('div');
      unknown.className = 'cp-context-item cp-context-disabled';
      unknown.textContent = 'SKU not known yet — will resolve after the index loads';
      menu.appendChild(unknown);

      if (target.brand && target.brand !== 'Unknown') {
        const byBrand = document.createElement('div');
        byBrand.className = 'cp-context-item cp-context-danger';
        byBrand.textContent = '\u{1F6AB} Hide ' + target.brand + ' instead';
        byBrand.addEventListener('click', () => {
          closeMenu();
          purgeBrand(target.brand);
        });
        menu.appendChild(byBrand);
      }
    }
  } else {
    const brand = target.brand;
    const heading = document.createElement('div');
    heading.className = 'cp-context-heading';
    heading.textContent = brand;
    menu.appendChild(heading);

    if (canMeasureEntry(target.entry)) {
      const measure = document.createElement('div');
      measure.className = 'cp-context-item';
      measure.textContent = '\u{1F4B0} Measure cart price @ ' + state.cartQty;
      measure.addEventListener('click', () => {
        const entry = target.entry;
        closeMenu();
        state.priceMode = 'cart';
        saveState();
        renderPriceBar();
        probePriceFor(entry).then(result => {
          if (result) showCartPrice(entry, result);
          else if (panel) {
            const status = panel.querySelector('#cp-price-status');
            if (status) status.textContent = priceProbe.message || 'Measurement failed';
          }
        });
      });
      menu.appendChild(measure);
    }

    const focus = document.createElement('div');
    focus.className = 'cp-context-item';
    focus.textContent = '\u{1F50D} Focus';
    focus.addEventListener('click', () => {
      closeMenu();
      startPreview(brand);
    });

    const purge = document.createElement('div');
    purge.className = 'cp-context-item cp-context-danger';
    purge.textContent = isBrandPurged(brand) ? '\u21A9 Un-hide' : '\u{1F6AB} Hide Brand';
    purge.addEventListener('click', () => {
      closeMenu();
      if (isBrandPurged(brand)) restoreBrand(brand);
      else purgeBrand(brand);
    });

    menu.appendChild(focus);
    menu.appendChild(purge);
  }

  menu.style.visibility = 'hidden';
  menu.style.display = 'block';
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.max(0, Math.min(x, window.innerWidth - rect.width - 4)) + 'px';
  menu.style.top = Math.max(0, Math.min(y, window.innerHeight - rect.height - 4)) + 'px';
  menu.style.visibility = '';
}

function closeMenu() {
  contextTarget = null;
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
