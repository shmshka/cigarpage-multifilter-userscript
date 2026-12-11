# CigarPage Multi-Filter

A free userscript that adds a floating filter panel to
[cigarpage.com](https://www.cigarpage.com), so a long sale page becomes a short
list of cigars you actually want to buy. It also loads the whole listing for
you — no scrolling through 12-at-a-time pages — and can show what each cigar
really costs in your cart, not just the price on the page.

Everything runs in your browser. There is no account, nothing is sent anywhere,
and the script never buys anything.

## Install

1. Install a userscript manager: [Violentmonkey](https://violentmonkey.github.io/),
   [Tampermonkey](https://www.tampermonkey.net/), or similar.
2. Open the [raw script](https://github.com/shmshka/cigarpage-multifilter-userscript/raw/main/cigarpage-filter.user.js)
   and click **Install**.
3. Open any CigarPage sale or listing page. The panel appears in the corner.

Your browser checks for updates automatically through the manager.

## What it does

- **Filters** by price (per package and per stick), gauge, length, brand and
  pack size, with live counts of how many cigars each choice leaves on screen.
- **Loads the entire listing** in the background, including pages before the
  one you opened, and reports the real total.
- **Hides** individual packs, product lines, or whole brands for good — with
  one-click restore.
- **Shows real cart prices**: one button temporarily fills a cart with the
  visible cigars, reads what they actually cost, then puts your cart back
  exactly as it was.
- **Saves your setup**: panel position, saved filter ranges, and everything
  you have hidden stay in place between visits.

## Using the panel

Drag the panel by its header. The **ON/OFF** button turns filtering on and
off; the **🛒** button beside it empties your cart (with a confirmation).

### Filters

The **General** tab has four sliders: Price per Package, Price per Stick,
Gauge and Length. Drag the handles to set a range; **Clear Range** removes it.
On Price per Package, **Set Default** is replaced by **Decode Cart Pricing**
(see below). On the other three, **Set Default** saves the range so it applies
automatically on future visits.

The **Brand** and **Packaging** tabs are tick-box lists. Untick what you don't
want to see. Each brand shows how many of its cigars are currently visible out
of its total, so nothing surprises you.

Filtering never deletes anything from the page. Hidden cigars are simply not
shown, and unticking a box brings them straight back.

### Hiding cigars you never buy

Right-click any product:

- **Hide This SKU** hides that exact pack.
- **Hide This Line** hides the whole product line that pack belongs to — every
  size and pack of it. A line means the cigar family (for example "Oliva Serie
  V Melanio"), and different wrappers are different lines ("Oliva Serie G" and
  "Oliva Serie G Maduro" hide separately).

Right-click a **brand** in the Brand tab to focus on just that brand, or to
hide it everywhere. Everything you hide is listed on the **Hidden** tab —
brands, lines and SKUs under collapsible headings — each with a **Restore**
button.

### Real cart prices: Decode Cart Pricing

CigarPage often charges less in the cart than on the page (multi-stick and
bulk discounts). Decode Cart Pricing shows the real price:

1. It adds every visible, in-stock pack to your cart, one each.
2. It reads the true price of each one.
3. It puts back every item and quantity — nothing is ordered, ever.

Prices always render as a stack, in this order:

- **Cart: $###.##** (purple) — only after that cigar has been measured,
  either by decoding or from the 12-hour cache below. Page Plus members
  see the red CP+ badge on this line as well.
- **Member: $###.##** (dark red, CP+ badge) — the Page Plus member price
  from CigarPage's member-price feed. Shown on every row the feed covers;
  struck through when your account is not a Page Plus membership, because
  that price is not available to you.
- **Special: $###.##** or **Listed: $###.##** (the page's own blue) — the
  price the listing shows. Once the cart price has been measured this line
  is struck through and unbolded, because the cart number supersedes it;
  until then it renders exactly as the site shows it.
- **MSRP** — unchanged, exactly as the site shows it.

On the cart and checkout pages, non-members also see an estimate of what
Page Plus membership would save on the cart as it stands. When that saving
passes $100 — a year of membership — the banner says so and links to the
membership page.

Two things to know:

- Decoding rebuilds your cart from a snapshot, so **a coupon code you've
  applied may need to be typed in again afterwards**. The script warns you
  before it starts.
- A cart holds at most 600 cigars, so on very large sales the first click
  decodes the first 600 visible cigars and reports how many remain — click
  again to finish the rest. Prices are remembered per sale page for 12 hours,
  so revisiting the same sale shows them again with no cart work at all.

If the site rate-limits the cart (it happens after heavy use), decoding stops
and tells you how long to wait. Your cart is restored first either way.

### Copy and Details

The two small buttons in the panel header:

- **Copy** copies the currently visible cigars (name and size, one per line)
  ready to paste into a message or spreadsheet. Hidden and filtered-out
  cigars are not included.
- **Details** expands each product's blend information — origin, wrapper,
  filler, strength and description — right under its row, without leaving the
  page. Click it again to take them away.

## Good to know

- The panel stops the site's own scroll-to-load while it fetches the full
  listing itself, so rows never arrive twice or shuffle under you.
- Sorting (Alphabetize) orders by brand, then title, using the same brand
  names the panel shows.
- Brands are read from CigarPage's own data, so each cigar counts under
  exactly one brand. Sub-brands like ACID group under their parent house
  (Drew Estate), while lines that are brands in their own right — Undercrown,
  Liga Privada, Java — keep their own entries.
- Settings, hidden items and saved ranges live only in your browser.
- A range filter whose data the listing does not really carry — Gauge and
  Length on sampler listings, for example — is greyed out as "Not available
  for this listing" instead of offering a range computed from a handful of
  misparsed titles.
- Right-click hide/focus menus need a mouse or right-click. Long-press works
  on Android Chrome; iOS Safari may not deliver it, in which case use the
  panel's tabs and Hidden tab instead. The panel targets desktop widths but
  fits narrow screens.

## Troubleshooting

**The panel does not appear.** Confirm the script is enabled in your userscript
manager, then hard-refresh the page (Ctrl+Shift+R / Cmd+Shift+R). The panel only
builds on listing pages (sale pages, `/cigars.html`, `/brands/<name>/`), not on
product pages. If it still does not appear, open the browser console and look
for `[CigarPage Filter]` lines, then [file an issue](https://github.com/shmshka/cigarpage-multifilter-userscript/issues)
with what they say and your browser + manager versions.

**A decode stops with a rate-limit message.** The storefront rate-limits bulk
cart work per visitor. The message states how long to wait; your cart snapshot
is restored first, so nothing is lost.

## Screenshots

1. **The panel** — filters in the corner, the whole listing loaded behind it.

   ![Introduction](infographic/01-intro.png)

2. **Filtering** — Brand and General tabs narrow the list to what you want.

   ![Filtering](infographic/02-filtering.png)

3. **Before and after** — untick a brand and its rows disappear instantly.

   ![Before and after](infographic/03-before-after.png)

4. **Real cart prices** — Decode Cart Pricing shows what each cigar actually
   costs in your cart, then puts your cart back.

   ![Real cart prices](infographic/04-decode.png)

5. **Extras** — hide by line, brand or pack; expand blend details in place;
   restore anything from the Hidden tab.

   ![Extras](infographic/05-extras.png)

6. **Install** — three steps, with a QR code for the install guide.

   ![Install](infographic/06-install.png)

## Support

Found a bug or have an idea? [Open an issue](https://github.com/shmshka/cigarpage-multifilter-userscript/issues).

If this saved you time on a sale, tips are welcome — they keep the coffee (and
the cigars) coming:

[![Donate](https://img.shields.io/badge/Donate-PayPal-00457C?logo=paypal&logoColor=white&style=for-the-badge)](https://www.paypal.me/shmshka)
<sub>[paypal.me/shmshka](https://www.paypal.me/shmshka)</sub>

Changes are listed in [CHANGELOG.md](CHANGELOG.md). Released under the
[MIT License](LICENSE).
