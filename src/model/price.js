// Price arithmetic and the deal-tier reader.
//
// Two price kinds exist now and they are not interchangeable:
//   page  — what the listing shows.
//   cart  — what CigarPage actually charges, which a server-side adjustment
//           applies only after items are in the cart.
// Nothing here invents a cart price. When the tier is unknown the answer is
// "no tier", and the panel shows the page price.

// The live feed states a quantity tier in the deal headline for a minority of
// groups ("...price drops to $19.99 on 4+", "$15 each on 5+"). Flat prices and
// "from $X" ranges are not tiers, and returning null for them is correct.
function parseTierFromTitle(title) {
  const text = String(title == null ? '' : title)
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  const money = '(\\$\\s?\\d+(?:[.,]\\d+)?)';
  const qty = '(\\d+)';

  const fixed =
    text.match(
      new RegExp(money + '\\s*(?:each|apiece|per)\\s*(?:on|at|for)?\\s*' + qty + '\\+', 'i')
    ) ||
    text.match(
      new RegExp(money + '\\s*(?:each|apiece|per)?\\s*(?:on|at|for)\\s*' + qty + '\\s*\\+', 'i')
    );
  if (fixed) {
    return {
      kind: 'fixed',
      minQty: parseInt(fixed[2], 10),
      unitPrice: parseFloat(fixed[1].replace(/[^0-9.]/g, '')),
      evidence: fixed[0],
    };
  }

  const percent = text.match(
    new RegExp('(\\d+(?:\\.\\d+)?)\\s*%\\s*off[^0-9]{0,20}' + qty + '\\s*\\+', 'i')
  );
  if (percent) {
    return {
      kind: 'percent',
      minQty: parseInt(percent[2], 10),
      percentOff: parseFloat(percent[1]),
      evidence: percent[0],
    };
  }

  return null;
}

// Stated tier applied to an item's page price. Only whole quantities at or
// above the threshold qualify; below it the page price stands.
function tierUnitPrice(tier, pagePrice, qty) {
  if (!tier || !Number.isFinite(pagePrice)) return null;
  if (!Number.isFinite(qty) || qty < tier.minQty) return null;
  if (tier.kind === 'fixed') return tier.unitPrice;
  if (tier.kind === 'percent') return roundMoney(pagePrice * (1 - tier.percentOff / 100));
  return null;
}

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

// Per-stick price from a pack price. Returns null rather than dividing by a
// pack count the page did not state.
function perStickPrice(packPrice, packSize) {
  if (!Number.isFinite(packPrice) || !Number.isFinite(packSize) || packSize <= 0) return null;
  return roundMoney(packPrice / packSize);
}

// The cart line that corresponds to a probe, matched on the normalised SKU so
// a pack line is found even when the cart echoes a different name. A product
// id identifies the product, not the pack, so it is only a fallback when the
// candidate line carries no SKU to compare.
function findCartLine(cart, sku, productId) {
  const items = cart && cart.lineItems && cart.lineItems.physicalItems;
  if (!Array.isArray(items)) return null;
  const wanted = normalizeSku(sku);
  if (wanted) {
    const bySku = items.find(item => normalizeSku(item.sku) === wanted);
    if (bySku) return bySku;
  }
  if (productId != null) {
    const byId = items.filter(item => String(item.productId) === String(productId));
    if (!wanted) return byId.length === 1 ? byId[0] : null;
    const withoutSku = byId.filter(item => !normalizeSku(item.sku));
    return withoutSku.length === 1 ? withoutSku[0] : null;
  }
  return null;
}

// A cart probe is only believable when the cart still holds exactly the lines
// that were put there. Extra lines mean someone else's cart, so the price is
// not this item's price.
function cartProbeIsTrustworthy(before, after) {
  const count = cart => {
    const items = cart && cart.lineItems && cart.lineItems.physicalItems;
    return Array.isArray(items) ? items.length : 0;
  };
  return count(after) > count(before);
}
