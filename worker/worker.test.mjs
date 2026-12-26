import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('./worker.js', import.meta.url), 'utf8');
const { default: worker } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const start = Date.parse('2026-09-17T00:00:00Z');
const hour = 60 * 60 * 1000;

function harness(t, initial = null) {
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const offline = new Set();
  t.mock.method(globalThis, 'fetch', async (url) => new Response('', { status: offline.has(url.split(/[?&]bf_probe=/)[0]) ? 503 : 200 }));
  let record = initial;
  let reads = 0;
  let writes = 0;
  const other = {};
  const otherWrites = {};
  const env = {
    BYTEFORT_UPTIME: {
      async get(key) {
        if (key !== 'status') return other[key] ?? null;
        reads++; return record;
      },
      async put(key, value, ...options) {
        assert.ok(['status', 'history', 'incidents'].includes(key), key);
        assert.deepEqual(options, []);
        if (key !== 'status') { other[key] = value; otherWrites[key] = (otherWrites[key] || 0) + 1; return; }
        writes++;
        record = value;
      },
    },
  };
  return {
    offline,
    env,
    get reads() { return reads; },
    get writes() { return writes; },
    get record() { return record; },
    other,
    otherWrites,
    setRecord(value) { record = value; },
    at(hours) { t.mock.timers.setTime(start + hours * hour); },
    async run() {
      let pending;
      await worker.scheduled({}, env, { waitUntil(promise) { pending = promise; } });
      await pending;
    },
    async history() {
      const response = await worker.fetch(new Request('https://example.test/history'), env);
      assert.equal(response.status, 200);
      return response.json();
    },
    async uptime() {
      const response = await worker.fetch(new Request('https://example.test/uptime'), env);
      assert.equal(response.status, 200);
      return response.json();
    },
  };
}

test('writes only initialization and flips; retains downtime and independent service history', async (t) => {
  const h = harness(t);
  await h.run();
  assert.equal(h.writes, 1);
  assert.equal(h.reads, 1);
  const initial = h.record;
  const first = await h.uptime();
  assert.equal(first.services[0].uptimePct, null); // No elapsed observation yet.

  h.at(24);
  await h.run();
  assert.equal(h.writes, 2); // No heartbeat: one write when an IST day closes.
  assert.equal(h.otherWrites.history, 1);
  assert.notEqual(h.record, initial);
  await h.run();
  assert.equal(h.writes, 2);
  assert.equal((await h.uptime()).services[0].uptimePct, 100);

  h.offline.add('https://jellyfin.bytefort.xyz/health');
  await h.run();
  assert.equal(h.writes, 3);
  h.at(30);
  await h.run();
  assert.equal(h.writes, 3); // Stable offline also does not write.
  let data = await h.uptime();
  let jellyfin = data.services.find((service) => service.name === 'Jellyfin');
  assert.equal(jellyfin.totalUptimeMs, 24 * hour);
  assert.equal(jellyfin.uptimePct, 24 / 30 * 100);
  assert.equal(jellyfin.downtimeStart, new Date(start + 24 * hour).toISOString());

  h.offline.add('https://speedtest.bytefort.xyz/assets/images/icons/favicon.ico');
  await h.run();
  assert.equal(h.writes, 4);
  data = await h.uptime();
  jellyfin = data.services.find((service) => service.name === 'Jellyfin');
  assert.equal(jellyfin.downtimeStart, new Date(start + 24 * hour).toISOString());
  assert.equal(data.services.find((service) => service.name === 'Authentik').uptimePct, 100);

  h.at(36);
  h.offline.clear();
  await h.run();
  assert.equal(h.writes, 5); // Multiple recoveries in one check use one write.
  h.at(48);
  data = await h.uptime();
  jellyfin = data.services.find((service) => service.name === 'Jellyfin');
  assert.equal(jellyfin.uptimePct, 36 / 48 * 100);
  assert.equal(jellyfin.trackingStart, new Date(start).toISOString());
  assert.equal(jellyfin.downtimeStart, null);
  assert.equal(data.trackingDays, 2);
  assert.equal(data.estimation, 'last-recorded-state');

  for (const path of ['/', '/health', '/metrics', '/uptime', '/history']) {
    const response = await worker.fetch(new Request(`https://example.test${path}`), h.env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  }
  assert.equal(h.writes, 5); // Traffic cannot write.
});

test('initially offline services accrue no uptime until recovery', async (t) => {
  const h = harness(t);
  h.offline.add('https://jellyfin.bytefort.xyz/health');
  await h.run();
  h.at(2);
  assert.equal((await h.uptime()).services.find((s) => s.name === 'Jellyfin').totalUptimeMs, 0);
  h.offline.clear();
  await h.run();
  h.at(4);
  assert.equal((await h.uptime()).services.find((s) => s.name === 'Jellyfin').uptimePct, 50);
  assert.equal(h.writes, 2);
});

test('legacy and invalid snapshots are unknown until one initialization write', async (t) => {
  const h = harness(t);
  await h.run();
  const valid = JSON.parse(h.record);
  const future = { ...valid, checkedAt: new Date(start + hour).toISOString() };
  const negative = structuredClone(valid);
  negative.accounting.Jellyfin.totalUptimeMs = -1;
  const legacy = { checkedAt: new Date(start - hour).toISOString(), services: valid.services };
  for (const record of [null, 'bad json', 'null', JSON.stringify(legacy), JSON.stringify(future), JSON.stringify(negative)]) {
    let stored = record;
    let writes = 0;
    const env = { BYTEFORT_UPTIME: {
      get: async () => stored,
      put: async (key, value) => { stored = value; writes++; },
    } };
    const response = await worker.fetch(new Request('https://example.test/uptime'), env);
    const data = await response.json();
    assert.equal(data.overallUptime, null);
    assert.equal(data.trackedServices, 0);
    assert.equal(writes, 0);
    let pending;
    await worker.scheduled({}, env, { waitUntil(promise) { pending = promise; } });
    await pending;
    assert.equal(writes, 1);
    assert.equal(JSON.parse(stored).accounting.Jellyfin.trackingStart, new Date(start).toISOString());
  }
});

test('an older record (v2, v3) restarts history once', async (t) => {
  const h = harness(t);
  await h.run();
  for (const version of [2, 3]) {
    const old = JSON.parse(h.record);
    old.version = version;
    h.setRecord(JSON.stringify(old));
    assert.equal((await h.uptime()).trackedServices, 0);
    await h.run();
    assert.equal(JSON.parse(h.record).version, 4);
  }
});

test('planned maintenance is its own state and is left out of uptime', async (t) => {
  const h = harness(t);
  const maint = new Set();
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = url.split(/[?&]bf_probe=/)[0];
    if (maint.has(u)) return new Response('<h1>jellyfin is down for maintenance</h1>', { status: 503 });
    return new Response('', { status: h.offline.has(u) ? 503 : 200 });
  });
  const jelly = 'https://jellyfin.bytefort.xyz/health';
  await h.run();                       // 0h: online
  h.at(4); maint.add(jelly); await h.run();   // 4h: maintenance
  h.at(6); maint.delete(jelly); h.offline.add(jelly); await h.run(); // 6h: down
  h.at(7); h.offline.delete(jelly); await h.run(); // 7h: online again
  h.at(10);
  const data = await h.uptime();
  const j = data.services.find((s) => s.name === 'Jellyfin');
  assert.equal(j.maintenanceMs, 2 * hour);
  assert.equal(j.totalUptimeMs, 7 * hour);
  // 10h observed, 2h maintenance excluded, 1h down: 7 of 8 hours.
  assert.equal(j.uptimePct, 87.5);
  assert.equal(JSON.parse(h.record).services.Jellyfin, 'online');
});

test('a target new to the record starts its own history without resetting the others', async (t) => {
  const h = harness(t);
  await h.run();
  const record = JSON.parse(h.record);
  delete record.services.Checkmk;
  delete record.accounting.Checkmk;
  const h2 = h;
  h2.setRecord(JSON.stringify(record));
  const base = h2.writes;
  h2.at(10);
  let data = await h2.uptime();
  assert.equal(data.services.find((s) => s.name === 'Checkmk').lastStatus, 'unknown');
  assert.equal(data.services.find((s) => s.name === 'Jellyfin').uptimePct, 100);
  await h2.run();
  assert.equal(h2.writes, base + 1);
  data = await h2.uptime();
  assert.equal(data.services.find((s) => s.name === 'Checkmk').trackingStart, new Date(start + 10 * hour).toISOString());
  assert.equal(data.services.find((s) => s.name === 'Jellyfin').trackingStart, new Date(start).toISOString());
});

test('an expected app 401 counts online, the Authentik redirect never does', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    seen.push(url);
    if (url.includes('n8n')) return new Response('<h1>n8n is down for maintenance</h1>', { status: 503 });
    if (url.includes('code.')) return new Response('bad gateway', { status: 503 });
    if (url.includes('monitoring')) return new Response('', { status: 502 });
    if (url.includes('frigate')) return new Response('', { status: 401 });
    if (url.includes('hermes')) return new Response('', { status: 302, headers: { location: 'https://hermes.bytefort.xyz/outpost.goauthentik.io/start' } });
    if (url.includes('netbox')) return new Response('', { status: 401 });
    return new Response('', { status: 200 });
  });
  const res = await worker.fetch(new Request('https://example.test/metrics'), {});
  const data = await res.json();
  const by = Object.fromEntries(data.services.map((s) => [s.name, s.status]));
  assert.equal(by.Frigate, 'online');
  assert.equal(by['Hermes Agent'], 'offline');
  assert.equal(by.NetBox, 'offline'); // 401 only counts where the target expects it
  assert.ok(!('expect' in data.services[0]));
  assert.equal(by.n8n, 'maintenance');
  assert.equal(by['code-server'], 'offline');
  assert.equal(by.Checkmk, 'offline');
  assert.ok(seen.filter((u) => !u.includes('seerr.')).every((u) => /[?&]bf_probe=\d+$/.test(u)), 'every probe is cache-busted');
  assert.ok(seen.includes('https://seerr.bytefort.xyz/api/v1/status'), 'Jellyseerr is probed without a query (its API 400s on one)');
  assert.ok(!('bust' in data.services.find((s) => s.name === 'Jellyseerr')));
  assert.equal(data.status, 'degraded');
});

test('dashboard ticks locally, accepts old transition timestamps, and stops on fetch failure', async () => {
  const script = await readFile(new URL('../script.js', import.meta.url), 'utf8');
  const uptimeCode = script.split('// ── Historical Uptime')[1].split('// ── Scroll Progress')[0];
  // Start at the IIFE rather than the decorative section heading.
  const code = uptimeCode.slice(uptimeCode.indexOf('(function ()'));
  let now = start + 24 * hour;
  let requests = 0;
  let fail = false;
  const sample = {
    estimation: 'last-recorded-state',
    timestamp: new Date(now).toISOString(),
    services: [{
      name: 'Jellyfin', lastStatus: 'online', totalUptimeMs: 12 * hour,
      observationMs: 24 * hour, trackingStart: new Date(start).toISOString(),
      lastCheck: new Date(start + 12 * hour).toISOString(),
    }],
  };
  const nodes = Object.fromEntries(['uptimePct', 'uptimeSuf', 'uptimeDays'].map((id) => [id, {}]));
  const props = new Map();
  const card = { dataset: { name: 'Jellyfin' }, style: {
    setProperty: (key, value) => props.set(key, value),
    removeProperty: (key) => props.delete(key),
  } };
  const intervals = new Map();
  class Clock extends Date { static now() { return now; } }
  vm.runInNewContext(code, {
    SERVICES: [{ name: 'Jellyfin' }], Date: Clock, AbortController,
    document: { getElementById: (id) => nodes[id], querySelectorAll: () => [card] },
    fetch: async () => { requests++; if (fail) throw new Error('offline'); return { ok: true, json: async () => sample }; },
    setTimeout, clearTimeout, setInterval: (callback, delay) => intervals.set(delay, callback),
    console: { warn() {} },
  });
  await new Promise(setImmediate);
  assert.equal(nodes.uptimePct.textContent, '50.00');
  assert.equal(nodes.uptimeDays.textContent, '1.0');
  now += 10 * 60 * 1000;
  intervals.get(1000)();
  assert.ok(Number(nodes.uptimePct.textContent) > 50);
  assert.equal(requests, 1);
  assert.ok(props.has('--uptime-pct'));

  fail = true;
  await intervals.get(120000)();
  assert.equal(nodes.uptimePct.textContent, '—');
  assert.equal(nodes.uptimeSuf.hidden, true);
  assert.equal(props.has('--uptime-pct'), false);
  intervals.get(1000)();
  assert.equal(nodes.uptimePct.textContent, '—');

  fail = false;
  sample.timestamp = new Date(now).toISOString();
  sample.services[0].lastCheck = sample.services[0].trackingStart;
  await intervals.get(120000)();
  assert.equal(nodes.uptimePct.textContent, '50.00'); // Initialization timestamp is valid.
  now += 16 * 60 * 1000;
  intervals.get(1000)();
  assert.equal(nodes.uptimePct.textContent, '—'); // Do not tick a cached sample forever.

  sample.timestamp = new Date(now - 14 * 60 * 1000).toISOString();
  await intervals.get(120000)();
  assert.notEqual(nodes.uptimePct.textContent, '—'); // Aged but still within the freshness limit.
  now += 2 * 60 * 1000;
  intervals.get(1000)();
  assert.equal(nodes.uptimePct.textContent, '—'); // Age at receipt counts toward expiry too.
  assert.equal(nodes.uptimeSuf.hidden, true);
  assert.equal(props.has('--uptime-pct'), false);
});

test('daily history splits at IST midnight, survives rollover, and opens/closes incidents', async (t) => {
  const h = harness(t);
  const jelly = 'https://jellyfin.bytefort.xyz/health';
  await h.run();                              // 2026-09-17 05:30 IST
  h.at(10); h.offline.add(jelly); await h.run(); // 15:30 IST: down
  h.at(14); h.offline.delete(jelly); await h.run(); // 19:30 IST: back
  h.at(14.1); h.offline.add(jelly); await h.run(); // blip 6 min later: same incident
  h.at(14.2); h.offline.delete(jelly); await h.run();
  h.at(20);                                    // 01:30 IST on the 18th
  let data = await h.history();
  const d17 = data.days['2026-09-17'].Jellyfin;
  assert.equal(d17[0] + d17[1] + d17[2], 18.5 * hour); // 05:30 to midnight
  assert.ok(Math.abs(d17[1] - 4.1 * hour) < 1000);
  assert.equal(data.days['2026-09-18'].Jellyfin[0], 1.5 * hour);
  assert.equal(data.incidents.length, 1);
  const inc = data.incidents[0];
  assert.equal(inc.kind, 'outage');
  assert.equal(inc.start, new Date(start + 10 * hour).toISOString());
  assert.equal(inc.end, new Date(start + 14.2 * hour).toISOString());
  assert.deepEqual(inc.services.map((e) => e.name), ['Jellyfin']);
  assert.equal(data.services.find((s) => s.name === 'Jellyfin').status, 'online');

  await h.run();                               // the rollover run moves the 17th to history
  assert.ok(JSON.parse(h.other.history).days['2026-09-17']);
  assert.ok(!JSON.parse(h.record).days['2026-09-17']);
  data = await h.history();
  assert.equal(data.days['2026-09-17'].Jellyfin[1], d17[1]);
  assert.equal(data.firstDay, '2026-09-17');

  // Backfill from the homelab fills older days, marked by source; the probes win.
  h.other.backfill = JSON.stringify({ source: 'checkmk', days: {
    '2026-09-01': { Jellyfin: [80000000, 6400000, 0] },
    '2026-09-17': { Jellyfin: [1, 2, 3] },
  } });
  data = await h.history();
  assert.deepEqual(data.days['2026-09-01'].Jellyfin, [80000000, 6400000, 0, 'checkmk']);
  assert.equal(data.days['2026-09-17'].Jellyfin.length, 3);
  assert.equal(data.firstDay, '2026-09-01');
});

test('maintenance gets its own incident kind', async (t) => {
  const h = harness(t);
  const maint = new Set();
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = url.split(/[?&]bf_probe=/)[0];
    if (maint.has(u)) return new Response('n8n is down for maintenance', { status: 503 });
    return new Response('', { status: 200 });
  });
  await h.run();
  h.at(1); maint.add('https://n8n.bytefort.xyz/healthz'); await h.run();
  h.at(2); maint.clear(); await h.run();
  const data = await h.history();
  assert.equal(data.incidents.length, 1);
  assert.equal(data.incidents[0].kind, 'maintenance');
  assert.ok(data.incidents[0].end);
  assert.equal(data.days['2026-09-17'].n8n[2], hour);
});

test('home-only services come from the inside feed and go unknown when it is stale', async (t) => {
  const h = harness(t);
  const feed = (at, status) => JSON.stringify({ at: new Date(at).toISOString(), services: { Sonarr: { status, latency: 12.4 }, 'Pi-hole': { status: 'online', latency: 3 } } });
  h.other.inside = feed(start, 'online');
  await h.run();
  let m = await (await worker.fetch(new Request('https://example.test/metrics'), h.env)).json();
  const sonarr = m.services.find((s) => s.name === 'Sonarr');
  assert.equal(sonarr.status, 'online');
  assert.equal(sonarr.source, 'inside');
  assert.equal(sonarr.latency, 12);
  // A name the feed did not report reads unknown and does not make the site degraded.
  assert.equal(m.services.find((s) => s.name === 'UniFi').status, 'unknown');
  assert.equal(m.status, 'healthy');
  let up = await h.uptime();
  assert.equal(up.services.find((s) => s.name === 'Sonarr').source, 'inside');

  // Feed stops: after 12 minutes every inside service is unknown, never up.
  h.at(0.5);
  m = await (await worker.fetch(new Request('https://example.test/inside'), h.env)).json();
  assert.ok(m.services.every((s) => s.status === 'unknown'));
  await h.run();
  h.at(1.5); await h.run();
  up = await h.uptime();
  const s = up.services.find((x) => x.name === 'Sonarr');
  // 30 min online, then unknown: unknown time is left out, so uptime stays 100%.
  assert.equal(Math.round(s.uptimePct), 100);
  assert.ok(s.unknownMs >= hour);

  // Feed back with Sonarr down: counted as downtime.
  h.other.inside = feed(start + 1.5 * hour, 'offline');
  await h.run();
  h.at(2); h.other.inside = feed(start + 2 * hour, 'offline'); await h.run();
  up = await h.uptime();
  assert.ok(up.services.find((x) => x.name === 'Sonarr').uptimePct < 100);
  const hist = await h.history();
  assert.equal(hist.services.find((x) => x.name === 'Sonarr').source, 'inside');
  assert.ok(hist.incidents.some((i) => i.kind === 'outage' && i.services.some((e) => e.name === 'Sonarr')));
});

test('whole homelab down: cloud probes show the outage, inside services go unknown, never up', async (t) => {
  const h = harness(t);
  h.other.inside = JSON.stringify({ at: new Date(start).toISOString(), services: { Sonarr: { status: 'online', latency: 4 } } });
  await h.run();
  // The homelab drops off the internet: every probe fails (Cloudflare 522 or no answer)
  // and the inside feed stops being refreshed.
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('network connection lost'); });
  h.at(0.25); await h.run();
  h.at(1); await h.run();
  const m = await (await worker.fetch(new Request('https://example.test/metrics'), h.env)).json();
  const pub = m.services.filter((s) => s.source === 'internet');
  const lan = m.services.filter((s) => s.source === 'inside');
  assert.ok(pub.length >= 10 && pub.every((s) => s.status === 'offline'));
  assert.ok(lan.length === 14 && lan.every((s) => s.status === 'unknown' && !s.healthy));
  assert.equal(m.status, 'degraded');
  assert.equal(m.overallUptime, 0);
  const hist = await h.history();
  const out = hist.incidents.find((i) => i.kind === 'outage' && !i.end);
  assert.ok(out && out.services.length === pub.length);
  assert.ok(hist.days['2026-09-17'].Authentik[1] >= 0.7 * hour);  // counted as downtime
  assert.equal(hist.services.find((s) => s.name === 'Sonarr').status, 'unknown');
  const up = await h.uptime();
  assert.equal(Math.round(up.services.find((s) => s.name === 'Sonarr').uptimePct), 100);
});

test('probes run at most 6 at a time, so a queued fetch never eats its own timeout', async (t) => {
  let inFlight = 0;
  let peak = 0;
  const urls = new Set();
  t.mock.method(globalThis, 'fetch', async (url) => {
    inFlight++; peak = Math.max(peak, inFlight);
    urls.add(String(url).split(/[?&]bf_probe=/)[0]);
    await new Promise((resolve) => setImmediate(resolve));
    inFlight--;
    return new Response('', { status: 200 });
  });
  const response = await worker.fetch(new Request('https://example.test/metrics'), { BYTEFORT_UPTIME: { async get() { return null; }, async put() {} } });
  const body = await response.json();
  assert.ok(peak <= 6, `peak ${peak}`);
  const probed = body.services.filter((s) => s.source === 'internet');
  assert.ok(probed.length > 6);
  assert.equal(urls.size, new Set(probed.map((s) => s.url.split(/[?&]bf_probe=/)[0])).size);
  assert.ok(probed.every((s) => s.status === 'online'));
});

test('a lone slow probe gets one more try; a real single-service outage still shows', async (t) => {
  const tries = {};
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url).split(/[?&]bf_probe=/)[0];
    tries[u] = (tries[u] || 0) + 1;
    if (u.includes('hermes') && tries[u] === 1) throw new DOMException('timed out', 'AbortError');
    if (u.includes('netbox')) return new Response('', { status: 502 });
    return new Response('', { status: 200 });
  });
  const env = { BYTEFORT_UPTIME: { async get() { return null; }, async put() {} } };
  const body = await (await worker.fetch(new Request('https://example.test/metrics'), env)).json();
  const by = Object.fromEntries(body.services.map((s) => [s.name, s]));
  assert.equal(by['Hermes Agent'].status, 'online');
  assert.equal(by.NetBox.status, 'offline');
  const hermes = Object.keys(tries).find((u) => u.includes('hermes'));
  const netbox = Object.keys(tries).find((u) => u.includes('netbox'));
  assert.equal(tries[hermes], 2);
  assert.equal(tries[netbox], 2);
  assert.ok(Object.entries(tries).every(([u, n]) => n === 1 || u === hermes || u === netbox));
});

test('many failures at once are not retried (no extra subrequests in a real outage)', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new TypeError('network connection lost'); });
  const env = { BYTEFORT_UPTIME: { async get() { return null; }, async put() {} } };
  const body = await (await worker.fetch(new Request('https://example.test/metrics'), env)).json();
  const pub = body.services.filter((s) => s.source === 'internet');
  assert.ok(pub.every((s) => s.status === 'offline'));
  assert.equal(calls, pub.length);
});
