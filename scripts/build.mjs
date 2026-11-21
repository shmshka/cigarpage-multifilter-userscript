// Bundles src/ into the installable userscript.
//
// The userscript has no build system, no dependencies, and no modules at
// runtime: managers load one file. This script only concatenates the source
// files in dependency order and prepends the userscript header, so the shipped
// file stays a single @grant none script while the source stays testable.
//
// The version comes from git tags rather than a literal in the source: the
// nearest reachable tag (`v2.1.0`) is the version, and a build that is ahead of
// that tag is stamped with the commit distance, which is what userscript
// managers compare and what a user needs to know when reporting a bug.
//
// Run:  node scripts/build.mjs
'use strict';

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'cigarpage-filter.user.js');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

// Semantic version for the header. A tag is the source of truth; commits since
// the tag become a prerelease so a manager never mistakes an unreleased build
// for the release itself.
function resolveVersion() {
  let tag = '';
  try {
    tag = git(['describe', '--tags', '--abbrev=0', '--match', 'v*']);
  } catch (_) {
    tag = '';
  }

  const fromTag = tag.replace(/^v/, '');
  const valid = /^\d+\.\d+\.\d+$/.test(fromTag);

  let ahead = 0;
  if (tag) {
    try {
      ahead = Number(git(['rev-list', '--count', tag + '..HEAD'])) || 0;
    } catch (_) {
      ahead = 0;
    }
  }

  if (valid && ahead === 0) return fromTag;
  if (valid) return fromTag + '-pre.' + ahead;
  // No usable tag: there is no honest version to claim.
  return '0.0.0-pre.0';
}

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
  'src/load.js',
  'src/cart.js',
  'src/styles.js',
  'src/panel.js',
  'src/main.js',
];

// The metadata block has to be the first thing in the file: userscript managers
// scan the head of the file for it, and a comment inside the IIFE is invisible
// to them.
const version = resolveVersion();
const header = readFileSync(join(ROOT, 'src/header.js'), 'utf8')
  .replace(/\s+$/, '')
  .replace(/\/\/ @version\s+.*$/m, `// @version      ${version}`);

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
