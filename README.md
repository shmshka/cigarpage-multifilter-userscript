# CigarPage Multi-Filter

A userscript that adds a floating filter panel to [cigarpage.com](https://www.cigarpage.com).

## Features

- Filter products by **price per package**, **price per stick**, **gauge**,
  **length**, **brand**, and **packaging**
- Save any range as a **default** that loads automatically on future visits
- **Loads the whole listing without moving the page** — the site shows 12 items
  at a time, and the panel fetches the remaining pages in the background, then
  reports the real total. This includes the pages before the one you opened: a
  URL ending in `?page=3` still loads every product.
- Toggle to **hide sold-out** items
- **Alphabetize** products by brand, then title
- **One-click details** — injects each product's description under its row
- **Cart prices on demand** — decode every visible in-stock pack in one cart
  batch. Changed prices show the original struck through and a purple
  **Cart Price:**. Identical prices stay untouched.
- Brands come from CigarPage's own brand data, so each product has one primary
  brand, and any brand the site publishes in lowercase or ALL CAPS is shown in
  proper case. Mixed multi-brand bundles also name their secondary brands.
- Right-click a **product** to hide its exact pack or its **product line**;
  right-click a **brand** in the panel's Brand tab to focus or hide the brand
- Panel position, collapsed state, hidden brands/lines/SKUs, saved range defaults,
  and font size persist between visits. Checkbox filters and unsaved range
  adjustments reset on each visit.

Filtering never removes a product from the page. Hidden rows stay in the DOM with
a `cp-row-hidden` class and a `data-cp-hidden` attribute, so the storefront cannot
re-render them back into view and the panel can always restore them.

The panel also switches off the storefront's own scroll-to-load while its fetch
walk owns pagination, at the network layer: both kinds of paginated fetch —
SearchSpring `search.json` and the deal page's `?page=N` HTML — are refused, so no
scroll handler or theme re-render can append a page the panel did not ask for.
Hiding the loader's sentinel alone was not enough.

Works on all three of the site's product layouts:

| Layout | Example |
|---|---|
| Deal page, list rows | a current sale, e.g. `/welcome-to-value-town` |
| Deal page, grid cards | a current sale, e.g. `/pre-black-friday-stock-up` |
| Category listing | `/cigars.html`, `/brands/<name>/` |

Sale slugs rotate daily, so those two examples are only that.

## Install

1. Install [Violentmonkey](https://violentmonkey.github.io/), [Tampermonkey](https://www.tampermonkey.net/), or another userscript manager.
2. Open the [raw userscript](https://github.com/shmshka/cigarpage-multifilter-userscript/raw/main/cigarpage-filter.user.js) and click **Install**.

## Usage

A floating panel appears in the bottom-right corner of any CigarPage listing.
Drag it, resize the panel font, and toggle filters to taste. The **🛒** button
right of **ON/OFF** empties the cart after confirmation.

### Range filters

The General tab has one bar each for **Price per Package**, **Price per Stick**,
**Gauge**, and **Length**. The left and right handles meet to form one circle and
cannot cross. **Clear Range** removes the current adjustment. **Set Default**
saves a range in local storage and applies it automatically on future visits;
Price per Package uses **Decode Cart Pricing** in that slot instead.

### Hiding

Right-click a product and the menu offers these actions, with no heading or
product name in the way:

| Action | Result |
|---|---|
| **Hide This SKU** | hides that exact pack |
| **Hide This Line** | hides the product line that pack belongs to |

Right-click a **brand** in the panel's Brand tab to measure or hide the brand.

**Hide This Line** is exact. A line is the storefront's parent product family when
the catalogue knows the pack, with reviewed corrections for storefront typos,
renames and products that have no line.
Hiding the line of "Montecristo No. 3 (5.5"x44) - 5 Cigars" hides "Montecristo
Robusto" but leaves "Montecristo Nicaragua by AJ Fernandez Robusto" visible,
because that product's line is named differently. Wrapper and shade words are
never treated as sizes. Each wrapper variant is its own line ("Rocky Patel The
Edge Habano" and "...Maduro", "CLE Connecticut" and "CLE Habano", "Oliva Serie
G" and "Oliva Serie G Maduro"), so hiding a line hides only that wrapper. A size
inside a house's own name is not a size, so hiding a line never cuts "El Titan de
Bronze" down to "El". When neither the catalogue nor the title identifies a line,
none is offered. Lines hidden before wrapper variants were split stay hidden
under their old folded key until restored.

Everything hidden is listed on the **Hidden** tab, grouped into hidden brands,
lines and SKUs under collapsible headings, each with a Restore button.

### Cart prices

CigarPage applies its quantity discounts in the cart, not always on the page. The
**Price per Package** filter includes **Decode Cart Pricing**. It adds the
currently visible, in-stock packs to the cart at quantity 1, asks the deal service
for the real prices, then restores the cart. Adds travel in one bulk request, and a
rejected batch is halved until the offending row is isolated. A rate-limited
response (HTTP 429) stops the run and reports the wait instead of retrying every
row. Cleanup deletes the probe-only cart in one request. A customer cart is
snapshotted and recreated in one request as well, so its lines are never deleted
one at a time; the confirmation warns that coupon codes may need to be re-added.
If the recreate cannot be verified, the snapshot stays in `localStorage` under
`cigarpage-cart-recovery`. The cart
holds at most 600 products, so a larger visible set is decoded across runs; the
status reports how many rows remain, and a second click continues where the first
stopped. Changed rows keep the shown price struck through and gain a purple
**Cart Price:**. Rows whose cart price matches the shown price are left untouched.

Decoded prices are cached for the current sale URL for 12 hours. Returning to
that sale restores them without another cart write. The same SKU on another sale
does not reuse the cache, and a changed page price invalidates the old entry.

Every decode restores existing line quantities, removes only what it added, and
re-prices the cart. The script never checks out.

### Details and copying

**Details** injects a block under every product that has description data,
containing all of its blend data — SKU, pack, size, strength, origin, wrapper and
filler — followed by the description. Category listings without descriptions mark
the action unavailable. It does not drive the storefront's own Show Details
toggle: that control runs a jQuery animation queue that cannot absorb 134 clicks
and ends in the wrong state. Removing the details and clicking again is immediate
and exact.

The clipboard button copies the visible list as name and size. Safari is routed
through the synchronous selection fallback rather than the async Clipboard API,
which Safari rejects outside a user gesture.

## Troubleshooting

**The panel does not appear.** Confirm the script is enabled in your userscript
manager, then hard-refresh the page (Ctrl+Shift+R / Cmd+Shift+R). The panel only
builds on listing pages (sale pages, `/cigars.html`, `/brands/<name>/`), not on
product pages. If it still does not appear, open the browser console and look for
`[CigarPage Filter]` lines, then [file an issue](https://github.com/shmshka/cigarpage-multifilter-userscript/issues)
with what they say and your browser + manager versions.

**A decode stops with a rate-limit message.** The storefront rate-limits bulk
cart work per visitor (HTTP 429). The message states how long to wait; the cart
snapshot taken before decoding is restored first, so nothing is lost.

## How it works

- **Brands** are read from the storefront itself: `data-product-brand` on deal
  pages, and CigarPage's own brand directory for which houses exist. Four tables
  in `src/model/brand.js` decide identity:

  - `BRAND_FOLD` folds one spelling or one thin line into its house (ACID and
    Deadwood into Drew Estate, Charter Oak into Foundation Cigar Co., Toscanello
    into Toscano). A line is folded when it is thin **relative to the parent**:
    it is kept separate only when it carries enough distinct SKUs of its own and
    the same line is not already filed under the parent. Measured against the
    price log, `Liga Privada` (68 SKUs), `Undercrown` (56), `Blackened` (27),
    `Tabak Especial` (20), `Nica Rustica` (24), `Java` (8) and `JFR` (19) stay
    separate; `601` (5 SKUs against 67 Espinosa rows) and `Caldwell Lost &
    Found` (4 against 361 Caldwell rows) fold, because one line must not appear
    under two labels.
  - `MARCA_BY_TITLE` promotes a marque that has no brand string of its own. The
    site files every Undercrown, Tabak Especial, Java and Blackened product under
    Drew Estate, so the product title is the only evidence of the marque. A title
    only promotes inside its own house, and matching is word-bounded.
  - `BRAND_CANONICAL` writes the house's own name, which wins over the
    directory where the site spells it wrong: `E.P. Carrillo`, `H. Upmann`,
    `AVO`, `J.C. Newman`, `Dunbarton Tobacco & Trust`, `West Tampa Tobacco Co.`
  - `BRAND_RENAMES` maps a display name an earlier version saved to the name this
    version uses. A hidden brand is stored by its display name, so without this a
    rename would silently un-hide it.

  A second comparator, `houseKey`, decides whether two strings are the same
  house: it ignores the conjunction (`and` / `&`) and periods inside an
  initialism (`E.P.` / `EP`), which the site mixes freely. `BRAND_PARENT` names
  a label that stays separate but still belongs to a house, so its own parent is
  not mistaken for a second brand in a bundle.

  Cain and Nub stay separate on purpose. Brands the directory does not know are
  title-cased unless they are an acronym or deliberately mixed-case. Houses the
  directory and the catalog spell differently — West Tampa Cigar Co. / West Tampa
  Tobacco Co., OZ Family Cigars / Ozgener Family — are folded so the tab lists
  one entry. A bundle that names two different houses (Nub & Cain) is listed
  under both, so hiding one leaves it visible; a sampler is packaging and lists
  no brands at all, so the brands it contains cannot keep it on screen.
- **SKUs** are compared with leading underscores and the `-QARR` sale-bundle
  suffix removed, both when hiding and when resolving a brand. Sale pages carry
  `-QARR` on rows the catalog stores without it; comparing raw strings left every
  such row unplaceable and every SKU purge inert.
- **A product the catalog does not list at all** still gets its brand from its own
  title: the longest brand name in the title wins, word-bounded, and two
  characters is the floor so `CAO`, `Nub`, `AVO` and `QI` are not skipped. A title
  that names no brand stays `Unknown`, which is also the sort sentinel that keeps
  unresolved rows at the bottom of the list.
- **SKUs** come from the product attributes on deal pages. Category cards carry
  only a product ID, so their brand and SKU are resolved through CigarPage's
  SearchSpring catalog index (about 2,700 products and 8,100 pack variants),
  cached for six hours per session.
- **Listing pages** are filled by fetching, never by scrolling. Deal pages are
  server-rendered, so `?page=N` returns real rows; category pages are rendered by
  SearchSpring, so the panel rebuilds the page's own query — including search,
  sort, range and multi-value filters — against the public API. The viewport never
  moves.
  The walk is bounded by the deals feed's product count, not by a page cap, so a
  500-product sale loads all 42 pages. Some groups advertise products that none
  of their pages render; those are added from the feed and named from the
  catalog. A product the catalog does not list is labelled by its SKU, with no
  invented blend data and a disabled buy control, because the page never
  rendered a purchasable product for it. While the fetch walk owns pagination the
  site's own scroll loader is blocked, and any row it still manages to add is
  discarded as a duplicate. The fill reports how it ended — feed-complete,
  end-of-listing, duplicate-page, page cap or a failed page — so a truncated walk
  is visible even when the feed backfill pads the row count to the advertised
  total.
- **Sorting** is by brand, then product name, using the canonical brand the panel
  displays. Folding a sub-brand into its house therefore keeps it in the right
  place rather than filing "ACID" under A while the panel lists it under Drew
  Estate.
- **Product lines** use the catalogue's parent product name when the pack resolves,
  with a reviewed table for storefront typos, renames, vitolas at the end of a
  parent name and products that have no line. A wrapper word the parent states
  stays part of the line, so wrapper variants are discrete lines; the folded
  (wrapper-less) key is still computed so purges saved before the split keep
  hiding. Category cards use the same parent name rather than
  their sized card title. Only an unresolved pack falls back to stripping pack and
  size decorations from the title and cutting at the first recognised size
  qualifier ("Robusto", "Toro", "No. 3", a three-digit vitola code). A title with
  no recognised qualifier yields no line, because a guessed line would hide
  products the user never pointed at.

  The vitola vocabulary is **stated, not inferred**. A derivation from the live
  catalogue was measured and cannot separate the two families — the size spread of
  a wrapper (`maduro`, 0.87) overlaps a real vitola's (`corona`, 0.81) — because
  the storefront sells every wrapper in every size. Wrapper, shade and priming
  words (`WRAPPER_WORDS`) are therefore listed separately and are never treated as
  sizes, and a test over a committed catalogue snapshot asserts that no wrapper
  ever becomes one.

  Two things a vitola list alone gets wrong, both fixed here:

  - a size word inside a house's own name is not a size. "El Titan de Bronze"
    contains "titan" and "Room 101" contains "room", so a purge must not cut
    there; the guard is a fact from the brand directory rather than a guess.
  - a hyphen between two words joins one size name. "Double-Robusto" and
    "Double Robusto" are the same vitola and must resolve to the same line.
  - some houses name their sizes instead of using the standard words —
    Ashton runs Majesty, Esquire and (on the VSG) Enchantment and Wizard;
    E.P. Carrillo runs Chaperone, Apogee and Prequel; Padrón's 1964 Anniversary
    sizes are Diplomatico, Imperial, Monarca and kin. These are recorded per
    house in `BRAND_VITOLAS` (`src/model/parse.js`), each with its size and
    source, and matched only under that house: "Majesty" under any other brand
    stays part of the line name, because there it is ordinary language.
  - a bare number is not assumed to be a size. Numbers also live inside line
    names — "La Aurora 107" and "La Aurora 100 Anos" are lines, not vitolas —
    so when an obvious vitola word stands further right ("La Aurora 107
    Nicaragua Gran Toro"), that word is the cut and the line keeps its number.
    Bare three-digit codes are used only when no vitola word appears at all
    ("Nub Connecticut 460"); explicit numbering ("Montecristo No. 3") keeps its
    precedence either way.

  Sizes the storefront invents ("Celebramos") cannot be derived from two
  observations, so each is recorded in `VITOLA_ALIASES` with the SKU size it was
  seen at, and a test checks the record and the line it produces.
- **Cart prices** come from CigarPage's own cart service
  (`deals.brandshopper.com/pub/cart/{id}/adjust`), which is the same service the
  storefront calls. The bulk decoder adds visible, in-stock packs at quantity 1
  in one bulk request, adjusts once, and reads each measured price before
  restoring the cart. A rejected batch is halved, so one bad row does not cost a
  request per row. Concurrent cart mutations were verified to lose updates, so
  adds, deletes, and cleanup stay sequential. Cleanup is a single cart delete
  when the probe started with no customer lines. A customer cart is snapshotted,
  wiped and recreated in one request, with a recovery snapshot kept in
  `localStorage` if the read-back differs. The decode confirmation warns that
  coupon codes may need to be re-added. Cloudflare
  rate-limits the storefront (HTTP 429 with `retry-after`); that stops the run and
  reports the wait. BigCommerce caps the cart at 600 products, so rows beyond the
  remaining capacity are left for the next run. Prices are cached per sale URL for
  12 hours and reused only while the row's page price still matches.

## Versioning

The version lives in `src/header.js` and follows semantic versioning:

| Bump | When |
|---|---|
| **major** | a change that can break saved state or removes a feature |
| **minor** | a new feature, or support for a site layout that did not work before |
| **patch** | a fix with no new behaviour |

`scripts/build.mjs` refuses to build a version that is not valid semantic
versioning. Three checks keep that honest, all in `tests/unit/`:

- `build.test.cjs` rebuilds the bundle from `src/` and fails unless the shipped
  file matches it byte for byte, so an edit that was never rebuilt cannot ship;
- `build.test.cjs` also evaluates the bundle, because `node --test` used to load
  only `src/model/` — a load-order mistake in the other three quarters of the
  source was found only by the browser suite;
- `release.test.cjs` fails when `src/` has uncommitted changes and `@version` is
  still the one on `HEAD`, which is how two features shipped at an already-seen
  version and reached nobody.

Userscript managers compare `@version`, so this is what makes an update actually
reach people.

```bash
# edit src/header.js @version, then:
node scripts/build.mjs
git tag -a v4.0.0 -m "…"
```

## Development

The installable file is generated, not hand-edited:

```bash
node scripts/build.mjs        # src/ -> cigarpage-filter.user.js
node --test tests/unit/       # model, panel decisions and build integrity, no browser
node tests/e2e/fixtures.cjs   # DOM parsers against captured fixtures
node tests/e2e/live.cjs       # the three real layouts
node tests/e2e/probe.cjs      # real cart-price measurement and cleanup
node tests/site/probe.cjs     # re-capture fixtures after a site change
node tests/site/capture-variant-sizes.cjs   # refresh the vitola vocabulary snapshot
```

The unit suite runs in well under a second and covers more than the model layer. The
userscript's reader-facing decisions — which rows a filter hides, how a brand
measurement is applied, how a line is named, how the page walk knows it finished —
are evaluated from the shipped source with a stubbed browser, so they are tested
without a network or a browser:

| File | Covers |
|---|---|
| `model.test.cjs` | parsers, brand identity, tier arithmetic, sorting, line naming |
| `price-cache.test.cjs` | sale-URL scoping, expiry, page-price invalidation, quota pruning |
| `catalogue.test.cjs` | catalogue pagination, normalisation, and cache-shaped input |
| `line-table.test.cjs` | reviewed parent-to-line corrections and no-line products |
| `panel.test.cjs` | the hide rule, cart measurement, saved-state migration, the Safari clipboard path |
| `load.test.cjs` | pager URL construction, the network pagination block, the fill report |
| `targets.test.cjs` | which live sale page a suite may choose |
| `vitola.test.cjs` | the size vocabulary, against a committed catalogue snapshot |
| `build.test.cjs` | shipped file equality/evaluation, semantic version, header/package/lockfile parity |
| `release.test.cjs` | a `src/` change carries a version bump |

Source layout:

| Path | Purpose |
|---|---|
| `src/model/` | Parsers, brand identity, price/tier maths, catalog index, reviewed product lines |
| `src/adapters/` | One adapter per page layout, plus detection |
| `src/cart.js` | Cart reads/writes and the price probe |
| `src/panel.js` | Panel UI, filters, sorting, purges, price overlay |
| `src/main.js` | Bootstrap, caches, lifecycle |
| `tests/unit/fixtures/` | Real HTML captured from the live site |
| `tests/unit/fixtures/brand-cases.json` | Every raw brand spelling and the label it must resolve to |
| `tests/unit/fixtures/brand-directory.json` | Snapshot of the 391-entry `/brands.html` directory |
| `tests/unit/fixtures/variant-sizes.txt` | Catalogue variant labels with their SKU size codes, for the vitola tests |

`brand-cases.json` is the contract for brand identity: it holds every distinct
raw brand string the storefront and catalogue have emitted, with a title and the
label the resolver must return. When the site invents a spelling the test fails
rather than silently adding a Brand-tab entry. Regenerate it from the price log
in the sibling `cigarpage-db` project after a collection run, then review the
diff: a new case is either a spelling to map or a genuine new house.

The e2e suites drive the real site through `bladebro`, so they need a browser and
a network connection. They are not hermetic; `/cigars.html` in particular grows
without end.

## Walkthrough Infographics

<details>
<summary>Click to Expand...</summary>

1. **Introduction** — the floating panel appears in the corner.

   ![Introduction](infographic/01-intro.png)

2. **Filtering** — the **Brand** and **General** tabs narrow the list to what you want.

   ![Filtering](infographic/02-filtering.png)

3. **Before & after** — uncheck a brand and the list updates instantly.

   ![Before and after](infographic/03-before-after.png)

4. **Extras** — right-click a brand to focus or hide it, and expand details in place.

   ![Extras](infographic/04-extras.png)

   These screenshots predate the current site.

</details>

## Buy Me A ~~Coffee~~ <bold>Smoke</bold>
[![Donate](https://img.shields.io/badge/Donate-PayPal-00457C?logo=paypal&logoColor=white&style=for-the-badge)](https://www.paypal.me/shmshka)
<sub>*[paypal.me/shmshka](https://www.paypal.me/shmshka)*</sub>
