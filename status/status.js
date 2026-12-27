/* bytefort.xyz/status: current state, daily bars for the whole history, incidents.
   Data: api.bytefort.xyz/history (probe days, backfill days, automatic incidents),
   /api/bf/maintenance/status (live and scheduled maintenance), /api/bf/incidents
   (notes the owner writes in /admin). Everything is built with DOM methods. */
(function () {
  'use strict';
  var HISTORY_URL = 'https://api.bytefort.xyz/history';
  var MAINT_URL = '/api/bf/maintenance/status';
  var NOTES_URL = '/api/bf/incidents';
  var IST = 330 * 60000, DAY = 86400000;
  var C = window.BF_CATALOG;
  var ALIAS = { qbittorrent: 'qbit', 'code-server': 'code', navidrome: 'music' };
  var state = { history: null, maint: null, notes: [], zoom: 'days', failed: false, okAt: 0, skew: 0 };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function setText(n, t) { if (n && n.textContent !== t) n.textContent = t; }
  function dayKey(ms) { return new Date(ms + IST).toISOString().slice(0, 10); }
  function dayMs(key) { return Date.parse(key + 'T00:00:00Z') - IST; }
  function ist(d, o) { return new Date(d).toLocaleString('en-GB', Object.assign({ timeZone: 'Asia/Kolkata' }, o)); }
  function fmtDay(key) { return ist(dayMs(key) + 3600000, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }); }
  function fmtMonth(key) { return ist(dayMs(key + '-01') + 3600000, { month: 'long', year: 'numeric' }); }
  // 12-hour clock on every page (owner, 2026-12-24): 9:30 PM
  function fmtTime(ms) { return new Date(ms).toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s/g, ' '); }
  function fmtWhen(ms) { return ist(ms, { day: 'numeric', month: 'short' }) + ', ' + fmtTime(ms); }
  function dur(ms) {
    if (!(ms > 0)) return '0 min';
    var m = Math.round(ms / 60000);
    if (m < 60) return m + ' min';
    var h = Math.floor(m / 60); m = m % 60;
    if (h < 48) return h + ' h' + (m ? ' ' + m + ' min' : '');
    return Math.floor(h / 24) + ' d ' + (h % 24) + ' h';
  }
  function pctText(p) { return p >= 99.995 ? '100' : p.toFixed(p >= 99 ? 2 : 1); }
  function getJSON(url) {
    var c = new AbortController(), t = setTimeout(function () { c.abort(); }, 12000);
    return fetch(url, { cache: 'no-store', signal: c.signal }).then(function (r) {
      clearTimeout(t); if (!r.ok) throw new Error(String(r.status)); return r.json();
    });
  }
  function byProbe(name) { for (var i = 0; i < C.SERVICES.length; i++) if (C.SERVICES[i].probe === name) return C.SERVICES[i]; return null; }
  function byKey(k) { k = ALIAS[k] || k; for (var i = 0; i < C.SERVICES.length; i++) if (C.SERVICES[i].key === k) return C.SERVICES[i]; return null; }
  function nameOfProbe(p) { var s = byProbe(p); return s ? s.name : p; }
  function nameOfKey(k) { var s = byKey(k); return s ? s.name : k; }

  // ── Age of the record ────────────────────────────────────────
  // stale:start (tested by maintenance-worker/pages.test.mjs)
  // The status worker checks every 5 minutes and writes the record down at least once an hour
  // (checkedAt). An older record, or no answer for ten minutes (okAt = the last one), says
  // nothing about now. Returns null while the record is good, else {at: last sign of life}.
  function staleRecord(h, failed, okAt, now, skew) {
    if (!h) return null;
    if (failed && now - okAt > 600000) return { at: okAt };
    var at = Date.parse(h.checkedAt);
    if (h.stale || (at && now + skew - at > (h.staleAfterMs || 5400000))) return { at: at || null };
    return null;
  }
  // stale:end
  function stale() { return staleRecord(state.history, state.failed, state.okAt, Date.now(), state.skew); }

  // ── Current state ────────────────────────────────────────────
  function maintKeys() {
    var m = state.maint, out = {};
    if (!m || !m.enabled) return out;
    if (m.targetServices !== 'partial') { C.SERVICES.forEach(function (s) { out[s.key] = true; }); return out; }
    (m.affectedServices || []).concat(Object.keys(m.services || {})).forEach(function (k) { var s = byKey(k); if (s) out[s.key] = true; });
    return out;
  }
  function liveState(s) {
    var mk = maintKeys();
    if (mk[s.key]) return 'maintenance';
    if (!s.probe) return 'lan';
    if (stale()) return 'unknown';
    var h = state.history, v = null;
    (h && h.services || []).forEach(function (x) { if (x.name === s.probe) v = x.status; });
    return v || 'unknown';
  }

  // ── Day maths ────────────────────────────────────────────────
  function rowsFor(probe, keys) {
    var days = (state.history && state.history.days) || {};
    return keys.map(function (k) { var d = days[k]; return d && d[probe] ? d[probe] : null; });
  }
  function dayList() {
    var h = state.history, first = h && h.firstDay ? h.firstDay : dayKey(Date.now());
    var out = [], t = dayMs(first), end = dayMs(dayKey(Date.now()));
    for (; t <= end; t += DAY) out.push(dayKey(t + 3600000));
    return out;
  }
  function sumRows(rows) {
    var s = [0, 0, 0], src = null;
    rows.forEach(function (r) { if (!r) return; s[0] += r[0]; s[1] += r[1]; s[2] += r[2]; if (r[3]) src = r[3]; });
    return { up: s[0], down: s[1], maint: s[2], src: src, any: rows.some(Boolean) };
  }
  function grade(t) {
    if (!t.any || t.up + t.down + t.maint <= 0) return '';
    if (t.up + t.down <= 0) return 'cm';
    var p = t.up / (t.up + t.down) * 100;
    return p >= 99.95 ? 'c5' : p >= 99 ? 'c4' : p >= 95 ? 'c3' : p >= 80 ? 'c2' : 'c1';
  }

  // ── Incidents: automatic ones and the owner's notes, one list ──
  function allIncidents() {
    var list = [];
    ((state.history && state.history.incidents) || []).forEach(function (i) {
      var names = (i.services || []).map(function (e) { return nameOfProbe(e.name); });
      var uniq = names.filter(function (n, j) { return names.indexOf(n) === j; });
      list.push({
        kind: i.kind === 'maintenance' ? 'maintenance' : 'outage', auto: true,
        title: (i.kind === 'maintenance' ? 'Maintenance: ' : 'Outage: ') + uniq.join(', '),
        start: Date.parse(i.start), end: i.end ? Date.parse(i.end) : null,
        probes: (i.services || []).map(function (e) { return e.name; }),
        parts: (i.services || []).map(function (e) { return { name: nameOfProbe(e.name), start: Date.parse(e.start), end: e.end ? Date.parse(e.end) : null }; })
      });
    });
    (state.notes || []).forEach(function (n) {
      if (!n || !n.title) return;
      var probes = (n.services || []).map(function (k) { var s = byKey(k); return s && s.probe; }).filter(Boolean);
      list.push({
        kind: 'note', auto: false, status: n.status || 'note', title: n.title, body: n.body || '',
        start: Date.parse(n.start || n.created), end: n.end ? Date.parse(n.end) : null, probes: probes,
        names: (n.services || []).map(nameOfKey)
      });
    });
    return list.filter(function (i) { return isFinite(i.start); }).sort(function (a, b) { return b.start - a.start; });
  }
  function incidentsOn(probe, fromMs, toMs) {
    return allIncidents().filter(function (i) {
      var end = i.end || Date.now();
      return i.start < toMs && end > fromMs && i.probes.indexOf(probe) !== -1;
    });
  }

  // ── Render ───────────────────────────────────────────────────
  function render() {
    renderBanner();
    renderMaint();
    renderGroups();
    renderIncidents();
  }

  function renderBanner() {
    var probed = C.SERVICES.filter(function (s) { return s.probe; });
    var down = [], maint = [], known = 0;
    probed.forEach(function (s) {
      var v = liveState(s);
      if (v === 'offline') down.push(s.name); else if (v === 'maintenance') maint.push(s.name);
      if (v !== 'unknown') known++;
    });
    var m = state.maint, full = m && m.enabled && m.targetServices !== 'partial';
    var title = $('bannerTitle'), led = $('bigLed'), txt, old = stale();
    title.textContent = '';
    if (!state.history && state.failed) { title.textContent = 'No signal from the probes.'; led.className = 'big-led'; txt = 'status service unreachable'; }
    else if (full) { title.append('The rack is on the ', el('span', 'hl', 'workbench.')); led.className = 'big-led wait'; txt = 'maintenance'; }
    else if (old) {
      title.append('No fresh ', el('span', 'hl', 'reading.')); led.className = 'big-led'; txt = 'unknown';
    } else if (down.length) {
      title.append(down.length === 1 ? down[0] + ' is ' : down.length + ' services are ', el('span', 'hl', 'down.'));
      led.className = 'big-led down'; txt = (known - down.length - maint.length) + '/' + known + ' up';
    } else if (maint.length) {
      title.append('All good, ', el('span', 'hl', maint.length + ' in maintenance.'));
      led.className = 'big-led wait'; txt = (known - maint.length) + '/' + known + ' up';
    } else if (known) { title.append('All systems ', el('span', 'hl', 'go.')); led.className = 'big-led on'; txt = known + '/' + known + ' up'; }
    else { title.textContent = 'Reading the lights…'; led.className = 'big-led'; txt = '—'; }
    setText($('plateNow'), txt);
    var keys = dayList(), up = 0, dn = 0;
    probed.forEach(function (s) { var t = sumRows(rowsFor(s.probe, keys)); up += t.up; dn += t.down; });
    setText($('plateUptime'), up + dn > 0 ? 'uptime ' + pctText(up / (up + dn) * 100) + '%' : 'uptime —');
    var h = state.history;
    setText($('plateSince'), h && h.firstDay ? 'since ' + fmtDay(h.firstDay) : '');
    setText($('plateChecked'), !h ? '' : old ? 'last check ' + (old.at ? fmtWhen(old.at) + ' IST' : 'unknown') :
      h.checkedAt ? 'confirmed ' + dur(Date.now() + state.skew - Date.parse(h.checkedAt)) + ' ago' : 'read ' + fmtTime(Date.parse(h.generatedAt)) + ' IST');
    $('apiDown').hidden = !state.failed && !old;
    setText($('apiDown'), old && !state.failed ? 'The regular check has not reported for ' + (old.at ? dur(Date.now() + state.skew - old.at) : 'a while') + ', so how the services are doing now is unknown.' :
      "Can't reach the status service right now. Retrying.");
  }

  function renderMaint() {
    var m = state.maint, now = $('maintNow'), next = $('maintNext');
    now.textContent = ''; next.textContent = '';
    if (m && m.enabled) {
      var head = el('p', 'st');
      head.append(el('span', 'led wait'), m.targetServices === 'partial' ? 'Planned maintenance in progress' : 'The whole rack is in maintenance');
      now.appendChild(head);
      var ul = el('ul');
      var keys = m.targetServices === 'partial' ? (m.affectedServices || []).concat(Object.keys(m.services || {})) : ['all'];
      keys.filter(function (k, i) { return keys.indexOf(k) === i; }).forEach(function (k) {
        var li = el('li');
        var until = (m.services && m.services[k]) || m.estimatedRestore;
        li.append(el('b', null, k === 'all' ? 'Every service' : nameOfKey(k)), el('span', 't', until ? 'back by ' + fmtWhen(Date.parse(until)) + ' IST' : 'back soon'));
        ul.appendChild(li);
      });
      now.appendChild(ul);
      now.hidden = false;
    } else now.hidden = true;
    var sch = m && m.schedule;
    if (sch && sch.nextStart && Date.parse(sch.nextEnd || sch.nextStart) > Date.now()) {
      next.append(el('span', 'lb', 'Next scheduled maintenance '),
        fmtWhen(Date.parse(sch.nextStart)) + (sch.nextEnd ? ' – ' + fmtTime(Date.parse(sch.nextEnd)) : '') + ' IST' + (sch.summary ? ' · ' + sch.summary : '') + '. Not counted as downtime.');
      next.hidden = false;
    } else next.hidden = true;
  }

  function buckets() {
    var keys = dayList();
    if (state.zoom === 'days') return keys.map(function (k) { return { label: fmtDay(k), keys: [k], from: dayMs(k), to: dayMs(k) + DAY }; });
    var out = [], cur = null;
    keys.forEach(function (k) {
      var mk = k.slice(0, 7);
      if (!cur || cur.mk !== mk) { cur = { mk: mk, label: fmtMonth(mk), keys: [], from: dayMs(k) }; out.push(cur); }
      cur.keys.push(k); cur.to = dayMs(k) + DAY;
    });
    return out;
  }

  var bucketCache = [];
  function renderGroups() {
    var box = $('groups'), keepScroll = {};
    box.querySelectorAll('.bars').forEach(function (b) { keepScroll[b.dataset.probe] = b.scrollLeft + b.clientWidth >= b.scrollWidth - 4; });
    box.textContent = '';
    bucketCache = buckets();
    var all = dayList();
    C.CATS.forEach(function (cat) {
      var list = C.SERVICES.filter(function (s) { return s.cat === cat.id; });
      if (!list.length) return;
      var g = el('section', 'group');
      var head = el('div', 'group-head');
      head.append(el('b', null, cat.label), el('span', null, list.filter(function (s) { return s.probe; }).length + ' checked · ' + list.length + 'U'));
      g.appendChild(head);
      list.forEach(function (s) {
        var v = liveState(s);
        var kind = v === 'online' ? 'on' : v === 'offline' ? 'down' : v === 'maintenance' ? 'wait' : v === 'lan' ? 'home' : '';
        var c = el('div', 'comp' + (kind === 'on' ? ' is-on' : kind === 'down' ? ' is-down' : kind === 'wait' ? ' is-wait' : '') + (s.probe ? '' : ' lan'));
        var top = el('div', 'comp-top');
        top.append(el('span', 'led' + (kind && kind !== 'home' ? ' ' + kind : kind === 'home' ? ' home' : '')), el('span', 'comp-name', s.name),
          el('span', 'comp-state ' + kind, { on: 'operational', down: 'outage', wait: 'maintenance', home: s.idle || 'home only' }[kind] || (s.access === 'lan' ? 'no reading' : 'unknown')));
        if (s.access === 'lan' && s.probe) top.appendChild(el('span', 'comp-src', 'checked from inside'));
        if (s.probe) {
          var t = sumRows(rowsFor(s.probe, all));
          var pct = el('span', 'comp-pct', t.up + t.down > 0 ? pctText(t.up / (t.up + t.down) * 100) + '%' : '—');
          pct.appendChild(el('small', null, 'uptime'));
          top.appendChild(pct);
        }
        c.appendChild(top);
        if (s.probe) {
          var bars = el('div', 'bars' + (state.zoom === 'months' ? ' months' : ''));
          bars.dataset.probe = s.probe;
          bars.setAttribute('role', 'list');
          bars.setAttribute('aria-label', s.name + ', uptime per ' + (state.zoom === 'months' ? 'month' : 'day'));
          bucketCache.forEach(function (b, i) {
            var t2 = sumRows(rowsFor(s.probe, b.keys));
            var d = el('span', 'bar-d ' + grade(t2) + (t2.src ? ' bf' : ''));
            d.dataset.i = i;
            d.tabIndex = 0;
            d.setAttribute('role', 'listitem');
            d.setAttribute('aria-label', b.label + ': ' + (t2.up + t2.down > 0 ? pctText(t2.up / (t2.up + t2.down) * 100) + '% up' : t2.maint ? 'maintenance only' : 'no data'));
            bars.appendChild(d);
          });
          c.appendChild(bars);
          var foot = el('div', 'bars-foot');
          foot.append(el('span', null, bucketCache.length ? bucketCache[0].label : ''), el('span', null, state.zoom === 'months' ? 'this month' : 'today'));
          c.appendChild(foot);
        } else {
          c.appendChild(el('p', 'comp-note', 'Reachable at home or over NetBird only, so it is not checked from the internet.'));
        }
        g.appendChild(c);
      });
      box.appendChild(g);
    });
    // Newest on the right: start scrolled to the end, unless the reader scrolled back.
    box.querySelectorAll('.bars').forEach(function (b) {
      if (keepScroll[b.dataset.probe] !== false) b.scrollLeft = b.scrollWidth;
    });
  }

  // ── Tooltip ──────────────────────────────────────────────────
  var tip = $('tip');
  function showTip(bar) {
    var probe = bar.parentNode.dataset.probe, b = bucketCache[+bar.dataset.i];
    if (!b) return;
    var t = sumRows(rowsFor(probe, b.keys));
    tip.textContent = '';
    tip.appendChild(el('b', null, nameOfProbe(probe) + ' · ' + b.label));
    if (!t.any) tip.appendChild(el('div', 'tl', 'No data for this ' + (state.zoom === 'months' ? 'month' : 'day') + '.'));
    else {
      var counted = t.up + t.down;
      tip.appendChild(el('div', null, counted > 0 ? pctText(t.up / counted * 100) + '% up' : 'Maintenance only'));
      if (t.down > 0) tip.appendChild(el('div', null, 'down ' + dur(t.down)));
      if (t.maint > 0) tip.appendChild(el('div', null, 'planned maintenance ' + dur(t.maint) + ' (not counted)'));
      var span = t.up + t.down + t.maint, whole = b.to - b.from;
      if (span < whole * 0.97 && b.to <= Date.now()) tip.appendChild(el('div', 'tl', 'measured ' + dur(span) + ' of ' + dur(whole)));
      var lanSvc = byProbe(probe);
      tip.appendChild(el('div', 'tl', t.src ? 'source: ' + t.src + ' history (backfilled)' :
        lanSvc && lanSvc.access === 'lan' ? 'source: checked from inside the homelab' : 'source: internet probes'));
    }
    var inc = incidentsOn(probe, b.from, b.to);
    if (inc.length) {
      var ul = el('ul');
      inc.slice(0, 5).forEach(function (i) { ul.appendChild(el('li', null, i.title + ' · ' + fmtWhen(i.start))); });
      if (inc.length > 5) ul.appendChild(el('li', null, '+' + (inc.length - 5) + ' more'));
      tip.appendChild(ul);
    }
    var r = bar.getBoundingClientRect();
    tip.classList.add('show');
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var x = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    var y = r.top - h - 10; if (y < 70) y = r.bottom + 10;
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  function hideTip() { tip.classList.remove('show'); }
  document.addEventListener('pointerover', function (e) { var b = e.target.closest && e.target.closest('.bar-d'); if (b) showTip(b); });
  document.addEventListener('pointerout', function (e) { if (e.target.closest && e.target.closest('.bar-d')) hideTip(); });
  document.addEventListener('focusin', function (e) { if (e.target.classList && e.target.classList.contains('bar-d')) showTip(e.target); else hideTip(); });
  window.addEventListener('scroll', hideTip, { passive: true });
  document.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('.bar-d'); if (b) showTip(b); else hideTip(); });

  // ── Incident log ─────────────────────────────────────────────
  var showAll = false;
  function renderIncidents() {
    var box = $('incidents'), list = allIncidents();
    box.textContent = '';
    if (!list.length) {
      box.appendChild(el('p', 'empty-inc', state.history ? 'Nothing to report: no outages or maintenance recorded yet.' : 'Reading the log…'));
      return;
    }
    var month = null, shown = showAll ? list : list.slice(0, 40);
    shown.forEach(function (i) {
      var mk = dayKey(i.start).slice(0, 7);
      if (mk !== month) { month = mk; box.appendChild(el('h3', 'month', fmtMonth(mk))); }
      var row = el('article', 'inc');
      var when = el('div', 'inc-when');
      when.append(el('b', null, ist(i.start, { day: 'numeric', month: 'short' })), fmtTime(i.start) + ' IST');
      var main = el('div');
      var title = el('div', 'inc-title');
      title.append(el('span', null, i.title), el('span', 'tag ' + (i.kind === 'note' ? 'note' : i.kind), i.kind === 'note' ? (i.status || 'note') : i.kind));
      if (!i.end && i.kind !== 'note') title.appendChild(el('span', 'tag open', 'ongoing'));
      main.appendChild(title);
      if (i.body) main.appendChild(el('p', 'inc-body', i.body));
      var meta = [];
      if (i.end) meta.push('lasted ' + dur(i.end - i.start) + ', until ' + fmtWhen(i.end) + ' IST');
      else if (i.kind !== 'note') meta.push('ongoing for ' + dur(Date.now() - i.start));
      if (i.parts && i.parts.length > 1) meta.push(i.parts.map(function (p) { return p.name + ' ' + (p.end ? dur(p.end - p.start) : 'ongoing'); }).join(' · '));
      if (i.names && i.names.length) meta.push('affects ' + i.names.join(', '));
      meta.push(i.auto ? 'detected by the probes' : 'note from the owner');
      main.appendChild(el('div', 'inc-meta', meta.join(' · ')));
      row.append(when, main);
      box.appendChild(row);
    });
    if (!showAll && list.length > shown.length) {
      var more = el('button', 'tab', 'Show all ' + list.length);
      more.type = 'button';
      more.style.marginTop = '16px';
      more.addEventListener('click', function () { showAll = true; renderIncidents(); });
      box.appendChild(more);
    }
  }

  // ── Zoom ─────────────────────────────────────────────────────
  document.querySelectorAll('[data-zoom]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.zoom = b.dataset.zoom;
      document.querySelectorAll('[data-zoom]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      renderGroups();
    });
  });

  // ── Load ─────────────────────────────────────────────────────
  function load() {
    return Promise.all([
      getJSON(HISTORY_URL).then(function (d) { state.history = d; state.failed = false; state.okAt = Date.now(); state.skew = Date.parse(d.generatedAt) - Date.now() || 0; }).catch(function () { state.failed = true; }),
      getJSON(MAINT_URL).then(function (d) { state.maint = d; }).catch(function () {}),
      getJSON(NOTES_URL).then(function (d) { state.notes = Array.isArray(d.notes) ? d.notes : []; }).catch(function () {})
    ]).then(function () {
      render();
      var h = state.history;
      setText($('pageFoot'), h ? 'Probe days since ' + (h.probesSince ? fmtWhen(Date.parse(h.probesSince)) + ' IST' : '—') +
        (h.backfill ? '. Older days: ' + h.backfill.source + (h.backfill.note ? ' (' + h.backfill.note + ')' : '') : '') + '. Refreshes every minute.' : '');
    });
  }
  load();
  setInterval(function () { if (!document.hidden) load(); }, 60000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
})();
