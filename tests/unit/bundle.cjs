// Loads the userscript in Node with a stubbed browser environment.
//
// Two jobs:
//   - evaluate the shipped bundle, so a syntax error or a load-order mistake in
//     the 74% of src/ that no unit test used to touch fails fast;
//   - load the same source files without the IIFE wrapper, so the decision
//     functions inside panel.js and load.js can be called directly.
//
// The concatenation is the build's own FILES list. That is deliberate: a test
// bundle with its own copy of the order drifts the moment a file moves, and the
// drift is invisible until the browser suite throws.
'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..', '..');
const SHIPPED = path.join(ROOT, 'cigarpage-filter.user.js');

let buildModule = null;

// scripts/build.mjs is ESM; a CommonJS test reaches it through import().
async function loadBuild() {
  if (!buildModule) {
    buildModule = await import(pathToFileURL(path.join(ROOT, 'scripts/build.mjs')).href);
  }
  return buildModule;
}

// The build order, read synchronously.
//
// The test bundles are plain CommonJS and cannot await an import, and a hand-copied
// list drifts the moment a file moves: src/model/sort.js was quietly missing from
// the fixture bundle for exactly that reason, and nothing failed while no loaded
// file called the comparator it declares. Deriving the list removes the drift
// rather than asserting against it.
//
// The extraction is itself checked against the real export in build.test.cjs, so a
// syntax change in build.mjs fails a test instead of silently returning [].
function readFileList() {
  const source = fs.readFileSync(path.join(ROOT, 'scripts/build.mjs'), 'utf8');
  const block = source.match(/export const FILES = \[([\s\S]*?)\];/);
  if (!block) throw new Error('bundle: could not read FILES from scripts/build.mjs');
  return block[1]
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean)
    .map(entry => entry.replace(/^['"]|['"]$/g, ''));
}

// The model layer: everything the build ships before the adapters.
function modelSources() {
  return readFileList().filter(file => file.startsWith('src/model/'));
}

// Everything up to and including src/load.js: model, adapters, and the loader.
// This is what the browser fixture suite needs, and it stops before cart.js
// because loading a cart client into a blank page has no fixture to act on.
function fixtureSources() {
  const files = readFileList();
  const end = files.indexOf('src/load.js');
  if (end === -1) throw new Error('bundle: src/load.js is not in the build');
  return files.slice(0, end + 1);
}

// The names the bundle is evaluated with. Anything the source touches at load
// time must be here, or the evaluation test fails for a stub reason rather than
// a real one.
const GLOBALS = [
  'window',
  'document',
  'localStorage',
  'sessionStorage',
  'navigator',
  'location',
  'fetch',
  'console',
  'setTimeout',
  'clearTimeout',
  'DOMParser',
  'MutationObserver',
  'URL',
  'URLSearchParams',
  'Intl',
  'CSS',
  'getComputedStyle',
  'Promise',
  'JSON',
  'Math',
  'Date',
  'String',
  'Number',
  'Array',
  'Object',
  'Set',
  'Map',
  'RegExp',
  'parseInt',
  'parseFloat',
  'isNaN',
  'encodeURIComponent',
  'decodeURIComponent',
  'Error',
  'TypeError',
  'XMLHttpRequest',
  'requestAnimationFrame',
];

const noop = () => {};

// The smallest element that survives the panel's load-time code. Only methods
// the bundle actually calls at load time are provided; a test that needs a real
// DOM belongs in the browser suite.
function stubElement() {
  return {
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    appendChild: noop,
    insertBefore: noop,
    remove: noop,
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    getAttribute: () => null,
    removeAttribute: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
    getClientRects: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    closest: () => null,
    cloneNode: stubElement,
    matches: () => false,
    focus: noop,
    click: noop,
    textContent: '',
    innerHTML: '',
    title: '',
    offsetLeft: 0,
    offsetTop: 0,
    parentNode: null,
    children: [],
  };
}

function createEnvironment(options) {
  const opts = options || {};
  const memory = Object.assign({}, opts.storage || {});
  const store = {
    getItem: key => (Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : null),
    setItem: (key, value) => {
      memory[key] = String(value);
    },
    removeItem: key => {
      delete memory[key];
    },
  };

  const document = {
    // 'loading' makes main.js register DOMContentLoaded and return, so no init()
    // and no waitForRows timers outlive the test.
    readyState: opts.readyState || 'loading',
    addEventListener: noop,
    removeEventListener: noop,
    createElement: stubElement,
    createElementNS: stubElement,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    head: stubElement(),
    body: stubElement(),
    documentElement: stubElement(),
  };

  const location = {
    href: opts.href || 'https://www.cigarpage.com/some-sale',
    pathname: opts.pathname || '/some-sale',
    search: opts.search || '',
    origin: 'https://www.cigarpage.com',
    get searchParams() {
      return new URLSearchParams(this.search);
    },
  };

  const window = {
    addEventListener: noop,
    removeEventListener: noop,
    location,
    PointerEvent: function () {},
    EventTarget: function () {},
    Window: function () {},
    fetch:
      opts.fetch ||
      (async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' })),
    scrollTo: noop,
    innerWidth: 1200,
    innerHeight: 900,
    getComputedStyle: () => ({ zoom: '1' }),
    MutationObserver:
      opts.MutationObserver ||
      class {
        observe() {}
        disconnect() {}
      },
    XMLHttpRequest: function () {},
    open: noop,
  };
  window.top = window;

  function DomParser() {
    this.parseFromString = () => document;
  }

  return {
    memory,
    document,
    window,
    location,
    store,
    args: [
      window,
      document,
      store,
      store,
      { userAgent: opts.userAgent || 'Mozilla/5.0 Chrome' },
      location,
      window.fetch,
      console,
      setTimeout,
      clearTimeout,
      DomParser,
      window.MutationObserver,
      URL,
      URLSearchParams,
      Intl,
      { supports: () => true },
      window.getComputedStyle,
      Promise,
      JSON,
      Math,
      Date,
      String,
      Number,
      Array,
      Object,
      Set,
      Map,
      RegExp,
      parseInt,
      parseFloat,
      isNaN,
      encodeURIComponent,
      decodeURIComponent,
      Error,
      TypeError,
      noop,
      noop,
    ],
  };
}

// Evaluate a bundle text exactly as a userscript manager would. Returns true
// when the script reaches the end of its IIFE without throwing.
function evaluateBundle(text, options) {
  const env = createEnvironment(options);
  const factory = new Function(...GLOBALS, String(text) + '\nreturn true;');
  return factory(...env.args);
}

// Evaluate the shipped file as it sits on disk.
function evaluateShipped(options) {
  return evaluateBundle(fs.readFileSync(SHIPPED, 'utf8'), options);
}

// Evaluate the concatenation of src/ without the IIFE wrapper, so named
// functions can be returned and called. `expose` is the list of names to hand
// back; `main` includes src/main.js, which is excluded by default because its
// load-time bootstrap is not what a unit test is exercising.
async function loadSources(options) {
  const opts = options || {};
  const { FILES } = await loadBuild();
  const files = opts.main ? FILES : FILES.filter(file => file !== 'src/main.js');
  const code = files.map(file => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n\n');

  const env = createEnvironment(opts);
  const expose = Array.isArray(opts.expose) ? opts.expose : [];
  // Setters are test instrumentation, not production exports: a test has to be
  // able to put the panel's module state into a specific scenario.
  const setters = `
    const __set = (fn, value) => fn(value);
    return {
      ${expose.join(', ')}${expose.length ? ',' : ''}
      setState(value) { state = value; },
      getState() { return state; },
      setBrandIndex(value) { brandIndex = value; },
      setEnrichment(value) { enrichment = value; },
      setDealGroup(value) { dealGroup = value; },
      setPreviewBrand(value) { previewBrand = value; },
      setAdapter(value) { adapter = value; },
      getAdapter() { return adapter; },
      setListingLoad(value) { listingLoad = value; },
      setLastListingFill(value) { lastListingFill = value; },
      setSitePaginationBlocked(value) { sitePaginationBlocked = value; },
      getPriceProbe() { return priceProbe; },
      getBrandPriceProbe() { return brandPriceProbe; },
      getRowData() { return rowData; },
      setRowData(value) { rowData = value; },
      voidSet: __set,
    };`;
  const factory = new Function(...GLOBALS, code + '\n' + setters);
  return Object.assign({ env }, factory(...env.args));
}

// A minimal brand index for tests that only care about a resolved name. The
// real resolver is exercised separately by model.test.cjs.
function passthroughBrandIndex() {
  return {
    size: 1,
    resolve: raw => String(raw == null ? '' : raw) || 'Unknown',
    resolveTitle: () => 'Unknown',
    brandsInTitle: () => [],
    names: () => [],
    has: () => false,
    leadingBrandSpan: () => 0,
  };
}

// Call copyTextToClipboard once in a bundle whose navigator and document record
// which clipboard path was taken. Used by the Safari regression test.
function runCopyProbe(userAgent) {
  const calls = { writeText: 0, execCommand: 0 };
  const env = createEnvironment({ userAgent, readyState: 'loading' });

  const args = env.args.slice();
  args[GLOBALS.indexOf('navigator')] = {
    userAgent,
    clipboard: {
      writeText: () => {
        calls.writeText++;
        return Promise.resolve();
      },
    },
  };
  const doc = args[GLOBALS.indexOf('document')];
  const selectable = {
    style: {},
    value: '',
    select: () => {},
    remove: () => {},
    setAttribute: () => {},
  };
  doc.createElement = () => selectable;
  doc.body = { appendChild: () => {} };
  doc.execCommand = () => {
    calls.execCommand++;
    return true;
  };

  const code = readFileList()
    .filter(file => file !== 'src/main.js')
    .map(file => fs.readFileSync(path.join(ROOT, file), 'utf8'))
    .join('\n\n');
  const factory = new Function(
    ...GLOBALS,
    code + '\ncopyTextToClipboard("copy probe"); return true;'
  );
  factory(...args);
  return calls;
}

module.exports = {
  ROOT,
  SHIPPED,
  GLOBALS,
  readFileList,
  modelSources,
  fixtureSources,
  loadBuild,
  createEnvironment,
  evaluateBundle,
  evaluateShipped,
  loadSources,
  runCopyProbe,
  passthroughBrandIndex,
};
