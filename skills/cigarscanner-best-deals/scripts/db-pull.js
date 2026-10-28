// db-pull.js — run inside the CigarScanner page via `bladebro act eval`.
// Dumps the entire CigarScanner catalog (~25k rows) into window.__csdb using
// 5000-row pages from the powersearch API.
(async function () {
  const Take = 5000;
  const post = async (skip) => {
    const r = await fetch('https://api.cigarscanner.com/api/cigars/powersearch?Take=' + Take + (skip ? '&Skip=' + skip : ''), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ Search: '', InLists: false, InHumidors: false }),
    });
    return r.json();
  };
  window.__csdb = (await post(0)).map(x => ({ Name: x.Name, LineName: x.LineName, ProductId: x.ProductId, Rating: x.Rating, Prices: x.Prices }));
  for (let skip = Take; ; skip += Take) {
    const arr = await post(skip);
    for (const x of arr) window.__csdb.push({ Name: x.Name, LineName: x.LineName, ProductId: x.ProductId, Rating: x.Rating, Prices: x.Prices });
    if (arr.length === 0) break;
  }
  window.__dbDone = 1;
  return 'done total=' + window.__csdb.length;
})()
