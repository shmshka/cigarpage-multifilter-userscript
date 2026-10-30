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
- A **cart-price check** per sale page: a detector sample at qty 1 decides
  whether the page charges less in the cart than it lists, and only such pages
  get a full qty-1 sweep.
- The **stated quantity deal** from the page's deal header, kept alongside the
  list price: fixed ("$25 each on 3+") or percent ("10% off on 10+").

The database must contain observations, not guesses. A page price is never
assumed to be the cart price; it is recorded as the cart price only when the
detector sample proves parity for that source.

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
`auto`, sample size 2, tier `stated`, Algolia on. `--limit` caps qty-1 probes to
the first N items per source; it does not truncate the sale snapshot, and a
limited run is reported as `partial`, never `complete`.

| Flag | Effect |
|---|---|
| `--mode A\|B\|C` | A hubs, B email mbox, C explicit links |
| `--discover` | alias for mode A |
| `--urls a,b` | explicit sale pages for mode C; repeatable |
| `--emails <path>` | alternate CigarPage mbox (default `./cigarpage-emails`) |
| `--config <path>` | alternate `sources.json` |
| `--db <path>` | alternate SQLite file |
| `--probe auto\|all\|none` | `auto` (default) samples first and sweeps only pages with cart-only prices; `all` probes every in-stock item at qty 1; `none` skips the cart entirely |
| `--sample N` | detector sample size per source (default 2) |
| `--refresh-days N` | skip an email-linked source whose latest complete snapshot is younger than N days (default 7; `0` always re-collects) |
| `--tier stated\|none` | read the stated quantity deal from the deal header (default) or skip it |
| `--no-algolia` | skip the catalog snapshot |
| `--limit N` | cap qty-1 probes per source for a smoke run |
| `--max-sources N` | cap discovered sources for a smoke run |
| `--pace N` | pause between cart probes (default 350 ms) |
| `--clear-cart` | allow the run to clear a non-empty cart |
| `--keep-raw` | store catalog hit JSON for debugging |
| `--json` / `--quiet` | JSON is always the result; quiet hides progress |

`--probe none`, `--tier none`, and `--no-algolia` always make the run `partial`.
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
are terminal checked entries. An accepted source logged within the last
`--refresh-days` (default 7) is **not re-collected** when a later email links to
it again; its prior complete snapshot stays the latest. Older sources are
collected normally, and the email link itself is never re-checked. Only new or
`error` links are attempted.

Done when the user's mode is recorded, every candidate/link has an outcome,
the email log shows new versus previously checked links, fresh sources are
reported as skipped with their last-logged time, and any hub/email error is
surfaced (errors make the run partial).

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

### 5. Check cart prices

Every complete source is classified by a **detector sample**, not by a blind
sweep. The collector adds up to `--sample` (default 2) in-stock items with
product IDs, alone, at qty 1, reads each line price, and removes it. It prefers
items with different page prices. Anonymous sold-out grid cards have no product
ID and remain page history. Failures are recorded and retried once; they are
never skipped or inferred.

- Any sampled cart price **below** its page price → `cart-price`; sweep every
  in-stock item at qty 1.
- Otherwise → `page-price`; the sample is the evidence and the remaining items
  are not probed. CigarPage exposes no reliable page or loader marker for
  cart-only pricing, so the measured cart price is the only honest signal.

Done when every source has a probe policy, every `cart-price` source has a
qty-1 observation for each in-stock item, every `page-price` source has a
successful sample, and the cart has zero lines.

### 6. Record the stated quantity deal

Quantity discounts are **stated by the deal**, not discovered by probing. The
collector reads the page's deal copy (header plus description) into
`source_runs.promo_text` and parses simple rules such as:

- `$25 each on 3+` → fixed unit price from qty 3;
- `10% off when you buy 10+` → percentage off the list price from qty 10.

The list price stays on every sale row; the parsed rule is stored in
`tier_rules` with the quoted text as evidence. `query.mjs best --qty N` applies
a fixed rule directly and a percent rule against the item's list price, and
reports `listPrice` alongside `unitPrice`.

An unparsed header is kept as raw `promo_text` with no invented numbers.
`--tier none` skips the header parse and makes the run `partial`.

When the parser misses, classify the pending copy with the agent pass before
reporting:

```bash
node skills/cigarpage-deal-log/scripts/deals.mjs pending
node skills/cigarpage-deal-log/scripts/deals.mjs apply --file proposals.json
```

The agent reads each `promoText`, emits one proposal per `promoHash` with a
verbatim `quote`, and `apply` rejects any rule whose numbers are not in that
quote. Deal types, the proposal schema and the validation gate are in
`reference/deal-classification.md`. Classification is metadata: an
`unknown` page is valid history, not a partial run.

**A new deal type stops the pass.** When the copy describes a mechanism that
does not fit the known types — a spend threshold, coupon code, mix-and-match
bundle, free-shipping or gift-with-purchase rule, or anything you have not seen
before — record `needs-review` with the quote and one concrete question, then
show the user the quote and ask for verification and instruction. Do not force
it into `list-price`, do not invent a rule, and do not continue the
classification pass past it:

```bash
node skills/cigarpage-deal-log/scripts/deals.mjs review
```

Done when every parsed rule records its threshold, discount and source text,
every pending group is applied or explicitly marked `unknown`, and every
`needs-review` item has been shown to the user with its question.

### 7. Report

The collector prints a JSON summary and exits 0 only for a complete run. A
partial or failed run is valid history. Sale/catalog latest views require their
individual source/catalog run to be complete; probe-based best prices and cart
history require an overall complete run.

If the summary reports `dealNeedsReview`, show each quoted line and its question
to the user and ask for verification and instruction before closing out the
task. That is a question for the user, not something to classify silently.

Done when the summary has source counts, catalog counts, probe policies, stated
deals, and a concrete reason for any partial result, and every `needs-review`
item has been put to the user.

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
- Probe policy: every source is `cart-price`, `page-price`, `exhaustive`, or
  `none`, with the sampled product IDs as evidence.
- `cart-price`: a qty-1 observation for every in-stock item with a product ID.
- `page-price`: a successful detector sample at qty 1.
- Stated deal: the deal header is stored; a parsed rule records its threshold,
  discount and source text, or the raw text stands alone.
- Deal classification: every pending group is applied or explicitly `unknown`;
  the run summary reports `dealPending`; `needs-review` items are shown to the
  user with a quote and question before the task closes.
- Catalog: `2,802/2,802`-style equality of `nbHits`, fetched and unique.
- Email mode: every message and link is logged; every link is terminal or
  `error`; `checkedNow` reports only new/retried links; sources logged within
  `--refresh-days` are skipped and reported, not silently dropped.
- Cart: zero lines before and after probes/replay.
- Run status `complete` only when all of the above hold, no `--max-sources`
  truncation occurred, and the run used Algolia + the cart-price check + the
  stated-deal read. Otherwise `partial` or `failed` with a reason.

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
| Sampled cart price equals page price | Source is `page-price`; skip the sweep. Use `--probe all` when certainty for every item is required. |
| Sampled cart price below page price | Source is `cart-price`; the full qty-1 sweep runs automatically. |
| Deal header unparsed | Keep it in `promo_text`; do not invent a threshold or discount. |

## Reference

Read only the file needed for the branch:

- `reference/site-mechanics.md` — loader, row layouts, cart endpoint, tiers,
  form key, Cloudflare, unlisted/deal-group behavior.
- `reference/deal-classification.md` — deal types, agent proposal schema and
  quote validation.
- `reference/discovery.md` — homepage/`/deals`/manual discovery; why the
  sitemap is not used; the discovery boundary.
- `reference/email-mode.md` — mbox parsing, tracking-link resolution, email
  and link log statuses, and the no-recheck rules.
- `reference/algolia.md` — index, fields, 1,000-hit cap, price partitions.
- `reference/database.md` — schema, complete-run views, best-price semantics,
  queries, growth and migrations.
- `reference/replay.md` — add-by-ID semantics, old group recovery, failure
  modes, bulk safety.
- `reference/expired-sales.md` — what survives a 404 (product price vs cart
  rule), the `-QA1`/base-SKU mapping, and the limits of replaying a dead sale.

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
