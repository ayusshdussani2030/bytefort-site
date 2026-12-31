// worker.js — bytefort.xyz maintenance gate + admin API
// Bind BYTEFORT_MAINT (KV namespace) in wrangler.toml
// Set the admin password as a secret, not in source: `wrangler secret put ADMIN_PASSWORD`

const MAX_API_ATTEMPTS = 10; // the owner's own changes per minute (each is a KV write)

// ── Helpers ─────────────────────────────────────────────
function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders }
  });
}

function getSecret(req) {
  return req.headers.get('X-BF-Secret') || '';
}

// The root domain has no real network origin — it's served entirely from
// Cloudflare's edge via the ASSETS binding (see [assets] in wrangler.toml).
function fetchAsset(env, req, pathname) {
  return env.ASSETS.fetch(new Request(new URL(pathname, req.url), {
    headers: { Accept: 'text/html' }
  }));
}

// ── Admin password: guesses are limited ─────────────────
// Wrong passwords count per address, wherever they are tried (login, admin API, detailed
// deployments). An address gets GUESSES in five minutes; while all addresses together make
// more than GUESSES_ALL, each one gets only GUESSES_BUSY. So a stranger can never use up
// the owner's tries, and the owner's own typos are forgotten after five minutes.
// Counted in memory and in the cache of the Cloudflare location, because an instance does
// not live long. Not in KV: each guess would use one of the 1,000 free writes a day.
const GUESS_WINDOW_S = 300, GUESSES = 10, GUESSES_ALL = 50, GUESSES_BUSY = 3;
const guesses = new Map(); // who -> wrong tries, each its time in ms * 1000 plus a running number
let tries = Math.floor(Math.random() * 1000);
const recent = (t, now) => now - t / 1000 < GUESS_WINDOW_S * 1000;
const guessUrl = (who) => 'https://guesses.invalid/' + encodeURIComponent(who); // no host of ours, so nobody can ask for it

// One home or phone has a whole IPv6 network to itself, so those count together (/48).
function guesser(req) {
  const ip = clientIp(req);
  return ip.includes(':') ? 'v6-' + (ipValue(ip)[1] >> 80n).toString(16) : ip || 'unknown';
}

async function wrongTries(who, now) {
  let seen = guesses.get(who) || [];
  try {
    const kept = await caches.default.match(guessUrl(who));
    if (kept) seen = seen.concat(await kept.json());
  } catch (e) {} // no cache here: memory alone
  return [...new Set(seen)].filter((t) => recent(t, now));
}

// null for the right password, else the answer to send.
async function checkPassword(req, env, given) {
  if (!env.ADMIN_PASSWORD || typeof given !== 'string' || !given) return json({ error: 'invalid-password' }, 401);
  const now = Date.now(), mine = now * 1000 + (tries++ % 1000), who = [guesser(req), 'all'];
  const forget = () => who.forEach((w) => guesses.set(w, (guesses.get(w) || []).filter((t) => t !== mine)));
  if (guesses.size > 5000) for (const [w, times] of guesses) if (!times.some((t) => recent(t, now))) guesses.delete(w);
  // Counted before the first wait, so that tries sent at the same moment see each other.
  who.forEach((w) => guesses.set(w, [...(guesses.get(w) || []), mine]));
  const [own, all] = await Promise.all(who.map((w) => wrongTries(w, now)));
  if (own.length > (all.length > GUESSES_ALL ? GUESSES_BUSY : GUESSES)) {
    forget(); // a refused try is not checked, so it does not make the wait longer either
    return json({ error: 'rate-limited' }, 429, { 'Retry-After': String(GUESS_WINDOW_S) });
  }
  if (given === env.ADMIN_PASSWORD) { forget(); return null; }
  await Promise.all([own, all].map(async (times, i) => {
    const kept = times.slice(-2 * GUESSES_ALL);
    guesses.set(who[i], [...new Set([...kept, ...(guesses.get(who[i]) || [])])]);
    try {
      await caches.default.put(guessUrl(who[i]), new Response(JSON.stringify(kept), { headers: { 'Cache-Control': 'max-age=' + GUESS_WINDOW_S } }));
    } catch (e) {}
  }));
  return json({ error: 'invalid-password' }, 401);
}

// Rate limit: max attempts per minute
const rateLimits = new Map();
function checkRateLimit(name) {
  const key = name || 'default';
  const now = Date.now();
  let entries = rateLimits.get(key) || [];
  entries = entries.filter(t => now - t < 60000);
  if (entries.length >= MAX_API_ATTEMPTS) return json({ error: 'rate-limited' }, 429);
  entries.push(now);
  rateLimits.set(key, entries);
  return null;
}

// ── KV access ───────────────────────────────────────────
// The free plan counts every read (100,000 a day for everything here), so what visitors ask
// for is remembered for a few seconds. Whoever changes a value reads KV itself (ttlMs 0).
// A read that fails throws: "could not read" must never look like "nothing stored".
// Linked on /deployments once the password was right; no public file or answer names them.
const OWNER_PAGES = [{ path: '/deployments-frontier', title: 'The project, module by module' }];
const STATE_MS = 10000, SCHEDULE_MS = 300000, FEED_MS = 30000;
const remembered = new WeakMap(); // KV binding -> Map(key -> { at, value })
async function readKv(kv, key, ttlMs) {
  if (!remembered.has(kv)) remembered.set(kv, new Map());
  const mem = remembered.get(kv), hit = mem.get(key), now = Date.now();
  if (hit && now - hit.at < ttlMs) return hit.value;
  const value = await kv.get(key, 'json');
  mem.set(key, { at: now, value });
  return value;
}
const tryLater = () => json({ error: 'try-later' }, 503, { 'Cache-Control': 'no-store' });

async function getState(kv, ttlMs) {
  return (await readKv(kv, 'maintenance:state', ttlMs)) || noMaintenance();
}

function noMaintenance() {
  return {
    enabled: false,
    message: 'Hey — we\'re doing some maintenance on the homelab. Everything will be back up in a few hours.',
    estimatedRestore: null,
    targetServices: 'all',
    affectedServices: [],
    activatedAt: null,
    activatedBy: 'admin'
  };
}

// Maintenance the homelab turned on (the weekly window, or one service) ends on its
// own here if the homelab cannot switch it off: bytefort.xyz runs on Cloudflare so
// that it keeps telling the truth when the homelab is down, and a record left on by
// a dead homelab would otherwise show "maintenance" forever and hide the outage.
// Admin-panel maintenance never ends here; only the homelab's own entries still in its
// record do. GRACE covers a sync running late.
const HOMELAB_BY = ['homelab-maint', 'homelab-svc-maint'];
const HOMELAB_GRACE_MS = 10 * 60000;
function effectiveState(state, now = Date.now()) {
  if (!state || !state.enabled) return state;
  const live = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) && t + HOMELAB_GRACE_MS > now; };
  const sm = state.svcMaint && typeof state.svcMaint === 'object' ? state.svcMaint : {};
  const keptSvc = Object.fromEntries(Object.entries(sm).filter(([, until]) => live(until)));
  if (!HOMELAB_BY.includes(state.activatedBy)) return state.svcMaint ? { ...state, svcMaint: keptSvc } : state;
  const windowOn = state.activatedBy === 'homelab-maint' && live(state.estimatedRestore);
  const affected = (state.affectedServices || []).filter((k) => !(k in sm) || k in keptSvc);
  if (!windowOn && !affected.length) {
    return { ...state, enabled: false, affectedServices: [], svcMaint: {}, activatedBy: 'admin', expiredHomelab: true };
  }
  return { ...state, svcMaint: keptSvc, affectedServices: affected, activatedBy: windowOn ? state.activatedBy : 'homelab-svc-maint' };
}

async function putState(kv, state) {
  await kv.put('maintenance:state', JSON.stringify(state));
}

// Maps a service subdomain (e.g. "jellyfin" from jellyfin.bytefort.xyz) to its
// canonical key in state.affectedServices. The root domain has no subdomain.
const SUBDOMAIN_SERVICE_MAP = {
  auth: 'auth',
  jellyfin: 'jellyfin',
  seerr: 'seerr',
  netbird: 'netbird',
  ripper: 'ripper',
  speedtest: 'speedtest',
  vault: 'vault',
  homeassistant: 'homeassistant'
};

const ROOT_HOSTS = new Set(['bytefort.xyz', 'www.bytefort.xyz']);

function subdomainOf(hostname) {
  const host = hostname.toLowerCase();
  if (ROOT_HOSTS.has(host)) return '';
  return host.endsWith('.bytefort.xyz') ? host.slice(0, -'.bytefort.xyz'.length) : host;
}


// ── Incident notes and feeds (bytefort.xyz/status) ─────────
const NOTES_KEY = 'incidents:notes';
const MAX_NOTES = 500;
const NOTE_STATUS = ['investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'note'];
// What is being worked on, as one visitor may see it: the agents' board (one item per
// job) and the list sent whole. Items marked `owner` never leave the worker without the
// admin password, not even their number.
function workView(parts, detail) {
  parts = parts.filter((p) => p && Array.isArray(p.items));
  if (!parts.length) return null;
  return {
    updated: parts.map((p) => p.updated || '').sort().pop(),
    signin: (parts.find((p) => p.signin) || {}).signin || null,
    items: parts.flatMap((p) => p.items).filter((i) => i && (detail || !i.owner)),
  };
}

const SHELL_ASSETS = new Set(['/styles.css', '/shell.js', '/planned.js', '/catalog.js', '/icons.js', '/board.js', '/favicon.svg', '/favicon-32.png', '/favicon-16.png', '/apple-touch-icon.png', '/app.css', '/app.js', '/app.webmanifest', '/icon-192.png', '/icon-512.png', '/status/status.js']);
const HISTORY_URL = 'https://api.bytefort.xyz/history';

async function getNotes(kv, ttlMs) {
  const raw = await readKv(kv, NOTES_KEY, ttlMs);
  if (raw !== null && !Array.isArray(raw)) throw new Error(NOTES_KEY + ' is not a list');
  return raw || [];
}

function isoOrNull(v) {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function cleanNote(body) {
  const title = String(body.title || '').trim().slice(0, 140);
  if (!title) return null;
  const now = new Date().toISOString();
  return {
    id: /^[a-z0-9-]{4,40}$/.test(String(body.id || '')) ? String(body.id) : 'n-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    title,
    body: String(body.body || '').slice(0, 4000),
    status: NOTE_STATUS.includes(body.status) ? body.status : 'note',
    services: Array.isArray(body.services)
      ? body.services.map((k) => String(k).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40)).filter(Boolean).slice(0, 40)
      : [],
    start: isoOrNull(body.start) || now,
    end: isoOrNull(body.end),
    created: now,
    updated: now,
  };
}

// Automatic incidents (status worker) + notes, newest first, for the feeds.
async function feedItems(kv) {
  const items = [];
  try {
    const res = await fetch(HISTORY_URL, { cf: { cacheTtl: 60 } });
    if (res.ok) {
      const h = await res.json();
      for (const i of (h.incidents || [])) {
        const names = [...new Set((i.services || []).map((e) => e.name))];
        const kind = i.kind === 'maintenance' ? 'Maintenance' : 'Outage';
        const lasted = i.end ? Math.round((Date.parse(i.end) - Date.parse(i.start)) / 60000) : null;
        items.push({
          id: 'auto-' + i.id, title: kind + ': ' + names.join(', ') + (i.end ? '' : ' (ongoing)'),
          text: kind + ' of ' + names.join(', ') + ', detected by the internet probes. ' +
            (i.end ? 'Lasted ' + lasted + ' min, until ' + i.end + '.' : 'Still ongoing.'),
          start: i.start, updated: i.end || i.start,
        });
      }
    }
  } catch (e) {}
  for (const n of await getNotes(kv, FEED_MS).catch(() => [])) {
    items.push({
      id: n.id, title: n.title + ' [' + n.status + ']',
      text: n.body + (n.services.length ? '\nAffects: ' + n.services.join(', ') : ''),
      start: n.start, updated: n.updated || n.start,
    });
  }
  return items.sort((a, b) => Date.parse(b.start) - Date.parse(a.start)).slice(0, 100);
}

function jsonFeed(items) {
  return {
    version: 'https://jsonfeed.org/version/1.1',
    title: 'bytefort status',
    home_page_url: 'https://bytefort.xyz/status',
    feed_url: 'https://bytefort.xyz/status/feed.json',
    items: items.map((i) => ({
      id: i.id, url: 'https://bytefort.xyz/status#' + i.id, title: i.title,
      content_text: i.text, date_published: i.start, date_modified: i.updated,
    })),
  };
}

function xmlEsc(t) {
  return String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

function atomFeed(items) {
  const updated = items.length ? items.map((i) => i.updated).sort().pop() : new Date().toISOString();
  return '<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">' +
    '<title>bytefort status</title><id>https://bytefort.xyz/status</id>' +
    '<link href="https://bytefort.xyz/status"/><link rel="self" href="https://bytefort.xyz/status/feed.atom"/>' +
    '<updated>' + xmlEsc(updated) + '</updated><author><name>bytefort</name></author>' +
    items.map((i) => '<entry><id>tag:bytefort.xyz,2026:' + xmlEsc(i.id) + '</id><title>' + xmlEsc(i.title) + '</title>' +
      '<link href="https://bytefort.xyz/status"/><published>' + xmlEsc(i.start) + '</published><updated>' + xmlEsc(i.updated) + '</updated>' +
      '<content type="text">' + xmlEsc(i.text) + '</content></entry>').join('') +
    '</feed>\n';
}

// ── Blocked visitors (bytefort.xyz/blocked) ─────────────
// The homelab sends a visitor here when CrowdSec has banned their address (homelab-config
// guests/101-rsproxy/crowdsec/cf-ban-sync.py). It writes KV `ban:list` = {bans, appeals}
// keyed by address and collects `ban:appeal:<address>`; the front door at home answers. A visitor
// only ever sees, and appeals for, the address they come from. Nothing typed is accepted:
// the reason is one of a fixed list. One KV write per banned address and day, so a flood of
// appeals cannot use up the account's daily writes.
const BAN_REASONS = new Set(['login', 'browsing', 'shared', 'unsure']);
const appealed = new Map(); // address -> time, for the minute KV still answers "no appeal yet"

// CrowdSec writes IPv6 the short way; so does the URL parser.
function clientIp(req) {
  const ip = (req.headers.get('CF-Connecting-IP') || '').trim().toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
  if (!/^[0-9a-f:.]{2,45}$/.test(ip) || !ip.includes(':')) return '';
  try { return new URL('http://[' + ip + ']/').hostname.slice(1, -1); } catch (e) { return ''; }
}

// An address as [its length in bits, its number].
function ipValue(ip) {
  if (!ip.includes(':')) return [32, ip.split('.').reduce((n, p) => n * 256n + BigInt(p), 0n)];
  const [a, b] = ip.split('::').map((s) => (s ? s.split(':') : []));
  const parts = b ? [...a, ...Array(8 - a.length - b.length).fill('0'), ...b] : a;
  return [128, parts.reduce((n, p) => n * 65536n + BigInt('0x' + p), 0n)];
}

function inNetwork(ip, net) {
  try {
    const [base, len] = net.split('/'), [bits, value] = ipValue(ip), [netBits, netValue] = ipValue(base);
    const host = BigInt(bits - Number(len));
    return bits === netBits && value >> host === netValue >> host;
  } catch (e) { return false; }
}

async function banView(kv, ip, now = Date.now()) {
  const list = (await kv.get('ban:list', 'json').catch(() => null)) || {};
  const live = (b) => Boolean(b && Date.parse(b.until) > now);
  let ban = Object.hasOwn(list.bans || {}, ip) ? list.bans[ip] : null;
  let appeal = Object.hasOwn(list.appeals || {}, ip) ? list.appeals[ip] : null;
  if (ip && !live(ban)) {
    // The whole network may be blocked. Nobody at home answers an appeal for one of its addresses.
    const net = Object.keys(list.bans || {}).find((n) => n.includes('/') && live(list.bans[n]) && inNetwork(ip, n));
    if (net) { ban = list.bans[net]; appeal = { state: 'kept', why: 'network' }; }
  }
  const banned = live(ban);
  if (!appeal && banned && await kv.get('ban:appeal:' + ip)) appeal = { state: 'checking' };
  return {
    ip, banned,
    kind: banned ? ban.kind : null,
    until: banned ? ban.until : null,
    appeal: appeal ? { state: appeal.state, why: appeal.why || null } : null,
  };
}

async function banRoute(req, env, url) {
  const kv = env.BYTEFORT_MAINT;
  const noStore = { 'Cache-Control': 'no-store' };
  const ip = clientIp(req);
  if (url.pathname === '/api/bf/ban' && req.method === 'GET') return json(await banView(kv, ip), 200, noStore);
  if (url.pathname !== '/api/bf/ban/appeal' || req.method !== 'POST') return json({ error: 'not-found' }, 404, noStore);
  if (req.headers.get('Origin') !== url.origin) return json({ error: 'forbidden' }, 403, noStore);
  const text = await req.text();
  let reason = '';
  try { reason = text.length < 200 ? JSON.parse(text).reason : ''; } catch (e) {}
  if (!BAN_REASONS.has(reason)) return json({ error: 'bad-request' }, 400, noStore);
  const now = Date.now();
  if (now - (appealed.get(ip) || 0) < 120000) return json({ error: 'already-appealed' }, 409, noStore);
  const view = await banView(kv, ip, now);
  if (!view.banned) return json({ error: 'not-blocked' }, 403, noStore);
  if (view.appeal) return json({ error: 'already-appealed' }, 409, noStore);
  if (appealed.size > 1000) appealed.clear();
  appealed.set(ip, now);
  try {
    await kv.put('ban:appeal:' + ip, JSON.stringify({ reason, at: new Date(now).toISOString() }), { expirationTtl: 86400 });
  } catch (e) {
    appealed.delete(ip);
    return json({ error: 'try-later' }, 503, noStore);
  }
  return json({ success: true }, 202, noStore);
}

// ── Request handler ─────────────────────────────────────
async function handleRequest(req, env) {
  const url = new URL(req.url);
  const kv = env.BYTEFORT_MAINT;
  const isRootHost = ROOT_HOSTS.has(url.hostname.toLowerCase());

  // Admin panel and admin API only ever apply to the root domain — this worker
  // also fronts service subdomains (e.g. vault.bytefort.xyz), and some of those
  // services have their own native /admin route (Vaultwarden) that must not be
  // shadowed.
  if (isRootHost) {
    // ── Admin auth endpoint ─────────────────────────────
    if (url.pathname === '/api/bf/admin/login' && req.method === 'POST') {
      const body = await req.json().catch(() => null);
      if (!body) return json({ error: 'bad-request' }, 400);
      return (await checkPassword(req, env, body.password)) || json({ success: true, token: env.ADMIN_PASSWORD });
    }

    // ── API routes (require auth) ───────────────────────
    const adminPaths = [
      '/api/bf/maintenance/toggle',
      '/api/bf/maintenance/message',
      '/api/bf/maintenance/services',
      '/api/bf/incidents/save',
      '/api/bf/incidents/delete'
    ];

    const isAdminRoute = adminPaths.some(p => url.pathname.startsWith(p));

    if (isAdminRoute) {
      const authErr = await checkPassword(req, env, getSecret(req));
      if (authErr) return authErr;
      const rateErr = checkRateLimit('admin-api');
      if (rateErr) return rateErr;

      const body = await req.json().catch(() => ({}));
      let state, notes;
      try {
        if (url.pathname.startsWith('/api/bf/incidents/')) notes = await getNotes(kv, 0);
        else state = await getState(kv, 0);
      } catch (e) {
        return tryLater(); // writing now would put a nearly empty record over the full one
      }
      const now = new Date().toISOString();
      const hours = Number(body.durationHours) > 0 ? Math.min(Number(body.durationHours), 168) : 0;
      const endIn = (h) => new Date(Date.now() + h * 3600000).toISOString();

      if (url.pathname === '/api/bf/maintenance/toggle') {
        if (body.enabled === undefined) return json({ error: 'enabled-required' }, 400);
        // A save during maintenance keeps the time it started.
        if (!body.enabled || !state.enabled || HOMELAB_BY.includes(state.activatedBy)) state.activatedAt = now;
        state.enabled = Boolean(body.enabled);
        state.activatedBy = body.activatedBy || 'admin';
        if (!body.enabled) {
          state.estimatedRestore = null;
        } else if (hours || !(Date.parse(state.estimatedRestore) > Date.now())) {
          state.estimatedRestore = endIn(hours || 2);
        }
        if (body.message !== undefined) state.message = body.message;
        if (body.targetServices) {
          state.targetServices = body.targetServices;
          state.affectedServices = body.affectedServices || [];
        }
        await putState(kv, state);
        return json({ success: true, state });
      }

      if (url.pathname === '/api/bf/maintenance/message') {
        if (body.message !== undefined) state.message = body.message;
        if (hours && state.enabled) state.estimatedRestore = endIn(hours);
        await putState(kv, state);
        return json({ success: true });
      }

      if (url.pathname === '/api/bf/incidents/save') {
        const clean = cleanNote(body);
        if (!clean) return json({ error: 'title-required' }, 400);
        const i = notes.findIndex((n) => n.id === clean.id);
        if (i >= 0) { clean.created = notes[i].created; notes[i] = clean; }
        else { if (notes.length >= MAX_NOTES) return json({ error: 'too-many-notes' }, 400); notes.push(clean); }
        await kv.put(NOTES_KEY, JSON.stringify(notes));
        return json({ success: true, note: clean });
      }

      if (url.pathname === '/api/bf/incidents/delete') {
        const left = notes.filter((n) => n.id !== String(body.id || ''));
        if (left.length === notes.length) return json({ error: 'not-found' }, 404);
        await kv.put(NOTES_KEY, JSON.stringify(left));
        return json({ success: true });
      }

      if (url.pathname === '/api/bf/maintenance/services') {
        if (body.target) {
          state.targetServices = body.target;
          if (body.services) state.affectedServices = body.services;
        }
        await putState(kv, state);
        return json({ success: true });
      }
    }

    // ── Public status endpoint (no auth needed) ─────────
    if (url.pathname === '/api/bf/maintenance/status') {
      // Not readable is not "off": the front door at home would take its pages down.
      // The panel sends the password and sees its own change at once.
      let state;
      try { state = effectiveState(await getState(kv, getSecret(req) ? 0 : STATE_MS)); } catch (e) { return tryLater(); }
      // The weekly maintenance window, written by the homelab
      // (homelab-config cloudflare/bytefort_maint_sync.py).
      const schedule = await readKv(kv, 'maintenance:schedule', SCHEDULE_MS).catch(() => null);
      return json({
        scheduled: state.activatedBy === 'homelab-maint',
        schedule: schedule,
        enabled: state.enabled,
        // Switched on in /admin, not by the homelab. The front door at home (Envoy) reads
        // this and puts its maintenance page on these services (homelab-config
        // guests/101-rsproxy/envoy/bf-maint.py sync), because a visitor on the home
        // network never passes through this worker.
        manual: Boolean(state.enabled) && !HOMELAB_BY.includes(state.activatedBy),
        message: state.message,
        estimatedRestore: state.estimatedRestore,
        targetServices: state.targetServices,
        affectedServices: state.affectedServices,
        activatedAt: state.activatedAt,
        // Per-service expected return times ({ jellyfin: ISO, ... }), written by
        // the homelab's per-service maintenance (homelab-manage action=maintenance).
        services: state.enabled && state.svcMaint && typeof state.svcMaint === 'object'
          ? state.svcMaint : {},
        serverTime: new Date().toISOString(),
        timeRemaining: state.estimatedRestore
          ? Math.max(0, new Date(state.estimatedRestore).getTime() - Date.now())
          : null
      });
    }

    // ── Deployments (bytefort.xyz/deployments) ──────────
    // The homelab writes two views (homelab-config cloudflare/deploy_status.py):
    // public has no titles, step names, links or addresses; detail
    // has them and is served only with the admin password. Answered before the
    // maintenance gate so the page works while the site is in maintenance.
    if (url.pathname === '/api/bf/deploys' || url.pathname === '/api/bf/deploys/detail') {
      const detail = url.pathname.endsWith('/detail');
      if (detail) {
        const authErr = await checkPassword(req, env, getSecret(req));
        if (authErr) return authErr;
      }
      // Since 2026-12-15 both views live in one key, `deploy` = {public, detail}, so each
      // snapshot is one KV write instead of two (free plan: 1,000 writes a day for the
      // whole account). The old two keys are still read until the homelab writes `deploy`.
      let snap = null;
      // What the homelab's helpers are working on (homelab-config cloudflare/work_board.py
      // and work_live.py).
      let work = null;
      try {
        const [both, ...lists] = await Promise.all(['deploy', 'work:board', 'work:live'].map((k) => readKv(kv, k, FEED_MS)));
        if (both && typeof both === 'object') snap = (detail ? both.detail : both.public) || null;
        if (!snap) snap = await readKv(kv, detail ? 'deploy:detail' : 'deploy:public', FEED_MS);
        work = workView(lists, detail);
      } catch (e) {
        return tryLater(); // the page keeps what it has and says how old that is
      }
      return json(
        { snapshot: snap, work, serverTime: new Date().toISOString(), detail, ...(detail ? { pages: OWNER_PAGES } : {}) },
        200,
        { 'Cache-Control': 'no-store' }
      );
    }

    // ── The owner's project page ────────────────────────
    // Every module of it with its steps, written by the homelab. Nothing of it, not even
    // its name, leaves the worker without the admin password.
    if (url.pathname === '/api/bf/frontier') {
      const authErr = await checkPassword(req, env, getSecret(req));
      if (authErr) return authErr;
      let stored;
      try { stored = await readKv(kv, 'project:frontier', FEED_MS); } catch (e) { return tryLater(); }
      const project = stored && Array.isArray(stored.groups) ? { title: stored.title, groups: stored.groups, map: stored.map } : null;
      return json({ project, serverTime: new Date().toISOString() }, 200, { 'Cache-Control': 'no-store' });
    }

    // ── Status page (bytefort.xyz/status) ──────────────
    // Incident notes the owner writes in /admin; automatic incidents and daily
    // history come from the status worker (api.bytefort.xyz/history).
    if (url.pathname === '/api/bf/incidents' && req.method === 'GET') {
      let notes;
      try { notes = await getNotes(kv, getSecret(req) ? 0 : FEED_MS); } catch (e) { return tryLater(); }
      return json({ notes }, 200, { 'Cache-Control': 'public, max-age=30', 'Access-Control-Allow-Origin': '*' });
    }
    if (url.pathname === '/status/feed.json' || url.pathname === '/status/feed.atom') {
      const items = await feedItems(kv);
      if (url.pathname.endsWith('.json')) {
        return new Response(JSON.stringify(jsonFeed(items)), { headers: { 'Content-Type': 'application/feed+json; charset=utf-8', 'Cache-Control': 'public, max-age=120', 'Access-Control-Allow-Origin': '*' } });
      }
      return new Response(atomFeed(items), { headers: { 'Content-Type': 'application/atom+xml; charset=utf-8', 'Cache-Control': 'public, max-age=120' } });
    }
    // The site's inner pages share the homepage's stylesheet and scripts, so these
    // pass the full-maintenance gate along with the pages that must keep working.
    if (SHELL_ASSETS.has(url.pathname)) return env.ASSETS.fetch(req);
    if (url.pathname === '/status' || url.pathname === '/status/') {
      try {
        const res = await fetchAsset(env, req, '/status/index.html');
        if (res.ok) {
          const modified = new Response(res.body, res);
          modified.headers.set('Cache-Control', 'no-store');
          return modified;
        }
      } catch (e) {}
    }

    if (url.pathname === '/deployments' || url.pathname === '/deployments/') {
      try {
        const res = await fetchAsset(env, req, '/deployments/index.html');
        if (res.ok) {
          const modified = new Response(res.body, res);
          modified.headers.set('Cache-Control', 'no-store');
          return modified;
        }
      } catch (e) {}
    }

    if (url.pathname === '/deployments-frontier' || url.pathname === '/deployments-frontier/') {
      const res = await fetchAsset(env, req, '/deployments-frontier/index.html');
      if (res.ok) {
        const modified = new Response(res.body, res);
        modified.headers.set('Cache-Control', 'no-store');
        modified.headers.set('X-Robots-Tag', 'noindex');
        return modified;
      }
    }

    // ── Blocked visitors ────────────────────────────────
    if (url.pathname === '/api/bf/ban' || url.pathname.startsWith('/api/bf/ban/')) return banRoute(req, env, url);
    if ((url.pathname === '/blocked' || url.pathname === '/blocked/') && ['GET', 'HEAD'].includes(req.method)) {
      const page = await fetchAsset(env, req, '/blocked/');
      if (page.ok) {
        const headers = new Headers(page.headers);
        headers.set('Cache-Control', 'no-store');
        headers.set('X-Robots-Tag', 'noindex');
        // `from` is set by the redirect that brings a banned address here.
        return new Response(req.method === 'HEAD' ? null : page.body, { status: url.searchParams.has('from') ? 403 : 200, headers });
      }
    }

    // ── Serve admin panel ───────────────────────────────
    if (url.pathname === '/admin' || url.pathname === '/admin/') {
      try {
        const res = await fetchAsset(env, req, '/admin/index.html');
        if (res.ok) {
          const modified = new Response(res.body, res);
          modified.headers.set('Cache-Control', 'no-store');
          modified.headers.set('X-BF-Protected', 'true');
          return modified;
        }
      } catch (e) {}
    }

    // ── Full maintenance takes over the whole dashboard ──
    // Partial maintenance (specific services only) leaves the dashboard live —
    // index.html's own status poll shows a lighter in-page notice instead.
    const state = effectiveState(await getState(kv, STATE_MS).catch(noMaintenance));
    if (state.enabled && state.targetServices !== 'partial') {
      try {
        const res = await fetchAsset(env, req, '/maintenance/index.html');
        if (res.ok) {
          const modified = new Response(res.body, res);
          // Kept by the browser, this page would send the visitor to itself when maintenance ends.
          modified.headers.set('Cache-Control', 'no-store');
          return modified;
        }
      } catch (e) {}

      // Fallback (the asset could not be read): a tiny page in the site's style.
      const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      return new Response(
        '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
        '<title>bytefort · on the workbench</title>' +
        '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#f3efe6;color:#17150f;font-family:system-ui,sans-serif}' +
        '.c{max-width:480px;text-align:center;background:#fffdf8;border:2px solid #17150f;border-radius:20px;box-shadow:8px 8px 0 #ff5b14;padding:28px}h1{margin:0 0 10px;font-size:2rem;letter-spacing:-.03em}p{margin:0;color:#3d392f;line-height:1.5}</style></head>' +
        '<body><div class="c"><h1>The rack is on the workbench</h1><p>' +
        esc(state.message || 'Everything comes back on its own. Try again in a few minutes.') + '</p></div></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } }
      );
    }

    // Normal dashboard — served entirely from Cloudflare's edge via the
    // ASSETS binding (the root domain has no network origin).
    const res = await env.ASSETS.fetch(req);
    if (res.status !== 404 || !['GET', 'HEAD'].includes(req.method)) return res;
    // Unknown path: the rack-styled 404 page (404/index.html, same page Envoy
    // serves for unknown *.bytefort.xyz names), keeping the 404 status.
    const page = await fetchAsset(env, req, '/404/');
    if (!page.ok) return res;
    const headers = new Headers(page.headers);
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Robots-Tag', 'noindex');
    return new Response(req.method === 'HEAD' ? null : page.body, { status: 404, headers });
  }

  // ── Service subdomains (jellyfin.bytefort.xyz, vault.bytefort.xyz, …) ──
  // These have a real network origin (the wildcard A record), so normally we
  // just proxy through. During maintenance that targets this service — or
  // maintenance targeting "all" — redirect to the dashboard instead of
  // letting visitors hit a dead/unreachable origin.
  const svcKey = SUBDOMAIN_SERVICE_MAP[subdomainOf(url.hostname)];
  if (svcKey) {
    const state = effectiveState(await getState(kv, STATE_MS).catch(noMaintenance));
    const gated = state.enabled &&
      (state.targetServices !== 'partial' || state.affectedServices.includes(svcKey));
    if (gated) {
      return Response.redirect(`https://bytefort.xyz/?service=${svcKey}`, 302);
    }
  }

  return passThrough(req, env);
}

// Cloudflare's own "origin unreachable" statuses: the homelab, its line or Envoy
// is down, so no page from home can say so. A browser gets the rack-styled
// "this service is offline" page (offline/index.html, same page Envoy serves
// when only the service is down) instead of Cloudflare's error page.
const ORIGIN_DOWN = new Set([520, 521, 522, 523, 524, 525, 526, 530]);
async function passThrough(req, env, doFetch = fetch) {
  let res = null;
  try { res = await doFetch(req); } catch (e) { res = null; }
  if (res && !ORIGIN_DOWN.has(res.status)) return res;
  const page = ['GET', 'HEAD'].includes(req.method) && (req.headers.get('Accept') || '').includes('text/html')
    ? await fetchAsset(env, req, '/offline/').catch(() => null) : null;
  if (!page || !page.ok) return res || new Response('origin unreachable', { status: 502 });
  const headers = new Headers(page.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Robots-Tag', 'noindex');
  return new Response(req.method === 'HEAD' ? null : page.body, { status: 503, headers });
}

export default {
  async fetch(req, env) {
    // CORS preflight for the site's own API, on the root host only. Service
    // subdomains answer their own preflights (Vaultwarden, Jellyfin, Home Assistant).
    if (req.method === 'OPTIONS' && ROOT_HOSTS.has(new URL(req.url).hostname.toLowerCase())) {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-BF-Secret',
          'Access-Control-Max-Age': '86400'
        }
      });
    }
    try {
      return await handleRequest(req, env);
    } catch (err) {
      console.error('Worker error:', err);
      return json({ error: 'internal-error', message: err.message }, 500);
    }
  }
};
