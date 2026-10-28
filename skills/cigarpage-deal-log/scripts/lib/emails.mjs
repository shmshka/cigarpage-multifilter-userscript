// Thunderbird mbox parsing and email sale-link discovery.
//
// The CigarPage mbox is a normal "From " separated mailbox. Messages are
// quoted-printable HTML in practice, with sale links hidden behind
// trk.sitevibes.io redirects. We parse every message, log its links, and only
// resolve links the email log has not checked yet.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { normalizeUrl } from './util.mjs';

const TRACKING_HOST = /(^|\.)sitevibes\.io$/i;
const DIRECT_HOST = /(^|\.)cigarpage\.com$/i;
const SKIP_DIRECT = /^\/(customer|checkout|catalog|media|js|skin|brands|contact|page-plus|rewardpoints)(\/|$)/i;

export function decodeQuotedPrintable(value) {
  return String(value)
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function cleanUrl(value) {
  return String(value)
    .replace(/&amp;/gi, '&')
    .replace(/[.,;:!?)\]}'"]+$/g, '')
    .trim();
}

function headerMap(raw) {
  const withoutFrom = raw.replace(/^From .*\r?\n/, '');
  const split = withoutFrom.search(/\r?\n\r?\n/);
  if (split < 0) return { headers: {}, body: withoutFrom };
  const headerText = withoutFrom.slice(0, split).replace(/\r?\n[ \t]+/g, ' ');
  const headers = {};
  for (const line of headerText.split(/\r?\n/)) {
    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (!match) continue;
    const key = match[1].trim().toLowerCase();
    headers[key] = headers[key] ? `${headers[key]} ${match[2].trim()}` : match[2].trim();
  }
  return { headers, body: withoutFrom.slice(split).replace(/^\r?\n\r?\n/, '') };
}

export function classifyEmailLink(rawUrl) {
  let url;
  try { url = new URL(cleanUrl(rawUrl)); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase();
  if (DIRECT_HOST.test(host)) {
    if (!/\.html?$/i.test(url.pathname) && !/^\/easteregg/i.test(url.pathname)) return null;
    if (SKIP_DIRECT.test(url.pathname)) return null;
    return { kind: 'direct', url: normalizeUrl(url.toString()) };
  }
  if (TRACKING_HOST.test(host) && !/^(cdn|manage|unsubscribe)\./i.test(host)) {
    return { kind: 'tracking', url: url.toString() };
  }
  if (/^email\.cigarpage\.com$/i.test(host)) {
    return { kind: 'tracking', url: url.toString() };
  }
  return null;
}

function urlsInText(text) {
  const found = [];
  const regex = /https?:\/\/[^\s"'<>]+/gi;
  let match;
  while ((match = regex.exec(text))) {
    const classified = classifyEmailLink(match[0]);
    if (classified) found.push(classified);
  }
  return found;
}

export function parseMbox(filePath) {
  const text = readFileSync(filePath, 'utf8');
  const starts = [...text.matchAll(/^From .*\r?$/gm)].map(match => match.index);
  const chunks = [];
  if (!starts.length) {
    chunks.push(text);
  } else {
    for (let i = 0; i < starts.length; i++) {
      chunks.push(text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : undefined));
    }
  }

  const messages = [];
  for (const raw of chunks) {
    if (!raw.trim()) continue;
    const { headers, body } = headerMap(raw);
    const messageId = (headers['message-id'] || '').replace(/^<|>$/g, '').trim();
    const rawHash = createHash('sha256').update(raw).digest('hex');
    const messageKey = messageId || rawHash;
    const decoded = decodeQuotedPrintable(raw);
    let bodyText = decoded;
    if (/base64/i.test(headers['content-transfer-encoding'] || '')) {
      try {
        const decodedBody = Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
        bodyText = `${decoded}\n${decodedBody}`;
      } catch {}
    }
    const links = new Map();
    for (const link of urlsInText(bodyText)) links.set(link.url, link);
    messages.push({
      messageKey,
      rawHash,
      subject: headers.subject || null,
      sender: headers.from || null,
      sentAt: headers.date || null,
      links: [...links.values()],
    });
  }
  return messages;
}

export async function resolveTrackingLink(rawUrl, { timeoutMs = 20000 } = {}) {
  let current = rawUrl;
  try {
    for (let hop = 0; hop < 6; hop++) {
      const response = await fetch(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CigarPageDealLog/1.0' },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return { finalUrl: current, httpStatus: response.status };
        try {
          const resolved = new URL(location, current);
          if (resolved.username || resolved.password) {
            return { finalUrl: resolved.toString(), httpStatus: response.status };
          }
          current = resolved.toString();
        } catch {
          return { finalUrl: location, httpStatus: response.status };
        }
        continue;
      }
      return { finalUrl: current, httpStatus: response.status };
    }
    return { finalUrl: current, httpStatus: 0, error: 'too many redirects' };
  } catch (error) {
    return { error: String(error && error.message || error) };
  }
}

export async function resolveEmailLink(link, options = {}) {
  if (link.kind === 'direct') return { finalUrl: link.url, httpStatus: 200 };
  const resolved = await resolveTrackingLink(link.url, options);
  if (resolved.error) return resolved;
  const classified = classifyEmailLink(resolved.finalUrl);
  if (!classified || classified.kind !== 'direct') {
    return { ...resolved, finalUrl: resolved.finalUrl, candidate: false };
  }
  return { ...resolved, finalUrl: classified.url, candidate: true };
}
