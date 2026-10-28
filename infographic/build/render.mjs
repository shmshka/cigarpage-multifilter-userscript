// Shared build helpers: read screenshots as base64 data URLs for embedding into HTML slides.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SHOTS = path.join(__dirname, 'shots2');
export const FONTS = path.join(__dirname, 'fonts');
export const OUT = path.join(__dirname, '..', 'out');
fs.mkdirSync(OUT, { recursive: true });

export function imgDataUrl(name) {
  const buf = fs.readFileSync(path.join(SHOTS, name));
  return 'data:image/png;base64,' + buf.toString('base64');
}

export function fontDataUrl(name) {
  const buf = fs.readFileSync(path.join(FONTS, name));
  return 'data:font/woff2;base64,' + buf.toString('base64');
}

export async function renderSlide(html, outName, width = 1600, height = 1600) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, outName), clip: { x: 0, y: 0, width, height } });
  await browser.close();
  return path.join(OUT, outName);
}
