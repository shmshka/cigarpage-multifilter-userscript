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

Each prints a PASS/FAIL list and exits non-zero on any failure. A live suite can
also print **SKIP**: the environment could not supply what the test needs (the
deals feed was unreachable, no sale stated a quantity tier, the cart endpoint was
rate-limited). A skip is counted separately and never hides a failure.

- **fixtures** — injects the model into a blank page, then parses the committed
  fixtures in `tests/unit/fixtures/`. Deterministic for the parsers, though it does
  read the live `/brands.html` directory for one check. This is the suite that
  fails when CigarPage changes its markup, so run `node tests/site/probe.cjs` to
  re-capture after a site change. The fixture sources are **pinned on purpose**: a
  fixture is a contract specimen whose exact values are asserted on, so
  re-capturing from whichever sale is largest today would make those assertions
  describe a different page every run. Replace a retired source deliberately.

  The site probe names its sources through environment variables, because a
  retired sale must be a decision rather than a silent re-capture:

  | Variable               | Supplying it                                                         |
  | ---------------------- | -------------------------------------------------------------------- |
  | `CP_FIXTURE_DEAL_LIST` | deal-list page to capture from (defaults to `welcome-to-value-town`) |
  | `CP_FIXTURE_DEAL_GRID` | deal-grid page; **required**, since no grid sale is stable           |
  | `CP_FIXTURE_CATEGORY`  | category page (defaults to `/brands/cigar-samplers.html`)            |

  A missing or retired source is a named `FAIL` that says which variable to set,
  not a silent "not found". Capturing rewrites the committed fixtures, so review
  `git diff tests/unit/fixtures/` and keep the change only when the markup really
  moved.

- **live** — deal-list, deal-grid and category pages. Asserts the panel builds,
  brands resolve, range controls and defaults are present, filters hide and
  restore rows, SKU, line and brand hiding persist, category cards purge by
  catalogue line, panel collapse/font/position state is saved, the Purged tab
  lists what is hidden, a recommendation carousel is not mistaken for a listing,
  and the cart is unchanged afterwards.

  Sale pages are **discovered from the deals feed at run time**, never named:
  those pages rotate daily, and a stale slug reads as a product failure. A
  candidate must have the layout the section asserts on, be an active non-easter-
  egg deal, clear a size floor, and render the selector it is validated against.
  Override a chosen target with `CP_TARGET_OVERRIDE=<groupName>`; the picker logs
  every target it chose, with its advertised count, so a failure can be reproduced
  against the same page.

  The large-sale section asserts on the fill's own report
  (`window.__cpListingFill`), not only on the row count: the feed backfill can pad
  a truncated walk to the advertised total, so a row count cannot prove the pager
  reached the end. Measured directly, a two-page cap produced the full 508 rows
  with 484 backfilled.

- **probe** — reads the deal headline from the deals feed, measures a real cart
  price through the panel's own menu action, checks the visible copy was patched,
  compares against the stated tier when the cart actually applies one, confirms a
  customer's existing cart line survives the measurement, and measures a brand
  once to check every product of that brand is re-priced. A list-layout sale is
  enough; when no headline states a tier, only the tier comparison skips.

  It snapshots the cart first and removes **only the lines it added**; it never
  clears the cart. If the cart cannot be read, the probe skips instead of mutating
  a cart it cannot safely restore. The storefront rate-limits
  `/api/storefront/cart` when the suite is run repeatedly, so a 429 is reported as
  a skip rather than an empty cart.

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
- Discovery rules are tested without a browser in `tests/unit/targets.test.cjs`, so
  a mistake in "which page is a valid target" fails in 50 ms rather than by
  choosing the wrong sale and reporting a product failure ten minutes later.

## Files

- `bladebro-client.cjs` — minimal MCP stdio client; also normalises the advisory
  text bladebro appends to eval results and reads back payloads it spills to an
  artifact file.
- `harness.cjs` — tiny assertion/reporting harness, with a third outcome (`skip`)
  for an environment that cannot supply what a test needs.
- `targets.cjs` — reads the deals feed and picks a validated page per layout.
- `fixtures.cjs` — the fixture-driven parser suite.
- `live.cjs` — the three-layout suite.
- `probe.cjs` — the cart-price measurement suite.

The live suite also covers the behaviours a regressing refactor is most likely
to break: that the whole listing loads, that filtered rows stay in the DOM under
a hide marker, that details are injected rather than toggled, and that no brand
is displayed in all lowercase or long-form all caps.
