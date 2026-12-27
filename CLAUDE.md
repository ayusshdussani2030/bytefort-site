# CLAUDE.md

Branch `api` holds only the status worker, the Cloudflare Worker `bytefort-metrics` behind `api.bytefort.xyz`. The website is on branch `maintenance`; its `CLAUDE.md` describes the pages, the feeds and the checks (`ci/` and `.github/` are shared).

## How it goes live

A merge to this branch does **not** deploy. Run homelab-config's `homelab-manage` workflow with `action=bytefort-health`: `target=inspect` compares the live code with this branch, `target=apply` uploads `worker/worker.js` (code only: the KV namespace, the 5-minute cron and the domain stay as they are), checks that `/metrics` lists every service and puts the old version back if not. It refuses a commit whose `site-checks` run has not passed.

## `worker/worker.js`

- `TARGETS` are probed from the internet, `INSIDE` comes from the home's own feed (KV `inside`, "unknown" when older than 12 min). A card in `catalog.js` (branch `maintenance`) needs its `probe` name here.
- `/metrics` probes now. `/history` and `/uptime` read what the 5-minute cron wrote down.
- KV `BYTEFORT_UPTIME`: `status` (states, running totals, the days not yet closed), `history` (closed days, forever), `incidents` (forever), `backfill` (older days, written once by the homelab, only read here), `inside`.
- `status` is written on every change and at least once an hour. Older than 90 min means the checks have stopped: `stale: true`, every state "unknown", and the time counts neither as up nor as down.
- A KV read that fails must stop the run. Never treat it as an empty value: the next write would wipe the history.
- The free plan allows 1,000 KV writes a day for all of the owner's Workers together; this one uses about 25 plus the changes.

## Checks

`node ci/check.mjs && node --test worker/*.test.mjs`
