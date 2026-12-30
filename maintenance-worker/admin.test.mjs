// The admin password, what a failed KV read may do, and the maintenance switch.
// Run: node --test maintenance-worker/
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const src = await readFile(new URL('./worker.js', import.meta.url), 'utf8');
let n = 0; // a fresh module per call, like a new worker instance: no guesses remembered
const load = async () => (await import('data:text/javascript;base64,' + Buffer.from(src + '\n// admin ' + n++).toString('base64'))).default;

function setup(data = {}) {
  const store = new Map(Object.entries(data).map(([k, v]) => [k, JSON.stringify(v)]));
  const kv = { gets: 0, puts: [], broken: false,
    async get(k, t) { kv.gets++; if (kv.broken) throw new Error('KV GET failed: 429'); const v = store.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { kv.puts.push(k); store.set(k, v); } };
  const env = { BYTEFORT_MAINT: kv, ADMIN_PASSWORD: 'right', ASSETS: { async fetch(r) { return new Response(new URL(r.url).pathname, { headers: { 'Cache-Control': 'public, max-age=60' } }); } } };
  return { kv, env, read: (k) => JSON.parse(store.get(k) || 'null') };
}
const OWNER = '203.0.113.1', STRANGER = '198.51.100.1';
const post = (path, body, { ip = OWNER, secret = 'right' } = {}) => new Request('https://bytefort.xyz/api/bf' + path, {
  method: 'POST', body: JSON.stringify(body), headers: { 'X-BF-Secret': secret, 'CF-Connecting-IP': ip } });
const get = (path, secret, ip = OWNER) => new Request('https://bytefort.xyz' + path, { headers: { 'CF-Connecting-IP': ip, ...(secret ? { 'X-BF-Secret': secret } : {}) } });
const login = (password, ip) => post('/admin/login', { password }, { ip, secret: '' });

// The cache of one Cloudflare location, shared by all worker instances there.
function withCache(t) {
  const kept = new Map();
  globalThis.caches = { default: { async match(k) { return kept.get(k)?.clone(); }, async put(k, r) { kept.set(k, r); } } };
  t.after(() => { delete globalThis.caches; });
}

test('wrong passwords are limited on every door, and a refused address cannot get in by guessing right', async () => {
  for (const [name, guess] of [
    ['login', (pw) => login(pw, STRANGER)],
    ['maintenance switch', (pw) => post('/maintenance/toggle', { enabled: false }, { ip: STRANGER, secret: pw })],
    ['status notes', (pw) => post('/incidents/save', { title: 'x' }, { ip: STRANGER, secret: pw })],
    ['deployments', (pw) => get('/api/bf/deploys/detail', pw, STRANGER)],
    ['project page', (pw) => get('/api/bf/frontier', pw, STRANGER)],
  ]) {
    const w = await load(), { env, kv } = setup();
    const answers = [];
    for (let i = 0; i < 40; i++) answers.push((await w.fetch(guess('wrong' + i), env)).status);
    assert.deepEqual([answers.filter((s) => s === 401).length, answers.filter((s) => s === 429).length], [10, 30], name);
    assert.equal((await w.fetch(guess('right'), env)).status, 429, name + ': the right one after too many wrong ones');
    assert.equal(kv.puts.length, 0, name + ': guesses write nothing to KV');
    assert.equal((await w.fetch(login('right', OWNER), env)).status, 200, 'the owner, from another address, signs in');
  }
});

test('all doors share one count, and tries at the same moment see each other', async () => {
  const w = await load(), { env } = setup();
  for (let i = 0; i < 5; i++) await w.fetch(login('a' + i, STRANGER), env);
  for (let i = 0; i < 5; i++) await w.fetch(get('/api/bf/deploys/detail', 'b' + i, STRANGER), env);
  assert.equal((await w.fetch(post('/maintenance/toggle', {}, { ip: STRANGER, secret: 'c' }), env)).status, 429);
  const burst = await Promise.all(Array.from({ length: 200 }, (_, i) => w.fetch(login('d' + i, '198.51.100.2'), env)));
  assert.ok(burst.filter((r) => r.status === 401).length <= 10);
});

test('the wait ends by itself after five minutes, also when the owner keeps trying', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T10:00:00Z') });
  const w = await load(), { env } = setup();
  for (let i = 0; i < 10; i++) await w.fetch(login('typo', OWNER), env);
  for (let s = 0; s < 290; s += 10) { t.mock.timers.tick(10000); assert.equal((await w.fetch(login('right', OWNER), env)).status, 429); }
  t.mock.timers.tick(11000);
  assert.equal((await w.fetch(login('right', OWNER), env)).status, 200);
});

test('many addresses at once: fewer tries for each, never a locked door for the owner', async () => {
  const w = await load(), { env } = setup();
  let wrong = 0;
  for (let i = 0; i < 400; i++) if ((await w.fetch(login('x' + i, '198.51.' + (i % 20) + '.9'), env)).status === 401) wrong++;
  assert.ok(wrong <= 20 * 3 + 2, 'answered ' + wrong + ' of 400 guesses');
  assert.equal((await w.fetch(login('typo', OWNER), env)).status, 401);
  assert.equal((await w.fetch(login('right', OWNER), env)).status, 200);
  assert.equal((await w.fetch(post('/maintenance/toggle', { enabled: false }), env)).status, 200);
});

test('one IPv6 network counts as one address', async () => {
  const w = await load(), { env } = setup();
  for (let i = 0; i < 10; i++) await w.fetch(login('x', '2001:db8:1:' + i + '::1'), env);
  assert.equal((await w.fetch(login('x', '2001:db8:1:ffff::1'), env)).status, 429);
  assert.equal((await w.fetch(login('x', '2001:db8:2::1'), env)).status, 401);
});

test('a new worker instance in the same place knows the earlier guesses', async (t) => {
  withCache(t);
  const { env } = setup();
  for (let i = 0; i < 10; i++) assert.equal((await (await load()).fetch(login('x' + i, STRANGER), env)).status, 401);
  assert.equal((await (await load()).fetch(login('right', STRANGER), env)).status, 429);
  assert.equal((await (await load()).fetch(login('right', OWNER), env)).status, 200);
});

test('a failed KV read writes nothing: notes and maintenance stay as they are', async () => {
  const notes = [1, 2, 3].map((i) => ({ id: 'note-' + i, title: 'n' + i, start: '2026-12-0' + i + 'T00:00:00Z' }));
  const state = { enabled: true, activatedBy: 'admin', targetServices: 'partial', affectedServices: ['frigate'] };
  const w = await load(), { env, kv, read } = setup({ 'incidents:notes': notes, 'maintenance:state': state });
  kv.broken = true;
  for (const [path, body] of [['/incidents/save', { title: 'new' }], ['/incidents/delete', { id: 'note-1' }], ['/maintenance/message', { message: 'x' }],
    ['/maintenance/toggle', { enabled: true }], ['/maintenance/services', { target: 'partial', services: [] }]]) {
    assert.equal((await w.fetch(post(path, body), env)).status, 503, path);
  }
  assert.deepEqual(kv.puts, []);
  // Reading says "try later", not "no notes", "no maintenance" or "no deploys".
  for (const p of ['/api/bf/incidents', '/api/bf/maintenance/status', '/api/bf/deploys']) assert.equal((await w.fetch(get(p), env)).status, 503, p);
  assert.equal((await w.fetch(get('/'), env)).status, 200, 'the site itself stays up');
  kv.broken = false;
  assert.equal((await w.fetch(post('/incidents/save', { title: 'new' }), env)).status, 200);
  assert.deepEqual(read('incidents:notes').map((x) => x.title), ['n1', 'n2', 'n3', 'new']);
  assert.deepEqual(read('maintenance:state'), state);
});

test('open pages share the KV reads', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T10:00:00Z') });
  const w = await load(), { env, kv } = setup({ deploy: { public: { v: 1 } }, 'work:board': { items: [] }, 'maintenance:state': { enabled: false } });
  for (let s = 0; s < 60; s += 5) { for (let tab = 0; tab < 4; tab++) await w.fetch(get('/api/bf/deploys'), env); t.mock.timers.tick(5000); }
  assert.equal(kv.gets, 6, '48 answers in a minute, two rounds of three reads');
  kv.gets = 0;
  for (let i = 0; i < 50; i++) await w.fetch(get('/api/bf/maintenance/status'), env);
  assert.equal(kv.gets, 2);
});

test('the panel sees its own change at once', async () => {
  const w = await load(), { env } = setup();
  assert.equal((await (await w.fetch(get('/api/bf/maintenance/status', 'right'), env)).json()).enabled, false);
  await w.fetch(post('/maintenance/toggle', { enabled: true, targetServices: 'partial', affectedServices: ['n8n'] }), env);
  assert.equal((await (await w.fetch(get('/api/bf/maintenance/status', 'right'), env)).json()).enabled, true);
});

test('a new duration counts during maintenance, and without one the end stays', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T10:00:00Z') });
  const w = await load(), { env, read } = setup();
  const save = (more) => w.fetch(post('/maintenance/toggle', { enabled: true, targetServices: 'partial', affectedServices: ['n8n'], ...more }), env);
  await save({});
  assert.equal(read('maintenance:state').estimatedRestore, '2026-12-26T12:00:00.000Z');
  t.mock.timers.tick(30 * 60000);
  await save({ affectedServices: ['n8n', 'ripper'] });
  assert.equal(read('maintenance:state').estimatedRestore, '2026-12-26T12:00:00.000Z');
  await save({ durationHours: 6 });
  assert.equal(read('maintenance:state').estimatedRestore, '2026-12-26T16:30:00.000Z');
  assert.equal(read('maintenance:state').activatedAt, '2026-12-26T10:00:00.000Z', 'saving is not starting');
  await w.fetch(post('/maintenance/message', { message: 'm' }), env);
  assert.equal(read('maintenance:state').estimatedRestore, '2026-12-26T16:30:00.000Z');
  assert.equal((await save({ durationHours: 'soon' })).status, 200);
});

test('the page for full maintenance is never kept by the browser', async () => {
  const w = await load(), { env } = setup({ 'maintenance:state': { enabled: true, activatedBy: 'admin', targetServices: 'all' } });
  assert.equal((await w.fetch(get('/'), env)).headers.get('Cache-Control'), 'no-store');
  env.ASSETS = { fetch: async () => new Response('nf', { status: 404 }) };
  assert.equal((await w.fetch(get('/'), env)).headers.get('Cache-Control'), 'no-store', 'the small page without assets too');
});
