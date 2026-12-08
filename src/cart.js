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

// One request for every line the bulk probe needs. The storefront accepts a
// lineItems array, so a page's worth of measurements costs one write instead of
// one per row.
async function addLines(cartId, lines) {
  const response = await fetch(CART_API + '/carts/' + encodeURIComponent(cartId) + '/items', {
    method: 'POST',
    headers: cartHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ lineItems: lines }),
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

// Empty the session cart through the same Storefront API the probes use. The
// operation is serialized with probes so a decode cannot restore a line after
// the customer has deliberately removed it.
async function emptyCart() {
  return serializedCartRun(async () => {
    const cart = await readCart();
    if (!cart || !cart.id) return { ok: true, removed: 0, error: null };
    const lines = cartLines(cart);
    const errors = [];
    let removed = 0;
    for (const line of lines) {
      if (!line || line.id == null) continue;
      try {
        await removeLine(cart.id, line.id);
        removed++;
      } catch (err) {
        errors.push(
          (line.sku || line.productId || line.id) + ': ' + (err && err.message ? err.message : err)
        );
      }
    }
    if (removed) {
      try {
        await adjustCart(cart.id);
      } catch (err) {
        errors.push('reprice: ' + (err && err.message ? err.message : err));
      }
    }
    return {
      ok: errors.length === 0,
      removed,
      error: errors.length ? errors.join('; ') : null,
    };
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
// live for both adds and deletes), so chunks and cleanup stay sequential. Live
// tests accepted both a 50-item and a 100-item bulk add with HTTP 200 in about a
// second each; 50 halves the request count of a 20 chunk while keeping a
// rejected chunk's per-item fallback bounded.
const BULK_ADD_CHUNK_SIZE = 50;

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

  if (pending.length) {
    for (const record of pending) record.addAttempted = true;
    for (let offset = 0; offset < pending.length; offset += BULK_ADD_CHUNK_SIZE) {
      const chunk = pending.slice(offset, offset + BULK_ADD_CHUNK_SIZE);
      result.bulkAdds++;
      try {
        const addedCart = await addLines(
          state.cartId,
          chunk.map(record => bulkLineFor(record.item))
        );
        if (addedCart && cartLines(addedCart).length) current = addedCart;
      } catch (bulkError) {
        // Keep the real batch failure visible. One bad row rejects its chunk;
        // only this chunk falls back to sequential single adds.
        result.bulkErrors.push({
          size: chunk.length,
          error: bulkError && bulkError.message ? bulkError.message : String(bulkError),
        });
        for (const record of chunk) {
          try {
            const addedCart = await addLine(state.cartId, bulkLineFor(record.item));
            result.singleAdds++;
            if (addedCart && cartLines(addedCart).length) current = addedCart;
          } catch (err) {
            record.failed = true;
            result.errors.push(
              probeItemError(record.item, err && err.message ? err.message : String(err))
            );
          }
        }
      }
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
  const current = await readCart();
  if (!current) throw new Error('cart disappeared');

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
    cartAmount: null,
    adjustment: null,
  };
  const state = {
    cartId: null,
    primed: false,
    before: [],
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
