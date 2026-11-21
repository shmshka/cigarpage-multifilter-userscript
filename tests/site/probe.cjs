// Site probe: captures the live CigarPage contracts this userscript depends on.
//
// Two jobs:
//   1. Print a JSON report an agent can diff against PLAN.md section 1.
//   2. Write the HTML fixtures tests/unit/ asserts against, so a silent site
//      change fails a unit test instead of breaking the userscript on someone
//      else's browser.
//
// Run:  node tests/site/probe.cjs
// Exit 0 only when every expected contract is still present.
'use strict';

const fs = require('fs');
const path = require('path');
const { BladebroClient } = require('../e2e/bladebro-client.cjs');

// bladebro spills eval payloads over ~8 KB to an artifact file instead of
// returning inline text. Read the file back so downstream code sees one shape.
function resolveEvalPayload(raw) {
  let s = String(raw == null ? '' : raw);

  // bladebro appends advisory text after the payload. It is not part of the
  // value, and it breaks JSON.parse for anything that is not a bare scalar.
  s = s.split(/\r?\n--- current page state ---/)[0];
  s = s.split(/\r?\nnote: /)[0];
  s = s.trim();

  // Payloads over ~8 KB spill to an artifact file instead of returning inline.
  const m = s.match(/^artifact \(string\[\d+\], \d+ bytes JSON\)[\s\S]*?full payload: ([^\r\n—]+)/);
  if (m) {
    const file = m[1].trim();
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      throw new Error(`probe: artifact unreadable at ${file}: ${err.message}`);
    }
    // The artifact holds a JSON-encoded string; peel it once if it parses to one.
    try {
      const parsed = JSON.parse(text);
      return typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    } catch (_) {
      return text;
    }
  }

  // `result: "<json>"` — peel the outer quoted string once so callers get JSON.
  const prefix = 'result: ';
  if (s.startsWith(prefix)) s = s.slice(prefix.length).trim();
  if (s.startsWith('"')) {
    try {
      const peeled = JSON.parse(s);
      if (typeof peeled === 'string') return peeled;
    } catch (_) { /* fall through to the raw text */ }
  }
  return s;
}

const ROOT = path.resolve(__dirname, '..', '..');
const FIXTURES = path.join(ROOT, 'tests', 'unit', 'fixtures');

const URLS = {
  dealList: 'https://www.cigarpage.com/welcome-to-value-town',
  dealGrid: 'https://www.cigarpage.com/premium-brand-mystery-flights',
  category: 'https://www.cigarpage.com/brands/cigar-samplers.html',
  brands: 'https://www.cigarpage.com/brands.html',
};

// Keep fixtures readable: images and srcsets are noise for a parser test.
const SCRUB = `(function scrub(node){
  node.querySelectorAll('img').forEach(function(img){
    img.removeAttribute('srcset');
    img.removeAttribute('data-srcset');
    img.setAttribute('src','IMG');
  });
  node.querySelectorAll('script,style').forEach(function(n){ n.remove(); });
  return node.outerHTML;
})`;

async function capture(client, url, selector, sleepMs) {
  await client.nav(url);
  await client.sleep(sleepMs);
  // HTML needs no JSON peeling: ask for it as a plain string result.
  const html = resolveEvalPayload(await client.evalJS(
    `(function(){var n=document.querySelector(${JSON.stringify(selector)});return n?(${SCRUB})(n.cloneNode(true)):null;})()`
  ));
  return typeof html === 'string' ? html : null;
}

async function evalJson(client, js) {
  const raw = resolveEvalPayload(await client.evalJS(js));
  if (typeof raw === 'string') return JSON.parse(raw);
  return raw;
}

async function main() {
  const client = new BladebroClient().start();
  const report = { capturedAt: new Date().toISOString(), checks: [], fixtures: {} };
  let failures = 0;

  const check = (name, ok, detail) => {
    report.checks.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
    if (!ok) failures++;
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`);
  };

  try {
    fs.mkdirSync(FIXTURES, { recursive: true });

    // --- Layout fixtures -------------------------------------------------
    const dealListHtml = await capture(client, URLS.dealList, 'tr.deals-card', 3000);
    check('deal-list fixture captured', !!dealListHtml, dealListHtml ? dealListHtml.length + ' chars' : 'not found');
    if (dealListHtml) fs.writeFileSync(path.join(FIXTURES, 'deal-row.html'), dealListHtml);

    const dealGridHtml = await capture(client, URLS.dealGrid, 'article.card[data-member-price-sku]', 3000);
    check('deal-grid fixture captured', !!dealGridHtml, dealGridHtml ? dealGridHtml.length + ' chars' : 'not found');
    if (dealGridHtml) fs.writeFileSync(path.join(FIXTURES, 'deal-card.html'), dealGridHtml);

    const categoryHtml = await capture(client, URLS.category, 'article.card[data-product-id]', 3000);
    check('category fixture captured', !!categoryHtml, categoryHtml ? categoryHtml.length + ' chars' : 'not found');
    if (categoryHtml) fs.writeFileSync(path.join(FIXTURES, 'category-card.html'), categoryHtml);

    // --- Catalog + variant contract --------------------------------------
    const catalogRaw = await evalJson(client, `(async function(){
      const r = await fetch('https://h6158n.a.searchspring.io/api/search/search.json?siteId=h6158n&resultsFormat=native&resultsPerPage=100&page=1');
      const j = await r.json();
      const withVariants = j.results.find(function(x){ return x.ss_variants && x.ss_variants.length > 20; });
      return JSON.stringify({
        total: j.pagination.totalResults,
        perPage: j.pagination.perPage,
        firstSku: (j.results[0] || {}).sku,
        firstBrand: (j.results[0] || {}).brand,
        variantHit: withVariants || null
      });
    })()`);
    const catalog = catalogRaw;

    check('catalog reachable', catalog && catalog.total > 0, catalog && catalog.total + ' products');
    check('catalog page size is 100', catalog && catalog.perPage === 100, catalog && String(catalog.perPage));
    check('variant payload present', !!(catalog && catalog.variantHit), catalog && catalog.variantHit ? 'yes' : 'no hit with variants');
    if (catalog && catalog.variantHit) {
      fs.writeFileSync(
        path.join(FIXTURES, 'searchspring-hit.json'),
        JSON.stringify(catalog.variantHit, null, 2)
      );
    }

    // --- Deal feed + brand directory -------------------------------------
    const feedRaw = await evalJson(client, `(async function(){
      const r = await fetch('https://deals.brandshopper.com/pub/deals/2-1');
      const j = await r.json();
      return JSON.stringify({
        groups: j.data.length,
        layouts: [...new Set(j.data.map(function(d){ return d.layout; }))],
        sample: j.data[0] ? { group: j.data[0].groupName, products: j.data[0].products.length } : null
      });
    })()`);
    const feed = feedRaw;
    check('deals feed reachable', feed && feed.groups > 0, feed && feed.groups + ' groups');

    // The brand directory only exists on /brands.html, so read it there.
    await client.nav(URLS.brands);
    await client.sleep(2500);
    const brandCount = await client.evalJS(`(function(){
      var seen = new Set();
      document.querySelectorAll('a').forEach(function(a){
        var m = (a.getAttribute('href')||'').match(/\\/brands\\/([a-z0-9-]+)\\/$/);
        if (m) seen.add(m[1]);
      });
      return seen.size;
    })()`);
    check('brand directory has entries', brandCount > 100, brandCount + ' brands');

    report.brands = brandCount;
    report.catalog = catalog && catalog.total;
    report.dealGroups = feed && feed.groups;

    console.log('');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    client.stop();
  }

  if (failures > 0) {
    console.error(`\nprobe: ${failures} contract check(s) failed`);
    process.exitCode = 1;
  } else {
    console.log('\nprobe: all contract checks passed');
  }
}

main().catch(err => {
  console.error('probe failed:', err && err.message ? err.message : err);
  process.exitCode = 1;
});
