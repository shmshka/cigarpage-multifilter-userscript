// Shared fixture loader.
//
// The HTML fixtures are captured from the live site by tests/site/probe.cjs and
// committed, so a silent markup change surfaces here.
//
// Split of responsibilities, deliberate:
//   - tests/unit/*.test.cjs    pure functions; runs under `node --test`, no DOM.
//   - tests/e2e/fixtures.cjs   the DOM parsers, run against these same fixtures
//                              inside a real browser, because Node ships no DOM
//                              and adding one would mean a dependency.
'use strict';

const fs = require('fs');
const path = require('path');

const FIXTURES = path.join(__dirname, 'fixtures');

function fixture(name) {
  return fs.readFileSync(path.join(FIXTURES, name), 'utf8');
}

function fixtureJson(name) {
  return JSON.parse(fixture(name));
}

module.exports = { fixture, fixtureJson, FIXTURES };
