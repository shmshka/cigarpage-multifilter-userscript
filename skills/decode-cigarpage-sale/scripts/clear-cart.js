// Clears every line in the CIGARPAGE cart using the site's own delete links.
// Run inside the page with `bladebro act eval`. Returns {removed, lines}.
(async function () {
  var xhr = function (method, url) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open(method, url, true);
      x.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      x.onload = function () { resolve(x); };
      x.onerror = function () { reject(new Error('xhr failed: ' + method + ' ' + url)); };
      x.send();
    });
  };
  var cartState = function (html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var remove = doc.querySelector('#shopping-cart-table .btn-remove');
    var lines = doc.querySelectorAll('#shopping-cart-table tbody tr').length;
    return { lines: lines, removeHref: remove ? remove.getAttribute('href') : null };
  };
  var state = cartState((await xhr('GET', '/checkout/cart/?_=' + Date.now())).responseText);
  var removed = 0;
  while (state.removeHref && removed < 50) {
    await xhr('GET', state.removeHref);
    removed++;
    state = cartState((await xhr('GET', '/checkout/cart/?_=' + Date.now())).responseText);
  }
  return { removed: removed, lines: state.lines };
})()
