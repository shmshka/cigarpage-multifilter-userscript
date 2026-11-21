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
  const container = adapter.layout === 'deal-list'
    ? document.querySelector('#grouped-list')
    : (document.querySelector('.productGrid, .ss__results, #product-listing-container, .page-content') || document.body);
  if (!container) return 0;

  const incoming = doc.querySelectorAll(selector);
  return appendUniqueRows(container, incoming);
}

function rowKeyOf(node) {
  if (adapter.layout === 'deal-list') {
    return node.getAttribute('data-member-price-sku') || node.getAttribute('data-entity-id') || '';
  }
  if (adapter.layout === 'deal-grid') {
    return node.getAttribute('data-member-price-sku') || node.getAttribute('data-entity-id') || '';
  }
  return node.getAttribute('data-product-id') || '';
}

function appendUniqueRows(container, nodes) {
  const seen = new Set();
  for (const existing of adapter.rows()) {
    const key = rowKeyOf(existing);
    if (key) seen.add(key);
  }

  let added = 0;
  for (const node of nodes) {
    const key = rowKeyOf(node);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    container.appendChild(document.importNode(node, true));
    added++;
  }
  return added;
}

// Category pages: build the same markup the site renders from the API payload.
//
// The card shape is taken from one already on the page, so the clone carries the
// site's own classes and the panel's parser sees exactly what it expects. Only
// the fields the parser reads are rewritten.
function buildCategoryCard(hit, template) {
  const card = template.cloneNode(true);
  card.setAttribute('data-product-id', String(hit.uid));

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
  return card;
}

async function appendCategoryPage(filters, page, template) {
  const response = await fetch(searchSpringUrl(filters, page, 100), {
    credentials: 'omit',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('search page ' + page + ': HTTP ' + response.status);
  const payload = await response.json();
  const results = Array.isArray(payload.results) ? payload.results : [];
  if (!results.length) return { added: 0, exhausted: true };

  const container = (document.querySelector('.productGrid, .ss__results, #product-listing-container, .page-content') || document.body);
  const cards = results.map(hit => buildCategoryCard(hit, template));
  const added = appendUniqueRows(container, cards);

  const pagination = payload.pagination || {};
  const atEnd = Number(pagination.currentPage) >= Number(pagination.totalPages);
  return { added, exhausted: atEnd };
}

// Fill a listing to its end, without touching the scroll position.
async function loadWholeListing(options) {
  if (!adapter) return { added: 0, skipped: 'no-adapter' };
  const opts = options || {};
  const maxPages = Number(opts.maxPages) > 0 ? Number(opts.maxPages) : 40;
  let added = 0;

  if (adapter.layout === 'category') {
    const filters = currentSearchParams();
    if (!filters) return { added: 0, skipped: 'no-search-params' };
    const template = document.querySelector('article.card[data-product-id]');
    if (!template) return { added: 0, skipped: 'no-template' };

    // Start at page 1, not page 2: the API is asked for 100 per page while the
    // site renders 12, so the first API page already contains most of the
    // listing and the rows already on screen are simply skipped as duplicates.
    for (let page = 1; page <= maxPages; page++) {
      const result = await appendCategoryPage(filters, page, template);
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
}
