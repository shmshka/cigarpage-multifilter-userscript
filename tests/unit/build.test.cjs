// The shipped file is generated, so several properties of it are asserted rather
// than reviewed by eye.
//
// Two of these tests exist because their absence shipped a real defect: a stale
// build whose @version still matched passed every check, and nothing executed the
// 74% of src/ that no model test loads.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { ROOT, loadBuild } = require('./bundle.cjs');

function read(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

function normalize(text) {
  // No .gitattributes and core.autocrlf is on for some checkouts, so a raw byte
  // comparison would be an OS-dependent failure rather than a source drift.
  return String(text).replace(/\r\n/g, '\n');
}

function headerVersion(header) {
  const match = header.match(/\/\/ @version\s+(\S+)/);
  return match ? match[1] : null;
}

test('the built file is exactly the concatenation of src/', async () => {
  const { buildText, FILES } = await loadBuild();
  const shipped = normalize(read('cigarpage-filter.user.js'));
  const rebuilt = normalize(buildText());
  if (shipped !== rebuilt) {
    // Point at the first divergence: "run the build" is not actionable when the
    // file is 200 KB.
    const at = [...shipped].findIndex((ch, i) => ch !== rebuilt[i]);
    assert.strictEqual(
      shipped.length,
      rebuilt.length,
      'the shipped file is a different length: run `node scripts/build.mjs`'
    );
    assert.fail(
      'the shipped file diverges from src/ at offset ' + at + ': run `node scripts/build.mjs`'
    );
  }
  assert.ok(FILES.length > 10, 'the build lists the source files');
});

test('the userscript version is semantic', async () => {
  const { SEMVER } = await loadBuild();
  const version = headerVersion(read('src/header.js'));
  assert.ok(version, 'header declares a version');
  assert.match(version, SEMVER, 'version is valid semver: ' + version);
});

test('the built file carries the source version', () => {
  const source = headerVersion(read('src/header.js'));
  const built = headerVersion(read('cigarpage-filter.user.js'));
  assert.strictEqual(built, source, 'run `node scripts/build.mjs` after changing the version');
});

test('package.json carries the same version as the userscript', () => {
  // Two places now name a version. They drifted once already: the header moved to
  // 4.1.0 while package.json still said 4.0.1, and nothing noticed because each
  // was only ever read by its own consumer.
  const source = headerVersion(read('src/header.js'));
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.version, source, 'package.json version must match src/header.js');
});

test('package-lock.json carries the same version as package.json', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.strictEqual(lock.version, pkg.version, 'lockfile version must match package.json');
  assert.strictEqual(
    lock.packages[''].version,
    pkg.version,
    'lockfile root package version must match package.json'
  );
});

test('the built file starts with the userscript metadata block', () => {
  const built = read('cigarpage-filter.user.js');
  assert.ok(
    built.startsWith('// ==UserScript=='),
    'managers scan the head of the file for the metadata block'
  );
});

test('the built file has no module syntax', () => {
  const built = read('cigarpage-filter.user.js');
  assert.ok(
    !/^\s*(import|export)\s/m.test(built),
    'the shipped script must stay a single classic script'
  );
});

test('retired site selectors are absent from the build', () => {
  // These belonged to the pre-2026 storefront and would silently do nothing.
  const built = read('cigarpage-filter.user.js');
  for (const dead of ['table.cigar-grid', 'GroupedLoader', 'cigar-attr-row', 'DECODED_BASE']) {
    assert.ok(built.indexOf(dead) === -1, 'still references ' + dead);
  }
});

// --- the build's own contract ----------------------------------------------

test('the built file evaluates', () => {
  // The only automated execution of panel.js, cart.js, styles.js and main.js.
  // A top-level ReferenceError shows up here in ~10 ms instead of in the live
  // browser suite ten minutes from now.
  const { evaluateShipped } = require('./bundle.cjs');
  assert.strictEqual(evaluateShipped(), true);
});

test('the current source order evaluates', async () => {
  // Evaluates the concatenation rather than the shipped file, so a file moved
  // ahead of something it reads at load time fails even before a rebuild. This
  // is the load-order TDZ the fixture bundle's own list can introduce.
  const { buildText } = await loadBuild();
  const { evaluateBundle } = require('./bundle.cjs');
  assert.strictEqual(evaluateBundle(buildText()), true);
});

test('the test bundles are derived from the build, not copied', async () => {
  // These lists used to be hand-written, and the fixture bundle had already drifted:
  // src/model/sort.js was missing, which nothing noticed while no loaded file
  // called the comparator it declares. The lists are now read out of the build, so
  // this test guards the extraction rather than a second copy of the order.
  const { FILES } = await loadBuild();
  const bundle = require('./bundle.cjs');

  const extracted = bundle.readFileList();
  assert.deepStrictEqual(extracted, FILES, 'bundle.cjs reads the same FILES list the build uses');

  assert.deepStrictEqual(
    bundle.modelSources(),
    FILES.filter(file => file.startsWith('src/model/')),
    'the model bundle is every model file, in build order'
  );

  const loadIndex = FILES.indexOf('src/load.js');
  assert.deepStrictEqual(
    bundle.fixtureSources(),
    FILES.slice(0, loadIndex + 1),
    'the fixture bundle is everything the browser fixtures need, in build order'
  );

  // And the bundles the suites actually import must be those.
  assert.deepStrictEqual(require('./load-model.cjs').SOURCES, bundle.modelSources());
  assert.deepStrictEqual(require('../e2e/fixtures.cjs').SOURCES, bundle.fixtureSources());
});

test('every source file is either shipped or the header', async () => {
  const { FILES } = await loadBuild();
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) {
        found.push(path.relative(ROOT, full).replace(/\\/g, '/'));
      }
    }
  };
  walk(path.join(ROOT, 'src'));

  const unshipped = found.filter(file => file !== 'src/header.js' && FILES.indexOf(file) === -1);
  assert.deepStrictEqual(unshipped, [], 'these files are in src/ but would never ship');
});
