import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('./worker.js', import.meta.url), 'utf8');
const { default: worker } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const start = Date.parse('2026-09-17T00:00:00Z');
const minute = 60 * 1000;
const hour = 60 * minute;
const jelly = 'https://jellyfin.bytefort.xyz/health';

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
    // Time goes by with the cron running every 5 minutes, as in production.
    async pass(hours) {
      const until = start + hours * hour;
      while (Date.now() + 5 * minute < until) { t.mock.timers.setTime(Date.now() + 5 * minute); await this.run(); }
      t.mock.timers.setTime(until);
    },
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

test('writes the first run, flips and once an hour; retains downtime and independent service history', async (t) => {
  const h = harness(t);
  await h.run();
  assert.equal(h.writes, 1);
  assert.equal(h.reads, 1);
  const initial = h.record;
  const first = await h.uptime();
  assert.equal(first.services[0].uptimePct, null); // No elapsed observation yet.

  await h.pass(24);
  await h.run();
  assert.ok(h.writes >= 24 && h.writes <= 26, `${h.writes} writes a day`); // the free plan has 1,000 for everything
  assert.equal(h.otherWrites.history, 1);
  assert.notEqual(h.record, initial);
  let before = h.writes;
  await h.run();
  assert.equal(h.writes, before);
  assert.equal((await h.uptime()).services[0].uptimePct, 100);

  h.offline.add('https://jellyfin.bytefort.xyz/health');
  await h.run();
  assert.equal(h.writes, before + 1);
  await h.pass(24.9);
  await h.run();
  assert.equal(h.writes, before + 1); // Stable offline does not write within the hour.
  await h.pass(30);
  await h.run();
  let data = await h.uptime();
  let jellyfin = data.services.find((service) => service.name === 'Jellyfin');
  assert.equal(jellyfin.totalUptimeMs, 24 * hour);
  assert.equal(jellyfin.uptimePct, 24 / 30 * 100);
  assert.equal(jellyfin.downtimeStart, new Date(start + 24 * hour).toISOString());

  h.offline.add('https://speedtest.bytefort.xyz/assets/images/icons/favicon.ico');
  before = h.writes;
  await h.run();
  assert.equal(h.writes, before + 1);
  data = await h.uptime();
  jellyfin = data.services.find((service) => service.name === 'Jellyfin');
  assert.equal(jellyfin.downtimeStart, new Date(start + 24 * hour).toISOString());
  assert.equal(data.services.find((service) => service.name === 'Authentik').uptimePct, 100);

  await h.pass(36);
  h.offline.clear();
  before = h.writes;
  await h.run();
  assert.equal(h.writes, before + 1); // Multiple recoveries in one check use one write.
  await h.pass(48);
  before = h.writes;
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
  assert.equal(h.writes, before); // Traffic cannot write.
});

test('initially offline services accrue no uptime until recovery', async (t) => {
  const h = harness(t);
  h.offline.add('https://jellyfin.bytefort.xyz/health');
  await h.run();
  await h.pass(2);
  assert.equal((await h.uptime()).services.find((s) => s.name === 'Jellyfin').totalUptimeMs, 0);
  h.offline.clear();
  await h.run();
  await h.pass(4);
  assert.equal((await h.uptime()).services.find((s) => s.name === 'Jellyfin').uptimePct, 50);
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
      get: async (key) => (key === 'status' ? stored : null),
      put: async (key, value) => { if (key === 'status') { stored = value; writes++; } },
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
  await h.run();                       // 0h: online
  await h.pass(4); maint.add(jelly); await h.run();   // 4h: maintenance
  await h.pass(6); maint.delete(jelly); h.offline.add(jelly); await h.run(); // 6h: down
  await h.pass(7); h.offline.delete(jelly); await h.run(); // 7h: online again
  await h.pass(10);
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
  delete record.services.Grafana;
  delete record.accounting.Grafana;
  const h2 = h;
  h2.setRecord(JSON.stringify(record));
  const base = h2.writes;
  h2.at(1);
  let data = await h2.uptime();
  assert.equal(data.services.find((s) => s.name === 'Grafana').lastStatus, 'unknown');
  assert.equal(data.services.find((s) => s.name === 'Jellyfin').uptimePct, 100);
  await h2.run();
  assert.equal(h2.writes, base + 1);
  data = await h2.uptime();
  assert.equal(data.services.find((s) => s.name === 'Grafana').trackingStart, new Date(start + hour).toISOString());
  assert.equal(data.services.find((s) => s.name === 'Jellyfin').trackingStart, new Date(start).toISOString());
});

test('an expected app 401 counts online, the Authentik redirect never does', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    seen.push(url);
    if (url.includes('n8n')) return new Response('<h1>n8n is down for maintenance</h1>', { status: 503 });
    if (url.includes('code.')) return new Response('bad gateway', { status: 503 });
    if (url.includes('grafana')) return new Response('', { status: 502 });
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
  assert.equal(by.Grafana, 'offline');
  assert.ok(seen.filter((u) => !u.includes('seerr.')).every((u) => /[?&]bf_probe=\d+$/.test(u)), 'every probe is cache-busted');
  assert.ok(seen.includes('https://seerr.bytefort.xyz/api/v1/status'), 'Jellyseerr is probed without a query (its API 400s on one)');
  assert.ok(!('bust' in data.services.find((s) => s.name === 'Jellyseerr')));
  assert.equal(data.status, 'degraded');
});

test('daily history splits at IST midnight, survives rollover, and opens/closes incidents', async (t) => {
  const h = harness(t);
  await h.run();                              // 2026-09-17 05:30 IST
  await h.pass(10); h.offline.add(jelly); await h.run(); // 15:30 IST: down
  await h.pass(14); h.offline.delete(jelly); await h.run(); // 19:30 IST: back
  h.at(14.1); h.offline.add(jelly); await h.run(); // blip 6 min later: same incident
  h.at(14.2); h.offline.delete(jelly); await h.run();
  await h.pass(18.4); await h.run();           // the last run before midnight
  h.at(18.7);                                  // 00:12 IST on the 18th, before the next run
  let data = await h.history();
  const d17 = data.days['2026-09-17'].Jellyfin;
  assert.equal(d17[0] + d17[1] + d17[2], 18.5 * hour); // 05:30 to midnight
  assert.ok(Math.abs(d17[1] - 4.1 * hour) < 1000);
  assert.equal(data.days['2026-09-18'].Jellyfin[0], 0.2 * hour);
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

// ── A failing KV, and a cron that has stopped ───────────────────────────────
const failingGet = (h, bad) => {
  const get = h.env.BYTEFORT_UPTIME.get;
  h.env.BYTEFORT_UPTIME.get = async (key) => { if (bad.has(key)) throw new Error('KV GET failed: 500'); return get(key); };
  return bad;
};

test('a read that fails or does not parse never replaces the history or the incidents', async (t) => {
  const h = harness(t);
  t.mock.method(console, 'error', () => {});
  const history = JSON.stringify({ version: 1, firstDay: '2026-09-01', days: { '2026-09-01': { Jellyfin: [80000000, 6400000, 0] } } });
  const incidents = JSON.stringify([{ id: 'o-1', kind: 'outage', start: '2026-09-01T00:00:00.000Z', end: '2026-09-01T01:00:00.000Z', services: [] }]);
  Object.assign(h.other, { history, incidents });
  const bad = failingGet(h, new Set());
  await h.run();
  bad.add('incidents');
  h.offline.add(jelly);
  await h.run();                                // a flip, but the list cannot be read
  assert.equal(h.other.incidents, incidents);
  bad.clear();
  h.at(0.1); await h.run();                     // the next run writes it down
  assert.equal(JSON.parse(h.other.incidents).length, 2);

  await h.pass(18.4); await h.run();
  bad.add('history');
  h.at(18.6); await h.run();                    // the day's end, but the history cannot be read
  assert.equal(h.other.history, history);
  assert.equal((await worker.fetch(new Request('https://example.test/history'), h.env)).status, 503);
  bad.clear();
  h.other.history = '{"version":1,"da';         // half a value
  await h.run();
  assert.equal(h.other.history, '{"version":1,"da');
  h.other.history = history;
  h.at(18.7); await h.run();
  const days = JSON.parse(h.other.history).days;
  assert.deepEqual(Object.keys(days), ['2026-09-01', '2026-09-17']);
  assert.equal(days['2026-09-17'].Authentik[0], 18.5 * hour);
});

test('a day is counted once, also when the write after it fails for an hour', async (t) => {
  const h = harness(t);
  t.mock.method(console, 'error', () => {});
  await h.run();
  await h.pass(18.4); await h.run();
  const put = h.env.BYTEFORT_UPTIME.put;
  h.env.BYTEFORT_UPTIME.put = async (key, ...rest) => { if (key === 'status') throw new Error('KV PUT failed: 429'); return put(key, ...rest); };
  await h.pass(19.4);
  assert.equal((await h.history()).days['2026-09-17'].Jellyfin[0], 18.5 * hour); // closed and still open
  h.env.BYTEFORT_UPTIME.put = put;
  await h.run();
  const row = (await h.history()).days['2026-09-17'].Jellyfin;
  assert.equal(row[0] + row[1] + row[2], 18.5 * hour);
});

test('when the checks have stopped, nothing reads as up and the time is not counted', async (t) => {
  const h = harness(t);
  await h.run();
  await h.pass(3); await h.run();
  let data = await h.history();
  assert.equal(data.stale, false);
  assert.equal(data.services.find((s) => s.name === 'Jellyfin').status, 'online');

  h.at(8);                                      // the cron is dead for five hours
  data = await h.history();
  assert.equal(data.stale, true);
  assert.ok(Date.parse(data.checkedAt) >= start + 2 * hour && Date.parse(data.checkedAt) <= start + 3 * hour);
  assert.ok(data.services.every((s) => s.status === 'unknown'));
  assert.ok(data.days['2026-09-17'].Jellyfin[0] <= 3 * hour);
  let up = await h.uptime();
  assert.equal(up.stale, true);
  assert.ok(up.services.every((s) => s.lastStatus === 'unknown'));

  await h.run();                                // it runs again: the gap stays unknown
  await h.pass(9);
  data = await h.history();
  assert.equal(data.stale, false);
  assert.ok(data.days['2026-09-17'].Jellyfin[0] <= 4 * hour);
  up = (await h.uptime()).services.find((s) => s.name === 'Jellyfin');
  assert.ok(up.unknownMs >= 5 * hour);
  assert.equal(up.uptimePct, 100);
});

test('a record from before the hourly write keeps its time and is not called old', async (t) => {
  const h = harness(t);
  await h.run();
  const old = JSON.parse(h.record);
  delete old.heartbeat;
  h.setRecord(JSON.stringify(old));
  h.at(12);
  assert.equal((await h.history()).stale, false);
  await h.run();
  assert.equal(JSON.parse(h.record).heartbeat, true);
  assert.equal((await h.uptime()).services.find((s) => s.name === 'Jellyfin').totalUptimeMs, 12 * hour);
});
