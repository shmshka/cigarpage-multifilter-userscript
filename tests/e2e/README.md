# E2E test suite for the CigarPage filter userscript

Repeatable browser end-to-end tests that drive the **real** userscript against
the live cigarpage.com pages, asserting on the actual DOM behaviour.

## Overview

The suite launches **bladebro** (the MCP stealth-browser driver), navigates to
each target page, injects the userscript from `cigarpage-filter.user.js`, and
asserts on the resulting panel + filter behaviour. It then reports a clear
PASS/FAIL list and a total, and exits non-zero on any failure.

Notable architecture points:

- bladebro's MCP server is spoken to over **stdio newline-delimited JSON-RPC**
  (`bladebro-client.cjs`). The browser persists for the whole run, so the suite
  can navigate → inject → click → assert across many tool calls.
- bladebro's `act eval` only reliably returns **single expressions** (no
  `;`/`var`, and IIFEs/`function(){}` return `undefined`). All page queries are
  therefore written as single expressions using the **comma operator** for
  side-effects and arrow/direct expressions for reads.

## How to run

```bash
node tests/e2e/run.cjs            # all suites
node tests/e2e/run.cjs decoded    # one suite (byo | smash | product | decoded)
```

Prerequisites:

- `bladebro` installed globally (`npm i -g bladebro`) and resolvable under
  `%APPDATA%\npm\node_modules\bladebro\bin.js` (the client resolves the npm
  global bin path directly).
- A network connection to `https://www.cigarpage.com`.

Notes:

- On Windows one-shot mode: the suite spawns bladebro's MCP server as a child
  and kills it (and its Chrome child) via `taskkill /T /F` on exit, so it should
  never hang. If any run leaves orphaned Chrome processes, they are bladebro test
  browsers — safe to close.
- Tests hit the live site, so they depend on the site's product content and are
  **not hermetic**. Row counts can shift if products are added/removed.

## What is covered

### Suite A — `.../byo-singles-deal/singles-pickem-sampler.html` (grid table)

The userscript's primary supported page type (`table.cigar-grid tbody tr`):

- **Activation** – rows detected, panel built, no collapsed pill badge, collapse
  button shows ❌ when expanded, three tabs present.
- **Brand folding & one-brand-per-product** – groups are the canonical folded
  houses (`Drew Estate (infused)`, `Drew Estate`, `Undercrown`, `Espinosa`,
  `Foundation`, `Joya de Nicaragua`, `La Gloria Cubana`); no raw sub-brands
  (`ACID`, `601`, `Murcielago`, …) appear as their own groups; the sum of
  per-brand totals covers every row (each product belongs to exactly one brand);
  packaging values never leak into the Brand tab.
- **Brand filter** – unchecking a group hides exactly its rows and re-checking
  restores the baseline.
- **Title-first resolution** – a title that names a brand (e.g. `ACID`) is
  grouped under that brand's house; the description is not consulted for the
  group.
- **Persistence + purge (Hide Always)** – a purged brand written to
  `localStorage` hides its rows after a reload.
- **Range filter (price)**, **Stock (sold-out)** filter, **Alphabetize** sort.
- **Collapse/expand** – icon toggles ❌↔🔷, no pil badge appears, and the panel's
  position is preserved (NOT reset to top-left), including when seeded to an
  explicit custom position.
- **Details injection** – the Details action injects the description rows.

### Suite B — `.../samplers/smash-packs.html` (category listing)

A page with **no** `table.cigar-grid` and **no** `#grouped-items-container
.default-item` (it uses Bootstrap `col-*` product cards):

- The panel is **not** built, and init does **not** throw — i.e. the userscript
  degrades cleanly (logs "No product tables found").

### Suite C — a smash-pack product detail page

Same graceful no-op as Suite B.

### Suite D — decoded secret-sale prices (stubbed `decoded/` source)

Injects the userscript with `window.fetch` stubbed before it runs, serving a
fake `decoded/index.json` + price file built from the page's first row:

- The full-width **"Replace prices with cart-discounted prices."** button
  appears when the manifest has an entry for the page.
- Clicking it strikes through the listed price and inserts the cart price as
  bold purple; clicking again restores the page.
- The button stays hidden when the manifest has no entry for the page.

The fixture is generated at runtime from the live page, so it does not depend
on today's product names or prices.

## Findings worth flagging

The **smash-packs** pages (both the listing and individual product pages) use a
DOM that does **not** match any selector the userscript supports
(`table.cigar-grid`, `#grouped-items-container .default-item`). On those pages
the panel simply does not appear. If you want the filter to work on smash-packs,
the userscript needs a new row-detection path for the Bootstrap-card listing
(`div.col-md-3 ... > .product-image` etc.). The e2e suite currently asserts the
graceful no-op so regressions in that behaviour are caught.

## Files

- `run.cjs` — the suites and the runner (entry point).
- `bladebro-client.cjs` — minimal MCP stdio client for bladebro.
- `harness.cjs` — tiny assertion/reporting harness (`Suite`).
