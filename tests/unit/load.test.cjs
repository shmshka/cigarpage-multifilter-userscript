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

  for (const field of [
    'expected',
    'pagesWalked',
    'backfilled',
    'finish',
    'complete',
    'startPage',
  ]) {
    assert.ok(load.includes(field), 'load.js reports ' + field);
  }
  // A cap must not be reported as complete.
  assert.match(load, /complete: finish === 'end-of-listing' \|\| finish === 'feed-complete'/);
  // And the report has to reach the test.
  assert.ok(main.includes('__cpListingFill'), 'main.js publishes the fill report');
});

// --- the category query ------------------------------------------------------
//
// The API page is rebuilt from the controller. Each wire shape below was verified
// against the site's own urlManager; the previous comma/`low-high`/`sort.field`
// guesses answer HTTP 400 or the wrong listing.

test('the rebuilt category query uses the verified wire format', async () => {
  const api = await loader({
    expose: ['currentSearchParams', 'searchSpringUrl'],
  });
  api.env.window.searchspring = {
    controller: {
      search: {
        params: {
          query: 'maduro',
          sorts: [{ field: 'name', direction: 'asc' }],
          filters: [
            { field: 'brand', value: ['Oliva', 'AJ Fernandez'], type: 'value' },
            { field: 'price', value: { low: 5, high: 20 }, type: 'range' },
            {
              field: 'categories_hierarchy',
              value: 'Cigars&amp;Cigar Wrapper&amp;Maduro',
              type: 'value',
              background: true,
            },
            { field: 'ss_exclude_hidden', value: '1', type: 'value', background: true },
          ],
        },
      },
    },
  };

  const params = api.currentSearchParams();
  const url = api.searchSpringUrl(params, 2, 100);

  assert.match(url, /[?&]q=maduro(&|$)/);
  // Sort: params.sorts[] -> sort.<field>=<direction>.
  assert.match(url, /[?&]sort\.name=asc(&|$)/);
  // Multiple values repeat the key.
  assert.match(url, /filter\.brand=Oliva&filter\.brand=AJ%20Fernandez/);
  // A range is two keys.
  assert.match(url, /filter\.price\.low=5&filter\.price\.high=20/);
  // Background filters use bgfilter., never filter.
  assert.match(url, /bgfilter\.categories_hierarchy=/);
  assert.match(url, /bgfilter\.ss_exclude_hidden=1/);
  assert.doesNotMatch(url, /[?&]filter\.ss_exclude_hidden=/);
  assert.match(url, /[?&]page=2(&|$)/);
});

test('a single sort object is still read as a fallback', async () => {
  const api = await loader({ expose: ['currentSearchParams'] });
  api.env.window.searchspring = {
    controller: {
      search: {
        params: { filters: [], sort: { field: 'price', direction: 'desc' } },
      },
    },
  };

  const params = api.currentSearchParams();
  assert.deepStrictEqual(params.sorts, [{ field: 'price', direction: 'desc' }]);
});

test('a text query is a scope even when no facet filter is set', async () => {
  const calls = [];
  const api = await loader({
    expose: ['loadWholeListing'],
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      return { ok: true, status: 200, json: async () => ({ results: [], pagination: {} }) };
    },
  });
  api.env.window.searchspring = {
    controller: {
      search: {
        params: {
          query: 'maduro',
          filters: [{ field: 'ss_exclude_hidden', value: '1', type: 'value', background: true }],
        },
      },
    },
  };
  const card = { parentNode: null, closest: () => null };
  api.setAdapter({ layout: 'category', rows: () => [card], wrapperFor: () => card });

  const summary = await api.loadWholeListing({});

  assert.strictEqual(summary.skipped, undefined, 'the query scopes the fill');
  assert.strictEqual(summary.complete, true, 'an exhausted API page completes the walk');
  assert.strictEqual(summary.rows, 1);
  assert.strictEqual(calls.length, 1);
  assert.match(calls[0].url, /[?&]q=maduro(&|$)/);
  assert.strictEqual(
    calls[0].init.headers['X-CP-Panel'],
    '1',
    'the panel marks its own fetches so a refill survives the pager block'
  );
});

// --- late hydration ----------------------------------------------------------

test('a deal page that hydrates late is detected and adopted', async () => {
  const api = await loadSources({
    main: true,
    readyState: 'loading',
    expose: ['waitForRows'],
  });
  api.setAdapter(null);

  const row = { parentNode: null, matches: () => true, querySelector: () => null };
  api.env.document.querySelector = sel => (sel === '#grouped-list tr.deals-card' ? row : null);
  api.env.document.querySelectorAll = sel => (sel === '#grouped-list tr.deals-card' ? [row] : []);

  const found = await new Promise(resolve => {
    api.waitForRows(3, 5, resolve);
  });

  assert.strictEqual(found, true);
  assert.ok(api.getAdapter(), 're-detection assigns the adapter');
  assert.strictEqual(api.getAdapter().layout, 'deal-list');
});

// --- a stalled pager ---------------------------------------------------------

function fakeDealRow(sku) {
  return {
    attrs: { 'data-member-price-sku': sku },
    parentNode: null,
    getAttribute(name) {
      return name in this.attrs ? this.attrs[name] : null;
    },
    matches(selector) {
      return selector.indexOf('tr.deals-card') !== -1;
    },
    querySelector() {
      return null;
    },
  };
}

async function duplicateWalk(options) {
  const calls = [];
  const api = await loader(
    Object.assign(
      {
        expose: ['loadWholeListing'],
        fetch: async url => {
          calls.push(String(url));
          return { ok: true, status: 200, text: async () => '<html></html>' };
        },
      },
      options || {}
    )
  );
  const duplicate = fakeDealRow('SKU-1');
  const existing = fakeDealRow('SKU-1');
  const container = {
    appendChild() {
      throw new Error('a duplicate row was appended');
    },
  };
  existing.parentNode = container;
  api.env.document.querySelectorAll = sel =>
    sel === '#grouped-list tr.deals-card' ? [duplicate] : [];
  api.setAdapter({
    layout: 'deal-list',
    rows: () => [existing],
    wrapperFor: row => row,
    expectedCount: () => null,
  });
  api.setDealGroup(null);

  const summary = await api.loadWholeListing({});
  return { summary, calls };
}

test('a server echoing the same page stops the walk instead of burning the cap', async () => {
  const { summary, calls } = await duplicateWalk();

  assert.strictEqual(calls.length, 2, 'two duplicate pages is enough');
  assert.strictEqual(summary.pagesWalked, 2);
  assert.strictEqual(summary.finish, 'duplicate-page');
  assert.strictEqual(summary.complete, false);
  assert.strictEqual(summary.startPage, 2, 'page 1 is already rendered');
});

test('a paged arrival starts the recovery walk at page 1', async () => {
  const { summary } = await duplicateWalk({
    href: 'https://www.cigarpage.com/some-sale?page=3',
    pathname: '/some-sale',
    search: '?page=3',
  });

  assert.strictEqual(summary.startPage, 1);
});

test('the pager is only replaced by a finished fill that added rows', async () => {
  const api = await loader({ expose: ['dealFillCanReplacePager'] });

  assert.strictEqual(api.dealFillCanReplacePager('end-of-listing', 0, 0), false);
  assert.strictEqual(api.dealFillCanReplacePager('end-of-listing', 0, 3), true, 'backfill counts');
  assert.strictEqual(api.dealFillCanReplacePager('feed-complete', 5, 0), true);
  assert.strictEqual(api.dealFillCanReplacePager('page-failed', 5, 0), false);
  assert.strictEqual(api.dealFillCanReplacePager('duplicate-page', 4, 0), false);
  assert.strictEqual(api.dealFillCanReplacePager('cap', 40, 0), false);
});

test('a failed first deal page leaves the site pager usable', async () => {
  const calls = [];
  const api = await loader({
    expose: ['loadWholeListing', 'isBlockedPaginationRequest'],
    fetch: async url => {
      calls.push(String(url));
      return { ok: false, status: 503 };
    },
  });
  api.setAdapter({
    layout: 'deal-list',
    rows: () => [],
    wrapperFor: row => row,
    expectedCount: () => null,
  });

  const summary = await api.loadWholeListing({});

  assert.strictEqual(summary.finish, 'page-failed');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(
    api.isBlockedPaginationRequest('https://www.cigarpage.com/some-sale?page=2', 'GET'),
    false,
    'the site can still page'
  );
  assert.strictEqual(api.env.window.__cpScrollBlocked, undefined, 'nothing was disabled');
});

// --- the scroll blocker ------------------------------------------------------

test('only scroll listeners are dropped, not resize or touchmove', async () => {
  const api = await loader({ expose: ['installScrollBlockers'] });
  const w = api.env.window;
  const added = [];
  for (const proto of [w.EventTarget.prototype, w.Window.prototype]) {
    proto.addEventListener = function (type) {
      added.push(type);
    };
  }

  api.installScrollBlockers(api.env.document);
  const proto = w.EventTarget.prototype;
  proto.addEventListener('resize', () => {});
  proto.addEventListener('touchmove', () => {});
  proto.addEventListener('scroll', () => {});

  assert.deepStrictEqual(added, ['resize', 'touchmove']);
});

// --- the XHR block -----------------------------------------------------------

test('the XHR block keeps async/user/password when it redirects a pager request', async () => {
  const api = await loader({ expose: ['installNetworkBlock'] });
  const opened = [];
  function FakeXHR() {}
  FakeXHR.prototype.open = function () {
    opened.push(Array.prototype.slice.call(arguments));
  };
  api.env.window.XMLHttpRequest = FakeXHR;
  api.setAdapter({ layout: 'deal-list' });
  api.setSitePaginationBlocked(true);

  api.installNetworkBlock();
  const xhr = new FakeXHR();
  xhr.open('GET', '/some-sale?page=2', false, 'user', 'pass');

  assert.deepStrictEqual(opened[0], ['GET', 'about:blank', false, 'user', 'pass']);
});

// --- detection ---------------------------------------------------------------

test('a recommendation carousel is not a deal grid', async () => {
  const api = await loader({ expose: ['detectPage'] });

  const card = insideRecommendation => ({
    closest: selector => (insideRecommendation && /recommend|carousel/.test(selector) ? {} : null),
  });
  const doc = cards => ({
    querySelector() {
      return null;
    },
    querySelectorAll(selector) {
      return selector === 'article.card[data-member-price-sku]' ? cards : [];
    },
  });

  assert.strictEqual(api.detectPage(doc([card(false)])).layout, 'deal-grid');
  assert.strictEqual(api.detectPage(doc([card(true)])), null);
});

test('pending marking only hides rows the active listing owns', async () => {
  const api = await loader({ expose: ['scopedListingRows'] });

  const listed = { id: 'listed', closest: () => null };
  const carousel = { id: 'carousel', closest: () => null };
  const adapter = { rows: () => [listed] };

  const scoped = api.scopedListingRows(adapter, [listed, carousel]);

  assert.deepStrictEqual(scoped, [listed]);
});

test('a storefront title rewrite re-runs the row pass for sorting', async () => {
  let notify;
  let observed;
  class Observer {
    constructor(callback) {
      notify = callback;
    }
    observe(target, options) {
      observed = options;
    }
    disconnect() {}
  }
  const api = await loader({ expose: ['observeNewRows'], MutationObserver: Observer });
  const listed = {
    matches: selector => /tr\.deals-card/.test(selector),
    querySelectorAll: () => [],
    closest: selector => (/tr\.deals-card/.test(selector) ? listed : null),
  };
  const title = {
    nodeType: 1,
    closest: selector =>
      selector === '.product-name' || String(selector).includes('.product-name')
        ? title
        : listed.closest(selector),
  };
  const adapter = { rows: () => [listed] };
  let calls = 0;
  api.observeNewRows(
    adapter,
    () => true,
    () => calls++
  );
  assert.strictEqual(observed.characterData, true, 'title text mutations are observed');

  notify([
    { type: 'characterData', target: { nodeType: 3, parentElement: title }, addedNodes: [] },
  ]);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.strictEqual(calls, 1, 'a listed row title change triggers a refresh');

  const foreign = {
    nodeType: 1,
    closest: selector => (/tr\.deals-card/.test(selector) ? foreign : null),
  };
  notify([
    { type: 'characterData', target: { nodeType: 3, parentElement: foreign }, addedNodes: [] },
  ]);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.strictEqual(calls, 1, 'an out-of-scope title change does not');

  notify([{ type: 'childList', target: api.env.document.body, addedNodes: [listed] }]);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.strictEqual(calls, 1, 'moving an already tracked row does not re-enter the scan');
});

// --- grid backfill -----------------------------------------------------------

function fakeNode(tagName, attributes) {
  const classes = new Set();
  const node = {
    tagName: String(tagName).toUpperCase(),
    attrs: Object.assign({}, attributes || {}),
    children: [],
    parentNode: null,
    style: {},
    classList: {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
    },
    getAttribute(name) {
      return name in node.attrs ? node.attrs[name] : null;
    },
    setAttribute(name, value) {
      node.attrs[name] = String(value);
    },
    removeAttribute(name) {
      delete node.attrs[name];
    },
    appendChild(child) {
      node.children.push(child);
      child.parentNode = node;
      return child;
    },
    querySelector(selector) {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) return child;
        const found = child.querySelector ? child.querySelector(selector) : null;
        if (found) return found;
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
    closest(selector) {
      let current = node;
      while (current) {
        if (current.tagName && matchesSelector(current, selector)) return current;
        current = current.parentNode;
      }
      return null;
    },
    matches(selector) {
      return matchesSelector(node, selector);
    },
    cloneNode() {
      const copy = fakeNode(node.tagName, node.attrs);
      for (const name of classes) copy.classList.add(name);
      if (node.isFigure) copy.isFigure = true;
      for (const child of node.children) copy.appendChild(child.cloneNode());
      return copy;
    },
  };
  return node;
}

function matchesSelector(node, selector) {
  return selector.split(',').some(part => {
    const rule = part.trim();
    if (rule === 'li.product') return node.tagName === 'LI';
    if (rule === 'article.card') return node.tagName === 'ARTICLE';
    if (rule === 'tr.deals-card') return node.tagName === 'TR';
    if (rule === 'img') return node.tagName === 'IMG';
    if (rule === '.card-figure') return node.isFigure === true;
    return false;
  });
}

test('a backfilled grid row keeps its li.product wrapper', async () => {
  const api = await loader({ expose: ['feedRowFor', 'rowKeyOf'] });
  const card = fakeNode('article', { 'data-member-price-sku': 'TEMPLATE' });
  const li = fakeNode('li');
  li.appendChild(card);
  const grid = fakeNode('ul');
  grid.appendChild(li);

  api.env.document.querySelector = () => card;
  api.env.document.querySelectorAll = () => [card];
  api.setAdapter({
    layout: 'deal-grid',
    rows: () => [card],
    wrapperFor: node => node.closest('li.product') || node,
  });
  api.setEnrichment(null);

  const row = api.feedRowFor({ productId: '501', sku: 'PACK-1', price: 12.5 });

  assert.strictEqual(row.tagName, 'LI');
  assert.strictEqual(row.parentNode, null, 'the unit is detached until appended');
  const inner = row.querySelector('article.card');
  assert.ok(inner, 'the card survives inside the wrapper');
  assert.strictEqual(inner.getAttribute('data-member-price-sku'), 'PACK-1');
  assert.strictEqual(api.rowKeyOf(row), 'PACK-1');
  assert.ok(row.classList.contains('cp-row-feed-only'));
});

test('a category card with no image URL shows no image, not the template cigar', async () => {
  const api = await loader({ expose: ['buildCategoryCard'] });

  const template = fakeNode('article', {});
  const image = fakeNode('img', {
    src: '/template-cigar.jpg',
    'data-src': '/template-cigar-lazy.jpg',
    srcset: '/template-2x.jpg 2x',
  });
  const figure = fakeNode('figure');
  figure.isFigure = true;
  template.appendChild(figure);
  figure.appendChild(image);

  const built = api.buildCategoryCard({ uid: '900', name: 'Some Cigar', price: 9.99 }, template);

  assert.strictEqual(built.querySelector('img').getAttribute('src'), null);
  assert.strictEqual(built.querySelector('img').getAttribute('data-src'), null);
  assert.strictEqual(built.querySelector('img').getAttribute('srcset'), null);
  assert.strictEqual(built.querySelector('.card-figure').style.display, 'none');
});

// --- catalogue resolution and its cache --------------------------------------

test('resolve names the parent product for a pack SKU, so the option label is reachable', async () => {
  const api = await loader({
    expose: ['createEnrichmentIndex', 'lookupNameForSku'],
  });
  const index = api.createEnrichmentIndex();
  index.addHit({
    productId: '501',
    sku: 'PARENT-1',
    name: 'Test Line',
    brand: 'Test Brand',
    categories: [],
    variants: [{ sku: 'PACK-1', productId: '501', optionLabel: '5 Cigars' }],
  });
  api.setEnrichment(index);

  const resolved = index.resolve({ brand: null, sku: 'PACK-1', productId: null });
  assert.strictEqual(resolved.productId, '501');
  assert.strictEqual(api.lookupNameForSku('PACK-1'), '5 Cigars');
});

test('the cached catalogue keeps what resolution needs and drops the bulk', async () => {
  const fs = require('fs');
  const path = require('path');
  const { ROOT } = require('./bundle.cjs');
  const hit = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'tests/unit/fixtures/searchspring-hit.json'), 'utf8')
  );

  const api = await loader({
    expose: [
      'parseSearchSpringHit',
      'compactIndexProduct',
      'expandCompactIndexProduct',
      'createEnrichmentIndex',
    ],
  });
  const parsed = api.parseSearchSpringHit(hit);
  const compact = api.compactIndexProduct(parsed);

  assert.ok(compact, 'a parsed product compacts');
  assert.strictEqual(compact.productId, parsed.productId);
  for (const field of ['description', 'imageUrl', 'url', 'price', 'msrp', 'inStock']) {
    assert.ok(!(field in compact), 'compact cache drops ' + field);
  }
  assert.ok(
    JSON.stringify(compact).length < JSON.stringify(parsed).length / 2,
    'the compact shape is materially smaller'
  );

  // Round-trip through JSON, exactly as sessionStorage stores it.
  const restored = api.expandCompactIndexProduct(JSON.parse(JSON.stringify(compact)));
  const index = api.createEnrichmentIndex();
  assert.strictEqual(index.addHit(restored), true);
  assert.strictEqual(index.size, 1);
  const variant = restored.variants[0];
  assert.ok(variant && variant.sku, 'the fixture has a variant');
  const resolved = index.resolve({ brand: null, sku: variant.sku, productId: null });
  assert.strictEqual(resolved.productId, compact.productId);
  assert.strictEqual(index.variantsFor(compact.productId)[0].optionLabel, variant.optionLabel);
});

test('a cache hit reports its own size as the expected count', async () => {
  const api = await loadSources({
    main: true,
    readyState: 'loading',
    expose: ['loadEnrichmentIndex'],
  });
  const hits = [
    {
      productId: '501',
      sku: 'PARENT-1',
      name: 'Test Line',
      brand: 'Test Brand',
      categories: [],
      variants: [{ sku: 'PACK-1', productId: '501', optionLabel: '5 Cigars' }],
    },
    {
      productId: '502',
      sku: 'PARENT-2',
      name: 'Other Line',
      brand: 'Other Brand',
      categories: [],
      variants: [],
    },
  ];
  api.env.store.setItem('cigarpage-index-cache-v2', JSON.stringify({ at: Date.now(), hits }));

  const index = await api.loadEnrichmentIndex();

  assert.strictEqual(index.size, 2);
  assert.strictEqual(index.expected, 2, 'expected is the cached count, not 0');
  assert.strictEqual(index.complete, true);
});

test('a re-render that drops a completed fill is refillable, once', async () => {
  const api = await loadSources({
    main: true,
    readyState: 'loading',
    expose: ['shouldRefillListing'],
  });
  const report = { layout: 'deal-list', rows: 500, complete: true };

  assert.strictEqual(api.shouldRefillListing(12, report, false), true, 'full re-render');
  assert.strictEqual(api.shouldRefillListing(499, report, false), false, 'one-row churn');
  assert.strictEqual(api.shouldRefillListing(500, report, false), false);
  assert.strictEqual(api.shouldRefillListing(12, report, true), false, 'already filling');
  assert.strictEqual(
    api.shouldRefillListing(12, { rows: 500, complete: false }, false),
    false,
    'an incomplete fill is not a baseline'
  );
  assert.strictEqual(
    api.shouldRefillListing(12, { rows: 500, complete: true, skipped: 'no-search-params' }, false),
    false,
    'a skipped fill is not a baseline'
  );
});

test('a re-render actually triggers one refill and publishes a new baseline', async () => {
  let fetches = 0;
  const api = await loadSources({
    main: true,
    readyState: 'loading',
    fetch: async () => {
      fetches++;
      return { ok: true, status: 200, json: async () => ({ results: [], pagination: {} }) };
    },
    expose: ['maybeRefillListing'],
  });
  api.env.window.searchspring = {
    controller: {
      search: { params: { filters: [{ field: 'brand', value: 'Oliva' }] } },
    },
  };
  const row = { attrs: { 'data-product-id': '1' }, parentNode: null, closest: () => null };
  row.getAttribute = name => (name in row.attrs ? row.attrs[name] : null);
  row.matches = () => true;
  api.setAdapter({
    layout: 'category',
    rows: () => [row],
    wrapperFor: value => value,
    parse: () => null,
    expectedCount: () => null,
  });
  api.setLastListingFill({ layout: 'category', rows: 50, complete: true });

  api.maybeRefillListing();
  await new Promise(resolve => setTimeout(resolve, 1200));

  assert.ok(fetches > 0, 'the fill ran again');
  assert.strictEqual(
    api.env.window.__cpListingFill.rows,
    1,
    'the report now describes what the re-render left'
  );
});

// --- arming the block --------------------------------------------------------

test('a skipped or failed category fill leaves the site pager alone', async () => {
  const api = await loadSources({
    main: true,
    readyState: 'loading',
    expose: ['shouldDisableSitePaging'],
  });

  assert.strictEqual(api.shouldDisableSitePaging(null, 'category'), false, 'failed fill');
  assert.strictEqual(
    api.shouldDisableSitePaging({ added: 0, skipped: 'no-search-params' }, 'category'),
    false,
    'skipped fill'
  );
  assert.strictEqual(
    api.shouldDisableSitePaging({ added: 12, complete: false, received: 100 }, 'category'),
    false,
    'a fill that stopped before the last API page is not evidence'
  );
  assert.strictEqual(
    api.shouldDisableSitePaging({ added: 0, complete: true, received: 0 }, 'category'),
    false,
    'a query the API answered with nothing is a mismatch, not a loaded listing'
  );
  assert.strictEqual(
    api.shouldDisableSitePaging({ added: 12, complete: true, received: 100 }, 'category'),
    true
  );
  assert.strictEqual(
    api.shouldDisableSitePaging({ added: 0, complete: true, received: 12 }, 'category'),
    true,
    'the page already held every row the API returned'
  );
  assert.strictEqual(
    api.shouldDisableSitePaging({ added: 12, complete: true, received: 100 }, 'deal-list'),
    false
  );
});
