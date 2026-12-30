/* bytefort.xyz, "the rack" (second rebuild, 2026-12-13).
   One file: the service catalogue, live status (api.bytefort.xyz/metrics),
   uptime (api.bytefort.xyz/uptime) and maintenance (/api/bf/maintenance/status).
   Everything is built with DOM methods (no innerHTML of remote data). */
(function () {
  'use strict';

  // The service catalogue lives in catalog.js (shared with /status).
  var SERVICES = window.BF_CATALOG.SERVICES;
  var CATS = window.BF_CATALOG.CATS;

  var PLATFORM = [
    ['Proxmox VE cluster', 'Two hypervisors plus a quorum vote on TrueNAS. Guests live-migrate between hosts.'],
    ['Kubernetes (k3s)', 'Three-node HA cluster that runs the GitHub jobs: checks, plans and deploys. Services get a VM of their own.'],
    ['Self-healing agent', 'Reads every alert, repairs what it can with tested playbooks and checks that it worked. For the rest, an AI looks for the cause and tells the owner.'],
    ['HashiCorp Vault', 'Every secret and every SSH login is a short-lived Vault certificate.'],
    ['Envoy + CrowdSec', 'Two front doors on separate hosts sharing one floating address: if one hangs, the other takes over in seconds. Behind Cloudflare; bad actors are banned at the edge.'],
    ['OPNsense, dual WAN', 'Firewall and router. A dead ISP fails over by itself, DNS included.'],
    ['Internal DNS, time and package cache', 'Servers find each other by name, keep one clock, and pull updates and images from a LAN cache.'],
    ['TrueNAS', 'ZFS storage for VM disks, backups (restic, nightly) and the central Postgres.'],
    ['Infrastructure as code', 'Terraform and GitHub Actions: every change is a pull request, checked, then deployed.'],
    ['Off-site watchdog', 'A tiny AWS function notices if home goes dark and tells the owner.']
  ];

  var BADGE = { public: ['b-public', 'open'], signin: ['b-signin', 'sso'], lan: ['b-lan', 'home'] };
  var METRICS_URL = 'https://api.bytefort.xyz/metrics';
  var UPTIME_URL = 'https://api.bytefort.xyz/uptime';
  var MAINT_URL = '/api/bf/maintenance/status';

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function setText(node, text) { if (node && node.textContent !== text) node.textContent = text; }
  function setClass(node, cls) { if (node && node.className !== cls) node.className = cls; }
  function pad(n) { return String(n).padStart(2, '0'); }
  function ist(d, opts) { return d.toLocaleString('en-GB', Object.assign({ timeZone: 'Asia/Kolkata' }, opts)); }
  // 12-hour clock on every page (owner, 2026-12-24): 9:30 PM
  function istTime(d) { return d.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s/g, ' '); }
  function istDay(d) { return ist(d, { weekday: 'short', day: 'numeric', month: 'short' }); }
  function fmtLeft(ms) {
    var t = Math.max(0, Math.round(ms / 1000));
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    if (h) return h + 'h ' + pad(m) + 'm';
    if (m) return m + 'm ' + pad(s) + 's';
    return s + 's';
  }
  // The homelab's maintenance tooling names services by their Envoy vhost; two differ from the subdomain.
  var ALIAS = { qbittorrent: 'qbit', 'code-server': 'code', navidrome: 'music' };
  function canon(k) { return has(ALIAS, k) ? ALIAS[k] : k; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function byKey(key) { for (var i = 0; i < SERVICES.length; i++) if (SERVICES[i].key === key) return SERVICES[i]; return null; }
  function nameOf(key) { var s = byKey(key); return s ? s.name : key; }
  function pctText(p) { return p >= 99.995 ? '100' : p.toFixed(p >= 99 ? 2 : 1); }

  var state = {
    metrics: {},          // probe name -> 'online' | 'offline' | 'maintenance'
    metricsOk: null,      // null = not yet, true/false = last fetch
    metricsAt: 0,         // when the last good answer came
    uptime: {},           // probe name -> pct
    latency: {},          // probe name -> ms of the last check
    maint: null,          // last /maintenance/status
    filter: 'all'
  };
  var units = {};         // key -> { root, led, state, sub, note }

  // ── Build the rack once ────────────────────────────────────
  function renderRack() {
    setText($('statServices'), String(SERVICES.length));
    window.BF_HOME.start(SERVICES, CATS);

    var tabs = $('filters');
    [{ id: 'all', label: 'Whole rack', n: SERVICES.length }].concat(CATS.map(function (c) {
      return { id: c.id, label: c.label, n: SERVICES.filter(function (s) { return s.cat === c.id; }).length };
    })).forEach(function (c) {
      var b = el('button', 'tab', c.label);
      b.type = 'button';
      b.dataset.filter = c.id;
      b.setAttribute('aria-pressed', c.id === 'all' ? 'true' : 'false');
      b.appendChild(el('sup', null, String(c.n)));
      b.addEventListener('click', function () { setFilter(c.id); });
      tabs.appendChild(b);
    });

    var shelves = $('shelves');
    CATS.forEach(function (c) {
      var list = SERVICES.filter(function (s) { return s.cat === c.id; });
      var shelf = el('div', 'shelf');
      shelf.dataset.cat = c.id;
      var head = el('div', 'shelf-head');
      head.appendChild(el('b', null, c.label));
      head.appendChild(el('span', null, list.length + 'U'));
      shelf.appendChild(head);
      var box = el('div', 'units');
      list.forEach(function (s, i) { var u = renderUnit(s); u.style.setProperty('--i', i); box.appendChild(u); });
      shelf.appendChild(box);
      shelves.appendChild(shelf);
    });

    shelves.classList.add('reveal-on');
    renderHero();

    var guts = $('platformGrid');
    PLATFORM.forEach(function (p, i) {
      var li = el('li');
      li.style.setProperty('--i', i);
      li.appendChild(el('h3', null, p[0]));
      li.appendChild(el('p', null, p[1]));
      guts.appendChild(li);
    });
  }


  // ── The hero rack: one blade per public service, live ──────
  var blades = {};
  function renderHero() {
    var box = $('heroBlades');
    if (!box) return;
    SERVICES.filter(function (s) { return s.probe && s.access !== 'lan'; }).forEach(function (s) {
      var b = el('div', 'blade');
      var led = el('span', 'led');
      led.setAttribute('aria-hidden', 'true');
      b.appendChild(led);
      b.appendChild(el('span', 'b-name', s.name));
      var lat = el('span', 'b-lat'), bar = el('i');
      lat.appendChild(bar);
      b.appendChild(lat);
      var ms = el('span', 'b-ms', '…');
      b.appendChild(ms);
      box.appendChild(b);
      blades[s.probe] = { root: b, led: led, bar: bar, ms: ms };
    });
    tickClock();
    setInterval(tickClock, 15000);
    drawSpark();
    tilt();
  }
  function paintHero() {
    Object.keys(blades).forEach(function (name) {
      var b = blades[name], v = state.metrics[name], lat = state.latency[name];
      var kind = v === 'online' ? 'on' : v === 'maintenance' ? 'wait' : v ? 'down' : '';
      setClass(b.led, 'led' + (kind ? ' ' + kind : ''));
      setClass(b.root, 'blade' + (kind === 'down' ? ' is-down' : kind === 'wait' ? ' is-wait' : ''));
      if (typeof lat === 'number' && v) {
        b.bar.style.width = Math.max(6, Math.min(100, Math.sqrt(lat / 2500) * 100)) + '%';
        setText(b.ms, v === 'online' ? lat + 'ms' : v === 'maintenance' ? 'maint' : 'down');
      }
    });
    feed3d();
  }
  // The real-time 3D rack (rack3d.js) replaces the HTML rack where WebGL works.
  var hero3d = null, sent3d = {};
  function feed3d() {
    if (!hero3d || (sent3d.m === state.metrics && sent3d.u === state.uptime)) return;
    sent3d = { m: state.metrics, u: state.uptime };
    hero3d.update({ metrics: state.metrics || {}, latency: state.latency || {}, uptime: state.uptime || {} });
  }
  // When the 3D rack can't run, say why under the HTML rack, so it is fixable.
  function off3d(fig, why) {
    var p = fig.querySelector('.r3-off');
    if (!p) { p = document.createElement('p'); p.className = 'r3-off mono'; fig.appendChild(p); }
    p.textContent = '3D view off: ' + why;
    document.documentElement.classList.remove('want3d');
    if (window.console) console.warn('3D rack off: ' + why);
  }
  function boot3d() {
    var fig = $('heroRack');
    if (!fig || !window.ResizeObserver || !window.IntersectionObserver) return;
    var force = /[?&]3d=1/.test(location.search);
    if (!force && navigator.connection && navigator.connection.saveData) { off3d(fig, 'Data Saver is on in this browser.'); return; }
    var gl = null;
    try { gl = document.createElement('canvas').getContext('webgl2'); } catch (e) {}
    if (gl) { var lc = gl.getExtension('WEBGL_lose_context'); if (lc) lc.loseContext(); }
    if (!gl) { off3d(fig, 'this browser has no WebGL right now. In Chrome, turn on Settings \u2192 System \u2192 \u201cUse graphics acceleration when available\u201d and relaunch (chrome://gpu shows why it is off).'); return; }
    var reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Never hold the space forever: a slow or stuck load gets the flat rack back.
    setTimeout(function () { if (!fig.classList.contains('is-3d')) document.documentElement.classList.remove('want3d'); }, 12000);
    var fonts = document.fonts && document.fonts.load ? Promise.all([document.fonts.load('700 12px "IBM Plex Mono"'), document.fonts.load('600 12px "IBM Plex Mono"')]).catch(function () {}) : Promise.resolve();
    Promise.all([import('/rack3d.js'), fonts]).then(function (r) {
      var o = {
        services: SERVICES,
        reduced: reduced,
        onPick: function (key) {
          var tile = window.BF_HOME.tile(key);
          if (!tile) return;
          tile.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
          tile.classList.add('ping');
          setTimeout(function () { tile.classList.remove('ping'); }, 1600);
        },
        onLost: function () { hero3d = null; off3d(fig, 'the graphics driver dropped the 3D view. Reload to try again.'); }
      };
      try { hero3d = r[0].mount(fig, o); }
      catch (e) {
        // The full pipeline (bloom, MSAA targets) failed on this GPU: try the plain renderer.
        if (window.console) console.warn('3D rack: full mode failed (' + (e && e.message) + '), trying lite');
        o.lite = true;
        hero3d = r[0].mount(fig, o);
      }
      var old = fig.querySelector('.r3-off'); if (old) old.remove();
      sent3d = {};
      feed3d();
    }).catch(function (e) { off3d(fig, 'it failed to start (' + ((e && e.message) || 'unknown error') + ').'); });
  }

  function tickClock() { setText($('heroClock'), istTime(new Date()) + ' IST'); }
  // Sparkline: the average probe round-trip of each check this browser has seen (last 40).
  function drawSpark() {
    var svg = $('heroSpark'); if (!svg) return;
    var pts = [];
    try { pts = JSON.parse(localStorage.getItem('bf_rtt') || '[]'); } catch (e) {}
    pts = pts.filter(function (p) { return p && typeof p[1] === 'number'; }).slice(-40);
    if (pts.length < 2) { setText($('heroSparkCap'), pts.length ? 'round-trip ' + pts[0][1] + 'ms' : 'round-trip · warming up'); return; }
    var max = Math.max.apply(null, pts.map(function (p) { return p[1]; })) * 1.15 || 1;
    var w = 200, h = 36, step = w / (pts.length - 1), d = '';
    pts.forEach(function (p, i) { d += (i ? 'L' : 'M') + (i * step).toFixed(1) + ' ' + (h - 2 - (p[1] / max) * (h - 6)).toFixed(1); });
    svg.querySelector('.sp-line').setAttribute('d', d);
    svg.querySelector('.sp-area').setAttribute('d', d + 'L' + w + ' ' + h + 'L0 ' + h + 'Z');
    setText($('heroSparkCap'), 'round-trip ' + pts[pts.length - 1][1] + 'ms');
  }
  function recordRtt(avg) {
    var pts = [];
    try { pts = JSON.parse(localStorage.getItem('bf_rtt') || '[]'); } catch (e) {}
    pts.push([Date.now(), avg]);
    // Keep the last 40 checks from the past 6 hours.
    pts = pts.filter(function (p) { return Date.now() - p[0] < 6 * 3600000; }).slice(-40);
    try { localStorage.setItem('bf_rtt', JSON.stringify(pts)); } catch (e) {}
    drawSpark();
  }
  // The chassis leans toward the cursor, eased; it settles back when the cursor leaves.
  function tilt() {
    var body = $('heroBody'), wrap = $('heroRack');
    if (!body || !window.matchMedia || !matchMedia('(pointer: fine)').matches) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var rest = [6, -14], goal = rest.slice(), cur = rest.slice(), raf = 0;
    function frame() {
      cur[0] += (goal[0] - cur[0]) * 0.08; cur[1] += (goal[1] - cur[1]) * 0.08;
      body.style.setProperty('--rx', cur[0].toFixed(2) + 'deg');
      body.style.setProperty('--ry', cur[1].toFixed(2) + 'deg');
      raf = Math.abs(goal[0] - cur[0]) + Math.abs(goal[1] - cur[1]) > 0.02 ? requestAnimationFrame(frame) : 0;
    }
    function aim(x, y) { goal = [y, x]; if (!raf) raf = requestAnimationFrame(frame); }
    document.addEventListener('pointermove', function (e) {
      if (window.innerWidth <= 900) return;
      var r = wrap.getBoundingClientRect();
      var nx = (e.clientX - (r.left + r.width / 2)) / window.innerWidth;
      var ny = (e.clientY - (r.top + r.height / 2)) / window.innerHeight;
      aim(Math.max(-1, Math.min(1, ny)) * -10 + 4, Math.max(-1, Math.min(1, nx)) * 22 - 6);
    }, { passive: true });
    document.addEventListener('pointerleave', function () { aim(rest[1], rest[0]); });
  }

  function renderUnit(s) {
    var host = s.host || (s.key + '.bytefort.xyz');
    var a;
    if (s.link === false) a = el('div', 'unit');
    else {
      a = el('a', 'unit');
      a.href = 'https://' + (s.host ? s.host.split('/')[0] : host) + (s.path || '/');
      a.rel = 'noopener';
    }
    a.dataset.key = s.key;
    if (s.access === 'lan') a.title = 'Only reachable at home or over NetBird';

    var led = el('span', s.probe ? 'led' : 'led home');
    led.setAttribute('aria-hidden', 'true');
    a.appendChild(led);

    var id = el('div', 'u-id');
    id.appendChild(el('span', 'u-name', s.name));
    var badgeWrap = el('span', 'u-badge');
    badgeWrap.appendChild(el('b', 'badge ' + BADGE[s.access][0], BADGE[s.access][1]));
    id.appendChild(badgeWrap);
    id.appendChild(el('span', 'u-host', host));
    var note = el('span', 'u-note');
    note.hidden = true;
    id.appendChild(note);
    a.appendChild(id);

    a.appendChild(el('p', 'u-desc', s.desc));

    var st = el('span', s.probe ? 'u-state' : 'u-state home');
    var word = el('span', null, s.probe ? 'checking' : (s.idle || 'home only'));
    var sub = el('small');
    st.appendChild(word);
    st.appendChild(sub);
    a.appendChild(st);

    units[s.key] = { root: a, led: led, state: st, word: word, sub: sub, note: note };
    return a;
  }

  function setFilter(id) {
    state.filter = id;
    document.querySelectorAll('.tab').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.filter === id ? 'true' : 'false');
    });
    document.querySelectorAll('.shelf').forEach(function (g) {
      g.hidden = id !== 'all' && g.dataset.cat !== id;
    });
  }

  // ── Maintenance helpers ────────────────────────────────────
  // Which keys are under maintenance now, with their expected return (ms or NaN).
  function maintenanceMap() {
    var m = state.maint, out = {};
    if (!m || !m.enabled) return withProbeMaintenance(out);
    var svcTimes = m.services && typeof m.services === 'object' ? m.services : {};
    var restore = m.estimatedRestore ? Date.parse(m.estimatedRestore) : NaN;
    if (m.targetServices !== 'partial') {
      SERVICES.forEach(function (s) { out[s.key] = restore; });
      return out;
    }
    var keys = (m.affectedServices || []).slice();
    Object.keys(svcTimes).forEach(function (k) { if (keys.indexOf(k) === -1) keys.push(k); });
    keys.forEach(function (k) { out[canon(k)] = svcTimes[k] ? Date.parse(svcTimes[k]) : restore; });
    return withProbeMaintenance(out);
  }

  // The status API also sees Envoy's per-service maintenance page (503), even when the
  // site's maintenance record does not list that service (or has already expired it).
  function withProbeMaintenance(out) {
    SERVICES.forEach(function (s) {
      if (s.probe && state.metrics[s.probe] === 'maintenance' && !has(out, s.key)) out[s.key] = NaN;
    });
    return out;
  }

  function untilShort(t) {
    if (isNaN(t)) return 'back soon';
    var left = t - Date.now();
    return left > 0 ? 'back in ' + fmtLeft(left) + ' · ~' + istTime(new Date(t)) + ' IST' : 'running a little over';
  }

  // ── Paint everything from state ────────────────────────────
  function paint() {
    var maint = maintenanceMap();
    var known = 0, online = 0, offline = 0, inMaint = 0, seen = {};

    SERVICES.forEach(function (s) {
      var u = units[s.key];
      var kind, word;
      var v = s.probe ? state.metrics[s.probe] : null;
      if (has(maint, s.key)) { kind = 'wait'; word = 'maintenance'; inMaint++; }
      else if (s.probe) {
        if (v === 'online') { kind = 'on'; word = 'online'; }
        else if (v === 'offline') { kind = 'down'; word = 'down'; }
        else if (state.metricsOk === false || (s.access === 'lan' && state.metricsOk)) { kind = ''; word = 'no reading'; }
        else { kind = ''; word = 'checking'; }
      } else { kind = 'home'; word = s.idle || 'home only'; }
      if (s.probe) {
        if (v) known++;
        if (v === 'online' && kind !== 'wait') online++;
        if (kind === 'down') offline++;
      }
      setClass(u.led, 'led' + (kind ? ' ' + kind : ''));
      setClass(u.state, 'u-state' + (kind ? ' ' + kind : ''));
      setText(u.word, word);
      u.root.classList.toggle('is-on', kind === 'on');
      u.root.classList.toggle('is-down', kind === 'down');
      u.root.classList.toggle('is-wait', kind === 'wait');
      if (kind === 'wait') { u.note.hidden = false; setText(u.note, untilShort(maint[s.key])); }
      else u.note.hidden = true;
      var pct = s.probe ? state.uptime[s.probe] : null;
      var subText = typeof pct === 'number' ? pctText(pct) + '% up' : '';
      if (s.access === 'lan' && s.probe) subText = !v && state.metricsOk ? 'inside check stale' : subText ? subText + ' · from inside' : 'checked from inside';
      setText(u.sub, subText);
      seen[s.key] = { kind: kind, word: word, ms: v === 'online' ? state.latency[s.probe] : null, up: subText,
        note: kind === 'wait' ? untilShort(maint[s.key]) : '' };
    });
    window.BF_HOME.paint(seen);

    // Only services the status API reports count; a probe not reported yet is not "down".
    setText($('statOnline'), known ? online + '/' + known : '—');

    var m = state.maint;
    var say = window.BF_LAMP({ full: !!(m && m.enabled && (m.targetServices !== 'partial' || m.scheduled)),
      answered: state.metricsOk, up: online, down: offline, maint: inMaint });
    setClass($('lampLed'), 'led' + (say[0] ? ' ' + say[0] : ''));
    setText($('lampText'), say[1]);

    paintHero();
    paintMaintNotice(maint);
    paintSchedule();
    paintOverlayCountdown();
  }

  function paintMaintNotice(maint) {
    var box = $('maintNotice');
    var keys = Object.keys(maint);
    var m = state.maint;
    if (m && m.enabled && m.targetServices !== 'partial') {
      box.textContent = '';
      box.appendChild(el('p', 'st', 'The whole rack is getting worked on'));
      var ul = el('ul'), li = el('li');
      li.appendChild(el('b', null, m.message || 'The whole homelab'));
      li.appendChild(el('span', 't', untilShort(m.estimatedRestore ? Date.parse(m.estimatedRestore) : NaN)));
      ul.appendChild(li);
      box.appendChild(ul);
      box.hidden = false;
      return;
    }
    if (!keys.length) { box.hidden = true; return; }
    box.textContent = '';
    box.appendChild(el('p', 'st', keys.length === 1 ? 'On the workbench' : keys.length + ' units on the workbench'));
    var list = el('ul');
    keys.sort(function (a, b) {
      var x = maint[a], y = maint[b];
      return (isNaN(x) ? Infinity : x) - (isNaN(y) ? Infinity : y);
    }).forEach(function (k) {
      var li2 = el('li');
      li2.appendChild(el('b', null, nameOf(k)));
      li2.appendChild(el('span', 't', untilShort(maint[k])));
      list.appendChild(li2);
    });
    box.appendChild(list);
    box.hidden = false;
  }

  function paintSchedule() {
    var p = $('maintSchedule');
    var m = state.maint;
    var sch = m && m.schedule;
    var start = sch && sch.nextStart ? new Date(sch.nextStart) : null;
    var end = sch && sch.nextEnd ? new Date(sch.nextEnd) : null;
    if (!start || isNaN(start) || !end || isNaN(end)) { p.hidden = true; return; }
    var now = Date.now(), label, text;
    var live = !!(m.enabled && m.scheduled);
    if (live || (now >= start.getTime() && now < end.getTime())) {
      label = 'scheduled maintenance now';
      text = 'until about ' + istTime(end) + ' IST. Units restart one at a time, a few minutes each.';
    } else {
      label = 'next scheduled maintenance';
      text = istDay(start) + ', ' + istTime(start) + ' – ' + istTime(end) + ' IST' + (sch.summary ? ' · ' + sch.summary : '');
    }
    if (p.dataset.v === label + text) return;
    p.dataset.v = label + text;
    p.textContent = '';
    p.appendChild(el('span', 'lb', label));
    p.appendChild(document.createTextNode(' ' + text));
    p.classList.toggle('soon', live || start.getTime() - now < 24 * 3600000);
    p.hidden = false;
  }

  // ── Full-screen notice: full maintenance, or sent here from a service ──
  var redirectedFrom = new URLSearchParams(location.search).get('service');
  var overlay = $('maintOverlay');
  var card = overlay.querySelector('.fix-card');
  var bot = $('maintBot');
  var dismissedFor = null;
  var overlayEnd = NaN;
  var returnFocus = null;
  var turboTimer = null;

  function showOverlay() {
    if (!overlay.hidden) return;
    returnFocus = document.activeElement;
    overlay.hidden = false;
    $('maintClose').focus();
  }
  function hideOverlay() {
    if (overlay.hidden) return;
    overlay.hidden = true;
    if (returnFocus && returnFocus.focus) returnFocus.focus();
  }
  function dismiss() { dismissedFor = state.maint && state.maint.activatedAt; hideOverlay(); }
  $('maintClose').addEventListener('click', dismiss);
  overlay.addEventListener('click', function (e) { if (e.target === overlay) dismiss(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !overlay.hidden) dismiss(); });
  // Tap the robot: it works faster for a few seconds.
  bot.addEventListener('click', function () {
    card.classList.add('turbo');
    clearTimeout(turboTimer);
    turboTimer = setTimeout(function () { card.classList.remove('turbo'); }, 3000);
  });

  function updateOverlay() {
    var m = state.maint;
    if (!m || !m.enabled) { hideOverlay(); return; }
    var affected = m.affectedServices || [];
    var svcTimes = m.services || {};
    var full = m.targetServices !== 'partial';
    var fromAffected = redirectedFrom && (full || affected.map(canon).indexOf(canon(redirectedFrom)) !== -1 || svcTimes[redirectedFrom]);
    if (!full && !fromAffected) { hideOverlay(); return; }
    if (dismissedFor && dismissedFor === m.activatedAt) return;
    var svc = fromAffected ? byKey(redirectedFrom) : null;
    setText($('maintTitle'), svc ? svc.name + ' is on the workbench' : (m.scheduled ? 'Scheduled tinkering' : 'The rack is on the workbench'));
    setText($('maintMsg'), m.message || 'A robot is fixing things. It will all be back shortly.');
    var until = svc && svcTimes[redirectedFrom] ? svcTimes[redirectedFrom] : m.estimatedRestore;
    overlayEnd = until ? Date.parse(until) : NaN;
    paintOverlayCountdown();
    showOverlay();
  }

  var lastFlip = '';
  function paintOverlayCountdown() {
    var c = $('maintCountdown'), cap = $('maintCap');
    if (overlay.hidden) return;
    var left = overlayEnd - Date.now();
    var over = !isNaN(overlayEnd) && left <= 0;
    card.classList.toggle('over', over);
    var digits;
    if (isNaN(overlayEnd)) digits = null;
    else {
      var t = Math.max(0, left);
      digits = [Math.floor(t / 3600000), Math.floor((t % 3600000) / 60000), Math.floor((t % 60000) / 1000)].map(pad);
    }
    var key = digits ? digits.join(':') : '';
    if (key !== lastFlip) {
      lastFlip = key;
      c.textContent = '';
      c.hidden = !digits;
      if (digits) digits.forEach(function (d, i) {
        if (i) c.appendChild(el('i', null, ':'));
        c.appendChild(el('span', null, d));
      });
    }
    setText(cap, isNaN(overlayEnd) ? 'back soon' : over
      ? 'running a little over (was due ' + istTime(new Date(overlayEnd)) + ' IST) · the robot is sweating'
      : 'back about ' + istTime(new Date(overlayEnd)) + ' IST');
  }

  // ── Fetchers ───────────────────────────────────────────────
  function getJSON(url, ms) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, ms || 10000) : null;
    return fetch(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined }).then(function (r) {
      if (timer) clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }, function (e) { if (timer) clearTimeout(timer); throw e; });
  }

  function loadMetrics() {
    // The status service checks everything before it answers: 15 s when nothing at home does.
    return getJSON(METRICS_URL, 20000).then(function (d) {
      var next = {}, lat = {}, sum = 0, n = 0;
      (d.services || []).forEach(function (s) {
        // 'unknown' (the inside feed is stale) is no reading, not down.
        if (!s || !s.name || s.status === 'unknown') return;
        next[s.name] = s.status === 'online' || s.status === 'maintenance' ? s.status : 'offline';
        if (typeof s.latency === 'number') {
          lat[s.name] = s.latency;
          // The sparkline is the internet round-trip; inside checks are LAN-fast.
          if (s.status === 'online' && s.source !== 'inside') { sum += s.latency; n++; }
        }
      });
      state.metrics = next;
      state.latency = lat;
      if (n) recordRtt(Math.round(sum / n));
      state.metricsOk = true;
      state.metricsAt = Date.now();
      $('apiNotice').hidden = true;
      setText($('checkedAt'), 'lights checked ' + istTime(new Date(d.timestamp || Date.now())) + ' IST');
    }).catch(function () {
      state.metricsOk = false;
      // The last known lights stay for ten minutes; after that they say nothing about now.
      if (Date.now() - state.metricsAt > 600000) { state.metrics = {}; state.latency = {}; }
      $('apiNotice').hidden = false;
    }).then(paint);
  }

  function loadUptime() {
    return getJSON(UPTIME_URL, 12000).then(function (d) {
      var map = {}, sum = 0, n = 0;
      (d.services || []).forEach(function (s) {
        if (typeof s.uptimePct === 'number' && isFinite(s.uptimePct)) {
          map[s.name] = s.uptimePct;
          if (SERVICES.some(function (x) { return x.probe === s.name; })) { sum += s.uptimePct; n++; }
        }
      });
      state.uptime = map;
      if (n) {
        setText($('statUptime'), pctText(sum / n) + '%');
        var since = d.trackingStartedAt ? new Date(d.trackingStartedAt) : null;
        setText($('statUptimeLabel'), since && !isNaN(since) ? 'since ' + ist(since, { day: 'numeric', month: 'short' }) : 'uptime');
      } else {
        setText($('statUptime'), '—');
        setText($('statUptimeLabel'), 'uptime (just started counting)');
      }
    }).catch(function () {}).then(paint);
  }

  function loadMaint() {
    return getJSON(MAINT_URL, 8000).then(function (d) {
      state.maint = d;
      updateOverlay();
    }).catch(function () {}).then(paint);
  }

  // ── Start ──────────────────────────────────────────────────
  renderRack();
  boot3d();  // deferred script: the DOM is ready, and starting now shortens the wait
  paint();
  loadMaint();
  loadMetrics();
  loadUptime();
  setInterval(function () { if (!document.hidden) loadMaint(); }, 30000);
  setInterval(function () { if (!document.hidden) loadMetrics(); }, 60000);
  setInterval(function () { if (!document.hidden) loadUptime(); }, 300000);
  // Countdowns tick every second without refetching.
  setInterval(function () { if (!document.hidden && Object.keys(maintenanceMap()).length) paint(); }, 1000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { loadMaint(); loadMetrics(); } });
  window.addEventListener('resize', paint);
})();
