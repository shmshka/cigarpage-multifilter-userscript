// Browser-side functions. Each export is a string that is evaluated inside the
// CigarPage tab by the collector. Keeping them here (instead of inline in
// collect.mjs) makes the DOM contract easy to audit and test against fixtures.

function parseRows(html) {
  const wrapped = /<tr[\s>]/i.test(html)
    ? `<table><tbody>${html}</tbody></table>`
    : `<div>${html}</div>`;
  const doc = new DOMParser().parseFromString(wrapped, 'text/html');
  const rows = [];
  let tables = 0;
  let grids = 0;
  let missingId = 0;

  function clean(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }
  function attr(el, name) {
    return el && el.getAttribute ? el.getAttribute(name) : null;
  }
  function packFrom(node) {
    const rows = [...node.querySelectorAll('.cigar-attr-row')];
    for (const row of rows) {
      const label = clean(row.querySelector('.cigar-attr-label')?.textContent).toLowerCase();
      if (label === 'pack') {
        const value = clean(row.querySelector('.cigar-attr-value')?.textContent);
        if (value) return value;
      }
    }
    const text = clean(node.innerText);
    const match = text.match(/(\d+)\s*[- ]?\s*(?:PACK|PK)\b/i) || text.match(/(\d+)\s+CIGARS?\b/i);
    return match ? match[0] : null;
  }
  function maxQty(node) {
    const values = [...node.querySelectorAll('select option')]
      .map(o => Number.parseInt(o.value, 10)).filter(Number.isFinite);
    return values.length ? Math.max(...values) : null;
  }
  function parseNode(node) {
    const btn = node.querySelector('button.addToCart');
    const prod = node.querySelector('[data-productid]');
    const id = attr(btn, 'data-productid') || attr(prod, 'data-productid');
    if (!id) { missingId++; return; }
    const name = clean(
      node.querySelector('.cigar-alt-name')?.innerText ||
      node.querySelector('.item-name')?.innerText ||
      node.querySelector('.product-name')?.innerText
    );
    const pop = node.querySelector('.popoverBtn');
    const popContent = attr(pop, 'data-content') || '';
    const popSku = popContent.match(/SKU:\s*<\/b>\s*([^<]+)/i) || popContent.match(/SKU:\s*([A-Za-z0-9-]+)/i);
    const sku = attr(btn, 'data-productsku') || (popSku ? clean(popSku[1]) : null);
    const price = attr(btn, 'data-productprice') ||
      clean(node.querySelector('.price')?.innerText) ||
      clean(node.innerText.match(/Special Price:\s*\$[\d,.]+/i)?.[0] || '');
    const soldOut = /sold out|out of stock/i.test(clean(node.innerText)) || !btn;
    const text = clean(node.innerText);
    const msrpMatch = text.match(/MSRP\s*\$?([\d,.]+)/i);
    rows.push({
      productId: Number(id),
      sku,
      name,
      pagePrice: price,
      packLabel: packFrom(node),
      inStock: !soldOut,
      soldOut,
      maxQty: maxQty(node),
      msrp: msrpMatch ? msrpMatch[1] : null,
    });
  }

  for (const tr of doc.querySelectorAll('tr')) {
    if (tr.querySelector('th')) continue;
    if (!tr.querySelector('button.addToCart') && !tr.querySelector('[data-productid]')) continue;
    tables++;
    parseNode(tr);
  }
  for (const card of doc.querySelectorAll('.default-item, .productGridItem, .grid-item')) {
    if (!card.querySelector('button.addToCart') && !card.querySelector('[data-productid]')) continue;
    grids++;
    parseNode(card);
  }

  const unique = new Set(rows.map(r => r.productId));
  return {
    rows,
    stats: {
      rows: rows.length,
      uniqueIds: unique.size,
      tables,
      grids,
      missingId,
      buttons: rows.filter(r => r.inStock).length,
      soldOut: rows.filter(r => !r.inStock).length,
    },
  };
}

function pageInfo(url) {
  return fetch(url, { credentials: 'same-origin', redirect: 'follow' }).then(async res => {
    const text = await res.text();
    const doc = new DOMParser().parseFromString(text, 'text/html');
    const init = text.match(/GroupedLoader\.init\(\s*['"][^'"]+['"]\s*,\s*['"](\d+)['"]/);
    const sku = text.match(/"AddedItemSKU"\s*:\s*"([^"]+)"/);
    return {
      status: res.status,
      finalUrl: res.url,
      title: doc.title || '',
      dealGroupId: init ? init[1] : null,
      dealCode: sku ? sku[1] : null,
    };
  });
}

async function algoliaPage(params) {
  const cfg = window.algoliaConfig;
  if (!cfg || !window.algoliaBundle) return { error: 'Algolia client unavailable on this page' };
  const client = window.algoliaBundle.algoliasearch(cfg.applicationId, cfg.autocomplete.apiKey);
  const index = client.initIndex('LIVE_cp_products');
  const options = {
    hitsPerPage: params.hitsPerPage || 100,
    page: params.page || 0,
  };
  if (params.query) options.query = params.query;
  if (params.numericFilters && params.numericFilters.length) options.numericFilters = params.numericFilters;
  const res = await index.search(params.query || '', options);
  const hits = (res.hits || []).map(hit => ({
    objectID: String(hit.objectID),
    name: hit.name || null,
    url: hit.url || null,
    type_id: hit.type_id || null,
    price: hit.price || null,
    in_stock: hit.in_stock == null ? null : hit.in_stock,
    visibility_search: hit.visibility_search == null ? null : hit.visibility_search,
    categories: hit.categories || null,
  }));
  return { nbHits: res.nbHits, nbPages: res.nbPages, page: res.page, hitsPerPage: res.hitsPerPage, hits };
}

function formKey() {
  const input = document.querySelector('input[name="form_key"]');
  if (input && input.value) return input.value;
  if (window.FORM_KEY) return window.FORM_KEY;
  return null;
}

function cartRead() {
  return fetch('/checkout/cart/?_=' + Date.now(), { credentials: 'same-origin' })
    .then(res => res.text())
    .then(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const lines = [...doc.querySelectorAll('#shopping-cart-table tbody tr')].map(tr => {
        const remove = tr.querySelector('.btn-remove');
        return {
          name: String(tr.querySelector('.cart-product-name')?.textContent || '').replace(/\s+/g, ' ').trim(),
          sku: remove ? remove.getAttribute('data-productsku') : null,
          price: String(tr.querySelector('.cart-price .price')?.textContent || '').replace(/\s+/g, ' ').trim(),
          qty: tr.querySelector('input.qty') ? tr.querySelector('input.qty').value : null,
          removeHref: remove ? remove.getAttribute('href') : null,
        };
      });
      const totals = {};
      [...doc.querySelectorAll('#shopping-cart-totals-table tr')].forEach(tr => {
        const tds = tr.querySelectorAll('td');
        if (tds.length >= 2) {
          totals[String(tds[0].innerText).replace(/\s+/g, ' ').trim()] =
            String(tds[1].innerText).replace(/\s+/g, ' ').trim();
        }
      });
      return { lines, totals, empty: lines.length === 0 };
    });
}

function cartClear() {
  return (async () => {
    const read = async () => {
      const html = await fetch('/checkout/cart/?_=' + Date.now(), { credentials: 'same-origin' }).then(r => r.text());
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const lines = [...doc.querySelectorAll('#shopping-cart-table tbody tr')].map(tr => {
        const remove = tr.querySelector('.btn-remove');
        return {
          name: String(tr.querySelector('.cart-product-name')?.textContent || '').replace(/\s+/g, ' ').trim(),
          sku: remove ? remove.getAttribute('data-productsku') : null,
          price: String(tr.querySelector('.cart-price .price')?.textContent || '').replace(/\s+/g, ' ').trim(),
          qty: tr.querySelector('input.qty') ? tr.querySelector('input.qty').value : null,
          removeHref: remove ? remove.getAttribute('href') : null,
        };
      });
      const totals = {};
      [...doc.querySelectorAll('#shopping-cart-totals-table tr')].forEach(tr => {
        const tds = tr.querySelectorAll('td');
        if (tds.length >= 2) {
          totals[String(tds[0].innerText).replace(/\s+/g, ' ').trim()] =
            String(tds[1].innerText).replace(/\s+/g, ' ').trim();
        }
      });
      return { lines, totals, empty: lines.length === 0 };
    };
    let removed = 0;
    let state = await read();
    while (state.lines.length && state.lines[0].removeHref && removed < 50) {
      await fetch(state.lines[0].removeHref, { credentials: 'same-origin' });
      removed++;
      state = await read();
    }
    return { removed, lines: state.lines.length };
  })();
}

function cartAdd(params) {
  const body = new URLSearchParams({
    form_key: params.formKey,
    product: String(params.productId),
    related_product: '',
    qty: String(params.qty || 1),
    isAjax: '1',
  });
  return fetch('/coreoverrides/checkout_cart/add/add', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    },
    body: body.toString(),
  }).then(async res => {
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    const mini = json && json.message ? new DOMParser().parseFromString(json.message, 'text/html') : null;
    const miniLines = mini
      ? [...mini.querySelectorAll('.cart-product-name, .product-name')]
          .map(el => String(el.textContent || '').replace(/\s+/g, ' ').trim())
      : [];
    return {
      httpStatus: res.status,
      status: json ? json.status : (res.ok ? 'HTML' : 'ERROR'),
      message: json ? String(json.message || '').replace(/\s+/g, ' ').slice(0, 300) : text.replace(/\s+/g, ' ').slice(0, 300),
      miniLines,
    };
  });
}

function firstBatchHash() {
  const row = document.querySelector('table.cigar-grid tbody tr, .default-item');
  if (!row) return null;
  return row.outerHTML;
}

export const PARSE_ROWS_SOURCE = `(${parseRows})`;
export const PAGE_INFO_SOURCE = `(${pageInfo})`;
export const ALGOLIA_SOURCE = `(${algoliaPage})`;
export const FORM_KEY_SOURCE = `(${formKey})`;
export const CART_READ_SOURCE = `(${cartRead})`;
export const CART_CLEAR_SOURCE = `(${cartClear})`;
export const CART_ADD_SOURCE = `(${cartAdd})`;
