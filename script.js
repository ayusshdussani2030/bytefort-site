/* bytefort.xyz, "the rack" (second rebuild, 2026-12-13).
   One file: the service catalogue, live status (api.bytefort.xyz/metrics),
   uptime (api.bytefort.xyz/uptime) and maintenance (/api/bf/maintenance/status).
   Everything is built with DOM methods (no innerHTML of remote data). */
(function () {
  'use strict';

  // key = the subdomain, and the key maintenance uses (affectedServices).
  // probe = the service's name in the status API; null = not probed (LAN only).
  // access: public (open), signin (Authentik in front), lan (home LAN / NetBird only).
  var SERVICES = [
    { key: 'auth', name: 'Authentik', cat: 'access', access: 'public', probe: 'Authentik', desc: 'Single sign-on and passkeys for every service here.' },
    { key: 'vault', name: 'Vaultwarden', cat: 'access', access: 'public', probe: 'Vaultwarden', desc: 'Family password manager, with a cloud standby that takes over if home goes down.' },
    { key: 'netbird', name: 'NetBird', cat: 'access', access: 'public', probe: 'Netbird', desc: 'WireGuard mesh VPN: the way into the LAN-only services from anywhere.' },

    { key: 'jellyfin', name: 'Jellyfin', cat: 'media', access: 'public', probe: 'Jellyfin', desc: 'Movies and TV, streamed privately with hardware transcoding.' },
    { key: 'seerr', name: 'Jellyseerr', cat: 'media', access: 'public', probe: 'Jellyseerr', desc: 'Request a movie or show; it is found and added to Jellyfin.' },
    { key: 'ripper', name: 'Ripper', cat: 'media', access: 'signin', probe: 'Ripper', desc: 'Download video and audio from the web into the library.' },
    { key: 'sonarr', name: 'Sonarr', cat: 'media', access: 'lan', probe: null, desc: 'TV series automation.' },
    { key: 'radarr', name: 'Radarr', cat: 'media', access: 'lan', probe: null, desc: 'Movie automation.' },
    { key: 'prowlarr', name: 'Prowlarr', cat: 'media', access: 'lan', probe: null, desc: 'Indexer manager for Sonarr and Radarr.' },
    { key: 'bazarr', name: 'Bazarr', cat: 'media', access: 'lan', probe: null, desc: 'Subtitles, synced automatically to each release.' },
    { key: 'qbit', name: 'qBittorrent', cat: 'media', access: 'lan', probe: null, desc: 'Downloads, on an isolated VM.' },

    { key: 'homeassistant', name: 'Home Assistant', cat: 'home', access: 'public', probe: 'Home Assistant', desc: 'Lights, speakers, climate and automations, with single sign-on.' },
    { key: 'frigate', name: 'Frigate', cat: 'home', access: 'signin', probe: 'Frigate', desc: 'Camera recorder with GPU object detection on 8 cameras.' },

    { key: 'monitoring', name: 'Checkmk', cat: 'ops', access: 'signin', probe: 'Checkmk', desc: 'Monitors every host, switch, disk and service; alerts feed the self-healer.' },
    { key: 'wazuh', name: 'Wazuh', cat: 'ops', access: 'signin', probe: 'Wazuh', desc: 'Security monitoring (SIEM) with an agent on every machine.' },
    { key: 'portainer', name: 'Portainer', cat: 'ops', access: 'signin', probe: 'Portainer', desc: 'Containers across all the VMs.' },
    { key: 'netbox', name: 'NetBox', cat: 'ops', access: 'signin', probe: 'NetBox', desc: 'Source of truth for devices, addresses and cabling.' },
    { key: 'pdm', name: 'Proxmox Datacenter Manager', cat: 'ops', access: 'lan', probe: null, desc: 'One view of both Proxmox hosts.' },
    { key: 'fleet', name: 'Fleet', cat: 'ops', access: 'lan', probe: null, desc: 'Device management and inventory for the family computers.' },

    { key: 'speedtest', name: 'Speed Test', cat: 'network', access: 'signin', probe: 'Speed Test', desc: 'Measure your connection to the homelab.' },
    { key: 'pihole', name: 'Pi-hole', cat: 'network', access: 'lan', probe: null, desc: 'Network-wide ad blocking, in a high-availability pair.' },
    { key: 'unifi', name: 'UniFi', cat: 'network', access: 'lan', probe: null, desc: 'Wi-Fi access points.' },

    { key: 'n8n', name: 'n8n', cat: 'dev', access: 'signin', probe: 'n8n', desc: 'Workflow automation: daily digests, alerts and audits.' },
    { key: 'code', name: 'code-server', cat: 'dev', access: 'signin', probe: 'code-server', desc: 'VS Code in the browser.' },
    { key: 'gitlab', name: 'GitLab', cat: 'dev', access: 'lan', probe: null, desc: 'Backup mirror of every GitHub repository.' }
  ];

  var CATS = [
    { id: 'access', label: 'Access & security' },
    { id: 'media', label: 'Media' },
    { id: 'home', label: 'Home' },
    { id: 'ops', label: 'Monitoring & operations' },
    { id: 'network', label: 'Network' },
    { id: 'dev', label: 'Automation & development' }
  ];

  var PLATFORM = [
    ['Proxmox VE cluster', 'Two hypervisors plus a quorum vote on TrueNAS. Guests live-migrate between hosts.'],
    ['Kubernetes (k3s)', 'Three-node HA cluster for the self-healer, CI runners, HA Pi-hole and scheduled jobs.'],
    ['Self-healing agent', 'Reads every alert, fixes what it can, opens and verifies repair PRs, and reverts fixes that do not hold.'],
    ['HashiCorp Vault', 'Every secret and every SSH login is a short-lived Vault certificate.'],
    ['Envoy + CrowdSec', 'The single front door, behind Cloudflare. Bad actors are banned at the Cloudflare edge.'],
    ['OPNsense, dual WAN', 'Firewall and router. A dead ISP fails over by itself, DNS included.'],
    ['TrueNAS', 'ZFS storage for VM disks, backups (restic, nightly) and the central Postgres.'],
    ['Infrastructure as code', 'Terraform and GitHub Actions: every change is a pull request, checked, then deployed.'],
    ['Off-site watchdog', 'A tiny AWS function notices if home goes dark and starts the failover.']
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
  function istTime(d) { return ist(d, { hour: '2-digit', minute: '2-digit', hour12: false }); }
  function istDay(d) { return ist(d, { weekday: 'short', day: 'numeric', month: 'short' }); }
  function fmtLeft(ms) {
    var t = Math.max(0, Math.round(ms / 1000));
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    if (h) return h + 'h ' + pad(m) + 'm';
    if (m) return m + 'm ' + pad(s) + 's';
    return s + 's';
  }
  // The homelab's maintenance tooling names services by their Envoy vhost; two differ from the subdomain.
  var ALIAS = { qbittorrent: 'qbit', 'code-server': 'code' };
  function canon(k) { return has(ALIAS, k) ? ALIAS[k] : k; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function byKey(key) { for (var i = 0; i < SERVICES.length; i++) if (SERVICES[i].key === key) return SERVICES[i]; return null; }
  function nameOf(key) { var s = byKey(key); return s ? s.name : key; }
  function pctText(p) { return p >= 99.995 ? '100' : p.toFixed(p >= 99 ? 2 : 1); }

  var state = {
    metrics: {},          // probe name -> 'online' | 'offline' | 'maintenance'
    metricsOk: null,      // null = not yet, true/false = last fetch
    uptime: {},           // probe name -> pct
    maint: null,          // last /maintenance/status
    filter: 'all'
  };
  var units = {};         // key -> { root, led, state, sub, note }

  // ── Build the rack once ────────────────────────────────────
  function renderRack() {
    setText($('statServices'), String(SERVICES.length));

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
      list.forEach(function (s) { box.appendChild(renderUnit(s)); });
      shelf.appendChild(box);
      shelves.appendChild(shelf);
    });

    var guts = $('platformGrid');
    PLATFORM.forEach(function (p) {
      var li = el('li');
      li.appendChild(el('h3', null, p[0]));
      li.appendChild(el('p', null, p[1]));
      guts.appendChild(li);
    });
  }

  function renderUnit(s) {
    var host = s.key + '.bytefort.xyz';
    var a = el('a', 'unit');
    a.href = 'https://' + host + '/';
    a.rel = 'noopener';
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
    var word = el('span', null, s.probe ? 'checking' : 'home only');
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
    var known = 0, online = 0, offline = 0, inMaint = 0;

    SERVICES.forEach(function (s) {
      var u = units[s.key];
      var kind, word;
      var v = s.probe ? state.metrics[s.probe] : null;
      if (has(maint, s.key)) { kind = 'wait'; word = 'maintenance'; inMaint++; }
      else if (s.probe) {
        if (v === 'online') { kind = 'on'; word = 'online'; }
        else if (v === 'offline') { kind = 'down'; word = 'down'; }
        else { kind = ''; word = 'checking'; }
      } else { kind = 'home'; word = 'home only'; }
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
      setText(u.sub, typeof pct === 'number' ? pctText(pct) + '% up' : (s.probe ? '' : 'LAN / NetBird'));
    });

    // Only services the status API reports count; a probe not reported yet is not "down".
    setText($('statOnline'), known ? online + '/' + known : '—');

    var m = state.maint, text, kind2;
    var fullMaint = m && m.enabled && m.targetServices !== 'partial';
    var narrow = window.innerWidth < 520;
    if (fullMaint || (m && m.enabled && m.scheduled)) { text = 'maintenance'; kind2 = 'wait'; }
    else if (state.metricsOk === null && !Object.keys(state.metrics).length) { text = 'warming up'; kind2 = ''; }
    else if (offline > 0) { text = offline + ' down'; kind2 = 'down'; }
    else if (inMaint > 0) { text = narrow ? inMaint + ' in maint.' : 'all good · ' + inMaint + ' in maintenance'; kind2 = 'wait'; }
    else { text = narrow ? 'all good' : 'all lights green'; kind2 = 'on'; }
    setClass($('lampLed'), 'led' + (kind2 ? ' ' + kind2 : ''));
    setText($('lampText'), text);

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
      text = istDay(start) + ', ' + istTime(start) + '–' + istTime(end) + ' IST' + (sch.summary ? ' · ' + sch.summary : '');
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
    return getJSON(METRICS_URL, 12000).then(function (d) {
      var next = {};
      (d.services || []).forEach(function (s) {
        if (s && s.name) next[s.name] = s.status === 'online' || s.status === 'maintenance' ? s.status : 'offline';
      });
      state.metrics = next;
      state.metricsOk = true;
      $('apiNotice').hidden = true;
      setText($('checkedAt'), 'lights checked ' + istTime(new Date(d.timestamp || Date.now())) + ' IST');
    }).catch(function () {
      state.metricsOk = false;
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
        setText($('statUptimeLabel'), since && !isNaN(since) ? 'uptime since ' + ist(since, { day: 'numeric', month: 'short' }) : 'uptime');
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
