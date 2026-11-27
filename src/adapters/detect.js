// Layout detection and the shared infinite-scroll machinery.
//
// Detection is by selector, never by URL: CigarPage serves deal pages from
// extensionless paths and category pages from several nested shapes.

// Exactly one adapter matches a page, or none. Deal layouts are tested first
// because a deal-grid card also satisfies the category card's selector shape.
function detectPage(doc) {
  const d = doc || document;
  if (d.querySelector('#grouped-list tr.deals-card')) return createDealListAdapter();
  if (d.querySelector('article.card[data-member-price-sku]')) return createDealGridAdapter();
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

function observeNewRows(adapter, isTracked, onNewRows) {
  let scheduled = null;
  const schedule = () => {
    if (scheduled !== null) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      const fresh = adapter.rows().filter(row => !isTracked(row));
      if (!fresh.length) return;
      // Hand the rows over while still hidden; the caller's filter pass decides
      // which of them should actually show.
      onNewRows(fresh);
    }, 120);
  };

  const observer = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        const matchesRow = node.matches ? node.matches('tr.deals-card, article.card') : false;
        const wrapsRow = node.querySelector
          ? !!node.querySelector('tr.deals-card, article.card')
          : false;
        if (!matchesRow && !wrapsRow) continue;
        // Hide on arrival, then let the debounced pass register and filter.
        for (const row of node.querySelectorAll
          ? node.querySelectorAll('tr.deals-card, article.card')
          : []) {
          hidePendingRow(row);
        }
        if (matchesRow) hidePendingRow(node);
        schedule();
        return;
      }
    }
  });

  observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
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
