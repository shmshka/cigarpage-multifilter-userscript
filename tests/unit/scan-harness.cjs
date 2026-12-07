// A fake row world for testing scanRows.
//
// scanRows decides the panel's whole view of the page: which products are tracked,
// whether a repeat is a duplicate or a re-render, and what survives a re-render.
// That makes it worth testing directly, and it only needs a list of nodes and an
// adapter — no browser.
'use strict';

const noop = () => {};

function createParent() {
  return {
    children: [],
    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) {
        const previous = child.parentNode.children.indexOf(child);
        if (previous !== -1) child.parentNode.children.splice(previous, 1);
      }
      const index = this.children.indexOf(child);
      if (index !== -1) this.children.splice(index, 1);
      this.children.push(child);
      child.parentNode = this;
    },
  };
}

function node(sku, name, sharedParent) {
  const parent = sharedParent || createParent();
  const element = {
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    appendChild: noop,
    remove() {
      const owner = element.parentNode;
      const index = owner ? owner.children.indexOf(element) : -1;
      if (index !== -1) owner.children.splice(index, 1);
      element.parentNode = null;
    },
    addEventListener: noop,
    setAttribute: noop,
    removeAttribute: noop,
    querySelector: selector =>
      selector === '.information-data .product-name' ? { textContent: name } : null,
    querySelectorAll: () => [],
    contains: () => false,
    getClientRects: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    closest: () => null,
    cloneNode: () => node(sku, name, sharedParent),
    // A real tr.deals-card matches the combined selector the row key reads.
    matches: selector => /(^|,\s*)tr\.deals-card\b/.test(String(selector)),
    focus: noop,
    click: noop,
    textContent: name,
    innerHTML: '',
    parentNode: parent,
    getAttribute(key) {
      if (key === 'data-member-price-sku') return sku;
      if (key === 'data-entity-id') return 'pid-' + sku;
      if (key === 'data-name') return name;
      return null;
    },
  };
  parent.appendChild(element);
  return element;
}

function buildRows(rows, options) {
  const sharedParent = options && options.shared ? createParent() : null;
  let current = rows.map(({ sku, name }) => node(sku, name || 'Product ' + sku, sharedParent));

  return {
    get current() {
      return current;
    },
    append({ sku, name }) {
      current.push(node(sku, name || 'Product ' + sku, sharedParent));
    },
    // The theme's re-render: old nodes are detached, new ones inserted.
    replaceAll(rows) {
      // Detach each old node from its own parent, the way removing markup does.
      for (const row of current) {
        if (row.parentNode) row.remove();
      }
      current = rows.map(({ sku, name }) => node(sku, name || 'Product ' + sku, sharedParent));
    },
    order() {
      const nodes = sharedParent ? sharedParent.children.slice() : current.slice();
      return nodes.map(row => row.getAttribute('data-member-price-sku'));
    },
  };
}

async function runScan(world) {
  const { loadSources } = require('./bundle.cjs');
  const api = await loadSources({ expose: ['scanRows', 'sortRowsByBrand', 'restoreRowOrder'] });

  api.setBrandIndex({
    resolve: raw => String(raw || 'Unknown'),
    resolveTitle: () => 'Unknown',
    brandsInTitle: () => [],
    names: () => [],
  });
  api.setAdapter({
    layout: 'deal-list',
    rows: () => world.current.slice(),
    parse: row => ({
      layout: 'deal-list',
      productId: row.getAttribute('data-entity-id'),
      sku: row.getAttribute('data-member-price-sku'),
      name: row.textContent,
      brand: 'Oliva',
      price: 20,
      soldOut: false,
    }),
    hideTargetFor: row => row,
    wrapperFor: row => row,
    expectedCount: () => world.current.length,
  });

  // The panel scans once at bootstrap, so the harness does too: a test that asks
  // "is this row tracked" before scanning is asking about a state that never exists.
  api.scanRows();

  return {
    scanned: () => api.scanRows(),
    sort: () => api.sortRowsByBrand(),
    restore: () => api.restoreRowOrder(),
    order: () => world.order(),
    tracked: () => api.getRowData().size,
    alive: () => world.current.filter(row => !!row.parentNode).length,
    first: () => {
      const [entry] = api.getRowData().values();
      return entry || {};
    },
    markFirst(patch) {
      const [entry] = api.getRowData().values();
      if (entry) Object.assign(entry, patch);
    },
  };
}

module.exports = { buildRows, runScan };
