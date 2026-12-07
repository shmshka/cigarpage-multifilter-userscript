// Bootstrap and lifecycle.
//
// Order: detect the layout, build the panel from whatever rows exist, then load
// the two supporting datasets in the background. The panel is usable before
// either dataset lands: deal pages already publish brand and SKU, and a category
// card resolves to an explicit "Unknown" until the index arrives.

function readBrandCache() {
  try {
    const raw = localStorage.getItem(BRAND_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.entries)) return null;
    if (Date.now() - Number(parsed.at || 0) > BRAND_CACHE_TTL_MS) return null;
    return parsed.entries;
  } catch (_) {
    return null;
  }
}

function writeBrandCache(entries) {
  try {
    localStorage.setItem(BRAND_CACHE_KEY, JSON.stringify({ at: Date.now(), entries }));
  } catch (_) {
    /* cache is best effort; the directory refetches next visit */
  }
}

// The storefront's brand directory. Reading the rendered links is more reliable
// than guessing slugs, and it is the only source that publishes every brand the
// site recognises.
async function loadBrandDirectory() {
  const cached = readBrandCache();
  if (cached) {
    brandIndex = createBrandIndex(cached);
    refreshResolvedBrands();
    return brandIndex;
  }

  try {
    const response = await fetch('/brands.html', { credentials: 'omit', cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const entries = [];
    for (const anchor of doc.querySelectorAll('a[href]')) {
      const match = String(anchor.getAttribute('href')).match(/\/brands\/([a-z0-9-]+)\/?$/);
      if (!match) continue;
      const name = String(anchor.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!name) continue;
      if (entries.some(entry => entry.slug === match[1])) continue;
      entries.push({ name, slug: match[1] });
    }
    if (!entries.length) throw new Error('directory returned no brands');
    writeBrandCache(entries);
    brandIndex = createBrandIndex(entries);
    refreshResolvedBrands();
    return brandIndex;
  } catch (err) {
    // A missing directory must not disable the panel: the site's own brand
    // strings still resolve, only without canonical spelling.
    if (!brandIndex) brandIndex = createBrandIndex([]);
    console.log(
      '[CigarPage Filter] brand directory unavailable:',
      err && err.message ? err.message : err
    );
    return brandIndex;
  }
}

function readIndexCache() {
  try {
    const raw = sessionStorage.getItem(INDEX_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.hits)) return null;
    if (Date.now() - Number(parsed.at || 0) > INDEX_CACHE_TTL_MS) return null;
    return parsed.hits;
  } catch (_) {
    return null;
  }
}

function writeIndexCache(hits) {
  try {
    sessionStorage.setItem(INDEX_CACHE_KEY, JSON.stringify({ at: Date.now(), hits }));
  } catch (_) {
    /* quota is small for this; a miss only costs one refetch */
  }
}

// Category listings cannot filter or purge without brand and SKU, so the index
// is what makes the panel useful there. Deal pages are already complete and do
// not wait for it.
async function loadEnrichmentIndex() {
  enrichment = createEnrichmentIndex();

  const cached = readIndexCache();
  if (cached) {
    const cachedHits = cached.map(expandCompactIndexProduct).filter(Boolean);
    for (const hit of cachedHits) enrichment.addHit(hit);
    // The cache states how much it holds. Without this the index reports an
    // expected count of 0, so a complete cache reads as a shortfall everywhere
    // that compares size to expected.
    enrichment.markStarted(cachedHits.length);
    enrichment.markComplete();
    refreshResolvedBrands();
    return enrichment;
  }

  const hits = [];
  try {
    const summary = await loadCatalogue(enrichment, {
      pauseMs: 120,
      onProgress: (fetched, total) => {
        if (!panel) return;
        const status = panel.querySelector('#cp-price-status');
        // Only while nothing else is reporting: a measurement in flight owns it.
        if (status && priceProbe.status === 'idle' && brandPriceProbe.status === 'idle') {
          status.style.display = '';
          status.textContent = 'Indexing catalog ' + fetched + '/' + total + '…';
        }
      },
      onHit: hit => {
        // Only the compact shape goes to the cache: the parsed hit is ~4 KB and
        // the catalogue does not fit in sessionStorage at that size.
        const cachedHit = compactIndexProduct(hit);
        if (cachedHit) hits.push(cachedHit);
      },
    });
    if (summary.complete) writeIndexCache(hits);
    else
      console.log(
        '[CigarPage Filter] catalog index incomplete:',
        summary.fetched + '/' + summary.expected
      );
  } catch (err) {
    console.log(
      '[CigarPage Filter] catalog index unavailable:',
      err && err.message ? err.message : err
    );
  }

  // Indexing is progress, not a result: it must not outlive the work it describes.
  if (panel && priceProbe.status === 'idle' && brandPriceProbe.status === 'idle') {
    const status = panel.querySelector('#cp-price-status');
    if (status) {
      status.textContent = '';
      status.style.display = 'none';
    }
  }

  refreshResolvedBrands();
  return enrichment;
}

// --- lifecycle --------------------------------------------------------------

function onNewRows() {
  const hadPanel = panel !== null;
  // Scanning and the observer own the DOM; the loader only appends.
  scanRows();
  if (!hadPanel) {
    bootstrapPanel();
    return;
  }
  refreshSorting();
  renderAllTabs();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
  applyDecodedPrices();
  if (detailsExpanded) injectAllDetails();
  maybeRefillListing();
}

function waitForRows(maxAttempts, interval, callback) {
  let attempts = 0;
  const check = () => {
    // Detection is retried with the rows. A deal page whose grid hydrates after
    // this script runs has no adapter yet, and nothing else ever assigns one, so
    // waiting without re-detecting could only ever time out.
    if (!adapter) adapter = detectPage();
    if (adapter && adapter.rows().length > 0) {
      callback(true);
    } else if (attempts < maxAttempts) {
      attempts++;
      setTimeout(check, interval);
    } else {
      callback(false);
    }
  };
  check();
}

function bootstrapPanel() {
  if (panel) return;
  if (!scanRows()) return;
  buildPanel();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
  // The panel marks its own registration as exempt so a future blocked event type
  // cannot silently break it.
  window.addEventListener('resize', () => refreshSorting(), { __cpListener: true });
}

// Fill the listing in the background without moving the page.
//
// Replaces scrolling entirely: the old approach drove a scroll listener, which
// the user could see. Each layout now has a fetch path, so the viewport never
// moves and the panel keeps working while pages arrive.
async function autoLoadAll() {
  if (!adapter) return null;

  let summary;
  try {
    // No page cap is passed: the walk is bounded by the deals feed's product
    // count (or an empty page), because a fixed ceiling would silently truncate
    // a large sale. A 508-product page is 43 pages.
    summary = await loadWholeListing({});
  } catch (err) {
    console.log('[CigarPage Filter] listing load failed:', err && err.message ? err.message : err);
    return null;
  }

  // Published for the e2e suite: a completeness test needs to know how the walk
  // ended, not only how many rows it produced. Rows alone cannot distinguish a
  // complete listing from a truncated one hidden by the feed backfill.
  lastListingFill = Object.assign({ layout: adapter.layout }, summary);
  // A test cannot read a closure variable, so the fill report is exposed. It holds
  // no product data: layout, counts and how the walk ended.
  try {
    window.__cpListingFill = lastListingFill;
  } catch (_) {
    /* frozen window */
  }

  if (!summary.added) {
    if (summary.skipped) console.log('[CigarPage Filter] listing load skipped:', summary.skipped);
    return summary;
  }

  scanRows();
  if (!panel) return summary;
  refreshSorting();
  renderAllTabs();
  applyFilters();
  updateAllCheckboxCounts();
  updateBadgeText();
  if (detailsExpanded) injectAllDetails();
  const expected = adapter.layout === 'category' ? null : adapter.expectedCount(dealGroup);
  if (expected != null && rowData.size < expected) {
    console.log('[CigarPage Filter] partial listing:', rowData.size + '/' + expected + ' rows');
  }
  return summary;
}

// A theme re-render replaces the listing container, which removes every row the
// panel appended. The fill is otherwise one-shot, leaving one page of a long
// listing with no way to get the rest. Re-run only when a completed fill's rows
// are missing, and never while a fill is already running.
//
// The one-row tolerance matters: a price/stock re-render that replaces a single
// row must not trigger a full re-walk.
function shouldRefillListing(currentRows, report, isBusy) {
  if (isBusy || !report || report.skipped) return false;
  if (!Number.isFinite(report.rows) || report.rows <= 0) return false;
  if (report.complete !== true) return false;
  return currentRows + 1 < report.rows;
}

let refillTimer = null;

function maybeRefillListing() {
  if (refillTimer !== null || !adapter) return;
  if (!shouldRefillListing(adapter.rows().length, lastListingFill, listingLoad !== null)) return;
  // Let the theme finish its own render before paying for a walk.
  refillTimer = setTimeout(() => {
    refillTimer = null;
    if (!adapter || listingLoad) return;
    if (!shouldRefillListing(adapter.rows().length, lastListingFill, false)) return;
    refillListing();
  }, 750);
}

async function refillListing() {
  if (listingLoad) return;
  listingLoad = autoLoadAll();
  try {
    await listingLoad;
  } finally {
    listingLoad = null;
  }
}

// Whether the fill may replace the site's own pager with the network block.
//
// A skipped fill means the panel never fetched the listing: arming the block then
// strands the page at whatever it already rendered, with no way to load the rest.
// A failed fill returns null from autoLoadAll for the same reason.
function shouldDisableSitePaging(summary, layout) {
  if (layout !== 'category' || !summary || summary.skipped) return false;
  // The API must have answered this page's query with rows: a zero-row "success"
  // is the signature of a mismatched query, and arming there would strand the
  // listing at whatever the storefront already rendered.
  return summary.complete === true && Number(summary.received) > 0;
}

async function startSession() {
  brandIndex = createBrandIndex([]);
  scanRows();

  if (adapter.rows().length > 0) bootstrapPanel();

  // Deal pages publish their own group metadata; category pages do not.
  if (adapter.layout !== 'category') {
    try {
      const groups = await readDealGroups();
      dealGroup = currentDealGroup(groups);
    } catch (err) {
      console.log(
        '[CigarPage Filter] deal feed unavailable:',
        err && err.message ? err.message : err
      );
    }
  }

  // The observer owns new rows for the life of the page: it is the only thing
  // that adopts rows the storefront appends, so its handle is intentionally kept
  // for the page's lifetime rather than stored and never read.
  observeNewRows(adapter, row => rowData.has(row), onNewRows);

  waitForRows(120, 250, found => {
    if (!found) {
      console.log('[CigarPage Filter] Waiting for rows.');
      return;
    }
    bootstrapPanel();
  });

  await loadBrandDirectory();
  refreshResolvedBrands();
  if (panel) {
    renderAllTabs();
    applyFilters();
    updateAllCheckboxCounts();
    updateBadgeText();
  }

  // The catalog index is loaded before the fill on deal pages: filling can add
  // products the pages never render, and those rows are labelled from the index.
  if (adapter.layout !== 'category') {
    await loadEnrichmentIndex();
    if (panel) {
      renderAllTabs();
      applyFilters();
      updateAllCheckboxCounts();
      updateBadgeText();
      applyDecodedPrices();
    }
  }

  // Fill the listing. On a category page this runs before enrichment, because
  // the index is only consulted for rows that actually exist.
  let fillSummary = null;
  listingLoad = autoLoadAll();
  try {
    fillSummary = await listingLoad;
  } finally {
    listingLoad = null;
  }

  if (adapter.layout === 'category') {
    await loadEnrichmentIndex();
    // The index uses the same paginated search endpoint as the site's loader, so
    // the scroll-load block is armed only after it has finished — and only when
    // the fill itself actually ran.
    if (shouldDisableSitePaging(fillSummary, adapter.layout)) disableSiteInfiniteScroll();
  }
  if (panel) {
    // A SKU purged in an earlier version has no stored display name. Now that the
    // rows are enriched, recover one so the panel does not list a raw SKU.
    backfillPurgedSkuNames();
    renderAllTabs();
    applyFilters();
    updateAllCheckboxCounts();
    updateBadgeText();
    applyDecodedPrices();
  }
}

let sessionStarted = false;

async function init() {
  if (sessionStarted) return;
  sessionStarted = true;
  injectStyles();

  adapter = detectPage();
  if (!adapter) {
    // Not terminal: a deal page whose rows hydrate late is picked up by the
    // retry, which re-detects before giving up.
    waitForRows(40, 250, found => {
      if (!found) {
        console.log('[CigarPage Filter] No product rows on this page.');
        return;
      }
      startSession().catch(err =>
        console.log('[CigarPage Filter] startup failed:', err && err.message ? err.message : err)
      );
    });
    return;
  }

  await startSession();
}

// @noframes covers compliant managers; guard the rest so the panel and the
// observer never attach inside a subframe. Reading window.top throws in a
// cross-origin subframe, so bail there too.
try {
  if (window.top !== window) {
    // Not the top document: do nothing.
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
} catch (_) {
  /* cross-origin subframe: nothing to do */
}
