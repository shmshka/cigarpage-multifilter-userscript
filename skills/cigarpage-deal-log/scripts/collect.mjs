#!/usr/bin/env node
// Daily (agent-run) collector for CigarPage sale pages and the visible Algolia
// catalog. See SKILL.md for the manual workflow and completion checklist.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';

import { BladebroClient } from './lib/bladebro.mjs';
import {
  openDb, startRun, finishRun, upsertSource, setSourceActive, insertSourceRun, finishSourceRun,
  upsertBatch, upsertProduct, upsertSaleItem, insertProbe, insertTierRule,
  insertCatalogRun, finishCatalogRun, upsertCatalogItem, insertCartAction,
  upsertEmailMessage, upsertEmailLink, linkEmailMessage, setEmailLink,
  setSourceProbePolicy, setSourceDeal, latestCompleteSourceRunAt,
} from './lib/db.mjs';
import { discoverSources } from './lib/discover.mjs';
import { parseMbox, resolveEmailLink, classifyEmailLink } from './lib/emails.mjs';
import { normalizeSaleRow, normalizeCatalogHit, parseStatedTier } from './lib/parsers.mjs';
import { toCents, money, normalizeUrl } from './lib/util.mjs';
import {
  PARSE_ROWS_SOURCE, PAGE_INFO_SOURCE, LOAD_BATCH_SOURCE, LIST_LINKS_SOURCE,
  CART_READ_SOURCE, CART_CLEAR_SOURCE, CART_ADD_SOURCE, FORM_KEY_SOURCE,
  ALGOLIA_SOURCE, PROBE_BATCH_SOURCE,
} from './lib/page-scripts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(HERE, '..');
const DEFAULT_DB = path.join(SKILL_ROOT, '.data', 'cigarpage.sqlite');
const DEFAULT_CONFIG = path.join(SKILL_ROOT, 'sources.json');
const DEFAULT_EMAILS = path.resolve(SKILL_ROOT, '..', '..', 'cigarpage-emails');
const VERSION = '1.1.0';

function parseArgs(argv) {
  const opts = {
    urls: [], discover: false, mode: null, emails: DEFAULT_EMAILS,
    db: DEFAULT_DB, config: DEFAULT_CONFIG,
    probe: 'auto', tier: 'stated', algolia: true, limit: 0, maxSources: 0,
    pace: 350, sample: 2, refreshDays: 7, json: false, keepRaw: false, quiet: false, clearCart: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const name = token.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = argv[i + 1];
    switch (name) {
      case 'url':
      case 'urls': {
        if (!next || next.startsWith('--')) throw new Error(`Missing value for ${token}`);
        opts.urls.push(...next.split(',').map(s => s.trim()).filter(Boolean));
        i++;
        break;
      }
      case 'db':
      case 'config':
      case 'emails':
      case 'mode':
      case 'probe':
      case 'tier':
      case 'limit':
      case 'maxSources':
      case 'pace':
      case 'sample':
      case 'refreshDays': {
        if (!next || next.startsWith('--')) throw new Error(`Missing value for ${token}`);
        opts[name] = ['limit', 'maxSources', 'pace', 'sample', 'refreshDays'].includes(name) ? Number(next) : next;
        i++;
        break;
      }
      case 'discover': opts.discover = true; break;
      case 'noAlgolia': opts.algolia = false; break;
      case 'noProbe': opts.probe = 'none'; break;
      case 'json': opts.json = true; break;
      case 'keepRaw': opts.keepRaw = true; break;
      case 'quiet': opts.quiet = true; break;
      case 'clearCart': opts.clearCart = true; break;
      default: throw new Error(`Unknown option ${token}`);
    }
  }
  if (opts.mode) opts.mode = opts.mode.toUpperCase();
  if (!opts.mode) {
    if (opts.urls.length && opts.discover) {
      throw new Error('Choose one source mode: A (hubs), B (emails), or C (links). Do not pass --urls with --discover.');
    }
    if (opts.urls.length) opts.mode = 'C';
    else if (opts.discover) opts.mode = 'A';
    else {
      throw new Error('Choose a source mode: A = crawl CigarPage hubs, B = email sale links, C = specific links (pass --urls).');
    }
  }
  if (!['A', 'B', 'C'].includes(opts.mode)) throw new Error('--mode must be A, B, or C');
  if (opts.mode === 'A') {
    opts.discover = true;
    opts.urls = [];
  } else if (opts.mode === 'B') {
    opts.discover = false;
    opts.urls = [];
  } else {
    opts.discover = false;
    if (!opts.urls.length) throw new Error('Mode C requires --urls <sale-url,...>');
  }
  if (!['auto', 'all', 'none'].includes(opts.probe)) throw new Error('--probe must be auto, all, or none');
  if (opts.tier === 'classify') opts.tier = 'stated';
  if (!['stated', 'none'].includes(opts.tier)) throw new Error('--tier must be stated or none');
  if (!Number.isInteger(opts.sample) || opts.sample < 1) throw new Error('--sample must be a positive integer');
  if (!Number.isFinite(opts.refreshDays) || opts.refreshDays < 0) throw new Error('--refresh-days must be zero or a positive number');
  opts.db = path.resolve(opts.db);
  opts.config = path.resolve(opts.config);
  opts.emails = path.resolve(opts.emails);
  return opts;
}

const log = (opts, ...args) => { if (!opts.quiet) console.error(...args); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function pageState(client) {
  return client.evalJS(`({
    title: document.title,
    url: location.href,
    challenge: /just a moment|attention required|verify you are human|checking your browser/i.test(document.body ? document.body.innerText : ''),
    hasFormKey: !!document.querySelector('input[name="form_key"]'),
    hasAlgolia: !!window.algoliaBundle
  })`);
}

async function installPageGlobals(client) {
  await client.evalJS(`window.__parseDealRows = ${PARSE_ROWS_SOURCE}; window.__cartRead = ${CART_READ_SOURCE}; window.__cartAdd = ${CART_ADD_SOURCE}; window.__cartClear = ${CART_CLEAR_SOURCE}; true`);
}

async function readBatchRows(client, count) {
  const rows = [];
  for (let i = 0; i < count; i += 40) {
    const chunk = await client.evalJS(`window.__dealBatch.rows.slice(${i}, ${Math.min(count, i + 40)})`);
    if (!Array.isArray(chunk)) throw new Error('deal row chunk was not an array');
    rows.push(...chunk);
  }
  return rows;
}

async function discoverEmailSources(client, db, opts) {
  if (!existsSync(opts.emails)) throw new Error(`email mbox not found: ${opts.emails}`);
  const messages = parseMbox(opts.emails);
  let messageLinks = 0;
  for (const message of messages) {
    upsertEmailMessage(db, {
      messageKey: message.messageKey, subject: message.subject, sender: message.sender,
      sentAt: message.sentAt, linkCount: message.links.length, rawHash: message.rawHash,
    });
    for (const link of message.links) {
      upsertEmailLink(db, link.url);
      linkEmailMessage(db, message.messageKey, link.url);
      messageLinks++;
    }
  }

  const pending = db.prepare(
    `SELECT raw_url FROM email_links WHERE status IN ('pending', 'error') ORDER BY id`
  ).all();
  const byFinal = new Map();
  const emailErrors = [];
  for (const row of pending) {
    const rawUrl = row.raw_url;
    const link = classifyEmailLink(rawUrl);
    if (!link) {
      setEmailLink(db, rawUrl, { status: 'skipped', reason: 'unsupported email link' });
      continue;
    }
    const resolved = await resolveEmailLink(link);
    if (resolved.error) {
      setEmailLink(db, rawUrl, { status: 'error', reason: resolved.error });
      emailErrors.push({ rawUrl, reason: resolved.error });
      continue;
    }
    if (!resolved.finalUrl || resolved.candidate === false) {
      setEmailLink(db, rawUrl, {
        status: 'skipped', resolvedUrl: resolved.finalUrl || null,
        httpStatus: resolved.httpStatus, reason: 'not a CigarPage sale URL',
      });
      continue;
    }
    const finalUrl = normalizeUrl(resolved.finalUrl);
    if (!byFinal.has(finalUrl)) byFinal.set(finalUrl, []);
    byFinal.get(finalUrl).push(rawUrl);
    setEmailLink(db, rawUrl, {
      status: 'pending', resolvedUrl: finalUrl, httpStatus: resolved.httpStatus,
    });
  }

  const finalUrls = [...byFinal.keys()];
  const discovery = finalUrls.length
    ? await discoverSources(client, { explicitUrls: finalUrls, hubs: [] })
    : { sources: [], rejected: [], hubErrors: [], discoveryErrors: [], boundaries: {} };

  const sourceByUrl = new Map();
  for (const source of discovery.sources) {
    const sourceId = upsertSource(db, {
      url: source.url, title: source.title, discoveredFrom: 'email', active: 1,
    });
    source.sourceId = sourceId;
    sourceByUrl.set(normalizeUrl(source.url), source);
  }
  const rejectedByUrl = new Map(discovery.rejected.map(row => [normalizeUrl(row.url), row]));
  const statusCounts = {};
  for (const [finalUrl, rawUrls] of byFinal) {
    const source = sourceByUrl.get(finalUrl);
    if (source) {
      for (const rawUrl of rawUrls) {
        setEmailLink(db, rawUrl, {
          status: 'accepted', resolvedUrl: finalUrl, sourceId: source.sourceId,
          httpStatus: 200, reason: null,
        });
      }
      statusCounts.accepted = (statusCounts.accepted || 0) + rawUrls.length;
      continue;
    }
    const rejected = rejectedByUrl.get(finalUrl) || {
      reason: 'not accepted by sale-page discovery',
    };
    const status = rejected.status === 404 ? '404'
      : (rejected.status === 403 || rejected.status === 429 || (rejected.status >= 500)) ? 'error'
        : 'rejected';
    for (const rawUrl of rawUrls) {
      setEmailLink(db, rawUrl, {
        status, resolvedUrl: finalUrl, httpStatus: rejected.status ?? null,
        reason: rejected.reason || `HTTP ${rejected.status || 'unknown'}`,
      });
    }
    if (status === 'error') {
      emailErrors.push({ rawUrl: rawUrls.join(', '), resolvedUrl: finalUrl, reason: rejected.reason });
    }
    statusCounts[status] = (statusCounts[status] || 0) + rawUrls.length;
  }

  const existing = db.prepare(`
    SELECT el.raw_url, el.resolved_url, el.source_id, s.id AS sid, s.url, s.slug, s.title,
           sr.deal_group_id, sr.deal_code
    FROM email_links el
    JOIN sources s ON s.id = el.source_id
    LEFT JOIN source_runs sr ON sr.id = (
      SELECT MAX(sr2.id) FROM source_runs sr2 WHERE sr2.source_id = s.id
    )
    WHERE el.status = 'accepted' AND el.source_id IS NOT NULL
  `).all();
  const sources = [];
  const seenSources = new Set();
  for (const row of existing) {
    if (!row.deal_group_id || seenSources.has(row.sid)) continue;
    seenSources.add(row.sid);
    sources.push({
      url: row.url, requestedUrl: row.url, slug: row.slug, title: row.title,
      status: 200, dealGroupId: row.deal_group_id, dealCode: row.deal_code,
      discoveredFrom: 'email', sourceId: row.sid,
    });
  }
  for (const source of discovery.sources) {
    if (!source.sourceId || seenSources.has(source.sourceId)) continue;
    seenSources.add(source.sourceId);
    sources.push(source);
  }

  const statusRows = db.prepare('SELECT status, COUNT(*) n FROM email_links GROUP BY status').all();

  // A page logged within the refresh window is not re-collected just because a
  // later email links to it again. The prior complete snapshot stays the latest.
  const cutoff = opts.refreshDays > 0
    ? new Date(Date.now() - opts.refreshDays * 86400000).toISOString()
    : null;
  const freshSkipped = [];
  const dueSources = [];
  for (const source of sources) {
    const lastLoggedAt = cutoff ? latestCompleteSourceRunAt(db, source.sourceId) : null;
    if (lastLoggedAt && lastLoggedAt >= cutoff) {
      freshSkipped.push({ slug: source.slug, url: source.url, lastLoggedAt });
    } else {
      dueSources.push(source);
    }
  }

  const email = {
    file: opts.emails,
    messages: messages.length,
    messageLinks,
    uniqueLinks: db.prepare('SELECT COUNT(*) n FROM email_links').get().n,
    statuses: Object.fromEntries(statusRows.map(row => [row.status, row.n])),
    checkedNow: pending.length,
    acceptedSources: sources.length,
    freshSkipped: freshSkipped.length,
    collectedSources: dueSources.length,
    errors: emailErrors,
  };
  const discoveryErrors = [
    ...(discovery.discoveryErrors || []),
    ...emailErrors,
  ];
  return {
    sources: dueSources,
    freshSkipped,
    rejected: discovery.rejected,
    hubErrors: [],
    discoveryErrors,
    boundaries: {
      mode: 'B',
      emails: opts.emails,
      note: `Only CigarPage links found in the configured mbox are checked; accepted sources logged within the last ${opts.refreshDays} day(s) are skipped.`,
    },
    email,
  };
}

async function fetchSource(client, db, runId, source, opts) {
  let promoText = null;
  try {
    const info = await client.evalJS(`${PAGE_INFO_SOURCE}(${JSON.stringify(source.url)})`);
    if (info && info.promoText) promoText = info.promoText;
  } catch {
    // The promo header is metadata; an unreadable header must not fail the snapshot.
  }
  const sourceRunId = insertSourceRun(db, {
    runId, sourceId: source.sourceId, requestedUrl: source.requestedUrl, finalUrl: source.url,
    httpStatus: source.status ?? 200, title: source.title, dealGroupId: source.dealGroupId,
    dealCode: source.dealCode, promoText, layout: null,
  });

  let rows = [];
  let loadedSum = 0;
  let batches = 0;
  let eol = false;
  let firstHash = null;
  let error = null;
  let stats = { tables: 0, grids: 0, missingId: 0 };

  for (let counter = 0; counter < 100; counter++) {
    let summary = null;
    let attempts = 0;
    while (attempts < 4) {
      attempts++;
      try {
        summary = await client.evalJS(`${LOAD_BATCH_SOURCE}(${JSON.stringify({ dealGroupId: source.dealGroupId, counter })})`);
      } catch (err) {
        summary = { httpStatus: 0, status: 'EVAL_ERROR', rows: 0, eol: false, message: String(err && err.message || err) };
      }
      if (summary.status === 'HTML' || summary.httpStatus === 403 || summary.httpStatus === 429 || summary.status === 'EVAL_ERROR') {
        await sleep(1200 * attempts);
        continue;
      }
      break;
    }
    if (!summary) {
      error = `no loader response for counter ${counter}`;
      upsertBatch(db, sourceRunId, { counter, status: 'failed', attempts, error });
      break;
    }
    if (summary.status === 'NO_PARSER') {
      error = summary.message;
      upsertBatch(db, sourceRunId, { counter, status: 'failed', attempts, error });
      break;
    }
    if (summary.status === 'failed') {
      error = summary.message || 'loader failed';
      upsertBatch(db, sourceRunId, { counter, status: 'failed', attempts, error });
      break;
    }
    if (!summary.rows) {
      const cleanEnd = summary.eol && summary.status === 'items' &&
        !summary.htmlLen && !summary.loadedCount;
      if (cleanEnd) {
        eol = true;
      } else {
        error = summary.message ||
          `loader batch ${counter} parsed zero rows (html ${summary.htmlLen || 0} bytes, loaded ${summary.loadedCount || 0})`;
        upsertBatch(db, sourceRunId, { counter, status: 'failed', attempts, error });
      }
      break;
    }

    const batchRows = await readBatchRows(client, summary.rows);
    const hash = sha256(JSON.stringify(batchRows));
    if (counter === 0) firstHash = hash;
    if (summary.stats) {
      stats.tables += summary.stats.tables || 0;
      stats.grids += summary.stats.grids || 0;
      stats.missingId += summary.stats.missingId || 0;
    }
    upsertBatch(db, sourceRunId, {
      counter, status: 'ok', loadedCount: summary.loadedCount, rows: batchRows.length,
      sha256: hash, attempts,
    });
    rows.push(...batchRows);
    loadedSum += summary.loadedCount == null ? batchRows.length : summary.loadedCount;
    batches++;
    eol = Boolean(summary.eol);
    if (eol) break;
  }

  // The loader can skip a failed batch and still report eol. A re-read of the
  // first batch detects items inserted at the top while the scan was running.
  if (!error && eol && rows.length) {
    try {
      const check = await client.evalJS(`${LOAD_BATCH_SOURCE}(${JSON.stringify({ dealGroupId: source.dealGroupId, counter: 0 })})`);
      if (!check || check.status !== 'items' || !check.rows) {
        error = `source consistency re-read failed (${check && check.status || 'no response'})`;
      } else {
        const checkRows = await readBatchRows(client, check.rows);
        if (sha256(JSON.stringify(checkRows)) !== firstHash) error = 'source changed during fetch; retry this source';
      }
    } catch (err) {
      error = `source consistency check failed: ${String(err && err.message || err)}`;
    }
  }

  const byKey = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const id = Number(row.productId);
    const rowKey = Number.isFinite(id) && id > 0
      ? `id:${id}`
      : row.sku ? `sku:${row.sku}` : `pos:${i}`;
    if (!byKey.has(rowKey)) byKey.set(rowKey, { ...row, rowKey });
  }
  const uniqueRows = [...byKey.values()];
  const buttons = uniqueRows.filter(r => r.inStock).length;
  const soldOut = uniqueRows.length - buttons;
  const uniqueProducts = new Set(uniqueRows.filter(r => Number(r.productId) > 0).map(r => Number(r.productId))).size;
  const anonymous = uniqueRows.length - uniqueProducts;
  if (!error && rows.length === 0) error = 'source returned no rows';
  const complete = !error && eol && rows.length > 0 &&
    rows.length === loadedSum && rows.length === uniqueRows.length;

  for (let i = 0; i < uniqueRows.length; i++) {
    const row = uniqueRows[i];
    const normalized = normalizeSaleRow(row, i);
    if (normalized.productId) {
      upsertProduct(db, {
        productId: normalized.productId, sku: normalized.sku, name: normalized.name,
        url: null,
      });
    }
    upsertSaleItem(db, {
      sourceRunId, position: i, productId: normalized.productId, rowKey: row.rowKey,
      sku: normalized.sku, name: normalized.name, packLabel: normalized.packLabel,
      packCount: normalized.packCount, shape: normalized.shape, size: normalized.size,
      origin: normalized.origin, wrapper: normalized.wrapper, filler: normalized.filler,
      strength: normalized.strength, strengthScore: normalized.strengthScore,
      description: normalized.description, contents: normalized.contents,
      imageUrl: normalized.imageUrl, productUrl: normalized.productUrl,
      pagePriceCents: normalized.pagePriceCents, msrpCents: normalized.msrpCents,
      pricePerCigarCents: normalized.pricePerCigarCents, inStock: normalized.inStock,
      maxQty: normalized.maxQty, rawJson: opts.keepRaw ? normalized.rawJson : null,
    });
  }

  const layout = stats.tables && stats.grids ? 'mixed' : stats.grids ? 'grid' : stats.tables ? 'table' : 'unknown';
  finishSourceRun(db, sourceRunId, {
    finalUrl: source.url, httpStatus: source.status ?? 200, title: source.title, dealGroupId: source.dealGroupId,
    dealCode: source.dealCode, layout, eol, batches, rowsLoaded: loadedSum,
    rowsParsed: rows.length, buttons, soldOut, uniqueProducts, anonymous,
    complete, error,
  });
  setSourceActive(db, source.sourceId, 1);

  let statedTier = null;
  if (opts.tier !== 'none' && promoText) {
    statedTier = parseStatedTier(promoText);
    if (statedTier) {
      insertTierRule(db, {
        sourceRunId,
        minQty: statedTier.minQty,
        maxQty: null,
        unitPriceCents: statedTier.kind === 'fixed' ? statedTier.unitPriceCents : null,
        kind: statedTier.kind,
        evidence: {
          source: 'page', text: promoText, matched: statedTier.matched,
          percent: statedTier.percent ?? null,
        },
      });
      setSourceDeal(db, sourceRunId, {
        dealType: 'quantity-tier',
        rule: {
          kind: statedTier.kind, minQty: statedTier.minQty,
          unitPriceCents: statedTier.unitPriceCents, percent: statedTier.percent,
        },
        source: 'regex',
        evidence: { quote: statedTier.matched },
      });
    }
  }

  return {
    sourceRunId, sourceId: source.sourceId, url: source.url, slug: source.slug,
    dealGroupId: source.dealGroupId, complete, eol, batches, rows: rows.length,
    loaded: loadedSum, unique: uniqueRows.length, buttons, soldOut, uniqueProducts,
    anonymous, layout, error, promo: promoText, statedTier,
  };
}

async function algoliaQuery(client, { page = 0, hitsPerPage = 100, numericFilters = null } = {}) {
  const result = await client.evalJS(`${ALGOLIA_SOURCE}(${JSON.stringify({ page, hitsPerPage, numericFilters })})`);
  if (result && result.error) throw new Error(result.error);
  return result;
}

async function fetchPriceRange(client, min, max, depth = 0) {
  if (depth > 12) throw new Error(`Algolia partition too deep at ${min}-${max}`);
  const first = await algoliaQuery(client, {
    page: 0, hitsPerPage: 100,
    numericFilters: [`price.USD.default>=${min}`, `price.USD.default<${max}`],
  });
  if (!first.nbHits) return { hits: [], partitions: 0 };
  if (first.nbHits > 1000) {
    const mid = (min + max) / 2;
    const left = await fetchPriceRange(client, min, mid, depth + 1);
    const right = await fetchPriceRange(client, mid, max, depth + 1);
    return { hits: [...left.hits, ...right.hits], partitions: left.partitions + right.partitions };
  }
  const pages = Math.ceil(first.nbHits / 100);
  const hits = [...first.hits];
  for (let p = 1; p < pages; p++) {
    const result = await algoliaQuery(client, {
      page: p, hitsPerPage: 100,
      numericFilters: [`price.USD.default>=${min}`, `price.USD.default<${max}`],
    });
    hits.push(...result.hits);
  }
  if (hits.length !== first.nbHits) {
    throw new Error(`Algolia partition ${min}-${max}: expected ${first.nbHits} hits, got ${hits.length}`);
  }
  return { hits, partitions: 1 };
}

async function snapshotCatalog(client, db, runId, opts) {
  const started = new Date().toISOString();
  const catalogRunId = insertCatalogRun(db, { runId, indexName: 'LIVE_cp_products' });
  try {
    const total = await algoliaQuery(client, { hitsPerPage: 1 });
    const ranges = [[0, 1000], [1000, 10000], [10000, 1e6]];
    const allHits = [];
    let partitions = 0;
    for (const [min, max] of ranges) {
      const result = await fetchPriceRange(client, min, max);
      allHits.push(...result.hits);
      partitions += result.partitions;
    }
    const validId = value => {
      const id = Number(value);
      return Number.isInteger(id) && id > 0;
    };
    const detailRows = db.prepare(`
      SELECT product_id AS productId, shape, size, origin, wrapper, filler, strength,
             strength_score AS strengthScore, description, contents,
             image_url AS imageUrl, product_url AS productUrl
      FROM v_sale_items_latest
    `).all();
    const detailMap = new Map(detailRows.map(row => [row.productId, row]));
    const invalid = allHits.filter(hit =>
      !validId(hit.objectID) || !String(hit.name || '').trim());
    const unique = new Set(allHits.map(h => String(h.objectID)));
    const complete = invalid.length === 0 && allHits.length === total.nbHits && unique.size === allHits.length;
    for (const hit of allHits) {
      if (!validId(hit.objectID) || !String(hit.name || '').trim()) continue;
      const normalized = normalizeCatalogHit(hit);
      const detail = detailMap.get(normalized.productId);
      if (detail) {
        for (const field of ['shape', 'size', 'origin', 'wrapper', 'filler', 'strength',
          'strengthScore', 'description', 'contents', 'imageUrl', 'productUrl']) {
          if (normalized[field] == null) normalized[field] = detail[field];
        }
      }
      if (opts.keepRaw) normalized.rawJson = JSON.stringify(hit);
      if (normalized.productId) {
        upsertProduct(db, {
          productId: normalized.productId, sku: null, name: normalized.name,
          url: normalized.url,
        });
      }
      upsertCatalogItem(db, { catalogRunId, ...normalized });
    }
    db.prepare(`
      UPDATE sale_items SET
        image_url = COALESCE(image_url, (
          SELECT ci.image_url FROM catalog_items ci
          WHERE ci.catalog_run_id = ? AND ci.product_id = sale_items.product_id
            AND ci.image_url IS NOT NULL LIMIT 1
        )),
        product_url = COALESCE(product_url, (
          SELECT ci.product_url FROM catalog_items ci
          WHERE ci.catalog_run_id = ? AND ci.product_id = sale_items.product_id
            AND ci.product_url IS NOT NULL LIMIT 1
        ))
      WHERE product_id IS NOT NULL
    `).run(catalogRunId, catalogRunId);
    finishCatalogRun(db, catalogRunId, {
      nbHits: total.nbHits, partitions, hitsFetched: allHits.length,
      uniqueObjects: unique.size, complete,
      error: complete ? null : `expected ${total.nbHits} valid hits, got ${allHits.length} (${unique.size} unique, ${invalid.length} invalid)`,
    });
    return { catalogRunId, nbHits: total.nbHits, hits: allHits.length, unique: unique.size, partitions, complete, invalid: invalid.length };
  } catch (error) {
    finishCatalogRun(db, catalogRunId, {
      nbHits: null, partitions: 0, hitsFetched: 0, uniqueObjects: 0, complete: false,
      error: String(error && error.message || error),
    });
    return { catalogRunId, complete: false, error: String(error && error.message || error) };
  }
}

async function getFormKey(client, sourceUrl) {
  let key = await client.evalJS(FORM_KEY_SOURCE + '()');
  if (!key && sourceUrl) {
    await client.nav(sourceUrl);
    await client.wait('settle', 10);
    await installPageGlobals(client);
    key = await client.evalJS(FORM_KEY_SOURCE + '()');
  }
  return key;
}

async function probeItems(client, db, runId, source, sourceRunId, formKey, items, tierKind, opts) {
  const results = [];
  const chunkSize = 2;
  let consecutiveFailures = 0;
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    let batch;
    try {
      batch = await client.evalJS(`${PROBE_BATCH_SOURCE}(${JSON.stringify({
        formKey, paceMs: opts.pace,
        items: chunk.map(item => ({ productId: item.productId, qty: item.qty, tierKind: item.tierKind || tierKind })),
      })})`);
    } catch (error) {
      batch = chunk.map(item => ({
        productId: item.productId, qty: item.qty, tierKind: item.tierKind || tierKind,
        add: { status: 'EVAL_ERROR', message: String(error && error.message || error) },
        line: null, cartLinesAfter: null,
      }));
    }
    if (!Array.isArray(batch)) {
      batch = chunk.map(item => ({
        productId: item.productId, qty: item.qty, tierKind: item.tierKind || tierKind,
        add: { status: 'EVAL_ERROR', message: 'probe batch returned no array' },
        line: null, cartLinesAfter: null,
      }));
    }
    for (const result of batch) {
      const unit = result.line ? toCents(result.line.price) : null;
      const total = result.line ? toCents(result.line.subtotal) : null;
      const subtotal = result.totals ? toCents(result.totals['Subtotal']) : null;
      const lineQty = result.line && result.line.qty != null ? Number(result.line.qty) : null;
      const success = result.add && result.add.status === 'SUCCESS' &&
        Number.isFinite(unit) && result.linesBefore === 0 && result.linesAfter === 1 &&
        result.cartLinesAfter === 0 && lineQty === Number(result.qty);
      insertProbe(db, {
        runId, sourceRunId, sourceId: source.sourceId, productId: result.productId,
        qty: result.qty, unitPriceCents: unit, lineTotalCents: total,
        cartSubtotalCents: subtotal, tierKind: result.tierKind || tierKind, success,
        error: success ? null : (result.add && result.add.message) || 'probe failed',
        cartLinesBefore: result.linesBefore, cartLinesAfter: result.cartLinesAfter,
      });
      insertCartAction(db, {
        runId, action: 'probe', productId: result.productId, qty: result.qty,
        httpStatus: result.add && result.add.httpStatus, resultStatus: success ? 'success' : 'error',
        message: result.add && result.add.message, unitPriceCents: unit,
        cartLinesBefore: result.linesBefore, cartLinesAfter: result.cartLinesAfter,
      });
      results.push({ ...result, unitPriceCents: unit, success });
      if (success) consecutiveFailures = 0;
      else consecutiveFailures++;
      if (result.cartLinesAfter !== 0) {
        await client.evalJS(CART_CLEAR_SOURCE + '()');
      }
    }
    log(opts, `  probe ${tierKind} ${Math.min(i + chunk.length, items.length)}/${items.length}`);
    if (consecutiveFailures >= 8) {
      log(opts, '  aborting probes after 8 consecutive failures');
      break;
    }
  }
  return results;
}

// A detector sample, not a survey: one item at the cheapest page price and one
// at a different price are enough to tell whether the cart undercuts the page.
function pickProbeSample(items, size) {
  const pool = (items || []).filter(item => item.productId != null);
  if (!pool.length) return [];
  const chosen = [pool[0]];
  const differentPrice = pool.find(item =>
    item.productId !== chosen[0].productId && item.pagePriceCents !== chosen[0].pagePriceCents);
  if (differentPrice) chosen.push(differentPrice);
  for (const item of pool) {
    if (chosen.length >= size) break;
    if (!chosen.some(c => c.productId === item.productId)) chosen.push(item);
  }
  return chosen.slice(0, Math.max(1, size));
}

async function runProbes(client, db, runId, sourceResults, opts, cartGuard) {
  const usable = sourceResults.filter(s => s.complete && s.buttons > 0);
  if (!usable.length) return { skipped: true, reason: 'no complete source with in-stock items' };
  const first = usable[0];
  await client.nav(first.url);
  await client.wait('settle', 10);
  await installPageGlobals(client);
  let formKey = await getFormKey(client, first.url);
  if (!formKey) return { skipped: true, reason: 'no form_key on the source page' };
  await installPageGlobals(client);
  const initialCart = await client.evalJS(CART_READ_SOURCE + '()');
  if (initialCart.lines.length && !opts.clearCart) {
    throw new Error(`cart has ${initialCart.lines.length} existing line(s); remove them or pass --clear-cart`);
  }
  cartGuard.owned = true;
  await client.evalJS(CART_CLEAR_SOURCE + '()');

  const exhaustive = opts.probe === 'all';
  const summary = [];
  for (const source of usable) {
    const items = db.prepare(
      `SELECT product_id AS productId, page_price_cents AS pagePriceCents, max_qty AS maxQty
       FROM sale_items WHERE source_run_id = ? AND in_stock = 1
         AND product_id IS NOT NULL ORDER BY position`
    ).all(source.sourceRunId);
    const limited = opts.limit > 0 ? items.slice(0, opts.limit) : items;
    const isLimited = limited.length < items.length;
    const pageByProduct = new Map(limited.map(item => [item.productId, item.pagePriceCents]));
    const sample = pickProbeSample(limited, opts.sample);
    log(opts, `probe source ${source.slug}: ${limited.length} in-stock items, ${sample.length} sampled${isLimited ? ' (limited smoke run)' : ''}`);

    const probeSample = async list => {
      let results = await probeItems(
        client, db, runId, source, source.sourceRunId, formKey, list, 'qty1', opts,
      );
      const failed = results.filter(r => !r.success);
      if (failed.length) {
        log(opts, `  retrying ${failed.length} failed probe(s) once`);
        await client.nav(first.url);
        await client.wait('settle', 10);
        await installPageGlobals(client);
        formKey = (await getFormKey(client, first.url)) || formKey;
        const retry = await probeItems(
          client, db, runId, source, source.sourceRunId, formKey,
          failed.map(r => ({ productId: r.productId, qty: r.qty, tierKind: r.tierKind })), 'qty1', opts,
        );
        const byKey = new Map(results.map(r => [`${r.productId}:${r.qty}`, r]));
        for (const row of retry) byKey.set(`${row.productId}:${row.qty}`, row);
        results = [...byKey.values()];
      }
      return results;
    };

    // The detector: a small sample at qty 1 decides whether this sale page
    // charges less in the cart than the listing shows. A full sweep is only
    // worth its cost when the cart undercuts the page.
    let qty1 = await probeSample(sample.map(item => ({ ...item, qty: 1 })));
    const cartOnly = qty1.filter(r => r.success && r.unitPriceCents != null &&
      pageByProduct.get(r.productId) != null && r.unitPriceCents < pageByProduct.get(r.productId));
    let policy = exhaustive ? 'exhaustive' : (cartOnly.length ? 'cart-price' : 'page-price');
    if (!sample.length) policy = 'none';

    if (cartOnly.length || exhaustive) {
      const probed = new Set(qty1.map(r => r.productId));
      const rest = limited.filter(item => !probed.has(item.productId));
      if (rest.length) {
        const restResults = await probeSample(rest.map(item => ({ ...item, qty: 1 })));
        qty1 = [...qty1, ...restResults];
      }
    }
    const expected = cartOnly.length || exhaustive ? limited.length : sample.length;
    const ok = qty1.filter(r => r.success).length;

    const complete = sample.length > 0 && qty1.length === expected && ok === expected;
    setSourceProbePolicy(db, source.sourceRunId, policy, {
      sample: sample.map(item => item.productId),
      cartOnly: cartOnly.map(r => r.productId),
      exhaustive,
      complete,
      statedTier: source.statedTier ? source.statedTier.kind : null,
    });
    summary.push({
      source: source.slug, limited: isLimited, policy, complete,
      sample: {
        size: sample.length,
        productIds: sample.map(item => item.productId),
        cartOnly: cartOnly.map(r => r.productId),
      },
      qty1: {
        ok, failed: expected - ok, total: expected, observed: qty1.length,
        scope: cartOnly.length || exhaustive ? 'full' : 'sample',
      },
      promo: source.promo || null,
      statedTier: source.statedTier || null,
    });
    await client.evalJS(CART_CLEAR_SOURCE + '()');
  }
  return { sources: summary };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const db = openDb(opts.db);
  const runId = startRun(db, 'collect', VERSION);
  const cartGuard = { owned: false };
  const client = new BladebroClient({ cwd: process.cwd() }).start();
  let summary = { ok: false, runId, db: opts.db };
  try {
    await client.nav('https://www.cigarpage.com/');
    await client.wait('settle', 10);
    const state = await pageState(client);
    if (state.challenge) throw new Error(`Cloudflare challenge on ${state.url}; solve it in the bladebro window and rerun`);
    await installPageGlobals(client);

    const discovery = opts.mode === 'B'
      ? await discoverEmailSources(client, db, opts)
      : await discoverSources(client, {
        configPath: opts.discover ? opts.config : null,
        explicitUrls: opts.urls,
        hubs: opts.discover ? null : [],
      });
    summary.discovery = {
      sources: discovery.sources.length,
      freshSkipped: (discovery.freshSkipped || []).length,
      fresh: discovery.freshSkipped || null,
      rejected: discovery.rejected.length,
      rejections: discovery.rejected.slice(0, 20),
      hubErrors: discovery.hubErrors || [],
      discoveryErrors: discovery.discoveryErrors || [],
      boundaries: discovery.boundaries,
    };
    if (discovery.email) summary.discovery.email = discovery.email;
    if (discovery.freshSkipped && discovery.freshSkipped.length) {
      log(opts, `skipping ${discovery.freshSkipped.length} source(s) logged within ${opts.refreshDays} day(s): ${discovery.freshSkipped.map(s => s.slug).join(', ')}`);
    }
    const discoveryIncomplete = (discovery.hubErrors || []).length > 0 ||
      (discovery.discoveryErrors || []).length > 0;
    let truncated = false;
    if (opts.maxSources > 0 && discovery.sources.length > opts.maxSources) {
      truncated = true;
      discovery.sources = discovery.sources.slice(0, opts.maxSources);
    }
    summary.truncated = truncated;
    if (!discovery.sources.length && opts.mode !== 'B') {
      throw new Error('no deal sources found; pass --urls or check discovery');
    }
    if (opts.discover && !truncated && !discoveryIncomplete) {
      const seen = new Set(discovery.sources.map(s => normalizeUrl(s.url)));
      for (const row of db.prepare('SELECT id, url FROM sources WHERE active = 1').all()) {
        if (!seen.has(row.url)) setSourceActive(db, row.id, 0);
      }
    }

    const sourceResults = [];
    for (const source of discovery.sources) {
      log(opts, `source ${source.slug} (${source.dealGroupId})`);
      const sourceId = upsertSource(db, {
        url: source.url, title: source.title, discoveredFrom: source.discoveredFrom, active: 1,
      });
      source.sourceId = sourceId;
      const result = await fetchSource(client, db, runId, source, opts);
      sourceResults.push(result);
      log(opts, `  ${result.complete ? 'complete' : 'partial'}: ${result.rows} rows, ${result.unique} unique, ${result.soldOut} sold out${result.error ? ` (${result.error})` : ''}`);
    }

    let catalog = null;
    if (opts.algolia) {
      await client.nav('https://www.cigarpage.com/');
      await client.wait('settle', 10);
      await installPageGlobals(client);
      catalog = await snapshotCatalog(client, db, runId, opts);
      log(opts, `catalog: ${catalog.complete ? 'complete' : 'partial'} ${catalog.hits}/${catalog.nbHits} (${catalog.partitions} partitions)`);
    }

    let probes = null;
    if (opts.probe !== 'none' && sourceResults.some(s => s.complete && s.buttons > 0)) {
      probes = await runProbes(client, db, runId, sourceResults, opts, cartGuard);
    }

    const sourcesComplete = sourceResults.every(s => s.complete);
    const catalogComplete = opts.algolia && catalog && catalog.complete;
    const noSources = sourceResults.length === 0;
    const probesComplete = opts.probe !== 'none' && opts.tier !== 'none' &&
      (noSources || (probes && !probes.skipped && probes.sources.every(s => s.complete && !s.limited)));
    const dealPending = db.prepare(`
      SELECT COUNT(*) n FROM source_runs
      WHERE complete = 1 AND promo_text IS NOT NULL AND deal_type IS NULL
    `).get().n;
    const dealNeedsReview = db.prepare(`
      SELECT COUNT(*) n FROM source_runs
      WHERE complete = 1 AND deal_type = 'needs-review'
    `).get().n;
    const ok = sourcesComplete && !truncated && !discoveryIncomplete && catalogComplete && probesComplete;
    summary = {
      ...summary, ok, status: ok ? 'complete' : 'partial',
      sources: sourceResults, catalog, probes, dealPending, dealNeedsReview,
    };
    if (dealPending) {
      log(opts, `${dealPending} deal group(s) pending classification: node skills/cigarpage-deal-log/scripts/deals.mjs pending`);
    }
    if (dealNeedsReview) {
      log(opts, `${dealNeedsReview} deal group(s) need user verification: node skills/cigarpage-deal-log/scripts/deals.mjs review`);
    }
    summary.options = {
      mode: opts.mode, emails: opts.mode === 'B' ? opts.emails : null,
      discovery: opts.discover, urls: opts.urls, algolia: opts.algolia,
      probe: opts.probe, tier: opts.tier, sample: opts.sample,
      limit: opts.limit, maxSources: opts.maxSources,
      refreshDays: opts.refreshDays,
      clearCart: opts.clearCart,
    };
    finishRun(db, runId, ok ? 'complete' : 'partial', summary);
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    summary = { ...summary, ok: false, status: 'failed', error: String(error && error.message || error) };
    finishRun(db, runId, 'failed', summary);
    console.error(`deal-log failed: ${summary.error}`);
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = 1;
  } finally {
    if (cartGuard.owned) {
      try { await client.evalJS(CART_CLEAR_SOURCE + '()'); } catch {}
    }
    client.stop();
    db.close();
  }
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exit(1);
});
