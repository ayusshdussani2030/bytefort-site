#!/usr/bin/env node
// Static checks for bytefort.xyz, run by .github/workflows/site-checks.yml on
// every push and pull request, on every branch (maintenance = the live site,
// api = the status worker). The k3s deployer in homelab-config
// (cloudflare/bytefort_site_deploy.py) refuses to deploy a commit whose
// `site-checks` run did not pass, so these are the gate in front of production.
//
//   node ci/check.mjs            all checks
//   API_WORKER=path node ...     status worker to compare catalog probes with
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, extname } from 'node:path';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname;
const SKIP = new Set(['.git', 'node_modules', '.wrangler']);
const failures = [];
const fail = (m) => { failures.push(m); console.log('FAIL ' + m); };
const ok = (m) => console.log('ok   ' + m);

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const files = walk(ROOT).map((p) => relative(ROOT, p)).sort();
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const tmp = mkdtempSync(join(tmpdir(), 'bfcheck-'));

function isModule(src) { return /^\s*(import\s*[\w{*'"]|export[\s{*])/m.test(src) || /[;}\n]export\s*\{/.test(src); }
function checkModule(name, src) {
  const p = join(tmp, name.replace(/[\/]/g, '_') + '.mjs');
  writeFileSync(p, src);
  try { execFileSync(process.execPath, ['--check', p], { stdio: 'pipe' }); return null; }
  catch (e) { return String(e.stderr || e.message).split('\n').slice(0, 6).join(' | '); }
}
function checkScript(name, src) {
  try { new vm.Script(src, { filename: name }); return null; } catch (e) { return e.message; }
}

// 1. Every JavaScript file parses.
let js = 0;
for (const f of files.filter((f) => ['.js', '.mjs'].includes(extname(f)))) {
  const src = read(f);
  const err = (f.endsWith('.mjs') || isModule(src)) ? checkModule(f, src) : checkScript(f, src);
  if (err) fail(`${f}: syntax error: ${err}`); else js++;
}
ok(`${js} JavaScript files parse`);

// 2. Every inline <script> in every HTML page parses; JSON files are valid.
let inline = 0;
for (const f of files.filter((f) => f.endsWith('.html'))) {
  const html = read(f);
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1];
    if (/\bsrc\s*=/.test(attrs) || !m[2].trim()) continue;
    const type = (attrs.match(/type\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || '';
    if (/json/.test(type)) { try { JSON.parse(m[2]); } catch (e) { fail(`${f}: inline JSON: ${e.message}`); } continue; }
    const err = type === 'module' ? checkModule(f + '-inline', m[2]) : checkScript(f + ' (inline)', m[2]);
    if (err) fail(`${f}: inline script: ${err}`); else inline++;
  }
  if (!/<\/html>\s*$/i.test(html.trim() + '\n') && !/<\/html>/i.test(html)) fail(`${f}: no closing </html>`);
}
ok(`${inline} inline scripts parse`);
for (const f of files.filter((f) => f.endsWith('.json'))) {
  try { JSON.parse(read(f)); } catch (e) { fail(`${f}: invalid JSON: ${e.message}`); }
}

// 3. Site branch (maintenance): worker config and the catalogue.
if (existsSync(join(ROOT, 'maintenance-worker/wrangler.toml'))) {
  const toml = read('maintenance-worker/wrangler.toml');
  const head = toml.split(/^\[assets\]/m)[0];
  if (!/^\s*routes\s*=\s*\[/m.test(head)) fail('maintenance-worker/wrangler.toml: routes must be above [assets] (TOML would make them assets.routes)');
  if (/pattern\s*=\s*"\*\.bytefort\.xyz/.test(toml)) fail('wrangler.toml: no *.bytefort.xyz wildcard route (it steals api.bytefort.xyz)');
  if (/pattern\s*=\s*"api\.bytefort\.xyz/.test(toml)) fail('wrangler.toml: api.bytefort.xyz belongs to the bytefort-metrics worker');
  if (!/main\s*=\s*"worker\.js"/.test(toml)) fail('wrangler.toml: main must be worker.js (the deployer uploads maintenance-worker/worker.js as worker.js)');
  ok('wrangler.toml routes');

  // Every asset the worker reads must exist, or that page breaks in production.
  const worker = read('maintenance-worker/worker.js');
  for (const m of worker.matchAll(/fetchAsset\(env, req, '([^']+)'\)/g)) {
    const p = m[1].replace(/^\//, '');
    const f = p.endsWith('/') ? p + 'index.html' : p;
    if (!files.includes(f)) fail(`worker.js reads asset /${m[1].replace(/^\//, '')} but ${f} is not in the repo`);
  }
  const shell = (worker.match(/SHELL_ASSETS = new Set\(\[([^\]]+)\]/) || [])[1] || '';
  for (const m of shell.matchAll(/'\/([^']+)'/g)) if (!files.includes(m[1])) fail(`SHELL_ASSETS lists /${m[1]} but it is not in the repo`);
  ok('worker assets exist');

  // The deployer uploads everything not in .assetsignore as a public asset.
  const ignore = read('.assetsignore').split('\n').map((s) => s.trim().replace(/\/$/, '')).filter((s) => s && !s.startsWith('#'));
  for (const must of ['.git', 'maintenance-worker', 'worker', 'node_modules', 'src', 'ci', '.github', 'package.json']) {
    if (!ignore.includes(must)) fail(`.assetsignore must list ${must} (it would be published on bytefort.xyz)`);
  }
  ok('.assetsignore');

  // The catalogue loads and is consistent.
  const sandbox = { window: {} };
  vm.runInNewContext(read('catalog.js'), sandbox);
  const { SERVICES, CATS } = sandbox.window.BF_CATALOG || {};
  if (!Array.isArray(SERVICES) || !SERVICES.length) fail('catalog.js: window.BF_CATALOG.SERVICES is empty');
  else {
    const keys = new Set();
    const catKeys = new Set((CATS || []).map((c) => c.id || c.key));
    for (const s of SERVICES) {
      if (!/^[a-z0-9-]+$/.test(s.key || '')) fail(`catalog.js: bad key ${JSON.stringify(s.key)}`);
      if (keys.has(s.key)) fail(`catalog.js: duplicate key ${s.key}`);
      keys.add(s.key);
      for (const k of ['name', 'cat', 'access', 'desc']) if (!s[k]) fail(`catalog.js: ${s.key} has no ${k}`);
      if (!['public', 'signin', 'lan'].includes(s.access)) fail(`catalog.js: ${s.key} access ${s.access}`);
      if (catKeys.size && !catKeys.has(s.cat)) fail(`catalog.js: ${s.key} cat ${s.cat} is not in CATS`);
    }
    ok(`catalog.js: ${SERVICES.length} services`);

    // Every probed card must be probed by the status worker (branch api), or the
    // card reads "checking" forever. Also enforced by homelab-config site_catalog.py.
    let api = process.env.API_WORKER ? readFileSync(process.env.API_WORKER, 'utf8') : null;
    if (!api) { try { api = execFileSync('git', ['show', 'origin/api:worker/worker.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch {} }
    if (!api) console.log('skip catalog probes: no status worker (git fetch origin api)');
    else {
      const targets = (api.match(/const TARGETS = \[([\s\S]*?)\n\];/) || [])[1] || '';
      const names = new Set([...targets.matchAll(/name:\s*'([^']+)'/g)].map((m) => m[1]));
      for (const m of ((api.match(/const INSIDE = \[([^\]]*)\]/) || [])[1] || '').matchAll(/'([^']+)'/g)) names.add(m[1]);
      if (!names.size) fail('could not read probe names from the status worker');
      for (const s of SERVICES) if (s.probe && !names.has(s.probe)) fail(`catalog.js: ${s.key} probe '${s.probe}' is not probed by the status worker (branch api)`);
      ok(`catalog probes: ${names.size} probed names`);
    }
  }
}

// 3b. The home-screen app (app.css, app.js, app.webmanifest): on every shared page, icons
// present, and no service worker (a page cache would show an old status as the current one).
if (existsSync(join(ROOT, 'app.webmanifest'))) {
  for (const i of JSON.parse(read('app.webmanifest')).icons) if (!files.includes(i.src.slice(1))) fail(`app.webmanifest: icon ${i.src} is not in the repo`);
  for (const f of files.filter((f) => f.endsWith('.html') && read(f).includes('href="/styles.css"'))) {
    for (const need of ['viewport-fit=cover', 'href="/app.webmanifest"', 'href="/app.css"', 'src="/app.js"']) if (!read(f).includes(need)) fail(`${f}: ${need} is missing (home-screen app)`);
  }
  for (const f of files.filter((f) => /\.(js|html)$/.test(f))) if (/serviceWorker\s*\.\s*register/.test(read(f))) fail(`${f}: no service worker (live status must never come from a cache)`);
  ok('home-screen app');
}

// 4. Status worker branch (api): wrangler config sanity.
if (existsSync(join(ROOT, 'worker/wrangler.toml'))) {
  const toml = read('worker/wrangler.toml');
  if (/pattern\s*=\s*"(bytefort\.xyz|www\.bytefort\.xyz)\//.test(toml)) fail('worker/wrangler.toml: the status worker must not take the root site routes');
  ok('worker/wrangler.toml');
}

if (failures.length) { console.log(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log('\nall static checks passed');
