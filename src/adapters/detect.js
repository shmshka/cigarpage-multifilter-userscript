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
  if (d.querySelector('article.card[data-product-id]')) return createCategoryAdapter();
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
        const matchesRow = node.matches
          ? node.matches('tr.deals-card, article.card')
          : false;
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
      if (scheduled !== null) { clearTimeout(scheduled); scheduled = null; }
      observer.disconnect();
    },
  };
}

// Scroll until the page stops producing new rows.
//
// Retired as the loading mechanism: driving a scroll listener meant moving the
// viewport, which the user sees. src/load.js fetches each page instead. Kept
// only because the e2e suites use it to fill a page for assertions.
async function scrollUntilComplete(adapter, expectedCount, options) {
  const opts = options || {};
  const maxScrolls = Number(opts.maxScrolls) > 0 ? Number(opts.maxScrolls) : 60;
  const quiet = Number(opts.quietScrolls) > 0 ? Number(opts.quietScrolls) : 2;
  const pause = Number(opts.pauseMs) > 0 ? Number(opts.pauseMs) : 700;
  let lastCount = adapter.rows().length;
  let quietRuns = 0;

  for (let i = 0; i < maxScrolls; i++) {
    if (expectedCount != null && adapter.rows().length >= expectedCount) break;
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise(resolve => setTimeout(resolve, pause));
    const count = adapter.rows().length;
    if (count === lastCount) {
      quietRuns++;
      if (quietRuns >= quiet) break;
    } else {
      quietRuns = 0;
      lastCount = count;
    }
  }

  const total = adapter.rows().length;
  return {
    total,
    expected: expectedCount,
    complete: expectedCount == null ? null : total >= expectedCount,
  };
}
