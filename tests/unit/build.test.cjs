// The shipped file is generated, so a few properties of it are asserted rather
// than reviewed by eye.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

function read(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

function headerVersion(header) {
  const match = header.match(/\/\/ @version\s+(\S+)/);
  return match ? match[1] : null;
}

test('the userscript version is semantic', () => {
  const version = headerVersion(read('src/header.js'));
  assert.ok(version, 'header declares a version');
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/,
    'version is plain major.minor.patch: ' + version);
});

test('the built file carries the source version', () => {
  const source = headerVersion(read('src/header.js'));
  const built = headerVersion(read('cigarpage-filter.user.js'));
  assert.strictEqual(built, source,
    'run `node scripts/build.mjs` after changing the version');
});

test('the built file starts with the userscript metadata block', () => {
  const built = read('cigarpage-filter.user.js');
  assert.ok(built.startsWith('// ==UserScript=='),
    'managers scan the head of the file for the metadata block');
});

test('the built file has no module syntax', () => {
  const built = read('cigarpage-filter.user.js');
  assert.ok(!/^\s*(import|export)\s/m.test(built),
    'the shipped script must stay a single classic script');
});

test('retired site selectors are absent from the build', () => {
  // These belonged to the pre-2026 storefront and would silently do nothing.
  const built = read('cigarpage-filter.user.js');
  for (const dead of ['table.cigar-grid', 'GroupedLoader', 'cigar-attr-row', 'DECODED_BASE']) {
    assert.ok(built.indexOf(dead) === -1, 'still references ' + dead);
  }
});
