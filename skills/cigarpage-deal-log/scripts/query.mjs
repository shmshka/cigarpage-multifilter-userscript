#!/usr/bin/env node
// Queries over the deal log. Opening an older database may migrate it to the
// current schema, so this is not strictly read-only. Default output is JSON so
// an agent can consume it; --table prints a compact human table.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { openDb } from './lib/db.mjs';
import { money } from './lib/util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB = path.resolve(HERE, '..', '.data', 'cigarpage.sqlite');

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { db: DEFAULT_DB, qty: 1, limit: 20, table: false };
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const name = token.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = rest[i + 1];
    if (name === 'table') { opts.table = true; continue; }
    if (!next || next.startsWith('--')) throw new Error(`Missing value for ${token}`);
    opts[name] = ['qty', 'limit'].includes(name) ? Number(next) : next;
    i++;
  }
  return { command, opts };
}

function open(dbPath) {
  return openDb(dbPath);
}

function print(rows, opts, columns = null) {
  if (!opts.table) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (!rows.length) { console.log('(none)'); return; }
  const cols = columns || Object.keys(rows[0]);
  console.log(cols.join('\t'));
  for (const row of rows) console.log(cols.map(c => row[c] ?? '').join('\t'));
}

function sourceRows(db) {
  return db.prepare(`
    SELECT s.id, s.slug, s.url, s.discovered_from, s.last_seen, s.active,
           sr.deal_group_id, sr.finished_at, sr.rows_parsed, sr.buttons, sr.sold_out,
           sr.complete, sr.probe_policy
    FROM sources s
    LEFT JOIN v_latest_complete_source sr ON sr.source_id = s.id
    ORDER BY s.last_seen DESC
  `).all();
}

function itemRows(db, source) {
  const base = `
    SELECT si.product_id, si.name, si.sku, si.pack_label, si.pack_count,
           si.shape, si.size, si.origin, si.wrapper, si.filler, si.strength,
           si.strength_score, si.description, si.contents, si.image_url, si.product_url,
           si.page_price_cents, si.price_per_cigar_cents, si.in_stock, si.position,
           si.source_run_id, s.slug, s.url, sr.deal_group_id
    FROM sale_items si
    JOIN source_runs sr ON sr.id = si.source_run_id
    JOIN sources s ON s.id = sr.source_id
    WHERE sr.complete = 1 AND sr.id = (
      SELECT MAX(sr2.id) FROM source_runs sr2 WHERE sr2.source_id = sr.source_id AND sr2.complete = 1
    )`;
  if (source) {
    return db.prepare(base + ` AND (s.slug = ? OR s.url LIKE ?) ORDER BY si.position`).all(source, `%${source}%`);
  }
  return db.prepare(base + ` ORDER BY s.slug, si.position`).all();
}

function productSearch(db, text, limit) {
  const term = `%${text}%`;
  return db.prepare(`
    SELECT product_id, sku, name FROM products
    WHERE name LIKE ? OR sku LIKE ?
    ORDER BY name LIMIT ?
  `).all(term, term, limit);
}

function bundleForSource(db, sourceRunId, qty) {
  if (sourceRunId == null) return null;
  const row = db.prepare(`
    SELECT sr.deal_rule, sr.finished_at, s.slug
    FROM source_runs sr
    JOIN sources s ON s.id = sr.source_id
    WHERE sr.source_id = (SELECT source_id FROM source_runs WHERE id = ?)
      AND sr.deal_type = 'bundle' AND sr.deal_rule IS NOT NULL
    ORDER BY sr.finished_at DESC LIMIT 1
  `).get(sourceRunId);
  if (!row) return null;
  let rule = null;
  try { rule = JSON.parse(row.deal_rule); } catch { return null; }
  if (!rule || !Number.isInteger(rule.minDistinct) || qty < rule.minDistinct) return null;
  if (!Number.isInteger(rule.unitPriceCents)) return null;
  return { rule, finishedAt: row.finished_at, slug: row.slug };
}

function bestForProduct(db, product, qty) {
  const meta = db.prepare(`
    SELECT in_stock, max_qty, source_run_id, page_price_cents FROM v_sale_items_latest
    WHERE product_id = ? ORDER BY source_run_id DESC LIMIT 1
  `).get(product.product_id);
  const base = {
    ...product,
    inStock: meta ? meta.in_stock : null,
    maxQty: meta ? meta.max_qty : null,
  };
  if (meta && meta.max_qty != null && qty > meta.max_qty) {
    // A bundle spans distinct packs, so a per-item max_qty does not rule it out.
    const bundle = bundleForSource(db, meta.source_run_id, qty);
    if (bundle) {
      return {
        ...base, qty, unitPriceCents: bundle.rule.unitPriceCents,
        unitPrice: money(bundle.rule.unitPriceCents),
        listPriceCents: meta.page_price_cents, listPrice: money(meta.page_price_cents),
        basis: 'bundle_conditional',
        note: `requires ${bundle.rule.minDistinct} distinct packs from this source`,
        source: bundle.slug, observedAt: bundle.finishedAt,
      };
    }
    return {
      ...base, qty, unitPriceCents: null, unitPrice: null,
      basis: 'max_qty_exceeded', source: null, observedAt: null,
    };
  }
  const probe = db.prepare(`
    SELECT unit_price_cents, probed_at, source_run_id, tier_kind
    FROM v_best_price WHERE product_id = ? AND qty = ?
    ORDER BY unit_price_cents ASC, probed_at DESC LIMIT 1
  `).get(product.product_id, qty);
  if (probe) {
    const source = probe.source_run_id
      ? db.prepare(`SELECT s.slug FROM source_runs sr JOIN sources s ON s.id = sr.source_id WHERE sr.id = ?`).get(probe.source_run_id)
      : null;
    return {
      ...base, qty, unitPriceCents: probe.unit_price_cents,
      unitPrice: money(probe.unit_price_cents), basis: 'cart_probe',
      source: source ? source.slug : null, observedAt: probe.probed_at,
    };
  }
  if (qty === 1) {
    const page = db.prepare(`
      SELECT si.page_price_cents, sr.finished_at, s.slug
      FROM v_sale_items_latest si
      JOIN source_runs sr ON sr.id = si.source_run_id
      JOIN sources s ON s.id = sr.source_id
      WHERE si.product_id = ? ORDER BY sr.finished_at DESC LIMIT 1
    `).get(product.product_id);
    if (page && page.page_price_cents != null) {
      return {
        ...base, qty, unitPriceCents: page.page_price_cents,
        unitPrice: money(page.page_price_cents), basis: 'page_price',
        source: page.slug, observedAt: page.finished_at,
      };
    }
    const catalog = db.prepare(`
      SELECT ci.price_cents, cr.finished_at
      FROM v_catalog_latest ci
      JOIN catalog_runs cr ON cr.id = ci.catalog_run_id
      WHERE ci.product_id = ? AND ci.price_cents IS NOT NULL
      ORDER BY ci.price_cents LIMIT 1
    `).get(product.product_id);
    if (catalog) {
      return {
        ...base, qty, unitPriceCents: catalog.price_cents,
        unitPrice: money(catalog.price_cents), basis: 'catalog_min',
        source: 'algolia', observedAt: catalog.finished_at,
      };
    }
  } else {
    const item = db.prepare(`
      SELECT source_run_id, page_price_cents FROM v_sale_items_latest
      WHERE product_id = ? ORDER BY source_run_id DESC LIMIT 1
    `).get(product.product_id);
    const rule = item ? db.prepare(`
      SELECT tr.unit_price_cents, tr.kind, sr.finished_at, s.slug
      FROM source_runs sr
      JOIN sources s ON s.id = sr.source_id
      JOIN tier_rules tr ON tr.source_run_id = sr.id
      WHERE sr.source_id = (SELECT source_id FROM source_runs WHERE id = ?)
        AND tr.kind = 'fixed'
        AND tr.min_qty <= ? AND (tr.max_qty IS NULL OR ? <= tr.max_qty)
      ORDER BY sr.finished_at DESC, tr.id DESC LIMIT 1
    `).get(item.source_run_id, qty, qty) : null;
    if (rule && rule.unit_price_cents != null) {
      return {
        ...base, qty, unitPriceCents: rule.unit_price_cents,
        unitPrice: money(rule.unit_price_cents),
        listPriceCents: item.page_price_cents, listPrice: money(item.page_price_cents),
        basis: 'tier_rule_fixed', source: rule.slug, observedAt: rule.finished_at,
      };
    }
    const percentRule = item ? db.prepare(`
      SELECT tr.evidence, tr.min_qty, sr.finished_at, s.slug
      FROM source_runs sr
      JOIN sources s ON s.id = sr.source_id
      JOIN tier_rules tr ON tr.source_run_id = sr.id
      WHERE sr.source_id = (SELECT source_id FROM source_runs WHERE id = ?)
        AND tr.kind = 'percent'
        AND tr.min_qty <= ? AND (tr.max_qty IS NULL OR ? <= tr.max_qty)
      ORDER BY sr.finished_at DESC, tr.id DESC LIMIT 1
    `).get(item.source_run_id, qty, qty) : null;
    if (percentRule && item.page_price_cents != null) {
      let percent = null;
      try { percent = JSON.parse(percentRule.evidence || '{}').percent; } catch {}
      if (Number.isFinite(percent) && percent > 0 && percent < 100) {
        const unit = Math.round(item.page_price_cents * (100 - percent) / 100);
        return {
          ...base, qty, unitPriceCents: unit,
          unitPrice: money(unit),
          listPriceCents: item.page_price_cents, listPrice: money(item.page_price_cents),
          basis: 'tier_rule_percent', source: percentRule.slug, observedAt: percentRule.finished_at,
        };
      }
    }
    const bundle = item ? bundleForSource(db, item.source_run_id, qty) : null;
    if (bundle && item.page_price_cents != null) {
      return {
        ...base, qty, unitPriceCents: bundle.rule.unitPriceCents,
        unitPrice: money(bundle.rule.unitPriceCents),
        listPriceCents: item.page_price_cents, listPrice: money(item.page_price_cents),
        basis: 'bundle_conditional',
        note: `requires ${bundle.rule.minDistinct} distinct packs from this source`,
        source: bundle.slug, observedAt: bundle.finishedAt,
      };
    }
  }
  return {
    ...base, qty, unitPriceCents: null, unitPrice: null,
    basis: 'no_observation', source: null, observedAt: null,
  };
}

function history(db, productId) {
  const rows = db.prepare(`
    SELECT channel, qty, unit_price_cents, in_stock, source, observed_at
    FROM v_price_history WHERE product_id = ?
  `).all(productId);
  const catalog = db.prepare(`
    SELECT 'catalog' AS channel, NULL AS qty, ci.price_cents AS unit_price_cents,
           ci.in_stock, 'algolia' AS source, cr.finished_at AS observed_at, ci.name, ci.url
    FROM v_catalog_latest ci
    JOIN catalog_runs cr ON cr.id = ci.catalog_run_id
    WHERE ci.product_id = ?
  `).all(productId);
  return [...rows, ...catalog]
    .sort((a, b) => String(b.observed_at || '').localeCompare(String(a.observed_at || '')))
    .map(r => ({ ...r, unitPrice: money(r.unit_price_cents) }));
}

function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.db)) throw new Error(`database not found: ${opts.db} (run collect first)`);
  const db = open(opts.db);
  try {
    switch (command) {
      case 'sources':
        print(sourceRows(db), opts, ['slug', 'deal_group_id', 'last_seen', 'active', 'rows_parsed', 'buttons', 'sold_out', 'complete', 'probe_policy']);
        break;
      case 'runs': {
        const rows = db.prepare('SELECT id, started_at, finished_at, mode, status, summary_json FROM runs ORDER BY id DESC LIMIT ?').all(opts.limit);
        print(rows, opts, ['id', 'started_at', 'finished_at', 'mode', 'status']);
        break;
      }
      case 'items':
        if (!opts.source) throw new Error('items requires --source <slug-or-url>');
        print(itemRows(db, opts.source), opts, ['product_id', 'name', 'sku', 'pack_label', 'shape', 'origin', 'wrapper', 'filler', 'strength', 'page_price_cents', 'price_per_cigar_cents', 'in_stock', 'image_url', 'product_url', 'position']);
        break;
      case 'best': {
        if (!opts.name) throw new Error('best requires --name <text>');
        const products = productSearch(db, opts.name, opts.limit);
        const rows = products.map(p => bestForProduct(db, p, opts.qty));
        print(rows, opts, ['product_id', 'name', 'sku', 'qty', 'unitPrice', 'listPrice', 'basis', 'note', 'inStock', 'maxQty', 'source', 'observedAt']);
        break;
      }
      case 'history':
        if (!opts.productId) throw new Error('history requires --product-id <id>');
        print(history(db, Number(opts.productId)), opts, ['channel', 'qty', 'unitPrice', 'in_stock', 'source', 'observed_at']);
        break;
      case 'emails': {
        const rows = db.prepare(`
          SELECT message_key, subject, sender, sent_at, first_seen, last_seen, link_count
          FROM email_messages ORDER BY last_seen DESC LIMIT ?
        `).all(opts.limit);
        print(rows, opts, ['message_key', 'subject', 'sent_at', 'first_seen', 'last_seen', 'link_count']);
        break;
      }
      case 'email-links': {
        const rows = db.prepare(`
          SELECT raw_url, resolved_url, status, source_id, http_status, checked_at, reason
          FROM email_links
          WHERE (? IS NULL OR status = ?)
          ORDER BY id DESC LIMIT ?
        `).all(opts.status || null, opts.status || null, opts.limit);
        print(rows, opts, ['raw_url', 'resolved_url', 'status', 'source_id', 'http_status', 'checked_at', 'reason']);
        break;
      }
      case 'email-summary': {
        const rows = db.prepare(`
          SELECT status, COUNT(*) n FROM email_links GROUP BY status ORDER BY status
        `).all();
        const messages = db.prepare('SELECT COUNT(*) n FROM email_messages').get();
        print(rows.map(row => ({ messages: messages.n, status: row.status, links: row.n })), opts,
          ['messages', 'status', 'links']);
        break;
      }
      case 'catalog': {
        if (!opts.name) throw new Error('catalog requires --name <text>');
        const term = `%${opts.name}%`;
        const rows = db.prepare(`
          SELECT object_id, name, url, shape, size, origin, wrapper, filler, strength,
                 description, contents, image_url, product_url, price_cents,
                 price_max_cents, in_stock, categories_json
          FROM v_catalog_latest WHERE name LIKE ? ORDER BY price_cents LIMIT ?
        `).all(term, opts.limit);
        print(rows, opts, ['object_id', 'name', 'shape', 'origin', 'wrapper', 'filler', 'strength', 'price_cents', 'price_max_cents', 'in_stock', 'image_url', 'product_url']);
        break;
      }
      default:
        console.error('Commands: sources | runs | items --source <slug> | best --name <text> [--qty N] | history --product-id <id> | catalog --name <text> | emails | email-links [--status s] | email-summary');
        process.exitCode = 2;
    }
  } finally {
    db.close();
  }
}

main();
