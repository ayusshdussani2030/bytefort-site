import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
const src = await readFile(new URL('./worker.js', import.meta.url), 'utf8');
const { effectiveState: eff, passThrough } = await import('data:text/javascript;base64,' + Buffer.from(src + '\nexport { effectiveState, passThrough };').toString('base64'));
const now = Date.parse('2026-12-13T18:00:00Z');
test('admin maintenance never expires here', () => {
  const s = { enabled: true, activatedBy: 'admin', targetServices: 'all', estimatedRestore: '2026-12-13T10:00:00Z' };
  assert.equal(eff(s, now), s);
});
test('admin maintenance: the homelab\'s ended entries drop, its running ones stay', () => {
  const s = { enabled: true, activatedBy: 'admin', targetServices: 'partial', affectedServices: ['frigate'],
    svcMaint: { n8n: '2026-12-13T17:00:00Z', sonarr: '2026-12-13T18:30:00Z' } };
  assert.deepEqual(eff(s, now), { ...s, svcMaint: { sonarr: '2026-12-13T18:30:00Z' } });
});
test('a dead homelab cannot leave the weekly window on', () => {
  const s = { enabled: true, activatedBy: 'homelab-maint', targetServices: 'partial', affectedServices: [], estimatedRestore: '2026-12-13T17:40:00Z' };
  assert.equal(eff(s, now).enabled, false);
  assert.equal(eff(s, Date.parse('2026-12-13T17:45:00Z')).enabled, true);
});
test('expired per-service entries drop, live ones stay', () => {
  const s = { enabled: true, activatedBy: 'homelab-svc-maint', targetServices: 'partial', affectedServices: ['qbit', 'sonarr'],
    svcMaint: { qbit: '2026-12-13T17:00:00Z', sonarr: '2026-12-13T18:30:00Z' }, estimatedRestore: '2026-12-13T18:30:00Z' };
  const e = eff(s, now);
  assert.equal(e.enabled, true);
  assert.deepEqual(e.affectedServices, ['sonarr']);
  assert.equal(eff(s, Date.parse('2026-12-13T19:00:00Z')).enabled, false);
});

const env = { ASSETS: { fetch: async () => new Response('<h1>offline</h1>', { status: 200, headers: { 'Content-Type': 'text/html' } }) } };
const page = (method = 'GET') => new Request('https://speedtest.bytefort.xyz/', { method, headers: { Accept: 'text/html,*/*' } });
test('origin down: browsers get the offline page as a 503', async () => {
  for (const f of [async () => new Response('cf', { status: 522 }), async () => { throw new Error('connect'); }]) {
    const r = await passThrough(page(), env, f);
    assert.equal(r.status, 503);
    assert.match(await r.text(), /offline/);
  }
});
test('origin up, app errors and API clients pass through untouched', async () => {
  for (const st of [200, 302, 404, 503]) assert.equal((await passThrough(page(), env, async () => new Response('x', { status: st }))).status, st);
  const api = new Request('https://speedtest.bytefort.xyz/api', { headers: { Accept: 'application/json' } });
  assert.equal((await passThrough(api, env, async () => new Response('cf', { status: 522 }))).status, 522);
  assert.equal((await passThrough(page('POST'), env, async () => new Response('cf', { status: 521 }))).status, 521);
});
