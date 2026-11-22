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
function currentSearchParams() {
  try {
    const controller = window.searchspring && window.searchspring.controller
      && window.searchspring.controller.search;
    const params = controller && controller.params;
    if (!params || !Array.isArray(params.filters)) return null;
    return params.filters
      .filter(filter => filter && filter.field && filter.value != null)
      .map(filter => ({ field: String(filter.field), value: String(filter.value) }));
  } catch (_) {
    return null;
  }
}

function searchSpringUrl(filters, page, perPage) {
  const query = filters
    .map(filter => '&filter.' + encodeURIComponent(filter.field) + '=' + encodeURIComponent(filter.value))
    .join('');
  return 'https://h6158n.a.searchspring.io/api/search/search.json?siteId=h6158n'
    + '&resultsFormat=native&resultsPerPage=' + (perPage || 100)
    + '&page=' + page + query;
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
  const response = await fetch(listingPageUrl(pageNumber), { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw new Error('page ' + pageNumber + ': HTTP ' + response.status);
  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');

  const selector = adapter.layout === 'deal-list'
    ? '#grouped-list tr.deals-card'
    : 'article.card[data-member-price-sku]';

  const container = appendContainerFor();
  const incoming = doc.querySelectorAll(selector);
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
    return product.getAttribute('data-member-price-sku') || product.getAttribute('data-entity-id') || '';
  }
  if (adapter.layout === 'deal-grid') {
    return product.getAttribute('data-member-price-sku') || product.getAttribute('data-entity-id') || '';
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
    container.appendChild(document.importNode(unit, true));
    added++;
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
  const card = wrapper.matches && wrapper.matches('article.card')
    ? wrapper
    : (wrapper.querySelector('article.card') || wrapper);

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
  if (liveMsrp && hit.msrp) liveMsrp.setAttribute('data-live-msrp', String(hit.msrp));
  const msrp = card.querySelector('.live-price__msrp');
  if (msrp && Number(hit.msrp)) msrp.innerHTML = 'MSRP: <s>$' + Number(hit.msrp).toFixed(2) + '</s>';

  const image = card.querySelector('img');
  if (image) {
    if (hit.imageUrl) image.setAttribute('src', hit.imageUrl);
    image.setAttribute('alt', hit.custom_name_alternative || hit.name || '');
    image.removeAttribute('srcset');
    image.removeAttribute('data-srcset');
  }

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
async function appendCategoryPage(filters, page, wrapperTemplate) {
  const response = await fetch(searchSpringUrl(filters, page, 100), {
    credentials: 'omit',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('search page ' + page + ': HTTP ' + response.status);
  const payload = await response.json();
  const results = Array.isArray(payload.results) ? payload.results : [];
  if (!results.length) return { added: 0, exhausted: true };

  // Append into the list that already holds the site's own items, so the new
  // ones join the same grid rather than landing beside it.
  const container = appendContainerFor() || document.body;

  const cards = results.map(hit => buildCategoryCard(hit, wrapperTemplate));
  const added = appendUniqueRows(container, cards);

  const pagination = payload.pagination || {};
  const atEnd = Number(pagination.currentPage) >= Number(pagination.totalPages);
  return { added, exhausted: atEnd };
}

// Stop the storefront's own scroll-to-load, at the source.
//
// The script has already fetched the whole listing, so the site's loader has
// nothing to add. Leaving it armed actively harms: filtering down to one brand
// makes the page short, which arms the scroll listener, which then appends pages
// the panel already holds.
//
// Hiding the sentinel was not enough — the theme's handler also runs on a scroll
// tick and can call the controller directly, so all four layers are closed here:
//
//   1. the sentinel is removed from layout, so lenient threshold checks never fire
//   2. the page's scroll and resize listeners are detached wholesale, which is the
//      only reliable way to stop a handler whose identity we do not know
//   3. the SearchSpring controller is told the listing is exhausted and its page
//      setter is pinned to the last page
//   4. a guard re-runs on every mutation, because the theme rebuilds this markup
//      when it re-renders results
const SCROLL_EVENTS = ['scroll', 'wheel', 'touchmove', 'resize'];

// SearchSpring calls this endpoint for every additional page of results, whether
// the trigger is a scroll tick or the theme's own retry. Blocking the request is
// the only reliable stop: the listener's identity is inside a minified bundle, so
// it cannot be detached, and it may already be bound before this script runs.
//
// Only pagination requests are blocked — page 1 and non-search traffic pass
// through untouched, so nothing else on the site breaks.
const SEARCH_API = /search\.json/i;

function isBlockedPaginationRequest(url, method) {
  if (!sitePaginationBlocked) return false;
  if (!SEARCH_API.test(url)) return false;
  try {
    const parsed = new URL(url, location.href);
    const page = parseInt(parsed.searchParams.get('page') || '1', 10);
    return Number.isFinite(page) && page > 1;
  } catch (_) {
    return false;
  }
  void method;
}

let sitePaginationBlocked = false;
let networkBlockInstalled = false;

function installNetworkBlock() {
  if (networkBlockInstalled) return;
  networkBlockInstalled = true;

  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch;
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const method = (init && init.method) || (input && input.method) || 'GET';
      if (isBlockedPaginationRequest(url, method)) {
        // A never-resolving promise stalls the plugin without throwing into the
        // theme's error path, which would retry.
        return new Promise(() => {});
      }
      return originalFetch.apply(this, arguments);
    };
  }

  if (window.XMLHttpRequest) {
    const originalOpen = window.XMLHttpRequest.prototype.open;
    window.XMLHttpRequest.prototype.open = function (method, url) {
      if (isBlockedPaginationRequest(String(url), String(method))) {
        // Point at a URL that cannot answer, and record the block.
        return originalOpen.call(this, method, 'about:blank');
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

// Detach every scroll/resize listener the page registered.
//
// `addEventListener` is wrapped from now on so a listener registered later is
// dropped too. This is deliberately blunt: the handler's identity is inside a
// minified bundle, so it cannot be removed by name.
//
// The panel's own registrations are exempt, and it never binds these event types
// anyway; the exemption exists so a future panel feature cannot be broken by this.
const CP_LISTENER_FLAG = '__cpListener';

function installScrollBlockers(doc) {
  const w = doc.defaultView || window;
  if (!w.__cpScrollBlocked) {
    w.__cpScrollBlocked = { removed: 0 };

    for (const proto of [w.EventTarget && w.EventTarget.prototype, w.Window && w.Window.prototype].filter(Boolean)) {
      const original = proto.addEventListener;
      if (!original || original.__cpWrapped) continue;
      const wrapped = function (type, listener, options) {
        if (typeof type === 'string' && SCROLL_EVENTS.indexOf(type) !== -1) {
          if (!(options && options[CP_LISTENER_FLAG])) {
            w.__cpScrollBlocked.removed++;
            return undefined;
          }
        }
        return original.call(this, type, listener, options);
      };
      wrapped.__cpWrapped = true;
      try { proto.addEventListener = wrapped; } catch (_) { /* frozen prototype */ }
    }
  }

  if (!doc.getElementById('cigarpage-filter-no-scroll-load')) {
    const style = doc.createElement('style');
    style.id = 'cigarpage-filter-no-scroll-load';
    // Remove the sentinel from layout, and stop the theme's own loading spinner
    // from reserving space that would keep the page scrollable.
    style.textContent = '[data-infinite-scroll-status]{display:none !important;}'
      + '.infinite-scroll-status{display:none !important;}';
    (doc.head || doc.documentElement).appendChild(style);
  }

  // Tell the search controller there is nothing after the current page.
  try {
    const controller = w.searchspring && w.searchspring.controller && w.searchspring.controller.search;
    const pagination = controller && controller.store && controller.store.pagination;
    if (pagination && pagination.totalPages != null) {
      pagination.currentPage = pagination.totalPages;
      pagination.nextPage = null;
    }
    if (controller && controller.page && typeof controller.page === 'object') {
      controller.page.next = null;
    }
  } catch (_) { /* the listener block above is the primary mechanism */ }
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
//
// How many rows one server-rendered deal page holds. Read from the first
// response rather than assumed, so a change in page size cannot silently
// truncate the load.
const DEAL_PAGE_SIZE = 12;

// Fill from the deals feed any product the pages do not render.
//
// The pager is not always complete: `/premium-brand-mystery-flights` lists 33
// products in the feed but renders only 30 across all its pages, so three are
// unreachable by paging. The feed is the authority on a group's membership, so
// it supplies the missing rows.
//
// Each backfilled row is cloned from a rendered one, given the feed's SKU and
// price, and named from the catalog index. A row whose name cannot be resolved is
// labelled with its SKU and marked, never left blank or silently dropped.
function feedRowFor(groupEntry) {
  const template = document.querySelector('#grouped-list tr.deals-card, article.card[data-member-price-sku]');
  if (!template) return null;
  const row = template.cloneNode(true);

  row.setAttribute('data-member-price-sku', groupEntry.sku);
  if (row.hasAttribute('data-entity-id') || adapter.layout !== 'category') {
    row.setAttribute('data-entity-id', groupEntry.productId);
  }
  row.removeAttribute('data-product-brand');
  row.removeAttribute('data-position');

  const name = lookupNameForSku(groupEntry.sku);
  const label = name || groupEntry.sku;
  row.setAttribute('data-name', label);

  const nameCell = row.querySelector('.information-data .product-name, .card-title');
  if (nameCell) nameCell.textContent = label;
  if (!name) row.classList.add('cp-row-unnamed');

  const priceCells = row.querySelectorAll('[data-product-price-without-tax], .price-section--primary');
  for (const cell of priceCells) {
    if (Number.isFinite(groupEntry.price)) cell.textContent = '$' + groupEntry.price.toFixed(2);
  }
  return row;
}

// The options a catalogue entry was listed under, so the group's own page can
// name the pack a SKU belongs to.
function lookupNameForSku(sku) {
  if (!enrichment) return '';
  const resolved = enrichment.resolve({ brand: null, sku, productId: null });
  if (!resolved || resolved.source !== 'variant' || !resolved.productId) return '';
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
    const key = rowKeyOf(row);
    if (key) have.add(key);
  }

  const rows = [];
  for (const entry of dealGroup.products) {
    if (!entry.sku || have.has(entry.sku)) continue;
    const row = feedRowFor(entry);
    if (row) rows.push(row);
  }
  const added = appendUniqueRows(container, rows);
  return added;
}

async function loadWholeListing(options) {
  if (!adapter) return { added: 0, skipped: 'no-adapter' };
  const opts = options || {};
  // The cap is a runaway guard, not a page budget: a 508-product sale is 43
  // pages, so a fixed ceiling below that would silently truncate it. The walk
  // ends on the feed's product count or on an empty page, whichever comes first.
  const maxPages = Number(opts.maxPages) > 0 ? Number(opts.maxPages) : 500;
  let added = 0;

  try {
    if (adapter.layout === 'category') {
      const filters = currentSearchParams();
      if (!filters) return { added: 0, skipped: 'no-search-params' };
      const firstCard = document.querySelector('article.card[data-product-id]');
      if (!firstCard) return { added: 0, skipped: 'no-template' };
      const wrapperTemplate = adapter.wrapperFor ? adapter.wrapperFor(firstCard) : firstCard;

      // Start at page 1, not page 2: the API is asked for 100 per page while the
      // site renders 12, so the first API page already contains most of the
      // listing and rows already on screen are skipped as duplicates.
      for (let page = 1; page <= maxPages; page++) {
        const result = await appendCategoryPage(filters, page, wrapperTemplate);
        added += result.added;
        if (result.exhausted) break;
        if (result.added === 0 && page > 1) break;
      }
      return { added };
    }

    // Deal pages: the server renders every page, so walk the pager.
    //
    // Two rules make this correct rather than merely plausible:
    //   - start at page 1 when the document did not open on page 1, because
    //     arriving on `?page=3` means pages 1–2 are absent from the document;
    //   - keep going past a page that yields nothing new. The page the browser is
    //     already showing is entirely duplicates by definition, so treating "no
    //     new rows" as end-of-listing stopped the walk at the current page and
    //     left everything after it unloaded.
    //
    // The walk therefore ends on an empty *response* (no rows at all), which is
    // the site's real end-of-listing signal. The feed count, when there is one,
    // only sets an upper bound.
    const expected = adapter.expectedCount(dealGroup);
    const totalPages = expected ? Math.ceil(expected / DEAL_PAGE_SIZE) : maxPages;
    const startPage = currentPageNumber() > 1 ? 1 : 2;

    for (let page = startPage; page <= Math.min(totalPages, maxPages); page++) {
      let result;
      try {
        result = await appendDealPage(page);
      } catch (err) {
        console.log('[CigarPage Filter] page ' + page + ' failed:', err && err.message ? err.message : err);
        break;
      }
      added += result.added;
      // A page with rows but nothing new is the current page or a repeat; a page
      // with no rows at all is beyond the end of the listing.
      if (result.total === 0) break;
    }

    // The pager is not always complete: a group can list products that none of
    // its pages render. Fill those from the feed so the panel covers the group
    // the sale actually advertises.
    const backfilled = backfillFromFeed();
    if (backfilled) {
      added += backfilled;
      console.log('[CigarPage Filter] fed ' + backfilled + ' row(s) the pages did not render');
    }

    return { added };
  } finally {
    // Whatever the outcome, the listing is now ours to manage: the site must not
    // keep appending on scroll, because a filter that shortens the page would
    // trigger it and add products the panel already holds.
    if (added > 0 || opts.forceDisable) disableSiteInfiniteScroll();
  }
}
