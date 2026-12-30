// Routing tests for the site worker (Worker `bytefort-site`). It sits in front of
// every service subdomain in wrangler.toml, so a mistake here takes down auth,
// jellyfin, vault, homeassistant... at once. Run: node --test maintenance-worker/
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const src = await readFile(new URL('./worker.js', import.meta.url), 'utf8');
const toml = await readFile(new URL('./wrangler.toml', import.meta.url), 'utf8');
const mod = await import('data:text/javascript;base64,' + Buffer.from(src + '\nexport { SUBDOMAIN_SERVICE_MAP as __MAP };').toString('base64'));
const worker = mod.default;

const routeHosts = [...toml.matchAll(/pattern\s*=\s*"([^"/]+)\/\*"/g)].map((m) => m[1]);
const ROOT = new Set(['bytefort.xyz', 'www.bytefort.xyz']);
const serviceHosts = routeHosts.filter((h) => !ROOT.has(h));

function kv(state) {
  const data = new Map();
  if (state) data.set('maintenance:state', JSON.stringify(state));
  return {
    async get(k, type) { const v = data.get(k); if (v === undefined) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { data.set(k, v); },
  };
}
const ASSETS = {
  async fetch(req) {
    const p = new URL(req.url).pathname;
    const pages = { '/': 'home', '/index.html': 'home', '/admin/index.html': 'admin', '/maintenance/index.html': 'maint page',
      '/status/index.html': 'status', '/deployments/index.html': 'deploys', '/deployments-frontier/index.html': 'project', '/offline/': 'this service is offline', '/404/': 'not here',
      '/styles.css': 'css', '/catalog.js': 'cat' };
    return p in pages ? new Response(pages[p], { status: 200, headers: { 'Content-Type': 'text/html' } }) : new Response('nf', { status: 404 });
  },
};
const env = (state) => ({ BYTEFORT_MAINT: kv(state), ASSETS, ADMIN_PASSWORD: 'pw' });

// Every call to the origin (the homelab) goes through globalThis.fetch.
// The worker remembers what it read from KV for a few seconds; a new binding object starts empty.
const fresh = (e) => ({ ...e, BYTEFORT_MAINT: { ...e.BYTEFORT_MAINT } });

async function withOrigin(handler, fn) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (req, init) => { const r = req instanceof Request ? req : new Request(req, init); calls.push(r); return handler(r); };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

test('wrangler.toml routes parse and cover the root and the service subdomains', () => {
  assert.ok(routeHosts.includes('bytefort.xyz'), 'root route missing');
  assert.ok(serviceHosts.length >= 5, 'expected service subdomain routes, got ' + serviceHosts.join(','));
  assert.ok(!routeHosts.includes('api.bytefort.xyz'), 'api.bytefort.xyz must not be routed to this worker');
  assert.ok(!/^\s*routes\s*=/m.test(toml.split(/^\[assets\]/m)[1] || ''), 'routes must stay above [assets]');
  for (const h of serviceHosts) assert.ok(h.endsWith('.bytefort.xyz'), h);
});

test('every routed service subdomain passes through to its origin untouched', async () => {
  for (const host of serviceHosts) {
    for (const [method, path] of [['GET', '/'], ['GET', '/api/x?y=1'], ['POST', '/login'], ['OPTIONS', '/api/sync'], ['HEAD', '/'], ['GET', '/admin']]) {
      await withOrigin(async (r) => new Response(method === 'HEAD' ? null : 'origin:' + r.url, {
        status: 302, headers: { Location: 'https://' + host + '/next', 'Set-Cookie': 'sid=1; Secure', 'X-Origin': 'yes' } }), async (calls) => {
        const body = method === 'POST' ? 'user=a' : undefined;
        const res = await worker.fetch(new Request('https://' + host + path, { method, body, headers: { Accept: 'text/html', Authorization: 'Bearer t' } }), env(null));
        assert.equal(calls.length, 1, `${method} ${host}${path}: origin called ${calls.length} times`);
        assert.equal(calls[0].url, 'https://' + host + path);
        assert.equal(calls[0].method, method);
        assert.equal(calls[0].headers.get('Authorization'), 'Bearer t');
        if (body) assert.equal(await calls[0].text(), body);
        assert.equal(res.status, 302, `${method} ${host}${path}`);
        assert.equal(res.headers.get('X-Origin'), 'yes');
        assert.equal(res.headers.get('Set-Cookie'), 'sid=1; Secure');
        assert.equal(res.headers.get('Location'), 'https://' + host + '/next');
      });
    }
  }
});

test('origin answers are not rewritten (200, 401, 404, 500, 503)', async () => {
  for (const st of [200, 401, 404, 500, 503]) {
    await withOrigin(async () => new Response('x', { status: st }), async () => {
      const res = await worker.fetch(new Request('https://' + serviceHosts[0] + '/', { headers: { Accept: 'text/html' } }), env(null));
      assert.equal(res.status, st);
      assert.equal(await res.text(), 'x');
    });
  }
});

test('a routed host with no maintenance key still passes through', async () => {
  await withOrigin(async () => new Response('ok'), async (calls) => {
    const res = await worker.fetch(new Request('https://unmapped.bytefort.xyz/'), env({ enabled: true, targetServices: 'all', affectedServices: [] }));
    assert.equal(calls.length, 1);
    assert.equal(await res.text(), 'ok');
  });
});

test('KV failure does not take the services down', async () => {
  const broken = { BYTEFORT_MAINT: { get: async () => { throw new Error('kv down'); }, put: async () => {} }, ASSETS };
  await withOrigin(async () => new Response('ok'), async () => {
    const res = await worker.fetch(new Request('https://' + serviceHosts[0] + '/'), broken);
    assert.equal(res.status, 200);
  });
});

test('partial maintenance gates only the listed services', async () => {
  const map = mod.__MAP;
  const [gatedHost] = serviceHosts.filter((h) => map[h.split('.')[0]]);
  const key = map[gatedHost.split('.')[0]];
  const state = { enabled: true, activatedBy: 'admin', targetServices: 'partial', affectedServices: [key] };
  await withOrigin(async () => new Response('ok'), async (calls) => {
    const res = await worker.fetch(new Request('https://' + gatedHost + '/'), env(state));
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('Location'), 'https://bytefort.xyz/?service=' + key);
    for (const other of serviceHosts.filter((h) => h !== gatedHost)) {
      const r = await worker.fetch(new Request('https://' + other + '/'), env(state));
      assert.equal(r.status, 200, other + ' was gated by partial maintenance of ' + key);
    }
    assert.equal(calls.length, serviceHosts.length - 1);
  });
});

test('full maintenance redirects mapped services and shows the splash on the root', async () => {
  const state = { enabled: true, activatedBy: 'admin', targetServices: 'all', affectedServices: [], message: 'm' };
  await withOrigin(async () => new Response('ok'), async () => {
    const root = await worker.fetch(new Request('https://bytefort.xyz/'), env(state));
    assert.equal(await root.text(), 'maint page');
    for (const p of ['/admin', '/status', '/deployments', '/deployments-frontier', '/styles.css']) {
      const r = await worker.fetch(new Request('https://bytefort.xyz' + p), env(state));
      assert.notEqual(await r.text(), 'maint page', p + ' must work during full maintenance');
    }
    const st = await worker.fetch(new Request('https://bytefort.xyz/api/bf/maintenance/status'), env(state));
    const status = await st.json();
    assert.equal(status.enabled, true);
    assert.equal(status.manual, true);
  });
});

test('the status says whether /admin or the homelab switched maintenance on', async () => {
  const until = new Date(Date.now() + 3600000).toISOString();
  const states = [
    [{ enabled: true, activatedBy: 'admin', targetServices: 'partial', affectedServices: ['frigate'] }, true],
    [{ enabled: false, activatedBy: 'admin' }, false],
    [{ enabled: true, activatedBy: 'homelab-maint', targetServices: 'partial', affectedServices: [], estimatedRestore: until }, false],
    [{ enabled: true, activatedBy: 'homelab-svc-maint', targetServices: 'partial', affectedServices: ['n8n'], svcMaint: { n8n: until } }, false],
  ];
  for (const [state, manual] of states) {
    const st = await (await worker.fetch(new Request('https://bytefort.xyz/api/bf/maintenance/status'), env(state))).json();
    assert.equal(st.manual, manual, state.activatedBy + ' ' + state.enabled);
  }
});

test('root host is served from assets, never from an origin', async () => {
  await withOrigin(async () => { throw new Error('root must not call an origin'); }, async () => {
    assert.equal(await (await worker.fetch(new Request('https://bytefort.xyz/'), env(null))).text(), 'home');
    assert.equal(await (await worker.fetch(new Request('https://www.bytefort.xyz/'), env(null))).text(), 'home');
    assert.equal(await (await worker.fetch(new Request('https://bytefort.xyz/admin'), env(null))).text(), 'admin');
    const nf = await worker.fetch(new Request('https://bytefort.xyz/nope'), env(null));
    assert.equal(nf.status, 404);
    assert.equal(await nf.text(), 'not here');
    const st = await worker.fetch(new Request('https://bytefort.xyz/api/bf/maintenance/status'), env(null));
    assert.equal(st.status, 200);
    assert.equal((await st.json()).enabled, false);
    const pre = await worker.fetch(new Request('https://bytefort.xyz/api/bf/x', { method: 'OPTIONS' }), env(null));
    assert.equal(pre.headers.get('Access-Control-Allow-Origin'), '*');
  });
});

test('origin unreachable: browsers get the offline page on every service host', async () => {
  for (const host of serviceHosts) {
    await withOrigin(async () => new Response('cf', { status: 522 }), async () => {
      const res = await worker.fetch(new Request('https://' + host + '/', { headers: { Accept: 'text/html' } }), env(null));
      assert.equal(res.status, 503);
      assert.match(await res.text(), /offline/);
    });
  }
});

test('admin API stays on the root host (Vaultwarden has its own /admin)', async () => {
  await withOrigin(async () => new Response('vw admin'), async (calls) => {
    const r = await worker.fetch(new Request('https://vault.bytefort.xyz/api/bf/admin/login', { method: 'POST', body: '{"password":"pw"}' }), env(null));
    assert.equal(await r.text(), 'vw admin');
    assert.equal(calls.length, 1);
  });
});

test('deployments feed: one KV key holds both views, old keys still read', async () => {
  const e = env(null);
  // Old layout (two keys) still works until the homelab writes `deploy`.
  await e.BYTEFORT_MAINT.put('deploy:public', JSON.stringify({ active: false, v: 'old-public' }));
  await e.BYTEFORT_MAINT.put('deploy:detail', JSON.stringify({ active: false, v: 'old-detail' }));
  let r = await worker.fetch(new Request('https://bytefort.xyz/api/bf/deploys'), fresh(e));
  assert.equal((await r.json()).snapshot.v, 'old-public');
  // New layout wins; the detail view still needs the admin password.
  await e.BYTEFORT_MAINT.put('deploy', JSON.stringify({ public: { v: 'pub' }, detail: { v: 'det' } }));
  r = await worker.fetch(new Request('https://bytefort.xyz/api/bf/deploys'), e);
  assert.equal((await r.json()).snapshot.v, 'pub');
  r = await worker.fetch(new Request('https://bytefort.xyz/api/bf/deploys/detail'), e);
  assert.equal(r.status, 401);
  r = await worker.fetch(new Request('https://bytefort.xyz/api/bf/deploys/detail', { headers: { 'X-BF-Secret': 'pw' } }), e);
  assert.equal((await r.json()).snapshot.v, 'det');
});

test('work list: owner items need the admin password, on every public answer', async () => {
  const e = env(null);
  const get = async (path, headers) => worker.fetch(new Request('https://bytefort.xyz' + path, { headers }), fresh(e));
  assert.equal((await (await get('/api/bf/deploys')).json()).work, null);
  await e.BYTEFORT_MAINT.put('work:live', JSON.stringify({ updated: '2026-12-24T14:30:00Z', signin: { up: true, text: 'ok', note: '' },
    items: [{ state: 'running', title: 'Public thing' }, { state: 'running', title: 'Private thing', owner: true }] }));
  const pub = await (await get('/api/bf/deploys')).text();
  assert.ok(pub.includes('Public thing') && !pub.includes('Private thing') && !pub.includes('owner'));
  const no = await get('/api/bf/deploys/detail', { 'X-BF-Secret': 'wrong' });
  assert.equal(no.status, 401);
  assert.ok(!(await no.text()).includes('Private thing'));
  const det = await (await get('/api/bf/deploys/detail', { 'X-BF-Secret': 'pw' })).json();
  assert.equal(det.work.items.length, 2);
  // The agents' board joins the list, under the same rule.
  await e.BYTEFORT_MAINT.put('work:board', JSON.stringify({ updated: '2026-12-24T15:00:00Z', budget: { writes: 3 },
    items: [{ state: 'running', title: 'Board thing' }, { state: 'next', title: 'Private board thing', owner: true }] }));
  const both = (await (await get('/api/bf/deploys')).json()).work;
  assert.deepEqual(both.items.map((i) => i.title), ['Board thing', 'Public thing']);
  assert.equal(both.updated, '2026-12-24T15:00:00Z');
  assert.equal(both.signin.text, 'ok');
});
