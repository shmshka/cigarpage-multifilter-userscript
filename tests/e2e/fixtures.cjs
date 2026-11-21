// DOM parser tests, run in the real browser against the committed fixtures.
//
// Node ships no DOM, and adding one would mean a dependency the userscript does
// not have. These assertions therefore run where a DOM actually exists: the e2e
// browser. They are still fixture-driven, so they are fast and deterministic and
// they fail when CigarPage's markup changes shape.
'use strict';

const path = require('path');
const { BladebroClient } = require('./bladebro-client.cjs');
const { Suite } = require('./harness.cjs');
const { fixture, fixtureJson } = require('../unit/fixtures.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SOURCES = [
  'src/model/parse.js',
  'src/model/brand.js',
  'src/model/price.js',
  'src/model/index.js',
  'src/adapters/dealList.js',
  'src/adapters/dealGrid.js',
  'src/adapters/categoryListing.js',
  'src/adapters/detect.js',
];

function sourceBundle() {
  const fs = require('fs');
  return SOURCES.map(file => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n\n');
}

// Inject the model into a blank page, then parse fixtures placed in the DOM.
async function runFixtureSuite(client, suite) {
  await client.nav('https://www.cigarpage.com/404-not-found');
  await client.sleep(1500);

  const bundle = sourceBundle();
  const install = `(function(){
    if (typeof parseDealRow !== 'function') {
      ${bundle}
      window.__cpModel = {
        parseDealRow: parseDealRow, parseDealCard: parseDealCard,
        parseCategoryCard: parseCategoryCard, parseVariants: parseVariants,
        detectPage: detectPage, createBrandIndex: createBrandIndex,
        brandKey: brandKey, brandSlug: brandSlug
      };
    }
    var host = document.getElementById('cp-fixture-host');
    if (host) host.remove();
    host = document.createElement('div');
    host.id = 'cp-fixture-host';

    // A bare <tr> is discarded by an HTML parser outside table context, so the
    // row fixture is inserted through a real table element.
    var table = document.createElement('table');
    table.id = 'grouped-list';
    var tbody = document.createElement('tbody');
    tbody.innerHTML = ${JSON.stringify(fixture('deal-row.html'))};
    table.appendChild(tbody);
    host.appendChild(table);

    var grid = document.createElement('div');
    grid.innerHTML = ${JSON.stringify(fixture('deal-card.html'))};
    host.appendChild(grid);

    var cat = document.createElement('div');
    cat.innerHTML = ${JSON.stringify(fixture('category-card.html'))};
    host.appendChild(cat);

    document.body.appendChild(host);
    return 'ok';
  })()`;
  await client.evalJS(install);

  // Malformed-input checks run first: they only need the injected model, and
  // any later navigation discards it.
  await runMalformedSuite(client, suite);

  suite.section('deal-list row');
  {
    const row = await client.evalJS(`(function(){
      var el = document.querySelector('#cp-fixture-host tr.deals-card');
      return JSON.stringify(window.__cpModel.parseDealRow(el));
    })()`);
    const r = typeof row === 'string' ? JSON.parse(row) : row;

    suite.assert(r.layout === 'deal-list', 'layout tagged deal-list', r.layout);
    suite.assert(r.productId === '1051672', 'product id read from data-entity-id', r.productId);
    suite.assert(r.sku === 'KB-GCM5552-20-B', 'pack sku read from data-member-price-sku', r.sku);
    suite.assert(r.brand === 'Graycliff', 'brand read from data-product-brand', r.brand);
    suite.assert(r.name.includes('Graycliff'), 'name resolved', r.name);
    suite.assert(r.price === 59.5, 'page price parsed', String(r.price));
    suite.assert(r.msrp === 220, 'msrp parsed', String(r.msrp));
    suite.assert(r.pack === '20 Cigars', 'pack normalised', r.pack);
    suite.assert(r.sizeLength === 5.5 && r.sizeGauge === 52, 'size parsed',
      r.sizeLength + 'x' + r.sizeGauge);
    suite.assert(r.strength === 'Full', 'strength ranked from meter', r.strength);
    suite.assert(r.origin === 'Nicaragua', 'origin read', r.origin);
    suite.assert(r.wrapper === 'Maduro', 'wrapper read', r.wrapper);
    suite.assert(r.filler === 'Nicaraguan', 'filler read', r.filler);
    suite.assert(r.soldOut === false, 'stock state read', String(r.soldOut));
  }

  suite.section('deal-grid card');
  {
    const card = await client.evalJS(`(function(){
      var el = document.querySelector('#cp-fixture-host article.card[data-member-price-sku]');
      return JSON.stringify(window.__cpModel.parseDealCard(el));
    })()`);
    const c = typeof card === 'string' ? JSON.parse(card) : card;

    suite.assert(c.layout === 'deal-grid', 'layout tagged deal-grid', c.layout);
    suite.assert(!!c.sku, 'sku present', c.sku);
    suite.assert(!!c.brand, 'brand present', c.brand);
    suite.assert(Number.isFinite(c.price), 'price present', String(c.price));
    suite.assert(c.inStock === null, 'stock is explicitly unknown on this layout', String(c.inStock));
    suite.assert(c.soldOut === false, 'unknown stock is not treated as sold out', String(c.soldOut));
  }

  suite.section('category card');
  {
    const card = await client.evalJS(`(function(){
      var el = document.querySelector('#cp-fixture-host article.card[data-product-id]');
      return JSON.stringify(window.__cpModel.parseCategoryCard(el));
    })()`);
    const c = typeof card === 'string' ? JSON.parse(card) : card;

    suite.assert(c.layout === 'category', 'layout tagged category', c.layout);
    suite.assert(!!c.productId, 'parent product id read', c.productId);
    suite.assert(c.brand === null, 'brand stays null so enrichment must supply it', String(c.brand));
    suite.assert(c.sku === null, 'sku stays null so enrichment must supply it', String(c.sku));
    suite.assert(Number.isFinite(c.price), 'price present', String(c.price));
  }

  suite.section('layout detection');
  {
    const detected = await client.evalJS(`(function(){
      var host = document.getElementById('cp-fixture-host');
      var out = {};
      var row = host.querySelector('tr.deals-card');
      var grid = host.querySelector('article.card[data-member-price-sku]');
      var cat = host.querySelector('article.card[data-product-id]');

      // Each layout is detected on a container that holds only itself. A bare
      // <tr> needs a table context or the HTML parser discards it.
      var probe = document.createElement('div');
      document.body.appendChild(probe);

      var table = document.createElement('table');
      table.id = 'grouped-list';
      var tbody = document.createElement('tbody');
      tbody.innerHTML = row.outerHTML;
      table.appendChild(tbody);
      probe.appendChild(table);
      out.dealList = window.__cpModel.detectPage(probe).layout;
      probe.innerHTML = '';

      probe.innerHTML = grid.outerHTML;
      out.dealGrid = window.__cpModel.detectPage(probe).layout;
      probe.innerHTML = '';
      probe.innerHTML = cat.outerHTML;
      out.category = window.__cpModel.detectPage(probe).layout;
      probe.innerHTML = '';
      probe.innerHTML = '<p>nothing here</p>';
      out.none = window.__cpModel.detectPage(probe);
      probe.remove();
      return JSON.stringify(out);
    })()`);
    const d = typeof detected === 'string' ? JSON.parse(detected) : detected;
    suite.assert(d.dealList === 'deal-list', 'a deal row selects the deal-list adapter', d.dealList);
    suite.assert(d.dealGrid === 'deal-grid', 'a deal card selects the deal-grid adapter', d.dealGrid);
    suite.assert(d.category === 'category', 'a category card selects the category adapter', d.category);
    suite.assert(d.none === null, 'a product-free page selects no adapter', String(d.none));
  }

  suite.section('brand index against the live directory');
  {
    // The directory only exists on /brands.html, so read it there rather than
    // on the fixture host page.
    await client.nav('https://www.cigarpage.com/brands.html');
    await client.sleep(2500);
    const brands = await client.evalJS(`(function(){
      var seen = new Set();
      document.querySelectorAll('a').forEach(function(a){
        var m = (a.getAttribute('href')||'').match(/\\/brands\\/([a-z0-9-]+)\\/$/);
        if (m) seen.add(m[1]);
      });
      return JSON.stringify({count: seen.size});
    })()`);
    const b = typeof brands === 'string' ? JSON.parse(brands) : brands;
    suite.assert(b.count > 100, 'brand directory reachable', String(b.count));
  }
}

// Every fixture parser must survive being handed nothing.
async function runMalformedSuite(client, suite) {
  suite.section('parsers reject malformed input');
  {
    const out = await client.evalJS(`(function(){
      var M = window.__cpModel;
      return JSON.stringify({
        row: M.parseDealRow(null),
        card: M.parseDealCard(null),
        cat: M.parseCategoryCard(null),
        variants: M.parseVariants('not json'),
        variantsObj: M.parseVariants('{"a":1}')
      });
    })()`);
    const r = typeof out === 'string' ? JSON.parse(out) : out;
    suite.assert(r.row === null, 'parseDealRow(null) is null');
    suite.assert(r.card === null, 'parseDealCard(null) is null');
    suite.assert(r.cat === null, 'parseCategoryCard(null) is null');
    suite.assert(Array.isArray(r.variants) && r.variants.length === 0, 'malformed variants yield []');
    suite.assert(Array.isArray(r.variantsObj) && r.variantsObj.length === 0, 'non-array variants yield []');
  }
}

async function main() {
  const client = new BladebroClient().start();
  const suite = new Suite('fixtures (model + adapters in browser)');
  try {
    await runFixtureSuite(client, suite);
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
    console.error('fixture suite failed:', err && err.message ? err.message : err);
    process.exitCode = 1;
  });
}

module.exports = { runFixtureSuite, runMalformedSuite, sourceBundle };
