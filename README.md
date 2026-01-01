# Getdown247

This service manages Getdown247 credentials, polls for open bets, and notifies Telegram channels when new wagers appear.

## Features

- **Cloudflare Bypass**: Uses Puppeteer to handle Cloudflare protection during login
- **Auto Login**: Automatically logs in and stores cookies when new credentials are added
- **Token Management**: Captures and stores player tokens for API authentication
- **Cookie Refresh**: Automatically refreshes cookies every 24 hours or on auth errors
- **Bet Polling**: Continuously polls for open bets using stored credentials
- **Telegram Notifications**: Sends formatted bet notifications (excluding money fields)

## Telegram Bots

Two Telegram bots are supported:

- **MainBot** (universal credentials) — configured with `MAIN_TELEGRAM_BOT_TOKEN`.
- **AngelsBot** (scoped credentials) — configured with `ANGELS_TELEGRAM_BOT_TOKEN`.

Each bot provides inline buttons to add, edit, delete, and view stored credentials (including cookies). Credentials managed by MainBot are shared globally. Credentials managed by AngelsBot remain private to that bot and do not affect MainBot.

When the service detects a new bet for a credential, it broadcasts the details to every chat where the corresponding bot has been used or added. AngelsBot notifications are isolated from MainBot by design.

## Environment Variables

| Variable | Description |
| --- | --- |
| `MAIN_TELEGRAM_BOT_TOKEN` | Token for the universal (MainBot) Telegram bot. |
| `ANGELS_TELEGRAM_BOT_TOKEN` | Token for the AngelsBot Telegram bot. |
| `POLLING_INTERVAL_MS` | Interval (ms) between bet polling requests. Default: 1500ms |
| `GETDOWN_LOGIN_URL` | Login base URL. Default: `https://getdown247.com` |
| `GETDOWN_OPEN_BETS_URL` | Endpoint for polling open bets. Default: `https://getdown247.com/Actions/api/OpenBets/OpenBets` |
| `GETDOWN_VALIDATE_TOKEN_URL` | Token validation endpoint. Default: `https://getdown247.com/Actions/api/Login/ValidateToken` |
| `GETDOWN_APP_TOKEN` | Static app token for API requests. Default: `E35EA58E-245D-44F3-B51D-C3BACCB1CFD3` |
| `DATABASE_URL` | Connection string for Postgres; omit to use in-memory storage (non-production). |
| `SERVER_URL` | Server URL for webhooks/notifications |
| `PORT` | Server port. Default: 3000 |

Any variables not provided fall back to sensible defaults (see `src/config/env.ts`).

## Development

```bash
npm install
npm run dev
```

The Express API remains available at `/api/credentials` and `/api/docs`. Telegram bots launch automatically during service startup when the matching tokens are present.

## Docker

The Dockerfile includes Chrome/Chromium dependencies required for Puppeteer:

```bash
npm run docker:rebuild
npm run docker:logs
```

## API Endpoints

- `GET /api/credentials` - List all credentials
- `POST /api/credentials` - Add new credential (auto-login)
- `PUT /api/credentials/:username` - Update credential
- `DELETE /api/credentials/:username` - Delete credential
- `POST /api/credentials/:username/refresh` - Refresh cookies
- `GET /api/bets` - List all stored bets
- `GET /api/bets/stream` - SSE stream of new bets
- `GET /api/docs` - Swagger API documentation

## Bet Storage

All bet data (including money fields) is stored in PostgreSQL for record-keeping. However, Telegram notifications exclude money-related fields and only show:
- Account username
- Ticket number
- Placed date
- Transaction type
- Status
- Bet description (matchup and proposition)
