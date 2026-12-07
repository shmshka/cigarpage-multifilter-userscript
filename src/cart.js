// Cart access and price probing.
//
// CigarPage's cart is a BigCommerce Storefront cart with one wrinkle that shapes
// this whole file: the cart does not charge the tier price until a separate
// deal service is told to adjust it. A line can sit at $25 while the deal says
// $19.99 on 4+, and only POST …/pub/cart/{id}/adjust moves it.
//
// Rules this file exists to enforce:
//   - A cart price is never inferred from a page price.
//   - The session cart is reused, never recreated (creation fails once one
//     exists).
//   - A probe leaves the cart exactly as it found it.
//   - No checkout, ever.

const CART_API = '/api/storefront';
const DEALS_BASE = 'https://deals.brandshopper.com';
const DEALS_ID = '2-1';

function cartHeaders(extra) {
  return Object.assign({ Accept: 'application/json' }, extra || {});
}

async function readCart() {
  const response = await fetch(CART_API + '/cart', { headers: cartHeaders(), cache: 'no-store' });
  if (!response.ok) throw new Error('cart read failed: HTTP ' + response.status);
  const body = await response.json();
  // The endpoint returns [] when the session has no cart yet.
  return Array.isArray(body) ? body[0] || null : body || null;
}

// A fresh session has no cart at all. `POST /carts` is unreliable here (the
// storefront rejects it with 422 when a session cart already exists, and has
// been seen to reject it on a clean session too), so the probe primes the cart
// through the storefront's own add endpoint, which is what a real click does.
//
// Returns the cart plus whether the priming add already put the requested line
// in it: on a fresh session it does, and adding again would merge into it.
async function ensureCartFor(productId, qty) {
  const existing = await readCart();
  if (existing) return { cart: existing, primed: false };

  // A null read can race cart creation. Confirming before priming keeps the
  // probe from treating a real customer cart as "ours alone" and deleting it.
  const confirmed = await readCart();
  if (confirmed) return { cart: confirmed, primed: false };

  const response = await fetch(
    '/cart.php?action=add&product_id=' +
      encodeURIComponent(productId) +
      '&qty=' +
      encodeURIComponent(qty || 1),
    {
      credentials: 'same-origin',
      redirect: 'follow',
    }
  );
  if (!response.ok) throw new Error('cart prime failed: HTTP ' + response.status);

  const primed = await readCart();
  if (!primed) throw new Error('cart prime produced no cart');
  return { cart: primed, primed: true };
}

function cartLines(cart) {
  const items = cart && cart.lineItems && cart.lineItems.physicalItems;
  return Array.isArray(items) ? items : [];
}

async function addLine(cartId, line) {
  const response = await fetch(CART_API + '/carts/' + encodeURIComponent(cartId) + '/items', {
    method: 'POST',
    headers: cartHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ lineItems: [line] }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      body && (body.detail || body.title) ? body.detail || body.title : 'HTTP ' + response.status;
    throw new Error(detail);
  }
  return body;
}

async function removeLine(cartId, itemId) {
  const response = await fetch(
    CART_API + '/carts/' + encodeURIComponent(cartId) + '/items/' + encodeURIComponent(itemId),
    {
      method: 'DELETE',
      headers: cartHeaders({ 'X-Requested-With': 'XMLHttpRequest' }),
    }
  );
  if (!response.ok) throw new Error('cart remove failed: HTTP ' + response.status);
  return true;
}

async function updateLine(cartId, itemId, quantity, productId, variantId) {
  // BigCommerce rejects a line update without productId ("Missing required
  // fields: productId"), so every update sends the identity back with the
  // quantity rather than only the number that changed.
  const lineItem = { quantity: Number(quantity) };
  if (productId != null && productId !== '') lineItem.productId = Number(productId);
  if (variantId != null && variantId !== '') lineItem.variantId = Number(variantId);
  const response = await fetch(
    CART_API + '/carts/' + encodeURIComponent(cartId) + '/items/' + encodeURIComponent(itemId),
    {
      method: 'PUT',
      headers: cartHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ lineItem }),
    }
  );
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const detail =
      body && (body.detail || body.title) ? body.detail || body.title : 'HTTP ' + response.status;
    throw new Error('cart update failed: ' + detail);
  }
  return true;
}

// Asks the deal service to re-price the cart. This is the only call that turns a
// list price into a real cart price, and it is idempotent per cart state.
async function adjustCart(cartId) {
  const response = await fetch(DEALS_BASE + '/pub/cart/' + encodeURIComponent(cartId) + '/adjust', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  if (!response.ok) throw new Error('cart adjust failed: HTTP ' + response.status);
  return response.json().catch(() => null);
}

async function readDealGroups() {
  const response = await fetch(DEALS_BASE + '/pub/deals/' + DEALS_ID, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('deals feed failed: HTTP ' + response.status);
  const body = await response.json();
  return Array.isArray(body && body.data) ? body.data.map(parseDealGroup).filter(Boolean) : [];
}

// The group whose page is currently open, matched on the slug in the page URL.
// Extensionless deal paths are the only ones the feed names.
function currentDealGroup(groups) {
  const segments = location.pathname.split('/').filter(Boolean);
  if (!segments.length) return null;
  const slug = segments[segments.length - 1].replace(/\.html$/i, '');
  const direct = groups.find(group => group.groupName === slug);
  if (direct) return direct;
  // Deal pages also appear under /deals/<slug> and /deals/<slug>/.
  return groups.find(group => segments.indexOf(group.groupName) !== -1) || null;
}

function lineQuantity(line) {
  const value = Number(line && line.quantity);
  return Number.isFinite(value) ? value : 1;
}

function cartLineById(cart, itemId) {
  if (itemId == null) return null;
  return cartLines(cart).find(line => String(line.id) === String(itemId)) || null;
}

// One probe at a time. Two menu clicks otherwise interleave an add, an adjust
// and a remove in the same cart; the deal service can then price the wrong
// tuple, and one probe can remove the line the other is reading.
let cartProbeChain = Promise.resolve();

function probeCartPrice(request) {
  const run = cartProbeChain.then(
    () => probeCartPriceUnlocked(request),
    () => probeCartPriceUnlocked(request)
  );
  cartProbeChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

// Measure what the cart actually charges for one pack at one quantity.
//
// The cart is snapshotted first and any pre-existing lines are left untouched;
// the probe adds one line, adjusts, reads it, and removes only its own line.
// The result is always a measured number or an explicit failure.
async function probeCartPriceUnlocked(request) {
  const result = {
    ok: false,
    productId: request.productId == null ? null : String(request.productId),
    sku: request.sku || '',
    qty: Number(request.qty) || 1,
    pagePrice: Number(request.pagePrice),
    unitPrice: null,
    lineTotal: null,
    cartAmount: null,
    error: null,
    adjustment: null,
  };

  let cart;
  let primed = false;
  try {
    const ensured = await ensureCartFor(request.productId, result.qty);
    cart = ensured.cart;
    primed = ensured.primed;
  } catch (err) {
    result.error = 'cart-unavailable: ' + (err && err.message ? err.message : err);
    return result;
  }
  if (!cart || !cart.id) {
    result.error = 'no-cart';
    return result;
  }
  const cartId = cart.id;
  const before = cartLines(cart);
  const beforeQuantities = new Map();
  for (const beforeLine of before) {
    if (beforeLine && beforeLine.id != null) {
      beforeQuantities.set(String(beforeLine.id), lineQuantity(beforeLine));
    }
  }
  // A line for the same product may already be in the customer's cart. It must
  // survive the probe: measuring by merging a second copy and then deleting the
  // merged line would silently remove the customer's own item. A primed cart is
  // ours alone, so its line is removed rather than restored.
  const existingLine = primed ? null : findCartLine(cart, result.sku, result.productId);
  const restoreQuantity = existingLine ? lineQuantity(existingLine) : null;

  const line = { quantity: result.qty, productId: Number(request.productId) };
  // Variant selection is mandatory for products with options; passing it
  // through is what lets a category card be priced at all.
  if (Array.isArray(request.optionSelections) && request.optionSelections.length) {
    line.optionSelections = request.optionSelections;
  }

  let added = null;
  let addAttempted = false;
  try {
    // When the priming add already put this line in the cart, adopting it is
    // both cheaper and more accurate than adding a second copy, which the
    // storefront merges into the same line and can renumber. If the add is not
    // visible yet, wait for it; adding a second copy is what leaked a line.
    if (primed) {
      let primingLine = findCartLine(cart, result.sku, result.productId);
      for (let attempt = 0; !primingLine && attempt < 6; attempt++) {
        await delay(250);
        cart = await readCart();
        primingLine = findCartLine(cart, result.sku, result.productId);
      }
      if (!primingLine) {
        result.error = 'prime-line-not-visible';
        return result;
      }
      added = primingLine;
      if (Number(primingLine.quantity) !== result.qty) {
        await updateLine(
          cartId,
          primingLine.id,
          result.qty,
          primingLine.productId,
          primingLine.variantId
        );
      }
    } else if (existingLine) {
      added = existingLine;
      if (Number(existingLine.quantity) !== result.qty) {
        await updateLine(
          cartId,
          existingLine.id,
          result.qty,
          existingLine.productId,
          existingLine.variantId
        );
      }
    }

    if (!added) {
      addAttempted = true;
      const addedCart = await addLine(cartId, line);
      cart =
        addedCart && findCartLine(addedCart, result.sku, result.productId)
          ? addedCart
          : await readCart();
      // The storefront updates the cart asynchronously after accepting an add,
      // so poll briefly rather than trusting the first read.
      for (
        let attempt = 0;
        attempt < 6 && !findCartLine(cart, result.sku, result.productId);
        attempt++
      ) {
        await delay(250);
        cart = await readCart();
      }
      added = findCartLine(cart, result.sku, result.productId);
    }

    if (!added) {
      result.error = 'line-not-added';
      return result;
    }

    await adjustCart(cartId);

    cart = await readCart();
    const priced = findCartLine(cart, result.sku, result.productId);
    if (!priced) {
      const held = cartLines(cart)
        .map(line => (line.sku || '?') + '@' + line.productId)
        .join(', ');
      result.error = 'line-vanished-after-adjust: cart holds [' + held + ']';
      return result;
    }
    result.unitPrice = priced.salePrice;
    result.lineTotal = priced.salePrice * priced.quantity;
    result.cartAmount = cart.cartAmount;
    result.adjustment = cart.discountAmount;
    result.ok = Number.isFinite(priced.salePrice);
  } finally {
    // Cleanup must run whether or not the probe found its line. A line that
    // appeared late, or an add that was accepted before a read failed, is still
    // the probe's line and must not be left in the customer's cart.
    try {
      const current = await readCart();
      const currentLine =
        (added && cartLineById(current, added.id)) ||
        findCartLine(current, result.sku, result.productId);
      if (restoreQuantity !== null) {
        // The line was already the customer's. Put its quantity back; never
        // delete it.
        if (!currentLine) throw new Error('customer line not found');
        if (Number(currentLine.quantity) !== restoreQuantity) {
          await updateLine(
            cartId,
            currentLine.id,
            restoreQuantity,
            currentLine.productId,
            currentLine.variantId
          );
        }
      } else if (currentLine) {
        const baseline = beforeQuantities.get(String(currentLine.id));
        if (baseline !== undefined && !primed) {
          // The add merged into a line the customer already had. Restore its
          // quantity instead of deleting the customer's item.
          if (Number(currentLine.quantity) !== baseline) {
            await updateLine(
              cartId,
              currentLine.id,
              baseline,
              currentLine.productId,
              currentLine.variantId
            );
          }
        } else {
          await removeLine(cartId, currentLine.id);
        }
      } else if (addAttempted && !primed) {
        throw new Error('probe line not found');
      }
      // adjustCart reprices the whole cart. Re-run it after our line is gone or
      // its quantity is back, or the customer's own lines keep the probe tier.
      if (restoreQuantity !== null || (before.length > 0 && !primed)) {
        await adjustCart(cartId);
      }
    } catch (err) {
      result.error =
        result.error || 'cart-restore-failed: ' + (err && err.message ? err.message : err);
      result.ok = false;
    }
  }

  return result;
}
