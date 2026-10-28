#!/usr/bin/env node
// Writes decoded CigarPage cart prices to decoded/<page-slug>.txt and maintains
// decoded/index.json, the manifest the userscript reads from GitHub.
//
// Usage:
//   node write-decoded.mjs write --url <page-url> --rows <rows.json>
//       [--captured YYYY-MM-DD] [--out <decoded-dir>] [--repo <repo-root>]
//   node write-decoded.mjs rebuild-index [--out <decoded-dir>]
//
// rows.json is an array of:
//   { name, pack, pagePrice, cartPrice, discount? }
// where prices accept numbers or "$12.34" strings and discount is an optional
// percent number (computed from the prices when omitted).
//
// The file format is documented in the header it writes. Rows are kept in the
// order given (page order), aligned with space padding before each tab so the
// file stays readable while every cell is unambiguous after splitting on tabs.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..');

const COLUMNS_HEADER = 'Name | Pack | Page $ | Discount % | Cart $ (tab-separated)';

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) fail(`Unexpected argument: ${token}`);
    const name = token.slice(2);
    const value = rest[i + 1];
    if (value === undefined || value.startsWith('--')) fail(`Missing value for --${name}`);
    options[name] = value;
    i++;
  }
  return { mode, options };
}

function parseMoney(value, label) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const cleaned = value.replace(/[$\s,]/g, '');
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  fail(`Invalid price for ${label}: ${JSON.stringify(value)}`);
}

function formatMoney(value) {
  return '$' + value.toFixed(2);
}

function formatDiscount(value) {
  return value.toFixed(1) + '%';
}

function slugFromUrl(rawUrl) {
  let pathname;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    fail(`Not a valid URL: ${rawUrl}`);
  }
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 0) fail(`URL has no page name: ${rawUrl}`);
  return decodeURIComponent(parts[parts.length - 1]);
}

function cleanCell(value, label) {
  const text = String(value ?? '').trim();
  if (/[\t\r\n]/.test(text)) fail(`${label} contains a tab or newline: ${JSON.stringify(text)}`);
  return text;
}

function normalizeRows(rawRows) {
  if (!Array.isArray(rawRows) || rawRows.length === 0) fail('Rows must be a non-empty array');
  // Rows where the site itself carries no name (empty .cigar-alt-name) can
  // never be matched by the userscript, so they are skipped and reported.
  // Duplicate name+pack pairs keep the last occurrence so a retried item
  // replaces its earlier row instead of duplicating it.
  const byKey = new Map();
  let skipped = 0;
  rawRows.forEach((row, index) => {
    const label = `row ${index + 1}`;
    const name = cleanCell(row.name, `${label} name`);
    if (!name) {
      console.error(`Skipping ${label}: empty name`);
      skipped++;
      return;
    }
    const pack = cleanCell(row.pack, `${label} pack`) || '-';
    const pagePrice = parseMoney(row.pagePrice, `${label} pagePrice`);
    const cartPrice = parseMoney(row.cartPrice, `${label} cartPrice`);
    if (pagePrice <= 0) fail(`${label} pagePrice must be positive`);
    let discount = row.discount;
    if (discount === undefined || discount === null || discount === '') {
      discount = (1 - cartPrice / pagePrice) * 100;
    } else {
      discount = parseMoney(discount, `${label} discount`);
    }
    byKey.set(name + '\u0000' + pack, { name, pack, pagePrice, cartPrice, discount });
  });
  const rows = [...byKey.values()];
  if (rows.length === 0) fail('No usable rows (every row had an empty name)');
  return { rows, skipped };
}

function formatFile({ url, captured, rows }) {
  const cells = rows.map(row => [
    row.name,
    row.pack,
    formatMoney(row.pagePrice),
    formatDiscount(row.discount),
    formatMoney(row.cartPrice),
  ]);
  const minWidths = [4, 4, 6, 8, 0];
  const widths = minWidths.map((min, column) =>
    Math.max(min, ...cells.map(cell => cell[column].length)));
  const lines = cells.map(cell =>
    cell
      .map((value, column) => (column === cell.length - 1 ? value : value.padEnd(widths[column])))
      .join('\t'));
  return [
    '# CigarPage decoded cart prices',
    `# page:     ${url}`,
    `# captured: ${captured}`,
    `# columns:  ${COLUMNS_HEADER}`,
    ...lines,
    '',
  ].join('\n');
}

function readHeader(filePath) {
  const text = readFileSync(filePath, 'utf8');
  const page = /^#\s*page:\s*(\S.*)$/m.exec(text);
  const captured = /^#\s*captured:\s*(\S.*)$/m.exec(text);
  return {
    page: page ? page[1].trim() : null,
    captured: captured ? captured[1].trim() : null,
  };
}

function readIndex(indexPath) {
  if (!existsSync(indexPath)) return { files: [] };
  try {
    const parsed = JSON.parse(readFileSync(indexPath, 'utf8'));
    return { files: Array.isArray(parsed.files) ? parsed.files : [] };
  } catch {
    fail(`decoded/index.json is not valid JSON: ${indexPath}`);
  }
}

function writeIndex(indexPath, files) {
  files.sort((a, b) => a.page.localeCompare(b.page));
  writeFileSync(indexPath, JSON.stringify({ files }, null, 2) + '\n', 'utf8');
}

function upsertEntry(files, entry) {
  const rest = files.filter(item => item.page !== entry.page);
  rest.push(entry);
  return rest;
}

function rebuildIndex(decodedDir) {
  const indexPath = path.join(decodedDir, 'index.json');
  const entries = [];
  for (const name of readdirSync(decodedDir)) {
    if (!name.endsWith('.txt')) continue;
    const { page, captured } = readHeader(path.join(decodedDir, name));
    if (!page) {
      console.error(`Skipping ${name}: no "# page:" header`);
      continue;
    }
    // The manifest key is the page slug (the URL's last path segment), not the
    // full URL, so the userscript can match it against location.pathname.
    let slug = name.replace(/\.txt$/, '');
    try {
      const parts = new URL(page).pathname.split('/').filter(Boolean);
      if (parts.length) slug = decodeURIComponent(parts[parts.length - 1]);
    } catch {}
    entries.push({ page: slug, url: page, file: name, captured });
  }
  writeIndex(indexPath, entries);
  return entries;
}

function runWrite(options) {
  const url = options.url || fail('write requires --url');
  const rowsPath = options.rows || fail('write requires --rows');
  const repoRoot = path.resolve(options.repo || DEFAULT_REPO_ROOT);
  const decodedDir = path.resolve(options.out || path.join(repoRoot, 'decoded'));
  const captured = options.captured || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(captured)) fail(`Invalid --captured date: ${captured}`);
  if (!existsSync(rowsPath)) fail(`Rows file not found: ${rowsPath}`);

  const { rows, skipped } = normalizeRows(JSON.parse(readFileSync(rowsPath, 'utf8')));
  const slug = slugFromUrl(url);
  const fileName = `${slug}.txt`;
  mkdirSync(decodedDir, { recursive: true });
  const filePath = path.join(decodedDir, fileName);
  writeFileSync(filePath, formatFile({ url, captured, rows }), 'utf8');

  const indexPath = path.join(decodedDir, 'index.json');
  const files = upsertEntry(readIndex(indexPath).files, {
    page: slug,
    url,
    file: fileName,
    captured,
  });
  writeIndex(indexPath, files);

  return { ok: true, file: filePath, rows: rows.length, skipped, index: indexPath };
}

function runRebuild(options) {
  const repoRoot = path.resolve(options.repo || DEFAULT_REPO_ROOT);
  const decodedDir = path.resolve(options.out || path.join(repoRoot, 'decoded'));
  if (!existsSync(decodedDir)) fail(`Decoded directory not found: ${decodedDir}`);
  const entries = rebuildIndex(decodedDir);
  return { ok: true, index: path.join(decodedDir, 'index.json'), files: entries.length };
}

const { mode, options } = parseArgs(process.argv.slice(2));
let result;
switch (mode) {
  case 'write':
    result = runWrite(options);
    break;
  case 'rebuild-index':
    result = runRebuild(options);
    break;
  default:
    fail('Usage: write-decoded.mjs write --url <url> --rows <rows.json> | rebuild-index');
}
console.log(JSON.stringify(result));
