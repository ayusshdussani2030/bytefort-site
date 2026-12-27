// What the pages say when there is no data or only old data: never "all good".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const between = (text, mark) => { const code = text.split('// ' + mark + ':start')[1].split('// ' + mark + ':end')[0]; return code.slice(code.indexOf('\n')); };

const page = { matchMedia: null, innerWidth: 1200, scrollY: 0, addEventListener() {} };
vm.runInNewContext(read('shell.js'), { window: page, document: { documentElement: { dataset: {}, classList: { add() {} } }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] } });
const lamp = (o) => [...page.BF_LAMP({ full: false, answered: true, up: 0, down: 0, maint: 0, ...o })];

test('the lamp is green only with an answer that says so', () => {
  assert.deepEqual(lamp({ answered: null }), ['', 'warming up']);
  assert.deepEqual(lamp({ answered: false }), ['', 'no signal']);
  assert.deepEqual(lamp({ answered: false, up: 16 }), ['', 'no signal'], 'the lights of an earlier answer');
  assert.deepEqual(lamp({}), ['', 'no signal'], 'an answer without one reading');
  assert.deepEqual(lamp({ up: 16 }), ['on', 'all lights green']);
  assert.deepEqual(lamp({ up: 14, down: 2, maint: 1 }), ['down', '2 down']);
  assert.deepEqual(lamp({ up: 15, maint: 1 }), ['wait', 'all good · 1 in maintenance']);
  assert.deepEqual(lamp({ full: true, answered: false }), ['wait', 'maintenance']);
});

test('homepage and inner pages wait for the status service longer than it needs in a total outage (15 s)', () => {
  assert.equal(Number(read('script.js').match(/getJSON\(METRICS_URL, (\d+)\)/)[1]), 20000);
  assert.equal(Number(read('shell.js').match(/\/metrics', (\d+)\)/)[1]), 20000);
});

test('/status: a record without a sign of life says nothing about now', () => {
  const stale = new Function(between(read('status/status.js'), 'stale') + '\nreturn staleRecord;')();
  const now = Date.parse('2026-12-26T12:00:00Z'), ago = (min) => new Date(now - min * 60000).toISOString();
  assert.equal(stale(null, true, 0, now, 0), null);
  assert.equal(stale({ checkedAt: ago(65), staleAfterMs: 5400000 }, false, now, now, 0), null);
  assert.equal(stale({ checkedAt: ago(180), staleAfterMs: 5400000 }, false, now, now, 0).at, now - 180 * 60000);
  assert.equal(stale({ checkedAt: null, stale: true }, false, now, now, 0).at, null);
  assert.equal(stale({ checkedAt: ago(30) }, true, now - 11 * 60000, now, 0).at, now - 11 * 60000, 'the page itself got no answer');
  assert.equal(stale({ checkedAt: ago(30) }, true, now - 60000, now, 0), null, 'one missed answer');
  assert.equal(stale({ checkedAt: ago(0) }, false, now, now + 7200000, -7200000), null, 'a computer whose clock is wrong');
});

test('/deployments: no data is not "all done"', () => {
  const none = new Function(between(read('deployments/index.html'), 'overall') + '\nreturn noData;')();
  assert.equal(none(null, null, false, 0), true);
  assert.equal(none({ runs: [] }, null, false, 0), false);
  assert.equal(none(null, { items: [] }, true, 60000), false);
  assert.equal(none({ runs: [] }, { items: [] }, true, 11 * 60000), true);
});

test('/blocked: a visitor whose block has ended is told so', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const visit = (from) => new Function('Date', 'from', 'var state=null,sent=0,wasBanned=false,free=0;' + between(read('blocked/index.html'), 'view') + '\nreturn function(s){state=s;return pickView()}')(Date, from);
  let see = visit('jellyfin.bytefort.xyz');
  assert.equal(see({ banned: false }), 'pending', 'the list may be behind');
  t.mock.timers.tick(61000);
  assert.equal(see({ banned: false }), 'ended');
  see = visit('jellyfin.bytefort.xyz');
  assert.equal(see({ banned: true }), 'blocked');
  assert.equal(see({ banned: false }), 'ended');
  assert.equal(visit('jellyfin.bytefort.xyz')({ banned: false, appeal: { state: 'kept', why: 'unsure' } }), 'ended');
  assert.equal(visit('')({ banned: false }), 'clear');
});
