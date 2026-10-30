# Expired sales: what survives a 404

A sale page disappearing does not remove everything it created. The split is
mechanical, not "normal discount vs bulk discount":

| Where the discount lives | Example | After the page 404s |
|---|---|---|
| **Product price** — the SKU's own price / special price | The `-QA1` sale variant still priced at $29 | **Persists.** Adding the variant charges that price. |
| **Cart rule** — evaluated per cart at add/total time | `3+ → $25`, buy-more-save-more, coupons, gift thresholds | **Gone.** Disabling the rule removes it from every cart. |

A "normal" discount implemented as a cart rule or coupon would also be gone; a
bulk discount implemented as a product tier price could persist. The discount
type does not decide it — the mechanism does.

"Recall" is slightly wrong: the product is not replaying history. It simply
still has that price. The historical tier exists only in our record.

## Sale variants vs catalog children

Sale rows frequently use a `-QA1` SKU (for example `K5-HU26054-QA1`). The
catalog's regular child uses the base SKU (`K5-HU26054`) and a **different
product ID**. Algolia indexes the grouped parent line, never the child, so
matching by the sale object ID will report the item as "not in Algolia" even
though the base product is present.

Resolve a sale row by stripping `-QA1` and reading the child list on the parent
line (with JS enabled; the static HTML often renders only one child):

| Sale variant | Sale SKU | Base SKU | Catalog child | Indexed parent |
|---|---|---|---|---|
| 213738 Montecristo Robusto 5pk | `K5-MTA5050-QA1` | `K5-MTA5050` | 94533 | Montecristo (97292) |
| 212192 Montecristo Double Corona 5pk | `K5-MTA6250-QA1` | `K5-MTA6250` | 94537 | Montecristo (97292) |
| 212142 H. Upmann 1844 Classic Toro 5pk | `K5-HU26054-QA1` | `K5-HU26054` | 177338 | H. Upmann 1844 Classic (177359) |
| 212156 H. Upmann 1844 Anejo Toro 5pk | `K5-HUD6054-QA1` | `K5-HUD6054` | 158091 | H. Upmann 1844 Anejo (158837) |
| 212162 H. Upmann by AJ Fernandez Toro 5pk | `K5-HUJ6054-QA1` | `K5-HUJ6054` | 119463 | H. Upmann by AJ Fernandez (119466) |

## What still applies (2026-10-30, expired Montes sale)

Cart-verified, qty 1, guest:

| Item | Sale variant | Catalog base child |
|---|---|---|
| Montecristo Robusto 5pk | **213738 → $29.00** | 94533 → $69.58 |
| H. Upmann 1844 Classic Toro 5pk | **212142 → $28.95** | 177338 → $30.16 |
| H. Upmann 1844 Anejo Toro 5pk | **212156 → $29.73** | 158091 → $30.97 |
| Cain Daytona Toro BP 5pk | **197744 → $24.89** | no base child found |

So an expired sale can still be bought at its **unit** sale price by adding the
unlisted sale-variant ID. That is the practical replay for expired sales.

Out of stock on the same date: the Montecristo 1935 Nicaragua Toro (`212179`)
and Montecristo Double Corona (`212192`) sale variants.

## What does not apply: the quantity tier

The Montes rule was stated as `$25 each on 3+`; the Toro group was measured at
1 = $25.00, 2–3 = $22.50, 4+ = $19.99. Neither tier applies after the page
died:

- four distinct Montes sale variants → $116.68, no $25;
- four distinct Toro sale variants → $149.41, no $19.99;
- qty 3 or 4 of one sale variant → flat unit price;
- grouped-parent add (`product=232082` + `super_group[...]`) → flat;
- regular catalog children at qty 4 → flat.

Mechanisms tested and rejected: loader `deal_salable` (-1/0/1/2) and `preview`
(0/1); add parameters `deal_code`, `group_id`, `deal_group_id`, `deal_id`,
`deal`, `sku`, `is_deal`, `deal_salable`; Referer/uenc set to the old page;
standard Magento add endpoint; deal SKU and campaign-code coupons; the email
tracking link clicked in-browser; controller routes, store views, and REST
guest carts (absent); browser cache (old page not cached).

The tier was a server-side Magento 1 cart rule. No client token exists to
re-enable it. Do not inject `custom_price` or otherwise rewrite a quote line:
that is price tampering, not a replay.

## Account test (2026-10-30)

Ran the same tests signed in with the dummy account (human reCAPTCHA login,
then logged out). Result: **no change**.

| Test | Guest | Signed in |
|---|---|---|
| Unit 213738 | $29.00 | $29.00 |
| Unit 212142 | $28.95 | $28.95 |
| Unit 212156 | $29.73 | $29.73 |
| Unit 197744 | $24.89 | $24.89 |
| Montes 4 distinct | $116.68 (213738, 212192, 212142, 212156) | $121.81 (212192 out of stock; 212149 substituted at $34.13) |
| Montes qty 4 of one variant | $115.80 (212142) | $116.00 (213738) |
| Toro 4 distinct | $149.41 | $149.41 |
| Royal Rumble 4 distinct | $75.00 | **$75.00** |

The Montes 4-distinct sets are not identical because 212192 went out of stock;
the per-unit prices show no tier either way.

The Rumble bundle at $18.75 each is the control: live cart rules still fire for
the signed-in session. The expired Montes/Toro tiers do not, so they are not
customer-group-gated — the rules are simply disabled.

### Monte re-test (signed in)

- `get-your-montes-worth-catnip-deal.html` still returns **404** for a signed-in
  account; the page is not member-gated.
- Four Monte sale variants in the cart: **$121.81**; no $25 tier.
- The group loader still returns 40 rows, all out of stock, at **$29**;
  `deal_salable` 0/1 and `preview` 0/1 are byte-identical, and `/deal/timer/`
  is empty.
- The dummy account is **not** a Page Plus member: the membership page offers
  "Join today! Add to Cart" at $100. Member pricing is untested and would need
  a paid membership. The Monte email has no Page Plus/member markers, so
  member-gating is unlikely.

Login is CAPTCHA-protected (Google reCAPTCHA v2), so signed-in sweeps need a
human-authenticated session. Log out and clear the cart afterward.

## Rules for the log

- Replaying an expired sale means adding the sale-variant product ID and
  expecting its current unit price; verify stock first.
- Never present a recorded tier as a current price. `query best` uses current
  probes or the page price; the tier rule is historical evidence only.
- Do not use a sale object ID to decide catalog presence; strip `-QA1` and
  resolve the base child as above.
