// Loading src/*.js into Node for tests.
//
// The source files are written for the userscript's single IIFE scope: they
// declare plain functions and constants with no module syntax. They are
// concatenated and evaluated with `new Function`, which keeps every object in
// this realm — a `vm` context would make array/object identity checks useless
// and hide real failures behind "same structure but not reference-equal".
//
// Order matches scripts/build.mjs.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

const SOURCES = require('./bundle.cjs').modelSources();

const EXPORTS = [
  'parseMoney',
  'normalizePack',
  'derivePackFromName',
  'parseSize',
  'parseStrength',
  'readCustomFields',
  'cleanBrand',
  'stripHtml',
  'parseVariant',
  'parseVariants',
  'parseSearchSpringHit',
  'parseDealGroup',
  'brandKey',
  'brandSlug',
  'houseKey',
  'BRAND_FOLD',
  'BRAND_CANONICAL',
  'BRAND_RENAMES',
  'MARCA_BY_TITLE',
  'NON_HOUSE_BRANDS',
  'createBrandIndex',
  'toProperCase',
  'isDeliberateCasing',
  'parseTierFromTitle',
  'tierUnitPrice',
  'roundMoney',
  'perStickPrice',
  'findCartLine',
  'cartProbeIsTrustworthy',
  'createEnrichmentIndex',
  'loadCatalogue',
  'compareProductEntries',
  'normalizeSku',
  'packCountFromPack',
  'RANGE_CONFIG',
  'lineNameFor',
  'lineForParentName',
  'foldedLineForParentName',
  'LINE_OVERRIDES',
  'lineKey',
  'stripNameDecorations',
  'vitolaIndex',
  'VITOLA_WORDS',
  'VITOLA_PHRASES',
  'VITOLA_ALIASES',
  'BRAND_VITOLA_ENTRIES',
  'BRAND_VITOLAS',
  'WRAPPER_WORDS',
  'brandSpanFor',
];

function loadModel(globals) {
  const code = SOURCES.map(file => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n\n');
  const body = `${code}\nreturn { ${EXPORTS.join(', ')} };`;
  // Globals the model legitimately needs. fetch is injected by the caller when
  // a test exercises the catalogue loader.
  const names = ['console', 'setTimeout', 'clearTimeout', 'Promise', 'JSON', 'Math', 'fetch'];
  const factory = new Function(...names, body);
  const args = names.map(name => (globals && name in globals ? globals[name] : globalThis[name]));
  return factory(...args);
}

module.exports = { loadModel, SOURCES, EXPORTS, ROOT };
