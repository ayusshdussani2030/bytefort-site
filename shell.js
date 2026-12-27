/* bytefort.xyz shared shell for the inner pages (/status, /deployments):
   the light/dark toggle and the header status lamp. The homepage does the same
   in script.js. Theme choice is localStorage bf_theme, shared by every page. */
(function () {
  'use strict';
  var r = document.documentElement;
  var q = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var b = document.getElementById('themeToggle');
  function dark() { var t = r.dataset.theme; return t ? t === 'dark' : !!(q && q.matches); }
  function label() {
    if (!b) return;
    var n = dark() ? 'light' : 'dark';
    b.setAttribute('aria-label', 'Switch to ' + n + ' mode');
    b.title = 'Switch to ' + n + ' mode';
  }
  if (b) b.addEventListener('click', function () {
    var n = dark() ? 'light' : 'dark';
    r.dataset.theme = n;
    try { localStorage.setItem('bf_theme', n); } catch (e) {}
    label();
  });
  if (q && q.addEventListener) q.addEventListener('change', label);
  label();

  // ── Motion: off entirely under prefers-reduced-motion ──
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var bar = document.querySelector('.bar');
  function onScroll() { if (bar) bar.classList.toggle('scrolled', window.scrollY > 8); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  if (!still) {
    r.classList.add('js-motion');
    // Scroll reveals: each [data-reveal] rises in once.
    var items = document.querySelectorAll('[data-reveal]');
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
      }, { rootMargin: '0px 0px -8% 0px' });
      items.forEach(function (n) { io.observe(n); });
    } else items.forEach(function (n) { n.classList.add('in'); });

    // Inertial wheel scrolling on desktop mice and trackpads only. Keyboard, touch,
    // anchors and scrollbars keep the browser's own scrolling; we resync to them.
    var fine = window.matchMedia && window.matchMedia('(pointer: fine)').matches;
    if (fine) {
      var target = window.scrollY, cur = target, running = false;
      var max = function () { return document.documentElement.scrollHeight - window.innerHeight; };
      var step = function () {
        cur += (target - cur) * 0.11;
        if (Math.abs(target - cur) < 0.6) { cur = target; running = false; }
        window.scrollTo({ top: cur, behavior: 'instant' });
        if (running) requestAnimationFrame(step);
      };
      window.addEventListener('wheel', function (e) {
        if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
        for (var n = e.target; n && n !== document.body; n = n.parentElement) {
          if (n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)) return;
        }
        if (document.querySelector('.fix:not([hidden])')) return;
        e.preventDefault();
        var d = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? window.innerHeight : 1);
        if (!running) cur = target = window.scrollY;
        target = Math.max(0, Math.min(max(), target + d));
        if (!running) { running = true; requestAnimationFrame(step); }
      }, { passive: false });
      window.addEventListener('scroll', function () { if (!running) cur = target = window.scrollY; }, { passive: true });
    }
  }

  // What the header lamp says, on every page (tested by maintenance-worker/pages.test.mjs).
  // answered: null = not asked yet, false = no answer. up, down, maint count services that
  // have a reading. Green needs an answer with at least one: silence is not "all good".
  window.BF_LAMP = function (o) {
    var narrow = window.innerWidth < 520;
    if (o.full) return ['wait', 'maintenance'];
    if (o.answered === null) return ['', 'warming up'];
    if (!o.answered || !(o.up + o.down + o.maint)) return ['', 'no signal'];
    if (o.down) return ['down', o.down + ' down'];
    if (o.maint) return ['wait', narrow ? o.maint + ' in maint.' : 'all good · ' + o.maint + ' in maintenance'];
    return ['on', narrow ? 'all good' : 'all lights green'];
  };

  // Header lamp on the inner pages (the homepage's own script runs its lamp).
  var led = document.getElementById('lampLed'), txt = document.getElementById('lampText');
  if (!led || !txt || !led.closest('a.lamp')) return;
  function get(u, ms) {
    var c = new AbortController(); var t = setTimeout(function () { c.abort(); }, ms);
    return fetch(u, { cache: 'no-store', signal: c.signal }).then(function (x) {
      clearTimeout(t); if (!x.ok) throw new Error(x.status); return x.json();
    });
  }
  function lamp() {
    Promise.all([
      get('https://api.bytefort.xyz/metrics', 20000).catch(function () { return null; }),
      get('/api/bf/maintenance/status', 8000).catch(function () { return null; })
    ]).then(function (res) {
      var met = res[0], m = res[1], up = 0, down = 0, maint = 0;
      (met && met.services || []).forEach(function (s) {
        if (s.status === 'offline') down++; else if (s.status === 'maintenance') maint++; else if (s.status === 'online') up++;
      });
      var say = window.BF_LAMP({ full: !!(m && m.enabled && (m.targetServices !== 'partial' || m.scheduled)), answered: !!met, up: up, down: down, maint: maint });
      led.className = 'led' + (say[0] ? ' ' + say[0] : '');
      if (txt.textContent !== say[1]) txt.textContent = say[1];
    });
  }
  lamp();
  setInterval(function () { if (!document.hidden) lamp(); }, 60000);
})();
