#!/usr/bin/env node
// Replays a historical product ID into the live guest cart. This records the
// CURRENT price; it does not restore an old sale price. Cart only: never
// checkout or pay.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

import { BladebroClient } from './lib/bladebro.mjs';
import { openDb } from './lib/db.mjs';
import { CART_ADD_SOURCE, CART_READ_SOURCE, CART_CLEAR_SOURCE, FORM_KEY_SOURCE } from './lib/page-scripts.mjs';
import { money, toCents } from './lib/util.mjs';
import { startReplay, finishReplay, insertReplayItem, insertCartAction } from './lib/db.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB = path.resolve(HERE, '..', '.data', 'cigarpage.sqlite');
const MAX_BULK = 50;

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { db: DEFAULT_DB, qty: 1, sample: 10, pace: 400, json: false, clearCart: false };
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const name = token.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (name === 'json') { opts.json = true; continue; }
    if (name === 'clearCart') { opts.clearCart = true; continue; }
    const next = rest[i + 1];
    if (!next || next.startsWith('--')) throw new Error(`Missing value for ${token}`);
    opts[name] = ['qty', 'sample', 'pace'].includes(name) ? Number(next) : next;
    i++;
  }
  return { command, opts };
}

function resolveItems(db, opts) {
  if (opts.productId) {
    return String(opts.productId).split(',').filter(Boolean).map(id => ({ productId: Number(id), qty: opts.qty || 1 }));
  }
  if (!opts.source) throw new Error('add requires --product-id <id> or probe requires --source <slug>');
  const rows = db.prepare(`
    SELECT si.product_id AS productId
    FROM v_sale_items_latest si
    JOIN sources s ON s.id = si.source_id
    WHERE (s.slug = ? OR s.url LIKE ?) AND si.in_stock = 1
      AND si.product_id IS NOT NULL
    ORDER BY si.position LIMIT ?
  `).all(opts.source, `%${opts.source}%`, Math.min(opts.sample == null ? 10 : opts.sample, MAX_BULK));
  return rows.map(r => ({ productId: r.productId, qty: opts.qty || 1 }));
}

async function getFormKey(client, db) {
  let key = await client.evalJS(FORM_KEY_SOURCE + '()');
  if (key) return key;
  const source = db.prepare('SELECT url FROM sources WHERE active = 1 ORDER BY last_seen DESC LIMIT 1').get();
  if (source) {
    await client.nav(source.url);
    await client.wait('settle', 10);
    key = await client.evalJS(FORM_KEY_SOURCE + '()');
  }
  return key;
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  if (!['add', 'probe'].includes(command)) {
    console.error('Usage: replay.mjs add --product-id <id> [--qty 1] | replay.mjs probe --source <slug> [--sample N]');
    process.exitCode = 2;
    return;
  }
  if (!existsSync(opts.db)) throw new Error(`database not found: ${opts.db} (run collect first)`);
  const db = openDb(opts.db);
  const items = resolveItems(db, opts);
  if (!items.length) throw new Error('no products selected');
  if (items.length > MAX_BULK) throw new Error(`bulk replay is capped at ${MAX_BULK} items`);

  const replayId = startReplay(db, `${command} ${items.length} item(s)`);
  const cartGuard = { owned: opts.clearCart };
  const client = new BladebroClient({ cwd: process.cwd() }).start();
  const results = [];
  try {
    await client.nav('https://www.cigarpage.com/');
    await client.wait('settle', 10);
    const state = await client.evalJS(`({challenge: /just a moment|verify you are human|attention required/i.test(document.body.innerText)})`);
    if (state.challenge) throw new Error('Cloudflare challenge; solve it in the bladebro window and retry');
    let formKey = await getFormKey(client, db);
    if (!formKey) throw new Error('no form_key on the Cigarpage page');
    const initialCart = await client.evalJS(CART_READ_SOURCE + '()');
    if (initialCart.lines.length && !opts.clearCart) {
      throw new Error(`cart has ${initialCart.lines.length} existing line(s); remove them or pass --clear-cart`);
    }
    cartGuard.owned = true;
    await client.evalJS(CART_CLEAR_SOURCE + '()');
    let consecutiveFailures = 0;

    for (const item of items) {
      let before = await client.evalJS(CART_READ_SOURCE + '()');
      if (before.lines.length) {
        await client.evalJS(CART_CLEAR_SOURCE + '()');
        before = await client.evalJS(CART_READ_SOURCE + '()');
      }
      if (before.lines.length) throw new Error(`cart did not clear before replaying ${item.productId}`);
      let add = await client.evalJS(`${CART_ADD_SOURCE}(${JSON.stringify({ formKey, productId: item.productId, qty: item.qty })})`);
      if (add.status === 'HTML') {
        await client.nav('https://www.cigarpage.com/');
        await client.wait('settle', 10);
        formKey = (await getFormKey(client, db)) || formKey;
        add = await client.evalJS(`${CART_ADD_SOURCE}(${JSON.stringify({ formKey, productId: item.productId, qty: item.qty })})`);
      }
      const after = await client.evalJS(CART_READ_SOURCE + '()');
      const line = after.lines[0] || null;
      const lineQty = line && line.qty != null ? Number(line.qty) : null;
      const success = add.status === 'SUCCESS' && line && after.lines.length === 1 &&
        (lineQty == null || lineQty === Number(item.qty));
      const unit = line ? toCents(line.price) : null;
      if (line && line.removeHref) {
        await client.evalJS(`fetch(${JSON.stringify(line.removeHref)}, {credentials:'same-origin'}).then(() => true)`);
      } else if (after.lines.length) {
        await client.evalJS(CART_CLEAR_SOURCE + '()');
      }
      const finalState = await client.evalJS(CART_READ_SOURCE + '()');
      const row = {
        productId: item.productId, qty: item.qty, added: success,
        name: line ? line.name : null, sku: line ? line.sku : null,
        unitPriceCents: unit, unitPrice: money(unit),
        cartLinesAfter: finalState.lines.length,
        error: success ? null : add.message || 'not added',
      };
      insertReplayItem(db, {
        replayId, productId: item.productId, qty: item.qty, added: success ? 1 : 0,
        unitPriceCents: unit, error: row.error,
      });
      insertCartAction(db, {
        action: 'replay', productId: item.productId, qty: item.qty,
        httpStatus: add.httpStatus, resultStatus: success ? 'success' : 'error',
        message: add.message, unitPriceCents: unit,
        cartLinesBefore: before.lines.length, cartLinesAfter: finalState.lines.length,
      });
      results.push(row);
      consecutiveFailures = success ? 0 : consecutiveFailures + 1;
      await new Promise(resolve => setTimeout(resolve, opts.pace));
      if (consecutiveFailures >= 8) {
        console.error('stopping replay after 8 consecutive failures');
        break;
      }
    }
    const final = await client.evalJS(CART_READ_SOURCE + '()');
    const allOk = results.every(r => r.added && r.cartLinesAfter === 0) && final.lines.length === 0;
    finishReplay(db, replayId, allOk ? 'complete' : (results.some(r => r.added) ? 'partial' : 'failed'));
    const output = { ok: allOk, replayId, cartLines: final.lines.length, items: results };
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = output.ok ? 0 : 1;
  } catch (error) {
    finishReplay(db, replayId, 'failed');
    console.error(String(error && error.message || error));
    console.log(JSON.stringify({ ok: false, replayId, error: String(error && error.message || error) }, null, 2));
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
