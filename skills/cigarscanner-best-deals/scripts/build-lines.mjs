#!/usr/bin/env node
// build-lines.js — shrink rows.json to the unique set of product lines,
// stripping trailing vitola shape tokens and pack/count hints.
// Usage: node build-lines.js -Rows rows.json -Out lines.json
import fs from 'node:fs';

const args = process.argv.slice(2);
const get = name => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : null; };
const rowsPath = get('-Rows');
const outPath = get('-Out') || 'lines.json';
if (!rowsPath) { console.error('Usage: build-lines.js -Rows rows.json [-Out lines.json]'); process.exit(1); }

const VITOLA_TAIL = [
  'Gran Toro','Corona Gorda','Robusto Extra','Short Robusto','Box-Pressed','Box Pressed','Torpedo','Perfecto','Belicoso','Lancero',
  'Churchill','Diadema','Salomon','Presidente','Pyramid','Panatela','Figurado','Culebra','Gordo','Magnum','Robusto','Toro',
  'Corona','Epicure','Trabuco','Rothchilde','No. 1','No. 2','No. 3','No.4','No. 4','No. 5','No.5','No. 8','No.8',
  'Barrel Tubos','Tubos','Torpedo Largo','Corona Extra','Corona Doble','Doble Corona','Petit Corona','Lonsdale',
];

const rows = JSON.parse(fs.readFileSync(rowsPath, 'utf8'));
const lines = new Set();
for (const r of rows) {
  let n = String(r.name || '').trim();
  let changed = true;
  while (changed) {
    changed = false;
    const low = n.toLowerCase();
    for (const v of VITOLA_TAIL) {
      const lv = v.toLowerCase();
      if (low === lv) { n = ''; changed = true; break; }
      if (low.endsWith(' ' + lv)) { n = n.slice(0, n.length - v.length - 1).trim(); changed = true; break; }
    }
    const m = n.match(/\s+(\d+x?\d*|[\d.x'"]+)$/);
    if (m && /\d/.test(m[1])) { n = n.slice(0, n.length - m[0].length).trim(); changed = true; }
  }
  n = n.replace(/\s*\(.*?\)\s*$/, '').trim();
  if (n) lines.add(n);
}
const arr = [...lines].sort();
fs.writeFileSync(outPath, JSON.stringify(arr));
console.log(`Wrote ${arr.length} unique lines to ${outPath}`);
