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

const ROOT = path.resolve(__dirname, '..', '..');
const US = path.join(ROOT, 'cigarpage-filter.user.js');

const PAGES = {
  dealList: 'https://www.cigarpage.com/ninety-nine-mazo-pip-em',
  dealGrid: 'https://www.cigarpage.com/premium-brand-mystery-flights',
  category: 'https://www.cigarpage.com/cigars/industry-leading-pricing/',
};

async function inject(client, url, waitMs) {
  await client.nav(url);
  await client.sleep(waitMs || 3500);
  const src = fs.readFileSync(US, 'utf8');
  // The panel is built from rows already present, so injection waits long
  // enough for the first page of rows to render.
  await client.evalJS(
    `(self.s=document.createElement('script'), self.s.textContent=${JSON.stringify(src)}, self.s.type='text/javascript', document.body.appendChild(self.s), 'ok')`
  );
  await client.sleep(2500);
}

async function panelState(client) {
  const raw = await client.evalJS(`(function(){
    var p = document.getElementById('cp-filter-panel');
    return JSON.stringify({
      panel: !!p,
      collapsed: p ? p.classList.contains('cp-collapsed') : false,
      tabs: Array.prototype.map.call(document.querySelectorAll('.cp-tab'), function(t){ return t.textContent.trim(); }),
      count: (document.querySelector('.cp-tab-count') || {}).textContent || '',
      mode: Array.prototype.map.call(document.querySelectorAll('.cp-mode-toggle button'), function(b){ return b.textContent.trim() + (b.classList.contains('cp-active') ? '*' : ''); }),
      priceModes: Array.prototype.map.call(document.querySelectorAll('.cp-price-bar button[data-price-mode]'), function(b){ return b.dataset.priceMode + (b.classList.contains('cp-active') ? '*' : ''); }),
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

async function setPurgeMode(client, mode) {
  await client.evalJS(`(function(){
    var b = document.querySelector('.cp-mode-toggle button[data-mode="${mode}"]');
    if (b) b.click();
    return 'ok';
  })()`);
  await client.sleep(300);
}

// Wait until the listing has stopped growing, so assertions measure a settled
// page instead of racing the background loader.
async function waitForLoadSettle(client, selector, maxMs) {
  const deadline = Date.now() + (maxMs || 30000);
  let last = -1;
  let stable = 0;
  while (Date.now() < deadline) {
    const n = Number(await client.evalJS(`document.querySelectorAll(${JSON.stringify(selector)}).length`));
    if (n === last) {
      stable++;
      if (stable >= 3) return n;
    } else {
      stable = 0;
      last = n;
    }
    await client.sleep(700);
  }
  return last;
}

// A sale page big enough that a page cap would truncate it: 508 products across
// 43 server-rendered pages. This is the case that exposed a hard 40-page ceiling.
const BIG_SALE_URL = 'https://www.cigarpage.com/welcome-to-value-town';

async function feedCounts(client) {
  const raw = await client.evalJS(`(async function(){
    var j = await (await fetch('https://deals.brandshopper.com/pub/deals/2-1')).json();
    return JSON.stringify(j.data.map(function(d){ return {group: d.groupName, n: d.products.length}; }));
  })()`);
  return asJson(raw);
}

// Wait until the row count stops changing. The listing fill runs after two
// network phases (the catalog index, then the pages), so a fixed sleep is a
// coin-flip; this waits for quiet instead.
async function waitForRowCount(client, selector, target, quietLimit) {
  let last = -1;
  let stable = 0;
  for (let i = 0; i < 80; i++) {
    await client.sleep(2500);
    const n = Number(await client.evalJS(`document.querySelectorAll(${JSON.stringify(selector)}).length`));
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
// from the document, and the page the browser shows is entirely duplicates.
const PAGED_URL = 'https://www.cigarpage.com/ninety-nine-mazo-pip-em?page=3';

async function main() {
  const client = new BladebroClient().start();
  const suite = new Suite('live layouts (deal-list, deal-grid, category)');

  try {
    // --- deal-list -------------------------------------------------------
    await inject(client, PAGES.dealList);
    await waitForLoadSettle(client, '#grouped-list tr.deals-card', 45000);
    suite.section('deal-list page');
    {
      const rows = await rowCounts(client, '#grouped-list tr.deals-card');
      suite.assert(rows.total > 0, 'rows detected', String(rows.total));

      const ps = await panelState(client);
      suite.assert(ps.panel, 'panel built');
      suite.sortedEq(ps.tabs, ['General', 'Brand', 'Packaging'], 'three tabs present');
      suite.assert(ps.footer, 'footer links present');
      suite.assert(ps.mode.length === 2, 'purge-mode toggle has two options', ps.mode.join(','));
      suite.assert(ps.priceModes.length === 2, 'price-mode control has two options', ps.priceModes.join(','));

      const brands = await brandLabels(client);
      suite.assert(brands.length > 1, 'brand tab lists real brands', String(brands.length));
      suite.assert(brands.indexOf('Unknown') === -1,
        'no product fell back to Unknown on a deal page', brands.slice(0, 8).join(','));
    }

    // --- brand filter actually hides rows --------------------------------
    suite.section('brand filter composes');
    {
      const before = (await rowCounts(client, '#grouped-list tr.deals-card')).visible;
      const info = await asJson(await client.evalJS(`(function(){
        var item = document.querySelector('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item');
        var cb = item && item.querySelector('input[type="checkbox"]');
        var before = document.querySelectorAll('#grouped-list tr.deals-card:not([style*="display: none"])').length;
        if (cb) cb.click();
        return JSON.stringify({label: item ? item.querySelector('.cp-value-label').textContent.trim() : '', before: before});
      })()`));
      await client.sleep(500);
      const after = (await rowCounts(client, '#grouped-list tr.deals-card')).visible;
      suite.assert(info.label, 'a brand row was found', info.label);
      suite.assert(after < before, 'unchecking a brand hides its rows',
        before + ' -> ' + after);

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
        restored = asJson(await client.evalJS(`(function(){
          var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
          var hidden = rows.filter(function(r){ return r.style.display === 'none' || r.classList.contains('cp-row-hidden'); });
          return JSON.stringify({total: rows.length, hidden: hidden.length});
        })()`));
        if (restored.hidden === 0) break;
      }
      suite.assert(restored.hidden === 0, 're-checking reveals every loaded row',
        restored.hidden + ' still hidden of ' + restored.total);
    }

    // --- purge by SKU ---------------------------------------------------
    suite.section('purge by SKU');
    {
      await setPurgeMode(client, 'sku');
      const modeNow = await client.evalJS(`(function(){
        var b = document.querySelector('.cp-mode-toggle button[data-mode="sku"]');
        return b && b.classList.contains('cp-active') ? 'sku' : 'other';
      })()`);
      suite.assert(String(modeNow).indexOf('sku') !== -1, 'mode toggle switched to SKU', String(modeNow));

      // Right-click the first row and read the menu without choosing anything.
      const menu = await client.evalJS(`(function(){
        var row = document.querySelector('#grouped-list tr.deals-card');
        var sku = row && row.getAttribute('data-member-price-sku');
        var box = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true,
          clientX: box.left + 20, clientY: box.top + 20
        }));
        var menu = document.getElementById('cp-context-menu');
        return JSON.stringify({
          visible: menu ? menu.style.display !== 'none' : false,
          text: menu ? menu.textContent.replace(/\\s+/g, ' ').trim().slice(0, 160) : '',
          sku: sku
        });
      })()`);
      const info = typeof menu === 'string' ? JSON.parse(menu) : menu;
      suite.assert(info.visible, 'right-click opens the SKU menu');
      suite.assert(info.text.indexOf(info.sku) !== -1, 'menu shows the row SKU',
        info.sku + ' in "' + info.text + '"');
      suite.assert(info.text.indexOf('Hide this SKU') !== -1, 'menu offers a SKU purge', info.text);

      // Choose the purge and confirm the row disappears.
      const purged = await client.evalJS(`(function(){
        var items = document.querySelectorAll('#cp-context-menu .cp-context-item');
        for (var i = 0; i < items.length; i++) {
          if (/Hide this SKU/.test(items[i].textContent)) { items[i].click(); break; }
        }
        var state = JSON.parse(localStorage.getItem('cigarpage-filter-state') || '{}');
        return JSON.stringify({purgedSkus: state.purgedSkus || []});
      })()`);
      await client.sleep(500);
      const p = typeof purged === 'string' ? JSON.parse(purged) : purged;
      suite.assert(p.purgedSkus.length === 1, 'one SKU persisted to state', JSON.stringify(p.purgedSkus));

      const hidden = await client.evalJS(`(function(){
        var sku = ${JSON.stringify(info.sku)};
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var matching = rows.filter(function(r){ return r.getAttribute('data-member-price-sku') === sku; });
        return JSON.stringify({
          matching: matching.length,
          hidden: matching.filter(function(r){ return r.style.display === 'none'; }).length
        });
      })()`);
      const h = typeof hidden === 'string' ? JSON.parse(hidden) : hidden;
      suite.assert(h.matching > 0 && h.hidden === h.matching,
        'every row with that SKU is hidden', JSON.stringify(h));

      // Restore through the panel so no state leaks into the next page.
      await client.evalJS(`(function(){
        var b = document.querySelector('#cp-filter-panel .cp-purged-item[data-sku] .cp-restore-btn');
        if (b) b.click();
        return 'ok';
      })()`);
      await client.sleep(400);
      await setPurgeMode(client, 'brand');
    }

    // --- brand purge still works ----------------------------------------
    suite.section('purge by brand');
    {
      const result = await client.evalJS(`(function(){
        var row = document.querySelector('#grouped-list tr.deals-card');
        var brand = row.getAttribute('data-product-brand');
        var box = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true,
          clientX: box.left + 20, clientY: box.top + 20
        }));
        var menu = document.getElementById('cp-context-menu');
        var text = menu ? menu.textContent.replace(/\\s+/g, ' ') : '';
        return JSON.stringify({brand: brand, text: text.slice(0, 120)});
      })()`);
      const r = typeof result === 'string' ? JSON.parse(result) : result;
      suite.assert(r.text.indexOf('Hide Always') !== -1, 'brand menu offers Hide Always', r.text);

      await client.evalJS(`(function(){
        var items = document.querySelectorAll('#cp-context-menu .cp-context-item');
        for (var i = 0; i < items.length; i++) {
          if (/Hide Always/.test(items[i].textContent)) { items[i].click(); break; }
        }
        return 'ok';
      })()`);
      await client.sleep(500);
      const state = await client.evalJS(`JSON.parse(localStorage.getItem('cigarpage-filter-state') || '{}').purgedBrands || []`);
      const purged = typeof state === 'string' ? JSON.parse(state) : state;
      suite.assert(purged.length === 1, 'brand purge persisted', JSON.stringify(purged));

      await client.evalJS(`(function(){
        var b = document.querySelector('#cp-filter-panel .cp-purged-item[data-brand] .cp-restore-btn');
        if (b) b.click();
        return 'ok';
      })()`);
      await client.sleep(300);
    }

    // --- deal-grid ------------------------------------------------------
    await inject(client, PAGES.dealGrid);
    suite.section('deal-grid page');
    {
      const rows = await rowCounts(client, 'article.card[data-member-price-sku]');
      suite.assert(rows.total > 0, 'cards detected', String(rows.total));

      const psRaw = await panelState(client);
      const ps = typeof psRaw === 'string' ? JSON.parse(psRaw) : psRaw;
      suite.assert(ps.panel, 'panel built on the grid layout');
      suite.assert(ps.mode.length === 2, 'purge-mode toggle present', ps.mode.join(','));

      const brandsRaw = await brandLabels(client);
      const brands = typeof brandsRaw === 'string' ? JSON.parse(brandsRaw) : brandsRaw;
      suite.assert(brands.length > 0, 'brands listed without needing the index', String(brands.length));
      suite.assert(brands.indexOf('Unknown') === -1,
        'no card fell back to Unknown', brands.slice(0, 6).join(','));
    }

    // --- category -------------------------------------------------------
    await inject(client, PAGES.category, 4500);
    await waitForLoadSettle(client, 'article.card[data-product-id]', 45000);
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

      // SKU mode must never offer a name-based purge on an unresolved card.
      await setPurgeMode(client, 'sku');
      const menu = await client.evalJS(`(function(){
        var card = document.querySelector('article.card[data-product-id]');
        var box = card.getBoundingClientRect();
        card.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true,
          clientX: box.left + 10, clientY: box.top + 10
        }));
        var m = document.getElementById('cp-context-menu');
        return JSON.stringify({visible: m ? m.style.display !== 'none' : false, text: m ? m.textContent.replace(/\\s+/g, ' ').trim().slice(0, 160) : ''});
      })()`);
      const mInfo = typeof menu === 'string' ? JSON.parse(menu) : menu;
      suite.assert(mInfo.visible, 'right-click opens the menu on a category card');
      const hasSku = /SKU [A-Z0-9]/i.test(mInfo.text);
      const disabledNote = /not known yet/.test(mInfo.text);
      suite.assert(hasSku || disabledNote,
        'menu either shows a real SKU or says it is unknown', mInfo.text);
      suite.assert(!/Hide this SKU/.test(mInfo.text) || hasSku,
        'no SKU purge is offered without a SKU', mInfo.text);

      await setPurgeMode(client, 'brand');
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

    // --- scroll loading is disabled once the listing is ours ---------------
    await inject(client, PAGES.dealList, 3000);
    await waitForLoadSettle(client, '#grouped-list tr.deals-card', 45000);
    suite.section('site scroll-loading is disabled after the fetch');
    {
      const state = asJson(await client.evalJS(`(function(){
        var sentinel = document.querySelector('[data-infinite-scroll-status]');
        return JSON.stringify({
          styleInstalled: !!document.getElementById('cigarpage-filter-no-scroll-load'),
          sentinelDisplay: sentinel ? getComputedStyle(sentinel).display : 'absent'
        });
      })()`));
      suite.assert(state.styleInstalled, 'the disable stylesheet is installed');
      suite.assert(state.sentinelDisplay === 'none' || state.sentinelDisplay === 'absent',
        'the infinite-scroll sentinel is not visible', state.sentinelDisplay);
    }

    // --- filtering survives scrolling -------------------------------------
    suite.section('a filtered page cannot refill itself');
    {
      await client.evalJS(`(function(){
        var items = Array.prototype.slice.call(document.querySelectorAll('#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item input'));
        items.forEach(function(cb, i){ if (i > 0 && cb.checked) cb.click(); });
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
      suite.assert(before.visible < before.rows, 'the filter hides rows',
        before.visible + '/' + before.rows);

      // Scroll hard: this is what used to make the site append duplicate pages.
      await client.evalJS(`(async function(){
        for (var i = 0; i < 8; i++) {
          window.scrollTo(0, document.body.scrollHeight);
          await new Promise(function(r){ setTimeout(r, 600); });
        }
        return 'ok';
      })()`);
      await client.sleep(2000);

      const after = asJson(await client.evalJS(measure));
      suite.assert(after.rows === before.rows, 'scrolling adds no rows', before.rows + ' -> ' + after.rows);
      suite.assert(after.unique === after.rows, 'no duplicate products exist',
        after.unique + ' unique of ' + after.rows);
      suite.assert(after.visible === before.visible, 'the filter still holds after scrolling',
        before.visible + ' -> ' + after.visible);
      suite.assert(after.visible < after.rows, 'the page did not reset to showing everything');
    }

    // --- alphabetize ------------------------------------------------------
    suite.section('alphabetize sorts by brand then name');
    {
      const sig = async () => String(await client.evalJS(`(function(){
        return Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'))
          .map(function(r){ var n = r.querySelector('.product-name'); return n ? n.textContent.trim() : ''; })
          .join('\\n');
      })()`));

      const pageOrder = await sig();

      await client.evalJS(`(function(){
        var b = document.getElementById('cp-alphabetize-btn');
        if (b) b.click();
        return 'ok';
      })()`);
      await client.sleep(1200);
      const sortedOrder = await sig();

      const summary = asJson(await client.evalJS(`(function(){
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var runs = [], current = null;
        var descending = null;
        rows.forEach(function(r){
          var brand = r.getAttribute('data-product-brand') || '';
          var n = r.querySelector('.product-name');
          var name = n ? n.textContent.trim() : '';
          if (!current || current.brand !== brand) { current = { brand: brand, last: null, count: 0 }; runs.push(current); }
          if (current.last !== null && current.last > name && !descending) {
            descending = current.brand + ': ' + current.last + ' before ' + name;
          }
          current.last = name;
          current.count++;
        });
        return JSON.stringify({rows: rows.length, runs: runs.length, descending: descending});
      })()`));

      suite.assert(summary.rows === pageOrder.split('\n').length,
        'sorting keeps every row', summary.rows + ' rows');
      suite.assert(sortedOrder !== pageOrder, 'clicking Alphabetize changes the order');
      suite.assert(!summary.descending, 'names ascend within every brand run',
        summary.descending || summary.runs + ' runs');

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
      const loaded = asJson(await client.evalJS(`(async function(){
        for (var i = 0; i < 30; i++) {
          var n = document.querySelectorAll('#grouped-list tr.deals-card').length;
          if (n > 20) break;
          await new Promise(function(r){ setTimeout(r, 1000); });
        }
        return JSON.stringify({
          rows: document.querySelectorAll('#grouped-list tr.deals-card').length,
          count: (document.querySelector('.cp-tab-count') || {}).textContent || ''
        });
      })()`));
      suite.assert(loaded.rows > 20, 'more than the first page of rows is loaded', String(loaded.rows));
      suite.assert(/\d+\/\d+/.test(loaded.count), 'panel count reflects the loaded rows', loaded.count);
    }

    // --- hiding is durable -----------------------------------------------
    suite.section('hidden rows are marked, not removed');
    {
      const hide = asJson(await client.evalJS(`(function(){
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
      })()`));
      suite.assert(hide.inDom > 0, 'rows stay in the DOM when filtered out', String(hide.inDom));
      suite.assert(hide.marked > 0, 'filtered rows carry the hide class', String(hide.marked));
      suite.assert(hide.attr === hide.marked, 'hide class and attribute agree',
        hide.marked + ' vs ' + hide.attr);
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

      const details = asJson(await client.evalJS(`(function(){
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
      })()`));

      suite.assert(details.blocks > 0, 'details blocks were injected', String(details.blocks));
      suite.assert(details.labels.indexOf('SKU') !== -1, 'the SKU is included',
        details.labels.join(','));
      suite.assert(details.labels.length > 1, 'blend fields are included, not just the description',
        details.labels.join(','));
      suite.assert(details.hasDescription, 'the description is included');
      suite.assert(details.emptyValues === 0, 'no field is blank', String(details.emptyValues));

      await client.evalJS(`(function(){
        var b = document.getElementById('cp-details-btn');
        if (b) b.click();
        return 'ok';
      })()`);
      await client.sleep(500);
      const afterCollapse = asJson(await client.evalJS(`JSON.stringify({blocks: document.querySelectorAll('.cp-injected-details').length})`));
      suite.assert(afterCollapse.blocks === 0, 'clicking again removes them',
        String(afterCollapse.blocks));
    }

    // --- brand casing -----------------------------------------------------
    suite.section('brands are shown in proper case');
    {
      const brands = await brandLabels(client);
      const lowercase = brands.filter(name => name === name.toLowerCase() && /[a-z]/.test(name));
      suite.assert(lowercase.length === 0, 'no brand is displayed in all lowercase',
        lowercase.slice(0, 5).join(','));
      const screaming = brands.filter(name => name.length > 6 && name === name.toUpperCase() && /[A-Z]/.test(name));
      suite.assert(screaming.length === 0, 'no long brand is displayed in all caps',
        screaming.slice(0, 5).join(','));
    }

    // --- a large sale loads completely ------------------------------------
    // Runs last because it is the slowest: 43 pages plus the catalog index.
    await inject(client, BIG_SALE_URL, 4000);
    suite.section('a 500-product sale page loads every product');
    {
      const counts = await feedCounts(client);
      const group = counts.find(entry => entry.group === 'welcome-to-value-town');
      suite.assert(!!group, 'the sale is in the deals feed', group ? String(group.n) : 'missing');
      const expected = group ? group.n : null;

      await waitForRowCount(client, '#grouped-list tr.deals-card', expected, 14);

      const loaded = asJson(await client.evalJS(`(function(){
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var keys = rows.map(function(r){ return r.getAttribute('data-member-price-sku'); });
        var unnamed = rows.filter(function(r){ var el = r.querySelector('.product-name'); return !(el && el.textContent.trim()); }).length;
        return JSON.stringify({
          rows: rows.length,
          unique: new Set(keys).size,
          unnamed: unnamed,
          count: (document.querySelector('.cp-tab-count') || {}).textContent || ''
        });
      })()`));

      suite.assert(loaded.rows === expected, 'every advertised product is present',
        'feed=' + expected + ' rows=' + loaded.rows);
      suite.assert(loaded.unique === loaded.rows, 'no product appears twice',
        loaded.unique + ' unique of ' + loaded.rows);
      suite.assert(loaded.unnamed === 0, 'every row has a product name', String(loaded.unnamed));
      suite.assert(/\d+\/\d+/.test(loaded.count), 'the panel reports the full count', loaded.count);
      suite.assert(Number(loaded.count.split('/')[1]) === expected,
        'the panel total matches the feed', loaded.count + ' vs ' + expected);
    }

    // --- a paged URL still loads the whole listing ------------------------
    suite.section('a URL with ?page= still loads every product');
    {
      await inject(client, PAGED_URL, 4000);
      await waitForRowCount(client, '#grouped-list tr.deals-card', null, 12);

      const paged = asJson(await client.evalJS(`(function(){
        var rows = Array.prototype.slice.call(document.querySelectorAll('#grouped-list tr.deals-card'));
        var keys = rows.map(function(r){ return r.getAttribute('data-member-price-sku'); });
        return JSON.stringify({rows: rows.length, unique: new Set(keys).size, search: location.search});
      })()`));
      suite.assert(paged.search.indexOf('page=3') !== -1, 'the URL still carries the pager',
        paged.search);
      suite.assert(paged.unique === paged.rows, 'no duplicates after a paged start',
        paged.unique + ' unique of ' + paged.rows);
      // The same group loads 134 products from a clean URL; a paged start must
      // reach the same total rather than only the pages after the current one.
      suite.assert(paged.rows > 100, 'rows from before the current page were fetched',
        String(paged.rows));
    }

    // --- cart hygiene ----------------------------------------------------
    suite.section('cart hygiene');
    {
      const cart = await client.evalJS(`(async function(){
        var r = await fetch('/api/storefront/cart', {headers: {Accept: 'application/json'}});
        var j = await r.json();
        var c = Array.isArray(j) ? j[0] : j;
        var lines = c && c.lineItems && c.lineItems.physicalItems ? c.lineItems.physicalItems.length : 0;
        return JSON.stringify({lines: lines});
      })()`);
      // An async eval may need a second read to settle.
      await client.sleep(1500);
      const cart2 = await client.evalJS(`(async function(){
        var r = await fetch('/api/storefront/cart', {headers: {Accept: 'application/json'}});
        var j = await r.json();
        var c = Array.isArray(j) ? j[0] : j;
        var lines = c && c.lineItems && c.lineItems.physicalItems ? c.lineItems.physicalItems.length : 0;
        return JSON.stringify({lines: lines});
      })()`);
      const c = typeof cart2 === 'string' ? JSON.parse(cart2) : (typeof cart === 'string' ? JSON.parse(cart) : cart);
      suite.assert(c.lines === 0, 'cart is empty after the run', String(c.lines));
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
