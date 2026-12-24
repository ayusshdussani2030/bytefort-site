// The one bar on /deployments: overall() in deployments/index.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../deployments/index.html', import.meta.url), 'utf8');
const code = page.split('// overall:start')[1].split('// overall:end')[0];
const { overall, startOf } = new Function(code.slice(code.indexOf('\n')) + '\nreturn { overall, startOf };')();

const NOW = Date.parse('2026-12-24T21:00:00+05:30');
const at = (min) => new Date(NOW + min * 60000).toISOString();
const run = (from, to, more) => ({ state: 'running', started: at(from), eta: at(to), seen: at(-1), ...more });
const bar = (items, runs = []) => { const o = overall(items, runs, NOW); return [o.state, o.pct, o.end && (o.end - NOW) / 60000]; };

test('nothing running is idle, also with old and planned work around', () => {
  assert.deepEqual(bar([]), ['idle', null, null]);
  assert.deepEqual(bar([{ state: 'done', started: at(-60), ended: at(-5) }, { state: 'next', time: '~11:00 PM', typicalSec: 600 }]), ['idle', null, null]);
});

test('jobs count by their length, the last one gives the end time', () => {
  assert.deepEqual(bar([run(-30, 30)]), ['busy', 50, 30]);
  assert.deepEqual(bar([run(-30, 30), run(-10, 90)]), ['busy', 25, 90]);
});

test('finished jobs of the same stretch count, older ones do not', () => {
  const done = (a, b) => ({ state: 'done', started: at(a), ended: at(b) });
  assert.deepEqual(bar([run(-30, 30), done(-100, -40)]), ['busy', 75, 30]);
  assert.deepEqual(bar([run(-30, 30), done(-300, -200)]), ['busy', 50, 30]);
});

test('planned work counts when it follows on, not when it is hours later or an hour late', () => {
  const next = (time) => ({ state: 'next', time, typicalSec: 3600 });
  assert.deepEqual(bar([run(-30, 30), next('~9:45 PM')]), ['busy', 25, 105]);
  assert.deepEqual(bar([run(-30, 30), next('~11:45 PM')]), ['busy', 50, 30]);
  assert.deepEqual(bar([run(-30, 30), next('7:00 PM')]), ['busy', 50, 30]);
  assert.equal(startOf('~12:15 AM', NOW), NOW + 195 * 60000);
  assert.equal(startOf('later', NOW), null);
});

test('a running deploy counts too', () => {
  assert.deepEqual(bar([], [{ status: 'in_progress', startedAt: at(-3), eta: at(9), typicalSec: 720, updatedAt: at(0) }, { status: 'completed', startedAt: at(-60) }]), ['busy', 25, 9]);
});

test('over its time: never 100%, no end time; silent for an hour after that: left out', () => {
  assert.deepEqual(bar([run(-60, -10)]), ['busy', 97, null]);
  assert.deepEqual(bar([run(-300, -90, { seen: at(-90) })]), ['idle', null, null]);
  assert.deepEqual(bar([{ state: 'running' }]), ['busy', null, null]);
});

test('the parts: finished first, then the biggest jobs, the rest as one, shares add up to 100', () => {
  const jobs = [90, 80, 70, 60, 50, 20, 10].map((m, n) => run(-10, m - 10, { title: 'job ' + n }));
  const { parts } = overall([...jobs, { state: 'done', title: 'old', started: at(-40), ended: at(-20) }], [], NOW);
  assert.deepEqual(parts.map((x) => x.name), ['Finished (1 job)', 'job 0', 'job 1', 'job 2', 'job 3', 'job 4', 'Other (2 smaller jobs)']);
  assert.equal(parts.reduce((n, x) => n + x.share, 0), 100);
  assert.equal(parts[1].share, 23);
  assert.equal(Math.round(parts[1].done / parts[1].len * 100), 11);
});

test('jobs side by side end with the last one, and a single long one is named', () => {
  const long = run(-10, 800, { title: 'long scan', note: 'part 3' });
  const o = overall([run(-10, 100, { title: 'a' }), run(-10, 120, { title: 'b' }), long], [], NOW);
  assert.equal((o.end - NOW) / 60000, 800);
  assert.deepEqual([o.long.name, (o.long.rest - NOW) / 60000], ['long scan', 120]);
  assert.equal(o.parts[0].note, 'part 3');
  assert.equal(overall([run(-10, 100), run(-10, 120)], [], NOW).long, null);
});
