// Generate the 4-slide infographic (humble, screenshot-driven) as HTML and render to PNG.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imgDataUrl, fontDataUrl, renderSlide } from './render.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fonts = {
  regular: fontDataUrl('inter-regular.woff2'),
  semibold: fontDataUrl('inter-semibold.woff2'),
  bold: fontDataUrl('inter-bold.woff2'),
  extrabold: fontDataUrl('inter-extrabold.woff2'),
};

let css = fs.readFileSync(path.join(__dirname, 'design.css'), 'utf8');
css = css.replace('url(REGULAR)', `url(${fonts.regular})`);
css = css.replace('url(SEMIBOLD)', `url(${fonts.semibold})`);
css = css.replace('url(BOLD)', `url(${fonts.bold})`);
css = css.replace('url(EXTRA)', `url(${fonts.extrabold})`);

const s = {
  general: imgDataUrl('panel-general.png'),
  brand: imgDataUrl('panel-brand.png'),
  priceSet: imgDataUrl('panel-price-set.png'),
  ctxMenu: imgDataUrl('panel-contextmenu.png'),
  details: imgDataUrl('panel-details.png'),
  gridBefore: imgDataUrl('grid-before.png'),
  gridAfterBrand: imgDataUrl('grid-after-brand.png'),
};

function html(body) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`;
}

const GH = 'https://github.com/shmshka/cigarpage-multifilter-userscript';
const GH_TEXT = 'github.com/shmshka/cigarpage-multifilter-userscript';
const PP = 'https://www.paypal.me/shmshka';
const PP_TEXT = 'paypal.me/shmshka';

function footer() {
  return `<div class="footer">
    <span class="footer-left"><a href="${GH}" target="_blank" rel="noopener">${GH_TEXT}</a></span>
    <span class="footer-right">Tip me a cigar? <a href="${PP}" target="_blank" rel="noopener">${PP_TEXT}</a></span>
  </div>`;
}

// Slide 1: What this is
const slide1 = html(`
<div class="slide">
  <div class="brand"><div class="logo">C</div><div>CigarPage<small>Multi-Filter</small></div></div>

  <div style="margin-top:28px">
    <div class="kicker">What's the problem?</div>
    <h1>I got tired of <span class="accent">scrolling past 179 rows</span> of cigars to find the ones I want.</h1>
    <p class="lede" style="font-size:21px; margin-top:18px">So I made a small userscript for cigarpage.com. It puts a floating panel in the corner that narrows the page down to whatever I actually want to buy. No account, no tracking — it just runs in your browser.</p>
  </div>

  <div class="screenshot" style="max-width:400px; margin:24px auto 0">
    <img src="${s.general}" alt="Floating filter panel with Price, Gauge, Length sliders">
  </div>
  <div class="caption" style="max-width:400px; margin-left:auto; margin-right:auto">The panel lives in the corner, out of the way. Drag it wherever you like.</div>

  <p class="lede" style="font-size:21px; text-align:center; margin-top:24px">I know this will be helpful for others, so I'm sharing it with the community.</p>

  <div class="grid cols-3" style="margin-top:22px">
    <div class="card" style="text-align:center; padding:16px 12px"><h3 style="font-size:19px">Runs on Tampermonkey</h3><p style="font-size:17px">Works in Chrome, Edge, Firefox, Brave</p></div>
    <div class="card" style="text-align:center; padding:16px 12px"><h3 style="font-size:19px">Only cigarpage.com</h3><p style="font-size:17px">Doesn't touch any other site</p></div>
    <div class="card" style="text-align:center; padding:16px 12px"><h3 style="font-size:19px">Free &amp; local</h3><p style="font-size:17px">Everything stays on your machine</p></div>
  </div>

  ${footer()}
</div>
`);

// Slide 2: How you filter (brand + ranges)
const slide2 = html(`
<div class="slide">
  <div class="brand"><div class="logo">C</div><div>CigarPage<small>Multi-Filter</small></div></div>

  <div class="kicker" style="margin-top:28px">How it helps</div>
  <h2 style="margin-top:6px">Filter the way you actually shop</h2>
  <p class="lede" style="font-size:21px; margin-top:12px">Two tabs do most of the work. The count at the top tells you how many cigars are still shown.</p>

  <div class="grid cols-2" style="margin-top:24px; gap:20px; align-items:start">
    <div>
      <div class="screenshot" style="max-width:440px; margin:0 auto"><img src="${s.brand}" alt="Brand tab checkbox list with visible/total counts"></div>
      <div class="caption">The <b>Brand</b> tab — tick the brands you want. Each shows <b>visible / total</b> so you know what you'll get.</div>
    </div>
    <div>
      <div class="screenshot" style="max-width:440px; margin:0 auto"><img src="${s.priceSet}" alt="Price range slider set to a minimum"></div>
      <div class="caption">The <b>General</b> tab — price, gauge and length sliders. Here a <b>$11.50</b> minimum cut 179 down to <b>20</b>.</div>
    </div>
  </div>

  <div class="band" style="margin-top:20px">
    <b>Why I built the sliders:</b> setting price limits and a size window narrows it to the sticks I'd actually smoke (and can actually afford), without hunting through every page.
  </div>

  <div class="grid cols-2" style="margin-top:18px">
    <div class="card" style="padding:16px 20px"><h3 style="font-size:18px">Packaging too</h3><p style="font-size:16px">A third tab groups how many cigars come in a pack, so you can separate singles from boxes of 10 or 20.</p></div>
    <div class="card" style="padding:16px 20px"><h3 style="font-size:18px">One brand per cigar</h3><p style="font-size:16px">Sub-brands are grouped under their parent house, so each cigar only counts once.</p></div>
  </div>

  ${footer()}
</div>
`);

// Slide 3: Before / after (brand + price)
const slide3 = html(`
<div class="slide">
  <div class="brand"><div class="logo">C</div><div>CigarPage<small>Multi-Filter</small></div></div>

  <div class="kicker" style="margin-top:28px">What it looks like</div>
  <h2 style="margin-top:6px">Uncheck one box and the list changes</h2>

  <p class="hint" style="margin-top:22px">Before: the first rows are <b>ACID</b> (one brand, several copies).</p>
  <div class="screenshot" style="margin-top:12px"><img src="${s.gridBefore}" alt="Product list showing ACID cigars"></div>
  <div class="grid cols-2 align-center" style="margin:8px 0 0">
    <div style="text-align:center; font-size:30px; font-weight:800; color:var(--accent)">179</div>
    <div class="hint" style="text-align:right">all rows shown</div>
  </div>

  <div style="margin:22px 0; display:flex; align-items:center; gap:16px">
    <div style="flex:1; height:2px; background:var(--line)"></div>
    <div class="arrow">↓</div>
    <div style="flex:1; height:2px; background:var(--line)"></div>
  </div>

  <p class="hint">After unchecking that brand in the panel: the ACID rows are gone.</p>
  <div class="screenshot" style="margin-top:12px"><img src="${s.gridAfterBrand}" alt="Product list without the unchecked brand"></div>
  <div class="grid cols-2 align-center" style="margin:8px 0 0">
    <div style="text-align:center; font-size:30px; font-weight:800; color:var(--green)">174</div>
    <div class="hint" style="text-align:right">that brand removed</div>
  </div>

  <div class="band" style="margin-top:26px">
    Set a price floor and it shrinks even more — that's the whole point. Too many rows, not enough cigars worth your money.
  </div>

  ${footer()}
</div>
`);

// Slide 4: The extras (context menu, details) + install
const slide4 = html(`
<div class="slide">
  <div class="brand"><div class="logo">C</div><div>CigarPage<small>Multi-Filter</small></div></div>

  <div class="kicker" style="margin-top:28px">A few extras I added</div>
  <h2 style="margin-top:6px">Hide brands you never buy &amp; see what's available</h2>

  <div class="grid cols-2" style="margin-top:28px; gap:22px; align-items:start">
    <div>
      <div class="screenshot"><img src="${s.ctxMenu}" alt="Right-click context menu with Focus / Hide options"></div>
      <div class="caption">Right-click a brand for <b>Focus</b>, or <b>Hide Always</b> / <b>Hide When Not Bundled</b>.</div>
    </div>
    <div>
      <div class="screenshot"><img src="${s.details}" alt="Details button expanded"></div>
      <div class="caption"><b>Details</b> opens the blend info (origin, wrapper, filler) without leaving the page.</div>
    </div>
  </div>

  <div class="grid cols-2" style="margin-top:24px">
    <div class="card" style="padding:18px 20px">
      <h3 style="font-size:19px">It remembers your setup</h3>
      <p style="font-size:17px">Filters, panel position and text size are saved between visits.</p>
    </div>
    <div class="card" style="padding:18px 20px">
      <h3 style="font-size:19px">Copy what's shown</h3>
      <p style="font-size:17px">Copies the visible list (name + size) to compare or share.</p>
    </div>
  </div>

  <div class="band" style="margin-top:24px">
    <b>To install:</b> add the Tampermonkey extension, create a new script, paste the source, save. Open any cigarpage.com deal page and the panel appears. That's it.
  </div>

  ${footer()}
</div>
`);

const slides = [
  ['01-intro.png', slide1],
  ['02-filtering.png', slide2],
  ['03-before-after.png', slide3],
  ['04-extras.png', slide4],
];

for (const [name, body] of slides) {
  const out = await renderSlide(body, name, 1080, 1350);
  console.log('rendered', out);
}
console.log('ALL DONE');
