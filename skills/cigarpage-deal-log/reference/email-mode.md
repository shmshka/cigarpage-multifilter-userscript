# Email mode (B)

Mode B reads the Thunderbird **mbox** file, not `CigarPage.msf`.

- `CigarPage` (the symlink target `./cigarpage-emails`) contains the RFC-822
  messages.
- `CigarPage.msf` is Thunderbird's Mork folder index; it does not contain the
  message bodies or reliable sale URLs.
- The `cigarpage-emails` symlink is user data and is ignored by the repository;
  never commit it.

## What is logged

| Table | Contents |
|---|---|
| `email_messages` | Message-ID (or raw hash), subject, sender, date, first/last seen, link count |
| `email_links` | Every unique raw link, resolved CigarPage URL, status, source ID, HTTP status, checked time, reason |
| `email_message_links` | Which message contained which raw link |

Each message is re-read from the mbox on every run. Logging is idempotent by
Message-ID/raw hash and raw URL, so old mail does not create duplicate rows.

## Link statuses

| Status | Meaning | Re-checked next run? |
|---|---|---|
| `pending` | new, not resolved | yes |
| `error` | transient resolve/validate failure | yes |
| `accepted` | resolved to a sale page; `source_id` set | no — source is re-collected, link is not re-resolved |
| `rejected` | CigarPage page with no `GroupedLoader.init` | no |
| `404` | sale/page not found | no |
| `skipped` | not a CigarPage sale URL (category, help, unsubscribe, etc.) | no |

A 404 is a terminal checked result. It will not be requested again.

## Resolution rules

CigarPage emails use `trk.sitevibes.io` tracking links. For each new/error raw
link:

1. If it is already a direct CigarPage `.html` or `/easteregg` URL, normalize
   it.
2. Otherwise follow the tracking redirect manually in Node (not through
   CigarPage; no Cloudflare page fetch).
3. Keep only final URLs on `cigarpage.com` with `.html`/`/easteregg` paths.
4. Validate each unique final URL in the bladebro browser; it is a sale only if
   `GroupedLoader.init(...)` is present.
5. Record `accepted`, `rejected`, `404`, `skipped`, or `error` on **every raw
   link** that resolved to that final URL.

Tracking links that resolve to a page already accepted are still logged against
the existing source. A tracking link that resolves to a non-sale CigarPage page
is `skipped`/`rejected`, not a source.

## Collection behavior

- Accepted email sources are loaded from `sources`, but a source whose latest
  **complete** source run finished within `--refresh-days` (default 7) is
  skipped: a page logged this week is not re-logged because a later email links
  to it again. The prior snapshot remains the latest for that source.
- `--refresh-days 0` disables the window and always re-collects.
- The skip is reported in `discovery.freshSkipped` (slug, URL, `lastLoggedAt`)
  and in `discovery.email.freshSkipped` / `collectedSources`.
- `error` links are retried on the next B run.
- A B run with no active sale sources is valid; it still snapshots Algolia and
  logs the email outcomes.
- Mode B makes a run `partial` when an email/hub error remains.

## Command

```bash
node skills/cigarpage-deal-log/scripts/collect.mjs \
  --mode B \
  --emails ./cigarpage-emails
```

Use `query.mjs emails` and `query.mjs email-links` to inspect the log.
