// ==UserScript==
// @name         CigarPage Diagnostic Probe
// @namespace    cigarpage-diagnostic
// @version      2.0.0
// @description  One-shot diagnostic for "the filter panel did not appear". Logs a structured environment report; changes nothing on the page.
// @author       Shmshka
// @match        https://www.cigarpage.com/*
// @match        https://cigarpage.com/*
// @match        http://www.cigarpage.com/*
// @match        http://cigarpage.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const TAG = '[CP-DIAG]';
  const LATE_CHECK_MS = 3000;
  const OBSERVE_MS = 8000;
  const FINAL_CHECK_MS = 12000;
  let lastReport = '';

  // Unwrap helpers mirror the main script so the probe can tell exactly which
  // access path (if any) sees the product rows.
  function unwrapPageDoc() {
    try {
      if (typeof wrappedJSObject !== 'undefined' && wrappedJSObject && wrappedJSObject.document) return wrappedJSObject.document;
    } catch (_) {}
    try {
      if (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow.document) return unsafeWindow.document;
    } catch (_) {}
    return document;
  }

  // The three layouts the current site serves. A page with none of these has no
  // filters to show, which is a valid result and not a bug.
  function snapshot(doc) {
    const anyTable = doc.querySelectorAll('table');
    return {
      readyState: doc.readyState,
      contentType: doc.contentType || 'n/a',
      docElement: doc.documentElement ? doc.documentElement.tagName : 'NONE',
      elements: doc.querySelectorAll('*').length,
      anyTables: anyTable.length,
      dealListRows: doc.querySelectorAll('#grouped-list tr.deals-card').length,
      dealGridCards: doc.querySelectorAll('article.card[data-member-price-sku]').length,
      categoryCards: doc.querySelectorAll('article.card[data-product-id]').length,
      hasBrandAttr: doc.querySelectorAll('[data-product-brand]').length,
      hasCigarFields: doc.querySelectorAll('.product-custom-field').length,
      title: (doc.title || '').slice(0, 60),
      bodyChars: doc.body ? (doc.body.innerText || '').length : -1,
    };
  }

  function report(label) {
    const lines = [];
    const add = (k, v) => lines.push(k + '=' + v);

    add('phase', label);
    add('href', location.href);
    add('frame', window.top === window ? 'top' : 'IFRAME(subframes=' + window.length + ')');

    try {
      const gm = typeof GM_info !== 'undefined' ? GM_info : null;
      add('GM', gm ? gm.scriptHandler + ' ' + (gm.version || '?') : 'GM_info UNAVAILABLE');
    } catch (e) { add('GM', 'ERR:' + e.message); }

    // Sandbox/Xray indicators — the core discriminators.
    try { add('typeofWrappedJSObject', typeof wrappedJSObject); } catch (e) { add('typeofWrappedJSObject', 'ERR'); }
    try { add('typeofUnsafeWindow', typeof unsafeWindow); } catch (e) { add('typeofUnsafeWindow', 'ERR'); }
    let unwrappedDiffers = false;
    try { unwrappedDiffers = (typeof unsafeWindow !== 'undefined') && (unsafeWindow !== window); } catch (_) {}
    add('unsafeWindowDiffers', unwrappedDiffers);
    try { add('docHasWrappedJSObject', document.wrappedJSObject ? 'yes' : 'no'); } catch (_) { add('docHasWrappedJSObject', 'ERR'); }

    // CSP probe: can an inline <script> execute? If not, userscript injection
    // can silently fail to run even when the script manager reports success.
    try {
      const probe = document.createElement('script');
      probe.textContent = 'window.__cpDiagCsp = true;';
      document.head.appendChild(probe);
      add('inlineScriptExec', window.__cpDiagCsp === true ? 'OK' : 'BLOCKED (CSP)');
      probe.remove();
    } catch (e) { add('inlineScriptExec', 'ERR:' + e.message); }

    const direct = snapshot(document);
    add('DIRECT', JSON.stringify(direct));
    const pageDoc = unwrapPageDoc();
    if (pageDoc !== document) {
      add('UNWRAPPED', JSON.stringify(snapshot(pageDoc)));
    } else {
      add('UNWRAPPED', 'same as DIRECT');
    }

    const panel = document.getElementById('cp-filter-panel');
    add('filterPanelBuilt', panel ? 'yes' : 'no');

    // Fingerprint of the main filter script: it injects a stylesheet. Present
    // means the script executed far enough to run, even if no panel appeared.
    let mainStyles = 'no';
    try {
      mainStyles = Array.from(document.querySelectorAll('style'))
        .some(s => (s.textContent || '').indexOf('cp-filter-panel') !== -1) ? 'yes' : 'no';
    } catch (_) {}
    add('mainScriptStyles', mainStyles);

    let detected = 'none';
    if (direct.dealListRows > 0) detected = 'deal-list';
    else if (direct.dealGridCards > 0) detected = 'deal-grid';
    else if (direct.categoryCards > 0) detected = 'category';
    add('detectedLayout', detected);

    // Verdict heuristics — one line the reporter can paste back.
    let verdict;
    if (direct.anyTables === 0 && direct.elements < 50) {
      verdict = 'DOCUMENT-LOOKS-EMPTY (sandbox or wrong document)';
    } else if (detected !== 'none' && panel) {
      verdict = 'EVERYTHING-WORKS-HERE (layout=' + detected + ')';
    } else if (detected !== 'none' && !panel && mainStyles === 'yes') {
      verdict = 'MAIN-SCRIPT-RAN-BUT-BUILT-NO-PANEL (look for a "[CigarPage Filter]" log)';
    } else if (detected !== 'none' && !panel) {
      verdict = 'PRODUCT-ROWS-VISIBLE-BUT-SCRIPT-NOT-RUNNING (layout=' + detected + ')';
    } else if (direct.elements > 50) {
      verdict = 'NO-PRODUCT-ROWS (not a listing page, or rows not loaded yet)';
    } else {
      verdict = 'EMPTY-DOCUMENT (timing, hydration, or different doc than displayed)';
    }
    lines.push('VERDICT=' + verdict);

    lastReport = lines.join(' | ');
    console.log(TAG + ' ' + lastReport);
    return verdict;
  }

  // Small fixed overlay so the reporter can read the verdict without opening
  // devtools, and click-to-copy the full report line.
  function renderOverlay() {
    if (!lastReport) return;
    try {
      let host = document.getElementById('cp-diag-overlay');
      if (host) host.remove();
      host = document.createElement('div');
      host.id = 'cp-diag-overlay';
      host.style.cssText = [
        'position:fixed', 'right:12px', 'top:12px', 'z-index:2147483647',
        'max-width:360px', 'max-height:45vh', 'overflow:auto',
        'background:#1b1e24', 'color:#dfe5ee', 'font:11px/1.45 monospace',
        'padding:10px 12px', 'border-radius:8px', 'box-shadow:0 4px 14px rgba(0,0,0,.35)',
        'cursor:pointer', 'white-space:pre-wrap', 'word-break:break-all',
      ].join(';');
      host.textContent = lastReport;
      host.title = 'Click to copy full report';
      host.addEventListener('click', function () {
        try {
          navigator.clipboard.writeText(lastReport);
          host.textContent = 'COPIED — paste it back to the maintainer';
        } catch (_) {
          host.textContent = 'Copy failed — screenshot this box instead';
        }
      });
      (document.body || document.documentElement).appendChild(host);
    } catch (_) { /* overlay is best-effort; console report is the source of truth */ }
  }

  function start() {
    try { report('idle'); renderOverlay(); } catch (e) { console.error(TAG + ' report failed', e); }

    setTimeout(function () {
      try { report('late+' + LATE_CHECK_MS + 'ms'); renderOverlay(); } catch (e) { console.error(TAG + ' late report failed', e); }
    }, LATE_CHECK_MS);

    setTimeout(function () {
      try { report('final+' + FINAL_CHECK_MS + 'ms'); renderOverlay(); } catch (e) { console.error(TAG + ' final report failed', e); }
    }, FINAL_CHECK_MS);

    // Mutation watch — proves whether rows EVER appear in this document, which
    // is the difference between "wrong page" and "too slow".
    try {
      const started = Date.now();
      let lastCount = -1;
      const observer = new MutationObserver(function () {
        const count = document.querySelectorAll('tr.deals-card, article.card').length;
        if (count !== lastCount) {
          lastCount = count;
          console.log(TAG + ' mutation: productNodes=' + count + ' at+' + (Date.now() - started) + 'ms');
        }
      });
      observer.observe(document.documentElement || document, { childList: true, subtree: true });
      setTimeout(function () {
        observer.disconnect();
        console.log(TAG + ' observation ended (' + OBSERVE_MS + 'ms)');
        try { report('final+' + OBSERVE_MS + 'ms'); renderOverlay(); } catch (e) { console.error(TAG + ' final report failed', e); }
      }, OBSERVE_MS);
    } catch (e) { console.error(TAG + ' observer failed', e); }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
