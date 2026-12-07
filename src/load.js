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

function installNetworkBlock() {
  if (networkBlockInstalled) return;
  networkBlockInstalled = true;

  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch;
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
    w.__cpScrollBlocked = { removed: 0 };

    for (const proto of [
      w.EventTarget && w.EventTarget.prototype,
      w.Window && w.Window.prototype,
    ].filter(Boolean)) {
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
      const scoped =
        !!searchParams.query ||
        searchParams.filters.some(
          filter => !filter.background && filter.field !== 'ss_exclude_hidden'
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
