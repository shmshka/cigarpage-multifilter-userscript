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
const { fixture } = require('../unit/fixtures.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
// Derived from the build, not copied: the previous hand-written list had already
// lost src/model/sort.js and nothing noticed.
const SOURCES = require('../unit/bundle.cjs').fixtureSources();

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
        brandKey: brandKey, brandSlug: brandSlug,
        stripTemplateContent: stripTemplateContent,
        rewriteRowIdentity: rewriteRowIdentity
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
    // The site renders category cards inside a real results container; the bare
    // article is also used by recommendation carousels, which must not match.
    cat.innerHTML = '<div id="searchspring-content">'
      + ${JSON.stringify(fixture('category-card.html'))}
      + '</div>';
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
    suite.assert(
      r.sizeLength === 5.5 && r.sizeGauge === 52,
      'size parsed',
      r.sizeLength + 'x' + r.sizeGauge
    );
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
    suite.assert(c.inStock === true, 'a card with a buy button is in stock', String(c.inStock));
    suite.assert(
      c.soldOut === false,
      'in-stock card is not treated as sold out',
      String(c.soldOut)
    );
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
    suite.assert(
      c.brand === null,
      'brand stays null so enrichment must supply it',
      String(c.brand)
    );
    suite.assert(c.sku === null, 'sku stays null so enrichment must supply it', String(c.sku));
    suite.assert(Number.isFinite(c.price), 'price present', String(c.price));
  }

  suite.section('out-of-stock grid card');
  {
    // The grid publishes stock as text and omits the Add to Cart button. It used
    // to parse as soldOut:false, so the Stock toggle could not hide it.
    const card = await client.evalJS(`(function(){
      var el = document.querySelector('#cp-fixture-host article.card[data-member-price-sku]').cloneNode(true);
      var button = el.querySelector('.add-to-cart-button');
      if (button) button.remove();
      var caption = el.querySelector('.card-figcaption-body') || el;
      var note = document.createElement('a');
      note.href = '/out-of-stock';
      note.textContent = 'Out of stock';
      caption.appendChild(note);
      return JSON.stringify(window.__cpModel.parseDealCard(el));
    })()`);
    const c = typeof card === 'string' ? JSON.parse(card) : card;
    suite.assert(c.soldOut === true, 'out-of-stock text is recognised', String(c.soldOut));
    suite.assert(c.inStock === false, 'out-of-stock card is not in stock', String(c.inStock));
  }

  suite.section('feed-only row identity');
  {
    const built = await client.evalJS(`(function(){
      var card = document.querySelector('#cp-fixture-host article.card[data-member-price-sku]').cloneNode(true);
      var identity = { productId: '232048', sku: 'KP-MFG201', label: 'KP-MFG201', price: 27.5 };
      window.__cpModel.stripTemplateContent(card);
      window.__cpModel.rewriteRowIdentity(card, identity);
      var qty = card.querySelector('.quantity-input');
      var button = card.querySelector('.add-to-cart-button');
      var cartLink = card.querySelector('a[href*="cart.php"]');
      var detailBox = card.querySelector('.information-show-details-box');
      var blend = card.querySelector('.blend-info');
      var ids = Array.prototype.map.call(
        card.querySelectorAll('[data-product-id], [data-entity-id]'),
        function(el){ return el.getAttribute('data-product-id') || el.getAttribute('data-entity-id'); }
      ).filter(Boolean);
      return JSON.stringify({
        sku: card.getAttribute('data-member-price-sku'),
        entity: card.getAttribute('data-entity-id'),
        priceAttr: card.getAttribute('data-product-price'),
        priceText: (card.querySelector('[data-product-price-without-tax]') || {}).textContent,
        buttonText: button ? button.textContent.trim() : null,
        buttonDisabled: button ? button.disabled : null,
        cartHref: cartLink ? cartLink.getAttribute('href') : null,
        qtyId: qty ? qty.id : null,
        qtyDataId: qty ? qty.getAttribute('data-id') : null,
        detailBox: !!detailBox,
        blend: !!blend,
        ids: ids
      });
    })()`);
    const r = typeof built === 'string' ? JSON.parse(built) : built;
    suite.assert(r.sku === 'KP-MFG201', 'the row carries the feed SKU', r.sku);
    suite.assert(r.entity === '232048', 'the row carries the feed product ID', r.entity);
    suite.assert(
      r.ids.every(id => id === '232048'),
      'nested references follow the row',
      [...new Set(r.ids)].join(',')
    );
    suite.assert(
      r.qtyId === 'deal-quantity-232048-grid' && r.qtyDataId === '232048',
      'the quantity input belongs to the row',
      r.qtyId + '/' + r.qtyDataId
    );
    suite.assert(
      r.priceAttr === '27.5' && /27\.50/.test(r.priceText),
      'the feed price replaces the template price',
      r.priceAttr + '/' + r.priceText
    );
    suite.assert(
      r.buttonText === 'Unavailable' && r.buttonDisabled === true,
      'the clone cannot buy the template product',
      r.buttonText + '/' + r.buttonDisabled
    );
    suite.assert(r.cartHref === null, 'no cart URL survives', String(r.cartHref));
    suite.assert(
      r.detailBox === false && r.blend === false,
      'the template blend and description are removed'
    );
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
      probe.innerHTML = '<div id="searchspring-content">' + cat.outerHTML + '</div>';
      out.category = window.__cpModel.detectPage(probe).layout;
      probe.innerHTML = '';
      // A recommendation carousel uses the same card shape but is not a
      // listing. It must not select the category adapter and start filling.
      probe.innerHTML = '<div class="ss__recommendation ss__results">'
        + '<div class="ss__carousel ss__carousel__recommendation">'
        + cat.outerHTML
        + '</div></div>';
      out.recommendation = window.__cpModel.detectPage(probe);
      probe.innerHTML = '';
      probe.innerHTML = '<p>nothing here</p>';
      out.none = window.__cpModel.detectPage(probe);
      probe.remove();
      return JSON.stringify(out);
    })()`);
    const d = typeof detected === 'string' ? JSON.parse(detected) : detected;
    suite.assert(
      d.dealList === 'deal-list',
      'a deal row selects the deal-list adapter',
      d.dealList
    );
    suite.assert(
      d.dealGrid === 'deal-grid',
      'a deal card selects the deal-grid adapter',
      d.dealGrid
    );
    suite.assert(
      d.category === 'category',
      'a category card selects the category adapter',
      d.category
    );
    suite.assert(
      d.recommendation === null,
      'a recommendation carousel selects no adapter',
      String(d.recommendation)
    );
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
    suite.assert(
      Array.isArray(r.variants) && r.variants.length === 0,
      'malformed variants yield []'
    );
    suite.assert(
      Array.isArray(r.variantsObj) && r.variantsObj.length === 0,
      'non-array variants yield []'
    );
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

module.exports = { runFixtureSuite, runMalformedSuite, sourceBundle, SOURCES };
