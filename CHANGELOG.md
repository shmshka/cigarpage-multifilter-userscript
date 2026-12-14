# Changelog

All notable changes to CigarPage Multi-Filter. Versions follow semantic
versioning; userscript managers pick up new releases through the `@updateURL`
in the script header. Earlier history is in the git log.

## 4.9.1 — 2026-12-13

- Removed the Page Plus member price line and the cart/checkout savings
  banner: the Brandshopper feed behind them does not match the pricing
  CigarPage applies at checkout, so the values were wrong.
- Category pages now fill beyond the first 12 rows: the background
  category filter counts as the fill's scope.
- Images on rows the fill appends load at full responsive size instead of
  the theme loader's 80px placeholder, and the broken-image retry never
  re-selects the candidate that just failed.
- Titles whose only size marker is a bare dimension ("(6\"x52)") now yield
  a line name instead of no line; sampler rows still get none.
- The fill starts immediately (the catalog index loads alongside it) and
  rows reveal batch by batch; panel counts and tab lists track the fill
  live instead of updating only when it completes.
- Line identification pass across every current sale: two-blend "vs"
  bundles and retailer series prefixes ("30-Rack Stacked Pack") get no
  line; trailing sampler/format words, retailer ratings and leading deal
  decoration ("~") no longer ride into line names; brand-only and
  shape-only lines gain the wrapper word the title states; nickname
  vitolas (Fifty-Five, Exhibicion, 942, Delicado…) cut on both derivation
  paths; abbreviated brands ("Penn Std", "Hab.") canonicalize to their
  spelled-out siblings; single-line samplers ("Oliva Serie V Sampler")
  resolve to their line; shared-SKU alias parents are chosen by title.

## 4.9.0 — 2026-12-11

- Prices now render as an always-on stack on every row, in ascending
  order (lowest first): the measured cart price (purple, only once
  decoded) and the listed price ("Special" or "Listed", struck and
  unbolded once the cart has been measured). MSRP stays exactly as the
  storefront shows it.
- Range filters whose data a listing does not really carry (Gauge and Length
  on sampler listings) are greyed out as unavailable instead of offering a
  range computed from a handful of misparsed titles; implausible parsed
  sizes no longer set range bounds.
- Appended rows get working image enlargements again (the theme's enlarge
  binder now re-runs after each fill), and failed thumbnail loads retry once
  with a size-appropriate candidate.
- The site's own scroll loader is now switched off before the fill starts on
  deal pages, so scrolling during the fill no longer races duplicate rows
  into the listing; heavy re-sorting/filtering is deferred until the fill
  settles.
- The hidden-items tab is now labelled Restore, after what it is for.
- Decoded cart prices are remembered for 3 days per sale page (by base
  URL, query string ignored), a decode now covers hidden packs too and
  makes repeat passes on pages larger than the cart limit, and the decode
  button locks itself ("Cart prices already decoded") once every pack on
  the page shows a decoded price.

## 4.8.7 — 2026-12-09

- Documentation and release polish: corrected the script description, added
  troubleshooting notes, and trimmed stale references in the README.

## 4.8.6 — 2026-12-08

- A bare number in a line name no longer beats a later vitola word:
  "La Aurora 107 Nicaragua Gran Toro" now belongs to the line
  "La Aurora 107 Nicaragua" instead of plain "La Aurora". Bare three-digit
  codes still cut when no vitola word appears at all ("Nub Connecticut 460"),
  and explicit numbering ("Montecristo No. 3") is unchanged.

## 4.8.5 — 2026-12-08

- Brand-specific vitola names are recognised when identifying a product's
  line: Ashton Majesty/Esquire/Enchantment/Wizard, E.P. Carrillo Chaperone,
  Apogee and kin, Padrón 1964 Anniversary Diplomatico/Imperial/Monarca, and
  the named sizes of Macanudo, Montecristo Espada, Gurkha Ghost, Rocky Patel
  Edge, Punch, Illusione Epernay, AJ Fernandez Last Call and others — each
  matched only under its own house.
- 10-pack (`KX-`) SKUs resolve through their catalogue stick, like singles.

## 4.8.4 — 2026-12-08

- The copy button now lists only rows that pass every active filter (General
  ranges, Brand/Packaging tabs, sold-out toggle, and hidden items).
- The "Purged" tab is renamed **Hidden**, and its brands/lines/SKUs sections
  collapse and expand.

## 4.8.3 — 2026-12-08

- Local singles (`K1-` SKUs) resolve to their catalogue stick, so bare-SKU
  rows get their real brand and line instead of "Unknown".

## 4.8.2 — 2026-12-08

- Each wrapper variant is its own line: "Oliva Serie G" and "Oliva Serie G
  Maduro" no longer share one hide. Lines hidden before this change stay
  hidden under their old key until restored.

## 4.8.1 — 2026-12-08

- "Decode Secret Prices" renamed to **Decode Cart Pricing**, centred in its
  button.

## 4.8.0 — 2026-12-08

- Decoding always snapshots, wipes and recreates the cart (no per-line
  cleanup), with a confirmation warning that coupon codes may need to be
  re-added afterwards. A recovery snapshot is kept if the recreate cannot be
  verified.

## 4.7.0 — 2026-12-07

- Simple customer carts are restored from a snapshot in one request instead
  of deleting probe lines one at a time.

## 4.6.0 — 2026-12-07

- Storefront rate limits (HTTP 429) stop a decode cleanly and report the
  wait instead of retrying every row.
- The cart's 600-product cap is respected: larger visible sets decode across
  runs, and the status reports how many rows remain.

## 4.5.0 — 2026-12-07

- Decoded prices are cached per sale URL for 12 hours and restored on return
  visits without touching the cart.
- Bulk cart adds are chunked, with per-chunk fallback.

## 4.4.0 — 2026-12-07

- Simplified cart decoding and added the empty-cart control beside the
  panel's ON/OFF toggle.
