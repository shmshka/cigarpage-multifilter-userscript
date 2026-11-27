// Decisions that live inside src/load.js.
//
// Two of these already caused shipped bugs:
//
//   - the loader used to build its page URLs from `location.href`, so opening
//     `?page=3` walked 4, 5, 6 and never fetched pages 1-2. fixes: baseListingUrl.
//   - the site's scroll loader had to be stopped at the network layer, and the
//     predicate has to refuse exactly pagination and nothing else.
//
// Both were verified only by a live run against a rotating sale page. They are
// pure URL and string decisions, so they belong here.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { loadSources } = require('./bundle.cjs');

const EXPOSE = [
  'baseListingUrl',
  'listingPageUrl',
  'currentPageNumber',
  'isBlockedPaginationRequest',
];

async function loader(options) {
  return loadSources(
    Object.assign(
      {
        expose: EXPOSE,
        href: 'https://www.cigarpage.com/some-sale',
        pathname: '/some-sale',
        search: '',
      },
      options || {}
    )
  );
}

// --- page identity ----------------------------------------------------------

test('the page number comes from the URL, and defaults to 1', async () => {
  assert.strictEqual(
    (
      await loader({ href: 'https://www.cigarpage.com/s?page=3', search: '?page=3' })
    ).currentPageNumber(),
    3
  );
  assert.strictEqual(
    (await loader({ href: 'https://www.cigarpage.com/s?p=2', search: '?p=2' })).currentPageNumber(),
    2
  );
  assert.strictEqual(
    (await loader({ href: 'https://www.cigarpage.com/s', search: '' })).currentPageNumber(),
    1
  );
  // A junk pager must not make the walk start at NaN.
  assert.strictEqual(
    (
      await loader({ href: 'https://www.cigarpage.com/s?page=abc', search: '?page=abc' })
    ).currentPageNumber(),
    1
  );
  assert.strictEqual(
    (
      await loader({ href: 'https://www.cigarpage.com/s?page=0', search: '?page=0' })
    ).currentPageNumber(),
    1
  );
});

test('the base URL drops the pager, so a paged start still fetches page 1', async () => {
  // This is the bug that made a `?page=3` arrival incomplete: the walk began at
  // the current page and the earlier pages were never requested.
  const api = await loader({
    href: 'https://www.cigarpage.com/some-sale?page=3',
    search: '?page=3',
  });
  assert.strictEqual(api.baseListingUrl(), 'https://www.cigarpage.com/some-sale');
  assert.strictEqual(api.listingPageUrl(1), 'https://www.cigarpage.com/some-sale?page=1');
  assert.strictEqual(api.listingPageUrl(2), 'https://www.cigarpage.com/some-sale?page=2');
});

test('the base URL drops the legacy pager and the hash, and keeps real query state', async () => {
  const api = await loader({
    href: 'https://www.cigarpage.com/some-sale?p=2&sort=name#reviews',
    search: '?p=2&sort=name',
  });
  const base = api.baseListingUrl();
  assert.strictEqual(base, 'https://www.cigarpage.com/some-sale?sort=name');
  assert.strictEqual(api.listingPageUrl(2), 'https://www.cigarpage.com/some-sale?sort=name&page=2');
});

// --- the network block ------------------------------------------------------
//
// The block exists to stop the storefront's own loader and nothing else. Refusing
// too much breaks the catalog index and unrelated fetches; refusing too little
// lets the theme append pages the panel already holds.

test('nothing is blocked until the block is armed', async () => {
  const api = await loader();
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/some-sale?page=2', 'GET'),
    false
  );
});

test('an armed block refuses the deal pager but not page 1', async () => {
  const api = await loader();
  api.setAdapter({ layout: 'deal-list' });
  api.setSitePaginationBlocked(true);

  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/some-sale?page=2', 'GET'),
    true
  );
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/some-sale?page=1', 'GET'),
    false
  );
  // The URL the page itself was served from is not a pagination request.
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/some-sale', 'GET'),
    false
  );
  // The legacy pager is the same request.
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/some-sale?p=2', 'GET'),
    true
  );
});

test("the panel's own page fetches pass through the block", async () => {
  const api = await loader();
  api.setAdapter({ layout: 'deal-list' });
  api.setSitePaginationBlocked(true);

  // Without this exemption the fill would block itself: the panel fetches the
  // same `?page=N` URLs the block refuses.
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/some-sale?page=2', 'GET', {
      headers: { 'X-CP-Panel': '1' },
    }),
    false
  );
});

test('the block is scoped to the current listing', async () => {
  const api = await loader();
  api.setAdapter({ layout: 'deal-list' });
  api.setSitePaginationBlocked(true);

  // A different path is a different listing; refusing it would break navigation.
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/other-sale?page=2', 'GET'),
    false
  );
  // Another origin is not this storefront's pager.
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://deals.brandshopper.com/pub/deals/2-1?page=2', 'GET'),
    false
  );
  // A trailing slash is the same page.
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/some-sale/?page=2', 'GET'),
    true
  );
});

test('SearchSpring search.json is blocked on every layout', async () => {
  const api = await loader();
  api.setSitePaginationBlocked(true);

  // The category loader asks for this on any layout, so it is not scoped by path.
  assert.strictEqual(
    api.isBlockedPaginationRequest(
      'https://h6158n.a.searchspring.io/api/search/search.json?siteId=h6158n&page=2',
      'GET'
    ),
    true
  );
  assert.strictEqual(
    api.isBlockedPaginationRequest(
      'https://h6158n.a.searchspring.io/api/search/search.json?siteId=h6158n&page=1',
      'GET'
    ),
    false
  );

  // On a category page the same-path HTML pager is not the site's mechanism, so
  // blocking it would refuse a fetch nothing makes.
  api.setAdapter({ layout: 'category' });
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/some-sale?page=2', 'GET'),
    false
  );
});

test('a malformed URL is not a reason to throw', async () => {
  const api = await loader();
  api.setAdapter({ layout: 'deal-list' });
  api.setSitePaginationBlocked(true);
  // Wrapping fetch must never turn someone else's bad URL into an exception in
  // this script's stack.
  assert.strictEqual(api.isBlockedPaginationRequest('http://[::1', 'GET'), false);
});

// --- the fill report --------------------------------------------------------
//
// A row count cannot tell a complete listing from a truncated one: the feed
// backfill pads a walk that stopped early, so "508 of 508 rows" is satisfied by a
// walk that fetched one page and cloned the rest. Measured directly: a 2-page cap
// produced 508 rows with 484 backfilled. The report is what makes that visible.

test('only an end-of-listing signal counts as a complete walk', () => {
  const complete = finish => finish === 'end-of-listing' || finish === 'feed-complete';
  assert.strictEqual(complete('feed-complete'), true);
  assert.strictEqual(complete('end-of-listing'), true);
  // The two states that mean real pages were left unfetched.
  assert.strictEqual(complete('cap'), false);
  assert.strictEqual(complete('page-failed'), false);
  assert.strictEqual(complete(undefined), false);
});

test('the fill report carries the facts a completeness check needs', async () => {
  // The shape is read by the e2e suite through window.__cpListingFill. It must hold
  // the walk's own verdict, the count it aimed for, and how it ended — never the
  // row total alone.
  const fs = require('fs');
  const path = require('path');
  const { ROOT } = require('./bundle.cjs');
  const load = fs.readFileSync(path.join(ROOT, 'src/load.js'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'src/main.js'), 'utf8');

  for (const field of ['expected', 'pagesWalked', 'backfilled', 'finish', 'complete']) {
    assert.ok(load.includes(field), 'load.js reports ' + field);
  }
  // A cap must not be reported as complete.
  assert.match(load, /complete: finish === 'end-of-listing' \|\| finish === 'feed-complete'/);
  // And the report has to reach the test.
  assert.ok(main.includes('__cpListingFill'), 'main.js publishes the fill report');
});
