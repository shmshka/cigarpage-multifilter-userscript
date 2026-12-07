---
name: cigarscanner-best-deals
description: Turn a CigarPage sale's rows.json plus CigarScanner's database into a ranked "best deals" report. Explains how to pull the full CigarScanner catalog via its powersearch API (no login), match sale lines to ratings/price ranges, compute per-stick sale prices, and rank lines by rating (vitola-agnostic) or by savings vs. CigarScanner's price floor.
---

# cigarscanner-best-deals

Turn a sale's `rows.json` into a ranked best-deals list using CigarScanner's
catalog data. Assumes the decoder skill has already run and you
have its `rows.json` (usually `%TEMP%\cigarpage-decode-rows-*.json` or the
`-RowsPath` you chose) and/or `decoded/<slug>.txt`.

## What the deliverable looks like

A list of the sale's unique product **lines** (CigarPage product rows grouped
by brand/blend, with size/vitola and pack size removed), each annotated with:

- CigarScanner average rating + review count (**vitola-agnostic** — the line-level rating, not a single size's rating)
- CigarScanner per-stick and per-box price ranges
- The sale's per-stick price (cart price ÷ sticks per box), and the discount that implies vs. the CigarScanner single-stick floor

## Files (all produced by this skill)

- `scripts/build-lines.mjs` — Node: `rows.json` → unique line names (`lines.json`), stripping vitola shape tokens and trailing sizes, deduping.
- `scripts/db-pull.js` — browser-side (via `bladebro act eval`): grabs the entire CigarScanner catalog into `window.__csdb`.
- `scripts/match-lines.js` — browser-side: matches each sale line against catalog line entries into `window.__matched`.
- `scripts/merge-best.mjs` — Node: merges `matched.csv` with `rows.json` → table sorted by the requested order (rating, or savings vs CS floor).

## How CigarScanner's data works (context a reader needs)

- All catalog queries go to one endpoint:
  `POST https://api.cigarscanner.com/api/cigars/powersearch?Take=<N>[&Skip=<N>]`
  with JSON body `{"Search":"<term>","InLists":false,"InHumidors":false}`.
- `Search:""` (empty string) returns the **entire catalog** (~25k rows),
  paged by `Take`/`Skip`. `Take=5000` worked; `Take=500` pages also work.
- Each row is either a **line** (`ProductId: null` — the vitola-agnostic rating & aggregate prices for the whole line, e.g. "Perdomo 20th Anniversary Maduro") or a **product** (`ProductId` set — a specific size/vitola).
- The line-level entry's `Rating` = average over all scans, `Prices.SinglePriceMin/Max` = per-stick USD across US retailers, `Prices.BoxPriceMin/Max` = per-box USD. This is a community scanning app, so the numbers are user-contributed but representative.

## Workflow

### 0. Prerequisite

A `rows.json` array of `{name, pack, pagePrice, cartPrice, discount}` for the
sale you want ranked. The old decoder skill that produced this is gone: cart
prices are now measured by the userscript's **Decode Secret Prices** action, or by
`POST https://deals.brandshopper.com/pub/cart/{cartId}/adjust` after adding the
item to the cart. Build the array from either source before starting.
You also need a browser playing on https://www.cigarscanner.com — start or
reuse any bladebro-driven browser (the catalog API is the same session).

### 1. Build unique sale lines (Node)

```powershell
node .\skills\cigarscanner-best-deals\scripts\build-lines.mjs `
  -Rows "$env:TEMP\<your-rows>.json" -Out "$env:TEMP\lines.json"
```

### 2. Dump the full catalog (browser eval)

Paste `scripts/db-pull.js` into a single `bladebro act eval` call on the
CigarScanner page. It pages through the DB in 5000-row requests and stores a
compact copy in `window.__csdb`. Then run `scripts/match-lines.js` (also
through `bladebro act eval`) — it reads `window.__csdb` plus `window.__lines`
(set `window.__lines` first by evaluating `scripts/inject-lines.js`, which
just inlines `lines.json` into the page as a JS array) and writes the match
table to `window.__matched`.

Big eval outputs (>~8 KB) are saved by bladebro to an artifact file
(`~/.blade/artifacts/`); read them back with `bladebro see --artifact <path>`.

### 3. Flatten matched lines

Export `window.__matched` from the page to `%TEMP%\matched.csv` in the pipe
format `<searched-line> | <csName> | <rating> | <count> | <sglMin> | <sglMax>`:

```js
// bladebro act eval
(function(){
  return window.__matched.map(x => [x.searched, x.csName, x.rating, x.count, x.sglMin, x.sglMax].join(' | ')).join('\n');
})()
```

Write the returned string (a JSON-serialised string of lines) verbatim into
`matched.csv`. If the eval returns an artifact file instead of inline text
(>8 KB), read the artifact path and write its contents (still JSON-quoted —
strip/unquote the outer string).

### 4. Merge & rank (Node)

```powershell
node .\skills\cigarscanner-best-deals\scripts\merge-best.mjs `
  -Rows "$env:TEMP\<your-rows>.json" `
  -Matched "$env:TEMP\matched.csv" `
  -Order rating          # or: savings (vs CS single-stick floor)
  -MinRating 4.2         # optional filter
  -MinReviews 25         # optional filter
```

`merge-best.mjs` computes, for each unique line: our min per-stick cart price
(cart price ÷ box count, minimum across the line's vitolas present in the
sale), the CS-derived single-stick range, and the implied discount vs. the CS
single-stick floor. It prints the ranked table.

### 5. Report

Present the ranked list with these columns:

`Line | Rating | Reviews | CS $/stick range | Our $/stick | vs CS floor`

and reproduce a note explaining that "our $/stick" is cart price ÷ box count,
and "vs CS floor" is (our min) − (CS SinglePriceMin), so negative means we pay
less than CigarScanner's floor. Highlight any lines trading *at or above* CS's
floor (a miss rather than a deal), and any line-level ratings on very small
review counts (interpret cautiously).

## Gotchas

- Do **not** confuse a line rating (`ProductId: null`) with a specific
  product's rating (`ProductId` set). Vitola-agnostic means line entries.
- Fuzzy matching between CigarPage line names and CigarScanner line names is
  imperfect by design — confirm a handful of matches visually before ranking.
- Some CS lines have tiny review counts (1–5); a 4.5 rating on 3 reviews is
  noise. Filter with `-MinReviews`.
- The catalog pull is rate-limited by the endpoint; `Take=5000` worked in
  testing. If a page truncates, re-run from the last successful `Skip`.
