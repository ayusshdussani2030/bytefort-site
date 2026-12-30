// "Pull a plug" on the homepage: outcome() in home.js. And every service has a drawing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const file = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const { outcome } = new Function(file('home.js').split('// plug:start')[1].split('// plug:end')[0].replace(/^.*\n/, '') + '\nreturn { outcome };')();
const cut = (...parts) => outcome(Object.fromEntries(parts.map((p) => [p, true])));

test('nothing cut: nothing is claimed to be broken', () => {
  assert.equal(cut().dark, false);
  assert.equal(outcome({ line1: false }).dark, false);
  assert.match(cut().say, /Tap any part/);
});

test('one of a pair never closes the sites', () => {
  for (const p of ['line1', 'line2', 's1', 's2', 's1.door', 's2.login', 's1.names']) assert.equal(cut(p).dark, false, p);
  assert.match(cut('line2').say, /other line/);
  assert.match(cut('s1.door').say, /takes over/);
});

test('both of a pair do, where nothing opens without them', () => {
  assert.equal(cut('line1', 'line2').dark, true);
  assert.equal(cut('s1', 's2').dark, true);
  assert.equal(cut('s1.door', 's2.door').dark, true);
  assert.equal(cut('s1', 's2.door').dark, true);      // the dead server took its own door with it
  assert.equal(cut('s1.login', 's2.login').dark, false);
  assert.match(cut('s1.login', 's2.login').say, /Nobody new can sign in/);
});

test('the server that is left is only credited with what still runs on it', () => {
  assert.match(cut('s1').say, /runs a front door, a sign-in and a name server, and most apps/);
  assert.match(cut('s1', 's2.door').say, /runs a sign-in and a name server/);
  assert.match(cut('s1', 's2.door', 's2.login', 's2.names').say, /Most apps start again on the other/);
});

test('every service and category has its own drawing', () => {
  const w = {};
  new Function('window', file('catalog.js') + ';' + file('icons.js'))(w);
  for (const s of w.BF_CATALOG.SERVICES) assert.ok(w.BF_ICONS[s.key], s.key + ' has no drawing in icons.js');
  for (const c of w.BF_CATALOG.CATS) assert.ok(w.BF_ICONS[c.id || c.key || c[0]], JSON.stringify(c) + ' has no drawing in icons.js');
});
