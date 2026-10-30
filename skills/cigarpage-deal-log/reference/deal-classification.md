# Deal classification

Two mechanisms, deliberately separate:

- **Cart-only pricing is measured**, never read. The detector sample in
  `site-mechanics.md` decides whether a page charges less in the cart than it
  lists. No classifier can see a hidden cart price, so nothing here overrides
  that measurement.
- **Quantity deals are read** from the deal copy. The deterministic parser runs
  first; the agent classifies only what the parser misses.

## Deterministic fast path

`collect.mjs` stores the deal copy (`.productHeader` plus `.readmore-alt`,
capped at 1,200 chars) in `source_runs.promo_text`, then calls
`parseStatedTier()`. Narrow matches become a `tier_rules` row and set
`deal_type = 'quantity-tier'`, `deal_source = 'regex'`:

- `$25 each on 3+` (also "when you buy", "for") → fixed;
- `10% off when you buy 10+`, `12+ get 15% off` → percent.

Everything else is left `deal_type = NULL` and is pending for the agent.

## Agent pass

Run it after the collection, before the report:

```bash
node skills/cigarpage-deal-log/scripts/deals.mjs pending
node skills/cigarpage-deal-log/scripts/deals.mjs apply --file proposals.json
```

`pending` groups identical copy and returns `promoHash`, `promoText`, titles,
slugs and every pending `sourceRunId`. The collector's run summary reports
`dealPending` and points at the command when the queue is non-empty. Classify
each group into exactly one `dealType`:

| dealType | Meaning |
|---|---|
| `quantity-tier` | A stated quantity threshold with a stated discount (`$25 each on 3+`, `10% off 10+`). Requires a rule. |
| `bundle` | A cross-item bundle: N distinct packs bought together unlock the unit price (Royal Rumble: 4 distinct fivers at `$18.75` each). Requires `rule.minDistinct` + `rule.unitPriceCents`. `query best` reports it as `bundle_conditional`, never as an unconditional price. |
| `gift-threshold` | A spend threshold that adds a gift without changing item prices (`$89+ → free bobblehead`). Requires `rule.thresholdCents` + `rule.gift`. |
| `cart-only` | The copy says the price is only visible/applied in the cart. This is a flag, not proof; the detector sample remains the authority. |
| `bogo` | A buy-X-get-Y offer. Not a price tier; no rule. |
| `list-price` | The page price is already discounted against MSRP; there is no quantity threshold ("73% off at da Page"). |
| `unknown` | The copy is ambiguous or truncated. Never guess. |
| `needs-review` | A mechanism that does not fit the known types, or one you have not seen before. Requires a `question`; the pass stops for the user. |

### New deal types: ask, don't guess

When the copy introduces a mechanism outside the table — a coupon code, a
loyalty-point multiplier, a "buy 2 get 1 free" variant you have not handled, or
anything unfamiliar — do **not** force it into `list-price` and do not invent a
rule. Record `needs-review` with the shortest quote and one concrete question:

```json
[
  {
    "promoHash": "…",
    "dealType": "needs-review",
    "quote": "$100+ ships free",
    "question": "Is the free-shipping threshold applied per order or per brand, and should the log store it as a rule?",
    "confidence": 0.6
  }
]
```

Then stop the pass and show the user the quote and the question. Ask for
verification and instruction; do not classify the rest of that group until they
answer. `pending` excludes `needs-review`, so unanswered items do not disappear;
`deals.mjs review` lists them with their question and quote. After the user
answers, apply the confirmed classification (which replaces the `needs-review`
row) or add the new type to this table and the validator first.

Write one proposal per `promoHash`:

```json
[
  {
    "promoHash": "4a6b…",
    "dealType": "quantity-tier",
    "rule": { "kind": "fixed", "minQty": 3, "unitPriceCents": 2500 },
    "quote": "Fivers $25 each on 3+",
    "confidence": 0.95
  }
]
```

`apply` validates every proposal before touching the database:

- `quote` must be a verbatim substring of `promo_text` (whitespace and case
  normalized);
- every number in the rule must appear in the quote: the price or percent,
  `minQty`, `minDistinct`, or `thresholdCents` as applicable;
- `minQty` is an integer ≥ 2; percent is 0 < p < 100; price is positive cents;
- `bundle` requires `minDistinct ≥ 2` and a unit price; `gift-threshold`
  requires a threshold and a gift name that also appears in the quote;
- types without a rule (`list-price`, `cart-only`, `bogo`, `unknown`,
  `needs-review`) must not carry one.

A rejected proposal is reported with its errors, leaves the run untouched, and
makes the command exit non-zero. Applying a valid `quantity-tier` replaces the
run's tier rules, inserts one with `source: 'agent'` and the quote as evidence,
and sets `deal_source = 'agent'`.

## Agent rules

- Quote the shortest sentence that carries the terms, not the whole page.
- Extract only what is stated. Never compute a price from a percentage of MSRP.
- A marketing percentage without a quantity threshold is `list-price`.
- If the copy is truncated before the terms, use `unknown`; do not infer.
- One proposal per `promoHash` covers every run with that copy.
- A mechanism you have not seen goes to `needs-review`; never stretch an
  existing type to cover it.
- Applying after collection is safe: cart probes no longer depend on tier rules.
  The rule affects `query.mjs best --qty N` immediately.

## Evidence

`source_runs.deal_type`, `deal_rule`, `deal_source` and `deal_evidence` record
the outcome. `deal_evidence` holds the quote, confidence and model for an agent
classification, or the matched text for the regex; a `needs-review` row also
stores the question. `pending` only lists `deal_type IS NULL` runs, so an
explicit `unknown` is terminal until the page is re-collected.
