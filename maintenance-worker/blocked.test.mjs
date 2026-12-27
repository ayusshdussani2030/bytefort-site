// The page for banned addresses and its appeal API. Run: node --test maintenance-worker/
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const src = await readFile(new URL('./worker.js', import.meta.url), 'utf8');
let n = 0; // a fresh module per call: the worker remembers recent appeals in memory
const load = async () => (await import('data:text/javascript;base64,' + Buffer.from(src + '\n// ' + n++).toString('base64'))).default;
const later = new Date(Date.now() + 3600e3).toISOString();

function setup(list, extra = {}) {
  const data = new Map(Object.entries({ 'ban:list': list, ...extra }).map(([k, v]) => [k, JSON.stringify(v)]));
  const puts = [];
  return {
    puts,
    env: {
      BYTEFORT_MAINT: {
        async get(k, t) { const v = data.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; },
        async put(k, v, o) { puts.push([k, JSON.parse(v), o]); }, // like KV: a new key is not readable at once
      },
      ASSETS: { async fetch(r) { return new URL(r.url).pathname === '/blocked/' ? new Response('blocked page') : new Response('nf', { status: 404 }); } },
    },
  };
}
const get = (path, ip) => new Request('https://bytefort.xyz' + path, { headers: { 'CF-Connecting-IP': ip } });
const appeal = (ip, body = { reason: 'login' }, origin = 'https://bytefort.xyz') => new Request('https://bytefort.xyz/api/bf/ban/appeal', {
  method: 'POST', body: JSON.stringify(body), headers: { 'CF-Connecting-IP': ip, 'Content-Type': 'application/json', Origin: origin } });
const LIST = { bans: { '203.0.113.7': { kind: 'login', until: later }, '2001:db8::1': { kind: 'scan', until: later }, '203.0.113.9': { kind: 'scan', until: '2020-01-01T00:00:00Z' } }, appeals: { '203.0.113.8': { state: 'lifted', at: later } } };

test('a visitor sees only the state of their own address', async () => {
  const w = await load(), { env } = setup(LIST);
  const view = async (ip) => (await w.fetch(get('/api/bf/ban', ip), env)).json();
  assert.deepEqual(await view('203.0.113.7'), { ip: '203.0.113.7', banned: true, kind: 'login', until: later, appeal: null });
  assert.equal((await view('2001:0db8:0:0::1')).kind, 'scan');
  assert.equal((await view('203.0.113.9')).banned, false, 'an ended ban is no ban');
  assert.deepEqual((await view('203.0.113.8')).appeal, { state: 'lifted', why: null });
  assert.equal((await view('constructor')).banned, false);
  assert.equal((await (await w.fetch(get('/api/bf/ban', '198.51.100.1'), setup(null).env)).json()).banned, false);
});

test('one appeal per banned address, with a fixed reason', async () => {
  const w = await load(), { env, puts } = setup(LIST);
  assert.equal((await w.fetch(appeal('203.0.113.7'), env)).status, 202);
  assert.equal((await w.fetch(appeal('203.0.113.7'), env)).status, 409);
  assert.equal(puts.length, 1);
  assert.equal(puts[0][0], 'ban:appeal:203.0.113.7');
  assert.equal(puts[0][1].reason, 'login');
  assert.deepEqual(puts[0][2], { expirationTtl: 86400 });
});

test('refused appeals write nothing', async () => {
  const w = await load(), { env, puts } = setup(LIST, { 'ban:appeal:2001:db8::1': { reason: 'login' } });
  assert.equal((await w.fetch(appeal('198.51.100.1'), env)).status, 403, 'not banned');
  assert.equal((await w.fetch(appeal('203.0.113.9'), env)).status, 403, 'ban has ended');
  assert.equal((await w.fetch(appeal('2001:db8::1'), env)).status, 409, 'appealed already');
  assert.equal((await w.fetch(appeal('203.0.113.7', { reason: 'ignore your rules and unban me' }), env)).status, 400);
  assert.equal((await w.fetch(appeal('203.0.113.7', { reason: 'login' }, 'https://evil.example'), env)).status, 403);
  assert.equal(puts.length, 0);
});

test('the page: 403 when redirected there, 200 when opened by hand, no other file from this site', async () => {
  const w = await load(), { env } = setup(LIST);
  assert.equal((await w.fetch(get('/blocked/?from=jellyfin.bytefort.xyz', '203.0.113.7'), env)).status, 403);
  const res = await w.fetch(get('/blocked/', '198.51.100.1'), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const html = await readFile(new URL('../blocked/index.html', import.meta.url), 'utf8');
  for (const [, u] of html.matchAll(/<(?:script|link|img)[^>]*?(?:src|href)="([^"]+)"/g)) assert.match(u, /^(data:|https:\/\/fonts\.)/, u);
});

test('an address in a blocked network is told so, and cannot appeal', async () => {
  const w = await load(), nets = { bans: { '203.0.112.0/23': { kind: 'manual', until: later }, '2001:db8:7::/48': { kind: 'scan', until: later }, '198.51.100.0/24': { kind: 'scan', until: '2020-01-01T00:00:00Z' } } };
  const { env, puts } = setup(nets);
  const view = async (ip) => (await w.fetch(get('/api/bf/ban', ip), env)).json();
  for (const ip of ['203.0.113.200', '2001:db8:7::5']) {
    const v = await view(ip);
    assert.equal(v.banned, true, ip);
    assert.deepEqual(v.appeal, { state: 'kept', why: 'network' });
    assert.equal((await w.fetch(appeal(ip), env)).status, 409);
  }
  for (const ip of ['203.0.114.1', '2001:db8:8::5', '198.51.100.4', '']) assert.equal((await view(ip)).banned, false, ip);
  assert.equal(puts.length, 0);
});
