// Bundles src/ into the installable userscript.
//
// The userscript has no build system, no dependencies, and no modules at
// runtime: managers load one file. This script only concatenates the source
// files in dependency order and prepends the userscript header, so the shipped
// file stays a single @grant none script while the source stays testable.
//
// Run:  node scripts/build.mjs
'use strict';

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'cigarpage-filter.user.js');

// Order matters: each file may reference anything declared above it.
const FILES = [
  'src/model/parse.js',
  'src/model/brand.js',
  'src/model/price.js',
  'src/model/index.js',
  'src/adapters/dealList.js',
  'src/adapters/dealGrid.js',
  'src/adapters/categoryListing.js',
  'src/adapters/detect.js',
  'src/cart.js',
  'src/styles.js',
  'src/panel.js',
  'src/main.js',
];

// The metadata block has to be the first thing in the file: userscript managers
// scan the head of the file for it, and a comment inside the IIFE is invisible
// to them.
const header = readFileSync(join(ROOT, 'src/header.js'), 'utf8').replace(/\s+$/, '');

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
console.log(`built ${OUT} (${out.split('\n').length} lines, ${out.length} bytes)`);
