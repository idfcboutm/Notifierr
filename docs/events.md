# Events and webhooks

[Notifierr](../README.md) records transitions observed in Seerr, Radarr, Sonarr, SABnzbd and Jellyfin. Short-lived states can occur between polls. Approval alone does not establish that a search started.

## Event types

| Type | Trigger |
| --- | --- |
| `requested`, `approved`, `declined` | Seerr records a request or an approval decision. |
| `searching` | Radarr or Sonarr reports a search command with a matching media ID. |
| `found` | A release appears in the queue or as a grab in history. |
| `downloading` | A download becomes active. Progress and time remaining appear when available. |
| `progress` | A download reaches 25%, 50% or 75%. If a poll crosses several thresholds, only the highest generates an event. |
| `downloaded` | A download finishes or enters post-processing. |
| `importing`, `imported` | Radarr or Sonarr reports an import in progress or confirms completion. |
| `ready` | Seerr or Jellyfin confirms library availability. |
| `failed` | A request, download or import fails or needs attention. |
| `storage` | A tracked download runs low on space or pauses with evidence of a disk problem. |
| `test` | A manual delivery test runs. |

## Where a request is waiting

Open a request in the overview to see the last confirmed step, the relevant service and a suggested check. The elapsed time for approvals and searches starts when Notifierr recorded that step. An initial sync may have picked it up later than it occurred.

The detail view uses existing polls to distinguish missing service links, disabled monitoring in Radarr, search outcomes, queue delays and import problems. The last matching dated search result can remain visible after it leaves the command list. A search may start and finish between polls. **Keine Suche erfasst** means Notifierr has no evidence of a search, and does not establish that no releases exist. Inspect the interactive search in Radarr or Sonarr for rejection reasons. These hints do not trigger events or change the request status.

## Storage checks

Notifierr reads the free capacity of the SABnzbd download and completed folders from the queue. It requests only the `misc.download_free` and `misc.complete_free` limits individually, caching them for one minute. The source must allow these read operations. Missing limits are disclosed. If SABnzbd is unreachable, the estimate is unknown.

The `requested` and `downloading` events report an estimate. Before a release is selected, a movie uses a labeled assumption of 10 GiB or 40 GiB for 4K. Series without a release size have no default size. When size data arrives, the calculation uses SABnzbd or the matching Radarr/Sonarr queue entry. It allows for the remaining download and a full extracted copy. Equal reported volume capacities suggest shared storage, so both costs are combined with the larger reserve. On separate volumes the tightest folder is shown. This is a per-job estimate. Other jobs, category-specific paths, compression, direct unpacking and the final library import can change actual usage.

A fresh disk warning alongside a pause, or an explicit job error, can identify a disk problem. A pause with only a low estimate is marked as a possible storage issue. A pause alone does not trigger a storage alert. Repeated polls of the same interruption are silent. A new interruption after a resume can alert again. A terminal disk failure uses one `failed` event delivered to subscribers of either `failed` or `storage`. Notifierr never clears warnings, frees space or controls the queue.

Webhooks include an optional `storage` object. The `verdict` is `enough`, `low` or `unknown`. When available, `total`, `left`, `free`, `needed`, `reserve` and `shortfall` are bytes. The `estimated` flag marks use of the movie size assumption. Warning text, download paths and SABnzbd configuration are excluded.

## Library availability

An import confirms that Radarr or Sonarr processed a file. Only Seerr or Jellyfin can confirm library availability. Notifierr does not start playback, verify individual profile permissions or trigger searches, requests, downloads, imports or library scans.

Without a direct Jellyfin connection, Seerr provides the availability status. For imported items awaiting confirmation, Notifierr also checks Seerr media details about once a minute.

Select **Seerr prüfen** in the overview or **Seerr erneut prüfen** in the request details to check a single import immediately. Notifierr reads the current request from Seerr and, if needed, fetches the movie or series details without waiting for the next scheduled check.

This action reads Seerr's current data. It does not force a library scan. An unchanged result or a failed check leaves the import in place and sends no notification. A new confirmation uses the usual `ready` notification settings.

### Ongoing seasons and file checks

Notifierr tracks only the requested seasons. It checks Sonarr episode numbers, release dates and file flags about once a minute for approved requests. When Sonarr and Seerr divide a show into different seasons, Notifierr uses Sonarr’s episode numbers and displays both counts in the details. Seerr can supply missing dates or a scheduled continuation when all additional episodes are in the future. If Sonarr has no list for a season, Notifierr uses Seerr’s episode data.

An exact Sonarr air time takes priority over a calendar date, which is interpreted at midnight UTC. A future release does not block today's availability. Episodes without a known date still require confirmation. When dates are unavailable, the dashboard labels download counts explicitly. A single download can include several episodes.

**Aktuell abspielbereit** means Seerr or Jellyfin confirmed the current set of released episodes. Each newly confirmed set can produce one `ready` event. The request stays open for scheduled episodes. At the next release the dashboard checks the expanded set. A series that Seerr only marks as partially available may require direct Jellyfin checks to confirm specific episodes.

For imported movies, the details show whether Radarr still reports a file for the matching TMDB ID and whether Seerr reports a Jellyfin ID for the requested version. A file flag or a linked ID alone cannot trigger `ready`.

### Direct Jellyfin checks

With Jellyfin enabled, Notifierr checks open requests with a confirmed import or matching file evidence every 10 seconds. The first successful check records existing matches without sending retrospective notifications. Request details show the latest check result and offer a shortcut to configure Jellyfin when disabled.

- **Identity.** A Jellyfin ID or title locates candidates. Matching requires consistent provider IDs or a known Jellyfin ID when no provider IDs can be compared. A title alone is insufficient. When name lookup and the 100 most recent entries miss, Notifierr reads one shared page of up to 500 library entries per pass, oldest first. This also covers files imported with an old timestamp. The next pass through the catalog starts after a five-minute cooldown. These reads do not trigger Jellyfin scans.
- **Quality.** A 4K request requires a matching video stream.
- **Seasons.** Jellyfin must contain playable files in the requested quality for all due episodes. Different season numbering, missing IDs or unidentified files can prevent a match.

## Polling and history

| Operation | Interval | Behavior |
| --- | --- | --- |
| Source sync | 15 seconds | A configuration change during a sync schedules another sync immediately afterward. |
| Dashboard refresh | 5 seconds | The visible tab also refreshes on return. **Aktualisieren** requests a server sync or reuses one in progress. |
| Delivery queue | 1.2 seconds | Each pass processes at most one message per destination. Slow responses and retries delay later messages. |

The dashboard timestamp marks the last successful Seerr sync. A delay indicator appears after 45 seconds. Yellow indicates an active request, including an imported item awaiting confirmation. Green indicates availability. Red indicates a failure or rejection. Telegram uses colored dots in the message title. Webhook payloads carry the event type.

Status filters show request counts. Newly completed requests remain on the dashboard for 24 hours. **Verlauf** shows the latest 300 events and their delivery details. SQLite retains the latest 5,000 events plus events with pending deliveries.

Each poll reads up to 200 queue entries and 250 history records per Radarr or Sonarr instance. Each SABnzbd query returns up to 200 entries. SABnzbd data requires a matching download ID. Ambiguous IDs or season assignments can leave gaps in the event history.

For approved requests without an observed import, Notifierr also checks the title-specific Radarr or Sonarr import history. It records the latest matching import time without replaying old notifications. If only a current file can be verified, the dashboard shows **Datei vorhanden** or an episode file count. Availability still requires confirmation by Jellyfin or Seerr.

For movies, a successful import remains visible across download attempts until availability is confirmed. History distinguishes individual attempts. For series, separate jobs can run concurrently. Progress and time estimates refer to the displayed job, which may cover only part of a season.

## Webhook payload

Each event generates one HTTP `POST` per matching webhook destination.

| Header | Value |
| --- | --- |
| `Content-Type` | `application/json` |
| `X-Notifierr-Event-Id` | The event's `id` |
| `Authorization` | `Bearer <token>` when configured |

The following example uses fictional data. The `label` field contains German display text. Integrations can use `type` for routing.

```json
{
  "id": "260d177f-8119-48ba-8d94-a681c43d2d5a",
  "at": "2026-04-04T20:15:00.000Z",
  "type": "downloading",
  "label": "Download gestartet",
  "source": "SABnzbd",
  "requestId": 42,
  "media": {
    "title": "Orbit 7",
    "tmdbId": 123,
    "type": "movie",
    "is4k": false,
    "seasons": []
  },
  "download": {
    "id": "demo-42",
    "percent": 34,
    "etaSeconds": 420
  }
}
```

- `at` is the UTC observation time. For a new request it records the creation time. Several historical events discovered in one poll can share an observation time.
- `occurredAt` preserves the original Radarr or Sonarr history timestamp when available. Event details show recorded timestamps. Existing records remain unchanged.
- `download` and `detail` are optional. Unknown percentages and time estimates are `null`. For series, `download.episodes` can list individual episodes.
- Test messages omit `requestId`.

## Delivery and retries

HTTP 2xx responses acknowledge delivery. Notifierr does not follow redirects. Network errors and HTTP 408, 429 or 5xx responses trigger up to four retries after 5, 30, 120 and 600 seconds. A longer delay specified by the destination in seconds takes precedence.

Delivery order is preserved per destination. A timeout can cause duplicate delivery if the receiver processed the request before the response arrived. Receivers can deduplicate events by `id`.

For a missing notification, the event detail view shows delivery status for each destination. If the destination is absent, its event filter and enabled state determine whether a delivery was scheduled.
