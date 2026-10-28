---
name: cigarpage-deal-log
description: Snapshot active CigarPage sale pages and the visible Algolia catalog into a local SQLite price log, then query historical best prices and replay past-sale items into the guest cart by product ID. Use for daily CigarPage deal snapshots, discovering new deal pages from supplied URLs or the site's hubs, best-price/history questions, and adding an old or unlisted sale item to the cart.
---

# CigarPage deal log

This skill is self-contained. Its scripts, database and reference live under
`skills/cigarpage-deal-log/`. It does not modify the sale-price decoder, the
userscript, `decoded/`, or any other repository function.

The daily run is **manual and agent-run**. Do not create a scheduled task.

## What it records

- Every item on each discovered sale page: page price, stock, pack, position,
  product ID (when the page exposes one), SKU, deal group, shape, size, origin,
  wrapper, filler, strength/score, description, contents list, image URL and
  product URL where the page exposes them.
- The visible Algolia catalog: all products in `LIVE_cp_products`, with name,
  URL, image URL, type, price range, stock, visibility and categories. Algolia
  does not expose SKU, blend attributes or descriptions; those columns stay
  null for catalog-only products and are filled from a matching sale row when
  one exists.
- In email mode, every mbox message and every unique raw link, with its final
  CigarPage URL, status, source, HTTP status and checked time. `404`, `rejected`,
  `accepted` and `skipped` links are not re-resolved; `error` links are retried.
- A cart probe for **every in-stock sale item at qty 1**, plus the group's
  tier rule (fixed or percentage) and, when the tier is not fixed, every item's
  qty 2 and qty 4 price.

The database must contain observations, not representative samples. A page
price is never assumed to be the cart price.

## Quick start

```bash
# A: crawl the CigarPage hubs (homepage + /deals).
node skills/cigarpage-deal-log/scripts/collect.mjs --mode A

# B: use the Thunderbird CigarPage mbox.
node skills/cigarpage-deal-log/scripts/collect.mjs --mode B \
  --emails ./cigarpage-emails

# C: pin specific sale pages (comma separated; can repeat).
node skills/cigarpage-deal-log/scripts/collect.mjs --mode C \
  --urls https://www.cigarpage.com/time-to-toro-time.html

# Small smoke run while developing the skill.
node skills/cigarpage-deal-log/scripts/collect.mjs \
  --urls https://www.cigarpage.com/time-to-toro-time.html \
  --max-sources 1 --limit 3 --no-algolia

# Query.
node skills/cigarpage-deal-log/scripts/query.mjs best --name "Toro 5pk" --qty 1
node skills/cigarpage-deal-log/scripts/query.mjs history --product-id 143887
node skills/cigarpage-deal-log/scripts/query.mjs items --source time-to-toro-time.html
node skills/cigarpage-deal-log/scripts/query.mjs sources
node skills/cigarpage-deal-log/scripts/query.mjs runs
node skills/cigarpage-deal-log/scripts/query.mjs emails
node skills/cigarpage-deal-log/scripts/query.mjs email-links --status 404
node skills/cigarpage-deal-log/scripts/query.mjs email-summary

# Replay one historical item into the guest cart (cart only).
node skills/cigarpage-deal-log/scripts/replay.mjs add --product-id 187165
# Probe the first few items of a previous sale.
node skills/cigarpage-deal-log/scripts/replay.mjs probe --source time-to-toro-time.html --sample 3
```

Defaults: database `skills/cigarpage-deal-log/.data/cigarpage.sqlite`, probes
`all`, tier `classify`, Algolia on. `--limit` caps qty-1 and tier probes to the
first N items per source; it does not truncate the sale snapshot, and a limited
run is reported as `partial`, never `complete`.

| Flag | Effect |
|---|---|
| `--mode A\|B\|C` | A hubs, B email mbox, C explicit links |
| `--discover` | alias for mode A |
| `--urls a,b` | explicit sale pages for mode C; repeatable |
| `--emails <path>` | alternate CigarPage mbox (default `./cigarpage-emails`) |
| `--config <path>` | alternate `sources.json` |
| `--db <path>` | alternate SQLite file |
| `--probe all\|none` | probe all in-stock items (default) or skip probes |
| `--tier classify\|none` | classify the group tier (default) or skip it |
| `--no-algolia` | skip the catalog snapshot |
| `--limit N` | cap qty-1/tier probes per source for a smoke run |
| `--max-sources N` | cap discovered sources for a smoke run |
| `--pace N` | pause between cart probes (default 350 ms) |
| `--clear-cart` | allow the run to clear a non-empty cart |
| `--keep-raw` | store catalog hit JSON for debugging |
| `--json` / `--quiet` | JSON is always the result; quiet hides progress |

`--no-probe`, `--tier none`, and `--no-algolia` always make the run `partial`.
`--max-sources` and `--limit` make it `partial` only when they actually remove
data (the cap binds or the limit cuts items). `--keep-raw` currently stores
catalog hit JSON only; sale rows remain normalized.

## Workflow

### 1. Preflight

1. Confirm Node has `node:sqlite` (Node 22.5+; this machine is 26).
2. Confirm `bladebro` is installed. The collector starts its own task-owned
   Chrome; it does not touch the normal browser profile.
3. Ask the user which source mode to use; do not choose silently.
4. If Cloudflare appears, solve the challenge once in the bladebro window and
   rerun. Do not retry in a loop.

Done when the browser loads CigarPage and the collector has printed a run ID.

### 2. Ask A / B / C and resolve sources

Ask exactly this question before doing any discovery:

> How should I find new sales? **A)** crawl CigarPage, **B)** use the emails in
> `cigarpage-emails`, or **C)** use specific links I provide?

Then follow the selected branch:

- **A — crawl CigarPage**: scan the homepage and `/deals` plus manual
  `sources.json` entries.
- **B — use email links**: parse the Thunderbird CigarPage mbox, log every
  message and link, and check only links the log has not resolved yet.
- **C — specific links**: use the sale URLs the user provides.

Do not assume a mode. Then run:

```bash
# A
collect.mjs --mode A
# B (default path is ./cigarpage-emails)
collect.mjs --mode B --emails ./cigarpage-emails
# C
collect.mjs --mode C --urls <url1,url2>
```

For A and C, a candidate is a sale source only when its HTML contains
`GroupedLoader.init(url, '<deal-group-id>', ...)`.

For B, the mbox messages and links are logged in `email_messages`,
`email_links` and `email_message_links`. Tracking links are resolved to their
final CigarPage URL, then validated as sale pages. A link already marked
`accepted`, `rejected`, `404` or `skipped` is never resolved again; `404` sales
are terminal checked entries. Accepted sources are re-collected each run so
their prices stay current, but the email link itself is not re-checked. Only
new or `error` links are attempted.

Done when the user's mode is recorded, every candidate/link has an outcome,
the email log shows new versus previously checked links, and any hub/email
error is surfaced (errors make the run partial).

### 3. Snapshot sales

For each source the collector:

1. fetches `POST /grouped_loader/ajax/getItems/` with the deal group ID;
2. retries the **same** counter on 403/429/HTML, never advancing on failure;
3. parses table rows and grid cards, including sold-out cards without a product
   ID (stored with a `row_key` such as `sku:…`);
4. re-reads batch 0 and marks the source partial if the listing changed during
   the scan.

Done when each complete source has `eol=true`, `rows_parsed == rows_loaded ==
unique row keys`, and `buttons + sold_out == rows_parsed`.

### 4. Snapshot Algolia

The collector uses the page's own client and index `LIVE_cp_products`,
discovering the application ID and key at runtime. It recursively partitions by
price until every bucket is under the 1,000-hit cap.

Done when `hits_fetched == nbHits == unique objectIDs` and every catalog item
has an object ID and name. The catalog has no SKU field; match by product ID.

### 5. Probe prices

For every complete source, every in-stock item **with a product ID** is added
alone at qty 1, its line price is read, it is removed, and the cart is verified
empty. Anonymous sold-out grid cards have no product ID and cannot be probed;
they remain page history. Failures are recorded with their error; they are not
skipped or inferred.

Done when `probes_ok + probes_failed == in_stock_items` for every source and
the cart has zero lines.

### 6. Resolve the tier

The tier is per deal group, not site-wide. The collector measures two items at
qty 2 and qty 4, preferring two **different successful qty-1 cart prices**:

- **fixed** — same unit price across items; store the group rule. If every item
  has the same base price, fixed and percentage rules produce identical unit
  prices for the observed group, so the rule is stored as fixed with
  `uniformBase: true`;
- **percentage** — unit price scales with base price; probe **every** item at
  qty 2 and qty 4;
- **unknown** — probe every item at qty 2 and qty 4.

Done when every source has a tier kind and, for non-fixed tiers, every in-stock
item with a product ID has the required qty 2 and qty 4 observations.

### 7. Report

The collector prints a JSON summary and exits 0 only for a complete run. A
partial or failed run is valid history. Sale/catalog latest views require their
individual source/catalog run to be complete; probe-based best prices and cart
history require an overall complete run.

Done when the summary has source counts, catalog counts, probe counts, tier
kinds, and a concrete reason for any partial result.

### 8. Query or replay

Use `query.mjs` for best price, history, items, sources and runs. Use
`replay.mjs` for a product ID or a previous source. Replay records the
**current** cart price, not the historical price. It never checks out.

Done when the requested result is printed, replay rows are recorded, and the
cart is empty.

## Completion checklist

- Discovery: every hub candidate classified; manual entries accounted for;
  boundary printed.
- Each source: `eol`, reconciled counts, no duplicate row keys, complete flag.
- Every in-stock item with a product ID: qty-1 probe accounted for (success or
  recorded failure).
- Tier: fixed rule with evidence, or full qty-2/qty-4 probes.
- Catalog: `2,802/2,802`-style equality of `nbHits`, fetched and unique.
- Email mode: every message and link is logged; every link is terminal or
  `error`; `checkedNow` reports only new/retried links.
- Cart: zero lines before and after probes/replay.
- Run status `complete` only when all of the above hold, no `--max-sources`
  truncation occurred, and the run used Algolia + probes + tier classification.
  Otherwise `partial` or `failed` with a reason.

## Failure and recovery

| Symptom | Action |
|---|---|
| Cloudflare challenge | Solve once in the bladebro window; rerun. Do not loop. |
| Loader 403/429/HTML | Collector retries the same counter; a persistent failure leaves the source partial. Rerun that source. |
| `Invalid Product.` | The deal group is gone; keep the historical rows, skip the source. |
| `eol` but count mismatch | Treat as partial; rerun. Never merge two listing states. |
| Add returns HTML / no JSON | Form key expired or session walled; rerun. |
| `This product is currently out of stock` | Replay result is valid; the historical observation remains. |
| `The product could not be found` | Product disabled/deleted; the snapshot cannot force it. |
| Algolia count mismatch | Catalog run is partial; inspect partitions and rerun. |
| Grid item without product ID | Stored as an anonymous sale item; it is history, not replayable. |

## Reference

Read only the file needed for the branch:

- `reference/site-mechanics.md` — loader, row layouts, cart endpoint, tiers,
  form key, Cloudflare, unlisted/deal-group behavior.
- `reference/discovery.md` — homepage/`/deals`/manual discovery; why the
  sitemap is not used; the discovery boundary.
- `reference/email-mode.md` — mbox parsing, tracking-link resolution, email
  and link log statuses, and the no-recheck rules.
- `reference/algolia.md` — index, fields, 1,000-hit cap, price partitions.
- `reference/database.md` — schema, complete-run views, best-price semantics,
  queries, growth and migrations.
- `reference/replay.md` — add-by-ID semantics, old group recovery, failure
  modes, bulk safety.

## Hard rules

- Cart add/read/remove only. Never checkout, pay, or place an order.
- Probe/replay runs abort if the cart already has lines; pass `--clear-cart`
  explicitly if clearing someone else's cart is intended. Leave the cart empty
  afterwards. A `--no-probe` snapshot does not touch the cart.
- Do not modify `skills/decode-cigarpage-sale/`, `cigarpage-filter.user.js`,
  `decoded/`, or `decoded/index.json`.
- Do not store credentials; no login is required.
- Do not use `donsetch` or raw Node HTTP against CigarPage; use the bladebro
  browser session.
- Do not claim a run is complete while any count fails to reconcile.
