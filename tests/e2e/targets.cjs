// Choosing which live sale page a suite runs against.
//
// Sale pages rotate daily. A hardcoded slug becomes a 404 within days and then
// reads as a product failure, which is the single most expensive kind of false
// signal this repo has produced: three verification rounds were spent describing
// "fixes" for pages that had simply retired.
//
// Discovery has to be validated, not just present. The feed proves membership, not
// testability: it also lists groups with four products, easter-egg pages, and
// groups that advertise more products than the storefront renders. So a candidate
// must satisfy the layout the suite needs, a size floor, and a runtime check that
// the page actually renders the selector the suite asserts on.
'use strict';

const FEED = 'https://deals.brandshopper.com/pub/deals/2-1';

// The feed's layout strings are file names ("deal-list.html", "deal-grid.html").
// Matching the suffix rather than a substring keeps "grid" from also matching a
// future "grid-compact" layout the suite has never seen.
function layoutOf(group) {
  return String((group && group.layout) || '')
    .replace(/\.html$/i, '')
    .toLowerCase();
}

function productCount(group) {
  return Array.isArray(group && group.products) ? group.products.length : 0;
}

// Why a group is not a valid target, or '' when it is.
function rejectReason(group, want) {
  if (!group || !group.groupName) return 'no group name';
  if (layoutOf(group) !== want.layout) return 'layout ' + layoutOf(group);
  // An easter egg is deliberately not a normal sale page: its markup and copy are
  // allowed to differ, so a failure there would not describe the code the suite
  // is testing.
  if (group.isEasterEgg === true) return 'easter egg';
  if (group.isMarketingDeal === true) return 'marketing deal';
  // The feed nests the deal under `deal`: status, start and end all live there.
  // Reading `group.status` returned undefined for every group and rejected the
  // whole feed, which is how a status filter can disable discovery entirely.
  const status = group.deal && group.deal.status;
  if (want.status && String(status || '') !== want.status) return 'status ' + status;
  const count = productCount(group);
  if (want.minProducts && count < want.minProducts) return count + ' products';
  return '';
}

// Read the feed from inside the browser: it is CORS-open to the storefront origin
// but returns 403 to server-side fetchers, so the read has to happen in the page.
async function readFeed(client) {
  const raw = await client.evalJS(`(async function(){
    var r = await fetch(${JSON.stringify(FEED)}, {headers: {Accept: 'application/json'}});
    if (!r.ok) return JSON.stringify({ok: false, status: r.status});
    var j = await r.json();
    if (!j || !Array.isArray(j.data)) return JSON.stringify({ok: false, status: r.status, shape: 'no data array'});
    return JSON.stringify({ok: true, groups: j.data});
  })()`);
  const parsed = typeof raw === 'string' ? safeParse(raw) : raw;
  if (!parsed || parsed.ok !== true) {
    throw new Error('deals feed unavailable: ' + JSON.stringify(parsed));
  }
  return { groups: parsed.groups };
}

function safeParse(raw) {
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

// The page a test is pointed at, or an error naming why discovery failed.
//
// `want`:
//   layout       'deal-list' | 'deal-grid' | 'category'
//   minProducts  feed product count floor
//   status       required feed status, default 'Active'
//   url          a pinned URL to try first (override or stable page)
//   required     a selector the page must render
//   label        what the failure message should call this target
async function pickTarget(client, want) {
  const spec = Object.assign({ status: 'Active' }, want || {});

  // An explicit override wins, so a failure can be reproduced against exactly the
  // page that produced it. The environment variable is the escape hatch a triage
  // session needs, not a second source of truth.
  const override = process.env.CP_TARGET_OVERRIDE;
  const candidates = [];
  // A pinned URL is one candidate, not the whole list: discovery still runs so a
  // pinned page that has retired can fall through to a live one instead of
  // failing the section.
  if (spec.url) candidates.push({ groupName: '(pinned)', url: spec.url, pinned: true });

  let feedError = null;
  try {
    const feed = await readFeed(client);
    const usable = feed.groups
      .filter(group => !rejectReason(group, spec))
      .sort((a, b) => productCount(b) - productCount(a));
    for (const group of usable) {
      candidates.push({ groupName: group.groupName, group, url: pageUrl(group.groupName) });
    }
  } catch (err) {
    feedError = err && err.message ? err.message : String(err);
  }

  if (override) {
    const group = candidates.find(entry => entry.groupName === override);
    candidates.unshift({ groupName: override, group, url: pageUrl(override), overridden: true });
  }

  const rejected = [];
  for (const candidate of candidates) {
    const check = await validatePage(client, candidate.url, spec.required);
    if (check.ok) {
      candidate.rendered = check.count;
      console.log(
        '  target: ' +
          candidate.url +
          (candidate.group ? '  (' + productCount(candidate.group) + ' advertised)' : '') +
          (candidate.pinned ? '  [pinned]' : '') +
          (candidate.overridden ? '  [override]' : '') +
          '  rendered ' +
          check.count
      );
      return candidate;
    }
    rejected.push(candidate.url + ': ' + check.reason);
  }

  const detail = [
    spec.label ? spec.label + ': ' : '',
    'no usable ' + (spec.layout || 'page') + ' target',
    feedError ? '(feed: ' + feedError + ')' : '',
    rejected.length ? 'rejected ' + rejected.slice(0, 4).join('; ') : '',
  ]
    .filter(Boolean)
    .join(' ');
  throw new Error(detail);
}

function pageUrl(groupName) {
  return 'https://www.cigarpage.com/' + groupName;
}

// Does this page render what the suite is about to assert on? A group in the feed
// can still 404, redirect to the home page, or render zero rows.
async function validatePage(client, url, selector) {
  await client.nav(url);
  await client.sleep(2500);

  const raw = await client.evalJS(`(function(){
    var sel = ${JSON.stringify(selector || 'main')};
    var title = document.title || '';
    var notFound = /not found|404/i.test(title) || /page not found/i.test(document.body ? document.body.textContent.slice(0, 400) : '');
    return JSON.stringify({
      url: location.href,
      title: title.slice(0, 80),
      notFound: notFound,
      count: document.querySelectorAll(sel).length
    });
  })()`);
  const result = typeof raw === 'string' ? safeParse(raw) : raw;
  if (!result) return { ok: false, reason: 'unreadable page state' };
  if (result.notFound) return { ok: false, reason: 'not found: ' + result.title };
  if (!selector) return { ok: true, count: 0 };
  if (!result.count) return { ok: false, reason: 'renders 0 ' + selector };
  return { ok: true, count: result.count };
}

module.exports = { FEED, readFeed, pickTarget, validatePage, layoutOf, productCount, rejectReason };
