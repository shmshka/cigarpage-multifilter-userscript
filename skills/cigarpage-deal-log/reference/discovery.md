# Discovering active sale pages

This is **mode A**. Mode B is documented in `email-mode.md`; mode C is an
explicit `--urls` list that skips hub discovery.

## What is searched

The collector checks two public hubs by default:

- `https://www.cigarpage.com/`
- `https://www.cigarpage.com/deals` (may redirect to a campaign page)

It collects same-origin links that end in `.html` (or the `easteregg` path),
excludes account, cart, catalog, media, brands, category and similar navigation
links, fetches each candidate, and accepts it only when the HTML contains a
`GroupedLoader.init(url, '<deal-group-id>', …)` call.

If that validation fetch is challenged (403/429/503 or a Cloudflare page) while a
normal browser navigation still loads the page, the collector navigates and reads
the live DOM instead. A page without `GroupedLoader.init` is then rejected, not
retried as an error on every run.

`sources.json` adds manual pages that are not linked from either hub. As of
2026-10-28 it contains `cigar-refuge-cigar-deals.html`, which was active but
absent from both hubs.

## Why the product sitemap is not crawled

The product sitemap `/catalog/seo_sitemap/product/?p=1..120` was scanned in
full:

- 120 pages, roughly **5,999 product links**;
- **none** of the active sale-page slugs appeared;
- sale pages are CMS/campaign pages, not catalog products.

Crawling 120 pages to find nothing is wasted work. Discovery stays on the hubs
plus the manual list.

## Current discovery boundary

On 2026-10-28 the hubs plus the manual list produced **11 groups**. Ten came
from the hubs; `cigar-refuge-cigar-deals.html` (`189867`) came from the manual
list. Fifteen other candidates had no deal group and were rejected.

There is no public "all deals" index or API. The skill reports this boundary
explicitly; it does not claim to know about email-only or partner pages that
are not linked from a configured hub or listed in `sources.json`. A hub fetch
error is recorded in `discovery.hubErrors` and makes the run `partial`; a full
discovery run also deactivates sources it no longer sees.

## Adding a manual page

```json
{
  "hubs": [
    "https://www.cigarpage.com/",
    "https://www.cigarpage.com/deals"
  ],
  "manual": [
    {
      "url": "https://www.cigarpage.com/partner-page.html",
      "label": "Where this came from"
    }
  ]
}
```

The URL is normalized (query string and fragment removed). Duplicate URLs are
silently deduped; a second URL sharing an accepted deal group is rejected with
a reason.

## Candidate acceptance

| Result | Meaning |
|---|---|
| `GroupedLoader.init` + numeric group | accepted sale source |
| 404 / no `GroupedLoader.init` | rejected, not a sale page |
| same deal group as an earlier URL | rejected alias |
| HTTP 200 but empty body | not treated as active |

A page can be a sale page even when its title does not say "sale"; the loader
marker is the authority. A 404 page can still have a surviving deal group, but
the group ID must already be known from history; the 404 body does not expose
it.
