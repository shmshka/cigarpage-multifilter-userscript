// Crop the floating filter panel region from the authentic screenshots using Playwright's
// canvas in a headless page (avoids needing image libs). Saves clean panel PNGs.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(__dirname, 'shots');

const crops = [
  // [source, name, x, y, w, h]  (panel at left=1180, top=150, w=284, h=401; pad a little)
  ['panel-general.png', 'panel-general-crop.png', 1174, 144, 296, 413],
  ['panel-brand.png',   'panel-brand-crop.png',   1174, 144, 296, 413],
  ['filter-produced-after.png', 'panel-filtered-crop.png', 1174, 144, 296, 413],
  // Product-listing region (x=368, y=702, w=864) from BEFORE and AFTER filtering
  ['panel-general.png', 'list-before.png', 360, 600, 880, 329],
  ['filter-produced-after.png', 'list-after.png', 360, 600, 880, 329],
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1904, height: 929 } });
await page.setContent('<body style="margin:0"></body>');

for (const [src, out, x, y, w, h] of crops) {
  const b64 = fs.readFileSync(path.join(shots, src)).toString('base64');
  await page.evaluate(async ({ b64, x, y, w, h }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, x, y, w, h, 0, 0, w, h);
    document.title = 'done';
    window.__out = canvas.toDataURL('image/png');
  }, { b64, x, y, w, h });
  const dataUrl = await page.evaluate(() => window.__out);
  const data = dataUrl.split(',')[1];
  fs.writeFileSync(path.join(shots, out), Buffer.from(data, 'base64'));
  console.log('cropped', out);
}

await browser.close();
