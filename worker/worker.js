/**
 * Health Check Worker
 * Pings services and returns live status.
 * A single KV record is used for the scheduled status snapshot.
 */

const TARGETS = [
  { name: 'Authentik', url: 'https://auth.bytefort.xyz', timeout: 5000, type: 'http' },
  { name: 'Home Assistant', url: 'https://homeassistant.bytefort.xyz', timeout: 5000, type: 'http' },
  { name: 'Jellyfin', url: 'https://jellyfin.bytefort.xyz/health', timeout: 5000, type: 'http' },
  { name: 'Netbird', url: 'https://netbird.bytefort.xyz', timeout: 5000, type: 'http' },
  { name: 'Ripper', url: 'https://ripper.bytefort.xyz/favicon.ico', timeout: 5000, type: 'http' },
  // Jellyseerr's API rejects unknown query parameters (400), so no cache-busting query
  // here; its JSON status is never cached (homelab-config cloudflare/cache_guard.py).
  { name: 'Jellyseerr', url: 'https://seerr.bytefort.xyz/api/v1/status', timeout: 5000, type: 'http', bust: false },
  { name: 'Speed Test', url: 'https://speedtest.bytefort.xyz/assets/images/icons/favicon.ico', timeout: 5000, type: 'http' },
  { name: 'Vaultwarden', url: 'https://vault.bytefort.xyz', timeout: 5000, type: 'http' },
  // Authentik-gated services: each probe path is opened in Authentik (homelab-config
  // guests/110-authentik/sso-health-paths.py). A static file, or an API path that the
  // app itself answers with 401 (expect), so nothing private is exposed.
  { name: 'Checkmk', url: 'https://monitoring.bytefort.xyz/cmk/check_mk/themes/facelift/images/favicon.ico', timeout: 5000, type: 'http' },
  { name: 'Wazuh', url: 'https://wazuh.bytefort.xyz/ui/favicons/favicon.ico', timeout: 5000, type: 'http' },
  { name: 'Portainer', url: 'https://portainer.bytefort.xyz/api/system/version', timeout: 5000, type: 'http', expect: [401] },
  { name: 'NetBox', url: 'https://netbox.bytefort.xyz/static/netbox.ico', timeout: 5000, type: 'http' },
  { name: 'Frigate', url: 'https://frigate.bytefort.xyz/api/version', timeout: 5000, type: 'http', expect: [401] },
  { name: 'code-server', url: 'https://code.bytefort.xyz/_static/src/browser/media/favicon.ico', timeout: 5000, type: 'http' },
  { name: 'n8n', url: 'https://n8n.bytefort.xyz/healthz', timeout: 5000, type: 'http' },
];

const AUTH_GATE = 'outpost.goauthentik.io';
const STATUS_KEY = 'status';

// Envoy's per-service maintenance page (homelab-config guests/101-rsproxy/envoy/bf-maint.py):
// a 503 whose body says so. Reported as 'maintenance', not as an outage.
const MAINT_MARK = 'is down for maintenance';

async function pingHost(host, timeout, expect = [], bust = true) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  // A unique query string so no cache (edge or subrequest) can answer for the origin:
  // a cached icon once showed a service in maintenance as online.
  const url = bust ? host + (host.includes('?') ? '&' : '?') + 'bf_probe=' + Date.now() : host;

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'manual',
      headers: {
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
        'Cache-Buster': Date.now().toString(),
      },
      cf: { cacheEverything: false, cacheTtl: 0 },
    });

    const location = response.headers.get('location') || '';
    if (location.includes(AUTH_GATE)) return { healthy: false, maintenance: false };
    if (response.status === 503) {
      const body = (await response.text()).slice(0, 8192);
      return { healthy: false, maintenance: body.includes(MAINT_MARK) };
    }
    // An app's own 401 (not the Authentik gate, handled above) proves it answers.
    // Any 5xx is down.
    const ok = response.status < 500
      && ((response.status >= 200 && response.status < 400) || expect.includes(response.status));
    return { healthy: ok, maintenance: false };
  } catch (error) {
    return { healthy: false, maintenance: false };
  } finally {
    clearTimeout(timer);
  }
}

async function checkTarget(target) {
  const start = Date.now();
  const { healthy, maintenance } = await pingHost(target.url, target.timeout, target.expect, target.bust !== false);
  const { expect, bust, ...shown } = target;
  return {
    ...shown,
    healthy,
    latency: Date.now() - start,
    status: maintenance ? 'maintenance' : (healthy ? 'online' : 'offline'),
    checkedAt: new Date().toISOString(),
  };
}

async function checkAllHealth() {
  const results = await Promise.all(TARGETS.map(checkTarget));
  const onlineCount = results.filter((result) => result.healthy).length;

  return {
    status: onlineCount === results.length ? 'healthy' : 'degraded',
    services: results,
    timestamp: new Date().toISOString(),
    overallUptime: Math.round((onlineCount / results.length) * 100),
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

function timestampMs(value) {
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

// Version 3 (2026-12-13): uptime restarted from zero. Version 2 history counted
// Authentik-gated services as down (their probes hit the login redirect), which held
// the dashboard near 81%. A target added later starts its own history on the next
// run instead of resetting everybody else's.
// Version 4 (2026-12-13): planned maintenance (Envoy's 503 maintenance page) is its own
// state. It is recorded as maintenanceMs and left out of uptime, instead of counting as
// down. Restarted once more because v3 had already counted the afternoon's maintenance
// as downtime.
const SNAPSHOT_VERSION = 4;
const STATES = ['online', 'offline', 'maintenance'];

function validAccounting(snapshot, name, checkpoint) {
  const status = snapshot.services?.[name];
  const accounting = snapshot.accounting?.[name];
  const start = timestampMs(accounting?.trackingStart);
  const since = timestampMs(accounting?.statusSince);
  const maint = accounting?.maintenanceMs;
  return STATES.includes(status)
    && Number.isFinite(maint) && maint >= 0
    && Number.isFinite(start) && start <= checkpoint
    && Number.isFinite(since) && since >= start && since <= checkpoint
    && Number.isFinite(accounting?.totalUptimeMs)
    && accounting.totalUptimeMs >= 0 && accounting.totalUptimeMs + maint <= checkpoint - start;
}

function validSnapshot(snapshot, now) {
  if (snapshot?.version !== SNAPSHOT_VERSION) return false;
  const checkpoint = timestampMs(snapshot.checkedAt);
  if (!Number.isFinite(checkpoint) || checkpoint > now) return false;
  if (!snapshot.services || typeof snapshot.services !== 'object') return false;
  // Every service it records must be consistent; services it lacks are simply new.
  const names = Object.keys(snapshot.services);
  return names.length > 0 && names.every((name) => validAccounting(snapshot, name, checkpoint));
}

function statusSnapshot(healthData, previous) {
  const services = {};
  const accounting = {};
  const now = timestampMs(healthData.timestamp);
  const elapsed = previous ? now - timestampMs(previous.checkedAt) : 0;
  for (const service of healthData.services) {
    const status = STATES.includes(service.status) ? service.status : (service.healthy ? 'online' : 'offline');
    services[service.name] = status;
    const prior = previous?.accounting?.[service.name];
    const priorStatus = prior ? previous.services[service.name] : undefined;
    accounting[service.name] = {
      trackingStart: prior?.trackingStart || healthData.timestamp,
      statusSince: prior && priorStatus === status ? prior.statusSince : healthData.timestamp,
      totalUptimeMs: (prior?.totalUptimeMs || 0) + (priorStatus === 'online' ? elapsed : 0),
      maintenanceMs: (prior?.maintenanceMs || 0) + (priorStatus === 'maintenance' ? elapsed : 0),
    };
  }
  return {
    version: SNAPSHOT_VERSION,
    checkedAt: healthData.timestamp,
    services,
    accounting,
  };
}

function statusesChanged(previous, current) {
  if (!previous || !previous.services || typeof previous.services !== 'object') return true;

  for (const target of TARGETS) {
    if (previous.services[target.name] !== current.services[target.name]) return true;
  }
  return false;
}

async function readStatusSnapshot(kv) {
  const raw = await kv.get(STATUS_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (error) {
    return null;
  }
}

async function updateStatusSnapshot(env, healthData) {
  const kv = env.BYTEFORT_UPTIME;
  if (!kv) throw new Error('BYTEFORT_UPTIME binding is not configured');

  // Exactly one KV read per scheduled run.
  const stored = await readStatusSnapshot(kv);
  // Old status-only records have no history. Start an honest new window once.
  const previous = validSnapshot(stored, timestampMs(healthData.timestamp)) ? stored : null;
  const current = statusSnapshot(healthData, previous);

  if (statusesChanged(previous, current)) {
    // One initialization write, then only status flips. No heartbeat or expiration.
    await kv.put(STATUS_KEY, JSON.stringify(current));
  }
}

function uptimeResponse(snapshot) {
  const now = Date.now();
  const hasSnapshot = validSnapshot(snapshot, now);
  const checkedAt = hasSnapshot ? snapshot.checkedAt : null;
  const elapsed = hasSnapshot ? now - timestampMs(checkedAt) : 0;
  const services = TARGETS.map((target) => {
    const accounting = hasSnapshot ? snapshot.accounting[target.name] || null : null;
    const status = accounting ? snapshot.services[target.name] : 'unknown';
    const online = status === 'online';
    const observationMs = accounting ? now - timestampMs(accounting.trackingStart) : 0;
    // Assume the last recorded state continues; reads never persist elapsed time.
    const totalUptimeMs = accounting ? accounting.totalUptimeMs + (online ? elapsed : 0) : null;
    const maintenanceMs = accounting ? accounting.maintenanceMs + (status === 'maintenance' ? elapsed : 0) : null;
    // Planned maintenance is not downtime: uptime is measured over the time outside it.
    const countedMs = observationMs - (maintenanceMs || 0);
    const uptimePct = countedMs > 0 ? (totalUptimeMs / countedMs) * 100 : null;
    return {
      name: target.name,
      uptimePct,
      totalUptimeMs,
      maintenanceMs,
      trackingStart: accounting?.trackingStart || null,
      observationMs,
      trackingDays: accounting ? observationMs / 86400000 : null,
      lastCheck: checkedAt,
      lastStatus: status,
      statusSince: accounting?.statusSince || null,
      downtimeStart: status === 'offline' ? accounting.statusSince : null,
      downtimeEvents: [],
    };
  });
  const observed = services.filter((service) => service.uptimePct !== null);
  const overallUptime = observed.length
    ? observed.reduce((sum, service) => sum + service.uptimePct, 0) / observed.length
    : null;
  const starts = services.map((service) => timestampMs(service.trackingStart)).filter(Number.isFinite);
  const trackingStartedAt = starts.length ? new Date(Math.min(...starts)).toISOString() : null;

  return {
    services,
    timestamp: new Date(now).toISOString(),
    estimation: 'last-recorded-state',
    trackingStartedAt,
    trackingDays: trackingStartedAt ? (now - timestampMs(trackingStartedAt)) / 86400000 : null,
    trackedServices: services.filter((service) => service.trackingStart).length,
    overallUptime,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/health' || url.pathname === '/metrics' || url.pathname === '/') {
      return jsonResponse(await checkAllHealth());
    }

    if (url.pathname === '/uptime') {
      if (!env.BYTEFORT_UPTIME) {
        return jsonResponse({ error: 'Uptime KV binding is not configured' }, 503);
      }

      try {
        // Fetch is read-only and performs one KV read for this endpoint.
        const snapshot = await readStatusSnapshot(env.BYTEFORT_UPTIME);
        return jsonResponse(uptimeResponse(snapshot));
      } catch (error) {
        return jsonResponse({ error: 'Unable to read uptime status' }, 503);
      }
    }

    return new Response('Not Found', { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        const healthData = await checkAllHealth();
        await updateStatusSnapshot(env, healthData);
      } catch (error) {
        console.error('scheduled handler failed:', error);
      }
    })());
  },
};
