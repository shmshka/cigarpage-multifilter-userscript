// merge-best.js — join matched.csv with rows.json and rank.
// Usage:
//   node merge-best.js -Rows rows.json -Matched matched.csv [-Order rating|savings] [-MinRating 4.2] [-MinReviews 25]
import fs from 'node:fs';

const args = process.argv.slice(2);
const get = (name, dflt) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const rowsPath = get('-Rows');
const matchedPath = get('-Matched');
const order = get('-Order', 'rating');
const minRating = Number(get('-MinRating', '0'));
const minReviews = Number(get('-MinReviews', '0'));
if (!rowsPath || !matchedPath) {
  console.error('Usage: merge-best.js -Rows rows.json -Matched matched.csv [-Order rating|savings]');
  process.exit(1);
}

const rows = JSON.parse(fs.readFileSync(rowsPath, 'utf8'));
const matched = fs.readFileSync(matchedPath, 'utf8').trim().split('\n').map(l => {
  const p = l.split(' | ');
  return { searched: p[0], csName: p[1], rating: Number(p[2]), count: Number(p[3]), sglMin: Number(p[4]), sglMax: Number(p[5]) };
});
const sticksIn = pack => { const m = String(pack).match(/(\d+)/); return m ? Number(m[1]) : null; };
for (const m of matched) {
  const cand = rows.filter(r => r.name.toLowerCase().startsWith(m.searched.toLowerCase()));
  const per = cand.map(r => r.cartPrice / sticksIn(r.pack)).filter(v => isFinite(v));
  m.ourMin = per.length ? Math.min(...per) : null;
  m.ourMax = per.length ? Math.max(...per) : null;
  m.saveVsCsFloor = m.ourMin != null && m.sglMin > 0 ? (1 - m.ourMin / m.sglMin) * 100 : null;
}
let list = matched.filter(m => m.ourMin != null && m.rating >= minRating && m.count >= minReviews);
if (order === 'savings') list.sort((a, b) => (b.saveVsCsFloor ?? -Infinity) - (a.saveVsCsFloor ?? -Infinity));
else list.sort((a, b) => b.rating - a.rating || b.count - a.count);
for (const m of list) {
  console.log(`${m.csName} | ${m.rating} | ${m.count} | CS $${m.sglMin}-${m.sglMax}/stick | ours $${m.ourMin.toFixed(2)}-${m.ourMax.toFixed(2)}/stick | ${m.saveVsCsFloor != null ? m.saveVsCsFloor.toFixed(0) + '% vs CS floor' : 'n/a'}`);
}
console.log('--- ' + list.length + ' lines');
