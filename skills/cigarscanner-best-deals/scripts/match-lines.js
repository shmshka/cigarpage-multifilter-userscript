// match-lines.js — run inside the CigarScanner page after db-pull.js.
// Requires window.__lines (set via inject-lines.js) and window.__csdb.
// Writes matched lines to window.__matched.
(function () {
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const lines = (window.__csdb || []).filter(x => x.ProductId === null && x.Rating && x.Rating.AverageRating != null);
  const byName = new Map();
  for (const x of lines) {
    const n = norm(x.Name);
    if (!byName.has(n) || (x.Rating.RatingCount || 0) > (byName.get(n).Rating.RatingCount || 0)) byName.set(n, x);
  }
  const matched = [];
  const seen = new Set();
  for (const sl of window.__lines || []) {
    const q = norm(sl);
    let hit = byName.get(q);
    if (!hit) {
      for (const [n, x] of byName) {
        if (n === q) { hit = x; break; }
        if (n.includes(q) || q.includes(n)) {
          if (!hit || (x.Rating.RatingCount || 0) > (hit.Rating.RatingCount || 0)) hit = x;
        }
      }
    }
    if (hit) {
      const key = norm(hit.Name);
      if (seen.has(key)) continue;
      seen.add(key);
      matched.push({
        searched: sl,
        csName: hit.Name.trim(),
        rating: hit.Rating.AverageRating,
        count: hit.Rating.RatingCount || 0,
        sglMin: hit.Prices ? hit.Prices.SinglePriceMin : null,
        sglMax: hit.Prices ? hit.Prices.SinglePriceMax : null,
        boxMin: hit.Prices ? hit.Prices.BoxPriceMin : null,
        boxMax: hit.Prices ? hit.Prices.BoxPriceMax : null,
      });
    }
  }
  matched.sort((a, b) => b.rating - a.rating || b.count - a.count);
  window.__matched = matched;
  return 'matched ' + matched.length + ' lines';
})()
