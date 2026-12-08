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

// BigCommerce rejects an add that would take the cart past 600 products with
// HTTP 422 "Item limit reached". A sale larger than that is decoded across more
// than one run, and the panel reports how many rows are left.
const CART_ITEM_LIMIT = 600;

// Before a wipe, the customer's lines are copied here. It is cleared only after
// the restored cart has been read back with the same products and quantities.
const CART_RECOVERY_KEY = 'cigarpage-cart-recovery';

function cartHeaders(extra) {
  return Object.assign({ Accept: 'application/json' }, extra || {});
}

// Cloudflare fronts the storefront and answers 429 with error 1015 and a
// retry-after measured in minutes. Every extra request during that window is
// another 429, so callers must stop rather than retry or fall back to
// per-item requests.
function retryAfterSeconds(response) {
  const raw =
    response && response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('retry-after')
      : null;
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds);
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return null;
  return Math.max(1, Math.ceil((at - Date.now()) / 1000));
}

function formatWait(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return seconds + ' second' + (seconds === 1 ? '' : 's');
  const minutes = Math.ceil(seconds / 60);
  return minutes + ' minute' + (minutes === 1 ? '' : 's');
}

function cartRateLimitError(response, label) {
  const seconds = retryAfterSeconds(response);
  const error = new Error(
    (label || 'cart request') +
      ' rate limited' +
      (seconds ? ': retry in ' + formatWait(seconds) : ': try again later')
  );
  error.status = response && response.status;
  error.retryAfter = seconds;
  error.rateLimited = true;
  return error;
}

function isRateLimited(err) {
  return !!(err && (err.rateLimited || err.status === 429));
}

async function readCart() {
  const response = await fetch(CART_API + '/cart', { headers: cartHeaders(), cache: 'no-store' });
  if (response.status === 429) throw cartRateLimitError(response, 'cart read');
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
  if (response.status === 429) throw cartRateLimitError(response, 'cart prime');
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
  if (response.status === 429) throw cartRateLimitError(response, 'cart add');
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      body && (body.detail || body.title) ? body.detail || body.title : 'HTTP ' + response.status;
    throw new Error(detail);
  }
  return body;
}

// One request for every line the bulk probe needs. The storefront accepts a
// lineItems array, so a page's worth of measurements costs one write instead of
// one per row.
async function addLines(cartId, lines) {
  const response = await fetch(CART_API + '/carts/' + encodeURIComponent(cartId) + '/items', {
    method: 'POST',
    headers: cartHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ lineItems: lines }),
  });
  if (response.status === 429) throw cartRateLimitError(response, 'cart add');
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
  if (response.status === 429) throw cartRateLimitError(response, 'cart remove');
  if (!response.ok) throw new Error('cart remove failed: HTTP ' + response.status);
  return true;
}

// Deletes the session cart in one request. Emptying a 70-line cart one DELETE
// at a time is exactly what trips the storefront's rate limit, so the panel's
// empty control uses this instead. A 404 means the cart is already gone.
async function deleteCart(cartId) {
  const response = await fetch(CART_API + '/carts/' + encodeURIComponent(cartId), {
    method: 'DELETE',
    headers: cartHeaders({ 'X-Requested-With': 'XMLHttpRequest' }),
  });
  if (response.status === 429) throw cartRateLimitError(response, 'empty cart');
  if (!response.ok && response.status !== 404) {
    throw new Error('empty cart failed: HTTP ' + response.status);
  }
  return true;
}

// A wipe-and-recreate can only restore what the Storefront API can write back.
// Coupons, gift wrapping, a signed-in customer and non-physical lines live on
// the cart or line in ways create-cart does not accept, so those carts keep the
// per-line restore instead.
function restorableCartLines(cart) {
  if (!cart) return null;
  if (Number(cart.customerId) !== 0) return null;
  if (cart.email) return null;
  if (Array.isArray(cart.coupons) && cart.coupons.length) return null;
  const items = cart.lineItems || {};
  if ((items.digitalItems || []).length) return null;
  if ((items.customItems || []).length) return null;
  if ((items.giftCertificates || []).length) return null;

  const snapshot = [];
  for (const line of cartLines(cart)) {
    const productId = Number(line.productId);
    const variantId = Number(line.variantId);
    const quantity = Number(line.quantity);
    if (!Number.isFinite(productId) || productId <= 0) return null;
    if (!Number.isFinite(variantId) || variantId <= 0) return null;
    if (!Number.isInteger(quantity) || quantity < 1) return null;
    if (line.giftWrapping) return null;
    snapshot.push({ productId, variantId, quantity });
  }
  return snapshot;
}

function cartLineIdentity(line) {
  return line.productId + ':' + line.variantId + ':' + line.quantity;
}

// One create-cart request puts the customer's lines back. variantId was verified
// live to restore the exact variant, quantity and tier price.
async function createCartWithLines(lines) {
  const response = await fetch(CART_API + '/carts', {
    method: 'POST',
    headers: cartHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      lineItems: lines.map(line => ({
        productId: line.productId,
        variantId: line.variantId,
        quantity: line.quantity,
      })),
    }),
  });
  if (response.status === 429) throw cartRateLimitError(response, 'cart restore');
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      body && (body.detail || body.title) ? body.detail || body.title : 'HTTP ' + response.status;
    throw new Error('cart restore failed: ' + detail);
  }
  return body;
}

function saveCartRecovery(lines) {
  try {
    localStorage.setItem(CART_RECOVERY_KEY, JSON.stringify({ at: Date.now(), lines }));
  } catch (_) {
    // A full store must not stop the restore attempt.
  }
}

function clearCartRecovery() {
  try {
    localStorage.removeItem(CART_RECOVERY_KEY);
  } catch (_) {
    // Nothing to clear.
  }
}

// Empty the session cart through the same Storefront API the probes use. The
// operation is serialized with probes so a decode cannot restore a line after
// the customer has deliberately removed it.
async function emptyCart() {
  return serializedCartRun(async () => {
    let cart;
    try {
      cart = await readCart();
    } catch (err) {
      return { ok: false, removed: 0, error: err && err.message ? err.message : String(err) };
    }
    if (!cart || !cart.id) return { ok: true, removed: 0, error: null };
    const count = cartLines(cart).length;
    try {
      await deleteCart(cart.id);
    } catch (err) {
      return { ok: false, removed: 0, error: err && err.message ? err.message : String(err) };
    }
    return { ok: true, removed: count, error: null };
  });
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
  if (response.status === 429) throw cartRateLimitError(response, 'cart update');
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
  if (response.status === 429) throw cartRateLimitError(response, 'cart adjust');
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

function serializedCartRun(run) {
  const queued = cartProbeChain.then(run, run);
  cartProbeChain = queued.then(
    () => undefined,
    () => undefined
  );
  return queued;
}

function probeCartPrice(request) {
  return serializedCartRun(() => probeCartPriceUnlocked(request));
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

// --- bulk probe -------------------------------------------------------------

// One visit to the cart for a whole page of rows. Every requested line is added
// at quantity 1, adjusted once, and read from the real cart; cleanup then puts
// the customer's cart back, deleting only lines the probe created.
//
// A row that cannot be added is reported and skipped, not fatal: the accepted
// lines are still measured, and every accepted line is still removed or
// restored.
//
// The Storefront cart loses updates when mutations run concurrently (verified
// live for both adds and deletes), so adds and cleanup stay sequential.

function probeItemKey(item) {
  return normalizeSku(item && item.sku) || String((item && item.productId) || '');
}

function probeItemError(item, message) {
  return {
    sku: (item && item.sku) || '',
    productId: item && item.productId != null ? String(item.productId) : null,
    error: message,
  };
}

// Rows can repeat on a listing, and two rows with the same normalised SKU are
// the same cart line. Measuring it twice would merge the quantity or delete a
// line another row still needs, so the batch keeps one entry per key.
function normalizeProbeItems(items) {
  const unique = [];
  const errors = [];
  const seen = new Set();
  let requested = 0;

  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw) continue;
    const key = probeItemKey(raw);
    if (!key) {
      requested++;
      errors.push(probeItemError(raw, 'missing-product-id'));
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    requested++;

    const productId = Number(raw.productId);
    if (!Number.isFinite(productId) || productId <= 0) {
      errors.push(probeItemError(raw, 'missing-product-id'));
      continue;
    }
    unique.push({
      key,
      sku: raw.sku || '',
      productId: raw.productId,
      optionSelections: Array.isArray(raw.optionSelections) ? raw.optionSelections : null,
    });
  }

  return { requested, unique, errors };
}

function bulkLineFor(item) {
  const line = { quantity: 1, productId: Number(item.productId) };
  // Variant selection is mandatory for products with options.
  if (item.optionSelections && item.optionSelections.length) {
    line.optionSelections = item.optionSelections;
  }
  return line;
}

// The priming add can be refused for one row, so try the candidates until a
// cart exists. The item that primed it is returned: that line is the probe's,
// not the customer's, even though it is already in the cart.
async function ensureBulkCart(items) {
  let lastError = null;
  for (const item of items) {
    try {
      const ensured = await ensureCartFor(item.productId, 1);
      return { cart: ensured.cart, primed: ensured.primed, primeItem: item };
    } catch (err) {
      // A 429 is not a bad product: trying the next candidate would multiply
      // requests during the block.
      if (isRateLimited(err)) throw err;
      lastError = err;
    }
  }
  throw lastError || new Error('no cart candidate');
}

// The storefront updates the cart asynchronously after accepting an add. Wait
// for every accepted line once, rather than once per row.
async function waitForProbeLines(records, cart) {
  const missing = () =>
    records.some(
      record => !record.failed && !findCartLine(cart, record.item.sku, record.item.productId)
    );
  for (let attempt = 0; attempt < 6 && missing(); attempt++) {
    await delay(250);
    const next = await readCart();
    if (next) cart = next;
  }
  for (const record of records) {
    const line = findCartLine(cart, record.item.sku, record.item.productId);
    if (line) record.lineId = line.id;
  }
  return cart;
}

async function runBulkProbe(normalized, state, result) {
  if (!normalized.unique.length) return;

  const ensured = await ensureBulkCart(normalized.unique);
  const cart = ensured.cart;
  if (!cart || !cart.id) throw new Error('cart read produced no id');

  state.cartId = cart.id;
  state.primed = !!ensured.primed;
  state.before = cartLines(cart);
  // A primed cart was empty before the probe, so its one line is the probe's and
  // must not be restored. Only a customer's own lines belong in the snapshot.
  state.restoreLines = ensured.primed ? [] : restorableCartLines(cart);
  state.touched = !!ensured.primed;
  state.beforeQuantities = new Map();
  for (const beforeLine of state.before) {
    if (beforeLine && beforeLine.id != null) {
      state.beforeQuantities.set(String(beforeLine.id), lineQuantity(beforeLine));
    }
  }

  state.records = normalized.unique.map(item => ({
    item,
    lineId: null,
    customerQuantity: null,
    addAttempted: false,
    failed: false,
  }));

  let current = cart;

  // A primed cart's line belongs to the probe. Adopt it rather than adding a
  // second copy, which the storefront would merge into the same line.
  if (state.primed) {
    const primeRecord = state.records.find(record => record.item === ensured.primeItem);
    let primeLine = primeRecord
      ? findCartLine(current, primeRecord.item.sku, primeRecord.item.productId)
      : null;
    for (let attempt = 0; !primeLine && attempt < 6; attempt++) {
      await delay(250);
      current = (await readCart()) || current;
      primeLine = primeRecord
        ? findCartLine(current, primeRecord.item.sku, primeRecord.item.productId)
        : null;
    }
    if (primeRecord && !primeLine) {
      primeRecord.failed = true;
      result.errors.push(probeItemError(primeRecord.item, 'prime-line-not-visible'));
    }
  }

  const pending = [];
  for (const record of state.records) {
    if (record.failed) continue;
    const line = findCartLine(current, record.item.sku, record.item.productId);
    if (!line) {
      pending.push(record);
      continue;
    }
    record.lineId = line.id;
    // A primed cart was empty before the probe, so its line is the probe's and
    // is removed later. Every other line is the customer's and goes back to its
    // original quantity, never away.
    if (!state.primed) record.customerQuantity = lineQuantity(line);
    if (Number(line.quantity) !== 1) {
      try {
        await updateLine(state.cartId, line.id, 1, line.productId, line.variantId);
        line.quantity = 1;
        state.touched = true;
      } catch (err) {
        record.failed = true;
        result.errors.push(
          probeItemError(
            record.item,
            'quantity-update-failed: ' + (err && err.message ? err.message : err)
          )
        );
      }
    }
  }

  // Never ask for more products than the cart can hold. The prime line and the
  // customer's own lines already count against the 600-product ceiling.
  const capacity = Math.max(0, CART_ITEM_LIMIT - state.before.length);
  if (pending.length > capacity) {
    for (const record of pending.slice(capacity)) record.failed = true;
    result.skipped = pending.length - capacity;
    pending.length = capacity;
  }

  if (pending.length) {
    for (const record of pending) record.addAttempted = true;
    state.touched = true;

    // One add for every pending row, then halve any rejected group. A single bad
    // row costs O(log n) requests instead of one request per row, which matters
    // because Cloudflare rate-limits the storefront per IP. A 429 aborts the
    // whole add: retrying during that window only deepens the block.
    let rateLimited = null;
    const addGroup = async group => {
      if (rateLimited || !group.length) return;
      if (group.length > 1) result.bulkAdds++;
      else result.singleAdds++;
      try {
        const addedCart = await addLines(
          state.cartId,
          group.map(record => bulkLineFor(record.item))
        );
        if (addedCart && cartLines(addedCart).length) current = addedCart;
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        result.bulkErrors.push({ size: group.length, error: message });
        if (isRateLimited(err)) {
          rateLimited = err;
          return;
        }
        if (group.length === 1) {
          const record = group[0];
          record.failed = true;
          result.errors.push(probeItemError(record.item, message));
          return;
        }
        const mid = Math.ceil(group.length / 2);
        await addGroup(group.slice(0, mid));
        await addGroup(group.slice(mid));
      }
    };
    await addGroup(pending);

    if (rateLimited) {
      for (const record of pending) record.failed = true;
      // First in the list: the panel reports errors[0], and the block is the
      // reason nothing else ran.
      result.errors.unshift({
        sku: '',
        productId: null,
        error: rateLimited.message,
      });
      return;
    }
    current = await waitForProbeLines(state.records, current);
  }

  try {
    await adjustCart(state.cartId);
  } catch (err) {
    for (const record of state.records) {
      if (record.failed) continue;
      record.failed = true;
      result.errors.push(
        probeItemError(
          record.item,
          'cart-adjust-failed: ' + (err && err.message ? err.message : err)
        )
      );
    }
    return;
  }

  current = (await readCart()) || current;
  for (const record of state.records) {
    if (record.failed) continue;
    const line = findCartLine(current, record.item.sku, record.item.productId);
    if (!line) {
      record.failed = true;
      result.errors.push(probeItemError(record.item, 'line-not-found-after-adjust'));
      continue;
    }
    record.lineId = line.id;
    const unitPrice = Number(line.salePrice);
    if (!Number.isFinite(unitPrice)) {
      record.failed = true;
      result.errors.push(probeItemError(record.item, 'price-not-measured'));
      continue;
    }
    result.prices.set(record.item.key, unitPrice);
    result.measured++;
  }
  result.cartAmount = current.cartAmount;
  result.adjustment = current.discountAmount;
}

// Cleanup is best effort per line: a failed delete must not strand every later
// probe line in the customer's cart.
async function restoreBulkProbe(state) {
  // Nothing was added or re-quantified: the customer's cart is already exactly
  // as the probe found it, so there is nothing to wipe or restore.
  if (!state.touched) return;

  // The customer's cart is simple enough to recreate. Wipe the probe lines and
  // the customer lines together, then restore the snapshot in one request. The
  // snapshot is written before the wipe and kept if the read-back differs.
  if (state.restoreLines && state.restoreLines.length) {
    saveCartRecovery(state.restoreLines);
    await deleteCart(state.cartId);
    const created = await createCartWithLines(state.restoreLines);
    const restored = created && cartLines(created).length ? created : await readCart();
    const wanted = state.restoreLines.map(cartLineIdentity).sort();
    const got = cartLines(restored).map(cartLineIdentity).sort();
    if (JSON.stringify(wanted) !== JSON.stringify(got)) {
      throw new Error(
        'cart restore mismatch; the snapshot is kept at localStorage key ' + CART_RECOVERY_KEY
      );
    }
    clearCartRecovery();
    try {
      await adjustCart(restored.id);
    } catch (err) {
      throw new Error('cart reprice failed: ' + (err && err.message ? err.message : String(err)));
    }
    return;
  }

  const current = await readCart();
  if (!current) throw new Error('cart disappeared');

  // If the probe started with no customer lines and every line in the cart now
  // belongs to the probe, deleting the cart restores the starting state in one
  // request. Removing 70 lines one at a time is what triggers the storefront's
  // Cloudflare rate limit and can leave a decode unable to clean up after itself.
  const currentLines = cartLines(current);
  const isProbeLine = line =>
    state.records.some(
      record =>
        (record.lineId != null && String(record.lineId) === String(line.id)) ||
        (record.item &&
          record.item.sku &&
          normalizeSku(line.sku) === normalizeSku(record.item.sku)) ||
        (record.item && String(line.productId) === String(record.item.productId))
    );
  if (
    (state.primed || state.before.length === 0) &&
    currentLines.length &&
    currentLines.every(isProbeLine)
  ) {
    await deleteCart(state.cartId);
    return;
  }

  const handled = new Set();
  const failures = [];
  for (const record of state.records) {
    const line =
      cartLineById(current, record.lineId) ||
      findCartLine(current, record.item.sku, record.item.productId);
    if (!line || handled.has(String(line.id))) continue;
    handled.add(String(line.id));

    try {
      if (record.customerQuantity !== null) {
        if (Number(line.quantity) !== record.customerQuantity) {
          await updateLine(
            state.cartId,
            line.id,
            record.customerQuantity,
            line.productId,
            line.variantId
          );
        }
        continue;
      }

      const baseline = state.beforeQuantities.get(String(line.id));
      if (baseline !== undefined && !state.primed) {
        // An add merged into a line the customer already had even though the
        // snapshot did not match it. Restore the quantity; never delete.
        if (Number(line.quantity) !== baseline) {
          await updateLine(state.cartId, line.id, baseline, line.productId, line.variantId);
        }
        continue;
      }

      await removeLine(state.cartId, line.id);
    } catch (err) {
      const label = record.item.sku || record.item.productId;
      failures.push(label + ': ' + (err && err.message ? err.message : err));
    }
  }

  // Repricing after the probe is not cosmetic: the customer's own lines were
  // adjusted at the probe quantity, so they keep the probe tier until the deal
  // service runs again with their real quantities back.
  try {
    if (!state.primed && state.before.length > 0) await adjustCart(state.cartId);
  } catch (err) {
    failures.push('reprice: ' + (err && err.message ? err.message : err));
  }

  if (failures.length) throw new Error(failures.join('; '));
}

function probeCartPrices(request) {
  return serializedCartRun(() => probeCartPricesUnlocked(request));
}

// Panel-facing shape. The probe keeps a Map internally because that is what a
// SKU lookup wants; the panel gets a plain object keyed by normalizeSku(sku).
// `ok` means at least one price was measured: a batch with one refused row still
// carries every price it did measure. `error` is set only when nothing was
// measured; the counts and `errors` list carry the partial detail.
async function decodeCartPrices(requests) {
  const result = await probeCartPrices(requests);
  const prices = {};
  for (const [sku, unitPrice] of result.prices) prices[sku] = unitPrice;
  const error =
    result.measured > 0 ? null : result.errors.length ? result.errors[0].error : 'no-items';
  const cleanupFailure = result.errors.find(entry => /cart-restore-failed/.test(entry.error));
  return {
    ok: result.measured > 0 && !cleanupFailure,
    error: cleanupFailure ? cleanupFailure.error : error,
    prices,
    requested: result.requested,
    measured: result.measured,
    failed: result.failed,
    errors: result.errors,
    bulkAdds: result.bulkAdds,
    singleAdds: result.singleAdds,
    bulkErrors: result.bulkErrors,
    skipped: result.skipped,
    cartLimit: CART_ITEM_LIMIT,
    cartAmount: result.cartAmount,
    adjustment: result.adjustment,
  };
}

async function probeCartPricesUnlocked(request) {
  const normalized = normalizeProbeItems(
    Array.isArray(request) ? request : request && request.items
  );
  const result = {
    ok: false,
    prices: new Map(),
    requested: normalized.requested,
    measured: 0,
    failed: 0,
    errors: normalized.errors.slice(),
    bulkAdds: 0,
    singleAdds: 0,
    bulkErrors: [],
    skipped: 0,
    cartAmount: null,
    adjustment: null,
  };
  const state = {
    cartId: null,
    primed: false,
    before: [],
    restoreLines: null,
    touched: false,
    beforeQuantities: new Map(),
    records: [],
  };

  try {
    await runBulkProbe(normalized, state, result);
  } catch (err) {
    result.errors.push({
      sku: '',
      productId: null,
      error: 'bulk-probe-failed: ' + (err && err.message ? err.message : err),
    });
  } finally {
    if (state.cartId) {
      try {
        await restoreBulkProbe(state);
      } catch (err) {
        result.errors.push({
          sku: '',
          productId: null,
          error: 'cart-restore-failed: ' + (err && err.message ? err.message : err),
        });
      }
    }
    result.failed = Math.max(0, result.requested - result.measured);
    result.ok = result.requested > 0 && result.failed === 0 && result.errors.length === 0;
  }

  return result;
}
