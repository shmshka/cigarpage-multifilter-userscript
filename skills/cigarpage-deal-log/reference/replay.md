# Replaying a past sale item

Replay means **add by numeric product ID**. It does not restore the old sale
price; the live cart decides the current price and stock. A stated quantity deal
still comes from the deal page, not from the cart.

An expired sale's **unit** price can survive on its unlisted `-QA1` variant even
after the page 404s; its quantity tier cannot. See `expired-sales.md` before
replaying a dead sale.

## Commands

```bash
# One product.
node skills/cigarpage-deal-log/scripts/replay.mjs add --product-id 187165

# First few in-stock products from the latest snapshot of a source.
node skills/cigarpage-deal-log/scripts/replay.mjs probe --source time-to-toro-time --sample 3
```

The default database is `skills/cigarpage-deal-log/.data/cigarpage.sqlite`.
Bulk replay is capped at 50 items; `--sample` values above 50 are clamped, and a
comma-separated `--product-id` list above 50 is rejected. Keep samples small
unless the user asks for more.

## What is recorded

- `replays` and `replay_items`: the batch, product, qty, added flag, current
  unit price, error.
- `cart_actions`: action `replay`, HTTP status, result, cart line counts.
- The cart is cleared before and after; a run is `complete` only when every
  requested item added and the final cart is empty.

## What replay can and cannot do

| Situation | Result |
|---|---|
| Product still enabled, in stock | Adds; records the **current** price |
| Product enabled but price changed | Adds at the new price; historical snapshot unchanged |
| Product disabled/deleted | `The product could not be found.` |
| Product out of stock | `This product is currently out of stock.` |
| Stale form key/session | HTML response instead of JSON; refresh and retry once |
| Old sale page 404, deal group known | Loader can still return the group; product IDs remain usable |
| Old sale page 404, group unknown | Cannot recover the IDs from the page; use a stored snapshot |

## Deal group recovery

The deal group ID is the durable key. Store it on every source run. Old group
`213730` (from `toro-fiver-catnip-action.html`) returned 206 rows after the page
was gone; item `187165` still added at `$23.38`. Loader stock text is
deal-specific, so only add success proves sellability.

If a historical source is in the database but the page is gone, the stored
`deal_group_id` can be used to re-fetch its rows with the loader endpoint (the
current scripts do not automate that step). If the group itself was deleted,
the loader returns `Invalid Product.` and only the historical rows remain.

## Why a cart line is not enough

A cart row exposes:

- a **quote item ID** (`cart[34542987][qty]`, delete URL `id/34542987`);
- the SKU (`K5-MT66055-QA1`);
- the price and quantity.

It does **not** expose the product ID. A quote item can persist after the
product is disabled, so its presence does not prove a new cart can add it.
Replay needs the product ID from a snapshot, a deal group, or the original sale
page HTML.

## Safety

- Cart only. Never checkout, pay, or place an order.
- The run aborts if the cart already has lines; pass `--clear-cart` only when
  clearing that cart is intended.
- Clear the cart before and after; verify zero lines.
- Cap bulk replay; pace requests; stop after repeated failures.
- Do not present a replay price as the historical price.
