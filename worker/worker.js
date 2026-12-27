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
  { name: 'Grafana', url: 'https://grafana.bytefort.xyz/api/health', timeout: 5000, type: 'http' },
  { name: 'NetBox', url: 'https://netbox.bytefort.xyz/static/netbox.ico', timeout: 5000, type: 'http' },
  { name: 'Frigate', url: 'https://frigate.bytefort.xyz/api/version', timeout: 5000, type: 'http', expect: [401] },
  { name: 'code-server', url: 'https://code.bytefort.xyz/_static/src/browser/media/favicon.ico', timeout: 5000, type: 'http' },
  { name: 'n8n', url: 'https://n8n.bytefort.xyz/healthz', timeout: 5000, type: 'http' },
  // Navidrome's liveness ('.') and the Get music page's /healthz ('ok'), both ungated.
  { name: 'Navidrome', url: 'https://music.bytefort.xyz/ping', timeout: 5000, type: 'http' },
  { name: 'Get music', url: 'https://music.bytefort.xyz/get/healthz', timeout: 5000, type: 'http' },
  // Hermes Agent's own liveness, ungated at Envoy (no data); everything else is behind Authentik.
  { name: 'Hermes Agent', url: 'https://hermes.bytefort.xyz/api/health', timeout: 5000, type: 'http' },
];

// LAN-only services can't be probed from the internet. The homelab checks them
// from inside every 5 minutes (homelab-config cloudflare/inside_probe.py, job
// bytefort-inside-probe on the VM jobs) and writes KV 'inside' = {at, services: {name:
// {status, latency}}}: names, states and timings only. If that feed is older than
// INSIDE_STALE_MS the services read 'unknown', never 'up'.
// The last five are not web pages behind Envoy and are probed directly: a DNS query
// to dns1/dns2, an NTP request to ntp1/ntp2, the DGX model server's /health, the
// sectest VM's SSH banner, and the Playwright MCP gate's token-free /healthz on VM 182.
const INSIDE = ['Sonarr', 'Radarr', 'Prowlarr', 'Lidarr', 'Bazarr', 'qBittorrent', 'Fleet', 'Pi-hole', 'UniFi',
  'Internal DNS', 'NTP', 'DGX LLM', 'Security testing', 'Playwright MCP'];
const INSIDE_KEY = 'inside';
const INSIDE_STALE_MS = 12 * 60000;
const ALL_NAMES = [...TARGETS.map((t) => t.name), ...INSIDE];
const SOURCE = Object.fromEntries(ALL_NAMES.map((n) => [n, INSIDE.includes(n) ? 'inside' : 'internet']));

// cacheTtl: Workers KV refuses values under 60 s.
async function readInside(kv, cacheTtl) {
  if (!kv) return null;
  try {
    const raw = await kv.get(INSIDE_KEY, cacheTtl ? { cacheTtl } : undefined);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? v : null;
  } catch (error) {
    return null;
  }
}

function insideResults(stored, now) {
  const at = stored ? timestampMs(stored.at) : NaN;
  const fresh = Number.isFinite(at) && at <= now + 60000 && now - at <= INSIDE_STALE_MS;
  return INSIDE.map((name) => {
    const s = stored?.services?.[name];
    const status = fresh && s && ['online', 'offline', 'maintenance'].includes(s.status) ? s.status : 'unknown';
    return {
      name,
      type: 'inside',
      source: 'inside',
      healthy: status === 'online',
      latency: status !== 'unknown' && Number.isFinite(s?.latency) ? Math.round(s.latency) : null,
      status,
      checkedAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
    };
  });
}

const AUTH_GATE = 'outpost.goauthentik.io';
const STATUS_KEY = 'status';

// The record is written at least once an hour, so its age says whether the cron still
// runs: older than STALE_MS means nobody has looked since. Such time is 'unknown' (neither
// up nor down), while the cron is stopped and also in the books once it runs again.
const HEARTBEAT_MS = 60 * 60000;
const STALE_MS = 90 * 60000;

// Records from before 2026-12-26 carry no `heartbeat`: they were only written when a state
// changed, so their age says nothing.
function isStale(snapshot, now) {
  return snapshot.heartbeat === true && now - timestampMs(snapshot.checkedAt) > STALE_MS;
}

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
    source: 'internet',
    healthy,
    latency: Date.now() - start,
    status: maintenance ? 'maintenance' : (healthy ? 'online' : 'offline'),
    checkedAt: new Date().toISOString(),
  };
}

// A Worker invocation keeps at most 6 outbound connections open; the rest wait in a
// queue while their timeout clock already runs. With 18 probes in one Promise.all the
// last ones (Hermes Agent, 2026-12-16) measured that wait and hit 5 s while the service
// answered in ms. Run them 6 at a time so each timer starts when its fetch can.
const PROBE_CONCURRENCY = 6;

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}

// One slow answer is not an outage: Hermes Agent's /api/health stalls past 5 s for a moment
// while the agent works (one lone 5-minute "outage" about once a day, 2026-12-17..19, while
// it normally answers in ~0.1 s). When only a few probes fail, each gets one more try right
// away. When many fail it is a real outage (or the edge), and retrying would only add
// subrequests, so the result stands.
const RECHECK_MAX = 3;

async function recheckLoneFailures(probed) {
  const failed = probed
    .map((result, i) => ({ result, i }))
    .filter(({ result }) => !result.healthy && result.status !== 'maintenance');
  if (failed.length === 0 || failed.length > RECHECK_MAX) return probed;
  const out = [...probed];
  await Promise.all(failed.map(async ({ i }) => {
    const again = await checkTarget(TARGETS[i]);
    if (again.healthy || again.status === 'maintenance') out[i] = again;
  }));
  return out;
}

async function checkAllHealth(env, cacheTtl) {
  const [firstPass, stored] = await Promise.all([
    mapLimit(TARGETS, PROBE_CONCURRENCY, checkTarget),
    readInside(env && env.BYTEFORT_UPTIME, cacheTtl),
  ]);
  const probed = await recheckLoneFailures(firstPass);
  const results = [...probed, ...insideResults(stored, Date.now())];
  // 'unknown' (a stale inside feed) is neither up nor down.
  const known = results.filter((result) => result.status !== 'unknown');
  const onlineCount = known.filter((result) => result.healthy).length;

  return {
    status: onlineCount === known.length ? 'healthy' : 'degraded',
    services: results,
    timestamp: new Date().toISOString(),
    overallUptime: known.length ? Math.round((onlineCount / known.length) * 100) : null,
  };
}

function jsonResponse(body, status = 200, compact = false) {
  return new Response(compact ? JSON.stringify(body) : JSON.stringify(body, null, 2), {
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
const STATES = ['online', 'offline', 'maintenance', 'unknown'];

function validAccounting(snapshot, name, checkpoint) {
  const status = snapshot.services?.[name];
  const accounting = snapshot.accounting?.[name];
  const start = timestampMs(accounting?.trackingStart);
  const since = timestampMs(accounting?.statusSince);
  const maint = accounting?.maintenanceMs;
  // unknownMs (time with no reading: a stale inside feed) is optional, added 2026-12-13.
  const unknown = accounting?.unknownMs ?? 0;
  return STATES.includes(status)
    && Number.isFinite(maint) && maint >= 0
    && Number.isFinite(unknown) && unknown >= 0
    && Number.isFinite(start) && start <= checkpoint
    && Number.isFinite(since) && since >= start && since <= checkpoint
    && Number.isFinite(accounting?.totalUptimeMs)
    && accounting.totalUptimeMs >= 0 && accounting.totalUptimeMs + maint + unknown <= checkpoint - start;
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
  const days = cloneDays(previous?.days);
  const blind = Boolean(previous) && isStale(previous, now);
  for (const service of healthData.services) {
    const status = STATES.includes(service.status) ? service.status : (service.healthy ? 'online' : 'offline');
    services[service.name] = status;
    const prior = previous?.accounting?.[service.name];
    const priorStatus = prior ? previous.services[service.name] : undefined;
    const spent = prior && blind ? 'unknown' : priorStatus; // the state the time since then counts as
    if (prior) addSpan(days, service.name, spent, timestampMs(previous.checkedAt), now);
    accounting[service.name] = {
      trackingStart: prior?.trackingStart || healthData.timestamp,
      statusSince: prior && priorStatus === status ? prior.statusSince : healthData.timestamp,
      totalUptimeMs: (prior?.totalUptimeMs || 0) + (spent === 'online' ? elapsed : 0),
      maintenanceMs: (prior?.maintenanceMs || 0) + (spent === 'maintenance' ? elapsed : 0),
      unknownMs: (prior?.unknownMs || 0) + (spent === 'unknown' ? elapsed : 0),
    };
  }
  return {
    version: SNAPSHOT_VERSION,
    heartbeat: true,
    checkedAt: healthData.timestamp,
    services,
    accounting,
    days,
  };
}

function statusesChanged(previous, current) {
  if (!previous || !previous.services || typeof previous.services !== 'object') return true;

  for (const name of new Set([...Object.keys(previous.services), ...Object.keys(current.services)])) {
    if (previous.services[name] !== current.services[name]) return true;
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

  // One KV read per scheduled run, plus the incident or history record only when it changes.
  const stored = await readStatusSnapshot(kv);
  // Old status-only records have no history. Start an honest new window once.
  const previous = validSnapshot(stored, timestampMs(healthData.timestamp)) ? stored : null;
  const current = statusSnapshot(healthData, previous);
  const flipped = statusesChanged(previous, current);

  // First run after IST midnight: closed days move to the kept-forever history.
  const closed = splitClosedDays(current.days, dayKey(timestampMs(healthData.timestamp)));
  const rollover = Object.keys(closed).length > 0;
  if (rollover) {
    const history = await readJSON(kv, HISTORY_KEY, {});
    history.version = 1;
    // Set, not added: if the status write below fails, the next run closes the same day again.
    history.days = setDays(history.days && typeof history.days === 'object' ? history.days : {}, closed);
    history.firstDay = Object.keys(history.days).sort()[0];
    await kv.put(HISTORY_KEY, JSON.stringify(history));
  }

  if (flipped) {
    const incidents = await readJSON(kv, INCIDENTS_KEY, []);
    const list = Array.isArray(incidents) ? incidents : [];
    if (updateIncidents(list, previous?.services || null, current.services, healthData.timestamp)) {
      await kv.put(INCIDENTS_KEY, JSON.stringify(list));
    }
  }

  const due = !previous?.heartbeat || timestampMs(current.checkedAt) - timestampMs(previous.checkedAt) >= HEARTBEAT_MS;
  if (flipped || rollover || due) {
    // Status flips, the day's end and once an hour: about 25 writes a day. No expiration.
    await kv.put(STATUS_KEY, JSON.stringify(current));
  }
}

// ── Daily history and incidents (2026-12-13) ────────────────────────────────
// Days are IST calendar days (UTC+05:30, no DST), the homelab's own clock.
// Each day holds, per service, [upMs, downMs, maintenanceMs]. The status record
// carries the days not yet closed ("days"); at the first run after IST midnight
// finished days move to the 'history' key, which is kept forever. Incidents are
// opened and closed on status flips and stored under 'incidents', also forever.
// 'backfill' is written by the homelab (older days from Checkmk's history) and is
// only read here; a day/service the probes measured always wins over it.
const DAY_MS = 86400000;
const IST_OFFSET_MS = 330 * 60000;
const HISTORY_KEY = 'history';
const INCIDENTS_KEY = 'incidents';
const BACKFILL_KEY = 'backfill';
// An outage that starts within this long of the previous one ending reopens it,
// so one flapping service is one incident, not twenty.
const INCIDENT_MERGE_MS = 15 * 60000;
const SLOT = { online: 0, offline: 1, maintenance: 2 };

function dayKey(ms) {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function nextMidnight(ms) {
  return Math.floor((ms + IST_OFFSET_MS) / DAY_MS) * DAY_MS + DAY_MS - IST_OFFSET_MS;
}

// Adds [from, to) spent in `status` to days[day][name], split at IST midnights.
function addSpan(days, name, status, from, to) {
  const slot = SLOT[status];
  if (slot === undefined || !(to > from)) return;
  let t = from;
  while (t < to) {
    const end = Math.min(to, nextMidnight(t));
    const day = (days[dayKey(t)] ||= {});
    const row = (day[name] ||= [0, 0, 0]);
    row[slot] += end - t;
    t = end;
  }
}

function cloneDays(days) {
  return days && typeof days === 'object' ? structuredClone(days) : {};
}

// Moves every day before `today` out of `days` into the returned object.
function splitClosedDays(days, today) {
  const closed = {};
  for (const day of Object.keys(days)) {
    if (day < today) { closed[day] = days[day]; delete days[day]; }
  }
  return closed;
}

// Puts the rows of `source` over those of `target`, service by service.
function setDays(target, source) {
  for (const [day, rows] of Object.entries(source || {})) target[day] = { ...target[day], ...rows };
  return target;
}

function openIncident(list, kind, now) {
  for (let i = list.length - 1; i >= 0; i--) {
    const inc = list[i];
    if (inc.kind !== kind) continue;
    if (!inc.end) return inc;
    // Reopen the last one if it ended moments ago.
    if (Date.parse(now) - Date.parse(inc.end) <= INCIDENT_MERGE_MS) { inc.end = null; return inc; }
    break;
  }
  const inc = { id: kind.slice(0, 1) + '-' + Date.parse(now).toString(36), kind, start: now, end: null, services: [] };
  list.push(inc);
  return inc;
}

// Opens/extends/closes incidents for the services whose status changed.
function updateIncidents(list, previous, current, now) {
  let changed = false;
  for (const [kind, status] of [['outage', 'offline'], ['maintenance', 'maintenance']]) {
    const was = new Set(Object.keys(previous || {}).filter((n) => previous[n] === status));
    const is = new Set(Object.keys(current).filter((n) => current[n] === status));
    const began = [...is].filter((n) => !was.has(n));
    const ended = [...was].filter((n) => !is.has(n));
    if (began.length) {
      const inc = openIncident(list, kind, now);
      for (const name of began) {
        const entry = inc.services.find((e) => e.name === name);
        if (entry && entry.end && Date.parse(now) - Date.parse(entry.end) <= INCIDENT_MERGE_MS) entry.end = null;
        else if (!entry || entry.end) inc.services.push({ name, start: now, end: null });
      }
      changed = true;
    }
    if (ended.length) {
      const inc = list.slice().reverse().find((i) => i.kind === kind && !i.end);
      if (inc) {
        for (const e of inc.services) if (!e.end && ended.includes(e.name)) e.end = now;
        if (inc.services.every((e) => e.end)) inc.end = now;
        changed = true;
      }
    }
  }
  return changed;
}

// Only a key that is not there gives the fallback. A read that fails, or a value that does
// not parse, throws: the caller would otherwise write an almost empty value over years of
// history. The cron then tries again five minutes later.
async function readJSON(kv, key, fallback) {
  const raw = await kv.get(key);
  if (!raw) return fallback;
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object') throw new Error(`KV ${key} is not an object`);
  return value;
}

async function historyResponse(kv) {
  const now = Date.now();
  const [snapshot, history, incidents, backfill] = await Promise.all([
    readStatusSnapshot(kv),
    readJSON(kv, HISTORY_KEY, {}),
    readJSON(kv, INCIDENTS_KEY, []),
    readJSON(kv, BACKFILL_KEY, null),
  ]);
  const valid = validSnapshot(snapshot, now);
  const stale = valid && isStale(snapshot, now);
  // Older days from the homelab's backfill, marked with their source.
  const days = {};
  const source = (backfill && typeof backfill.source === 'string') ? backfill.source.slice(0, 32) : 'backfill';
  for (const [day, rows] of Object.entries((backfill && backfill.days) || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    for (const [name, row] of Object.entries(rows || {})) {
      if (!Array.isArray(row)) continue;
      (days[day] ||= {})[name] = [Number(row[0]) || 0, Number(row[1]) || 0, Number(row[2]) || 0, source];
    }
  }
  // What the probes measured wins: closed days, then the open ones with the time since the
  // last write (not when the checks have stopped: nobody knows what happened since).
  setDays(days, history.days);
  if (valid) {
    const open = cloneDays(snapshot.days);
    if (!stale) for (const name of Object.keys(snapshot.services)) addSpan(open, name, snapshot.services[name], timestampMs(snapshot.checkedAt), now);
    setDays(days, open);
  }
  const dayList = Object.keys(days).sort();
  const services = ALL_NAMES.map((name) => ({
    name,
    source: SOURCE[name],
    status: valid && !stale && snapshot.services[name] ? snapshot.services[name] : 'unknown',
    since: valid && !stale ? snapshot.accounting?.[name]?.statusSince || null : null,
    probeSince: valid ? snapshot.accounting?.[name]?.trackingStart || null : null,
  }));
  return {
    generatedAt: new Date(now).toISOString(),
    // The last check that was written down (at least one an hour). stale: the checks have stopped.
    checkedAt: valid ? snapshot.checkedAt : null,
    staleAfterMs: STALE_MS,
    stale,
    dayZone: '+05:30',
    firstDay: dayList[0] || null,
    probesSince: history.firstDay || (valid ? Object.values(snapshot.accounting).map((a) => a.trackingStart).sort()[0] : null),
    backfill: backfill ? { source, note: typeof backfill.note === 'string' ? backfill.note.slice(0, 400) : null, generatedAt: backfill.generatedAt || null } : null,
    services,
    days,
    incidents: Array.isArray(incidents) ? incidents : [],
  };
}

function uptimeResponse(snapshot) {
  const now = Date.now();
  const hasSnapshot = validSnapshot(snapshot, now);
  const stale = hasSnapshot && isStale(snapshot, now);
  const checkedAt = hasSnapshot ? snapshot.checkedAt : null;
  const elapsed = hasSnapshot ? now - timestampMs(checkedAt) : 0;
  const services = ALL_NAMES.map((name) => {
    const accounting = hasSnapshot ? snapshot.accounting[name] || null : null;
    const status = accounting && !stale ? snapshot.services[name] : 'unknown';
    const online = status === 'online';
    const observationMs = accounting ? now - timestampMs(accounting.trackingStart) : 0;
    // Assume the last recorded state continues; reads never persist elapsed time.
    const totalUptimeMs = accounting ? accounting.totalUptimeMs + (online ? elapsed : 0) : null;
    const maintenanceMs = accounting ? accounting.maintenanceMs + (status === 'maintenance' ? elapsed : 0) : null;
    const unknownMs = accounting ? (accounting.unknownMs || 0) + (status === 'unknown' ? elapsed : 0) : null;
    // Planned maintenance is not downtime, and time with no reading is neither:
    // uptime is measured over the time outside both.
    const countedMs = observationMs - (maintenanceMs || 0) - (unknownMs || 0);
    const uptimePct = countedMs > 0 ? (totalUptimeMs / countedMs) * 100 : null;
    return {
      name,
      source: SOURCE[name],
      uptimePct,
      totalUptimeMs,
      maintenanceMs,
      unknownMs,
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
    stale,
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
      return jsonResponse(await checkAllHealth(env, 60));
    }

    if (url.pathname === '/inside') {
      // The inside feed as the worker reads it (cheap: no probes). The homelab
      // probe reads this to write KV only when a state changes or it is getting old.
      const stored = await readInside(env.BYTEFORT_UPTIME, 60);
      return jsonResponse({ at: stored?.at || null, staleAfterMs: INSIDE_STALE_MS, services: insideResults(stored, Date.now()) });
    }

    if (url.pathname === '/history') {
      if (!env.BYTEFORT_UPTIME) {
        return jsonResponse({ error: 'Uptime KV binding is not configured' }, 503);
      }
      try {
        return jsonResponse(await historyResponse(env.BYTEFORT_UPTIME), 200, true);
      } catch (error) {
        return jsonResponse({ error: 'Unable to read history' }, 503);
      }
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
        const healthData = await checkAllHealth(env);
        await updateStatusSnapshot(env, healthData);
      } catch (error) {
        console.error('scheduled handler failed:', error);
      }
    })());
  },
};
