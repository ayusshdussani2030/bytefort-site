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
    vault: 'Vaultwarden', homeassistant: 'Home Assistant'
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
  var remaining = 0;
  var timer = null;
  var returnFocus = null;

  function pad(n) { return String(n).padStart(2, '0'); }

  function renderCountdown() {
    if (!countdownEl) return;
    if (remaining <= 0) { countdownEl.textContent = ''; return; }
    var h = Math.floor(remaining / 3600000);
    var m = Math.floor((remaining % 3600000) / 60000);
    var s = Math.floor((remaining % 60000) / 1000);
    countdownEl.textContent = pad(h) + ':' + pad(m) + ':' + pad(s);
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

  // The weekly window, as the homelab publishes it (data.schedule):
  // { nextStart, nextEnd (ISO), summary }.
  function renderSchedule(data) {
    if (!scheduleEl) return;
    var sch = data && data.schedule;
    var live = !!(data && data.enabled && data.scheduled);
    var svcOnly = !!(data && data.enabled && !data.scheduled && data.targetServices === 'partial' && data.message);
    var start = sch && sch.nextStart ? new Date(sch.nextStart) : null;
    var end = sch && sch.nextEnd ? new Date(sch.nextEnd) : null;
    if (svcOnly) {
      scheduleEl.textContent = '';
      var sl = document.createElement('span');
      sl.className = 'ms-label';
      sl.textContent = 'Maintenance';
      scheduleEl.appendChild(sl);
      scheduleEl.appendChild(document.createTextNode(': ' + data.message));
      scheduleEl.classList.add('live');
      scheduleEl.classList.remove('soon');
      scheduleEl.hidden = false;
      return;
    }
    if (!live && (!start || isNaN(start) || !end || isNaN(end))) { scheduleEl.hidden = true; return; }
    var text, label;
    if (live) {
      label = 'Scheduled maintenance in progress';
      text = (end && !isNaN(end) ? ' until ' + istTime(end) + ' IST' : '') +
        '. Services restart one at a time and are back within a few minutes each.';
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

        remaining = data.timeRemaining > 0 ? data.timeRemaining : 0;
        renderCountdown();
        stopTimer();
        if (remaining > 0) {
          timer = setInterval(function () {
            remaining = Math.max(0, remaining - 1000);
            renderCountdown();
            if (remaining <= 0) stopTimer();
          }, 1000);
        }
        show();
      })
      .catch(function () {});
  }

  check();
  // Re-check every 30s so the notice appears or clears without a reload.
  setInterval(function () { if (!document.hidden) check(); }, 30000);
})();
