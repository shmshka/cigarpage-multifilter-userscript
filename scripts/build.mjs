// Bundles src/ into the installable userscript.
//
// The userscript has no build system, no dependencies, and no modules at
// runtime: managers load one file. This script only concatenates the source
// files in dependency order and prepends the userscript header, so the shipped
// file stays a single @grant none script while the source stays testable.
//
// Versioning is semantic and lives in src/header.js:
//   major  a change that can break a user's saved state or remove a feature
//   minor  a new feature, or a new site layout supported
//   patch  a fix with no new behaviour
// The build refuses to emit a non-semver version, so a typo cannot ship.
//
// Run:  node scripts/build.mjs
'use strict';

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'cigarpage-filter.user.js');

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

function readHeader() {
  return readFileSync(join(ROOT, 'src/header.js'), 'utf8').replace(/\s+$/, '');
}

function readVersion(header) {
  const match = header.match(/\/\/ @version\s+(\S+)/);
  if (!match) throw new Error('src/header.js has no @version line');
  const version = match[1];
  if (!SEMVER.test(version)) {
    throw new Error(`src/header.js @version "${version}" is not semantic versioning`);
  }
  return version;
}

// Order matters: each file may reference anything declared above it.
const FILES = [
  'src/model/parse.js',
  'src/model/brand.js',
  'src/model/price.js',
  'src/model/sort.js',
  'src/model/index.js',
  'src/adapters/dealList.js',
  'src/adapters/dealGrid.js',
  'src/adapters/categoryListing.js',
  'src/adapters/detect.js',
  'src/load.js',
  'src/cart.js',
  'src/styles.js',
  'src/panel.js',
  'src/main.js',
];

// The metadata block has to be the first thing in the file: userscript managers
// scan the head of the file for it, and a comment inside the IIFE is invisible
// to them.
const header = readHeader();
const version = readVersion(header);

const body = FILES.map(file => {
  const text = readFileSync(join(ROOT, file), 'utf8').replace(/\s+$/, '');
  return `  // ---- ${file} ----\n${text}`;
}).join('\n\n');

const out = `${header}

(function () {
  'use strict';

${body}
})();
`;

writeFileSync(OUT, out, 'utf8');
console.log(`built ${OUT} (v${version}, ${out.split('\n').length} lines, ${out.length} bytes)`);
