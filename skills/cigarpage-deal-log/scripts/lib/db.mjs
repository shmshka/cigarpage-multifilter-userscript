// SQLite access for the deal log. Node 26 ships node:sqlite, so there is no
// native dependency and no ORM. Every write path is idempotent within a run.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowIso, normalizeUrl, slugFromUrl } from './util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.join(HERE, 'schema.sql');
export const SCHEMA_VERSION = 9;

const VIEWS = [
  'v_price_history', 'v_catalog_latest', 'v_best_price', 'v_probe_latest',
  'v_sale_items_latest', 'v_latest_complete_catalog', 'v_latest_complete_source',
];

const DETAIL_COLUMNS = {
  sale_items: [
    ['shape', 'TEXT'], ['size', 'TEXT'], ['origin', 'TEXT'], ['wrapper', 'TEXT'],
    ['filler', 'TEXT'], ['strength', 'TEXT'], ['strength_score', 'INTEGER'],
    ['description', 'TEXT'], ['contents', 'TEXT'], ['image_url', 'TEXT'],
    ['product_url', 'TEXT'],
  ],
  catalog_items: [
    ['shape', 'TEXT'], ['size', 'TEXT'], ['origin', 'TEXT'], ['wrapper', 'TEXT'],
    ['filler', 'TEXT'], ['strength', 'TEXT'], ['strength_score', 'INTEGER'],
    ['description', 'TEXT'], ['contents', 'TEXT'], ['image_url', 'TEXT'],
    ['product_url', 'TEXT'],
  ],
};

function ensureDetailColumns(db) {
  for (const [table, columns] of Object.entries(DETAIL_COLUMNS)) {
    const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
    for (const [column, type] of columns) {
      if (!existing.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
}

function migrate(db) {
  const row = db.prepare('PRAGMA user_version').get();
  const version = Number(row.user_version || 0);
  if (version === SCHEMA_VERSION) return;
  if (version === 0) {
    db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  } else if (version === 1 || version === 2) {
    // v3: anonymous grid items (no product id) get a row_key; source_runs
    // records their count. Rebuild sale_items while keeping history.
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      for (const view of VIEWS) db.exec(`DROP VIEW IF EXISTS ${view}`);
      db.exec('DROP INDEX IF EXISTS ix_sale_items_product');
      db.exec('ALTER TABLE sale_items RENAME TO sale_items_old');
      const sourceColumns = db.prepare("SELECT name FROM pragma_table_info('source_runs')").all();
      if (!sourceColumns.some(column => column.name === 'anonymous')) {
        db.exec('ALTER TABLE source_runs ADD COLUMN anonymous INTEGER NOT NULL DEFAULT 0');
      }
      db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
      db.exec(`
        INSERT INTO sale_items (
          id, source_run_id, position, product_id, row_key, sku, name, pack_label,
          pack_count, page_price_cents, msrp_cents, price_per_cigar_cents, in_stock,
          max_qty, raw_json
        )
        SELECT
          id, source_run_id, position, product_id,
          CASE
            WHEN product_id IS NOT NULL THEN 'id:' || product_id
            WHEN sku IS NOT NULL AND sku <> '' THEN 'sku:' || sku
            ELSE 'pos:' || id
          END,
          sku, name, pack_label, pack_count, page_price_cents, msrp_cents,
          price_per_cigar_cents, in_stock, max_qty, raw_json
        FROM sale_items_old
      `);
      db.exec('DROP TABLE sale_items_old');
      db.exec(`
        UPDATE source_runs SET anonymous = (
          SELECT COUNT(*) FROM sale_items si
          WHERE si.source_run_id = source_runs.id AND si.product_id IS NULL
        )
      `);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      db.exec('PRAGMA foreign_keys = ON');
      throw error;
    }
    db.exec('PRAGMA foreign_keys = ON');
  } else if (version === 3 || version === 4) {
    // v5: detail columns are added; recreate the star-expanded views so they
    // expose the new columns.
    ensureDetailColumns(db);
    db.exec('BEGIN');
    try {
      for (const view of VIEWS) db.exec(`DROP VIEW IF EXISTS ${view}`);
      db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  } else if (version === 5) {
    // v6: email-message and email-link log tables.
    db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  } else if (version === 6) {
    // v7: per-source probe policy (cart-price detection result).
    const columns = new Set(
      db.prepare("SELECT name FROM pragma_table_info('source_runs')").all().map(row => row.name));
    if (!columns.has('probe_policy')) {
      db.exec('ALTER TABLE source_runs ADD COLUMN probe_policy TEXT');
    }
    if (!columns.has('probe_evidence')) {
      db.exec('ALTER TABLE source_runs ADD COLUMN probe_evidence TEXT');
    }
    db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  } else if (version === 7) {
    // v8: the deal header carries the stated quantity discount.
    const columns = new Set(
      db.prepare("SELECT name FROM pragma_table_info('source_runs')").all().map(row => row.name));
    if (!columns.has('promo_text')) {
      db.exec('ALTER TABLE source_runs ADD COLUMN promo_text TEXT');
    }
    db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  } else if (version === 8) {
    // v9: deal classification (type, rule, source, evidence).
    const columns = new Set(
      db.prepare("SELECT name FROM pragma_table_info('source_runs')").all().map(row => row.name));
    for (const column of ['deal_type', 'deal_rule', 'deal_source', 'deal_evidence']) {
      if (!columns.has(column)) db.exec(`ALTER TABLE source_runs ADD COLUMN ${column} TEXT`);
    }
    db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  } else {
    throw new Error(`Unsupported deal-log schema version ${version}; expected ${SCHEMA_VERSION}`);
  }
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

export function openDb(filePath) {
  if (filePath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  migrate(db);
  return db;
}

export function startRun(db, mode, toolVersion = null) {
  const result = db.prepare(
    'INSERT INTO runs (started_at, mode, status, tool_version) VALUES (?, ?, ?, ?)'
  ).run(nowIso(), mode, 'running', toolVersion);
  return Number(result.lastInsertRowid);
}

export function finishRun(db, runId, status, summary = null) {
  db.prepare('UPDATE runs SET finished_at = ?, status = ?, summary_json = ? WHERE id = ?')
    .run(nowIso(), status, summary == null ? null : JSON.stringify(summary), runId);
}

export function upsertSource(db, { url, title = null, discoveredFrom = 'urls', active = 1 }) {
  const normalized = normalizeUrl(url);
  const slug = slugFromUrl(normalized);
  const existing = db.prepare('SELECT * FROM sources WHERE url = ?').get(normalized);
  const at = nowIso();
  if (existing) {
    db.prepare('UPDATE sources SET title = COALESCE(?, title), last_seen = ?, active = ? WHERE id = ?')
      .run(title, at, active ? 1 : 0, existing.id);
    return existing.id;
  }
  const result = db.prepare(
    `INSERT INTO sources (url, slug, title, discovered_from, first_seen, last_seen, active)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(normalized, slug, title, discoveredFrom, at, at, active ? 1 : 0);
  return Number(result.lastInsertRowid);
}

export function setSourceActive(db, sourceId, active) {
  if (active) {
    db.prepare('UPDATE sources SET active = 1, last_seen = ? WHERE id = ?')
      .run(nowIso(), sourceId);
  } else {
    db.prepare('UPDATE sources SET active = 0 WHERE id = ?').run(sourceId);
  }
}

export function insertSourceRun(db, fields) {
  const result = db.prepare(
    `INSERT INTO source_runs (
       run_id, source_id, requested_url, final_url, http_status, title,
       deal_group_id, deal_code, promo_text, layout, started_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    fields.runId,
    fields.sourceId,
    fields.requestedUrl ?? null,
    fields.finalUrl ?? null,
    fields.httpStatus ?? null,
    fields.title ?? null,
    fields.dealGroupId ?? null,
    fields.dealCode ?? null,
    fields.promoText ?? null,
    fields.layout ?? null,
    nowIso()
  );
  return Number(result.lastInsertRowid);
}

export function finishSourceRun(db, sourceRunId, fields) {
  db.prepare(
    `UPDATE source_runs SET
       final_url = ?, http_status = ?, title = ?, deal_group_id = ?, deal_code = ?,
       layout = ?, eol = ?, batches = ?, rows_loaded = ?, rows_parsed = ?,
       buttons = ?, sold_out = ?, unique_products = ?, anonymous = ?, complete = ?, error = ?,
       finished_at = ?
     WHERE id = ?`
  ).run(
    fields.finalUrl ?? null,
    fields.httpStatus ?? null,
    fields.title ?? null,
    fields.dealGroupId ?? null,
    fields.dealCode ?? null,
    fields.layout ?? null,
    fields.eol == null ? null : (fields.eol ? 1 : 0),
    fields.batches ?? 0,
    fields.rowsLoaded ?? 0,
    fields.rowsParsed ?? 0,
    fields.buttons ?? 0,
    fields.soldOut ?? 0,
    fields.uniqueProducts ?? 0,
    fields.anonymous ?? 0,
    fields.complete ? 1 : 0,
    fields.error ?? null,
    nowIso(),
    sourceRunId
  );
}

export function setSourceProbePolicy(db, sourceRunId, policy, evidence = null) {
  db.prepare('UPDATE source_runs SET probe_policy = ?, probe_evidence = ? WHERE id = ?')
    .run(policy ?? null, evidence == null ? null : JSON.stringify(evidence), sourceRunId);
}

export function setSourceDeal(db, sourceRunId, { dealType, rule = null, source = null, evidence = null }) {
  db.prepare(`UPDATE source_runs SET deal_type = ?, deal_rule = ?, deal_source = ?, deal_evidence = ?
              WHERE id = ?`)
    .run(dealType ?? null, rule == null ? null : JSON.stringify(rule),
      source ?? null, evidence == null ? null : JSON.stringify(evidence), sourceRunId);
}

export function latestCompleteSourceRunAt(db, sourceId) {
  const row = db.prepare(`
    SELECT MAX(finished_at) AS last FROM source_runs
    WHERE source_id = ? AND complete = 1 AND finished_at IS NOT NULL
  `).get(sourceId);
  return row && row.last ? row.last : null;
}

export function upsertBatch(db, sourceRunId, { counter, status, loadedCount, rows, sha256, attempts = 1, error = null }) {
  db.prepare(
    `INSERT INTO source_run_batches
       (source_run_id, counter, status, loaded_count, rows, sha256, attempts, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_run_id, counter) DO UPDATE SET
       status = excluded.status, loaded_count = excluded.loaded_count, rows = excluded.rows,
       sha256 = excluded.sha256, attempts = excluded.attempts, error = excluded.error`
  ).run(sourceRunId, counter, status, loadedCount ?? null, rows ?? null, sha256 ?? null, attempts, error);
}

export function upsertProduct(db, { productId, sku = null, name = null, url = null }) {
  const id = Number(productId);
  if (!Number.isFinite(id) || id <= 0) throw new Error(`Invalid product id: ${productId}`);
  const at = nowIso();
  db.prepare(
    `INSERT INTO products (product_id, sku, name, url, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(product_id) DO UPDATE SET
       sku = COALESCE(excluded.sku, products.sku),
       name = COALESCE(excluded.name, products.name),
       url = COALESCE(excluded.url, products.url),
       last_seen = excluded.last_seen`
  ).run(id, sku, name, url, at, at);
  return id;
}

export function upsertSaleItem(db, fields) {
  if (!fields.rowKey) throw new Error('upsertSaleItem requires rowKey');
  db.prepare(
    `INSERT INTO sale_items (
       source_run_id, position, product_id, row_key, sku, name, pack_label, pack_count,
       shape, size, origin, wrapper, filler, strength, strength_score, description,
       contents, image_url, product_url, page_price_cents, msrp_cents,
       price_per_cigar_cents, in_stock, max_qty, raw_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_run_id, row_key) DO UPDATE SET
       position = excluded.position, product_id = excluded.product_id, sku = excluded.sku,
       name = excluded.name, pack_label = excluded.pack_label, pack_count = excluded.pack_count,
       shape = excluded.shape, size = excluded.size, origin = excluded.origin,
       wrapper = excluded.wrapper, filler = excluded.filler, strength = excluded.strength,
       strength_score = excluded.strength_score, description = excluded.description,
       contents = excluded.contents, image_url = excluded.image_url,
       product_url = excluded.product_url, page_price_cents = excluded.page_price_cents,
       msrp_cents = excluded.msrp_cents, price_per_cigar_cents = excluded.price_per_cigar_cents,
       in_stock = excluded.in_stock, max_qty = excluded.max_qty, raw_json = excluded.raw_json`
  ).run(
    fields.sourceRunId,
    fields.position ?? null,
    fields.productId ?? null,
    fields.rowKey,
    fields.sku ?? null,
    fields.name ?? null,
    fields.packLabel ?? null,
    fields.packCount ?? null,
    fields.shape ?? null,
    fields.size ?? null,
    fields.origin ?? null,
    fields.wrapper ?? null,
    fields.filler ?? null,
    fields.strength ?? null,
    fields.strengthScore ?? null,
    fields.description ?? null,
    fields.contents ?? null,
    fields.imageUrl ?? null,
    fields.productUrl ?? null,
    fields.pagePriceCents ?? null,
    fields.msrpCents ?? null,
    fields.pricePerCigarCents ?? null,
    fields.inStock ? 1 : 0,
    fields.maxQty ?? null,
    fields.rawJson ?? null
  );
}

export function insertProbe(db, fields) {
  const existing = db.prepare(
    `SELECT id, success FROM price_probes
     WHERE run_id = ? AND IFNULL(source_run_id, 0) = ? AND product_id = ?
       AND qty = ? AND tier_kind = ?`
  ).get(fields.runId, fields.sourceRunId ?? 0, fields.productId, fields.qty, fields.tierKind);
  if (existing && existing.success && !fields.success) return Number(existing.id);
  const result = db.prepare(
    `INSERT OR REPLACE INTO price_probes (
       run_id, source_run_id, source_id, product_id, qty, unit_price_cents,
       line_total_cents, cart_subtotal_cents, tier_kind, success, error,
       cart_lines_before, cart_lines_after, probed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    fields.runId,
    fields.sourceRunId ?? null,
    fields.sourceId ?? null,
    fields.productId,
    fields.qty,
    fields.unitPriceCents ?? null,
    fields.lineTotalCents ?? null,
    fields.cartSubtotalCents ?? null,
    fields.tierKind,
    fields.success ? 1 : 0,
    fields.error ?? null,
    fields.cartLinesBefore ?? null,
    fields.cartLinesAfter ?? null,
    fields.probedAt ?? nowIso()
  );
  return Number(result.lastInsertRowid);
}

export function insertTierRule(db, fields) {
  const result = db.prepare(
    `INSERT INTO tier_rules (
       source_run_id, min_qty, max_qty, unit_price_cents, kind, evidence, observed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    fields.sourceRunId,
    fields.minQty,
    fields.maxQty ?? null,
    fields.unitPriceCents ?? null,
    fields.kind,
    fields.evidence == null ? null : JSON.stringify(fields.evidence),
    fields.observedAt ?? nowIso()
  );
  return Number(result.lastInsertRowid);
}

export function insertCatalogRun(db, fields) {
  const result = db.prepare(
    `INSERT INTO catalog_runs (run_id, index_name, started_at) VALUES (?, ?, ?)`
  ).run(fields.runId, fields.indexName, nowIso());
  return Number(result.lastInsertRowid);
}

export function finishCatalogRun(db, catalogRunId, fields) {
  db.prepare(
    `UPDATE catalog_runs SET
       nb_hits = ?, partitions = ?, hits_fetched = ?, unique_objects = ?,
       complete = ?, error = ?, finished_at = ?
     WHERE id = ?`
  ).run(
    fields.nbHits ?? null,
    fields.partitions ?? 0,
    fields.hitsFetched ?? 0,
    fields.uniqueObjects ?? 0,
    fields.complete ? 1 : 0,
    fields.error ?? null,
    nowIso(),
    catalogRunId
  );
}

export function upsertCatalogItem(db, fields) {
  db.prepare(
    `INSERT INTO catalog_items (
       catalog_run_id, object_id, product_id, name, url, type_id, shape, size, origin,
       wrapper, filler, strength, strength_score, description, contents, image_url,
       product_url, price_cents, price_max_cents, price_formatted, in_stock,
       visibility, categories_json, raw_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(catalog_run_id, object_id) DO UPDATE SET
       product_id = excluded.product_id, name = excluded.name, url = excluded.url,
       type_id = excluded.type_id, shape = excluded.shape, size = excluded.size,
       origin = excluded.origin, wrapper = excluded.wrapper, filler = excluded.filler,
       strength = excluded.strength, strength_score = excluded.strength_score,
       description = excluded.description, contents = excluded.contents,
       image_url = excluded.image_url, product_url = excluded.product_url,
       price_cents = excluded.price_cents, price_max_cents = excluded.price_max_cents,
       price_formatted = excluded.price_formatted, in_stock = excluded.in_stock,
       visibility = excluded.visibility, categories_json = excluded.categories_json,
       raw_json = excluded.raw_json`
  ).run(
    fields.catalogRunId,
    String(fields.objectId),
    fields.productId ?? null,
    fields.name ?? null,
    fields.url ?? null,
    fields.typeId ?? null,
    fields.shape ?? null,
    fields.size ?? null,
    fields.origin ?? null,
    fields.wrapper ?? null,
    fields.filler ?? null,
    fields.strength ?? null,
    fields.strengthScore ?? null,
    fields.description ?? null,
    fields.contents ?? null,
    fields.imageUrl ?? null,
    fields.productUrl ?? null,
    fields.priceCents ?? null,
    fields.priceMaxCents ?? null,
    fields.priceFormatted ?? null,
    fields.inStock == null ? null : (fields.inStock ? 1 : 0),
    fields.visibility ?? null,
    fields.categoriesJson ?? null,
    fields.rawJson ?? null
  );
}

export function insertCartAction(db, fields) {
  const result = db.prepare(
    `INSERT INTO cart_actions (
       run_id, action, product_id, qty, http_status, result_status, message,
       unit_price_cents, cart_lines_before, cart_lines_after, at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    fields.runId ?? null,
    fields.action,
    fields.productId ?? null,
    fields.qty ?? null,
    fields.httpStatus ?? null,
    fields.resultStatus ?? null,
    fields.message ?? null,
    fields.unitPriceCents ?? null,
    fields.cartLinesBefore ?? null,
    fields.cartLinesAfter ?? null,
    fields.at ?? nowIso()
  );
  return Number(result.lastInsertRowid);
}

export function startReplay(db, notes = null) {
  const result = db.prepare('INSERT INTO replays (started_at, status, notes) VALUES (?, ?, ?)')
    .run(nowIso(), 'running', notes);
  return Number(result.lastInsertRowid);
}

export function finishReplay(db, replayId, status) {
  db.prepare('UPDATE replays SET finished_at = ?, status = ? WHERE id = ?')
    .run(nowIso(), status, replayId);
}

export function insertReplayItem(db, fields) {
  db.prepare(
    `INSERT INTO replay_items (replay_id, product_id, qty, added, unit_price_cents, error)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    fields.replayId,
    fields.productId,
    fields.qty,
    fields.added ? 1 : 0,
    fields.unitPriceCents ?? null,
    fields.error ?? null
  );
}

export function upsertEmailMessage(db, fields) {
  const at = nowIso();
  db.prepare(
    `INSERT INTO email_messages
       (message_key, subject, sender, sent_at, first_seen, last_seen, link_count, raw_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(message_key) DO UPDATE SET
       subject = COALESCE(excluded.subject, email_messages.subject),
       sender = COALESCE(excluded.sender, email_messages.sender),
       sent_at = COALESCE(excluded.sent_at, email_messages.sent_at),
       last_seen = excluded.last_seen,
       link_count = excluded.link_count,
       raw_hash = COALESCE(excluded.raw_hash, email_messages.raw_hash)`
  ).run(
    fields.messageKey,
    fields.subject ?? null,
    fields.sender ?? null,
    fields.sentAt ?? null,
    at,
    at,
    fields.linkCount ?? 0,
    fields.rawHash ?? null
  );
}

export function upsertEmailLink(db, rawUrl) {
  const at = nowIso();
  db.prepare(
    `INSERT INTO email_links (raw_url, first_seen)
     VALUES (?, ?)
     ON CONFLICT(raw_url) DO NOTHING`
  ).run(rawUrl, at);
}

export function linkEmailMessage(db, messageKey, rawUrl) {
  db.prepare(
    `INSERT OR IGNORE INTO email_message_links (message_key, raw_url) VALUES (?, ?)`
  ).run(messageKey, rawUrl);
}

export function setEmailLink(db, rawUrl, fields) {
  db.prepare(
    `UPDATE email_links SET
       resolved_url = COALESCE(?, resolved_url),
       status = ?, source_id = ?, http_status = ?, checked_at = ?, reason = ?
     WHERE raw_url = ?`
  ).run(
    fields.resolvedUrl ?? null,
    fields.status,
    fields.sourceId ?? null,
    fields.httpStatus ?? null,
    nowIso(),
    fields.reason ?? null,
    rawUrl
  );
}
