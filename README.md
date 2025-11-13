# Wager47 Bot

This service manages Wager47 credentials, polls for open bets, and notifies Telegram channels when new wagers appear.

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
| `POLLING_INTERVAL_MS` | Interval (ms) between bet polling requests. |
| `WAGER_OPEN_BETS_URL` | Endpoint used when polling for open bets. |
| `WAGER_LOGIN_URL` | Login endpoint used to verify credentials. |
| `DATABASE_URL` | Connection string for Postgres; omit to use in-memory storage (non-production). |

Any variables not provided fall back to sensible defaults (see `src/config/env.ts`).

## Development

```bash
npm install
npm run dev
```

The Express API remains available at `/api/credentials` and `/api/docs`. Telegram bots launch automatically during service startup when the matching tokens are present.

# wager47bot
