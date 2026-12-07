# CigarPage userscript — migrate to the 2026 BigCommerce/SearchSpring site

Status: **implemented**. Steps 1–8 are done; the evidence and verification
tables below remain the record of what was proven and how.

Read this first if you are the executing agent: section 1 is the evidence you
are inheriting, section 2 is the invariant the rebuild must hold, section 3 is
the ordered work, and section 4 is how you prove each step. Section 5 lists what
will break if you skip a step. Do not re-investigate the site from scratch; the
probe commands in section 1 reproduce every claim if you need to re-check one.

What shipped, against the plan:

| Step | Result |
|---|---|
| 1 | `tests/site/probe.cjs` — 8/8 contract checks, captures four fixtures |
| 2 | `src/` split + `scripts/build.mjs`; 30 unit tests |
| 3 | `BrandIndex` off the live 391-brand directory, verified in-browser |
| 4 | On-demand cart pricing; measured $19.99 against a stated $19.99 tier |
| 5 | Three adapters + detection; 35 fixture assertions |
| 6 | Panel rebuilt; purge-by-SKU toggle at the panel bottom |
| 7 | SearchSpring index: 2,537 products, 7,763 variants, session-cached |
| 8 | `decoded/` and the decode skill removed; README and e2e docs rewritten |

Deviations from the plan, all deliberate:

- Parsers are fixture-tested **in the browser** (`tests/e2e/fixtures.cjs`) rather
  than under `node --test`, because Node has no DOM and adding one would mean a
  dependency. Pure logic still runs under `node --test`.
- `POST /api/storefront/carts` is unusable for priming a cart (422 on both a
  clean session and an existing one), so the probe primes through the
  storefront's own `?action=add` path.
- The plan's 1,200-row category cap was **not** implemented, because it is not
  needed: measured on `/cigars.html`, rows grew 72 → 132 → 192 → 348 with the
  script active, counts stayed reconciled (`n/n`) at every step, and each scroll
  round cost the same ~4 s. The risk was CPU pinning; the observer debounce and
  the "ignore our own moves" rule prevent it.

## 1. What the site is now

Verified live on 2026-11-20 against `https://www.cigarpage.com`. Every claim
below has a reproduction command in section 1.6.

### 1.1 The old DOM is gone

| Old assumption | New reality |
|---|---|
| `table.cigar-grid tbody tr` | Absent everywhere. The only `table` on a deal page is `#grouped-list`. |
| `#grouped-items-container .default-item` + `GroupedLoader` | Absent. `window.GroupedLoader` does not exist. |
| `.cigar-attr-row` / `.cigar-attr-label` / `.cigar-alt-name` | Absent. Replaced by `.product-custom-field` (`<strong>Label:</strong> <span>value</span>`). |
| `.popoverBtn[data-content]` descriptions | Absent. Replaced by `.information-show-details .description`. |
| `span.price` | Absent. Prices are `[data-product-price-without-tax]` and `[data-product-rrp-price-without-tax]`. |
| `/grouped_loader/ajax/getItems/` | Absent. The platform is now BigCommerce Stencil + SearchSpring. |

Old sale URLs 404 or redirect to `/`. `decoded/` manifest entries for those
pages can never match again.

### 1.2 There are now exactly three page layouts

A page is one of these. Detect by selector, not by URL.

**A. Deal page (`deal-list.html`)** — `tr.deals-card` rows inside `#grouped-list`.
Rows load 12 at a time by **infinite scroll**; the URL's `?page=N` is rewritten
as more pages load, so treat it as a progress indicator, not a navigation
contract. Scrolling `/welcome-to-value-town` to exhaustion produced
**508 rows / 508 unique SKUs**, exactly matching that group's `products.length`
in the deals feed. Treat the feed count as the completeness target and stop
scrolling once it is reached, or once two consecutive scrolls add no rows.

Rich, authoritative attributes on each `tr.deals-card`:

```
data-entity-id          product ID (numeric) — same value as BigCommerce product_id
data-member-price-sku   SKU of the listed pack (e.g. KB-CAB5056, K5-CAB5056)
data-name               listing name (e.g. "CAO Brazilia Gol 5pk")
data-product-brand      brand ("CAO", "Oliva", "Acid", "teufel hund")
data-product-category   e.g. "Deals/big-brand-fiver-nip"
data-position           1-based order
```

Row cells: `.information-data .product-name` (full name with vitola and pack),
`.product-custom-field` pairs for **Pack, Size, Strength, Origin, Wrapper,
Filler, SKU**, `.description` text, `[data-product-price-without-tax]` (price),
`[data-product-rrp-price-without-tax]` (MSRP), `.stock` (`In Stock` /
`Out of Stock`), `.strength-bar-content[data-strength]`
(`mild|medium|full`, comma-joined for ranges), and
`button.add-to-cart-button[data-product-id][data-product-sku][data-product-url]`.

Out-of-stock rows have no button but keep `data-member-price-sku`.

**B. Deal page (`deal-grid.html`)** — `article.card[data-member-price-sku]`,
12 at a time by **infinite scroll** (same `?page=N` URL rewrite as A). Carries
`data-product-brand`, `data-product-price`, `data-name`, `data-entity-id`. Price
text lives in `.price-section--primary`; `.card-text` may grow a `Show Details`
control. **Stock is not exposed on these cards** — no `.stock` element, no
out-of-stock text anywhere in the grid. Stock for this layout must come from
SearchSpring `ss_in_stock` (or the per-variant `attributes.available`) keyed by
SKU, or from a failed add. Scrolling it to exhaustion produced **33 cards / 33
unique SKUs**, matching that group's `products.length` (33) in the feed.
Example: `/premium-brand-mystery-flights`.

**C. Category listing** — `article.card[data-product-id]`, **12 at a time, grows
by infinite scroll**, no `?page=` support (a requested `page=2` returns page 1's
contents; `resultsPerPage`/`limit` are ignored). During scrolling the URL
rewrites a `?p=<n>` progress parameter. Cards carry only product ID, title,
image, and price. No brand, no SKU, no stock, no attributes. Examples:
`/cigars.html`, `/brands/<slug>/`, `/samplers/<slug>.html`,
`/cigars/industry-leading-pricing/`.

`/cigars.html` is large: scrolling it passed **1,020 cards** and was still
growing, against a SearchSpring catalog of 2,537. Do not assume a category page
ends; cap the scroll and let enrichment resolve only what the user can see.

### 1.3 Two public JSON APIs replace all page scraping

**SearchSpring search** — `GET https://h6158n.a.searchspring.io/api/search/search.json`
with `siteId=h6158n&resultsFormat=native&resultsPerPage=100&page=N`.

- `pagination.totalResults` = 2537 products; **`resultsPerPage` caps at 100**,
  so a full catalog is 26 requests.
- Every result carries `brand`, `sku` (parent line SKU, not pack SKU),
  `uid` (BigCommerce product ID), `name`, `custom_name_alternative`,
  `custom_uhc_event_desc_2` (marketing description), `price`, `msrp`,
  `ss_in_stock`, `ss_on_sale`, `ss_pct_off`, `ss_price_range`,
  `ss_msrp_range`, `categories_hierarchy`, `imageUrl`, `url`.
- `ss_variants` is an HTML-escaped JSON string. Un-escape `&quot;` then parse.
  Each variant has `mappings.core.{uid,price,msrp,sku}`,
  `attributes.{quantity,available}`, and
  `options.Child.{value,optionId,optionValue}`. **This is the only place a
  pack-level SKU appears in a queryable form**, and the SKUs are
  underscore-prefixed (`_K5-CAB5056`, `_KB-CAB5056-20-B`) — strip all leading
  underscores before comparing. A pack SKU matches exactly one variant.
- Measured on the full catalog: **2,537 parent products, 7,763 variant SKUs**.
  Building a `variantSku → {uid, parent name, brand}` map from `ss_variants` is
  the join that lets a deal row or card find its brand. Spot-checked:
  `K5-CAB5056`, `KB-CAB5056-20-B`, `K5-SOG5554`, `KB-GCM5552-20-B` and
  `KB-FSD6060-30-W` all resolve; `KB-AIA5050-30-B` did **not** appear in any
  variant list. Expect a small unresolved tail and surface it instead of
  guessing a brand for it.
- `filters=[["brand","Oliva"]]` and `facet.brand=` are **ignored**; `q=` is a
  full-text search that does match brand names and SKUs, so filter client-side.
- **`q=<numeric id>` is not a lookup.** It returns unrelated products
  (`q=1053674` returned "Tatiana Caribbean Chill"). Join on `uid` (parent
  product ID) or on the normalised variant SKU, never on a numeric query.
- Brands are inconsistently cased in the data (`Acid`, `acid`, `trinidad`,
  `all saints`, `ozgener family cigars`). Always compare case-folded and
  HTML-entity-decoded (`Black &amp; Mild`).

**HammerDealManager deals feed** — `GET https://deals.brandshopper.com/pub/deals/2-1`
returns `{data: [...]}`, one entry per **active** deal group:

```
groupName        slug used in the page URL and in data-product-category
groupTitle       human deal headline; this is where tier copy appears
                 (e.g. "price drops to $19.99 on 4+", "$15 each on 5+")
isMarketingDeal / isEasterEgg
layout           "deal-list.html" | "deal-grid.html"  → decides row shape (A or B)
deal.startDate / deal.endDate / deal.status
bcCategoryId     BigCommerce category ID (null for some groups)
products[]       {id, productSortOrder, groupId, sku, price} — the full group membership
description      long marketing copy (HTML); not a tier source
```

Only two of the ten active groups state a tier in `groupTitle` ("$19.99 on 4+",
"$15 each on 5+"); the rest state a flat price or a "from $X" range. A tier
parser must treat "no tier found" as the normal case, not an error.

Siblings on the same host: `GET /pub/scorchers/2-1` (flash deals, may be empty),
`GET /pub/member-prices/2-1` (SKU → CP+ member price), and
`POST /pub/cart/{cartId}/adjust` (see 1.4).

### 1.4 Cart pricing is now a second call, not a page price

BigCommerce's own cart JSON is the source of truth, not the DOM:

```
GET  /api/storefront/cart                                 → [] or [cart]
POST /api/storefront/carts            {lineItems:[...]}   → creates a cart
POST /api/storefront/carts/{id}/items {lineItems:[...]}   → adds
PUT  /api/storefront/carts/{id}/items/{itemId} {lineItem:{quantity}} → updates
DELETE /api/storefront/carts/{id}/items/{itemId}          → removes
```

Each physical line item carries `productId`, `variantId`, `sku`, `name`,
`brand`, `quantity`, `originalPrice`, `listPrice`, `salePrice`,
`discountAmount`, `couponAmount`, `parentId`. Cart-level fields:
`cartAmount`, `baseAmount`, `discountAmount`, `discounts[]`.

**Tier and secret pricing is applied by a separate service.** A cart line keeps
its page price until the site posts:

```
POST https://deals.brandshopper.com/pub/cart/{cartId}/adjust
```

Measured: a `CAO Brazilia Gol 5pk` ($25.00 on the page) became **$19.99** per
unit at qty 4 after `adjust`, matching the deal headline. The adjustment is
server-side and is not visible in `salePrice` until the call returns. The site's
own theme does this through `window.HammerDealManager.adjustCart(cartId)` and
`fetch(.../pub/cart/{id}/adjust)` — the userscript must call the same endpoint.

Notes that matter for the rebuild:

- A new cart is created implicitly by `?action=add`; `POST /api/storefront/carts`
  fails with 422 `"Cart Id ... already exists"` once a session cart exists. Read
  `GET /api/storefront/cart` first and reuse.
- Products with required modifiers (the BYO singles parent) cannot be added via
  `/api/storefront/carts/{id}/items`; that returns 422
  `"This product has modifier options"`. They add correctly through
  `/cart.php?action=add&product_id=…&attribute[…]=…` or the page's own button.
- An add link can silently no-op in a background tab. Verify every add by
  re-reading `GET /api/storefront/cart` and matching on `sku`, not on the HTTP
  status.
- Deleting the last line leaves the cart empty but keeps the cart ID; only the
  ID's existence matters for `adjust`.

### 1.5 The brand problem is solved by data, not by name matching

The old script folded 234 hardcoded `KNOWN_BRANDS` entries plus a `BRAND_FOLD`
map and still mis-ID'd items (the README's own brand section is the record of
that). The new site publishes brands in three independent places:

1. `data-product-brand` on every deal row and deal-grid card.
2. `brand` on every SearchSpring hit, including variants' parent.
3. `https://www.cigarpage.com/brands.html` — the storefront's own directory of
   **391 brands**, each with a stable slug (`/brands/drew-estate/`).

The rebuild therefore treats brand as **given data**, and reserves name
matching for the only case where no brand is published: a category card whose
product has not been resolved through SearchSpring yet.

### 1.6 Reproduce any claim

Run these in the bladebro browser (`tools.bladebro.act` with `action:'eval'`),
on any `www.cigarpage.com` page:

```js
// A. Which layout is this page?
JSON.stringify({dealList:document.querySelectorAll('tr.deals-card').length,
  dealGrid:document.querySelectorAll('article.card[data-member-price-sku]').length,
  category:document.querySelectorAll('article.card[data-product-id]').length,
  gridTable:!!document.querySelector('#grouped-list')})

// B. Full deal-group feed
fetch('https://deals.brandshopper.com/pub/deals/2-1').then(r=>r.json())
  .then(j=>j.data.map(d=>({group:d.groupName,layout:d.layout,n:d.products.length})))

// C. SearchSpring page + variant SKUs
fetch('https://h6158n.a.searchspring.io/api/search/search.json?siteId=h6158n&resultsFormat=native&resultsPerPage=100&page=1')
  .then(r=>r.json()).then(j=>({total:j.pagination.totalResults,brands:[...new Set(j.results.map(x=>x.brand))]}))

// D. Cart JSON
fetch('/api/storefront/cart',{headers:{Accept:'application/json'}}).then(r=>r.json())

// E. Tier adjustment (destructive: this really adds to the cart)
//    add qty 4 of product 1031134, then:
fetch('https://deals.brandshopper.com/pub/cart/'+cartId+'/adjust',{method:'POST',headers:{'Content-Type':'application/json'}})
//    → line salePrice 19.99 with cartAmount 79.96
```

## 2. Invariants the rebuild must keep

These are the behaviours the old script had and users depend on. Losing one is a
regression even if the new code is cleaner.

1. **One brand group per product.** A product belongs to exactly one brand
   group for filtering, sorting and counts. The group set sums to the row set.
2. **Purge survives reload**, and a purged brand hides its rows immediately.
3. **Filters compose.** Price, gauge, length, brand and packaging all apply at
   once; a row passes only if every active filter passes.
4. **Counts are visible/total.** A checkbox shows how many of its items survive
   the other active filters, and its total never drops to zero.
5. **The panel is opt-in to failure.** If the page has no products, the script
   logs and does nothing — no exception, no half-built panel.
6. **Nothing is written to the page's own data.** No global mutation beyond the
   script's own namespaced objects; no interference with the site's own event
   handlers or cart flow.
7. **Cart probing leaves the cart as it found it** and never checks out.
8. **Money is never invented.** A price shown as a cart price must come from a
   measured `adjust` response; a page price is labelled as a page price.

## 3. The work

Order matters. Each step ends with a check that can fail; do not start the next
step until the current one is green. Steps 1–4 are preparation that can be
verified without touching the userscript; step 5 onward rewrites it.

### Step 1 — Freeze the evidence

- Copy the probe snippets from 1.6 into `tests/site/` as one Node script that
  runs through the existing `tests/e2e/bladebro-client.cjs` and prints a JSON
  report: layouts seen, deal groups, catalog total, one resolved product per
  brand spelling variant.
- Save the three layout fixtures that step 2 parses: one full `tr.deals-card`,
  one `article.card[data-member-price-sku]`, one `article.card[data-product-id]`,
  and one SearchSpring hit with `ss_variants`. Store the outer HTML, not a
  screenshot.
- Record the report in the repo (a small JSON fixture, not a giant capture).

Done when the script runs unattended and its output matches the counts in
section 1 (2537 catalog, 391 brands, ≥1 `deal-list` group with `tr.deals-card`).

### Step 2 — Model the data, test-first

Split the single 2,741-line userscript into a few plain source files under
`src/` and add a dependency-free `scripts/build.mjs` (Node's own `fs` plus
string concatenation, ~30 lines) that emits `cigarpage-filter.user.js` with the
userscript header prepended. This is a deliberate change: the current file is
too large to unit-test, and the price, brand and adapter logic all need tests
that do not require a browser. The built `.user.js` is committed, so the raw
GitHub install URL keeps working unchanged; only the source layout moves.

Source files, each a plain IIFE-visible module (no imports, no bundler):

- `src/model/parse.js` — parsers, DOM in, data out. No network, no state.
- `src/model/brand.js` — `brandKey`, `BrandIndex`, the alias list.
- `src/model/price.js` — price/tier arithmetic, including the `groupTitle`
  tier parser. Only 2 of the 10 live groups state a tier; the other 8 state a
  flat or "from $X" price. The parser returns "no tier" for those and never
  guesses one to fill the gap.
- `src/model/index.js` — builds `Map<uid, product>` and
  `Map<variantSku, {uid, brand, name}>` from SearchSpring. This is the join used
  by every layout; it must record unresolved IDs rather than inventing a brand.
- `src/adapters/*.js` — one per layout (step 5).
- `src/panel.js` — UI construction and event wiring.
- `src/styles.js` — the 448-line injected CSS block, moved verbatim.
- `src/cart.js` — cart API and `adjust` calls.
- `src/main.js` — detection, bootstrap, observer.

Model functions and their contracts:

- `parseDealRow(rowElement)` → `{productId, sku, name, pack, brand, …}` where
  `productId` is the **pack** ID and `sku` the pack SKU. Takes an `Element`;
  returns data only. Unit-test against saved HTML fixtures.
- `parseDealCard(cardElement)` → same shape for `deal-grid` layout.
- `parseCategoryCard(cardElement)` → `{productId, name, price}` only, where
  `productId` is the **parent** ID, with `brand: null, sku: null` so the caller
  must enrich.
- `parseSearchSpringHit(hit)` and `parseVariant(rawVariant)` → normalized
  product/variant records. `parseVariant` must strip leading `_`, decode
  `&quot;`, and reject malformed JSON without throwing.
- `brandKey(name)` — the single normalizer: lowercase, decode HTML entities,
  fold punctuation and whitespace. **All** brand comparison goes through it.

Done when every parser has a passing test built from a real fixture captured in
step 1, including one deliberately malformed input per parser, and
`node scripts/build.mjs && node --check cigarpage-filter.user.js` is green.
Tests live in `tests/unit/` and run with Node's built-in runner
(`node --test tests/unit/`), so no test framework is added.

### Step 3 — Build the brand catalog

- A `BrandIndex` built at runtime from `/brands.html` (391 entries:
  display name + slug), cached in `localStorage` with a 7-day TTL and a version
  key so a site change invalidates it.
- `BrandIndex.resolve(rawBrand)` → canonical display name. Uses exact
  case-folded match first, then the directory's slug as a second key, then a
  fuzzy pass over the full directory only.
  The slug rule is verified against all 391 entries: lowercase, **delete**
  apostrophes and quote characters, then replace every other non-alphanumeric
  run with `-` and trim. Only 9 of 391 names need it (`Canaria d'Oro` →
  `canaria-doro`, `Pirate's Gold` → `pirates-gold`); the other 382 match a
  plain lowercase-and-hyphenate.
- The old `BRAND_FOLD` map is **deleted**. Sub-brand folding becomes an explicit,
  short, reviewable alias list applied on top of the directory — and only where
  the directory itself gives the parent brand (`/brands/acid/` → `Acid`, which
  maps to `Drew Estate` only if the user's alias list says so).

  Later note (v4.0.0): folding grew back into four named tables —
  `BRAND_FOLD`, `MARCA_BY_TITLE`, `BRAND_CANONICAL`, `BRAND_RENAMES` — because
  the site tags product lines as brands and some marcas exist only in a product
  title. `BrandIndex.resolve(rawBrand, title)` therefore takes the product title
  as a second argument, and `BrandIndex.resolveTitle(title)` covers a row no
  source branded. `src/model/brand.js` and `README.md` are the current
  authority; the reasoning in this step still holds (fold only where a decision
  is declared, and never guess a parent from a name).

Done when: a test asserts all 391 directory brands resolve to themselves; the
alias list resolves each alias to its parent; and no unresolved brand silently
falls back to `Unknown` without appearing in a counter the panel can display.

### Step 4 — Decide the price strategy per page type

This is the step that changes the product. Write the decision down before coding
it, because it is the one place where "what the page shows" and "what the cart
charges" diverge.

- **Deal pages (A and B)** get a **tier-aware price display** driven by
  `POST /pub/cart/{id}/adjust`. The panel gains a price mode: page price, or
  cart price at quantity N. Measured tiers in the live feed are 1, 4 and 5, so
  offer 1 / 4 / 5 / 10 plus a free-form quantity box; the box is the only way
  to reach a tier the feed does not name.
  Because a 508-row deal page cannot afford 508 cart adds, the cart price is
  probed **on demand** — for the row the user asks about — and the row is
  labelled `cart price @ qty N` until a real `adjust` response arrives. No row
  ever shows a guessed cart price.
- **Category listings (C)** keep page prices. They may optionally show the
  cart price for the single product being hovered, but the default is page
  price, for the same reason.
- The `decoded/` file mechanism is **retired**. It existed because the old site
  hid cart prices; the `adjust` endpoint replaces it. Keep the files in the repo
  until the new code is proven, then delete them and the decode skill in a
  separate change.

Done when a written decision exists in this plan's companion doc
(`PRICE-STRATEGY.md`) covering: which quantity tiers are offered, when a probe
runs, what the panel shows while a probe is in flight, and how a failed probe
is surfaced.

### Step 5 — Rewrite the page adapters

- `src/adapters/dealList.js`, `dealGrid.js`, `categoryListing.js`, and a
  `detectPage()` that returns exactly one adapter or `null`.
- Each adapter exposes `{ rows(), observe(cb), hideTargetFor(row), complete }`.
  `observe` uses one `MutationObserver` per page, debounced, and must ignore
  its own DOM writes (the old script's infinite-sort-loop bug is the precedent).
- Infinite scroll requires the observer path; there is no pagination fallback.
  Deal pages scroll the same way and share that code.
- Category listings cap the number of managed rows at a documented limit
  (start at 1,200) and stop observing beyond it, so an endless scroll cannot
  degrade the page. The cap is a constant, not a heuristic.
- Rewrite `extractElementData` entirely against section 1.2. Delete every
  selector that no longer exists.
- On deal pages, the adapter must also stop scrolling at the feed's product
  count for that group, so "all rows loaded" is a checkable fact rather than a
  timing guess.

Done when the adapter tests run against fixtures for all three layouts and the
suite asserts "exactly one adapter matches" for each fixture.

### Step 6 — Rebuild the panel

Preserve every existing control and behaviour from section 2. Add:

- **A purge-mode toggle at the bottom of the floating panel** with two states:
  `Purge by brand` (current right-click on a brand checkbox) and
  `Purge by SKU`. The toggle persists in the same `localStorage` state object.
- In SKU mode, `contextmenu` on a product row/card opens a small menu showing
  the resolved SKU and the product name, with **Purge this SKU**. Purging a SKU
  hides that row and every other row with the same normalized SKU, now and on
  later visits.
- SKU purges are stored in `purgedSkus[]`. Brand purges stay in
  `purgedBrands[]`. The two are independent: a SKU purge does not imply a brand
  purge, and a brand purge does not delete SKU entries.
- The brand context menu keeps working in **both** modes on a brand checkbox,
  because a checkbox is not a product row. In brand mode, right-clicking a
  product row opens that row's brand menu. Only the SKU-mode product-row menu
  differs.
- Because a category card has **no SKU in the DOM**, SKU mode must resolve it
  before offering the menu: look the product ID up in the enriched index
  (step 7). While unresolved, the menu shows the product name and an explicit
  "SKU not known yet" state; it must not silently purge by name.
- Removing a SKU purge happens from a list in the panel, the same way restored
  brands are already listed, so no state is invisible or hand-editable.

Done when: the toggle is present on every layout; a SKU purge survives a
reload; a brand purge and a SKU purge can coexist; and a right-click on a brand
checkbox still opens the brand menu in both modes.

### Step 7 — Build the enrichment index

Category cards lack everything. Resolve them lazily:

- One background fetch of the full SearchSpring catalog (26 requests, 2537
  rows) into an in-memory `Map<uid, record>` plus `Map<sku, variant>`.
- Throttle to sequential requests with a small delay; abort on page unload.
- Cache the compact form in `sessionStorage` (or `localStorage` with a short
  TTL) so a reload does not refetch 26 pages.
- Deal rows and deal cards are already rich; they are not blocked on the index.
  They may still consult it for a better name or description.

Done when: on `/cigars.html`, every visible card has a resolved brand and SKU
once the index finishes, and a card that fails to resolve is visibly marked
rather than guessed. "Finishes" means all 26 pages are accounted for:
`pagination.totalResults` equals the fetched row count, or the panel reports the
shortfall explicitly.

### Step 8 — Retirement and cleanup

- Delete `decoded/` handling from the userscript (`loadDecodedPrices`,
  `buildDecodedUi`, `parseDecodedFile`, `findDecodedEntry`, and the
  `DECODED_BASE` keys).
- Delete the `skills/decode-cigarpage-sale` skill and the `decoded/` directory
  once the e2e suite proves cart prices work without them. Do this as its own
  commit, after step 4's strategy is live.
- Update `README.md` for the new panel and the SKU toggle; update
  `tests/e2e/README.md` for the new page types.
- Remove the stale URLs and assertions from `tests/e2e/run.cjs`.

## 4. Verification and validation

Each step has an owner-check, an independent-check, and a failure signal. The
independent check must not reuse the code under test.

| Step | Owner check | Independent check | Failure signal |
|---|---|---|---|
| 1 | probe script exits 0 | compare counts against section 1 by hand in the browser | catalog ≠ 2537, brands ≠ 391 |
| 2 | parser unit tests pass | feed each fixture to a second, inline implementation in the test file and compare outputs | any field disagrees |
| 3 | all 391 brands round-trip | open `/brands.html` and spot-check brands whose source casing differs: `Acid`, `Black & Mild`, `trinidad`, `ozgener family cigars` | unresolved or wrong-case brand |
| 4 | price strategy doc exists | reproduce the $25 → $19.99 adjust by hand in the browser | adjust does not change `salePrice` |
| 5 | adapter tests pass | inject the script on each of the three live layouts and read the panel's row count | row count ≠ DOM row count |
| 6 | unit test for both purge modes | reload after a purge on each layout | purge does not persist or hides the wrong rows |
| 7 | index completion test | on a category page, compare 5 random cards' resolved brand against `/brands/<slug>/` | mismatch or unresolved card |
| 8 | `git grep decoded` is clean | `node tests/e2e/run.cjs` passes end to end | any suite depends on a retired file |

Additional gates for every step: `node scripts/build.mjs` then
`node --check cigarpage-filter.user.js`, `node --test tests/unit/` green, no
`console.log` left in production paths except the existing single boot line, and
the full e2e suite green before the next step starts.

**Cart hygiene gate**: every probe test ends with a cart read showing zero
physical lines. A test that leaves a line is a failure even if its assertions
passed.

**Mid-process human checkpoints** (the only places the executing agent stops):

1. After step 4 — the price strategy is a product decision; the user confirms
   which quantity tiers the panel offers.
2. After step 6 — the purge-by-SKU UX is confirmed against a screenshot before
   the rest of the panel is wired.
3. Before step 8 — the user confirms deleting `decoded/` and the decode skill.

## 5. Known traps

- **Brand casing is not normalized in the source data.** `brandKey()` is the
  only comparator. Never compare brand strings directly.
- **`ss_variants` is HTML-escaped JSON inside a JSON string.** One decode, then
  parse. A failed parse must not throw the whole enrichment.
- **Brand slugs delete apostrophes rather than hyphenating them.** `Pirate's
  Gold` → `/brands/pirates-gold/`, not `pirate-s-gold`. Use the verified slug
  rule in step 3.
- **Pack SKUs are underscore-prefixed in variant data** and unprefixed in deal
  row attributes. Normalize by stripping leading `_` on both sides.
- **SearchSpring ignores facet parameters.** Do not build server-side brand
  filters; fetch and filter locally.
- **Category pages have no pagination hook.** Page N returns page 1's content;
  only infinite scroll works. An adapter that assumes `?page=` will silently
  duplicate rows.
- **Deal pages also infinite-scroll**, and they rewrite `?page=N` as they go.
  Both layouts therefore share one scroll-and-observe strategy; do not write two.
- **A full deal page is large.** `/welcome-to-value-town` reaches 508 rows, and
  `/cigars.html` exceeded 1,020 cards while still growing. A per-row cart probe
  is impossible at that scale; only sampled or on-demand pricing is affordable.
- **Category scroll is unbounded.** Cap the row count the panel manages (the
  existing panel already has no cap; add one and document it) so a scroll to the
  end of `/cigars.html` cannot pin the CPU.
- **`POST /api/storefront/carts` fails once a cart exists.** Always GET first.
- **Modifier products reject the JSON add path.** Use `/cart.php?action=add`
  with `attribute[…]` for those, or drive the page's own button.
- **A background-tab add can no-op.** Verify by SKU after every add.
- **The adjust endpoint is not idempotent in a useful way.** Call it after the
  cart reaches its final state for the quantity being measured, then read.
- **MutationObserver + sorting loops.** The old script had a documented infinite
  loop from re-appending tracked rows; the new adapter must treat its own moves
  as non-events.
- **Deal rows and category cards identify products at different levels.** A deal
  row's `data-entity-id`/`data-member-price-sku` is the *pack* (e.g.
  `KB-AIA5050-30-B`); a category card's `data-product-id` and a SearchSpring
  hit's `uid` are the *parent* (e.g. `1048994`). A deal-row ID does not appear in
  the parent index at all. Join deal-row SKUs through `ss_variants`, and category
  cards through `uid`; never assume the two ID spaces meet.
- **`data-product-brand` values are not always the display brand**
  (`Cigar Sampler`, `teufel hund`, `all saints`). Route them through
  `BrandIndex.resolve` and keep the raw value for the SKU menu's tooltip.
- **`deal-grid` cards do not expose stock.** Never infer "sold out" from a
  missing button on that layout; take stock from `ss_in_stock`, the variant's
  `attributes.available`, or a failed add.
- **The deals feed is a snapshot with no stock field.** `products[]` carries
  SKU and price only. Do not read stock from it.

## 6. Out of scope

- The removed `cigarpage-deal-log` skill stays removed.
- Checkout, payment, account, and login flows are untouched.
- No new runtime dependency or bundler is introduced. The script stays a single
  `@grant none` `.user.js` that users install from the existing raw URL; the
  source split in step 2 is concatenated by a ~30-line Node script with no
  packages, and its output is committed.
- `infographic/` is regenerated only if the panel layout changes enough to make
  its screenshots wrong, and that is a separate change.
