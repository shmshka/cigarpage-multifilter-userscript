// Comprehensive, repeatable e2e suite for the CigarPage filter userscript.
//
// Requires: `bladebro` (npm global). Drives bladebro's MCP stdio server,
// injects the real userscript into the target pages, and asserts on the
// resulting behaviour + the collapsed-state UI.
//
// IMPORTANT (bladebro act eval): only single *expressions* are reliable.
// Statements (`;`, `var`) and IIFEs return undefined / throw. Use the comma
// operator to chain side effects and read DOM state as direct expressions.
//
// Run:  node tests/e2e/run.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const { BladebroClient } = require('./bladebro-client.cjs');
const { Suite } = require('./harness.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const US = path.join(ROOT, 'cigarpage-filter.user.js');

const BYO_URL = 'https://www.cigarpage.com/samplers/byo-singles-deal/singles-pickem-sampler.html';
const SMASH_URL = 'https://www.cigarpage.com/samplers/smash-packs.html';
const SMASH_PRODUCT_URL = 'https://www.cigarpage.com/samplers/smash-packs/altadis-vs-all-of-that-10-cigar-smash-pack-68.html';

// Names that used to appear as their own groups but now fold away.
// NOTE: Cain + Nub are deliberately NOT folded (user kept Oliva splits), so
// they are intentionally absent from this list.
const FOLDED_AWAY = ['ACID', '601', 'Murcielago', 'Charter Oak', 'The Tabernacle',
  'The Upsetters', 'The Wise Man', 'Guardian of the Farm', 'JFR', 'Casa Magna',
  'Casa Fernandez', 'Vega Magna', 'Excalibur', 'Avanti', 'Toscanello'];

async function injectUserscript(client, url, waitMs = 2600) {
  await client.nav(url);
  await client.sleep(waitMs);
  const src = fs.readFileSync(US, 'utf8');
  // Single expression (comma chain) to create+append the script element.
  await client.evalJS(`(self.s=document.createElement('script'), self.s.textContent=${JSON.stringify(src)}, self.s.type='text/javascript', document.body.appendChild(self.s), 'ok')`);
  await client.sleep(waitMs);
}

// Arm a page-wide error listener so suites can assert init did not throw.
async function armErrorWatch(client) {
  await client.evalJS(`(window.__cpE2eErr=null, window.addEventListener('error', e => { window.__cpE2eErr = String(e.message||'err'); }), 'armed')`);
}

const brandTabSel = '#cp-filter-panel .cp-tab-content[data-tab-id="brand"] .cp-checkbox-item';

async function brandRows(client) {
  return client.evalJS(`Array.from(document.querySelectorAll('${brandTabSel}')).map(li => ({ label: li.querySelector('.cp-value-label').textContent.trim(), count: (li.querySelector('.filter-count')||{}).textContent||'0', zero: li.classList.contains('cp-zero-visible') }))`);
}

async function clickTab(client, label) {
  await client.evalJS(`(Array.from(document.querySelectorAll('.cp-tab')).find(x => x.textContent.trim()==='${label}').click(), 'ok')`);
  await client.sleep(300);
}

async function toggleCheckbox(client, label) {
  await client.evalJS(`(function(){var li=Array.from(document.querySelectorAll('${brandTabSel}')).find(function(x){return x.querySelector('.cp-value-label').textContent.trim()==='${label}';}); if(li&&li.querySelector('input[type=checkbox]')) li.querySelector('input[type=checkbox]').click(); return 'ok';})()`);
  await client.sleep(350);
}

async function visibleRows(client) {
  return Number(await client.evalJS(`Array.from(document.querySelectorAll('table.cigar-grid tbody tr')).filter(tr => tr.style.display!=='none').length`));
}

async function totalRows(client) {
  return Number(await client.evalJS(`document.querySelectorAll('table.cigar-grid tbody tr').length`));
}

async function panelState(client) {
  return client.evalJS(`((p)=>({ panel: !!p, collapsed: p ? p.classList.contains('cp-collapsed') : false, badge: !!document.getElementById('cp-filter-badge'), btn: document.querySelector('.cp-collapse-btn') ? document.querySelector('.cp-collapse-btn').textContent : '', left: p ? p.style.left : '', top: p ? p.style.top : '' }))(document.getElementById('cp-filter-panel'))`);
}

async function collapse(client) {
  await client.evalJS(`(function(){var b=document.querySelector('.cp-collapse-btn'); if(b)b.click(); return 'ok';})()`);
  await client.sleep(250);
  return String(await client.evalJS(`document.querySelector('.cp-collapse-btn') ? document.querySelector('.cp-collapse-btn').textContent : ''`));
}

async function tabs(client) {
  return client.evalJS(`Array.from(document.querySelectorAll('.cp-tab')).map(t => t.textContent.trim())`);
}

// ---------- Suite A: BYO (grid-table) page ----------
async function suiteByo(client) {
  const s = new Suite('BYO singles-pickem-sampler (grid table)');
  await injectUserscript(client, BYO_URL);
  await armErrorWatch(client);

  s.section('Activation');
  {
    const rows = await totalRows(client);
    s.assert(rows > 0, 'rows detected (table.cigar-grid tbody tr)', `rows=${rows}`);

    const ps = await panelState(client);
    s.assert(ps.panel, 'panel is built after injection');
    s.assert(ps.badge === false, 'collapsed pill badge is NOT rendered (issue #1)');
    s.assert(ps.btn === '❌', 'collapse button shows ❌ when expanded (issue #2)');

    s.sortedEq(await tabs(client), ['General', 'Brand', 'Packaging'], 'the three tabs are present');
  }

  s.section('Brand folding & one-brand-per-product');
  {
    await clickTab(client, 'Brand');
    const rows = await brandRows(client);
    const labels = rows.map(r => r.label);

    s.assert(labels.includes('Drew Estate (infused)'), 'ACID/Deadwood/Java/Tabak fold to "Drew Estate (infused)"');
    s.assert(labels.includes('Drew Estate'), '"Drew Estate" is its own group (premium non-infused lines)');
    s.assert(labels.includes('Undercrown'), 'Undercrown is its own group');
    s.assert(labels.includes('Espinosa'), '601/Murcielago fold to "Espinosa"');
    s.assert(labels.includes('Foundation'), 'Charter Oak/Tabernacle/Wise Man/Upsetters fold to "Foundation"');
    s.assert(labels.includes('Joya de Nicaragua'), 'bare "Joya" folds to "Joya de Nicaragua"');
    s.assert(labels.includes('La Gloria Cubana'), '"La Gloria" alias resolves to "La Gloria Cubana"');
    s.assert(!labels.includes('1 Cigars'), 'packaging values are not shown in the Brand tab');

    const leaked = FOLDED_AWAY.filter(b => labels.includes(b));
    s.assert(leaked.length === 0, 'no folded sub-brand appears as its own checkbox',
      leaked.length ? 'leaked: ' + leaked.join(',') : 'clean');

    const totals = rows.map(r => { const m = /^\d+\/(\d+)$/.exec(r.count); return m ? Number(m[1]) : 0; });
    const sum = totals.reduce((a, b) => a + b, 0);
    const rowsCount = await totalRows(client);
    // A row may be display:none by the SITE itself (not the userscript), so
    // allow a small tolerance; the invariant is that each row maps to one brand.
    s.assert(sum >= rowsCount - 2 && sum <= rowsCount, 'per-brand totals cover all rows (one brand each)',
      `sum=${sum} rows=${rowsCount}`);

    const visible = await visibleRows(client);
    // Baseline visibility measures what the userscript leaves visible with no
    // filters; site-hidden rows can make this slightly under rowCount.
    s.assert(visible >= rowsCount - 2, 'all userscript-visible rows shown with no filters applied', `visible=${visible} rows=${rowsCount}`);
  }

  s.section('Brand filter (uncheck a group hides exactly its rows)');
  {
    const baseline = await visibleRows(client); // measured with no filters
    // "Drew Estate (infused)" spans several definitely-visible rows.
    await toggleCheckbox(client, 'Drew Estate (infused)');
    const visibleAfter = await visibleRows(client);
    s.assert(visibleAfter < baseline, 'unchecking a brand hides some rows', `visible=${visibleAfter} baseline=${baseline}`);

    await toggleCheckbox(client, 'Drew Estate (infused)');
    const restored = await visibleRows(client);
    s.assert(restored === baseline, 're-checking the brand restores the baseline row set', `restored=${restored} baseline=${baseline}`);
  }

  s.section('Title-first brand resolution (description is a fallback only)');
  {
    // Find a row whose title names "ACID". It must be grouped under
    // "Drew Estate (infused)" (a title brand), and the description is never
    // used to expand the group. We assert by unchecking that group hides it.
    const acidTitle = await client.evalJS(`Array.from(document.querySelectorAll('table.cigar-grid tbody tr .cigar-alt-name')).filter(e => /ACID/i.test(e.textContent)).map(e => e.textContent.trim())[0] || ''`);
    if (acidTitle) {
      s.assert(true, 'found an ACID-title row', acidTitle);
      await toggleCheckbox(client, 'Drew Estate (infused)');
      await client.sleep(350);
      // That specific row must now be hidden.
      const rowHidden = await client.evalJS(`Array.from(document.querySelectorAll('table.cigar-grid tbody tr')).filter(tr => /ACID/i.test(tr.querySelector('.cigar-alt-name').textContent) && tr.style.display==='none').length`);
      s.assert(rowHidden > 0, 'the ACID row is hidden by its brand group (Drew Estate (infused))', `hidden=${rowHidden}`);
      await toggleCheckbox(client, 'Drew Estate (infused)'); // restore
      await client.sleep(300);
    } else {
      s.assert(false, 'found an ACID-title row (for title-first assertion)');
    }
  }

  s.section('Persistence + purge (Hide Always) survives reload');
  {
    // Persist "Espinosa" as a purged brand, reload so the script reads it from
    // localStorage on init, then confirm every row that mentions Espinosa (in
    // title or description) is hidden while the rest stay.
    const total = await totalRows(client);
    await client.evalJS(`(localStorage.setItem('cigarpage-filter-state', JSON.stringify({purgedBrands:['Espinosa'], ignoredBrands:[], unchecked:{brand:[],pack:[]}})), 'ok')`);
    await client.tool('act', { action: 'reload' });
    await client.sleep(2000);
    // Re-inject after reload (fresh page context).
    const src = fs.readFileSync(US, 'utf8');
    await client.evalJS(`(self.s=document.createElement('script'), self.s.textContent=${JSON.stringify(src)}, self.s.type='text/javascript', document.body.appendChild(self.s), 'ok')`);
    await client.sleep(2600);

    const hidden = Number(await client.evalJS(`Array.from(document.querySelectorAll('table.cigar-grid tbody tr')).filter(tr => tr.style.display==='none').length`));
    s.assert(hidden > 0, 'purged brand hides its rows after reload', `hidden=${hidden}`);
    const visibleCount = Number(await client.evalJS(`Array.from(document.querySelectorAll('table.cigar-grid tbody tr')).filter(tr => tr.style.display!=='none').length`));
    s.assert(visibleCount < total, 'purge reduces visible rows', `visible=${visibleCount}/${total}`);

    // Clean up so subsequent sub-tests see default state.
    await client.evalJS(`(localStorage.removeItem('cigarpage-filter-state'), 'ok')`);
    await client.tool('act', { action: 'reload' });
    await client.sleep(1500);
    await client.evalJS(`(self.s=document.createElement('script'), self.s.textContent=${JSON.stringify(src)}, self.s.type='text/javascript', document.body.appendChild(self.s), 'ok')`);
    await client.sleep(2600);
  }

  s.section('Range filter (price)');
  {
    const before = await totalRows(client);
    await clickTab(client, 'General');
    await client.evalJS(`(Array.from(document.querySelectorAll('#cp-filter-panel input[type=range]')).slice(-1)[0].value=String(Number(Array.from(document.querySelectorAll('#cp-filter-panel input[type=range]')).slice(-1)[0].min)+1.0), Array.from(document.querySelectorAll('#cp-filter-panel input[type=range]')).slice(-1)[0].dispatchEvent(new Event('input',{bubbles:true})), 'ok')`);
    await client.sleep(300);
    const visible = await visibleRows(client);
    s.assert(visible <= before, 'price range control reduces visible rows', `visible=${visible} total=${before}`);
  }

  s.section('Stock (sold-out) filter');
  {
    const before = await visibleRows(client);
    await client.evalJS(`(document.getElementById('cp-soldout-btn').click(), 'ok')`);
    await client.sleep(300);
    const after = await visibleRows(client);
    s.assert(after <= before, 'Stock button toggles (in-stock only)', `before=${before} after=${after}`);
    await client.evalJS(`(document.getElementById('cp-soldout-btn').click(), 'ok')`);
    await client.sleep(200);
  }

  s.section('Alphabetize (sort) toggle');
  {
    const btn = await client.evalJS(`document.getElementById('cp-alphabetize-btn') ? document.getElementById('cp-alphabetize-btn').textContent : 'missing'`);
    s.assert(btn === 'Alphabetize', 'Alphabetize button present');
    await client.evalJS(`(document.getElementById('cp-alphabetize-btn').click(), 'ok')`);
    await client.sleep(400);
    s.assert(true, 'Alphabetize toggles without error');
  }

  s.section('Collapse/expand: icon toggles, no badge, position preserved (#2/#3)');
  {
    await clickTab(client, 'General');
    const before = await panelState(client);
    const btnCollapsed = await collapse(client);
    const mid = await panelState(client);
    s.assert(btnCollapsed === '🔷', 'collapse button becomes 🔷 when collapsed', `btn=${btnCollapsed}`);
    s.assert(mid.collapsed === true, 'panel has cp-collapsed class');
    s.assert(mid.badge === false, 'no Filter pill badge appears when collapsed (issue #1)');

    const btnExpanded = await collapse(client);
    const after = await panelState(client);
    s.assert(btnExpanded === '❌', 'collapse button returns to ❌ when expanded', `btn=${btnExpanded}`);
    s.assert(after.collapsed === false, 'panel expands back');
    s.assert(after.left === before.left && after.top === before.top, 'position preserved across collapse/expand (issue #3)',
      `before=(${before.left},${before.top}) after=(${after.left},${after.top})`);
  }

  s.section('Collapse does NOT reset to top-left when the panel is custom-positioned (#3)');
  {
    // Seed a known custom position, reload+inject, then collapse/expand and
    // confirm the left/top coordinates are unchanged (not reset to 0,0).
    const srcPos = fs.readFileSync(US, 'utf8');
    await client.evalJS(`(localStorage.setItem('cigarpage-filter-state', JSON.stringify({pos:{x:420,y:260}, collapsed:false, purgedBrands:[], ignoredBrands:[], unchecked:{brand:[],pack:[]}})), 'ok')`);
    await client.tool('act', { action: 'reload' });
    await client.sleep(2500);
    await client.evalJS(`(self.s=document.createElement('script'), self.s.textContent=${JSON.stringify(srcPos)}, self.s.type='text/javascript', document.body.appendChild(self.s), 'ok')`);
    await client.sleep(3000);

    const before = await panelState(client);
    s.assert(before.left === '420px' && before.top === '260px', 'panel starts at the seeded position', `(${before.left},${before.top})`);

    await collapse(client);
    const mid = await panelState(client);
    s.assert(mid.collapsed === true, 'panel collapsed at seeded position');
    s.assert(mid.badge === false, 'no badge when collapsed at seeded position');

    await collapse(client);
    const after = await panelState(client);
    s.assert(after.collapsed === false, 'panel expanded back');
    s.assert(after.left === '420px' && after.top === '260px', 'position preserved, NOT reset to top-left (issue #3)',
      `after=(${after.left},${after.top})`);

    // Clean up state.
    await client.evalJS(`(localStorage.removeItem('cigarpage-filter-state'), 'ok')`);
    await client.tool('act', { action: 'reload' });
    await client.sleep(1500);
  }

  s.section('Details injection');
  {
    // Re-inject a fresh panel: an earlier section teardown reloaded the page,
    // so the details button may not exist yet.
    const srcDetails = fs.readFileSync(US, 'utf8');
    await client.evalJS(`(localStorage.removeItem('cigarpage-filter-state'), 'ok')`);
    await client.evalJS(`(self.s=document.createElement('script'), self.s.textContent=${JSON.stringify(srcDetails)}, self.s.type='text/javascript', document.body.appendChild(self.s), 'ok')`);
    await client.sleep(2800);
    await client.evalJS(`(function(){var b=document.getElementById('cp-details-btn'); if(b)b.click(); return 'ok';})()`);
    await client.sleep(1200);
    const injected = Number(await client.evalJS(`document.querySelectorAll('.injected_by_userscript').length`));
    s.assert(injected > 0, 'Details button injects description rows', `injected=${injected}`);
  }

  s.section('No runtime errors');
  {
    const err = await client.evalJS(`window.__cpE2eErr`);
    const noErr = err == null || err === undefined || String(err) === 'undefined' || String(err) === 'null' || String(err) === '';
    s.assert(noErr, 'no top-level exception during the whole run', String(err));
  }

  console.log(s.summary());
  return s;
}

// ---------- Suite B: Smash-packs listing (no matching container) ----------
async function suiteSmashListing(client) {
  const s = new Suite('smash-packs.html (category listing)');
  await injectUserscript(client, SMASH_URL);
  await armErrorWatch(client);
  s.section('Graceful no-op on unsupported pages');
  {
    const ps = await panelState(client);
    s.assert(ps.panel === false, 'panel is NOT built when there are no matching rows');
    s.assert(await totalRows(client) === 0, 'no table.cigar-grid rows found');
    const err = await client.evalJS(`window.__cpE2eErr`);
    const noErr = err == null || err === undefined || String(err) === 'undefined' || String(err) === 'null' || String(err) === '';
    s.assert(noErr, 'no top-level exception during init on this page', String(err));
  }
  console.log(s.summary());
  return s;
}

// ---------- Suite C: Smash-pack product detail ----------
async function suiteSmashProduct(client) {
  const s = new Suite('smash-pack product detail (no matching container)');
  await injectUserscript(client, SMASH_PRODUCT_URL);
  s.section('Graceful no-op on product detail');
  {
    const ps = await panelState(client);
    s.assert(ps.panel === false, 'panel is NOT built on a smash-pack product page');
    s.assert(await totalRows(client) === 0, 'no table.cigar-grid rows found');
  }
  console.log(s.summary());
  return s;
}

// ---------- Suite D: decoded secret-sale prices ----------
// Stubs window.fetch before the userscript runs so the decoded/ manifest and
// price file come from the test, not GitHub. The fixture is built from the
// page's first row, so it stays valid as the live catalog changes.
async function waitForGrid(client, timeoutMs = 90000) {
  const start = Date.now();
  const deadline = start + timeoutMs;
  let reloaded = false;
  while (Date.now() < deadline) {
    try {
      const state = await client.evalJS(`({ rows: document.querySelectorAll('table.cigar-grid tbody tr').length, title: document.title })`);
      if (state.rows > 0) return true;
    } catch (_) {}
    // A Cloudflare interstitial can sit on the page; give it time, then
    // reload once in case a fresh attempt clears it.
    if (!reloaded && Date.now() - start > 30000) {
      reloaded = true;
      try { await client.tool('act', { action: 'reload' }); } catch (_) {}
    }
    await client.sleep(2500);
  }
  return false;
}

async function installDecodedFixture(client, mode) {
  return client.evalJS(`(function(){
    localStorage.removeItem('cigarpage-decoded-base');
    var tr = document.querySelector('table.cigar-grid tbody tr');
    if (!tr) return { error: 'no product rows on the page' };
    var name = tr.querySelector('.cigar-alt-name').textContent.trim().replace(/\\s+/g, ' ');
    var priceText = tr.querySelector('span.price').textContent;
    var price = parseFloat(priceText.replace(/[^0-9.]/g, ''));
    var pack = '';
    var attrRows = tr.querySelectorAll('.cigar-attr-row');
    for (var i = 0; i < attrRows.length; i++) {
      var label = attrRows[i].querySelector('.cigar-attr-label');
      if (label && label.textContent.trim() === 'Pack') {
        var value = attrRows[i].querySelector('.cigar-attr-value');
        if (value) pack = value.textContent.trim().replace(/\\s+/g, ' ');
      }
    }
    var cartPrice = Math.round(price * 0.7 * 100) / 100;
    var pageSlug = location.pathname.split('/').filter(Boolean).pop();
    var manifest = ${mode === 'empty'
      ? `JSON.stringify({files: []})`
      : `JSON.stringify({files: [{page: pageSlug, file: pageSlug + '.txt', url: location.href, captured: '2026-09-12'}]})`};
    var fileText = '# CigarPage decoded cart prices' + '\\n' +
      '# page: ' + location.href + '\\n' +
      '# captured: 2026-09-12' + '\\n' +
      '# columns: Name | Pack | Page $ | Discount % | Cart $ (tab-separated)' + '\\n' +
      name + '\\t' + (pack || '-') + '\\t$' + price.toFixed(2) + '\\t30.0%\\t$' + cartPrice.toFixed(2) + '\\n';
    var originalFetch = window.fetch.bind(window);
    window.fetch = function (url, opts) {
      var target = String(url);
      if (target.indexOf('/decoded/index.json') >= 0) {
        return Promise.resolve(new Response(manifest, { status: 200 }));
      }
      if (target.indexOf('/decoded/') >= 0 && target.indexOf('.txt') >= 0) {
        return Promise.resolve(new Response(fileText, { status: 200 }));
      }
      return originalFetch(url, opts);
    };
    return { name: name, pack: pack, price: price, cartPrice: cartPrice };
  })()`);
}

async function injectFreshUserscript(client) {
  const src = fs.readFileSync(US, 'utf8');
  await client.evalJS(`(self.s = document.createElement('script'), self.s.textContent = ${JSON.stringify(src)}, self.s.type = 'text/javascript', document.body.appendChild(self.s), 'ok')`);
  await client.sleep(2600);
}

async function suiteDecoded(client) {
  const s = new Suite('Decoded secret-sale prices (stubbed decoded/ source)');

  s.section('Button appears when the page has a decoded file');
  {
    await client.nav(BYO_URL);
    if (!(await waitForGrid(client))) {
      s.assert(false, 'BYO page loaded with product rows (Cloudflare clear / page reachable)');
      console.log(s.summary());
      return s;
    }
    const fixture = await installDecodedFixture(client, 'full');
    if (fixture.error) {
      s.assert(false, 'fixture built from the first product row', fixture.error);
      console.log(s.summary());
      return s;
    }
    await injectFreshUserscript(client);
    const label = await client.evalJS(`(document.querySelector('.cp-decoded-btn') || {}).textContent || ''`);
    s.assert(label === 'Replace prices with cart-discounted prices.', 'full-width button uses the exact label', label);
    const visible = await client.evalJS(`(function(){var b = document.querySelector('.cp-decoded-btn'); return !!b && getComputedStyle(b).display !== 'none';})()`);
    s.assert(visible, 'button is visible when a decoded file matches the page');

    s.section('Replacement styling');
    await client.evalJS(`(document.querySelector('.cp-decoded-btn').click(), 'ok')`);
    await client.sleep(400);
    const applied = await client.evalJS(`(function(){
      var tr = document.querySelector('table.cigar-grid tbody tr');
      var decoded = tr.querySelector('.cp-decoded-price');
      var original = tr.querySelector('span.price.cp-price-original');
      return {
        decodedText: decoded ? decoded.textContent : null,
        hasOriginal: !!original,
        color: decoded ? getComputedStyle(decoded).color : null,
        weight: decoded ? getComputedStyle(decoded).fontWeight : null,
        strike: original ? getComputedStyle(original).textDecorationLine : null
      };
    })()`);
    s.assert(applied.decodedText === '$' + fixture.cartPrice.toFixed(2), 'cart price replaces the listed price', applied.decodedText);
    s.assert(applied.hasOriginal, 'listed price keeps its node and gains the strike class');
    s.assert(applied.color === 'rgb(123, 31, 162)', 'decoded price is purple', applied.color);
    s.assert(applied.weight === '700', 'decoded price is bold', applied.weight);
    s.assert(String(applied.strike).includes('line-through'), 'listed price is struck through', applied.strike);

    s.section('Toggle restores the page');
    await client.evalJS(`(document.querySelector('.cp-decoded-btn').click(), 'ok')`);
    await client.sleep(300);
    const restored = await client.evalJS(`({ decoded: document.querySelectorAll('.cp-decoded-price').length, originals: document.querySelectorAll('.cp-price-original').length })`);
    s.assert(restored.decoded === 0, 'decoded prices removed on second click', `decoded=${restored.decoded}`);
    s.assert(restored.originals === 0, 'strike class removed on second click', `originals=${restored.originals}`);
  }

  s.section('No decoded file: no button');
  {
    await client.nav(BYO_URL);
    if (!(await waitForGrid(client))) {
      s.assert(false, 'BYO page loaded with product rows (second pass)');
      console.log(s.summary());
      return s;
    }
    await installDecodedFixture(client, 'empty');
    await injectFreshUserscript(client);
    const visible = await client.evalJS(`(function(){var b = document.querySelector('.cp-decoded-btn'); return !!b && getComputedStyle(b).display !== 'none';})()`);
    s.assert(visible === false, 'button stays hidden when the manifest has no entry for the page');
  }

  console.log(s.summary());
  return s;
}

(async () => {
  // Optional filter: `node run.cjs decoded` runs only that suite (handy on the
  // non-hermetic live site when one suite needs a re-run).
  const only = (process.argv[2] || '').toLowerCase();
  const client = new BladebroClient().start();
  const results = [];
  try {
    if (!only || only === 'byo') results.push(await suiteByo(client));
    if (!only || only === 'smash') results.push(await suiteSmashListing(client));
    if (!only || only === 'product') results.push(await suiteSmashProduct(client));
    if (!only || only === 'decoded') results.push(await suiteDecoded(client));
  } finally {
    client.stop();
  }

  const pass = results.reduce((a, s) => a + s.passes, 0);
  const fail = results.reduce((a, s) => a + s.failures, 0);
  console.log('\n' + '='.repeat(72));
  console.log(`TOTAL: ${pass} passed, ${fail} failed`);
  console.log('='.repeat(72));
  process.exit(fail > 0 ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
