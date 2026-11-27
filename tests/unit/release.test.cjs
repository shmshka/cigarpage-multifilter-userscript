// Release hygiene: a change to src/ must carry a version a manager can see.
//
// Userscript managers compare @version, not commit history. Two commits in this
// repo shipped source changes while the version stayed put, which means the
// feature reached nobody: 47f46b9 rebuilt the bundle at 2.0.0, and 64279fd
// shipped 0.0.0 for a day. Nothing in the suite noticed, because every check only
// compared the built file to the source.
//
// The check needs git, so it skips rather than fails outside a checkout.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

function versionOf(text) {
  const match = String(text).match(/\/\/ @version\s+(\S+)/);
  return match ? match[1] : null;
}

test('a src change carries a version bump', t => {
  let status;
  try {
    git(['rev-parse', '--is-inside-work-tree']);
    status = git(['status', '--porcelain', '--', 'src/']).trim();
  } catch (_) {
    t.skip('not a git checkout');
    return;
  }

  // Only src/ matters: the built file and the tests follow it.
  if (!status) return;

  const staged = fs.readFileSync(path.join(ROOT, 'src/header.js'), 'utf8');
  const current = versionOf(staged);
  let previous;
  try {
    previous = versionOf(git(['show', 'HEAD:src/header.js']));
  } catch (_) {
    t.skip('no committed src/header.js to compare against');
    return;
  }

  assert.notStrictEqual(
    current,
    previous,
    'src/ changed but @version is still ' + current + '; a user manager would never see the update'
  );
});
