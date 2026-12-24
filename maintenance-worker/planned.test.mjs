// The "Scheduled maintenance" banner's list (planned.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const sandbox = { window: {} };
vm.runInNewContext(readFileSync(new URL('../planned.js', import.meta.url), 'utf8'), sandbox);
const { WINDOWS, current } = sandbox.window.BF_PLANNED;

test('every window has readable times, an end after its start, and a text', () => {
  for (const w of WINDOWS) {
    assert.ok(/[+]05:30$/.test(w.start) && /[+]05:30$/.test(w.end), w.start);
    assert.ok(Date.parse(w.end) > Date.parse(w.start), w.start);
    assert.ok(w.what);
  }
});

test('a window shows before and during, and leaves when it ends', () => {
  const list = [{ start: '2026-01-02T10:00:00+05:30', end: '2026-01-02T11:00:00+05:30', what: 'b' },
    { start: '2026-01-01T10:00:00+05:30', end: '2026-01-01T11:00:00+05:30', what: 'a' }];
  const at = (t) => [...current(list, Date.parse(t))].map((w) => w.what + (w.now ? '*' : ''));
  assert.deepEqual(at('2026-01-01T09:00:00+05:30'), ['a', 'b']);
  assert.deepEqual(at('2026-01-01T10:30:00+05:30'), ['a*', 'b']);
  assert.deepEqual(at('2026-01-01T11:00:00+05:30'), ['b']);
  assert.deepEqual(at('2026-01-02T11:00:00+05:30'), []);
});
