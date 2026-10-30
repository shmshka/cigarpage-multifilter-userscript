#!/usr/bin/env node
// Deal classification CLI. The agent reads the deal copy, proposes a
// classification, and this command validates every quote and number before it
// reaches the database.

import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { openDb } from './lib/db.mjs';
import { pendingDeals, reviewDeals, applyDeal, DEAL_TYPES } from './lib/deals.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB = path.resolve(HERE, '..', '.data', 'cigarpage.sqlite');

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { db: DEFAULT_DB, limit: 0, file: null, json: false };
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token === '--json') { opts.json = true; continue; }
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const name = token.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = rest[i + 1];
    if (!next || next.startsWith('--')) throw new Error(`Missing value for ${token}`);
    opts[name] = ['limit'].includes(name) ? Number(next) : next;
    i++;
  }
  return { command, opts };
}

function readProposals(file) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.deals;
  if (!Array.isArray(list)) throw new Error('proposal file must be an array or {"deals":[...]}');
  return list;
}

function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.db)) throw new Error(`database not found: ${opts.db} (run collect first)`);
  const db = openDb(opts.db);
  try {
    if (command === 'pending') {
      let pending = pendingDeals(db);
      if (opts.limit > 0) pending = pending.slice(0, opts.limit);
      console.log(JSON.stringify({
        pending: pending.length,
        dealTypes: DEAL_TYPES,
        deals: pending,
      }, null, 2));
      return;
    }
    if (command === 'review') {
      const deals = reviewDeals(db);
      console.log(JSON.stringify({ needsReview: deals.length, deals }, null, 2));
      return;
    }
    if (command === 'apply') {
      if (!opts.file) throw new Error('apply requires --file <proposals.json>');
      const proposals = readProposals(opts.file);
      const results = proposals.map(proposal => ({
        promoHash: proposal.promoHash ?? null,
        sourceRunId: proposal.sourceRunId ?? null,
        ...applyDeal(db, {
          sourceRunId: proposal.sourceRunId ?? null,
          promoHash: proposal.promoHash ?? null,
          dealType: proposal.dealType,
          rule: proposal.rule ?? null,
          quote: proposal.quote,
          question: proposal.question ?? null,
          confidence: proposal.confidence ?? null,
          model: proposal.model ?? null,
        }),
      }));
      const skipped = results.reduce((sum, row) => sum + row.skipped.length, 0);
      console.log(JSON.stringify({
        ok: skipped === 0,
        applied: results.reduce((sum, row) => sum + row.applied, 0),
        results,
      }, null, 2));
      if (skipped) process.exitCode = 1;
      return;
    }
    throw new Error('Usage: deals.mjs pending [--limit N] | deals.mjs review | deals.mjs apply --file <proposals.json>');
  } finally {
    db.close();
  }
}

try {
  main();
} catch (error) {
  console.error(String(error && error.message || error));
  process.exitCode = 1;
}
