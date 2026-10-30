-- CigarPage deal log schema, version 6.
--
-- Three independent fact streams share one file:
--   source_runs + sale_items      what a sale page listed (page price, stock)
--   price_probes + tier_rules     what the cart actually charged (observed)
--   catalog_runs + catalog_items  what the visible Algolia catalog contained
--
-- Money is stored as integer cents. Sale/catalog latest views use their
-- source-run/catalog-run completeness; probe/best views require an overall
-- complete run so a limited or partial probe pass cannot masquerade as truth.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS runs (
  id           INTEGER PRIMARY KEY,
  started_at   TEXT NOT NULL,
  finished_at  TEXT,
  mode         TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('running', 'complete', 'partial', 'failed')),
  tool_version TEXT,
  summary_json TEXT
);

CREATE TABLE IF NOT EXISTS sources (
  id             INTEGER PRIMARY KEY,
  url            TEXT NOT NULL UNIQUE,
  slug           TEXT NOT NULL,
  title          TEXT,
  discovered_from TEXT NOT NULL DEFAULT 'urls',
  first_seen     TEXT NOT NULL,
  last_seen      TEXT NOT NULL,
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS source_runs (
  id              INTEGER PRIMARY KEY,
  run_id          INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  source_id       INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  requested_url   TEXT,
  final_url       TEXT,
  http_status     INTEGER,
  title           TEXT,
  deal_group_id   TEXT,
  deal_code       TEXT,
  layout          TEXT,
  eol             INTEGER,
  batches         INTEGER NOT NULL DEFAULT 0,
  rows_loaded     INTEGER NOT NULL DEFAULT 0,
  rows_parsed     INTEGER NOT NULL DEFAULT 0,
  buttons         INTEGER NOT NULL DEFAULT 0,
  sold_out        INTEGER NOT NULL DEFAULT 0,
  unique_products INTEGER NOT NULL DEFAULT 0,
  anonymous       INTEGER NOT NULL DEFAULT 0,
  complete        INTEGER NOT NULL DEFAULT 0 CHECK (complete IN (0, 1)),
  probe_policy    TEXT,
  probe_evidence  TEXT,
  promo_text      TEXT,
  deal_type       TEXT,
  deal_rule       TEXT,
  deal_source     TEXT,
  deal_evidence   TEXT,
  error           TEXT,
  started_at      TEXT NOT NULL,
  finished_at     TEXT,
  UNIQUE(run_id, source_id)
);

CREATE TABLE IF NOT EXISTS source_run_batches (
  id            INTEGER PRIMARY KEY,
  source_run_id INTEGER NOT NULL REFERENCES source_runs(id) ON DELETE CASCADE,
  counter       INTEGER NOT NULL,
  status        TEXT NOT NULL,
  loaded_count  INTEGER,
  rows          INTEGER,
  sha256        TEXT,
  attempts      INTEGER NOT NULL DEFAULT 1,
  error         TEXT,
  UNIQUE(source_run_id, counter)
);

CREATE TABLE IF NOT EXISTS products (
  product_id INTEGER PRIMARY KEY,
  sku        TEXT,
  name       TEXT,
  url        TEXT,
  first_seen TEXT NOT NULL,
  last_seen  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sale_items (
  id                   INTEGER PRIMARY KEY,
  source_run_id        INTEGER NOT NULL REFERENCES source_runs(id) ON DELETE CASCADE,
  position             INTEGER,
  product_id           INTEGER REFERENCES products(product_id) ON DELETE CASCADE,
  row_key              TEXT NOT NULL,
  sku                  TEXT,
  name                 TEXT,
  pack_label           TEXT,
  pack_count           INTEGER,
  shape                TEXT,
  size                 TEXT,
  origin               TEXT,
  wrapper              TEXT,
  filler               TEXT,
  strength             TEXT,
  strength_score       INTEGER,
  description          TEXT,
  contents             TEXT,
  image_url            TEXT,
  product_url          TEXT,
  page_price_cents     INTEGER,
  msrp_cents           INTEGER,
  price_per_cigar_cents INTEGER,
  in_stock             INTEGER NOT NULL DEFAULT 1 CHECK (in_stock IN (0, 1)),
  max_qty              INTEGER,
  raw_json             TEXT,
  UNIQUE(source_run_id, row_key)
);

CREATE TABLE IF NOT EXISTS price_probes (
  id                 INTEGER PRIMARY KEY,
  run_id             INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  source_run_id      INTEGER REFERENCES source_runs(id) ON DELETE SET NULL,
  source_id          INTEGER REFERENCES sources(id) ON DELETE SET NULL,
  product_id         INTEGER NOT NULL,
  qty                INTEGER NOT NULL,
  unit_price_cents   INTEGER,
  line_total_cents   INTEGER,
  cart_subtotal_cents INTEGER,
  tier_kind          TEXT NOT NULL,
  success            INTEGER NOT NULL CHECK (success IN (0, 1)),
  error              TEXT,
  cart_lines_before  INTEGER,
  cart_lines_after   INTEGER,
  probed_at          TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_price_probe
  ON price_probes(run_id, IFNULL(source_run_id, 0), product_id, qty, tier_kind);

CREATE TABLE IF NOT EXISTS tier_rules (
  id               INTEGER PRIMARY KEY,
  source_run_id    INTEGER NOT NULL REFERENCES source_runs(id) ON DELETE CASCADE,
  min_qty          INTEGER NOT NULL,
  max_qty          INTEGER,
  unit_price_cents INTEGER,
  kind             TEXT NOT NULL CHECK (kind IN ('fixed', 'percent', 'unknown')),
  evidence         TEXT,
  observed_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_runs (
  id             INTEGER PRIMARY KEY,
  run_id         INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  index_name     TEXT NOT NULL,
  nb_hits        INTEGER,
  partitions     INTEGER,
  hits_fetched   INTEGER,
  unique_objects INTEGER,
  complete       INTEGER NOT NULL DEFAULT 0 CHECK (complete IN (0, 1)),
  error          TEXT,
  started_at     TEXT NOT NULL,
  finished_at    TEXT,
  UNIQUE(run_id)
);

CREATE TABLE IF NOT EXISTS catalog_items (
  id              INTEGER PRIMARY KEY,
  catalog_run_id  INTEGER NOT NULL REFERENCES catalog_runs(id) ON DELETE CASCADE,
  object_id       TEXT NOT NULL,
  product_id      INTEGER,
  name            TEXT,
  url             TEXT,
  type_id         TEXT,
  shape           TEXT,
  size            TEXT,
  origin          TEXT,
  wrapper         TEXT,
  filler          TEXT,
  strength        TEXT,
  strength_score  INTEGER,
  description     TEXT,
  contents        TEXT,
  image_url       TEXT,
  product_url     TEXT,
  price_cents     INTEGER,
  price_max_cents INTEGER,
  price_formatted TEXT,
  in_stock        INTEGER,
  visibility      INTEGER,
  categories_json TEXT,
  raw_json        TEXT,
  UNIQUE(catalog_run_id, object_id)
);

CREATE TABLE IF NOT EXISTS cart_actions (
  id                INTEGER PRIMARY KEY,
  run_id            INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  action            TEXT NOT NULL,
  product_id        INTEGER,
  qty               INTEGER,
  http_status       INTEGER,
  result_status     TEXT,
  message           TEXT,
  unit_price_cents  INTEGER,
  cart_lines_before INTEGER,
  cart_lines_after  INTEGER,
  at                TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS replays (
  id          INTEGER PRIMARY KEY,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL,
  notes       TEXT
);

CREATE TABLE IF NOT EXISTS replay_items (
  id               INTEGER PRIMARY KEY,
  replay_id        INTEGER NOT NULL REFERENCES replays(id) ON DELETE CASCADE,
  product_id       INTEGER NOT NULL,
  qty              INTEGER NOT NULL,
  added            INTEGER NOT NULL,
  unit_price_cents INTEGER,
  error            TEXT
);

CREATE TABLE IF NOT EXISTS email_messages (
  id          INTEGER PRIMARY KEY,
  message_key TEXT NOT NULL UNIQUE,
  subject     TEXT,
  sender      TEXT,
  sent_at     TEXT,
  first_seen  TEXT NOT NULL,
  last_seen   TEXT NOT NULL,
  link_count  INTEGER NOT NULL DEFAULT 0,
  raw_hash    TEXT
);

CREATE TABLE IF NOT EXISTS email_links (
  id           INTEGER PRIMARY KEY,
  raw_url      TEXT NOT NULL UNIQUE,
  resolved_url TEXT,
  status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'accepted', 'rejected', '404', 'skipped', 'error')),
  source_id    INTEGER REFERENCES sources(id) ON DELETE SET NULL,
  http_status  INTEGER,
  checked_at   TEXT,
  reason       TEXT,
  first_seen   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_message_links (
  message_key TEXT NOT NULL,
  raw_url     TEXT NOT NULL,
  PRIMARY KEY (message_key, raw_url)
);

CREATE INDEX IF NOT EXISTS ix_email_links_status ON email_links(status);
CREATE INDEX IF NOT EXISTS ix_email_links_resolved ON email_links(resolved_url);
CREATE INDEX IF NOT EXISTS ix_email_message_links_url ON email_message_links(raw_url);

CREATE INDEX IF NOT EXISTS ix_source_runs_source ON source_runs(source_id, id);
CREATE INDEX IF NOT EXISTS ix_sale_items_product ON sale_items(product_id, source_run_id);
CREATE INDEX IF NOT EXISTS ix_price_probes_product ON price_probes(product_id, qty, probed_at);
CREATE INDEX IF NOT EXISTS ix_catalog_items_object ON catalog_items(object_id, catalog_run_id);
CREATE INDEX IF NOT EXISTS ix_cart_actions_product ON cart_actions(product_id, at);

CREATE VIEW IF NOT EXISTS v_latest_complete_source AS
SELECT sr.*
FROM source_runs sr
JOIN (
  SELECT source_id, MAX(id) AS max_id
  FROM source_runs
  WHERE complete = 1
  GROUP BY source_id
) latest ON latest.max_id = sr.id;

CREATE VIEW IF NOT EXISTS v_latest_complete_catalog AS
SELECT cr.*
FROM catalog_runs cr
JOIN (
  SELECT MAX(id) AS max_id
  FROM catalog_runs
  WHERE complete = 1
) latest ON latest.max_id = cr.id;

CREATE VIEW IF NOT EXISTS v_sale_items_latest AS
SELECT s.id AS source_id, s.slug, s.url AS source_url, sr.deal_group_id, si.*
FROM sale_items si
JOIN v_latest_complete_source sr ON sr.id = si.source_run_id
JOIN sources s ON s.id = sr.source_id;

CREATE VIEW IF NOT EXISTS v_probe_latest AS
WITH ranked AS (
  SELECT pp.*, ROW_NUMBER() OVER (
    PARTITION BY pp.product_id, pp.qty, IFNULL(pp.source_run_id, 0)
    ORDER BY pp.probed_at DESC, pp.id DESC
  ) AS rn
  FROM price_probes pp
  WHERE pp.success = 1 AND pp.run_id IN (SELECT id FROM runs WHERE status = 'complete')
)
SELECT * FROM ranked WHERE rn = 1;

CREATE VIEW IF NOT EXISTS v_best_price AS
WITH ranked AS (
  SELECT pp.*, ROW_NUMBER() OVER (
    PARTITION BY pp.product_id, pp.qty
    ORDER BY pp.unit_price_cents ASC, pp.probed_at DESC, pp.id DESC
  ) AS rn
  FROM price_probes pp
  WHERE pp.success = 1 AND pp.unit_price_cents IS NOT NULL
    AND pp.run_id IN (SELECT id FROM runs WHERE status = 'complete')
)
SELECT * FROM ranked WHERE rn = 1;

CREATE VIEW IF NOT EXISTS v_catalog_latest AS
SELECT ci.*
FROM catalog_items ci
JOIN v_latest_complete_catalog cr ON cr.id = ci.catalog_run_id;

CREATE VIEW IF NOT EXISTS v_price_history AS
SELECT
  p.product_id,
  p.sku,
  p.name,
  'sale_page' AS channel,
  si.in_stock,
  si.page_price_cents AS unit_price_cents,
  NULL AS qty,
  sr.deal_group_id,
  s.slug AS source,
  sr.finished_at AS observed_at
FROM sale_items si
JOIN source_runs sr ON sr.id = si.source_run_id
JOIN sources s ON s.id = sr.source_id
JOIN products p ON p.product_id = si.product_id
WHERE sr.complete = 1
UNION ALL
SELECT
  p.product_id,
  p.sku,
  p.name,
  'cart' AS channel,
  NULL,
  pp.unit_price_cents,
  pp.qty,
  sr.deal_group_id,
  s.slug,
  pp.probed_at
FROM price_probes pp
JOIN runs r ON r.id = pp.run_id AND r.status = 'complete'
LEFT JOIN source_runs sr ON sr.id = pp.source_run_id
LEFT JOIN sources s ON s.id = COALESCE(pp.source_id, sr.source_id)
JOIN products p ON p.product_id = pp.product_id
WHERE pp.success = 1 AND pp.unit_price_cents IS NOT NULL;
