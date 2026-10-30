# Algolia catalog snapshot

## Client and index

The CigarPage page loads the Algolia client and exposes the public
search configuration:

```js
window.algoliaConfig.applicationId
window.algoliaConfig.autocomplete.apiKey
window.algoliaBundle.algoliasearch(appId, apiKey)
```

The product index is **`LIVE_cp_products`**. The collector reads the
application ID and search key from the live page; the index name is currently
fixed to `LIVE_cp_products` in `page-scripts.mjs`.

A hit contains:

- `objectID` — product ID (also the only reliable join key);
- `name`, `url`, `type_id`;
- `image_url` / `thumbnail_url`;
- `price.USD.default` — numeric minimum price;
- `price.USD.default_formated` — display range;
- `in_stock`, `visibility_search`, `categories`.

**There is no `sku`, shape, origin, wrapper, filler, strength, description or
contents field.** Do not try to match catalog records to sale items by SKU;
match by `objectID`/product ID. Catalog rows get `image_url`/`product_url`;
missing blend/description fields are filled from a matching sale row when one
exists.

## The 1,000-hit cap

The public search key behaves as follows:

- `hitsPerPage: 1000, page: 0` returns at most 1,000 hits and reports
  `nbPages: 1` for an index with 2,802 hits;
- `page: 1` returns **0 hits silently**, not an error;
- `browse`/`browseAll` is rejected: "Method not allowed with this API key".

Never trust `nbPages` or a page-1 call. Partition the index and verify counts.

## Price partitions

The collector starts from three segments and recursively splits any bucket
whose `nbHits` exceeds 1,000 until each bucket can be fully paged:

```js
for (const [min, max] of [[0, 1000], [1000, 10000], [10000, 1000000]]) {
  index.search('', {
    hitsPerPage: 100,
    page: 0,
    numericFilters: [
      `price.USD.default>=${min}`,
      `price.USD.default<${max}`
    ]
  });
}
```

- `numericFilters` must be an **array**; a string containing ` AND ` silently
  applied only the first condition in testing.
- The upper bound must clear the most expensive record, not just realistic
  cigar prices. On 2026-10-30 a novelty item (`Cigar Page ChimpFest Bobblehead`)
  was priced at `$86,753.09`; a `$10,000` ceiling silently dropped it and left
  every catalog run one hit short. Start from segmented ranges
  (`0-1000`, `1000-10000`, `10000-1,000,000`) so the empty top does not consume
  the partition depth.
- Page each bucket from 0 to `ceil(nbHits / 100) - 1` and compare the collected
  hit count to `nbHits`.
- On 2026-10-28 the catalog had **2,802 hits**, collected in **8 price
  partitions**; every run verifies `hits_fetched == nbHits == unique objectIDs`.
- If a bucket is still at 1,000 after the depth limit, fail the catalog run
  rather than silently truncating.

## What the snapshot is and is not

It is the visible catalog: 2,802 searchable products as of the verification
date. It is **not** the full storefront:

- unlisted sale products are absent;
- anonymous sold-out grid cards are absent;
- CMS/campaign pages, categories and navigation are absent;
- the product sitemap contains about 5,999 product URLs, not the same set.

Use the sale loader for sale items and Algolia for the visible catalog.
