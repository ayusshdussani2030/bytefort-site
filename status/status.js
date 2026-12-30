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
  var state = { history: null, maint: null, notes: [], zoom: 'days', back: 0, failed: false, okAt: 0, skew: 0 };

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
        many: uniq.length > 1, title: uniq.length > 3 ? uniq.length + ' services' : uniq.join(', '),
        short: (i.kind === 'maintenance' ? 'Maintenance: ' : 'Outage: ') + (uniq.length > 3 ? uniq.length + ' services' : uniq.join(', ')),
        start: Date.parse(i.start), end: i.end ? Date.parse(i.end) : null,
        probes: (i.services || []).map(function (e) { return e.name; }),
        parts: (i.services || []).map(function (e) { return { name: nameOfProbe(e.name), start: Date.parse(e.start), end: e.end ? Date.parse(e.end) : null }; })
      });
    });
    (state.notes || []).forEach(function (n) {
      if (!n || !n.title) return;
      var probes = (n.services || []).map(function (k) { var s = byKey(k); return s && s.probe; }).filter(Boolean);
      list.push({
        kind: 'note', auto: false, status: n.status || 'note', title: n.title, short: n.title, body: n.body || '',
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
    var title = $('bannerTitle'), up = null, old = stale();
    title.textContent = '';
    if (!state.history && state.failed) title.textContent = 'No signal from the probes.';
    else if (full) title.append('The rack is on the ', el('span', 'hl', 'workbench.'));
    else if (old) title.append('No fresh ', el('span', 'hl', 'reading.'));
    else if (down.length) {
      title.append(down.length === 1 ? down[0] + ' is ' : down.length + ' services are ', el('span', 'hl', 'down.'));
      up = known - down.length - maint.length;
    } else if (maint.length) { title.append('All good, ', el('span', 'hl', maint.length + ' in maintenance.')); up = known - maint.length; }
    else if (known) { title.append('All systems ', el('span', 'hl', 'go.')); up = known; }
    else title.textContent = 'Reading the lights…';
    setText($('plateNow'), up === null ? '–' : String(up));
    setText($('plateOf'), up === null ? (state.history || state.failed ? 'nobody knows how they are doing right now' : '') : 'of ' + known + ' services are up');
    var keys = dayList(), good = 0, dn = 0;
    probed.forEach(function (s) { var t = sumRows(rowsFor(s.probe, keys)); good += t.up; dn += t.down; });
    var h = state.history;
    setText($('plateUptime'), good + dn > 0 ? 'Up ' + pctText(good / (good + dn) * 100) + '% of the time' + (h && h.firstDay ? ' since ' + fmtDay(h.firstDay) : '') : '');
    setText($('plateChecked'), !h ? '' : old ? 'Last check ' + (old.at ? fmtWhen(old.at) + ' IST' : 'unknown') :
      h.checkedAt ? 'Checked ' + dur(Date.now() + state.skew - Date.parse(h.checkedAt)) + ' ago' : 'Read ' + fmtTime(Date.parse(h.generatedAt)) + ' IST');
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

  // The wall shows as many days as fit in width; the arrows step back through the rest.
  var bucketCache = [], drawnAt = 0;
  function perPage() { var w = $('groups').clientWidth; return w > 900 ? 60 : w > 560 ? 45 : w > 400 ? 30 : 24; }
  function shortDay(b) { return state.zoom === 'months' ? b.label : ist(b.from + 3600000, { day: 'numeric', month: 'short' }); }
  function renderGroups() {
    var box = $('groups'), first = !box.firstChild && !!state.history, all = dayList(), whole = buckets(), n = perPage();
    var focus = document.activeElement && document.activeElement.classList.contains('bar-d') ? [document.activeElement.parentNode.dataset.probe, document.activeElement.dataset.i] : null;
    drawnAt = n;
    state.back = Math.max(0, Math.min(state.back, Math.floor((whole.length - 1) / n)));
    var end = whole.length - state.back * n;
    bucketCache = whole.slice(Math.max(0, end - n), end);
    $('older').disabled = end - n <= 0;
    $('newer').disabled = !state.back;
    $('older').hidden = $('newer').hidden = whole.length <= n;
    setText($('axisFrom'), bucketCache.length ? shortDay(bucketCache[0]) : '');
    setText($('axisTo'), state.back ? shortDay(bucketCache[bucketCache.length - 1]) : state.zoom === 'months' ? 'this month' : 'today');
    box.textContent = '';
    box.classList.toggle('lights', first);
    // A young record keeps its lights small: empty places on the left.
    var cols = Math.max(bucketCache.length, state.zoom === 'months' ? 6 : 14), empty = cols - bucketCache.length;
    C.CATS.forEach(function (cat) {
      var list = C.SERVICES.filter(function (s) { return s.cat === cat.id && s.probe; });
      if (!list.length) return;
      box.appendChild(el('h3', 'cat', cat.label));
      list.forEach(function (s) {
        var v = liveState(s), kind = { online: 'on', offline: 'down', maintenance: 'wait' }[v] || '';
        var row = el('div', 'row' + (kind === 'down' ? ' is-down' : kind === 'wait' ? ' is-wait' : ''));
        var led = el('span', 'bd-led' + (kind ? ' ' + kind : ''));
        led.setAttribute('role', 'img');
        led.setAttribute('aria-label', { on: 'up', down: 'down', wait: 'in maintenance' }[kind] || 'no reading');
        var t = sumRows(rowsFor(s.probe, all));
        var bars = el('div', 'bars');
        bars.style.setProperty('--n', cols);
        bars.dataset.probe = s.probe;
        bars.setAttribute('role', 'list');
        bars.setAttribute('aria-label', s.name + ', uptime per ' + (state.zoom === 'months' ? 'month' : 'day'));
        bucketCache.forEach(function (b, i) {
          var t2 = sumRows(rowsFor(s.probe, b.keys));
          var d = el('span', 'bar-d ' + grade(t2) + (t2.src ? ' bf' : ''));
          d.dataset.i = i;
          d.style.setProperty('--c', i);
          if (!i && empty > 0) d.style.gridColumnStart = empty + 1;
          d.tabIndex = i === bucketCache.length - 1 ? 0 : -1;       // one stop per row; the arrow keys walk along it
          d.setAttribute('role', 'listitem');
          d.setAttribute('aria-label', b.label + ': ' + (t2.up + t2.down > 0 ? pctText(t2.up / (t2.up + t2.down) * 100) + '% up' : t2.maint ? 'maintenance only' : 'no data'));
          bars.appendChild(d);
        });
        row.append(led, el('b', null, s.name), bars, el('span', 'pct', t.up + t.down > 0 ? pctText(t.up / (t.up + t.down) * 100) + '%' : '–'));
        box.appendChild(row);
        if (focus && focus[0] === s.probe && bars.children[focus[1]]) bars.children[focus[1]].focus({ preventScroll: true });
      });
    });
  }
  function step(by) { state.back += by; hideTip(); renderGroups(); }
  $('older').addEventListener('click', function () { step(1); });
  $('newer').addEventListener('click', function () { step(-1); });
  $('groups').addEventListener('keydown', function (e) {
    var d = e.target, to = e.key === 'ArrowLeft' ? d.previousElementSibling : e.key === 'ArrowRight' ? d.nextElementSibling : null;
    if (to && d.classList.contains('bar-d')) { e.preventDefault(); to.focus(); }
  });
  window.addEventListener('resize', function () { if (state.history && perPage() !== drawnAt) renderGroups(); });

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
      tip.appendChild(el('div', 'tl', t.src ? 'from the older monitoring' : lanSvc && lanSvc.access === 'lan' ? 'checked from inside the house' : 'checked from the internet'));
    }
    var inc = incidentsOn(probe, b.from, b.to);
    if (inc.length) {
      var ul = el('ul');
      inc.slice(0, 5).forEach(function (i) { ul.appendChild(el('li', null, i.short + ' · ' + fmtWhen(i.start))); });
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
    var month = null, shown = showAll ? list : list.slice(0, 8);
    var now = Date.now();
    shown.forEach(function (i) {
      var mk = dayKey(i.start).slice(0, 7);
      if (mk !== month) { month = mk; box.appendChild(el('h3', 'month', fmtMonth(mk))); }
      var open = !i.end && i.kind !== 'note';
      var row = el('article', 'inc ' + i.kind + (open ? ' open' : ''));
      row.append(el('i', 'dot'), el('div', 'inc-title', i.title + (i.kind === 'maintenance' ? ', planned maintenance' : i.kind === 'outage' ? (open ? (i.many ? ' are down' : ' is down') : ' went down') : '')),
        el('span', 'inc-for', open ? 'for ' + dur(now - i.start) + ' so far' : i.end ? 'for ' + dur(i.end - i.start) : ''));
      var meta = [fmtWhen(i.start) + ' IST'];
      if (i.kind === 'note') meta.push(i.status || 'note');
      if (i.parts && i.parts.length > 1) {
        meta.push(i.parts.slice(0, 6).map(function (p) { return p.name + ' ' + (p.end ? dur(p.end - p.start) : 'still down'); }).join(', ') +
          (i.parts.length > 6 ? ' and ' + (i.parts.length - 6) + ' more' : ''));
      }
      if (i.names && i.names.length) meta.push('affects ' + i.names.join(', '));
      row.appendChild(el('div', 'inc-meta bd-meta', meta.join(' · ')));
      if (i.body) row.appendChild(el('p', 'inc-body', i.body));
      box.appendChild(row);
    });
    if (!showAll && list.length > shown.length) {
      var more = el('button', 'bd-btn', 'Show all ' + list.length);
      more.type = 'button';
      more.addEventListener('click', function () { showAll = true; renderIncidents(); });
      box.appendChild(more);
    }
  }

  // ── Zoom ─────────────────────────────────────────────────────
  document.querySelectorAll('[data-zoom]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.zoom = b.dataset.zoom; state.back = 0;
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
      setText($('pageFoot'), h ? 'Counted since ' + (h.probesSince ? fmtWhen(Date.parse(h.probesSince)) + ' IST' : '—') +
        (h.backfill ? '. Days before that come from the older monitoring' : '') + '. Days are India time.' : '');
    });
  }
  load();
  setInterval(function () { if (!document.hidden) load(); }, 60000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
})();
