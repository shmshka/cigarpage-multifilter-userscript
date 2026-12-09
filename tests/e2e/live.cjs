// Live e2e suite for the migrated userscript.
//
// Drives the real script against the three real layouts. Assertions are about
// behaviour the user depends on, not implementation: rows are found, the panel
// appears, filters compose, purges stick, and the cart is left empty.
'use strict';

const fs = require('fs');
const path = require('path');
const { BladebroClient } = require('./bladebro-client.cjs');
const { Suite } = require('./harness.cjs');
const { pickTarget, readFeed, productCount } = require('./targets.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const US = path.join(ROOT, 'cigarpage-filter.user.js');

// Sale pages rotate daily, so nothing here names one. Each layout is discovered
// from the deals feed and validated against the selector the suite asserts on; see
// tests/e2e/targets.cjs for why discovery alone is not enough.
//
// The category page is not a sale, so it stays pinned: the feed has no category
// entries and cannot supply a replacement.
const PAGES = {
  dealList: null,
  dealGrid: null,
  bigSale: null,
  bigSaleError: null,
  category: 'https://www.cigarpage.com/cigars/industry-leading-pricing/',
};

// The layout each suite section needs, and the selector proving it renders.
const DEAL_LIST = {
  layout: 'deal-list',
  required: '#grouped-list tr.deals-card',
  label: 'deal-list',
};
const DEAL_GRID = {
  layout: 'deal-grid',
  required: 'article.card[data-member-price-sku]',
  label: 'deal-grid',
};

// A sale big enough that a page cap would truncate it. The old ceiling was 40
// pages and the site renders 12 rows a page, so 481 advertised products is the
// floor that makes this test meaningful rather than merely large.
const BIG_SALE_MIN_PRODUCTS = 481;

async function inject(client, url, waitMs, clearCaches) {
  await client.nav(url);
  await client.sleep(waitMs || 3500);
  // Persisted purges survive a crashed run and then fail assertions that expect
  // exactly one hidden item. Every scenario starts from a clean panel rather than
  // inheriting the previous one's state.
  await client.evalJS(`localStorage.removeItem('cigarpage-filter-state'); 'cleared'`);
  if (clearCaches) {
    await client.evalJS(
      `sessionStorage.removeItem('cigarpage-index-cache-v2');` +
        `localStorage.removeItem('cigarpage-brand-cache-v2'); 'cleared'`
    );
    await client.tool('act', { action: 'reload' });
    await client.sleep(3000);
  }
  const src = fs.readFileSync(US, 'utf8');
  // The panel is built from rows already present, so injection waits long
  // enough for the first page of rows to render.
  await client.injectScript(src);
  await client.sleep(2500);
  return client.evalJS(`location.search`);
}

// A reload plus an injection, leaving the page exactly as a first visit finds it.
//
// Used where a section asserts on the fill itself. Reusing a page an earlier
// injection already filled would measure a no-op walk: it starts at the completed
// total, fetches one page, and finishes, which is complete but proves nothing
// about loading 40 pages.
async function injectFresh(client, url, waitMs) {
  await client.nav(url);
  await client.sleep(waitMs || 3500);
  await client.evalJS(`localStorage.removeItem('cigarpage-filter-state');
    delete window.__cpListingFill; 'cleared'`);
  await client.tool('act', { action: 'reload' });
  await client.sleep(3000);
  const src = fs.readFileSync(US, 'utf8');
  await client.injectScript(src);
  await client.sleep(2500);
}

// Fill the three sale targets from the feed. Each is chosen for the layout the
// section that uses it asserts on, and validated by rendering its selector; the
// big sale is large enough that a page cap would truncate it.
async function discoverDealTargets(client) {
  PAGES.dealList = (await pickTarget(client, DEAL_LIST)).url;
  PAGES.dealGrid = (await pickTarget(client, DEAL_GRID)).url;
  PAGES.bigSale = await discoverBigSale(client);
  return PAGES;
}

// A large sale is optional: if the feed offers none above the floor, that is a
// fact about today's site, not a bug in the pager. Returning null lets the caller
// skip the section instead of failing on a threshold nothing satisfies.
async function discoverBigSale(client) {
  try {
    return (
      await pickTarget(
        client,
        Object.assign({}, DEAL_LIST, {
          minProducts: BIG_SALE_MIN_PRODUCTS,
          label: 'big sale',
        })
      )
    ).url;
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    if (/\(feed:/.test(message)) PAGES.bigSaleError = message;
    return null;
  }
}

async function panelState(client) {
  const raw = await client.evalJS(`(function(){
    var p = document.getElementById('cp-filter-panel');
    return JSON.stringify({
      panel: !!p,
      collapsed: p ? p.classList.contains('cp-collapsed') : false,
      tabs: Array.prototype.map.call(document.querySelectorAll('.cp-tab'), function(t){ return t.textContent.trim(); }),
      count: (document.querySelector('.cp-overall-count') || {}).textContent || '',
      countInActions: !!document.querySelector('.cp-actions .cp-overall-count'),
      countSameLine: (function(){ var a = document.querySelector('.cp-actions'); var c = document.querySelector('.cp-overall-count'); var b = a && a.querySelector('button'); return !!(c && b && Math.abs(c.getBoundingClientRect().top - b.getBoundingClientRect().top) < 1); })(),
      countRightAligned: (function(){ var a = document.querySelector('.cp-actions'); var c = document.querySelector('.cp-overall-count'); return !!(a && c && Math.abs(a.getBoundingClientRect().right - c.getBoundingClientRect().right) <= 10); })(),
      cartButton: !!document.querySelector('.cp-cart-btn'),
      cartRightOfOn: (function(){ var on=document.querySelector('.cp-enabled-btn'); var cart=document.querySelector('.cp-cart-btn'); return !!(on&&cart&&cart.getBoundingClientRect().left>=on.getBoundingClientRect().right&&Math.abs(cart.getBoundingClientRect().top-on.getBoundingClientRect().top)<1); })(),
      mode: Array.prototype.map.call(document.querySelectorAll('.cp-mode-toggle button'), function(b){ return b.textContent.trim() + (b.classList.contains('cp-active') ? '*' : ''); }),
      priceStatus: !!document.getElementById('cp-price-status'),
      priceBars: document.querySelectorAll('.cp-price-bar').length,
      footer: !!document.querySelector('.cp-footer a')
    });
  })()`);
  return asJson(raw);
}

async function brandLabels(client) {
  const raw = await client.evalJS(`(function(){
    return JSON.stringify(Array.prototype.map.call(
      document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item .cp-value-label'),
      function(l){ return l.textContent.trim(); }
    ));
  })()`);
  return asJson(raw);
}

async function rowCounts(client, selector) {
  const raw = await client.evalJS(`(function(){
    var rows = Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(selector)}));
    var visible = rows.filter(function(r){ return r.style.display !== 'none'; });
    return JSON.stringify({total: rows.length, visible: visible.length});
  })()`);
  return asJson(raw);
}

// bladebro hands back either a parsed value or a JSON string depending on the
// payload path, so every read goes through here.
function asJson(raw) {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch (_) {
      return raw;
    }
  }
  return raw;
}

// Right-clicking a product row, which always targets that product's SKU.
async function rightClickRow(client, selector) {
  return asJson(
    await client.evalJS(`(function(){
    var row = document.querySelector(${JSON.stringify(selector)});
    if (!row) return JSON.stringify({none: true});
    var box = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true,
      clientX: box.left + 20, clientY: box.top + 20
    }));
    var menu = document.getElementById('cp-context-menu');
    return JSON.stringify({
      visible: menu ? menu.style.display !== 'none' : false,
      text: menu ? menu.textContent.replace(/\\s+/g, ' ').trim() : '',
      headings: menu ? menu.querySelectorAll('.cp-context-heading').length : 0,
      nameRows: menu ? menu.querySelectorAll('.cp-context-sku').length : 0,
      items: menu ? Array.prototype.map.call(menu.querySelectorAll('.cp-context-item'), function(i){ return i.textContent.replace(/\\s+/g,' ').trim(); }) : []
    });
  })()`)
  );
}

// Right-clicking a brand checkbox in the panel, which opens the brand menu.
async function rightClickBrand(client) {
  return asJson(
    await client.evalJS(`(function(){
    var item = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item');
    if (!item) return JSON.stringify({none: true});
    // The brand menu only exists while the Brand tab is the active one, so select
    // it first: a stale tab makes the right-click fall through to the page menu.
    var tab = document.querySelector('#cp-filter-panel .cp-tab[data-tab-id="brand"]');
    if (tab && !tab.classList.contains('active')) tab.click();
    item = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item');
    var box = item.getBoundingClientRect();
    item.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true,
      clientX: box.left + 10, clientY: box.top + 5
    }));
    var menu = document.getElementById('cp-context-menu');
    return JSON.stringify({
      visible: menu ? menu.style.display !== 'none' : false,
      text: menu ? menu.textContent.replace(/\\s+/g, ' ').trim() : '',
      brand: item.querySelector('.cp-value-label') ? item.querySelector('.cp-value-label').textContent.trim() : ''
    });
  })()`)
  );
}

// Wait until the listing has stopped growing, so assertions measure a settled
// page instead of racing the background loader.
//
// The fill runs after the catalog index on deal pages, so a quiet period is not
// proof of completion: the rows appear only once indexing finishes. This waits for
// the count to be both large enough to be plausible and stable.
async function waitForLoadSettle(client, selector, maxMs, minRows) {
  const deadline = Date.now() + (maxMs || 90000);
  const floor = Number(minRows) > 0 ? Number(minRows) : 0;
  let last = -1;
  let stable = 0;
  while (Date.now() < deadline) {
    const n = Number(
      await client.evalJS(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
    );
    if (n === last && n >= floor) {
      stable++;
      if (stable >= 4) return n;
    } else {
      stable = 0;
      last = n;
    }
    await client.sleep(900);
  }
  return last;
}

// This is the case that exposed a hard 40-page ceiling: the site renders 12 rows a
// page, so a sale beyond 480 advertised products needs more pages than the old cap
// allowed. The page itself is discovered (PAGES.bigSale), never named.

async function feedCounts(client) {
  const feed = await readFeed(client);
  return feed.groups.map(group => ({ group: group.groupName, n: productCount(group) }));
}

// The number of lines in the session cart. Returns null when the endpoint did not
// answer with a cart, so a failed read is never mistaken for an empty cart.
async function readCartLines(client) {
  const raw = await client.evalJS(`(async function(){
    var r = await fetch('/api/storefront/cart', {headers: {Accept: 'application/json'}});
    // 429 is the storefront rate-limiting the test, not a cart that changed. It
    // must surface as "could not read" so a retry can follow, instead of being
    // parsed into a zero that looks like an empty cart.
    if (!r.ok) return JSON.stringify({ok: false, status: r.status, rateLimited: r.status === 429});
    var j = await r.json();
    if (!Array.isArray(j)) return JSON.stringify({ok: false, shape: 'unexpected cart payload'});
    var c = j[0] || null;
    var items = c && c.lineItems && c.lineItems.physicalItems;
    return JSON.stringify({ok: true, lines: Array.isArray(items) ? items.length : 0});
  })()`);
  const result = asJson(raw);
  return result && result.ok ? result.lines : null;
}

// Read the cart, retrying a failed read. The assertion is a delta, so an
// unreadable cart at the end would otherwise look like a changed cart.
async function settledCartLines(client) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const count = await readCartLines(client);
    if (count !== null) return count;
    await client.sleep(500);
  }
  return null;
}

// Wait until the row count stops changing. The listing fill runs after two
// network phases (the catalog index, then the pages), so a fixed sleep is a
// coin-flip; this waits for quiet instead.
async function waitForRowCount(client, selector, target, quietLimit) {
  let last = -1;
  let stable = 0;
  for (let i = 0; i < 80; i++) {
    await client.sleep(2500);
    const n = Number(
      await client.evalJS(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
    );
    if (target != null && n >= target) return n;
    if (n === last) {
      stable++;
      if (stable >= (quietLimit || 14)) return n;
    } else {
      stable = 0;
      last = n;
    }
  }
  return last;
}

// A page opened with a pager parameter: pages before the current one are absent
// from the document, and the page the browser shows is entirely duplicates. The
// page is chosen at run time and the page number is a scenario choice, not a fact
// about the site — the requirement is that the target has at least three pages.
const PAGED_PAGE = 3;

// Captured before the first page load so cart hygiene is a delta, not an
// assumption about the developer's own cart.
let CART_LINES_AT_START = null;

async function main() {
  const client = new BladebroClient().start();
  const suite = new Suite('live layouts (deal-list, deal-grid, category)');

  try {
    await client.nav('https://www.cigarpage.com/brands.html');
    await client.sleep(1500);
    CART_LINES_AT_START = await settledCartLines(client);
    if (CART_LINES_AT_START === null) {
      // The storefront rate-limits the cart endpoint under repeated runs. Nothing in
      // this suite adds a line, so the check is unmeasurable rather than failed.
      suite.skip(
        'the cart can be read before the run',
        'GET /api/storefront/cart did not answer (HTTP 429 rate limit or a transient error)'
      );
    } else {
      suite.assert(
        true,
        'the cart can be read before the run',
        CART_LINES_AT_START + ' existing line(s)'
      );
    }
    try {
      await discoverDealTargets(client);
      const chosen = [PAGES.dealList, PAGES.dealGrid, PAGES.bigSale].filter(Boolean);
      suite.assert(
        chosen.length >= 2,
        'sale targets discovered from the feed',
        chosen.join(' ') +
          (PAGES.bigSale
            ? ''
            : '  (no sale above ' + BIG_SALE_MIN_PRODUCTS + ' products; big-sale section skips)')
      );
    } catch (err) {
      // No target is an environment problem, not a product failure. The sections
      // that need one are skipped so the summary shows what could not run.
      suite.skip(
        'sale targets discovered from the feed',
        err && err.message ? err.message : String(err)
      );
    }

    // --- deal-list -------------------------------------------------------
    if (PAGES.dealList) {
      await inject(client, PAGES.dealList);
      await waitForLoadSettle(client, '#grouped-list tr.deals-card', 120000, 100);
      suite.section('deal-list page');
      {
        const rows = await rowCounts(client, '#grouped-list tr.deals-card');
        suite.assert(rows.total > 0, 'rows detected', String(rows.total));

        const ps = await panelState(client);
        suite.assert(ps.panel, 'panel built');
        suite.assert(ps.cartButton, 'the header has an empty-cart button beside ON');
        suite.assert(ps.cartRightOfOn, 'the empty-cart button sits right of ON');
        suite.assert(ps.countInActions, 'overall count sits in the actions row');
        suite.assert(ps.countSameLine, 'overall count shares the buttons line');
        suite.assert(ps.countRightAligned, 'overall count stays right-aligned');
        let earlyFillComplete = false;
        for (let attempt = 0; attempt < 180; attempt++) {
          earlyFillComplete = !!(await client.evalJS(
            `!!(window.__cpListingFill && window.__cpListingFill.complete)`
          ));
          if (earlyFillComplete) break;
          await client.sleep(1000);
        }
        suite.assert(earlyFillComplete, 'the listing fill completed before filter checks');
        const general = asJson(
          await client.evalJS(`(function(){
          var sections = Array.prototype.slice.call(document.querySelectorAll('#cp-filter-panel .cp-range-section'));
          return JSON.stringify({
            labels: sections.map(function(s){ return s.querySelector('.cp-range-title').textContent.trim(); }),
            singleBars: sections.every(function(s){ return s.querySelectorAll('.cp-range-track').length <= 1; }),
            thumbs: sections.map(function(s){ return s.querySelectorAll('.cp-range-thumb').length; }),
            defaults: sections.filter(function(s){ return s.dataset.rangeId !== 'price'; }).every(function(s){ return !!s.querySelector('.cp-range-default'); }),
            priceDefault: !!document.querySelector('.cp-range-section[data-range-id="price"] .cp-range-default'),
            clears: sections.every(function(s){ return !!s.querySelector('.cp-range-actions button'); }),
            decode: !!document.querySelector('.cp-range-section[data-range-id="price"] .cp-range-actions .cp-decode-btn'),
            footerSize: parseFloat(getComputedStyle(document.querySelector('.cp-footer')).fontSize)
          });
        })()`)
        );
        suite.sortedEq(
          general.labels,
          ['Price per Package', 'Price per Stick', 'Gauge', 'Length'],
          'General tab has the four range filters'
        );
        suite.assert(general.singleBars, 'each range filter uses one bar');
        suite.eq(general.thumbs, [2, 2, 2, 2], 'each range filter has two handles');
        suite.assert(general.defaults, 'non-price range filters offer Set Default');
        suite.assert(!general.priceDefault, 'Price per Package replaces Set Default with Decode');
        suite.assert(general.clears, 'every range filter keeps Clear Range');
        suite.assert(general.decode, 'Price per Package offers Decode Cart Pricing');
        suite.assert(general.footerSize >= 11, 'footer links are slightly larger');
        const handlesMeet = asJson(
          await client.evalJS(`(function(){
          var section = document.querySelector('.cp-range-section[data-range-id="gauge"]');
          var min = section.querySelector('.cp-range-min');
          var max = section.querySelector('.cp-range-max');
          max.dispatchEvent(new KeyboardEvent('keydown', {key:'Home', bubbles:true}));
          min.dispatchEvent(new KeyboardEvent('keydown', {key:'End', bubbles:true}));
          var a = min.getBoundingClientRect();
          var b = max.getBoundingClientRect();
          var clear = section.querySelector('.cp-range-actions button');
          if (clear) clear.click();
          return JSON.stringify({gap: Math.abs(a.right - b.left)});
        })()`)
        );
        suite.assert(handlesMeet.gap < 1, 'range handles meet as one circle without crossing');

        const filterResults = asJson(
          await client.evalJS(`(function(){
          function field(row,label){
            var nodes=Array.prototype.slice.call(row.querySelectorAll('.product-custom-field'));
            var n=nodes.filter(function(n){return new RegExp('^'+label+':','i').test((n.querySelector('strong')||{}).textContent||'');})[0];
            return n?n.textContent.replace(/\\s+/g,' ').trim():'';
          }
          function value(row,id){
            var p=row.querySelector('[data-product-price-without-tax]');
            var price=p?parseFloat(p.textContent.replace(/[^0-9.]/g,'')):NaN;
            if(id==='price')return price;
            if(id==='pricePerStick'){var m=(field(row,'Pack').match(/\\d+/)||[])[0];return m?price/Number(m):NaN;}
            var s=field(row,'Size').match(/(\\d+(?:\\.\\d+)?)\\s*x\\s*(\\d+)/i);
            return s?(id==='length'?Number(s[1]):Number(s[2])):NaN;
          }
          var ids=['price','pricePerStick','gauge','length'];
          return JSON.stringify(ids.map(function(id){
            var section=document.querySelector('.cp-range-section[data-range-id="'+id+'"]');
            var min=section.querySelector('.cp-range-min'),max=section.querySelector('.cp-range-max');
            var step=Number(section.dataset.step);
            var rows=Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
            var first=rows.map(function(r){return value(r,id);}).filter(function(v){return Number.isFinite(v);})[0];
            if(!Number.isFinite(first))return {id:id,skipped:true};
            var low=Math.floor(first/step)*step, high=Math.ceil(first/step)*step;
            max.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));
            for(var i=0;i<3000&&Number(max.getAttribute('aria-valuenow'))<high-0.001;i++){max.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));}
            min.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));
            for(var j=0;j<3000&&Number(min.getAttribute('aria-valuenow'))<low-0.001;j++){min.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));}
            var visible=Array.prototype.filter.call(document.querySelectorAll('#grouped-list tr.deals-card'),function(r){return r.getBoundingClientRect().height>0;});
            var bad=visible.filter(function(r){var v=value(r,id);return Number.isFinite(v)&&(v<low-0.011||v>high+0.011);}).map(function(r){return r.getAttribute('data-name');});
            var clear=section.querySelector('.cp-range-actions button');if(clear)clear.click();
            return {id:id,low:low,high:high,visible:visible.length,bad:bad.slice(0,5)};
          }));
        })()`)
        );
        for (const result of filterResults) {
          if (result.skipped) continue;
          suite.assert(
            result.visible > 0,
            result.id + ' filter keeps matching rows',
            JSON.stringify(result)
          );
          suite.eq(result.bad, [], result.id + ' filter hides every row outside its range');
        }
        suite.sortedEq(ps.tabs, ['General', 'Brand', 'Packaging', 'Hidden'], 'four tabs present');
        suite.assert(ps.footer, 'footer links present');
        suite.assert(
          ps.mode === undefined || ps.mode.length === 0,
          'the purge-mode toggle is gone',
          String(ps.mode)
        );
        suite.assert(ps.priceBars === 0, 'the page/cart price bar is gone', String(ps.priceBars));
        suite.assert(ps.priceStatus, 'a measurement status line remains');

        const brands = await brandLabels(client);
        suite.assert(brands.length > 1, 'brand tab lists real brands', String(brands.length));
        // A bare local single (name is its own K1- SKU, no brand attribute, no
        // catalogue stick) has no brand source anywhere, so Unknown is the
        // honest label for it. What must never happen is a named product
        // falling back to Unknown.
        const unknownRows = asJson(
          await client.evalJS(`(function(){
          if (Array.prototype.map.call(
            document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item .cp-value-label'),
            function(l){ return l.textContent.trim(); }
          ).indexOf('Unknown') === -1) return JSON.stringify([]);
          var tab = document.querySelector('#cp-filter-panel .cp-tab[data-tab-id="brand"]');
          if (tab) tab.click();
          var controls = Array.prototype.slice.call(document.querySelectorAll('#cp-filter-panel .cp-controls button'));
          var deselect = controls.filter(function(b){ return /Deselect All/.test(b.textContent); })[0];
          if (deselect) deselect.click();
          var items = Array.prototype.slice.call(document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item'));
          var unknownItem = null;
          items.forEach(function(item){
            var label = item.querySelector('.cp-value-label');
            if (label && label.textContent.trim() === 'Unknown') unknownItem = item;
          });
          if (unknownItem) { var box = unknownItem.querySelector('input'); if (box) box.click(); }
          var rows = Array.prototype.map.call(
            Array.prototype.filter.call(document.querySelectorAll('#grouped-list tr.deals-card'), function(r){
              return r.style.display !== 'none' && !r.classList.contains('cp-row-hidden');
            }),
            function(r){
              var nameEl = r.querySelector('.information-data .product-name');
              return {
                name: nameEl ? nameEl.textContent.trim() : '',
                sku: r.getAttribute('data-member-price-sku') || ''
              };
            }
          );
          var selectAll = controls.filter(function(b){ return /Select All/.test(b.textContent); })[0];
          if (selectAll) selectAll.click();
          return JSON.stringify(rows);
        })()`)
        );
        const namedUnknown = unknownRows.filter(row => row.name !== row.sku);
        suite.assert(
          namedUnknown.length === 0,
          'no named product fell back to Unknown on a deal page',
          'unknown=' +
            unknownRows.length +
            ' named=' +
            namedUnknown.length +
            (namedUnknown.length ? ' ' + JSON.stringify(namedUnknown.slice(0, 3)) : '')
        );
      }

      // --- brand filter actually hides rows --------------------------------
      suite.section('brand filter composes');
      {
        const before = (await rowCounts(client, '#grouped-list tr.deals-card')).visible;
        const info = await asJson(
          await client.evalJS(`(function(){
        var item = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item');
        var cb = item && item.querySelector('input[type="checkbox"]');
        var before = document.querySelectorAll('#grouped-list tr.deals-card:not([style*="display: none"])').length;
        if (cb) cb.click();
        return JSON.stringify({label: item ? item.querySelector('.cp-value-label').textContent.trim() : '', before: before});
      })()`)
        );
        await client.sleep(500);
        const after = (await rowCounts(client, '#grouped-list tr.deals-card')).visible;
        suite.assert(info.label, 'a brand row was found', info.label);
        suite.assert(after < before, 'unchecking a brand hides its rows', before + ' -> ' + after);

        // Restore so the next section starts from the baseline.
        await client.evalJS(`(function(){
        var item = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item');
        var cb = item && item.querySelector('input[type="checkbox"]');
        if (cb && !cb.checked) cb.click();
        return 'ok';
      })()`);
        // Filters re-apply synchronously, but the loader may append rows between
        // reads, so poll briefly for the settled state rather than racing it.
        let restored = { total: 0, hidden: 0 };
        for (let attempt = 0; attempt < 10; attempt++) {
          await client.sleep(300);
          restored = asJson(
            await client.evalJS(`(function(){
          var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
          var hidden = rows.filter(function(r){ return r.style.display === 'none' || r.classList.contains('cp-row-hidden'); });
          return JSON.stringify({total: rows.length, hidden: hidden.length});
        })()`)
          );
          if (restored.hidden === 0) break;
        }
        suite.assert(
          restored.hidden === 0,
          're-checking reveals every loaded row',
          restored.hidden + ' still hidden of ' + restored.total
        );
      }

      // --- purge by SKU ---------------------------------------------------
      suite.section('right-click on a product purges its SKU');
      {
        const info = await rightClickRow(client, '#grouped-list tr.deals-card');
        const sku = String(
          await client.evalJS(
            `document.querySelector('#grouped-list tr.deals-card').getAttribute('data-member-price-sku')`
          )
        );
        suite.assert(info.visible, 'right-click opens a menu');
        // Product menus carry only row actions: no heading, product name, SKU line,
        // or single-pack measurement.
        suite.assert(info.text.indexOf(sku) === -1, 'the menu does not print the SKU', info.text);
        suite.assert(
          info.text.indexOf('Measure cart price') === -1,
          'the menu no longer offers a single-pack measurement',
          info.text
        );
        suite.assert(/Hide This SKU/.test(info.text), 'the menu offers a SKU purge', info.text);
        suite.assert(/Hide This Line/.test(info.text), 'the menu offers a line purge', info.text);
        suite.assert(
          info.text.indexOf('Hide Brand') === -1,
          'the menu does not offer a brand purge',
          info.text
        );
        suite.assert(info.headings === 0, 'the menu has no heading rows', String(info.headings));
        suite.assert(
          info.nameRows === 0,
          'the menu does not repeat the product name',
          String(info.nameRows)
        );

        // Choose the purge and confirm the row disappears.
        const purged = asJson(
          await client.evalJS(`(function(){
        var items = document.querySelectorAll('#cp-context-menu .cp-context-item');
        for (var i = 0; i < items.length; i++) {
          if (/Hide This SKU/.test(items[i].textContent)) { items[i].click(); break; }
        }
        var state = JSON.parse(localStorage.getItem('cigarpage-filter-state') || '{}');
        return JSON.stringify({purgedSkus: state.purgedSkus || [], names: state.purgedSkuNames || {}});
      })()`)
        );
        await client.sleep(500);
        suite.assert(
          purged.purgedSkus.length === 1,
          'one SKU persisted to state',
          JSON.stringify(purged.purgedSkus)
        );
        suite.assert(
          purged.names[purged.purgedSkus[0]],
          'the display name was recorded with the purge',
          JSON.stringify(purged.names)
        );

        const hidden = asJson(
          await client.evalJS(`(function(){
        var target = ${JSON.stringify(sku)};
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var matching = rows.filter(function(r){ return r.getAttribute('data-member-price-sku') === target; });
        return JSON.stringify({
          matching: matching.length,
          hidden: matching.filter(function(r){ return r.getBoundingClientRect().height === 0; }).length
        });
      })()`)
        );
        suite.assert(
          hidden.matching > 0 && hidden.hidden === hidden.matching,
          'every row with that SKU is hidden',
          JSON.stringify(hidden)
        );

        // A purge is by exact SKU: every other pack stays visible.
        const siblings = asJson(
          await client.evalJS(`(function(){
        var target = ${JSON.stringify(sku)};
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var others = rows.filter(function(r){ return r.getAttribute('data-member-price-sku') !== target; });
        return JSON.stringify({
          total: others.length,
          hidden: others.filter(function(r){ return r.getBoundingClientRect().height === 0; }).length
        });
      })()`)
        );
        suite.assert(
          siblings.total > 0 && siblings.hidden === 0,
          'purging one SKU leaves every other row visible',
          JSON.stringify(siblings)
        );

        // The Hidden tab lists the purge by display name, not by SKU.
        const listed = asJson(
          await client.evalJS(`(function(){
        var tab = document.querySelector('#cp-filter-panel .cp-tab[data-tab-id="purged"]');
        if (tab) tab.click();
        var rows = document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="purged"] .cp-purged-item[data-sku]');
        if (!rows.length) return JSON.stringify({labels: [], titles: []});
        return JSON.stringify({
          labels: Array.prototype.map.call(rows, function(r){ return r.querySelector('.cp-value-label').textContent.trim(); }),
          titles: Array.prototype.map.call(rows, function(r){ return r.querySelector('.cp-value-label').title; })
        });
      })()`)
        );
        suite.assert(
          listed.labels.length === 1,
          'one SKU purge is listed',
          String(listed.labels.length)
        );
        suite.assert(
          listed.labels[0] !== sku,
          'the list shows a name, not the SKU',
          listed.labels[0]
        );
        suite.assert(
          listed.titles[0].indexOf(sku) !== -1,
          'the SKU is still available on hover',
          listed.titles[0]
        );

        // The purge must actually hide the row. It once stored a normalised key and
        // compared it against a raw SKU, so the stored value never matched and the
        // row stayed visible.
        const applied = asJson(
          await client.evalJS(`(function(){
        var target = ${JSON.stringify(sku)};
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var match = rows.filter(function(r){ return r.getAttribute('data-member-price-sku') === target; })[0];
        return JSON.stringify({
          present: !!match,
          hidden: match ? match.getBoundingClientRect().height === 0 : null
        });
      })()`)
        );
        suite.assert(
          applied.present && applied.hidden,
          'the purged SKU is actually hidden',
          JSON.stringify(applied)
        );

        // Restore through the panel so no state leaks into the next page.
        await client.evalJS(`(function(){
        var b = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="purged"] .cp-purged-item[data-sku] .cp-restore-btn');
        if (b) b.click();
        return 'ok';
      })()`);
        await client.sleep(400);
      }

      // --- brand purge lives in the panel ---------------------------------
      suite.section('brand purges come from the panel only');
      {
        // A right-click on a product must not offer a brand purge, even with the
        // Brand tab open. Checked before opening the brand menu, because a product
        // right-click replaces whatever menu is showing.
        const rowMenu = await rightClickRow(client, '#grouped-list tr.deals-card');
        suite.assert(
          rowMenu.text.indexOf('Hide Brand') === -1,
          'a product right-click never purges a brand',
          rowMenu.text
        );

        const menu = await rightClickBrand(client);
        suite.assert(menu.visible, 'right-clicking a brand checkbox opens the brand menu');
        suite.assert(
          menu.text.indexOf('Hide Brand') !== -1,
          'the menu offers Hide Brand',
          menu.text
        );
        suite.assert(
          menu.text.indexOf('Measure brand cart price') === -1,
          'the brand menu no longer offers a measurement',
          menu.text
        );
        suite.assert(
          menu.text.indexOf('Hide When Not Bundled') === -1,
          'the second hide option is gone',
          menu.text
        );
        suite.assert(
          menu.text.indexOf('Hide Always') === -1,
          'the old Hide Always label is gone',
          menu.text
        );

        await client.evalJS(`(function(){
        var items = document.querySelectorAll('#cp-context-menu .cp-context-item');
        for (var i = 0; i < items.length; i++) {
          if (/Hide Brand/.test(items[i].textContent)) { items[i].click(); break; }
        }
        return 'ok';
      })()`);
        await client.sleep(500);
        const state = await client.evalJS(
          `JSON.parse(localStorage.getItem('cigarpage-filter-state') || '{}').purgedBrands || []`
        );
        const purged = typeof state === 'string' ? JSON.parse(state) : state;
        suite.assert(purged.length === 1, 'brand purge persisted', JSON.stringify(purged));

        // One list, one heading on the Hidden tab: no separate "not bundled" group.
        const listed = asJson(
          await client.evalJS(`(function(){
        var tab = document.querySelector('#cp-filter-panel .cp-tab[data-tab-id="purged"]');
        if (tab) tab.click();
        return JSON.stringify({
          headings: Array.prototype.map.call(document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="purged"] .cp-purged-header'), function(h){ return h.textContent.trim(); }),
          items: Array.prototype.map.call(document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="purged"] .cp-purged-item[data-brand] .cp-value-label'), function(l){ return l.textContent.trim(); })
        });
      })()`)
        );
        suite.assert(
          listed.headings.length === 1,
          'hidden brands are listed under one heading',
          listed.headings.join(',')
        );
        suite.assert(
          listed.items.length === 1,
          'the hidden brand is listed',
          listed.items.join(',')
        );

        await client.evalJS(`(function(){
        var b = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="purged"] .cp-purged-item[data-brand] .cp-restore-btn');
        if (b) b.click();
        return 'ok';
      })()`);
        await client.sleep(300);
      }

      // --- purge by line ---------------------------------------------------
      suite.section('right-click on a product purges its line');
      {
        const line = await client.evalJS(`(function(){
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        for (var i = 0; i < rows.length; i++) {
          var entry = true;
          var name = rows[i].getAttribute('data-name') || '';
          var menu = null;
          var box = rows[i].getBoundingClientRect();
          rows[i].dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true, clientX: box.left + 20, clientY: box.top + 20
          }));
          menu = document.getElementById('cp-context-menu');
          var items = menu ? menu.querySelectorAll('.cp-context-item') : [];
          for (var j = 0; j < items.length; j++) {
            var m = /^.*Hide This Line \\((.+)\\)$/.exec(items[j].textContent.trim());
            if (m) return JSON.stringify({name: name, line: m[1]});
          }
        }
        return JSON.stringify({name: null, line: null});
      })()`);
        const picked = typeof line === 'string' ? JSON.parse(line) : line;
        suite.assert(
          !!picked.line,
          'a row with a recognisable line offers a line purge',
          picked.name + ' -> ' + picked.line
        );

        if (picked.line) {
          const purged = asJson(
            await client.evalJS(`(function(){
          var items = document.querySelectorAll('#cp-context-menu .cp-context-item');
          for (var i = 0; i < items.length; i++) {
            if (/Hide This Line/.test(items[i].textContent)) { items[i].click(); break; }
          }
          var state = JSON.parse(localStorage.getItem('cigarpage-filter-state') || '{}');
          return JSON.stringify({purgedLines: state.purgedLines || [], names: state.purgedLineNames || {}});
        })()`)
          );
          await client.sleep(600);
          suite.assert(
            purged.purgedLines.length === 1,
            'one line persisted to state',
            JSON.stringify(purged.purgedLines)
          );
          suite.assert(
            purged.names[purged.purgedLines[0]],
            'the readable line name was recorded',
            JSON.stringify(purged.names)
          );

          // The line purge must hide exactly the rows in that line, and leave every
          // other line of the same house visible. The comparison uses the key the
          // panel actually stored, not a test-side normalisation of the label: the
          // stored key strips punctuation, so comparing it against the display name
          // lowercased failed for any line containing an apostrophe or a period.
          const effect = asJson(
            await client.evalJS(`(function(){
          var lineKey = ${JSON.stringify(String(purged.purgedLines[0] || ''))};
          var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
          function nameOf(r) {
            var n = r.querySelector('.product-name');
            return n ? n.textContent.trim() : (r.getAttribute('data-name') || '');
          }
          function inLine(r) {
            return r.getAttribute('data-cp-line') === lineKey;
          }
          var hidden = rows.filter(function(r){ return r.getBoundingClientRect().height === 0; });
          var wrong = hidden.filter(function(r){ return !inLine(r); });
          var missed = rows.filter(function(r){ return r.getBoundingClientRect().height > 0 && inLine(r); });
          return JSON.stringify({hidden: hidden.length, wrong: wrong.length, missed: missed.length,
            hiddenNames: hidden.slice(0, 4).map(nameOf),
            insideLine: rows.filter(inLine).length});
        })()`)
          );
          suite.assert(
            effect.insideLine > 0,
            'the line covers at least one row',
            JSON.stringify(effect)
          );
          suite.assert(effect.hidden > 0, 'the line purge hides rows', JSON.stringify(effect));
          suite.assert(
            effect.wrong === 0,
            'the line purge hides nothing outside the line',
            JSON.stringify(effect)
          );
          suite.assert(
            effect.missed === 0,
            'the line purge misses no row in the line',
            JSON.stringify(effect)
          );

          const inTab = asJson(
            await client.evalJS(`(function(){
          var tab = document.querySelector('#cp-filter-panel .cp-tab[data-tab-id="purged"]');
          if (tab) tab.click();
          return JSON.stringify({
            labels: Array.prototype.map.call(document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="purged"] .cp-purged-item[data-line] .cp-value-label'), function(l){ return l.textContent.trim(); }),
            headings: Array.prototype.map.call(document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="purged"] .cp-purged-header'), function(h){ return h.textContent.trim(); })
          });
        })()`)
          );
          suite.assert(
            inTab.labels.length === 1,
            'the hidden line is listed on the Hidden tab',
            JSON.stringify(inTab.labels)
          );
          suite.assert(
            inTab.labels[0] === picked.line,
            'it is listed by its readable name',
            inTab.labels[0]
          );
          suite.assert(
            inTab.headings.some(h => /Hidden lines/.test(h)),
            'the Hidden tab has a lines section',
            inTab.headings.join(',')
          );

          const collapsed = asJson(
            await client.evalJS(`(function(){
          var header = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="purged"] .cp-purged-header');
          if (!header) return JSON.stringify({found: false});
          var container = header.nextElementSibling;
          var before = container ? container.style.display : '';
          header.click();
          var mid = container ? container.style.display : '';
          header.click();
          return JSON.stringify({found: true, before: before, mid: mid, after: container ? container.style.display : ''});
        })()`)
          );
          suite.assert(
            collapsed.found &&
              collapsed.before !== 'none' &&
              collapsed.mid === 'none' &&
              collapsed.after !== 'none',
            'Hidden tab sections collapse and expand',
            JSON.stringify(collapsed)
          );

          await client.evalJS(`(function(){
          var b = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="purged"] .cp-purged-item[data-line] .cp-restore-btn');
          if (b) b.click();
          return 'ok';
        })()`);
          await client.sleep(400);
          const restored = asJson(
            await client.evalJS(`(function(){
          return JSON.stringify({hidden: Array.prototype.filter.call(document.querySelectorAll('#grouped-list tr.deals-card'), function(r){ return r.getBoundingClientRect().height === 0; }).length});
        })()`)
          );
          suite.assert(
            restored.hidden === 0,
            'restoring the line reveals every row again',
            JSON.stringify(restored)
          );
        }
      }
    } // end deal-list section

    // --- deal-grid ------------------------------------------------------
    if (PAGES.dealGrid) {
      await inject(client, PAGES.dealGrid);
      suite.section('deal-grid page');
      {
        const rows = await rowCounts(client, 'article.card[data-member-price-sku]');
        suite.assert(rows.total > 0, 'cards detected', String(rows.total));

        const psRaw = await panelState(client);
        const ps = typeof psRaw === 'string' ? JSON.parse(psRaw) : psRaw;
        suite.assert(ps.panel, 'panel built on the grid layout');
        suite.assert(
          ps.mode === undefined || ps.mode.length === 0,
          'the purge-mode toggle is gone on the grid layout',
          String(ps.mode)
        );

        const brandsRaw = await brandLabels(client);
        const brands = typeof brandsRaw === 'string' ? JSON.parse(brandsRaw) : brandsRaw;
        suite.assert(
          brands.length > 0,
          'brands listed without needing the index',
          String(brands.length)
        );
        suite.assert(
          brands.indexOf('Unknown') === -1,
          'no card fell back to Unknown',
          brands.slice(0, 6).join(',')
        );

        // The grid prints "Out of stock" instead of an Add to Cart button. That
        // card must be hidden by the Stock toggle, and its in-stock neighbour kept.
        const stockProbe = asJson(
          await client.evalJS(`(function(){
        var cards = Array.prototype.slice.call(document.querySelectorAll('article.card[data-member-price-sku]'));
        var oos = cards.filter(function(c){
          return !c.querySelector('.add-to-cart-button') && /out of stock|sold out/i.test(c.textContent);
        })[0];
        var inStock = cards.filter(function(c){ return c.querySelector('.add-to-cart-button'); })[0];
        if (!oos || !inStock) return JSON.stringify({ok: false, total: cards.length});
        function shown(card) {
          var unit = card.closest('li.product') || card;
          return unit.getBoundingClientRect().height > 0;
        }
        return JSON.stringify({
          ok: true,
          oosSku: oos.getAttribute('data-member-price-sku'),
          inStockSku: inStock.getAttribute('data-member-price-sku'),
          oosShown: shown(oos),
          inStockShown: shown(inStock)
        });
      })()`)
        );
        // A sale that happens to stock no out-of-stock item cannot test this; say
        // so rather than failing on a fact about the sale rather than the code.
        if (!stockProbe.ok) {
          console.log(
            '  note: this grid sale has no out-of-stock card; stock toggle not exercised'
          );
        } else {
          await client.evalJS(`document.getElementById('cp-soldout-btn').click(); 'ok'`);
          await client.sleep(700);
          const afterStock = asJson(
            await client.evalJS(`(function(){
          function cardFor(sku) {
            return Array.prototype.filter.call(
              document.querySelectorAll('article.card[data-member-price-sku]'),
              function(c) { return c.getAttribute('data-member-price-sku') === sku; }
            )[0];
          }
          function shown(card) {
            if (!card) return null;
            var unit = card.closest('li.product') || card;
            return unit.getBoundingClientRect().height > 0;
          }
          return JSON.stringify({
            oosShown: shown(cardFor(${JSON.stringify(stockProbe.oosSku)})),
            inStockShown: shown(cardFor(${JSON.stringify(stockProbe.inStockSku)}))
          });
        })()`)
          );
          suite.assert(
            afterStock.oosShown === false,
            'the Stock toggle hides an out-of-stock card',
            JSON.stringify(afterStock)
          );
          suite.assert(
            afterStock.inStockShown === true,
            'the Stock toggle keeps an in-stock card',
            JSON.stringify(afterStock)
          );
          await client.evalJS(`document.getElementById('cp-soldout-btn').click(); 'ok'`);
          await client.sleep(300);
        }
      }
    } // end deal-grid section

    // --- category -------------------------------------------------------
    await inject(client, PAGES.category, 4500, true);
    await waitForLoadSettle(client, 'article.card[data-product-id]', 120000, 30);
    suite.section('category page');
    {
      const rows = await rowCounts(client, 'article.card[data-product-id]');
      suite.assert(rows.total > 0, 'cards detected', String(rows.total));

      const psRaw = await panelState(client);
      const ps = typeof psRaw === 'string' ? JSON.parse(psRaw) : psRaw;
      suite.assert(ps.panel, 'panel built on a category page');

      // Enrichment takes 26 requests; poll until it lands rather than guessing.
      let brands = [];
      for (let attempt = 0; attempt < 20; attempt++) {
        await client.sleep(2000);
        brands = await brandLabels(client);
        if (brands.length > 3) break;
      }
      suite.assert(brands.length > 3, 'category cards enriched with brands', String(brands.length));

      // The catalog index writes this cache only when every page loaded. Its
      // presence proves the site-pagination block did not cut the index off.
      let indexed = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        indexed = !!(await client.evalJS(`!!sessionStorage.getItem('cigarpage-index-cache-v2')`));
        if (indexed) break;
        await client.sleep(2000);
      }
      suite.assert(indexed, 'the catalog index completed on a category page');

      // A category card that cannot be resolved must never offer a purge by name.
      // The menu no longer prints the SKU, so the proof that one resolved is that
      // the SKU purge is offered at all — the action only exists when a SKU does.
      const mInfo = await rightClickRow(client, 'article.card[data-product-id]');
      suite.assert(mInfo.visible, 'right-click opens the menu on a category card');
      const hasSku = /Hide This SKU/.test(mInfo.text);
      suite.assert(
        indexed ? hasSku : true,
        'a category card resolves to a real SKU once the index is done',
        mInfo.text
      );
      suite.assert(
        !/Measure cart price/.test(mInfo.text),
        'a parent category card does not offer an ambiguous cart probe',
        mInfo.text
      );

      // Category cards must purge by their catalogue family, not by a sized card
      // title. The line attribute lives on the li.product unit the panel hides.
      const categoryLine = asJson(
        await client.evalJS(`(function(){
        var cards = Array.prototype.slice.call(document.querySelectorAll('#searchspring-content article.card[data-product-id]'));
        for (var i = 0; i < cards.length; i++) {
          var box = cards[i].getBoundingClientRect();
          cards[i].dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true,clientX:box.left+20,clientY:box.top+20}));
          var menu = document.getElementById('cp-context-menu');
          var items = menu ? menu.querySelectorAll('.cp-context-item') : [];
          for (var j = 0; j < items.length; j++) {
            if (/Hide This Line/.test(items[j].textContent)) {
              items[j].click();
              return JSON.stringify({offered: true});
            }
          }
        }
        return JSON.stringify({offered: false});
      })()`)
      );
      suite.assert(categoryLine.offered, 'a category card offers its catalogue line');
      await client.sleep(600);
      const categoryPurge = asJson(
        await client.evalJS(`(function(){
        var state = JSON.parse(localStorage.getItem('cigarpage-filter-state') || '{}');
        var key = (state.purgedLines || [])[0] || '';
        var units = Array.prototype.slice.call(document.querySelectorAll('#searchspring-content li.product'));
        var inside = units.filter(function(u){ return u.getAttribute('data-cp-line') === key; });
        var hidden = inside.filter(function(u){ return u.getBoundingClientRect().height === 0; });
        return JSON.stringify({key: key, inside: inside.length, hidden: hidden.length});
      })()`)
      );
      suite.assert(categoryPurge.inside > 0, 'the category line covers at least one card');
      suite.assert(
        categoryPurge.hidden === categoryPurge.inside,
        'the category line purge hides every card in that line',
        JSON.stringify(categoryPurge)
      );

      suite.section('panel controls update persisted state');
      const panelControls = asJson(
        await client.evalJS(`(function(){
        var panel = document.getElementById('cp-filter-panel');
        panel.querySelector('.cp-collapse-btn').click();
        panel.querySelector('.cp-font-btn').click();
        var handle = panel.querySelector('.cp-drag-handle');
        var rect = handle.getBoundingClientRect();
        handle.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true,clientX:rect.left+20,clientY:rect.top+10,pointerId:1,isPrimary:true,button:0}));
        document.dispatchEvent(new PointerEvent('pointermove', {bubbles:true,clientX:rect.left+80,clientY:rect.top+60,pointerId:1,isPrimary:true}));
        document.dispatchEvent(new PointerEvent('pointerup', {bubbles:true,clientX:rect.left+80,clientY:rect.top+60,pointerId:1,isPrimary:true}));
        var state = JSON.parse(localStorage.getItem('cigarpage-filter-state') || '{}');
        return JSON.stringify({collapsed: state.collapsed, fontSize: state.fontSize, pos: state.pos});
      })()`)
      );
      suite.assert(panelControls.collapsed === true, 'collapse state is saved');
      suite.assert(panelControls.fontSize > 100, 'font-size state is saved');
      suite.assert(
        panelControls.pos &&
          Number.isFinite(panelControls.pos.x) &&
          Number.isFinite(panelControls.pos.y),
        'drag position is saved',
        JSON.stringify(panelControls.pos)
      );
    }

    // --- no-JS-error gate ------------------------------------------------
    suite.section('runtime health');
    {
      const errors = await client.evalJS(`(function(){
        return JSON.stringify({panel: !!document.getElementById('cp-filter-panel')});
      })()`);
      const e = typeof errors === 'string' ? JSON.parse(errors) : errors;
      suite.assert(e.panel, 'panel survives the full run');
    }

    // --- a recommendation carousel is not a listing ----------------------
    suite.section('recommendation pages do not become listings');
    {
      await inject(client, 'https://www.cigarpage.com/404-not-found', 2000);
      await client.sleep(4000);
      const rec = asJson(
        await client.evalJS(`(function(){
        return JSON.stringify({
          panel: !!document.getElementById('cp-filter-panel'),
          cards: document.querySelectorAll('article.card[data-product-id]').length,
          rows: document.querySelectorAll('#searchspring-content article.card[data-product-id]').length
        });
      })()`)
      );
      suite.assert(rec.cards > 0, 'the page really has recommendation cards', String(rec.cards));
      suite.assert(!rec.panel, 'no panel is built on a recommendation carousel');
      suite.assert(
        rec.rows === 0,
        'no catalogue is appended to a recommendation page',
        String(rec.rows)
      );
    }

    // --- scroll loading is disabled while the fetch owns pagination -----------
    if (!PAGES.dealList) {
      suite.skip('site scroll-loading is blocked during the fetch', 'no deal-list target');
      suite.skip('site pagination is blocked at the network layer', 'no deal-list target');
      suite.skip('a filtered page cannot refill itself', 'no deal-list target');
      suite.skip('alphabetize sorts by brand then name', 'no deal-list target');
      suite.skip('auto-loads the whole listing', 'no deal-list target');
      suite.skip('hidden rows are marked, not removed', 'no deal-list target');
      suite.skip('details include blend info and description', 'no deal-list target');
      suite.skip('brands are shown in proper case', 'no deal-list target');
    } else {
      await inject(client, PAGES.dealList, 3000);
      await waitForLoadSettle(client, '#grouped-list tr.deals-card', 120000, 100);
      suite.section('site scroll-loading is blocked during the fetch');
      {
        // The stylesheet is installed when the fill completes, so poll for it rather
        // than reading immediately after injection.
        let state = null;
        for (let attempt = 0; attempt < 20; attempt++) {
          state = asJson(
            await client.evalJS(`(function(){
          var sentinel = document.querySelector('[data-infinite-scroll-status]');
          return JSON.stringify({
            styleInstalled: !!document.getElementById('cigarpage-filter-no-scroll-load'),
            sentinelDisplay: sentinel ? getComputedStyle(sentinel).display : 'absent'
          });
        })()`)
          );
          if (state.styleInstalled) break;
          await client.sleep(1500);
        }
        suite.assert(state && state.styleInstalled, 'the disable stylesheet is installed');
        suite.assert(
          state && (state.sentinelDisplay === 'none' || state.sentinelDisplay === 'absent'),
          'the infinite-scroll sentinel is not visible',
          state && state.sentinelDisplay
        );
      }

      // --- the site cannot paginate at all ----------------------------------
      suite.section('site pagination is blocked at the network layer');
      {
        // The block is what actually stops the loader; hiding the sentinel is
        // cosmetic. Asking the controller for page 2 is the theme's own entry point,
        // so it must produce nothing.
        const before = Number(
          await client.evalJS(`document.querySelectorAll('#grouped-list tr.deals-card').length`)
        );
        const attempt = asJson(
          await client.evalJS(`(async function(){
        var s = window.searchspring && window.searchspring.controller && window.searchspring.controller.search;
        var settled = 'no-controller';
        if (s) {
          var p = s.search({ page: 2 });
          await Promise.race([
            Promise.resolve(p).then(function(){ settled = 'resolved'; }, function(e){ settled = 'rejected'; }),
            new Promise(function(r){ setTimeout(r, 3000); })
          ]);
        }
        await new Promise(function(r){ setTimeout(r, 1200); });
        return JSON.stringify({hasController: !!s, settled: settled, rows: document.querySelectorAll('#grouped-list tr.deals-card').length});
      })()`)
        );
        // Without the controller there is nothing to ask for page 2, so "no rows
        // appeared" would be true no matter what the block does. That is a false
        // green and used to be reported as a pass.
        if (!attempt.hasController) {
          suite.skip(
            'the theme controller cannot append a page',
            'window.searchspring.controller.search is absent on this page'
          );
        } else {
          suite.assert(
            attempt.rows === before,
            'the theme controller cannot append a page',
            before + ' -> ' + attempt.rows + ' (' + attempt.settled + ')'
          );
        }

        // Deal pages page through HTML (`?page=N`), not only search.json. A direct
        // page-2 fetch must never resolve, while a normal page fetch still works.
        const scoped = asJson(
          await client.evalJS(`(async function(){
        var resolved = false;
        var page = fetch(location.pathname + '?page=2', {credentials: 'same-origin'})
          .then(function(r){ resolved = true; return r.status; }, function(){ resolved = true; return 0; });
        await Promise.race([page, new Promise(function(r){ setTimeout(r, 2000); })]);
        var other = await fetch('/brands.html', {credentials: 'omit'});
        return JSON.stringify({blocked: !resolved, other: other.status, otherOk: other.ok});
      })()`)
        );
        suite.assert(scoped.blocked, 'the deal page HTML pager is blocked', JSON.stringify(scoped));
        suite.assert(
          scoped.otherOk,
          'non-pagination page fetches are unaffected',
          String(scoped.other)
        );
      }

      // --- filtering survives scrolling -------------------------------------
      suite.section('a filtered page cannot refill itself');
      {
        // The listing must be fully loaded first: filtering a half-loaded page
        // measures a page that is still growing, which is not what this asserts.
        await waitForRowCount(client, '#grouped-list tr.deals-card', null, 12);

        // One click, one call: toggling every brand in a single eval re-renders the
        // whole page synchronously and can exceed the CDP deadline on 134 rows.
        await client.evalJS(`(function(){
        var items = Array.prototype.slice.call(document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item'));
        if (items.length < 2) return 'too-few';
        var cb = items[1].querySelector('input');
        if (cb && cb.checked) cb.click();
        return 'ok';
      })()`);
        await client.sleep(1200);

        const measure = `(function(){
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var keys = rows.map(function(r){ return r.getAttribute('data-member-price-sku'); });
        return JSON.stringify({
          rows: rows.length,
          unique: new Set(keys).size,
          visible: rows.filter(function(r){ return r.getBoundingClientRect().height > 0; }).length
        });
      })()`;

        const before = asJson(await client.evalJS(measure));
        suite.assert(
          before.visible < before.rows,
          'the filter hides rows',
          before.visible + '/' + before.rows
        );

        // Scroll hard: this is what used to make the site append duplicate pages.
        // One call per scroll keeps every CDP request short; a single async eval
        // that scrolls eight times can miss bladebro's 30 s deadline on this page.
        for (let i = 0; i < 8; i++) {
          await client.evalJS(`(function(){
          window.scrollTo(0, document.body.scrollHeight);
          return 'ok';
        })()`);
          await client.sleep(600);
        }
        await client.sleep(2000);

        const after = asJson(await client.evalJS(measure));
        suite.assert(
          after.rows === before.rows,
          'scrolling adds no rows',
          before.rows + ' -> ' + after.rows
        );
        suite.assert(
          after.unique === after.rows,
          'no duplicate products exist',
          after.unique + ' unique of ' + after.rows
        );
        suite.assert(
          after.visible === before.visible,
          'the filter still holds after scrolling',
          before.visible + ' -> ' + after.visible
        );
        suite.assert(after.visible < after.rows, 'the page did not reset to showing everything');

        // Sampling during the scroll: every intermediate frame must agree with the
        // settled state. Rows the site appends used to render unfiltered for a
        // moment before the next pass hid them, which read as items appearing and
        // vanishing while scrolling.
        //
        // Kept short deliberately: a long async eval exceeds bladebro's 30 s CDP
        // deadline on a large page and the timeout looks like a product failure.
        const frames = [];
        for (let i = 0; i < 4; i++) {
          frames.push(
            asJson(
              await client.evalJS(`(function(){
          var sel = '#grouped-list tr.deals-card';
          window.scrollTo(0, document.body.scrollHeight);
          return JSON.stringify({
            rows: document.querySelectorAll(sel).length,
            visible: Array.prototype.filter.call(document.querySelectorAll(sel), function(r){ return r.getBoundingClientRect().height > 0; }).length
          });
        })()`)
            )
          );
          await client.sleep(250);
        }
        const unstable = frames.filter(
          frame => frame.visible !== after.visible || frame.rows < after.rows
        );
        suite.assert(
          unstable.length === 0,
          'no frame shows unfiltered rows while scrolling',
          unstable.length ? JSON.stringify(unstable.slice(0, 3)) : frames.length + ' frames stable'
        );
      }

      // --- alphabetize ------------------------------------------------------
      suite.section('alphabetize sorts by brand then name');
      {
        let fillComplete = false;
        for (let attempt = 0; attempt < 60; attempt++) {
          fillComplete = !!(await client.evalJS(
            `!!(window.__cpListingFill && window.__cpListingFill.complete)`
          ));
          if (fillComplete) break;
          await client.sleep(1000);
        }
        suite.assert(fillComplete, 'the listing fill completed before sorting');

        const sig = async () =>
          String(
            await client.evalJS(`(function(){
        return Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'))
          .map(function(r){ var n = r.querySelector('.product-name'); return n ? n.textContent.trim() : ''; })
          .join('\\n');
      })()`)
          );

        const pageOrder = await sig();

        await client.evalJS(`(function(){
        var b = document.getElementById('cp-alphabetize-btn');
        if (b) b.click();
        return 'ok';
      })()`);
        await client.sleep(1200);
        const sortedOrder = await sig();

        const summary = asJson(
          await client.evalJS(`(function(){
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        // data-cp-brand is the brand the panel sorted on. The raw
        // data-product-brand is not: a sub-brand folded into its house would make
        // this group by a value the sort never used, and a genuinely broken order
        // would look like a set of short runs.
        function brandOf(r) {
          return r.getAttribute('data-cp-brand') || r.getAttribute('data-product-brand') || '';
        }
        var collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
        var runs = [], current = null;
        var descending = null;
        rows.forEach(function(r){
          var brand = brandOf(r);
          var n = r.querySelector('.information-data .product-name');
          var name = (n ? n.textContent.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\\s+/g, ' ').trim() : '') || (r.getAttribute('data-name') || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\\s+/g, ' ').trim();
          if (!current || current.brand !== brand) { current = { brand: brand, last: null, count: 0 }; runs.push(current); }
          // Compare with the same collator src/model/sort.js uses. A raw
          // greater-than is a different ordering: "Clown Car" sorts before
          // "CP Hoi Polloi" case-insensitively but after it in ASCII, so the
          // assertion would report a defect in correct output.
          if (current.last !== null && collator.compare(current.last, name) > 0 && !descending) {
            descending = current.brand + ': ' + current.last + ' before ' + name;
          }
          current.last = name;
          current.count++;
        });
        // Sorted output must have one contiguous run per brand. A brand that
        // appears, is interrupted, then appears again is out of order even when
        // each run ascends internally.
        var seen = {}, repeated = null;
        for (var i = 0; i < runs.length; i++) {
          if (seen[runs[i].brand]) { repeated = runs[i].brand; break; }
          seen[runs[i].brand] = true;
        }
        return JSON.stringify({rows: rows.length, runs: runs.length, descending: descending, repeated: repeated});
      })()`)
        );

        suite.assert(
          summary.rows === pageOrder.split('\n').length,
          'sorting keeps every row',
          summary.rows + ' rows'
        );
        suite.assert(sortedOrder !== pageOrder, 'clicking Alphabetize changes the order');
        suite.assert(
          !summary.descending,
          'names ascend within every brand run',
          summary.descending || summary.runs + ' runs'
        );
        suite.assert(
          !summary.repeated,
          'each brand forms one contiguous run',
          summary.repeated || summary.runs + ' runs'
        );

        await client.evalJS(`(function(){
        var b = document.getElementById('cp-alphabetize-btn');
        if (b) b.click();
        return 'ok';
      })()`);
        await client.sleep(1200);
        const restored = await sig();
        suite.assert(restored === pageOrder, 'clicking again restores the original order');
      }

      // --- auto-load -------------------------------------------------------
      suite.section('auto-loads the whole listing');
      {
        const loaded = asJson(
          await client.evalJS(`(async function(){
        for (var i = 0; i < 30; i++) {
          var n = document.querySelectorAll('#grouped-list tr.deals-card').length;
          if (n > 20) break;
          await new Promise(function(r){ setTimeout(r, 1000); });
        }
        return JSON.stringify({
          rows: document.querySelectorAll('#grouped-list tr.deals-card').length,
          count: (document.querySelector('.cp-overall-count') || {}).textContent || ''
        });
      })()`)
        );
        suite.assert(
          loaded.rows > 20,
          'more than the first page of rows is loaded',
          String(loaded.rows)
        );
        suite.assert(
          /\d+\/\d+/.test(loaded.count),
          'panel count reflects the loaded rows',
          loaded.count
        );
      }

      // --- hiding is durable -----------------------------------------------
      suite.section('hidden rows are marked, not removed');
      {
        const hide = asJson(
          await client.evalJS(`(function(){
        var item = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item');
        var cb = item && item.querySelector('input[type="checkbox"]');
        if (cb) cb.click();
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        return JSON.stringify({
          inDom: rows.length,
          marked: document.querySelectorAll('#grouped-list tr.deals-card.cp-row-hidden').length,
          attr: document.querySelectorAll('[data-cp-hidden="1"]').length,
          rule: !!document.getElementById('cigarpage-filter-hide-rule'),
          visible: rows.filter(function(r){ return getComputedStyle(r).display !== 'none'; }).length
        });
      })()`)
        );
        suite.assert(hide.inDom > 0, 'rows stay in the DOM when filtered out', String(hide.inDom));
        suite.assert(hide.marked > 0, 'filtered rows carry the hide class', String(hide.marked));
        suite.assert(
          hide.attr === hide.marked,
          'hide class and attribute agree',
          hide.marked + ' vs ' + hide.attr
        );
        suite.assert(hide.rule, 'the hide stylesheet is installed');
        await client.evalJS(`(function(){
        var item = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item');
        var cb = item && item.querySelector('input[type="checkbox"]');
        if (cb && !cb.checked) cb.click();
        return 'ok';
      })()`);
        await client.sleep(400);
      }

      // --- details are injected, not toggled --------------------------------
      suite.section('details include blend info and description');
      {
        await client.evalJS(`(function(){
        var b = document.getElementById('cp-details-btn');
        if (b) b.click();
        return 'ok';
      })()`);
        await client.sleep(700);

        const details = asJson(
          await client.evalJS(`(function(){
        var block = document.querySelector('.cp-injected-details');
        if (!block) return JSON.stringify({blocks: 0});
        var labels = Array.prototype.map.call(block.querySelectorAll('dt'), function(dt){ return dt.textContent.trim(); });
        var values = Array.prototype.map.call(block.querySelectorAll('dd'), function(dd){ return dd.textContent.trim(); });
        return JSON.stringify({
          blocks: document.querySelectorAll('.cp-injected-details').length,
          labels: labels,
          hasDescription: !!block.querySelector('.cp-injected-details-description'),
          emptyValues: values.filter(function(v){ return !v; }).length
        });
      })()`)
        );

        suite.assert(details.blocks > 0, 'details blocks were injected', String(details.blocks));
        suite.assert(
          details.labels.indexOf('SKU') !== -1,
          'the SKU is included',
          details.labels.join(',')
        );
        suite.assert(
          details.labels.length > 1,
          'blend fields are included, not just the description',
          details.labels.join(',')
        );
        suite.assert(details.hasDescription, 'the description is included');
        suite.assert(details.emptyValues === 0, 'no field is blank', String(details.emptyValues));

        await client.evalJS(`(function(){
        var b = document.getElementById('cp-details-btn');
        if (b) b.click();
        return 'ok';
      })()`);
        await client.sleep(500);
        const afterCollapse = asJson(
          await client.evalJS(
            `JSON.stringify({blocks: document.querySelectorAll('.cp-injected-details').length})`
          )
        );
        suite.assert(
          afterCollapse.blocks === 0,
          'clicking again removes them',
          String(afterCollapse.blocks)
        );
      }

      // --- brand casing -----------------------------------------------------
      suite.section('brands are shown in proper case');
      {
        const brands = await brandLabels(client);
        const lowercase = brands.filter(name => name === name.toLowerCase() && /[a-z]/.test(name));
        suite.assert(
          lowercase.length === 0,
          'no brand is displayed in all lowercase',
          lowercase.slice(0, 5).join(',')
        );
        const screaming = brands.filter(
          name => name.length > 6 && name === name.toUpperCase() && /[A-Z]/.test(name)
        );
        suite.assert(
          screaming.length === 0,
          'no long brand is displayed in all caps',
          screaming.slice(0, 5).join(',')
        );
      }
    } // end deal-list-dependent sections

    // --- a large sale loads completely ------------------------------------
    // Runs last because it is the slowest: 40-plus pages plus the catalog index.
    // This asserts the pager did the work, so it must not be satisfiable by the
    // feed backfill: a group that advertises more products than it renders would
    // otherwise pass even if the walk stopped after one page.
    if (!PAGES.bigSale) {
      suite.skip(
        'a large sale page loads every product',
        'no deal-list sale with at least ' +
          BIG_SALE_MIN_PRODUCTS +
          ' advertised products in the feed' +
          (PAGES.bigSaleError ? ' (' + PAGES.bigSaleError + ')' : '')
      );
      suite.skip('a URL with ?page= still loads every product', 'no large sale target');
    } else {
      const bigSaleSlug = String(PAGES.bigSale).replace(/^.*\//, '');
      const bigSaleCounts = await feedCounts(client);
      const bigSaleGroup = bigSaleCounts.find(entry => entry.group === bigSaleSlug);
      const expected = bigSaleGroup ? bigSaleGroup.n : null;

      await injectFresh(client, PAGES.bigSale, 4000);
      suite.section('a large sale page loads every product');
      {
        suite.assert(
          !!bigSaleGroup,
          'the sale is in the deals feed',
          bigSaleGroup ? String(bigSaleGroup.n) : 'missing'
        );

        await waitForRowCount(client, '#grouped-list tr.deals-card', expected, 14);

        const loaded = asJson(
          await client.evalJS(`(function(){
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var keys = rows.map(function(r){ return r.getAttribute('data-member-price-sku'); });
        var unnamed = rows.filter(function(r){ var el = r.querySelector('.product-name'); return !(el && el.textContent.trim()); }).length;
        var backfilled = rows.filter(function(r){ return r.classList.contains('cp-row-feed-only'); }).length;
        return JSON.stringify({
          rows: rows.length,
          unique: new Set(keys).size,
          unnamed: unnamed,
          backfilled: backfilled,
          count: (document.querySelector('.cp-overall-count') || {}).textContent || '',
          fill: window.__cpListingFill || null
        });
      })()`)
        );

        suite.assert(
          loaded.rows === expected,
          'every advertised product is present',
          'feed=' + expected + ' rows=' + loaded.rows
        );
        suite.assert(
          loaded.unique === loaded.rows,
          'no product appears twice',
          loaded.unique + ' unique of ' + loaded.rows
        );
        suite.assert(loaded.unnamed === 0, 'every row has a product name', String(loaded.unnamed));
        // The walk itself must have reached the end of the listing. A row count alone
        // cannot show this: the feed backfill adds products the pages never rendered,
        // so a walk truncated by a page cap would still reach the advertised total.
        // The fill reports how it ended, and only these two states mean complete.
        const fill = loaded.fill;
        suite.assert(
          fill && (fill.finish === 'end-of-listing' || fill.finish === 'feed-complete'),
          'the walk reached the end of the listing, not a page cap',
          fill
            ? fill.finish +
                ' after ' +
                fill.pagesWalked +
                ' page(s) from ' +
                fill.startRows +
                ' rows'
            : 'no fill report'
        );
        suite.assert(
          fill && fill.startRows < (fill.expected || Infinity),
          'the fill began before the listing was already complete',
          fill ? 'startRows=' + fill.startRows + ' expected=' + fill.expected : 'no fill report'
        );
        suite.assert(
          /\d+\/\d+/.test(loaded.count),
          'the panel reports the full count',
          loaded.count
        );
        suite.assert(
          Number(loaded.count.split('/')[1]) === expected,
          'the panel total matches the feed',
          loaded.count + ' vs ' + expected
        );
      }

      // --- a paged URL still loads the whole listing ------------------------
      // Compared against the clean-load total for the same page, not a literal: the
      // requirement is "a paged start reaches the same listing", and the absolute
      // number is a fact about today's sale.
      suite.section('a URL with ?page= still loads every product');
      {
        const pagedUrl = PAGES.bigSale + '?page=' + PAGED_PAGE;
        const pagedSearch = await inject(client, pagedUrl, 4000);
        await waitForRowCount(client, '#grouped-list tr.deals-card', expected, 12);

        const paged = asJson(
          await client.evalJS(`(function(){
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var keys = rows.map(function(r){ return r.getAttribute('data-member-price-sku'); });
        var fill = window.__cpListingFill || {};
        return JSON.stringify({rows: rows.length, unique: new Set(keys).size, startPage: fill.startPage});
      })()`)
        );
        const expectedStart = String(pagedSearch).includes('page=' + PAGED_PAGE) ? 1 : 2;
        suite.assert(
          paged.startPage === expectedStart,
          'the recovery walk starts from the page the document actually opened',
          'startPage=' + paged.startPage + ', expected=' + expectedStart + ', query=' + pagedSearch
        );
        suite.assert(
          paged.unique === paged.rows,
          'no duplicates after a paged start',
          paged.unique + ' unique of ' + paged.rows
        );
        // The clean load already reached this total; a paged start that only fetched
        // pages after the current one would come in under it.
        suite.assert(
          paged.rows === expected,
          'a paged start reaches the same total as a clean load',
          'paged=' + paged.rows + ' clean=' + expected
        );
      }
    } // end big-sale section

    // --- cart hygiene ----------------------------------------------------
    // This suite never adds a line, so the assertion is a delta against the count
    // taken before the run. Asserting the cart is empty failed on any developer
    // whose own cart was not, which says nothing about this script.
    suite.section('cart hygiene');
    {
      const after = await settledCartLines(client);
      if (after === null || CART_LINES_AT_START === null) {
        suite.skip(
          'the run left the cart as it found it',
          'cart unreadable before or after the run'
        );
      } else {
        suite.assert(
          after === CART_LINES_AT_START,
          'the run left the cart as it found it',
          'start=' + CART_LINES_AT_START + ' end=' + after
        );
      }
    }
  } catch (err) {
    suite.assert(false, 'suite crashed', err && err.message ? err.message : String(err));
  } finally {
    client.stop();
  }

  console.log(suite.summary());
  process.exitCode = suite.failures === 0 ? 0 : 1;
}

if (require.main === module) {
  main().catch(err => {
    console.error('live suite failed:', err && err.message ? err.message : err);
    process.exitCode = 1;
  });
}

module.exports = { main };
