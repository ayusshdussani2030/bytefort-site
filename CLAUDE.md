# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Which branch is live

**`maintenance` is the branch that is live on bytefort.xyz**, deployed as the Cloudflare Worker `bytefort-site` (config `maintenance-worker/wrangler.toml`, which serves this directory as Workers static assets). The repository's default branch `bytefort-site` is an older static-only copy, and `api`/`api-bytefort`/`website` carry the `bytefort-metrics` health worker (`worker/`) behind `api.bytefort.xyz`. Branch from `maintenance` and open pull requests against it. Check the live site with `curl -s https://bytefort.xyz/ | md5sum` against `git show origin/maintenance:index.html | md5sum` (Cloudflare injects a challenge script into the HTML, so compare `script.js`/`styles.css` for an exact match).

## Dev server

```bash
npx serve -p 3000 .
```

No build step, no bundler, no dependencies beyond Google Fonts. `/api/bf/maintenance/status` only exists behind the worker, so locally the maintenance notice stays hidden.

## Files

| File | Role |
|------|------|
| `index.html` | Markup only: top bar with status pill, hero (stats, maintenance notice, schedule line), `#services`, `#platform`, `#hardware`, footer, full-screen maintenance dialog. SEO/Open Graph meta in `<head>`. |
| `styles.css` | All styling. Design tokens in `:root`. No preprocessor, no animation library. |
| `script.js` | One IIFE: the service catalogue (`SERVICES`, `CATS`, `PLATFORM`), cards and filter chips, live status (`api.bytefort.xyz/metrics`, every 60 s), uptime (`/uptime`, every 5 min), maintenance (`/api/bf/maintenance/status`, every 30 s) with per-service countdowns, the schedule line and the full-screen notice. Everything is built with DOM methods, never `innerHTML` of remote data. |
| `deployments/index.html` | The /deployments page (self-contained, see below). |
| `_headers` | Security headers (CSP, nosniff, frame denial, referrer/permissions policy) for the static assets. |
| `robots.txt`, `sitemap.xml` | Crawl rules and the one-page sitemap. |
| `.assetsignore` | Keeps docs, worker source and `.git` out of the published assets. Anything not listed here is public. |
| `favicon.svg` | Dark rounded square with `bf` in cyan. |

Rebuilt from scratch twice on 2026-12-13. The current design is **"the rack"** (the owner asked for nothing kept from the old dark theme): light paper background `#f3efe6`, ink `#17150f`, safety-orange accent `#ff5b14`, traffic-light status colours, fonts Bricolage Grotesque + IBM Plex Mono, hard offset shadows. Each category is a rack shelf and each service a 1U unit with a blinking LED. The maintenance view (overlay in `index.html`, the splash `maintenance/index.html`, and the Envoy per-service page in homelab-config `guests/101-rsproxy/envoy/bf-maint.py`) is the same cartoon: a robot hammering a slid-out unit, a flip-clock countdown, a sweating robot when it runs over, and tap-the-robot "turbo". `/admin` uses the same palette (CSS variables only). `maintenance-notice.js` was folded into `script.js`.

`maintenance/index.html` is served for **every path** during full maintenance, so it must stay self-contained (inline CSS/JS, data-URI favicon).

## Services

`SERVICES` at the top of `script.js` is the catalogue: every Envoy vhost of the homelab. `key` is the subdomain and the maintenance key; `access` is `public` (open), `signin` (Authentik gate) or `lan` (Envoy refuses it from the internet; LAN/NetBird only); `probe` is the service's name in the status API, or `null` for LAN-only services, which the public status worker cannot reach. Gated services are probed at one path Authentik leaves open (homelab-config `guests/110-authentik/sso-health-paths.py`), never through the login redirect, which the worker counts as down.

When adding or removing a service: `SERVICES` in `script.js`, `SERVICE_NAMES` in `maintenance/index.html`, the checkbox list in `admin/index.html`, the worker's `TARGETS` on branch `api` (if it is public) plus its health path in homelab-config, and `SUBDOMAIN_SERVICE_MAP` + `routes` in `maintenance-worker/` only if the subdomain should be redirected during maintenance.

When the status API cannot be reached, the cards keep their last known state and a notice says so. "Public, online now" counts only services the API reports.

Uptime history was restarted on 2026-12-13 (worker snapshot v3): the earlier history counted Authentik-gated services as down and held the figure near 81%.

## Accessibility

Skip link to `#main`, one `<main>` landmark, `:focus-visible` outline, filter chips use `aria-pressed`, the status pill and maintenance notice are polite live regions and text is only rewritten when it changes. No content is hidden behind scroll animations. `prefers-reduced-motion` turns off smooth scrolling and transitions.

## Headers and CSP

Set in `_headers`. If you add an external script, font, image or fetch target, add its origin to the CSP there or the browser blocks it silently. `script-src` keeps `'unsafe-inline'` because Cloudflare injects inline scripts (bot challenge, Web Analytics) and the admin/maintenance pages use inline scripts. HSTS is set by Cloudflare itself. Responses the worker builds itself (`/admin`, the full-maintenance splash) may not get `_headers`, so those pages also carry a `noindex` meta tag.

The full-screen dialog uses `hidden` plus explicit `top/right/bottom/left` (no `inset`, no `backdrop-filter` on the overlay: Safari stacking bug and Cloudflare's minifier).

## Maintenance mode + admin panel

A second, separate Cloudflare Worker (`maintenance-worker/`) sits in front of `bytefort.xyz` and is distinct from the `worker/` health-check worker that serves `api.bytefort.xyz`.

| Path | Role |
|------|------|
| `maintenance-worker/worker.js` | Maintenance gate + admin API. Binds KV namespace `BYTEFORT_MAINT`, deployed as Worker `bytefort-site`. |
| `maintenance-worker/wrangler.toml` | Worker config. Admin password is a secret (`wrangler secret put ADMIN_PASSWORD`), never hardcoded. |
| `maintenance-worker/setup.js` | One-time helper to create the `BYTEFORT_MAINT` KV namespace. |
| `admin/index.html` | Password-gated admin panel, served at `/admin` by the worker (fetches `admin/index.html` internally). |
| `maintenance/index.html` | Maintenance splash page, served whenever maintenance mode is enabled (fetches `maintenance/index.html` internally). |

Admin API routes (all under `/api/bf`, `X-BF-Secret` header required except `login`/`status`). These, and `/admin`, only apply on the root host (`bytefort.xyz`/`www.bytefort.xyz`) — the worker also routes each service subdomain listed in `maintenance-worker/wrangler.toml` for the maintenance gate, and some services (Vaultwarden) have their own native `/admin` path that must not be shadowed:
- `POST /admin/login` — validates password, returns it as the session token
- `POST /maintenance/toggle`, `/maintenance/message`, `/maintenance/services` — mutate maintenance state
- `GET /maintenance/status` — public, polled by `index.html` and `maintenance/index.html`

**Weekly scheduled maintenance** (homelab rolling reboots, Sundays 00:30 IST) is driven from the homelab, not from here: `cloudflare/bytefort_maint_sync.py` in homelab-config writes KV key `maintenance:schedule` (`{nextStart, nextEnd, summary}`) and, while the window runs, sets `maintenance:state` to partial maintenance with no affected services and `activatedBy: "homelab-maint"` (so subdomains keep working). `/api/bf/maintenance/status` returns these as `schedule` and `scheduled`; the services section shows the next window, and during it down services read "maintenance" and the nav reads MAINTENANCE. The sync never touches maintenance that the admin panel turned on.

Partial maintenance lets specific services through via `state.targetServices === 'partial'`: the worker matches the request's **subdomain** (`SUBDOMAIN_SERVICE_MAP` in `worker.js`, e.g. `jellyfin.bytefort.xyz` → `jellyfin`) against `state.affectedServices` — not the URL path, since services live on subdomains. Full maintenance blocks everything except `/admin`.

## Deployments page (`/deployments`)

Self-contained: `deployments/index.html` (inline CSS/JS) + two worker routes answered before the maintenance gate, so it works during maintenance.

- `GET /api/bf/deploys` — public snapshot from KV `deploy:public` (workflow/job names, states, timings, ETAs, PR numbers; no titles, step names, links or addresses).
- `GET /api/bf/deploys/detail` — KV `deploy:detail` (adds PR titles, current/failing step, GitHub links); needs `X-BF-Secret` = admin password. The page reuses `/admin`'s `localStorage` key `bf_admin_ok`, so one login covers both.
- Both keys are written by the homelab, not here: homelab-config `cloudflare/deploy_status.py`, run by `.github/workflows/deploy-status.yml` on every start/end of a deploy or PR-CI run; it polls GitHub every 20 s while anything runs and writes only on change (+3 min heartbeat). The page flags the feed stale if `active` and older than 6 min.
- A rebuild of the site only needs to keep the two routes, the two KV keys and the page (or render the same JSON).
