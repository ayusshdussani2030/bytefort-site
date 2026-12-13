/* ============================================================
   bytefort.xyz — maintenance notice
   Shows the maintenance dialog when the maintenance worker reports
   maintenance (the admin panel at /admin turns it on), and hides it
   again when maintenance ends.
   ============================================================ */
(function () {
  var SERVICE_NAMES = {
    auth: 'Authentik', jellyfin: 'Jellyfin', seerr: 'Jellyseerr',
    netbird: 'Netbird', ripper: 'Ripper', speedtest: 'Speed Test',
    vault: 'Vaultwarden', homeassistant: 'Home Assistant', n8n: 'n8n',
    portainer: 'Portainer', monitoring: 'Checkmk', netbox: 'NetBox', wazuh: 'Wazuh',
    frigate: 'Frigate', fleet: 'Fleet'
  };
  var redirectedFrom = new URLSearchParams(location.search).get('service');

  var overlay = document.getElementById('maintOverlay');
  var titleEl = document.getElementById('maintTitle');
  var msgEl = document.getElementById('maintMsg');
  var countdownEl = document.getElementById('maintCountdown');
  var closeBtn = document.getElementById('maintClose');
  if (!overlay) return;

  var dismissed = false;   // the visitor pressed OK for this maintenance window
  var lastActivatedAt = null;
  var endAt = NaN;
  var timer = null;
  var returnFocus = null;

  function pad(n) { return String(n).padStart(2, '0'); }

  // Counts down to endAt (the expected return time); past it, says so.
  function renderCountdown() {
    if (!countdownEl) return;
    if (isNaN(endAt)) { countdownEl.textContent = ''; return; }
    var remaining = endAt - Date.now();
    if (remaining <= 0) {
      countdownEl.textContent = 'Running a little over · expected ' + istTime(new Date(endAt)) + ' IST';
      countdownEl.classList.add('over');
      return;
    }
    countdownEl.classList.remove('over');
    var h = Math.floor(remaining / 3600000);
    var m = Math.floor((remaining % 3600000) / 60000);
    var s = Math.floor((remaining % 60000) / 1000);
    countdownEl.textContent = pad(h) + ':' + pad(m) + ':' + pad(s) + ' · back about ' + istTime(new Date(endAt)) + ' IST';
  }

  function stopTimer() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function show() {
    if (!overlay.hidden) return;
    returnFocus = document.activeElement;
    overlay.hidden = false;
    // next frame, so the opacity transition runs
    requestAnimationFrame(function () {
      overlay.classList.add('active');
      if (closeBtn) closeBtn.focus();
    });
  }

  function hide() {
    stopTimer();
    overlay.classList.remove('active');
    overlay.hidden = true;
    if (returnFocus && returnFocus.focus) returnFocus.focus();
    returnFocus = null;
  }

  if (closeBtn) closeBtn.addEventListener('click', function () { dismissed = true; hide(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !overlay.hidden) { dismissed = true; hide(); }
  });

  var scheduleEl = document.getElementById('maintSchedule');
  
  function istTime(d) {
    return d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function istDay(d) {
    return d.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  }

  // "1h 05m", "12m 30s", "45s"
  function fmtLeft(ms) {
    var t = Math.max(0, Math.round(ms / 1000));
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    if (h) return h + 'h ' + pad(m) + 'm';
    if (m) return m + 'm ' + pad(sec) + 's';
    return sec + 's';
  }

  // One "back in ..." phrase for an expected return time. Past the time it
  // says the work is running over instead of counting into negatives.
  function untilPhrase(until) {
    var d = new Date(until);
    if (isNaN(d)) return '';
    var left = d.getTime() - Date.now();
    if (left > 0) return 'back in ' + fmtLeft(left) + ' (about ' + istTime(d) + ' IST)';
    return 'taking a little longer than planned (expected ' + istTime(d) + ' IST), back any minute';
  }

  function svcName(key) { return SERVICE_NAMES[key] || key; }

  // The per-service part of the line: "Jellyfin is down for maintenance, back in
  // 12m 05s (about 14:05 IST)". Uses the per-service times when the worker sends
  // them, else the overall estimatedRestore.
  function serviceText(data) {
    var svcs = data.services && typeof data.services === 'object' ? data.services : {};
    var keys = (data.affectedServices || []).slice();
    Object.keys(svcs).forEach(function (k) { if (keys.indexOf(k) === -1) keys.push(k); });
    if (!keys.length) return data.message || '';
    var parts = keys.map(function (k) {
      var until = svcs[k] || data.estimatedRestore;
      return svcName(k) + ' is down for maintenance' + (until ? ', ' + untilPhrase(until) : '');
    });
    return parts.join('. ') + '.';
  }

  var lastData = null;

  // The weekly window, as the homelab publishes it (data.schedule):
  // { nextStart, nextEnd (ISO), summary }.
  function renderSchedule(data) {
    lastData = data;
    if (!scheduleEl) return;
    var sch = data && data.schedule;
    var live = !!(data && data.enabled && data.scheduled);
    var svcOnly = !!(data && data.enabled && !data.scheduled && data.targetServices === 'partial');
    var start = sch && sch.nextStart ? new Date(sch.nextStart) : null;
    var end = sch && sch.nextEnd ? new Date(sch.nextEnd) : null;
    if (svcOnly) {
      var st = serviceText(data);
      if (!st) { scheduleEl.hidden = true; return; }
      scheduleEl.textContent = '';
      var sl = document.createElement('span');
      sl.className = 'ms-label';
      sl.textContent = 'Maintenance';
      scheduleEl.appendChild(sl);
      scheduleEl.appendChild(document.createTextNode(': ' + st));
      scheduleEl.classList.add('live');
      scheduleEl.classList.remove('soon');
      scheduleEl.hidden = false;
      return;
    }
    if (!live && (!start || isNaN(start) || !end || isNaN(end))) { scheduleEl.hidden = true; return; }
    var text, label;
    if (live) {
      label = 'Scheduled maintenance in progress';
      text = (end && !isNaN(end) ? ', ' + untilPhrase(end).replace(/^back in/, 'done in') : '') +
        '. Services restart one at a time and are back within a few minutes each.';
      var extra = data.services && Object.keys(data.services).length ? ' ' + serviceText(data) : '';
      text += extra;
    } else if (Date.now() >= start.getTime() && Date.now() < end.getTime()) {
      label = 'Scheduled maintenance window';
      text = ' now, until ' + istTime(end) + ' IST.';
    } else {
      label = 'Next scheduled maintenance';
      text = ': ' + istDay(start) + ', ' + istTime(start) + '–' + istTime(end) + ' IST' +
        (sch.summary ? ' · ' + sch.summary : '');
    }
    var soon = !live && start && start.getTime() - Date.now() < 24 * 3600000;
    scheduleEl.textContent = '';
    var l = document.createElement('span');
    l.className = 'ms-label';
    l.textContent = label;
    scheduleEl.appendChild(l);
    scheduleEl.appendChild(document.createTextNode(text));
    scheduleEl.classList.toggle('live', live);
    scheduleEl.classList.toggle('soon', !!soon);
    scheduleEl.hidden = false;
  }

  // Keep the countdown in the line ticking between status checks.
  setInterval(function () {
    if (!document.hidden && lastData && lastData.enabled) renderSchedule(lastData);
  }, 1000);

  function check() {
    fetch('/api/bf/maintenance/status', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        renderSchedule(data);
        if (!data || !data.enabled) {
          dismissed = false;
          lastActivatedAt = null;
          if (!overlay.hidden) hide();
          return;
        }
        // A new maintenance window brings the notice back even if the last one was dismissed.
        if (data.activatedAt !== lastActivatedAt) {
          lastActivatedAt = data.activatedAt;
          dismissed = false;
        }
        // Maintenance on only some services (a single service, or the weekly
        // rolling window) leaves the dashboard usable: the line above the
        // service cards says so, and the cards show which ones. The full-screen
        // notice is for maintenance of everything, or for a visitor sent here
        // from a service that is down.
        var affected = data.affectedServices || [];
        var fromAffected = redirectedFrom && affected.indexOf(redirectedFrom) !== -1;
        if (data.targetServices === 'partial' && !fromAffected) {
          if (!overlay.hidden) hide();
          return;
        }
        if (dismissed) return;

        var name = SERVICE_NAMES[redirectedFrom];
        titleEl.textContent = name ? '⚙️ ' + name + ' is under maintenance'
          : (data.scheduled ? '⚙️ Scheduled maintenance' : '⚙️ Under Maintenance');
        if (data.message) msgEl.textContent = data.message;

        var svcUntil = redirectedFrom && data.services && data.services[redirectedFrom];
        endAt = svcUntil ? new Date(svcUntil).getTime()
          : (data.estimatedRestore ? new Date(data.estimatedRestore).getTime() : NaN);
        renderCountdown();
        stopTimer();
        if (!isNaN(endAt)) timer = setInterval(renderCountdown, 1000);
        show();
      })
      .catch(function () {});
  }

  check();
  // Re-check every 30s so the notice appears or clears without a reload.
  setInterval(function () { if (!document.hidden) check(); }, 30000);
})();
