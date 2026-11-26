# E2E test suites

Browser end-to-end tests that drive the **real** userscript against the live
cigarpage.com pages, plus a fixture suite that runs the parsers against captured
markup.

## Prerequisites

- `bladebro` installed globally and resolvable under
  `%APPDATA%\npm\node_modules\bladebro\bin.js` (the client resolves that path
  directly).
- A network connection to `https://www.cigarpage.com`.
- A current `cigarpage-filter.user.js`: run `node scripts/build.mjs` first, since
  the suites inject the built file, not `src/`.

## Suites

```bash
node tests/e2e/fixtures.cjs   # parsers + layout detection against fixtures
node tests/e2e/live.cjs       # the three real layouts, filters, SKU and brand hiding
node tests/e2e/probe.cjs      # real cart-price measurement, then cleanup
```

Each prints a PASS/FAIL list and exits non-zero on any failure.

- **fixtures** — injects the model into a blank page, then parses the committed
  fixtures in `tests/unit/fixtures/`. Fast and deterministic. This is the suite
  that fails when CigarPage changes its markup, so run `node tests/site/probe.cjs`
  to re-capture after a site change.
- **live** — deal-list, deal-grid and category pages. Asserts the panel builds,
  brands resolve, filters hide and restore rows, SKU, line and brand hiding
  persist, the Purged tab lists what is hidden, a recommendation carousel is not
  mistaken for a listing, and the cart is empty afterwards.
- **probe** — reads the deal headline from the deals feed, measures a real cart
  price through the panel's own menu action, checks the visible copy was patched,
  compares against the stated tier when the cart actually applies one, confirms a
  customer's existing cart line survives the measurement, and measures a brand
  once to check every product of that brand is re-priced.

## Why the parsers are tested in a browser

Node ships no DOM, and the userscript has no dependencies. Rather than add one,
the DOM parsers are tested where a DOM exists: inside the e2e browser, against
fixtures captured from the live site. Pure logic (brand keys, tiers, money,
variant parsing, the catalog loader) runs under `node --test` in `tests/unit/`.

## Notes

- The suites hit the live site, so row counts and product names drift. Assertions
  avoid exact counts wherever the site can legitimately change one.
- `/cigars.html` grows by infinite scroll and effectively never ends; the live
  suite uses a bounded category page instead.
- On Windows the client kills bladebro and its Chrome child with
  `taskkill /T /F` on exit. Any orphaned Chrome left behind is a test browser and
  is safe to close.
- Colour output in PowerShell: `node` writes ANSI codes to a redirected pipe.

## Files

- `bladebro-client.cjs` — minimal MCP stdio client; also normalises the advisory
  text bladebro appends to eval results and reads back payloads it spills to an
  artifact file.
- `harness.cjs` — tiny assertion/reporting harness.
- `fixtures.cjs` — the fixture-driven parser suite.
- `live.cjs` — the three-layout suite.
- `probe.cjs` — the cart-price measurement suite.

The live suite also covers the behaviours a regressing refactor is most likely
to break: that the whole listing loads, that filtered rows stay in the DOM under
a hide marker, that details are injected rather than toggled, and that no brand
is displayed in all lowercase or long-form all caps.
