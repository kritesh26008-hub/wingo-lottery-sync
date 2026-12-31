# WinGo Lottery Auto-Sync

Cloudflare Worker + Firebase Realtime Database + Python auto-sync for the WinGo lottery API.

## Files

- `sync_lottery.py` — Python auto-sync script (runs every 60s with `--poll`, saves to Firebase)
- `admin.html` — Admin panel (opens in browser, reads Firebase, no password)
- `worker/index.js` — Cloudflare Worker (fetch + scheduled cron handlers)
- `wrangler.toml` — Worker config with cron `*/1 * * * *`
- `cloudflare.config.ts` — cf CLI project config
- `test_sync.py` — Automated tests (3/3 pass)

## URLs

- Worker: https://win-go.riteshkumar0163f.workers.dev
- Admin: https://win-go.riteshkumar0163f.workers.dev/
- API: https://win-go.riteshkumar0163f.workers.dev/api/data
- Force sync: POST https://win-go.riteshkumar0163f.workers.dev/api/sync

## Firebase

Database: data-4862d-default-rtdb
Path: /win-go

## Setup

1. Deploy Worker: `wrangler deploy` (requires wrangler, not supported on Android termux — deploy via Cloudflare dashboard or cf CLI)
2. Set cron trigger: `*/1 * * * *` (every minute)
3. Run Python sync: `python3 sync_lottery.py --poll`
4. Open admin panel in browser

## Firebase cleared before deploy ✅
