# Notifierr

Notifierr is a self-hosted notification service for movie and series requests in Seerr. It tracks each request from approval through download and import to library availability, then sends updates to Telegram and HTTP webhooks.

[Installation](#installation) · [Configuration](#configuration) · [Events and webhooks](docs/events.md) · [Development](#development)

## Features

- A web dashboard for active requests, download progress and estimated time remaining
- Separate notifications for completed downloads, successful imports and library availability
- Optional Jellyfin checks for imported movies and requested seasons
- Independent event filters for Telegram and each webhook destination
- Delivery history with Telegram previews, JSON payloads and retry status

Notifierr polls existing services without changing their notification settings. It runs in the background with the browser closed. No incoming webhook or media directory mount is required.

## Installation

### Docker Compose

The included [Compose file](compose.yaml) builds Notifierr from source. Docker Compose requires the `ADMIN_PASSWORD` environment variable or an entry in a local `.env` file.

```sh
docker compose up -d --build
```

The dashboard is available at [http://127.0.0.1:4862](http://127.0.0.1:4862) with the username `admin` and the configured password. Compose publishes the port on the host's loopback interface and stores the database in the `notifierr-data` volume. `docker compose down` stops the service and retains the volume.

### Node.js

Notifierr requires Node.js 24.4 or later and npm. It uses the built-in SQLite module and has no external npm dependencies. Some Node.js versions print an experimental SQLite warning at startup.

```sh
npm start
```

The default address is [http://127.0.0.1:4862](http://127.0.0.1:4862). The database path is `data/notifierr.sqlite` relative to the project root. `Ctrl+C` stops the foreground process. On Windows, `npm.cmd` works when PowerShell blocks the npm script.

## Configuration

### Sources

The **Quellen** page accepts one instance of each service. Each connection requires an API key and a base URL, including any reverse proxy path prefix. Notifierr appends the API path. The URL must be reachable from the server process. In Docker, `localhost` refers to the Notifierr container.

| Service | Role |
| --- | --- |
| Seerr | Required. Supplies requests, approval decisions and availability. API key permissions determine which requests are visible. |
| Radarr | Tracks movie searches, downloads and imports. |
| Sonarr | Tracks series searches, episode downloads and imports. |
| SABnzbd | Adds progress, ETA, free space estimates and disk alerts to matching Radarr or Sonarr downloads. |
| Jellyfin | Checks the library directly after import. The connection test reads one library entry. |

**Verbindung testen** checks a saved connection. Saving a source triggers a sync when Seerr is enabled.

With SABnzbd connected, request and download-start messages include a [storage estimate](docs/events.md#storage-checks). Before a release is selected, the movie estimate uses 10 GiB for standard requests and 40 GiB for 4K. Check **Speicherwarnung** in each Telegram or webhook destination to receive alerts about low space and interrupted downloads. Existing destinations subscribed to **Fehler** get this filter once on upgrade. You can turn it off independently.

> [!IMPORTANT]
> The first successful sync records the latest 50 requests without sending notifications. The dashboard timestamp confirms that this initial sync has finished. Removing the Seerr source clears local requests and event history.

### Posters and availability timing

The dashboard loads posters through Notifierr. The server first tries Jellyfin when a matching item ID is available, then Seerr's image proxy. If the proxy cannot serve the poster, Notifierr requests the image from `image.tmdb.org` using only the image filename, without service credentials. Images are cached in memory. Missing posters fall back to a movie or series icon.

When Notifierr observes both an import and a later availability confirmation, the request details show the time between the last import notification and confirmation by Jellyfin or Seerr. This interval includes polling and synchronization delays. The initial sync is excluded.

### Notifications

**Telegram** requires a bot token from [BotFather](https://t.me/BotFather) and a chat ID. For private chats, a message to the bot produces an update containing the numeric ID in `message.chat.id`. Channels also accept `@channelname` when the bot has permission to post. See the [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage).

**Webhooks** supports multiple destinations. Each entry has a name, a target URL, an optional bearer token and its own event filter. The [event reference](docs/events.md) describes the payload, delivery order and retry policy.

Event filters apply to all tracked users. There is no per-profile routing. Editing or removing a destination cancels its pending deliveries.

> [!WARNING]
> Outside demo mode, **Test senden** sends a real message to the saved destination, even when regular notifications are disabled.

### Access and storage

| Variable | Default for Node.js | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listen address. The Docker image uses `0.0.0.0` inside the container. |
| `PORT` | `4862` | HTTP port. Demo mode defaults to `4863`. |
| `ADMIN_PASSWORD` | Unset | Enables the sign-in form for `admin`. Required for any host other than `127.0.0.1` and for the supplied Compose configuration. |

After sign-in, Notifierr stores a random session ID in an HTTP-only cookie scoped to `/ui/`. By default sessions expire after 12 hours or when the process restarts. On a private device, select **Anmeldung 30 Tage merken** to stay signed in across browser and container restarts for 30 days from login. SQLite stores only a keyed digest of the remembered token and its expiry. Signing out revokes the current session. Changing the admin password invalidates remembered sessions. Ten failed attempts in one minute temporarily pause sign-ins for the administrator account. HTTP Basic authentication is no longer supported.

For HTTPS deployments, the reverse proxy must preserve the original Host header and set `X-Forwarded-Proto: https` for the Secure cookie flag. Cookies are shared across ports on the same host. A dedicated hostname isolates Notifierr from unrelated services.

Without authentication, any local client with access to the dashboard can change settings, send test messages and read history. Network access should be restricted to trusted administrators over TLS.

SQLite stores credentials in plain text. The database and backups require restricted access. The dashboard API omits saved API keys, tokens and complete webhook URLs.

## Development

| Command | Purpose |
| --- | --- |
| `npm run demo` | Starts a [local demo](http://127.0.0.1:4863) with in-memory fixtures and no outbound requests. |
| `npm test` | Runs the test suite with fixtures and a local HTTP receiver. |

In demo mode, **Schritt simulieren** advances the first open request or the request selected in the detail view. Each event includes delivery details, a Telegram preview and the JSON payload. Restarting the demo resets all data.
