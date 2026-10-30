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
| `cart-only` | The copy says the price is only visible/applied in the cart. This is a flag, not proof; the detector sample remains the authority. |
| `bogo` | A buy-X-get-Y offer. Not a price tier; no rule. |
| `list-price` | The page price is already discounted against MSRP; there is no quantity threshold ("73% off at da Page"). |
| `unknown` | The copy is ambiguous or truncated. Never guess. |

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
- every number in the rule must appear in the quote: the price or percent, and
  `minQty`;
- `minQty` is an integer ≥ 2; percent is 0 < p < 100; price is positive cents;
- non-tier types must not carry a rule.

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
- Applying after collection is safe: cart probes no longer depend on tier rules.
  The rule affects `query.mjs best --qty N` immediately.

## Evidence

`source_runs.deal_type`, `deal_rule`, `deal_source` and `deal_evidence` record
the outcome. `deal_evidence` holds the quote, confidence and model for an agent
classification, or the matched text for the regex. `pending` only lists
`deal_type IS NULL` runs, so an explicit `unknown` is terminal until the page is
re-collected.
