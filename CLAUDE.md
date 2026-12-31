# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Which branch is live

**`maintenance` is the branch that is live on bytefort.xyz**, deployed as the Cloudflare Worker `bytefort-site` (config `maintenance-worker/wrangler.toml`, which serves this directory as Workers static assets). The repository's default branch `bytefort-site` is an older static-only copy, and `api`/`api-bytefort`/`website` carry the `bytefort-metrics` health worker (`worker/`, only on that branch) behind `api.bytefort.xyz`. A merge to `maintenance` goes live by itself within about 10 minutes; a merge to `api` does **not**: run homelab-config's `homelab-manage` with `action=bytefort-health target=apply`. Branch from `maintenance` and open pull requests against it. Check the live site with `curl -s https://bytefort.xyz/ | md5sum` against `git show origin/maintenance:index.html | md5sum` (Cloudflare injects a challenge script into the HTML, so compare `script.js`/`styles.css` for an exact match).

## Dev server

```bash
npx serve -p 3000 .
```

No build step for the site itself. The one exception is the 3D hero: `./build.sh` bundles `src/rack3d.js` with three.js into `rack3d.js` (commit the output). `/api/bf/maintenance/status` only exists behind the worker, so locally the maintenance notice stays hidden.

## Files

| File | Role |
|------|------|
| `index.html` | Homepage markup: shared header (nav Services/Platform/Hardware/Status/Deployments, theme toggle, status lamp), hero with the live 3D rack (`#heroRack`), then three boards: `#rack` (the live service map), `#guts` ("Pull a plug" and the road of a change), `#iron` (the machines drawn); the plain lists sit folded under each. Then footer, full-screen maintenance dialog. |
| `styles.css` | All styling for every page except the self-contained splash and 404. Tokens in `:root`, dark tokens under `prefers-color-scheme: dark` and `[data-theme="dark"]`. "Polish pass" section at the end: grain, faceplates, LED glow, hero rack, reveals, View Transitions, reduced-motion overrides. |
| `shell.js` | Shared by every page: theme toggle (localStorage `bf_theme`), the words and colour of the status lamp (`BF_LAMP`: without an answer it says "no signal", never "all good"), header `.scrolled`, scroll reveals (`[data-reveal]`), inertial wheel scroll on fine pointers, and the status lamp on inner pages (`a.lamp`). Everything motion-related is off under reduced motion. |
| `board.js` | `window.BF_BOARD`: what the boards share: `icon(key)` and `wires(map, plan)`, which draws the lines between boxes from where the boxes stand and redraws when the size changes. |
| `icons.js` | `window.BF_ICONS`: one 24x24 drawing per service key and category (`f` filled: Simple Icons, CC0; `s` strokes: our own). A new service needs one (test: `home.test.mjs`). |
| `home.js` | `window.BF_HOME`: draws the homepage's three boards. `outcome()` between the `plug:` markers says what happens when parts are cut (tested). `script.js` hands it the live states with `paint()`. |
| `planned.js` | One-off planned maintenance: the "Scheduled maintenance" banner under the header of every page except /deployments. Add windows to its `WINDOWS` list; ended ones hide by themselves. |
| `app.css`, `app.js`, `app.webmanifest`, `icon-*.png` | The iPhone web app (Add to Home Screen): safe areas, tab bar (bottom on an upright phone, at the side when the screen is short or on the iPhone Duo's controls column), reload after 10 min in the background. Loaded last in `<head>` on every page that uses `styles.css`. Fits iPhone 16 and newer (390 to 440 wide) and the iPhone Duo (466x678 closed, 669x951 open, with an 84 pt column at one side). No service worker, on purpose: live status must never come from a cache. |
| `catalog.js` | `window.BF_CATALOG = {SERVICES, CATS}`: the service catalogue used by the homepage, /status and /admin. |
| `script.js` | Homepage logic: cards, filter chips, live status (`api.bytefort.xyz/metrics`, 60 s), uptime, maintenance (30 s), hero rack blades + sparkline (round-trip history in localStorage `bf_rtt`), cursor tilt. DOM methods only, never `innerHTML` of remote data. |
| `rack3d.js` (built), `src/rack3d.js`, `build.sh`, `package.json` | The real-time 3D rack in the hero (three.js 0.187, bundled by esbuild; run `./build.sh` after editing `src/rack3d.js` and commit both). It models the actual cabinet: patch panel, Enterasys, Dell PC8024F, OPNsense, pve/pve2 (R720), TrueNAS (R720xd), PDU. Each public service is a drive caddy (`HOME` maps services to hosts); its LEDs come from `/metrics` via `feed3d()` in script.js. Loaded only with WebGL2 and without Save-Data; reduced motion renders still frames; the HTML rack stays as the fallback. `src/`, `build.sh`, `package*.json` are in `.assetsignore`. |
| `status/index.html`, `status/status.js` | bytefort.xyz/status: a board with the number of services up, one wall of lights grouped like the homepage: per-day (or per-month) uptime from `api.bytefort.xyz/history` with tooltips, incident timeline (auto incidents + admin notes), feeds. Planned maintenance never counts as downtime. A record whose last check is over 90 min old is shown as "unknown" with the time of that check. |
| `deployments/index.html` | /deployments, uses the shared shell (see below). |
| `deployments-frontier/index.html` | /deployments-frontier, an owner-only project page (see below). |
| `admin/index.html` | /admin: maintenance controls + "Status notes" editor (incidents shown on /status). |
| `offline/index.html` | "This service is offline" page (self-contained). The site worker serves it as a 503 on a routed service subdomain when Cloudflare cannot reach home (520-526/530 or a failed fetch); Envoy serves the same page (homelab-config `envoy/error-pages/503.html`, keep the two identical) when only that service's upstream is down. `/offline/?service=<name>` is a preview. |
| `blocked/index.html` | "The door guard stopped you" page for banned addresses (self-contained). homelab-config `cf-ban-sync.py` redirects a banned browser to `/blocked/?from=<host>`; everything else a banned address asks for stays blocked by Cloudflare. The page, `GET /api/bf/ban` and `POST /api/bf/ban/appeal` are the only paths a banned address reaches, so the page must load nothing else from this site. |
| `maintenance/index.html`, `404/index.html` | Self-contained (inline CSS/JS, data-URI favicon), each with its own inline theme script and toggle reading `bf_theme`. `404/index.html` is identical to homelab-config `envoy/error-pages/404.html`: change both. |
| `_headers`, `robots.txt`, `sitemap.xml`, `.assetsignore`, `favicon.svg` | As before: CSP etc., crawl rules, asset exclusions, icon. |

Design is **"the rack"**: paper `#f3efe6` / ink `#17150f` / orange `#ff5b14` in light, `#191712` / `#f1ebdd` in dark, Bricolage Grotesque + IBM Plex Mono, hard offset shadows, faceplates with screws. Motion follows lusion-style ideas (inertial scroll, reveals, cursor-reactive 3D hero, View Transitions) but stays fast and has a reduced-motion fallback. 

**Boards** (owner, 2026-12-30: "do this visual makeover for the whole site"): every page opens with a dark panel, dark in both themes, that draws the thing instead of listing it: one huge number or word, lights, lines with moving dots, tubes that fill. Green works, orange is partly or in progress, red is broken, dotted is idle. Lists and tables go below, folded (`details.bd-more`). Shared classes start with `bd-` ("Boards" in `styles.css`); the self-contained pages carry a small copy, and /deployments-frontier has its own. A board says the same in text for screen readers, and stands still under reduced motion.

Avoid generic "AI" looks: no gradient blobs, glassmorphism, emoji icons.

## Checks (CI) and the deploy gate

`.github/workflows/site-checks.yml` runs on every push and PR on every branch (check run `site-checks`): gitleaks over every commit of the branch (this repo is public, so a pushed key is leaked), `node ci/check.mjs` (every JS file and inline `<script>` parses, JSON valid, wrangler routes sane and above `[assets]`, assets the worker reads exist, `.assetsignore` keeps code private, catalogue well-formed and every `probe` probed by the status worker on `api`), the worker tests (`maintenance-worker/*.test.mjs` here, `worker/*.test.mjs` on `api`; `maintenance-worker/routing.test.mjs`: each routed service subdomain passes through to its origin untouched for GET/POST/HEAD/OPTIONS, maintenance gating, offline page, root never calls an origin), and `rack3d.js` must equal `./build.sh` output. Run locally: `node ci/check.mjs && node --test maintenance-worker/*.test.mjs`.

No branch protection (owner's choice). The gate is at deploy time: homelab-config `cloudflare/bytefort_site_deploy.py` refuses a `maintenance` commit whose `site-checks` run is not `success` (waits while it runs), probes the service subdomains through the Cloudflare edge before and after the upload, and rolls the Worker back if a subdomain that answered before now fails (5xx/no answer). Emergency bypass: target `apply-force` (still probes and rolls back).

## Services

`SERVICES` in `catalog.js` is the catalogue: every Envoy vhost. `key` is the subdomain and maintenance key; `access` is `public`, `signin` (Authentik gate) or `lan`; `probe` is the name in the status API. Public services are probed from the internet by the status worker; LAN-only services are checked from inside by homelab-config `cloudflare/inside_probe.py` (job `bytefort-inside-probe` on the VM `jobs`, KV `inside` in BYTEFORT_UPTIME, `source: 'inside'`) and read `unknown` ("no reading") when that feed is over 12 min old. Gated services are probed at one ungated path (homelab-config `guests/110-authentik/sso-health-paths.py`).

**The site must keep working with the homelab down** (owner rule 2026-12-13): it is served from Cloudflare (static assets + KV), the status worker probes from Cloudflare, and nothing at request time may call the homelab. The homelab only pushes (deploys, maintenance state, deploy feed, inside feed). Maintenance the homelab turned on (`activatedBy` homelab-maint / homelab-svc-maint) is ignored by the site worker 10 min after its end time (`effectiveState`), so a dead homelab cannot leave the site stuck in maintenance. Tests: `node --test maintenance-worker/maintenance.test.mjs`.

**homelab-config enforces this list** (`cloudflare/site_catalog.py`, map `cloudflare/site-catalog.toml`): its CI fails when an Envoy vhost or a VM in `services.tf` has no card here (or no stated reason to be left out), when a mapped key has no card in `catalog.js` on `maintenance`, or when a card's `probe` is not probed by the status worker on branch `api`. So add the card here first, then the homelab PR goes green. Optional card fields: `host` (shown and linked instead of `<key>.bytefort.xyz`), `path` (link path), `link: false` (no link, for things that are not web pages, e.g. NTP), `idle` (state text when there is no probe). The 3D rack has 28 real bays (pve 8, pve2 8, TrueNAS 12); past that the 2U blank becomes an expansion shelf whose bay grid grows (3 rows, more columns), so every probed service always gets a caddy.

When adding or removing a service: `catalog.js`, `SERVICE_NAMES` in `maintenance/index.html`, the worker's `TARGETS` on branch `api` (if public) plus its health path in homelab-config (then deploy branch `api`, see the top), and `SUBDOMAIN_SERVICE_MAP` + `routes` in `maintenance-worker/` only if the subdomain should redirect during maintenance. The deployer uploads code only: a new route must also be added to the Worker in Cloudflare, and a removed one taken off there.

## Status history

The status worker (branch `api`) keeps per-IST-day rollups forever in KV `BYTEFORT_UPTIME` key `history` (`days[YYYY-MM-DD][probe]=[upMs,downMs,maintMs]`), incidents in `incidents`, and serves both at `GET /history` with `checkedAt` and `stale`. Older days can be backfilled into key `backfill` (`{source:'checkmk', note, generatedAt, days:{...same shape}}`); probe data wins where both exist and backfilled days are marked on /status. Days with no data are grey.

## Accessibility

Skip link to `#main`, one `<main>` landmark, `:focus-visible` outline, filter chips use `aria-pressed`, the status pill and maintenance notice are polite live regions and text is only rewritten when it changes. No content is hidden behind scroll animations. `prefers-reduced-motion` turns off smooth scrolling and transitions.

## Headers and CSP

Set in `_headers`. If you add an external script, font, image or fetch target, add its origin to the CSP there or the browser blocks it silently. `script-src` keeps `'unsafe-inline'` because Cloudflare injects inline scripts (bot challenge, Web Analytics) and the admin/maintenance pages use inline scripts. HSTS is set by Cloudflare itself. Responses the worker builds itself (`/admin`, the full-maintenance splash) may not get `_headers`, so those pages also carry a `noindex` meta tag.

The full-screen dialog uses `hidden` plus explicit `top/right/bottom/left` (no `inset`, no `backdrop-filter` on the overlay: Safari stacking bug and Cloudflare's minifier).

## Maintenance mode + admin panel

A second, separate Cloudflare Worker (`maintenance-worker/`) sits in front of `bytefort.xyz` and is distinct from the health-check worker (branch `api`) that serves `api.bytefort.xyz`.

| Path | Role |
|------|------|
| `maintenance-worker/worker.js` | Maintenance gate + admin API. Binds KV namespace `BYTEFORT_MAINT`, deployed as Worker `bytefort-site`. |
| `maintenance-worker/wrangler.toml` | Worker config. Admin password is a secret (`wrangler secret put ADMIN_PASSWORD`), never hardcoded. |
| `maintenance-worker/*.test.mjs` | Tests: the gate and its routes, admin and password guesses (`admin`), what the pages show without fresh data (`pages`), bans, maintenance, the homepage's "Pull a plug" and drawings (`home`), /deployments' bar, planned windows, the owner-only project page (`frontier`). |
| `admin/index.html` | Password-gated admin panel, served at `/admin` by the worker (fetches `admin/index.html` internally). |
| `maintenance/index.html` | Maintenance splash page, served whenever maintenance mode is enabled (fetches `maintenance/index.html` internally). |

Admin API routes (all under `/api/bf`, `X-BF-Secret` header required except `login`/`status`). These, and `/admin`, only apply on the root host (`bytefort.xyz`/`www.bytefort.xyz`) — the worker also routes each service subdomain listed in `maintenance-worker/wrangler.toml` for the maintenance gate, and some services (Vaultwarden) have their own native `/admin` path that must not be shadowed:
- `POST /admin/login` — validates password, returns it as the session token
- `POST /maintenance/toggle`, `/maintenance/message`, `/maintenance/services` — mutate maintenance state
- `GET /maintenance/status` — public, polled by `index.html` and `maintenance/index.html`

**Password guesses:** after 10 wrong ones in 5 minutes an address (IPv6: its /48) gets a 429 until the five minutes are over; while all addresses together have more than 50, each gets 3. Counted in memory and in Cloudflare's cache, so per Cloudflare location and at no KV cost. Other addresses, the owner's too, are never locked out by it. The password should still be long and random.

**KV rules in this worker:** `readKv()` remembers an answer for a few seconds (maintenance 10 s, feeds 30 s, schedule 5 min) because all of the owner's Workers share 100,000 free reads a day. A key that is missing is an empty value; a read that **fails** is an error: the route answers 503 and nothing is written, otherwise one bad read would replace the whole list with an empty one. Code that changes a value must read it with `ttlMs` 0. Visitors of the services are always let through when KV fails.

**Weekly scheduled maintenance** (homelab rolling reboots, Sundays 00:30 IST) is driven from the homelab, not from here: `cloudflare/bytefort_maint_sync.py` in homelab-config writes KV key `maintenance:schedule` (`{nextStart, nextEnd, summary}`) and, while the window runs, sets `maintenance:state` to partial maintenance with no affected services and `activatedBy: "homelab-maint"` (so subdomains keep working). `/api/bf/maintenance/status` returns these as `schedule` and `scheduled`; the services section shows the next window, and during it down services read "maintenance" and the nav reads MAINTENANCE. The sync never touches maintenance that the admin panel turned on.

Partial maintenance lets specific services through via `state.targetServices === 'partial'`: the worker matches the request's **subdomain** (`SUBDOMAIN_SERVICE_MAP` in `worker.js`, e.g. `jellyfin.bytefort.xyz` → `jellyfin`) against `state.affectedServices` — not the URL path, since services live on subdomains. Full maintenance blocks everything except `/admin`.

The worker only sees visitors from outside, and only on the subdomains it routes. For everyone else (home Wi-Fi goes straight to Envoy, and most services have no route here) the front door at home follows the switch: homelab-config `guests/101-rsproxy/envoy/bf-maint.py sync` polls `/api/bf/maintenance/status` every 15 s and, while `manual` is true, serves the maintenance page for the affected services. Keep `manual`, `targetServices`, `affectedServices` (keys = subdomains), `message` and `estimatedRestore` in that answer.

## Deployments page (`/deployments`)

**Owner rule (2026-12-24): one big bar at the top with one percentage and one end time, split by job like the iCloud storage bar, and a short legend (share of all work, how far, time left; at most five jobs, then "Other").** Everything else sits behind the closed "Details" line; put new information there, not beside the bar. `overall()` in the page works the bar out from the homelab jobs and running deploys (tests: `maintenance-worker/overall.test.mjs`). The maintenance banner is left off this page on purpose.

Self-contained: `deployments/index.html` (inline CSS/JS) + two worker routes answered before the maintenance gate, so it works during maintenance.

- `GET /api/bf/deploys` — public snapshot, the `public` half of KV `deploy` (workflow/job names, states, timings, ETAs, PR numbers; no titles, step names, links or addresses).
- `GET /api/bf/deploys/detail` — the `detail` half (adds PR titles, current/failing step, GitHub links); needs `X-BF-Secret` = admin password. The page reuses `/admin`'s `localStorage` key `bf_admin_ok`, so one login covers both.
- Both routes also return `work`, the "Homelab work" list (running, next, done) from KV `work:board` (one item per job, homelab-config `scripts/work.py` and `cloudflare/work_board.py`) and `work:live` (a whole list, `cloudflare/work_live.py`). Items with `owner: true` are dropped in the worker unless the admin password is sent.
- The key is written by the homelab, not here: homelab-config `cloudflare/deploy_status.py`, run by `.github/workflows/deploy-status.yml` on every start/end of a deploy or PR-CI run; it looks at GitHub once a minute while anything runs, and rewrites the key on a change (at most every 90 s) or after 10 min. The page asks every 20 s while it is visible, flags the feed stale if `active` and older than 15 min, and says so when it has no data.
- A rebuild of the site only needs to keep the two routes, the KV key and the page (or render the same JSON).

## Owner's project page (`/deployments-frontier`)

An owner-only page: modules with their steps, a percentage each and a check at 100. **This repo is public and the project is private: never write here (code, comments, tests, commits, pull requests) what the project is or what its modules are called.** The page file is an empty shell; every word about the project comes from `GET /api/bf/frontier`, which answers 401 without `X-BF-Secret` (the login of /admin and /deployments). No public answer may mention it. The link on /deployments comes with `/api/bf/deploys/detail` (`OWNER_PAGES` in the worker), so no public page names the address; a test holds that for every file the site serves.

- KV `project:frontier` in `BYTEFORT_MAINT`, written by the homelab (homelab-config `cloudflare/frontier_board.py`, at most once a minute): `{title, groups: [{title, about, modules: [{key, title, about, by, now, seen, steps: [{text, done?, proof?, again?}]}]}], map}`. `map` says where each module stands in the picture on top (`outside`, `doors`, `core`, `boxes`, `road`) and brings the picture's words; without it the page shows only the list. `done` is a time or only a day; `again` says why a finished step was opened again.
- A percentage is finished steps out of all, rounded down, so 100 means every step. Nothing is estimated (tests: `maintenance-worker/frontier.test.mjs`).

## Blocked visitors (`/blocked`)

KV `ban:list` in `BYTEFORT_MAINT` (written by the homelab): `{bans: {<address>: {kind, until}}, appeals: {<address>: {state: checking|lifted|kept, why, at}}}`. `GET /api/bf/ban` returns only the caller's own address. `POST /api/bf/ban/appeal` takes one of four fixed reasons (no free text), only from an address in the list, once a day, and writes `ban:appeal:<address>` (24 h). The front door at home (`cf-ban-sync.py`) picks it up within a minute and lifts or keeps the ban by fixed rules. When Cloudflare's bot check answers one of the page's background requests, the page reloads so that the check can run, then sends the appeal again. Texts for `kind` and `why` are in `blocked/index.html`; the codes come from homelab-config (`cf-ban-sync.py`).

## Status page routes (site worker)

Answered before the maintenance gate: `/status` (status/index.html), `GET /api/bf/incidents` (admin notes, KV `incidents:notes` in `BYTEFORT_MAINT`), `/status/feed.atom` and `/status/feed.json` (auto incidents from `api.bytefort.xyz/history` + notes, newest 100), and the shared assets in `SHELL_ASSETS` (`/styles.css`, `/shell.js`, `/planned.js`, `/catalog.js`, `/favicon.svg`, the `app.*` files, `/status/status.js`) so /status and /deployments keep working during full maintenance. Admin: `POST /api/bf/incidents/save`, `/api/bf/incidents/delete` (X-BF-Secret).
