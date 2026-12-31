// The owner's project page: nothing of it without the password, and honest percentages.
// Run: node --test maintenance-worker/
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(read('./worker.js') + '\n// project').toString('base64'))).default;
const page = read('../deployments-frontier/index.html');

const step = (text, done) => ({ text, ...(done ? { done, proof: 'proof of ' + text } : {}) });
const STORED = { title: 'Hidden title', budget: { day: '2026-12-30', used: 3 }, published: '2026-12-30T13:00:00Z', map: { inside: 'Hidden place' },
  groups: [{ title: 'Hidden group', about: 'a', modules: [{ key: 'm', title: 'Hidden module', about: 'b', by: 't', now: '', seen: '2026-12-30T13:00:00Z', steps: [step('Hidden step', '2026-12-30T12:00:00Z'), step('open')] }] }] };
const setup = (stored = STORED) => {
  const kv = { reads: [], broken: false, async get(k) { kv.reads.push(k); if (kv.broken) throw new Error('KV'); return k === 'project:frontier' ? structuredClone(stored) : null; }, async put() {} };
  return { kv, env: { BYTEFORT_MAINT: kv, ADMIN_PASSWORD: 'right', ASSETS: { async fetch(r) { return new Response(new URL(r.url).pathname, { headers: { 'Cache-Control': 'public, max-age=60' } }); } } } };
};
let ip = 0;
const get = (path, secret, env, method = 'GET') => worker.fetch(new Request('https://bytefort.xyz' + path, { method, headers: { 'CF-Connecting-IP': '203.0.113.' + ++ip, ...(secret ? { 'X-BF-Secret': secret } : {}) } }), env);

test('without the password: refused before anything is read, and no other answer mentions it', async () => {
  const { kv, env } = setup();
  for (const pw of [undefined, 'wrong']) for (const method of ['GET', 'POST']) {
    const res = await get('/api/bf/frontier', pw, env, method);
    assert.equal(res.status, 401);
    assert.doesNotMatch(await res.text(), /Hidden/);
  }
  assert.deepEqual(kv.reads.filter((k) => k === 'project:frontier'), []);
  for (const path of ['/api/bf/deploys', '/status/feed.json', '/deployments-frontier']) assert.doesNotMatch(await (await get(path, '', env)).text(), /Hidden/, path);
});

test('with it: the modules, never cached, without the writer\'s own bookkeeping', async () => {
  const { env } = setup(), res = await get('/api/bf/frontier', 'right', env), body = await res.json();
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(body.project, { title: STORED.title, groups: STORED.groups, map: STORED.map });
  assert.ok(Date.parse(body.serverTime));
});

test('nothing stored is "no project"; a failed read is an error, not an empty page', async () => {
  assert.equal((await (await get('/api/bf/frontier', 'right', setup(null).env)).json()).project, null);
  const { kv, env } = setup(); kv.broken = true;
  assert.ok((await get('/api/bf/frontier', 'right', env)).status >= 500);
});

test('the page is served with and without the slash, uncached and out of search engines', async () => {
  for (const path of ['/deployments-frontier', '/deployments-frontier/']) {
    const res = await get(path, '', setup().env);
    assert.equal(await res.text(), '/deployments-frontier/index.html');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.match(res.headers.get('X-Robots-Tag'), /noindex/);
  }
  assert.match(page, /<meta name="robots" content="noindex/);
});

const { count, sums, newest, when } = new Function(page.split('// progress:start')[1].split('\n').slice(1).join('\n').split('// progress:end')[0] + '\nreturn { count, sums, newest, when };')();

test('100 only when every step is finished', () => {
  assert.deepEqual(count([]), { done: 0, all: 0, pct: 0 });
  assert.equal(count([...Array(199).fill(step('x', '2026-12-30')), step('y')]).pct, 99);
  assert.equal(count([step('x', '2026-12-30')]).pct, 100);
  assert.deepEqual(sums(STORED.groups), { done: 1, all: 2, pct: 50, mods: 1, full: 0 });
});

test('finished last: newest first, steps with only a day left out', () => {
  const g = [{ modules: [{ title: 'A', steps: [step('old', '2026-12-29T10:00:00Z'), step('day', '2026-12-30'), step('new', '2026-12-30T10:00:00Z'), step('open')] }] }];
  assert.deepEqual(newest(g, 5).map((x) => x.text), ['new', 'old']);
  assert.equal(newest(g, 1).length, 1);
});

test('times are Indian, on a 12-hour clock', () => {
  const now = Date.parse('2026-12-30T19:00:00Z'); // 12:30 AM on the 31st in India
  assert.equal(when('2026-12-30T18:35:00Z', now), '12:05 AM');
  assert.equal(when('2026-12-30T13:35:00Z', now), '30 Dec, 7:05 PM');
  assert.equal(when('2026-12-30', now), '30 Dec');
});

test('nothing a visitor can load names the page: only the answer to the password does', async () => {
  const root = new URL('../', import.meta.url), hidden = new Set([...read('../.assetsignore').split('\n').map((l) => l.trim()).filter(Boolean), '_headers', 'deployments-frontier']);
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(html|css|js|json|txt|xml|svg|webmanifest)$/.test(f.name))
    .map((f) => (f.parentPath + '/' + f.name).slice(root.pathname.length).replace(/^\//, '')).filter((f) => !hidden.has(f.split('/')[0]));
  assert.ok(files.includes('deployments/index.html') && files.includes('robots.txt'));
  for (const f of files) assert.doesNotMatch(read('../' + f), /frontier/i, f);
  const { env } = setup();
  assert.doesNotMatch(await (await get('/api/bf/deploys', '', env)).text(), /frontier|pages/i);
  assert.doesNotMatch(await (await get('/api/bf/deploys/detail', 'wrong', env)).text(), /frontier|pages/i);
  assert.equal((await (await get('/api/bf/deploys/detail', 'right', env)).json()).pages[0].path, '/deployments-frontier');
});
