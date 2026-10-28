// Decodes listing items into their real cart prices.
//
// Runs inside the CigarPage sale page via `bladebro act eval`. The caller
// replaces __INDEXES__ (a JSON array of button indexes) and __PACE_MS__.
//
// For each item: add it to the cart through the site's own AJAX endpoint, read
// the cart page's totals (Grand Total / Subtotal / Discount), then remove the
// line so the next item is measured alone. Returns {items, errors, total}.
(async function (indexes, paceMs) {
  var xhr = function (method, url, body) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open(method, url, true);
      x.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      if (body) {
        x.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8');
        x.setRequestHeader('Accept', 'application/json, text/javascript, */*; q=0.01');
      }
      x.onload = function () { resolve(x); };
      x.onerror = function () { reject(new Error('xhr failed: ' + method + ' ' + url)); };
      x.send(body || null);
    });
  };
  var sleep = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
  var clean = function (value) { return String(value || '').replace(/\s+/g, ' ').trim(); };
  var money = function (value) {
    var match = String(value || '').replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    return match ? parseFloat(match[0]) : NaN;
  };
  var parseCart = function (html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var lines = Array.from(doc.querySelectorAll('#shopping-cart-table tbody tr')).map(function (tr) {
      var remove = tr.querySelector('.btn-remove');
      return {
        name: clean((tr.querySelector('.cart-product-name') || {}).textContent),
        sku: remove ? remove.getAttribute('data-productsku') : null,
        price: clean((tr.querySelector('.cart-price .price') || {}).textContent),
        removeHref: remove ? remove.getAttribute('href') : null,
      };
    });
    var totals = {};
    Array.from(doc.querySelectorAll('#shopping-cart-totals-table tr')).forEach(function (tr) {
      var tds = tr.querySelectorAll('td');
      if (tds.length >= 2) totals[clean(tds[0].textContent)] = clean(tds[1].textContent);
    });
    return { lines: lines, totals: totals };
  };
  var readCart = function () {
    return xhr('GET', '/checkout/cart/?_=' + Date.now()).then(function (res) { return parseCart(res.responseText); });
  };
  var clearCart = async function () {
    var state = await readCart();
    var guard = 0;
    while (state.lines.length > 0 && state.lines[0].removeHref && guard < 25) {
      await xhr('GET', state.lines[0].removeHref);
      guard++;
      state = await readCart();
    }
    return state.lines.length;
  };

  var buttons = Array.from(document.querySelectorAll('button.addToCart'));
  var formKeyEl = document.querySelector('input[name="form_key"]');
  var formKey = formKeyEl ? formKeyEl.value : null;
  var out = { items: [], errors: [], total: buttons.length, targeted: indexes.length };
  if (!formKey) {
    out.errors.push('no form_key input on the page');
    return out;
  }

  for (var q = 0; q < indexes.length; q++) {
    var i = indexes[q];
    var btn = buttons[i];
    if (!btn) {
      out.errors.push('index ' + i + ' no longer exists on the page');
      continue;
    }
    var row = btn.closest('tr');
    var nameEl = row ? row.querySelector('.cigar-alt-name') : null;
    var pack = '';
    if (row) {
      var attrRows = row.querySelectorAll('.cigar-attr-row');
      for (var k = 0; k < attrRows.length; k++) {
        var label = attrRows[k].querySelector('.cigar-attr-label');
        if (label && clean(label.textContent) === 'Pack') {
          var valueEl = attrRows[k].querySelector('.cigar-attr-value');
          if (valueEl) pack = clean(valueEl.textContent);
        }
      }
    }
    var sku = btn.getAttribute('data-productsku');
    var item = {
      index: i,
      name: clean(nameEl ? nameEl.textContent : ''),
      pack: pack,
      sku: sku,
      pagePrice: parseFloat(btn.getAttribute('data-productprice')),
    };

    try {
      var addRes = await xhr('POST', '/coreoverrides/checkout_cart/add/add',
        'form_key=' + encodeURIComponent(formKey) +
        '&product=' + encodeURIComponent(btn.getAttribute('data-productid')) +
        '&related_product=&qty=1&isAjax=1');
      var addOk = false;
      try { addOk = JSON.parse(addRes.responseText).status === 'SUCCESS'; } catch (e) {}
      if (!addOk) {
        item.error = 'add rejected (HTTP ' + addRes.status + '): ' + clean(addRes.responseText).slice(0, 100);
        out.errors.push(item.error);
        out.items.push(item);
        await sleep(paceMs);
        continue;
      }

      var cart = await readCart();
      if (cart.lines.length === 0) {
        // Rare race: the add response can land before the quote reflects the
        // new line. Give it a moment, then re-read once.
        await sleep(1200);
        cart = await readCart();
      }
      if (cart.lines.length !== 1 || (cart.lines[0].sku && cart.lines[0].sku !== sku)) {
        item.error = 'cart held ' + cart.lines.length + ' line(s) after adding ' + sku;
        out.errors.push(item.error);
        item.cleanupLines = await clearCart();
        out.items.push(item);
        await sleep(paceMs);
        continue;
      }

      var grandTotal = money(cart.totals['Grand Total']);
      var subtotalKey = Object.keys(cart.totals).filter(function (key) { return key.indexOf('Subtotal') === 0; })[0];
      var discountKey = Object.keys(cart.totals).filter(function (key) { return key.indexOf('Discount') === 0; })[0];
      var subtotal = subtotalKey ? money(cart.totals[subtotalKey]) : NaN;
      item.cartPrice = grandTotal;
      item.subtotal = subtotal;
      item.discountAmount = discountKey ? Math.abs(money(cart.totals[discountKey])) : 0;
      item.discount = subtotal > 0 ? Math.round((1 - grandTotal / subtotal) * 1000) / 10 : 0;
      item.coupon = discountKey ? (discountKey.match(/\(([^)]+)(?: code)?/) || [null, null])[1] : null;
      item.cartName = cart.lines[0].name;

      var removeRes = await xhr('GET', cart.lines[0].removeHref);
      var after = parseCart(removeRes.responseText);
      if (after.lines.length !== 0) {
        item.cleanupLines = await clearCart();
        out.errors.push('cart not empty after removing ' + sku);
      }
      out.items.push(item);
    } catch (error) {
      item.error = String((error && error.message) || error);
      out.errors.push(item.error);
      out.items.push(item);
    }
    await sleep(paceMs);
  }

  return out;
})(__INDEXES__, __PACE_MS__)
