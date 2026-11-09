// Finds active sale pages from the public hubs and the manual list. The
// product sitemap is deliberately not used: it contains product pages, not
// deal pages, and none of the active sales appeared in it.
//
// Discovery is bounded by the configured hubs. The skill documents that
// boundary instead of claiming every email-only page is covered.

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { LIST_LINKS_SOURCE, PAGE_INFO_SOURCE } from './page-scripts.mjs';
import { normalizeUrl, slugFromUrl } from './util.mjs';

export const DEFAULT_HUBS = [
  'https://www.cigarpage.com/',
  'https://www.cigarpage.com/deals',
];

export function loadSourcesConfig(configPath) {
  if (!configPath || !existsSync(configPath)) return { hubs: DEFAULT_HUBS, manual: [] };
  const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  return {
    hubs: Array.isArray(parsed.hubs) && parsed.hubs.length ? parsed.hubs : DEFAULT_HUBS,
    manual: Array.isArray(parsed.manual) ? parsed.manual : [],
  };
}

function manualEntry(entry) {
  if (typeof entry === 'string') return { url: entry, label: null };
  if (!entry || !entry.url) return null;
  return { url: entry.url, label: entry.label || null };
}

async function domPageInfo(client, url) {
  try {
    await client.nav(url);
    await client.wait('settle', 8);
    return await client.evalJS(`(() => {
      const html = document.documentElement.innerHTML;
      const init = html.match(/GroupedLoader\\.init\\(\\s*['"][^'"]+['"]\\s*,\\s*['"]?(\\d+)['"]?/);
      const text = document.body ? document.body.innerText : '';
      return {
        status: 200,
        finalUrl: location.href,
        title: document.title,
        challenge: /just a moment|verify you are human|attention required|checking your browser/i.test(text),
        dealGroupId: init ? init[1] : null,
        dealCode: null,
      };
    })()`);
  } catch {
    return null;
  }
}

export async function discoverSources(client, {
  configPath = null,
  explicitUrls = [],
  hubs = null,
} = {}) {
  const config = loadSourcesConfig(configPath);
  const candidates = new Map();

  const add = (rawUrl, discoveredFrom, label = null) => {
    let url;
    try { url = normalizeUrl(rawUrl); } catch { return; }
    if (candidates.has(url)) return;
    candidates.set(url, { url, discoveredFrom, label });
  };

  for (const url of explicitUrls) add(url, 'urls');
  for (const entry of config.manual.map(manualEntry).filter(Boolean)) add(entry.url, 'manual', entry.label);

  const hubList = hubs || config.hubs;
  const linkResult = await client.evalJS(`${LIST_LINKS_SOURCE}(${JSON.stringify(hubList)})`);
  const linkResults = Array.isArray(linkResult) ? linkResult : (linkResult && linkResult.links) || [];
  const hubErrors = Array.isArray(linkResult) ? [] : (linkResult && linkResult.errors) || [];
  const hubByFinal = new Map();
  for (const link of linkResults) {
    const fromDeals = /\/deals\b/i.test(link.hub || '');
    add(link.url, fromDeals ? 'deals' : 'homepage', link.text || null);
    hubByFinal.set(link.url, link.hub);
  }

  const sources = [];
  const rejected = [];
  const discoveryErrors = [];
  const seenGroups = new Map();
  for (const candidate of candidates.values()) {
    let info;
    try {
      info = await client.evalJS(`${PAGE_INFO_SOURCE}(${JSON.stringify(candidate.url)})`);
    } catch (error) {
      const reason = String(error && error.message || error);
      rejected.push({ url: candidate.url, reason });
      discoveryErrors.push({ url: candidate.url, reason });
      continue;
    }
    if (info && (info.challenge || [403, 429, 503].includes(info.status))) {
      // The validation fetch can be challenged while a normal navigation
      // succeeds; read the live DOM so a non-sale page is rejected instead of
      // being retried as an error on every run.
      const viaDom = await domPageInfo(client, candidate.url);
      if (viaDom && !viaDom.challenge) info = viaDom;
    }
    if (!info || !info.dealGroupId) {
      const status = info && info.status;
      const reason = 'no GroupedLoader.init deal group';
      rejected.push({ url: candidate.url, status, title: info && info.title, reason });
      if (info && info.challenge) {
        discoveryErrors.push({ url: candidate.url, status, reason: 'Cloudflare challenge' });
      } else if (status === 403 || status === 429 || (status && status >= 500)) {
        discoveryErrors.push({ url: candidate.url, status, reason: `HTTP ${status}` });
      }
      continue;
    }
    const finalUrl = normalizeUrl(info.finalUrl || candidate.url);
    const groupId = String(info.dealGroupId);
    if (seenGroups.has(groupId)) {
      rejected.push({ url: candidate.url, reason: `same deal group as ${seenGroups.get(groupId)}` });
      continue;
    }
    seenGroups.set(groupId, finalUrl);
    sources.push({
      url: finalUrl,
      requestedUrl: candidate.url,
      slug: slugFromUrl(finalUrl),
      title: info.title || null,
      status: info.status ?? null,
      dealGroupId: groupId,
      dealCode: info.dealCode || null,
      discoveredFrom: candidate.discoveredFrom,
      label: candidate.label,
    });
  }

  return {
    sources,
    rejected,
    hubErrors,
    discoveryErrors,
    hubs: hubList,
    boundaries: {
      hubs: hubList,
      manual: config.manual.length,
      note: 'Only pages reachable from these hubs plus the manual list are discovered.',
    },
  };
}
