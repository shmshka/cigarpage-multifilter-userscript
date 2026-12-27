# Changelog

## 4.10.5 — 2026-12-27

- Fixed Decode Cart Pricing cleanup on an empty cart when the storefront adds a promotional free gift during the probe: the cart is deleted in one request instead of falling into a per-line delete loop that appeared to stall. Decode progress now reports completed and remaining prices between passes.

## 4.10.4 — 2026-12-23

- Cart prices are purple and bold only when lower than the card's displayed Special/Listed price; otherwise they show in normal weight and colour while Special remains struck through.

## 4.10.3 — 2026-12-18

### Highlights

- **Hand-reviewed line reference** — bundled the full CigarPage catalogue (2,650 products) with every product manually reviewed and every change independently verified. 1,069 line corrections were applied, including explicit "no line" decisions for multi-brand samplers and accessories. Known products now resolve consistently; new products still use live lookup and title fallback.
- **Better shared-SKU handling** — product IDs and row titles disambiguate products that share a SKU; wrapper variants remain distinct lines; abbreviated brand names are normalized; audits flag catalogue drift before a snapshot update.
- **Packaging sort fixed** — the Packaging tab now orders by package count (`2 Cigars`, `5 Cigars`, `10 Cigars`, `20 Cigars`) instead of alphabetically.
