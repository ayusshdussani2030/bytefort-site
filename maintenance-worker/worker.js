// worker.js — bytefort.xyz maintenance gate + admin API
// Bind BYTEFORT_MAINT (KV namespace) in wrangler.toml
// Set the admin password as a secret, not in source: `wrangler secret put ADMIN_PASSWORD`

const MAX_API_ATTEMPTS = 10; // per minute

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

// Password-only auth (admin is served through Cloudflare — no IP filtering needed)
function checkAdminAuth(req, env) {
  if (!env.ADMIN_PASSWORD || getSecret(req) !== env.ADMIN_PASSWORD) return json({ error: 'invalid-password' }, 401);
  return null;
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
async function getState(kv) {
  try {
    const raw = await kv.get('maintenance:state', 'json');
    if (raw) return raw;
  } catch (e) {}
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
  npm: 'npm',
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
      const rateErr = checkRateLimit('admin-login');
      if (rateErr) return rateErr;
      try {
        const body = await req.json();
        if (env.ADMIN_PASSWORD && body.password === env.ADMIN_PASSWORD) {
          return json({ success: true, token: env.ADMIN_PASSWORD });
        }
        return json({ error: 'invalid-password' }, 401);
      } catch (e) {
        return json({ error: 'bad-request' }, 400);
      }
    }

    // ── API routes (require auth) ───────────────────────
    const adminPaths = [
      '/api/bf/maintenance/toggle',
      '/api/bf/maintenance/message',
      '/api/bf/maintenance/services'
    ];

    const isAdminRoute = adminPaths.some(p => url.pathname.startsWith(p));

    if (isAdminRoute) {
      const authErr = checkAdminAuth(req, env);
      if (authErr) return authErr;
      const rateErr = checkRateLimit('admin-api');
      if (rateErr) return rateErr;

      const body = await req.json().catch(() => ({}));
      const state = await getState(kv);
      const now = new Date().toISOString();

      if (url.pathname === '/api/bf/maintenance/toggle') {
        if (body.enabled === undefined) return json({ error: 'enabled-required' }, 400);
        state.enabled = body.enabled;
        state.activatedAt = now;
        state.activatedBy = body.activatedBy || 'admin';
        if (!body.enabled) {
          state.estimatedRestore = null;
        } else if (!state.estimatedRestore || new Date(state.estimatedRestore) < new Date()) {
          const hours = body.durationHours || 2;
          state.estimatedRestore = new Date(Date.now() + hours * 3600000).toISOString();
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
        if (body.durationHours && body.durationHours > 0) {
          state.estimatedRestore = new Date(Date.now() + body.durationHours * 3600000).toISOString();
        }
        await putState(kv, state);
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
      const state = await getState(kv);
      // The weekly maintenance window, written by the homelab
      // (homelab-config cloudflare/bytefort_maint_sync.py).
      let schedule = null;
      try { schedule = await kv.get('maintenance:schedule', 'json'); } catch (e) {}
      return json({
        scheduled: state.activatedBy === 'homelab-maint',
        schedule: schedule,
        enabled: state.enabled,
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
    // The homelab writes two snapshots (homelab-config cloudflare/deploy_status.py):
    // deploy:public has no titles, step names, links or addresses; deploy:detail
    // has them and is served only with the admin password. Answered before the
    // maintenance gate so the page works while the site is in maintenance.
    if (url.pathname === '/api/bf/deploys' || url.pathname === '/api/bf/deploys/detail') {
      const detail = url.pathname.endsWith('/detail');
      if (detail) {
        if (!env.ADMIN_PASSWORD || getSecret(req) !== env.ADMIN_PASSWORD) {
          const rateErr = checkRateLimit('deploys-detail-fail');
          if (rateErr) return rateErr;
          return json({ error: 'invalid-password' }, 401);
        }
      }
      let snap = null;
      try { snap = await kv.get(detail ? 'deploy:detail' : 'deploy:public', 'json'); } catch (e) {}
      return json(
        { snapshot: snap, serverTime: new Date().toISOString(), detail },
        200,
        { 'Cache-Control': 'no-store' }
      );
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
    const state = await getState(kv);
    if (state.enabled && state.targetServices !== 'partial') {
      try {
        const res = await fetchAsset(env, req, '/maintenance/index.html');
        if (res.ok) {
          const modified = new Response(res.body, res);
          modified.headers.set('Cache-Control', 'public, max-age=60');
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
        { status: 200, headers: { 'Content-Type': 'text/html' } }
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
    const state = await getState(kv);
    const gated = state.enabled &&
      (state.targetServices !== 'partial' || state.affectedServices.includes(svcKey));
    if (gated) {
      return Response.redirect(`https://bytefort.xyz/?service=${svcKey}`, 302);
    }
  }

  return fetch(req);
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') {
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
