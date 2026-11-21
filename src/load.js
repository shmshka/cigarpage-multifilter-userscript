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

// Fetch one additional page of a deal listing and append the rows that are not
// already present. Returns how many were added.
async function appendDealPage(pageNumber) {
  const url = new URL(location.href);
  url.searchParams.set('page', String(pageNumber));
  url.hash = '';

  const response = await fetch(url.toString(), { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw new Error('page ' + pageNumber + ': HTTP ' + response.status);
  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');

  const selector = adapter.layout === 'deal-list'
    ? '#grouped-list tr.deals-card'
    : 'article.card[data-member-price-sku]';

  const container = appendContainerFor();
  if (!container) return 0;

  const incoming = doc.querySelectorAll(selector);
  return appendUniqueRows(container, incoming);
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

// Stop the storefront's own scroll-to-load.
//
// The script has already fetched the whole listing, so the site's loader has
// nothing left to add — and it actively harms: filtering down to one brand makes
// the page short, which fires its scroll listener, which then appends pages the
// panel already holds. The result reads as duplicates and rows that ignore the
// active filter.
//
// The trigger is the `[data-infinite-scroll-status]` sentinel. Hiding it with a
// stylesheet, rather than removing the node, keeps it disabled across the site's
// own re-renders.
let siteScrollLoadingDisabled = false;

function disableSiteInfiniteScroll() {
  if (siteScrollLoadingDisabled) return true;
  siteScrollLoadingDisabled = true;

  if (!document.getElementById('cigarpage-filter-no-scroll-load')) {
    const style = document.createElement('style');
    style.id = 'cigarpage-filter-no-scroll-load';
    style.textContent = '[data-infinite-scroll-status]{display:none !important;}';
    (document.head || document.documentElement).appendChild(style);
  }

  // Belt and braces: tell the search controller the listing is exhausted, so a
  // paginate call that does not depend on the sentinel is a no-op too.
  try {
    const controller = window.searchspring && window.searchspring.controller
      && window.searchspring.controller.search;
    const pagination = controller && controller.store && controller.store.pagination;
    if (pagination && pagination.totalPages != null) {
      pagination.currentPage = pagination.totalPages;
      pagination.nextPage = null;
    }
  } catch (_) { /* the stylesheet above is the primary mechanism */ }

  return true;
}
// Fill a listing to its end, without touching the scroll position, then leave
// the storefront's own scroll loader switched off.
async function loadWholeListing(options) {
  if (!adapter) return { added: 0, skipped: 'no-adapter' };
  const opts = options || {};
  const maxPages = Number(opts.maxPages) > 0 ? Number(opts.maxPages) : 40;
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
    const expected = adapter.expectedCount(dealGroup);
    const perPage = adapter.rows().length || 12;
    const totalPages = expected ? Math.ceil(expected / perPage) : maxPages;

    for (let page = 2; page <= Math.min(totalPages, maxPages); page++) {
      let count = 0;
      try {
        count = await appendDealPage(page);
      } catch (err) {
        console.log('[CigarPage Filter] page ' + page + ' failed:', err && err.message ? err.message : err);
        break;
      }
      added += count;
      if (count === 0) break;
    }
    return { added };
  } finally {
    // Whatever the outcome, the listing is now ours to manage: the site must not
    // keep appending on scroll, because a filter that shortens the page would
    // trigger it and add products the panel already holds.
    if (added > 0 || opts.forceDisable) disableSiteInfiniteScroll();
  }
}
