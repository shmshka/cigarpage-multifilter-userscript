// Capture a catalogue snapshot for the vitola tests.
//
// The tests need real evidence that a stated vitola behaves like a size and that a
// wrapper never does. Collecting it live would make `node --test` depend on the
// network, so it is captured once, committed, and refreshed deliberately.
//
// Run:  node tests/site/capture-variant-sizes.cjs
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'tests', 'unit', 'fixtures', 'variant-sizes.txt');

function get(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { Accept: 'application/json' } }, res => {
        let body = '';
        res.on('data', chunk => {
          body += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (_) {
            reject(new Error(url + ': ' + body.slice(0, 120)));
          }
        });
      })
      .on('error', reject);
  });
}

async function main() {
  const rows = [];
  for (let page = 1; page <= 40; page++) {
    const url =
      'https://h6158n.a.searchspring.io/api/search/search.json?siteId=h6158n' +
      '&resultsFormat=native&resultsPerPage=100&page=' +
      page;
    let payload;
    try {
      payload = await get(url);
    } catch (err) {
      console.log('page ' + page + ' failed: ' + err.message);
      break;
    }
    const results = payload.results || [];
    if (!results.length) break;
    for (const hit of results) {
      let variants = [];
      try {
        variants = JSON.parse(
          String(hit.ss_variants)
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&')
        );
      } catch (_) {
        continue;
      }
      for (const variant of variants) {
        const core = variant.mappings && variant.mappings.core;
        const option = variant.options && variant.options.Child;
        if (!core || !option) continue;
        const label = String(option.value || '');
        const sku = String(core.sku || '');
        if (label && sku) rows.push({ label, sku });
      }
    }
    if (page % 5 === 0) console.log('  page ' + page + ', variants: ' + rows.length);
    await new Promise(r => setTimeout(r, 110));
  }

  if (rows.length < 1000) throw new Error('only captured ' + rows.length + ' variants');

  // Keep only what the assertions need. A row is evidence only if its label
  // contains a word from a table the test checks; every other row cannot move any
  // statistic, and committing them would bury the evidence in noise.
  const { loadModel } = require(path.join(ROOT, 'tests', 'unit', 'load-model.cjs'));
  const model = loadModel();
  const interesting = new Set([...model.VITOLA_WORDS, ...model.WRAPPER_WORDS]);

  const seen = new Set();
  const compact = [];
  for (const row of rows) {
    const key = row.label + '|' + row.sku;
    if (seen.has(key)) continue;
    seen.add(key);
    const tokens = String(row.label)
      .toLowerCase()
      .split(/[^a-z.#]+/)
      .filter(Boolean);
    if (!tokens.some(token => interesting.has(token))) continue;
    compact.push([row.label, row.sku]);
  }

  // A single "label|sku" per line. The assertions need nothing else, and a text
  // file keeps the evidence readable in a diff rather than one 400 KB JSON blob.
  fs.writeFileSync(OUT, compact.map(([label, sku]) => label + '|' + sku).join('\n') + '\n');
  console.log(
    'captured ' +
      compact.length +
      ' evidence rows (of ' +
      rows.length +
      ') -> ' +
      OUT +
      ' (' +
      fs.statSync(OUT).size +
      ' bytes)'
  );
}

main().catch(err => {
  console.error('capture failed: ' + err.message);
  process.exitCode = 1;
});
