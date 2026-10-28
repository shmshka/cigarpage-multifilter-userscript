// Small shared helpers. Kept dependency-free so the collector runs on the
// Node that ships with the machine.

export function nowIso() {
  return new Date().toISOString();
}

export function normalizeUrl(raw) {
  const url = new URL(raw);
  url.hash = '';
  url.search = '';
  url.hostname = url.hostname.toLowerCase();
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname === '') pathname = '/';
  url.pathname = pathname;
  return url.toString();
}

export function slugFromUrl(raw) {
  const pathname = new URL(raw).pathname;
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 0) throw new Error(`URL has no page name: ${raw}`);
  return decodeURIComponent(parts[parts.length - 1]);
}

// "Special Price: $1,234.50" / "$19.99" / 19.99 -> 1999
export function toCents(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100);
  const text = String(value);
  // Prefer the first dollar amount: "2 for $25.00" is 2500, not 200.
  const dollar = text.match(/\$\s*(-?\d[\d,]*(?:\.\d+)?)/);
  const match = dollar || text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  return Math.round(parseFloat(String(match[0]).replace(/[$,]/g, '')) * 100);
}

export function fromCents(cents) {
  if (cents == null) return null;
  return cents / 100;
}

export function money(cents) {
  if (cents == null) return null;
  return '$' + (cents / 100).toFixed(2);
}

export function asInt(value) {
  if (value == null || value === '') return null;
  const n = Number.parseInt(String(value).replace(/[^\d-]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
}
