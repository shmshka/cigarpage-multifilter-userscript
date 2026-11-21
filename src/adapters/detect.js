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
// The callback fires only for genuinely new rows. Re-appending a tracked row
// during sorting also appears as an addition, and treating that as "new" is the
// infinite sort loop the previous version had to work around.
function observeNewRows(adapter, isTracked, onNewRows) {
  let scheduled = null;
  const schedule = () => {
    if (scheduled !== null) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      const fresh = adapter.rows().filter(row => !isTracked(row));
      if (fresh.length) onNewRows(fresh);
    }, 120);
  };

  const observer = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (adapter.rows().indexOf(node) !== -1) { schedule(); return; }
        if (node.querySelector && node.querySelector('tr.deals-card, article.card')) { schedule(); return; }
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
