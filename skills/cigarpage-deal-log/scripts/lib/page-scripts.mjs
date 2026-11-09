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
  function attrRows(node) {
    const attrs = {};
    for (const row of node.querySelectorAll('.cigar-attr-row')) {
      const label = clean(row.querySelector('.cigar-attr-label')?.textContent).toLowerCase();
      if (!label) continue;
      const value = clean(row.querySelector('.cigar-attr-value')?.innerText);
      if (label === 'strength') {
        const bar = row.querySelector('.progress-bar[aria-valuenow]');
        const score = bar ? Number(bar.getAttribute('aria-valuenow')) : null;
        attrs.strengthScore = Number.isFinite(score) ? score : null;
        attrs.strength = Number.isFinite(score)
          ? (score < 34 ? 'Mild' : score < 67 ? 'Medium' : 'Full')
          : (value || null);
        continue;
      }
      if (value) attrs[label] = value;
    }
    return attrs;
  }
  function packFrom(node, attrs) {
    if (attrs.pack) return attrs.pack;
    const nameText = clean(
      node.querySelector('.cigar-alt-name')?.innerText ||
      node.querySelector('.item-name')?.innerText ||
      ''
    );
    const match = nameText.match(/(\d+)\s*[- ]?\s*(?:cigars?|pack|pk)\b/i) ||
      nameText.match(/wheel\s+of\s+(\d+)/i);
    return match ? match[0] : null;
  }
  function detailsFrom(pop) {
    const content = attr(pop, 'data-content') || '';
    if (!content) return { sku: null, description: null, contents: null };
    const holder = document.createElement('div');
    holder.innerHTML = content;
    let text = clean(holder.innerText);
    const skuMatch = text.match(/SKU:\s*([A-Za-z0-9-]+)/i);
    const sku = skuMatch ? skuMatch[1] : null;
    text = text.replace(/SKU:\s*[A-Za-z0-9-]+\s*/i, '').trim();
    const marker = text.match(/(?:^|\b)(?:includes?|contains?|contents?|\d+\s+each)\b[\s\S]*/i);
    if (marker) {
      return {
        sku,
        description: text.slice(0, marker.index).trim() || null,
        contents: clean(marker[0]) || null,
      };
    }
    return { sku, description: text || null, contents: null };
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
    if (!id) missingId++;
    const name = clean(
      node.querySelector('.cigar-alt-name')?.innerText ||
      node.querySelector('.item-name')?.innerText ||
      node.querySelector('.product-name')?.innerText
    );
    const attrs = attrRows(node);
    const pop = node.querySelector('.popoverBtn');
    const details = detailsFrom(pop);
    const sku = attr(btn, 'data-productsku') || details.sku || null;
    const priceTexts = [...node.querySelectorAll('.price')]
      .map(el => clean(el.innerText)).filter(Boolean);
    const prices = priceTexts
      .map(text => {
        const match = text.replace(/,/g, '').match(/\$\s*(\d+(?:\.\d+)?)/);
        return match ? Number(match[1]) : null;
      })
      .filter(value => Number.isFinite(value));
    const price = attr(btn, 'data-productprice') ||
      (prices.length ? '$' + Math.min(...prices).toFixed(2) : '') ||
      clean(node.innerText.match(/Special Price:?\s*\$[\d,.]+/i)?.[0] || '');
    const soldOut = /sold out|out of stock/i.test(clean(node.innerText)) || !btn;
    const text = clean(node.innerText);
    const msrpMatch = text.match(/MSRP\s*\$?([\d,.]+)/i);
    const img = node.querySelector('img.img-responsive, img.item-img, img');
    rows.push({
      productId: id ? Number(id) : null,
      sku,
      name,
      pagePrice: price,
      packLabel: packFrom(node, attrs),
      shape: attrs.shape || null,
      size: attrs.size || null,
      origin: attrs.origin || null,
      wrapper: attrs.wrapper || null,
      filler: attrs.filler || null,
      strength: attrs.strength || null,
      strengthScore: attrs.strengthScore ?? null,
      description: details.description,
      contents: details.contents,
      imageUrl: attr(btn, 'data-productimage') || attr(img, 'src') || null,
      productUrl: attr(btn, 'data-producturl') || null,
      inStock: !soldOut,
      soldOut,
      maxQty: maxQty(node),
      msrp: msrpMatch ? msrpMatch[1] : null,
    });
  }

  for (const tr of doc.querySelectorAll('tr')) {
    if (tr.querySelector('th')) continue;
    if (!tr.querySelector('button.addToCart') && !tr.querySelector('[data-productid]') && !tr.querySelector('.cigar-alt-name')) continue;
    tables++;
    parseNode(tr);
  }
  for (const card of doc.querySelectorAll('.default-item, .productGridItem, .grid-item')) {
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
    const init = text.match(/GroupedLoader\.init\(\s*['"][^'"]+['"]\s*,\s*['"]?(\d+)['"]?/);
    const sku = text.match(/"AddedItemSKU"\s*:\s*"([^"]+)"/);
    const promo = doc.querySelector('.productHeader');
    const description = doc.querySelector('.readmore-alt');
    const promoText = [promo, description]
      .map(el => el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '')
      .filter(Boolean)
      .join(' — ')
      .slice(0, 1200) || null;
    return {
      status: res.status,
      finalUrl: res.url,
      title: doc.title || '',
      challenge: /just a moment|verify you are human|attention required|checking your browser/i.test(text),
      dealGroupId: init ? init[1] : null,
      dealCode: sku ? sku[1] : null,
      promoText,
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
    image_url: hit.image_url || null,
    thumbnail_url: hit.thumbnail_url || null,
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
        const prices = [...tr.querySelectorAll('.cart-price .price')].map(el => String(el.textContent || '').trim());
        return {
          name: String(tr.querySelector('.cart-product-name')?.textContent || '').replace(/\s+/g, ' ').trim(),
          sku: remove ? remove.getAttribute('data-productsku') : null,
          price: prices[0] || null,
          subtotal: prices.length > 1 ? prices[prices.length - 1] : null,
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
        const prices = [...tr.querySelectorAll('.cart-price .price')].map(el => String(el.textContent || '').trim());
        return {
          name: String(tr.querySelector('.cart-product-name')?.textContent || '').replace(/\s+/g, ' ').trim(),
          sku: remove ? remove.getAttribute('data-productsku') : null,
          price: prices[0] || null,
          subtotal: prices.length > 1 ? prices[prices.length - 1] : null,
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

async function listHubLinks(urls) {
  const found = new Map();
  const errors = [];
  for (const hub of urls) {
    try {
      const res = await fetch(hub, { credentials: 'same-origin', redirect: 'follow' });
      const html = await res.text();
      if (!res.ok) {
        errors.push({ hub, status: res.status, error: `HTTP ${res.status}` });
        continue;
      }
      if (/just a moment|verify you are human|attention required|checking your browser/i.test(html)) {
        errors.push({ hub, status: res.status, error: 'Cloudflare challenge' });
        continue;
      }
      const doc = new DOMParser().parseFromString(html, 'text/html');
      for (const a of doc.querySelectorAll('a[href]')) {
        const href = a.href;
        if (!href || !href.startsWith('https://www.cigarpage.com/')) continue;
        const u = new URL(href);
        const path = u.pathname;
        const isDealExtension = /\.html?$/.test(path) || /easteregg/i.test(path);
        if (!isDealExtension) continue;
        if (/\/(customer|checkout|catalog|media|js|skin|brands|samplers|humidors|other|cigars|contact|page-plus|rewardpoints)\b/.test(path)) continue;
        const clean = u.origin + u.pathname;
        if (found.has(clean)) continue;
        found.set(clean, {
          url: clean,
          text: String(a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140),
          hub: res.url,
        });
      }
    } catch (error) {
      errors.push({ hub, error: String(error && error.message || error) });
    }
  }
  return { links: [...found.values()], errors };
}

async function loadBatch(params) {
  const res = await fetch('/grouped_loader/ajax/getItems/', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    },
    body: new URLSearchParams({
      product_id: String(params.dealGroupId),
      deal_salable: '1',
      preview: '0',
      counter: String(params.counter),
    }).toString(),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!json) {
    window.__dealBatch = { rows: [], stats: {} };
    return { httpStatus: res.status, status: 'HTML', rows: 0, eol: false, loadedCount: 0, message: text.slice(0, 200) };
  }
  if (!json.html) {
    window.__dealBatch = { rows: [], stats: {} };
    return {
      httpStatus: res.status,
      status: json.status || 'empty',
      rows: 0,
      eol: json.status === 'items' && json.eol === true,
      loadedCount: json.loadedCount == null ? 0 : json.loadedCount,
      htmlLen: 0,
      message: json.message || '',
    };
  }
  if (!window.__parseDealRows) {
    return { httpStatus: res.status, status: 'NO_PARSER', rows: 0, eol: true, loadedCount: 0, message: 'parser not installed' };
  }
  const parsed = window.__parseDealRows(json.html);
  window.__dealBatch = parsed;
  return {
    httpStatus: res.status,
    status: json.status,
    rows: parsed.rows.length,
    eol: Boolean(json.eol),
    loadedCount: json.loadedCount == null ? parsed.rows.length : json.loadedCount,
    htmlLen: json.html.length,
    stats: parsed.stats,
    message: json.message || '',
  };
}

async function probeBatch(params) {
  const results = [];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const cents = text => {
    const value = Number(String(text || '').replace(/[^0-9.]/g, ''));
    return Number.isFinite(value) ? Math.round(value * 100) : NaN;
  };
  for (const item of params.items) {
    let before = await window.__cartRead();
    if (before.lines.length) {
      await window.__cartClear();
      before = await window.__cartRead();
    }
    const add = await window.__cartAdd({
      formKey: params.formKey,
      productId: item.productId,
      qty: item.qty,
    });
    let after = await window.__cartRead();
    if (!after.lines.length && add.status === 'SUCCESS') {
      await sleep(600);
      after = await window.__cartRead();
    }
    // A qualifying order can auto-add a $0 gift line. The added product is the
    // only paid line, so match on that instead of requiring a one-line cart.
    const paid = after.lines.filter(line => cents(line.price) > 0);
    const line = paid.length === 1 ? paid[0] : null;
    const result = {
      productId: item.productId,
      qty: item.qty,
      tierKind: item.tierKind,
      add,
      line,
      linesBefore: before.lines.length,
      linesAfter: after.lines.length,
      paidLines: paid.length,
      totals: after.totals,
    };
    if (after.lines.length) {
      await window.__cartClear();
    }
    const finalState = await window.__cartRead();
    result.cartLinesAfter = finalState.lines.length;
    results.push(result);
    await sleep(params.paceMs || 300);
  }
  return results;
}

export const PARSE_ROWS_SOURCE = `(${parseRows})`;
export const PAGE_INFO_SOURCE = `(${pageInfo})`;
export const ALGOLIA_SOURCE = `(${algoliaPage})`;
export const FORM_KEY_SOURCE = `(${formKey})`;
export const CART_READ_SOURCE = `(${cartRead})`;
export const CART_CLEAR_SOURCE = `(${cartClear})`;
export const CART_ADD_SOURCE = `(${cartAdd})`;
export const LIST_LINKS_SOURCE = `(${listHubLinks})`;
export const LOAD_BATCH_SOURCE = `(${loadBatch})`;
export const PROBE_BATCH_SOURCE = `(${probeBatch})`;
