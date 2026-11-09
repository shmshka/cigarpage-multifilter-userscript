# CigarPage site mechanics

Verified against the live site on 2026-10-28. Re-verify when the storefront
changes.

## Sale pages and deal groups

A sale page is a CigarPage page whose HTML contains:

```js
GroupedLoader.init(
  'https://www.cigarpage.com/grouped_loader/ajax/getItems/',
  '232082',
  { itemType: 'cigar', delay: 1, preview: 0, maxTry: 5 }
);
```

The second argument is the **deal group ID**. It is the durable key: a page can
return 404 while the group still returns its rows. Example: group `213730` from
`toro-fiver-catnip-action.html` still returned 206 rows after the page was gone.

Sale pages are not product pages. `GroupedLoader.init` is the reliable marker;
a regular product page does not have it.

## Loader

```
POST https://www.cigarpage.com/grouped_loader/ajax/getItems/
Content-Type: application/x-www-form-urlencoded; charset=UTF-8
X-Requested-With: XMLHttpRequest

product_id=<deal group id>&deal_salable=1&preview=0&counter=<n>
```

Response:

```json
{
  "status": "items",
  "html": "<tr>… or <div class=\"default-item\">…",
  "loadedCount": 100,
  "eol": false
}
```

- About 100 rows per batch; the last batch can be smaller.
- `eol: true` ends the scan; an extra counter usually returns empty HTML.
- Invalid group: `{"status":"failed","message":"Invalid Product."}`.
- `deal_salable` controls the deal HTML, not whether the deal is live. Ended
  groups can still return `1`.
- `preview=1` does not change the listing; it only disables the page's Add
  button client-side. Do not use it for collection.
- Fetch counters manually. Do not trust the page's auto-loader: a failed batch
  can advance its counter and still end with `eol: true`.
- Retry the **same** counter on 403/429/HTML. Never advance on error. A
  non-JSON response is **not** `eol`; after retries it must mark the source
  partial with an error.
- Reconcile `sum(loadedCount) == rows_parsed == unique row keys` and
  `buttons + sold_out == rows_parsed`.
- Re-read counter 0 after the scan. If its hash changed, the listing changed
  mid-run; mark the source partial rather than merging two states.

## Row layouts

Two layouts share the same product fields.

### Table rows

```html
<tr>
  <div class="cigar-alt-name">Name</div>
  <div class="cigar-attr-row">
    <span class="cigar-attr-label">Pack</span>
    <span class="cigar-attr-value">5-PACK</span>
  </div>
  <button class="addToCart"
          data-productid="143887"
          data-productsku="K5-SOG6050"
          data-productname="Name"
          data-productprice="25.00">Add</button>
  <!-- sold out: no button; data-productid on .prodDetailsBtn -->
</tr>
```

### Grid cards

```html
<div class="default-item">
  <div class="item-name">Name</div>
  <div class="price">Special Price</div>
  <span class="price">$35.00</span>
  <select name="super_group[228705]" data-productid="228705">…</select>
  <button data-productid="228705" class="addToCart">Add</button>
</div>
```

- In grid cards the price is often the **second** `.price` element; the first
  can be the literal text "Special Price".
- Some grid cards are sold out and carry **no product ID** at all (only a
  `.popoverBtn` with `SKU:` in `data-content`). Store them with a `row_key`
  (`sku:<sku>` or `pos:<n>`); they are history, not replayable.
- Table sold-out rows normally expose the product ID on
  `.prodDetailsBtn[data-productid]` and the SKU inside
  `.popoverBtn[data-content]` as `SKU:</b> …`.
- The displayed pack label is not the number of cigars in every case. Parse
  `10-Cigar`, `5-PACK`, `BOX OF 20`, etc.; never derive a pack count from the
  "Earn N Cigar Points" text.

## Detail extraction

- Table rows carry `.cigar-attr-row` pairs for **Size, Shape, Origin, Wrapper,
  Filler, Strength** (and Pack). The Strength value is a Mild-to-Full meter;
  `aria-valuenow` is kept as `strength_score` and the displayed position maps
  to Mild/Medium/Full.
- `.popoverBtn[data-content]` holds the SKU plus a short blend description and,
  often, a sampler contents list. The parser removes the SKU, keeps the lead
  text as `description`, and treats an `Includes`/`Contains`/`Contents`/
  `N each` section as `contents`.
- `data-productimage` (or the row image `src`) becomes `image_url`;
  `data-producturl` becomes `product_url`.
- Grid cards usually expose only name, price, SKU, image and popover details;
  they may have no blend attributes. Product URLs absent from the card stay
  null and can be filled from the Algolia catalog by product ID.

## Cart

```
POST https://www.cigarpage.com/coreoverrides/checkout_cart/add/add
Content-Type: application/x-www-form-urlencoded; charset=UTF-8
X-Requested-With: XMLHttpRequest

form_key=<page form key>&product=<numeric id>&related_product=&qty=1&isAjax=1
```

- Success: JSON `{"status":"SUCCESS", …}`.
- Sold out: `{"status":"ERROR","message":"This product is currently out of stock."}`.
- Unknown product: `{"status":"ERROR","message":"The product could not be found."}`.
- SKU-only: the endpoint ignores `sku`; it always needs the numeric `product`.
- A valid `form_key` comes from `input[name="form_key"]` on a sale/product page.
  If the response is HTML instead of JSON, the key/session is stale. Qty-1
  probes refresh the page/key and retry once; other probe batches record the
  failure and leave the run partial.
- Cart read: `GET /checkout/cart/`. Lines are `#shopping-cart-table tbody tr`;
  the first `.cart-price .price` is the unit price, the second is the line
  subtotal; totals are in `#shopping-cart-totals-table`.
- Remove: follow the `.btn-remove` href. Verify the cart is empty before and
  after each probe.
- A qualifying order can auto-add a $0 gift line (for example the Boveda
  humidor bag over `$79`). The probe identifies the added product as the only
  paid line and clears every line, gift included, before the next item.

## Prices and tiers

- The page price (`data-productprice`, `.price`) is not necessarily the cart
  price. Example: `ninety-nine-mazo-pip-em.html` shows `$99`; item `218646`
  adds at `$95.00`.
- Detect cart-only pricing before sweeping. Probe a sample (default two in-stock
  items with different page prices) at qty 1. Any sampled cart price below its
  page price means the page has cart-only pricing; only then is every in-stock
  item with a product ID probed at qty 1. A sample that matches the page is
  recorded as `page-price` and its remaining items are left unprobed.
- Why the sample decides: neither the sale page nor the loader JSON exposes a
  cart-price marker. Checked on 2026-10-29 across 14 sources and 27 sampled
  items: the only "secret" text was the sitewide "Top-Secret Email List" nav
  link, the loader returned only `status/html/loadedCount/eol`, and every
  sampled cart price equalled its page price. History shows cart-only pricing is
  real — the `decoded/` files for `big-brand-box-saleacious-deal` and
  `tenskis-on-tuesdays` record 20-30% cart discounts — but the page does not
  advertise it, so the cart is the only witness.
- Anonymous sold-out grid cards have no ID and cannot be probed. Cart rules
  apply per deal group, not site-wide: a mixed-group item does not lift another
  group's price.
- Quantity deals are stated, not measured. The deal header (`.productHeader`)
  carries the rule, for example "Get your Monte's worth! Fivers $25 each on 3+"
  on `get-your-montes-worth-catnip-deal.html`. Parse the threshold and the
  discount into a tier rule, and keep the list price on every sale row. A stated
  deal is trusted; do not cart-probe qty 2/qty 4 to verify it.
- Both prices are kept: the row price is the list price, and the stated rule is
  the discounted price at its threshold. A percent rule is applied to each
  item's list price when queried, not flattened into one price.
- Historical measured example, before stated-deal capture: the Toro/`232082`
  group was 1 = `$25.00`, 2–3 = `$22.50`, 4+ = `$19.99`. Same-item quantities
  count, and distinct items from the same group also count.

## Unlisted products and replay

- Sale items are often unlisted simple products: absent from search, Algolia,
  the sitemap, and sometimes from `catalog/product/view/id/<id>` (which can
  redirect to a parent blend or 404).
- The add endpoint still accepts the numeric ID if the product remains enabled.
  Old group item `187165` added at `$23.38` long after its page was gone.
- The loader's stock text is deal-specific; an ended group can say "Out of
  Stock" while an item still adds. Only add success proves sellability.
- A quote item in an existing cart is not a replay key. The cart row exposes a
  quote item ID (for example `34542987`) and SKU, not the product ID. Replay
  needs the numeric product ID from a snapshot or a deal group.
- Replay does not restore a historical price. It records the current cart price.

## Session and Cloudflare

Use the bladebro browser; direct `donsetch`/Node HTTP requests to CigarPage hit
Cloudflare. The collector starts its own Chrome and keeps the session for the
run. If a challenge appears, solve it once in that window and rerun. Do not
loop retries.
