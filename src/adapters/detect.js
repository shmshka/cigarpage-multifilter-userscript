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
