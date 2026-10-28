---
name: decode-cigarpage-sale
description: Decode a CigarPage "secret sale" page into the decoded/<slug>.txt cart-price file the cigarpage-multifilter userscript reads. Drives the bladebro MCP browser: adds each listing item to the cart alone, reads the discounted total, removes it, and rewrites the price file plus decoded/index.json. Use whenever the user asks to decode a CigarPage sale, get the real cart prices for a sale page, refresh or update the decoded prices, or top up a decoded file after new items appear — even if they don't say "decode".
---

# decode-cigarpage-sale

Turn a CigarPage secret-sale page into a price file the `cigarpage-filter.user.js`
userscript reads from `decoded/` on GitHub. Every item is measured alone in the
cart: add → read the discounted total → remove → next.

## Outputs

- `decoded/<page-slug>.txt` — aligned, tab-delimited plaintext:
  `Name <TAB> Pack <TAB> Page $ <TAB> Discount % <TAB> Cart $`, with `#` header
  comments carrying the source URL and capture date.
- `decoded/index.json` — the manifest the userscript reads, regenerated from the
  files' own headers so it never drifts.
- The sweep's rows JSON (a temp file) — raw per-item results (sku, subtotal,
  discount amount, coupon) for a re-run.

The skill never commits or pushes; the user reviews and publishes `decoded/`.

## Hard rules

- Drive the **bladebro MCP browser** — in opencode, call `tools.bladebro.*` from
  `execute`. Never touch the user's normal Chrome profile or an unrelated browser.
- Cart is add/remove only. Do not proceed to checkout, payment, or any order
  action, and do not ask for or handle credentials; if a login is needed, let
  the user sign in directly in the bladebro window.
- Do not invent prices. Failed items are recorded and skipped; report them.
- Leave the cart empty when finished.

## Workflow

### 1. Navigate to the sale page

`tools.bladebro.act({ action: 'navigate', url: '<sale url>' })`

Done when the page title shows the sale (not a Cloudflare "Just a moment…"
wall) and `button.addToCart` count is > 0. If a challenge appears, tell the user
to complete it once in the bladebro window; do not retry in a loop.

### 2. Verify the listing is whole before sweeping

The grid is batched: `GroupedLoader` fetches it in sequential ~100-item POSTs.
A quiet button count does not prove completeness — Cloudflare can 403 individual
batch POSTs while page GETs keep working, the loader skips the batch and still
finishes with `eol: true`. Sweep only a verified listing.

Read the loader state (one eval):

```js
(() => { const gl = window.GroupedLoader;
  return JSON.stringify({ eol: gl.eol, counter: gl.param.counter,
    trackers: gl.trackers,
    buttons: document.querySelectorAll('button.addToCart').length,
    rows: document.querySelectorAll('table.cigar-grid tbody tr').length }); })()
```

Poll every ~15 s until `eol` is true and the button count is stable, then:

- Treat any `counter >= 1` tracker with `itemsCount: 0` as a dead batch
  (`counter: 0` legitimately reports 0). Re-check once after a pause — a batch
  can still be in flight.
- Refill dead batches through the site's own append path, not raw DOM injection:
  POST the same params (`product_id`, current `deal_salable`, `preview: 0`, the
  failed `counter`) via `jQuery.ajax`, feed a `status: 'items'` payload with
  non-empty `html` into `GroupedLoader.processResponse`, then re-assert
  `GroupedLoader.eol = true` so the auto-loader does not duplicate rows.
  Preserve/restore `GroupedLoader.param.counter` around the call — `counter: 0`
  appends wipe the container.
- Expect Cloudflare 403s on refills: retry with backoff (~8 tries, ~2.5 s apart),
  shrink to ~3 counters per eval if the CDP call times out on a heavy DOM, and
  confirm the button count grows ~100 per refilled batch.
- Dedupe by `data-productsku` (first DOM occurrence) and record
  rows / buttons / distinct-SKUs together. Out-of-stock rows carry no button, so
  `buttons <= rows` is normal (736 rows − 11 out of stock = 725 buttons, seen live).

Done when `eol` is true, no dead tracker remains, buttons equal distinct SKUs,
and the three counts are recorded. Reconcile with any total the user gives — a
mismatch means batches are still missing, not that the user is wrong.

### 3. Clear the cart and stash the decode payload

- Run `scripts/clear-cart.js` as one eval. Expect `{ removed: n, lines: 0 }`.
- Stash the chunk source once so later evals stay small:
  `window.__crawlTpl = <JSON.stringify(<scripts/crawl-chunk.js source>)>; window.__decoded = [];`
- Note `N` = the button count. The worklist is indexes `0..N-1`, stable while
  this page instance stays open.

Done when cart lines are 0, `window.__crawlTpl` is set, and `__decoded` is empty.

### 4. Sweep the listing in chunks

Chunk size is **4** with a 300 ms pace — about 18 s of work, safely under
bladebro's 30 s CDP eval timeout, which killed size-6 chunks repeatedly. Per
chunk: eval the stashed template, parse the result, push it into
`window.__decoded` (the page-side checkpoint). One `execute` block runs ~8-12
chunks; checkpoint after each block with
`localStorage.setItem('sweep', JSON.stringify(window.__decoded))` — it survives
a page reload, so a browser restart costs only the in-flight block.

```js
// per chunk: indexes array of 4, pace 300
eval(window.__crawlTpl.split('__INDEXES__').join('[12,13,14,15]').split('__PACE_MS__').join('300'))
```

Replace with `split(…).join(…)`, not `String.replace`: the payload's header
comment also contains the placeholder names, and `replace` rewrites only the
first occurrence — the comment — leaving the invocation with `__INDEXES__ is
not defined`.

Parse the act result: strip a leading `result: `, then `JSON.parse`; payloads
over ~8 KB spill to an artifact file (`~/.blade/artifacts/…`) — read the file
back with your file tools and unquote the outer JSON string once.

Watch for the stall: `✗ error: CDP command timed out after 30s`. The page-side
async function may keep running after the timeout — do not simply retry:

1. Probe the cart line count and the index set in `window.__decoded`.
2. If a cart line is left over, run `clear-cart.js` again.
3. Resume at the smallest worklist index missing from that set — not at
   `__decoded.length`: a stalled chunk can complete late and push its items, so
   a re-run duplicates a chunk and the raw length overstates coverage (a live
   run skipped indexes 712–715 exactly this way). Dedupe by index before
   reconciling counts.

If the same chunk stalls twice in a row, stop and ask the user — that is a
walled session or a site change, not a transient.

Abort the sweep after 8 consecutive failed items rather than hammering a blocked
session. Keep a failed item in `__decoded` with its `error` string — failures
are data, not noise.

Done when every worklist index appears once in `__decoded`, as either a decoded
item (finite `cartPrice`) or a recorded failure.

### 5. Reconcile counts

From `__decoded` (dedupe by index, keep the first):

- `decodedOk + failed = N`.
- Failed entries keep item name + error. An add can reject with a JSON body even
  on HTTP 200 — e.g. `{"status":"ERROR","message":"This product is currently
  out of stock."}`. Record it and move on.

Done when the equation balances and the failure list is ready for the report.

### 6. Write the decoded files and report

Assemble rows `{name, pack, pagePrice, cartPrice, discount}` from successful
items only, sorted by index — the writer rejects any row without a finite
`cartPrice`, so filter failures first.

```powershell
node .\skills\decode-cigarpage-sale\scripts\write-decoded.mjs write `
  --url "<sale url>" --rows <rows.json> --captured YYYY-MM-DD --repo <repo-root>
```

Report buttons/rows, decoded, failed (names + errors), skipped, and the file
path; remind the user that `decoded/` must be pushed to GitHub `main` before the
userscript sees the new sale.

Done when `decoded/<slug>.txt` and `decoded/index.json` are written, the cart is
empty, and the summary is reported.

### Top-ups and re-runs

- Sale pages insert new items at the **top**, shifting indexes. To top up,
  compare the decoded file against the page and decode only the missing
  positions; existing rows merge by index.
- Captured prices are point-in-time — when a later sweep shows a different page
  price, the userscript reports it as changed and leaves that row alone.
- The MCP browser may idle-shutdown between sessions; probe `location.href`
  before resuming and re-navigate if it reset.

## Files

- `scripts/clear-cart.js` — empties the cart via the site's delete links.
- `scripts/crawl-chunk.js` — the per-item decode payload (placeholders
  `__INDEXES__`, `__PACE_MS__`).
- `scripts/write-decoded.mjs` — `write` formats rows and upserts the manifest;
  `rebuild-index` rescans `decoded/*.txt` (for hand-added files).
- `scripts/browser.ps1`, `scripts/crawl.ps1` — the legacy CLI lane, kept only
  for sessions without the MCP.

## Site mechanics (CigarPage, verified 2026-10)

Re-verify against the live page if the site changes.

- **Listing**: `table.cigar-grid tbody tr`; each in-stock row holds
  `button.addToCart` with `data-productid`, `data-productsku`,
  `data-productname`, `data-productprice`. Out-of-stock rows have no button.
- **Item identity**: name from `.cigar-alt-name`; pack from the
  `.cigar-attr-row` whose `.cigar-attr-label` is `Pack`.
- **Add to cart**: POST `/coreoverrides/checkout_cart/add/add` with
  `X-Requested-With: XMLHttpRequest`, form body
  `form_key=<input[name="form_key"].value>&product=<id>&related_product=&qty=1&isAjax=1`.
  The form key lives in the DOM input, not `window.FORM_KEY`. A JSON body with
  `"status":"SUCCESS"` means the add worked.
- **Cart totals**: GET `/checkout/cart/`. The line price
  (`#shopping-cart-table .cart-price .price`) is the *list* price. With exactly
  one line in the cart, the real cart price is the **Grand Total** from
  `#shopping-cart-totals-table`; the discount is the
  `Discount (... code automatically applied)` row;
  `discount% = (1 − GrandTotal / Subtotal) × 100`. Discount rates are **not
  uniform** (25% and 30% both observed on one page) — measure each item alone.
- **Remove**: GET the `.btn-remove` href from `#shopping-cart-table` (it carries
  the form key), then confirm the cart has zero lines.

## Recovery notes

- **Cloudflare challenge**: complete it in the bladebro window once; do not loop.
- **Eval payload > ~8 KB**: bladebro spills it to an artifact file; read the
  file back and unquote the JSON string once.
- **Writer exits non-zero**: read its stderr; keep the rows file for a re-run.
- **Empty item name**: an item whose `.cigar-alt-name` is empty can never be
  matched by the userscript; the writer skips it and reports `skipped`.
