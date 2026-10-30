# Deal log database

One SQLite file, default
`skills/cigarpage-deal-log/.data/cigarpage.sqlite` (ignored by the skill's
`.gitignore`). Node 26's built-in `node:sqlite` is used; there is no ORM.

Money is stored as integer cents. Timestamps are ISO-8601 strings. The schema
version is `PRAGMA user_version = 6`.

## Tables

| Table | Purpose |
|---|---|
| `runs` | one manual collection run: mode, status, summary |
| `sources` | sale page URL, slug, discovery provenance, active flag |
| `source_runs` | one fetch of one source; deal group, layout, counts, complete, probe policy, deal copy and classification |
| `source_run_batches` | loader counter, loaded count, row count, payload hash |
| `products` | canonical product identity (ID, SKU, name, URL) |
| `sale_items` | a row on a sale page: position, product ID, `row_key`, pack, page price, stock |
| `price_probes` | a live cart observation: qty, unit price, total, tier kind, success/error |
| `tier_rules` | group-level fixed/percentage rule with evidence |
| `catalog_runs` | one Algolia snapshot completeness record |
| `catalog_items` | visible catalog products, including price range and categories |
| `cart_actions` | audit of probe/replay add attempts |
| `replays` / `replay_items` | a replay batch and its per-product results |
| `email_messages` | every email message seen in the CigarPage mbox |
| `email_links` | every unique raw link, resolved URL, status and source |
| `email_message_links` | message-to-link associations |

### Detail fields

Both `sale_items` and `catalog_items` carry the same detail columns:

`shape`, `size`, `origin`, `wrapper`, `filler`, `strength`, `strength_score`,
`description`, `contents`, `image_url`, `product_url`.

Sale rows fill them from the table's `.cigar-attr-row` values and the popover
`data-content` (description and sampler contents). Catalog rows fill
`image_url`/`product_url` from Algolia and copy missing blend/description fields
from a matching sale row by product ID. Algolia has no SKU, blend attributes or
description, so catalog-only products keep those fields null. `strength` is
derived from the displayed meter (`aria-valuenow`: Mild &lt;34, Medium &lt;67,
Full otherwise); `strength_score` keeps the raw percentage. Historical rows
created before schema v5 keep these columns null until the source is collected
again.

### Email log

`email_links.status` is one of `pending`, `accepted`, `rejected`, `404`,
`skipped` or `error`. `accepted` sources are re-collected on later runs without
re-resolving the raw link. `404`, `rejected` and `skipped` are terminal.
`error` links are retried. A 404 is a checked result and is not requested again.

`query emails`, `query email-links [--status 404]` and `query email-summary`
inspect the log.

### Product identity and row keys

- `products.product_id` is the numeric CigarPage product ID. Positive IDs are
  real products.
- `sale_items.product_id` is nullable. Grid cards that are sold out may have no
  product ID; they are stored with `row_key` `sku:<sku>` or `pos:<n>`. They are
  historical data, not replayable.
- `sale_items.row_key` is unique per source run (`id:<id>`, `sku:<sku>` or
  `pos:<n>`). `(source_run_id, row_key)` is the unique key.
- `source_runs.anonymous` counts rows without a product ID.
- `source_runs.complete = 1` only when the loader reached `eol`, the row,
  loaded and unique counts reconcile, and the listing did not change mid-scan.

### Price facts

- `sale_items.page_price_cents` is what the sale page displayed.
- `price_probes` is what the cart actually charged. `qty` is the number of units
  in that probe (1, 2 or 4). `tier_kind` is `qty1`, `tier2` or `tier4`.
  Anonymous sale rows have no product ID and therefore no probe.
- `source_runs.probe_policy` is the detector outcome: `cart-price` (a sampled
  cart price was below the page price, so every in-stock item was probed at
  qty 1), `page-price` (the sample matched the page, so no sweep),
  `exhaustive` (`--probe all`), or `none` (no usable sample). `probe_evidence`
  stores the sampled product IDs, the cart-only IDs, and whether the sweep was
  exhaustive.
- `source_runs.promo_text` is the deal copy: `.productHeader` plus the
  `.readmore-alt` description, capped at 1,200 characters. It is the source of
  every stated tier rule.
- `source_runs.deal_type`, `deal_rule`, `deal_source` and `deal_evidence`
  record the deal classification: `regex` or `agent`, the normalized rule, the
  cited quote and (for an agent) the confidence and model. `deal_type IS NULL`
  means pending; `unknown` is terminal until the page is re-collected;
  `needs-review` is waiting on the user's answer.
- `tier_rules` holds the **stated** quantity deal: `fixed` carries the
  discounted unit price for quantities at or above `min_qty`; `percent` keeps
  the percentage in `evidence.percent` and is applied to each item's list price
  at query time. `observed_at` is capture time, not a probe time. No rule is
  stored when the header states no quantity deal.
- On a `page-price` source the `price_probes` rows are the detector sample only.
  They observe those items; they do not claim the rest of the page was probed.
- Never use `page_price_cents` as a substitute for a missing cart price without
  labelling the basis.

## Views

| View | Meaning |
|---|---|
| `v_latest_complete_source` | latest complete source run per source |
| `v_latest_complete_catalog` | latest complete catalog run |
| `v_sale_items_latest` | latest complete sale items |
| `v_probe_latest` | latest successful probe per product/qty/source |
| `v_best_price` | lowest successful unit price per product/qty |
| `v_catalog_latest` | latest complete catalog items |
| `v_price_history` | sale-page and cart observations, with source |

Sale/catalog latest views require the individual source run or catalog run to
be complete; probe/best/cart-history views require the overall run status to be
`complete`. A run is complete when every source has a probe policy, every
`cart-price` source is fully probed at qty 1, every `page-price` source has a
successful detector sample, every deal header is captured, and the catalog
reconciles. A run that is partial only because probes were skipped can still
supply the latest valid sale and catalog snapshots. Partial/failed runs remain
visible through `runs` for debugging.

## Best-price semantics

`query.mjs best --name <text> --qty <n>`:

1. searches `products` by name or SKU;
2. for the requested qty, prefers a real **cart probe** (`cart_probe`);
3. for qty 1, falls back to the latest sale-page price (`page_price`);
4. for qty 1, then falls back to the visible Algolia catalog minimum
   (`catalog_min`, explicitly labelled as a catalog price);
5. for qty > 1, falls back to a **fixed** `tier_rule` for the product's source
   (`tier_rule_fixed`), or a **percent** rule applied to the item's list price
   (`tier_rule_percent`);
6. for qty ≥ `minDistinct`, offers a **conditional** bundle price
   (`bundle_conditional`) with the source's `minDistinct` requirement in
   `note`; it is never presented as an unconditional per-item price;
7. otherwise returns `no_observation` rather than guessing.

Probe-based best prices only use **complete** runs. The output includes
`inStock` and `maxQty`; a qty above `maxQty` returns `max_qty_exceeded` rather
than a tier price. Page and catalog fallbacks are labelled and may represent a
sold-out item; read `inStock` before treating them as purchasable. An item from
a `page-price` source that is outside the detector sample falls back to
`page_price`, which the sample showed to equal the cart price for that source.

`query.mjs history --product-id <id>` returns every sale-page and **probe**
cart observation, plus the latest catalog records, newest first. Replay attempts
live in `replay_items`/`cart_actions`, not in `v_price_history`. Catalog prices
are grouped-product minimums, not simple-item cart prices; they are labelled
`catalog`.

`query.mjs items --source <slug>` includes anonymous rows with a blank product
ID; those are page history, not replay targets.

`query.mjs` opens an existing database and may migrate it to the current
schema; it refuses to create a missing database. It is not a strictly
read-only connection.

## Growth and maintenance

A daily run stores roughly:

- 2,802 catalog rows;
- the sale rows for each active source (hundreds to a few thousand);
- one qty-1 probe for each detector sample item, plus a full sweep only for
  sources that charge less in the cart than on the page.

Mode B skips a source whose latest complete snapshot is younger than
`--refresh-days` (default 7), so a daily email run normally stores only pages
that are new to the log.

Measured during development: a 206-sale-row + 2,802-catalog-row database is
about 1.4 MB; a full 11-source run with probes is several MB. With normalized
fields and raw HTML off, expect roughly **0.5–2 GB/year** at daily cadence,
depending on source count and probe failures. WAL mode and `busy_timeout` are
enabled. Keep the database out of git. There is no automatic pruning yet; plan
a retention rule before the log is years old.

Backup while idle:

```sql
VACUUM INTO 'cigarpage-backup.sqlite';
```

The schema is versioned. A v1/v2 database is migrated on open: the old
`sale_items` table is rebuilt with `row_key` (including `sku:` and `pos:`
fallbacks for anonymous rows), `anonymous` is added to `source_runs` if absent
and recomputed from the rebuilt rows, the lost sale-item index is recreated,
and views are rebuilt. A v3/v4 database gets the new detail columns, then the
star-expanded views are rebuilt so they expose them. A v5 database gets the
email-log tables. Migrations run in a transaction; keep a backup before
upgrading a long-lived log.

Runs created before the completeness hardening (commit `6ff27ff`) may carry
`complete` despite a limited or missing probe set. Re-collect those sources
rather than trusting their probe-based best prices.
