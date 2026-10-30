// Deal classification: a deterministic validator around an agent's reading of
// the deal copy. The agent may classify, but it cannot invent numbers: every
// rule must cite a verbatim quote, and the numbers must appear in that quote.

import { createHash } from 'node:crypto';

import { insertTierRule } from './db.mjs';

export const DEAL_TYPES = [
  'quantity-tier', 'bundle', 'gift-threshold', 'cart-only', 'bogo',
  'list-price', 'unknown', 'needs-review',
];

export function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function promoHash(promoText) {
  return createHash('sha256').update(normalizeText(promoText).toLowerCase()).digest('hex');
}

function quoteNumbers(quote) {
  const found = new Set();
  for (const token of String(quote || '').match(/\d+(?:[.,]\d{1,2})?/g) || []) {
    const value = Number.parseFloat(token.replace(',', '.'));
    if (Number.isFinite(value)) found.add(value);
  }
  return found;
}

export function validateDeal({ promoText, dealType, rule = null, quote, question = null, confidence = null }) {
  const errors = [];
  if (!DEAL_TYPES.includes(dealType)) errors.push(`dealType must be one of ${DEAL_TYPES.join(', ')}`);

  const text = normalizeText(promoText).toLowerCase();
  const cited = normalizeText(quote).toLowerCase();
  if (!cited) errors.push('quote is required');
  else if (!text.includes(cited)) errors.push('quote is not a verbatim substring of the deal copy');

  if (confidence != null && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) {
    errors.push('confidence must be between 0 and 1');
  }

  let normalizedQuestion = null;
  if (dealType === 'needs-review') {
    normalizedQuestion = normalizeText(question);
    if (!normalizedQuestion) errors.push('needs-review requires a question for the user');
  } else if (question) {
    errors.push('question is only valid with needs-review');
  }

  let normalizedRule = null;
  if (dealType === 'quantity-tier') {
    if (!rule || typeof rule !== 'object') {
      errors.push('quantity-tier requires a rule');
    } else {
      const kind = rule.kind;
      if (!['fixed', 'percent'].includes(kind)) errors.push('rule.kind must be fixed or percent');
      const minQty = Number(rule.minQty);
      if (!Number.isInteger(minQty) || minQty < 2) errors.push('rule.minQty must be an integer >= 2');
      const numbers = quoteNumbers(cited);
      if (kind === 'fixed') {
        const cents = Number(rule.unitPriceCents);
        if (!Number.isInteger(cents) || cents <= 0) {
          errors.push('rule.unitPriceCents must be a positive integer');
        } else if (!numbers.has(cents / 100)) {
          errors.push(`price ${(cents / 100).toFixed(2)} does not appear in the quote`);
        }
        normalizedRule = { kind, minQty, unitPriceCents: cents, percent: null };
      } else if (kind === 'percent') {
        const percent = Number(rule.percent);
        if (!Number.isFinite(percent) || percent <= 0 || percent >= 100) {
          errors.push('rule.percent must be between 0 and 100');
        } else if (!numbers.has(percent)) {
          errors.push(`percent ${percent} does not appear in the quote`);
        }
        normalizedRule = { kind, minQty, unitPriceCents: null, percent };
      }
      if (Number.isInteger(minQty) && !numbers.has(minQty)) {
        errors.push(`minQty ${minQty} does not appear in the quote`);
      }
    }
  } else if (dealType === 'bundle') {
    if (!rule || typeof rule !== 'object') {
      errors.push('bundle requires a rule');
    } else {
      const minDistinct = Number(rule.minDistinct);
      const cents = Number(rule.unitPriceCents);
      if (!Number.isInteger(minDistinct) || minDistinct < 2) {
        errors.push('rule.minDistinct must be an integer >= 2');
      }
      if (!Number.isInteger(cents) || cents <= 0) {
        errors.push('rule.unitPriceCents must be a positive integer');
      }
      const numbers = quoteNumbers(cited);
      if (Number.isInteger(minDistinct) && !numbers.has(minDistinct)) {
        errors.push(`minDistinct ${minDistinct} does not appear in the quote`);
      }
      if (Number.isInteger(cents) && cents > 0 && !numbers.has(cents / 100)) {
        errors.push(`price ${(cents / 100).toFixed(2)} does not appear in the quote`);
      }
      normalizedRule = { kind: 'bundle', minDistinct, unitPriceCents: cents };
    }
  } else if (dealType === 'gift-threshold') {
    if (!rule || typeof rule !== 'object') {
      errors.push('gift-threshold requires a rule');
    } else {
      const cents = Number(rule.thresholdCents);
      const gift = normalizeText(rule.gift);
      if (!Number.isInteger(cents) || cents <= 0) {
        errors.push('rule.thresholdCents must be a positive integer');
      } else if (!quoteNumbers(cited).has(cents / 100)) {
        errors.push(`threshold ${(cents / 100).toFixed(2)} does not appear in the quote`);
      }
      if (!gift) errors.push('rule.gift is required');
      else if (!cited.includes(gift.toLowerCase())) errors.push('rule.gift does not appear in the quote');
      normalizedRule = { kind: 'gift-threshold', thresholdCents: cents, gift };
    }
  } else if (rule) {
    errors.push(`${dealType} must not carry a rule`);
  }

  return { ok: errors.length === 0, errors, rule: normalizedRule, question: normalizedQuestion };
}

export function pendingDeals(db) {
  const rows = db.prepare(`
    SELECT sr.id, sr.promo_text, sr.title, s.slug
    FROM source_runs sr
    JOIN sources s ON s.id = sr.source_id
    WHERE sr.complete = 1 AND sr.promo_text IS NOT NULL AND sr.promo_text <> ''
      AND sr.deal_type IS NULL
    ORDER BY sr.id
  `).all();
  const groups = new Map();
  for (const row of rows) {
    const hash = promoHash(row.promo_text);
    const group = groups.get(hash) || {
      promoHash: hash, promoText: row.promo_text, titles: [], sourceRunIds: [], slugs: [],
    };
    group.sourceRunIds.push(row.id);
    if (row.title && !group.titles.includes(row.title)) group.titles.push(row.title);
    if (row.slug && !group.slugs.includes(row.slug)) group.slugs.push(row.slug);
    groups.set(hash, group);
  }
  return [...groups.values()];
}

export function reviewDeals(db) {
  const rows = db.prepare(`
    SELECT sr.id, sr.promo_text, sr.title, sr.deal_evidence, s.slug
    FROM source_runs sr
    JOIN sources s ON s.id = sr.source_id
    WHERE sr.deal_type = 'needs-review'
    ORDER BY sr.id
  `).all();
  const groups = new Map();
  for (const row of rows) {
    const hash = promoHash(row.promo_text);
    const evidence = (() => {
      try { return JSON.parse(row.deal_evidence || '{}'); } catch { return {}; }
    })();
    const group = groups.get(hash) || {
      promoHash: hash, promoText: row.promo_text, question: evidence.question ?? null,
      quote: evidence.quote ?? null, titles: [], sourceRunIds: [], slugs: [],
    };
    group.sourceRunIds.push(row.id);
    if (row.title && !group.titles.includes(row.title)) group.titles.push(row.title);
    if (row.slug && !group.slugs.includes(row.slug)) group.slugs.push(row.slug);
    groups.set(hash, group);
  }
  return [...groups.values()];
}

export function applyDeal(db, { sourceRunId = null, promoHash: hash = null, dealType, rule = null,
  quote, question = null, confidence = null, model = null }) {
  let ids = [];
  if (sourceRunId != null) {
    ids = [Number(sourceRunId)];
  } else if (hash) {
    ids = db.prepare(`
      SELECT id, promo_text FROM source_runs
      WHERE (deal_type IS NULL OR deal_type = 'needs-review') AND promo_text IS NOT NULL
    `).all()
      .filter(row => promoHash(row.promo_text) === hash)
      .map(row => row.id);
  }
  if (!ids.length) return { applied: 0, skipped: [{ error: 'no pending source run matched' }] };

  const applied = [];
  const skipped = [];
  for (const id of ids) {
    const run = db.prepare('SELECT promo_text FROM source_runs WHERE id = ?').get(id);
    if (!run) {
      skipped.push({ sourceRunId: id, errors: ['source run not found'] });
      continue;
    }
    const check = validateDeal({ promoText: run.promo_text, dealType, rule, quote, question, confidence });
    if (!check.ok) {
      skipped.push({ sourceRunId: id, errors: check.errors });
      continue;
    }
    db.prepare('DELETE FROM tier_rules WHERE source_run_id = ?').run(id);
    if (dealType === 'quantity-tier') {
      insertTierRule(db, {
        sourceRunId: id,
        minQty: check.rule.minQty,
        maxQty: null,
        unitPriceCents: check.rule.kind === 'fixed' ? check.rule.unitPriceCents : null,
        kind: check.rule.kind,
        evidence: {
          source: 'agent', quote: normalizeText(quote), confidence, model,
          percent: check.rule.percent,
        },
      });
    }
    db.prepare(`UPDATE source_runs
                SET deal_type = ?, deal_rule = ?, deal_source = 'agent', deal_evidence = ?
                WHERE id = ?`)
      .run(dealType, check.rule == null ? null : JSON.stringify(check.rule),
        JSON.stringify({
          quote: normalizeText(quote), question: check.question, confidence, model,
        }), id);
    applied.push(id);
  }
  return { applied: applied.length, sourceRunIds: applied, skipped };
}
