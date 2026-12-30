/* bytefort.xyz opened from the iPhone's home screen: the tab bar, where it goes on
   each screen, and fresh data after the app was in the background. Styling: app.css.
   Loaded in <head> without defer, so the page is laid out right from the first paint.
   In a normal browser tab it only keeps the theme colour in step. There is no service
   worker on purpose: status and deployments must never come from a cache. */
(function () {
  'use strict';
  var r = document.documentElement;

  // The bar around the page follows the light/dark toggle, not only the system setting.
  var COLOR = { light: '#f3efe6', dark: '#191712' };
  function themeColor() {
    document.querySelectorAll('meta[name="theme-color"]').forEach(function (m) {
      m.content = COLOR[r.dataset.theme] || COLOR[/dark/.test(m.media) ? 'dark' : 'light'];
    });
  }
  themeColor();
  new MutationObserver(themeColor).observe(r, { attributes: true, attributeFilter: ['data-theme'] });

  var app = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (!app) return;
  r.classList.add('app');

  // ── Where the tabs go ──
  // Bottom on an upright phone; at the side when the screen is short (sideways, or the
  // iPhone Duo opened) or when the Duo keeps its own controls column there. A big
  // screen (iPad, Mac) keeps the site's normal header links.
  var COLUMN = 70; // px: a wider side inset than any notch, so it is the Duo's column
  function inset(side) { return parseFloat(getComputedStyle(r).getPropertyValue('--sa-' + side)) || 0; }
  function place() {
    var w = window.innerWidth, h = window.innerHeight, left = inset('l'), right = inset('r');
    var column = Math.max(left, right) >= COLUMN;
    var side = column || (w > h && h <= 700);
    r.classList.toggle('tabs-side', side);
    r.classList.toggle('tabs-column', column);
    r.classList.toggle('tabs-left', column && left > right);
    r.classList.toggle('tabs-bottom', !side && w <= 1000);
  }
  place();
  // iOS updates the safe areas a moment after the size, on turning and on folding.
  window.addEventListener('resize', function () { place(); setTimeout(place, 350); });

  // ── The tabs ──
  var TABS = [
    ['/', 'Home', 'M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-6h4v6'],
    ['/#rack', 'Services', 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01'],
    ['/status', 'Status', 'M3 12h4l3-8 4 16 3-8h4'],
    ['/deployments', 'Deploys', 'M12 3v11M7.5 9.5L12 14l4.5-4.5M4 15v5h16v-5']
  ];
  // Only for the owner: shown once the admin password was entered in this app.
  var ADMIN = ['/admin', 'Admin', 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM9.5 12l2 2 3.5-4'];
  var SVG = 'http://www.w3.org/2000/svg';
  var path = location.pathname.replace(/\/(index\.html)?$/, '') || '/';
  var smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

  function isOwner() { try { return !!localStorage.getItem('bf_admin_ok'); } catch (e) { return false; } }
  function build() {
    var nav = document.createElement('nav');
    nav.className = 'tabbar';
    nav.setAttribute('aria-label', 'App');
    var links = TABS.concat(isOwner() || path === '/admin' ? [ADMIN] : []).map(function (t) {
      var a = document.createElement('a'), s = document.createElementNS(SVG, 'svg'), p = document.createElementNS(SVG, 'path');
      a.href = t[0];
      s.setAttribute('viewBox', '0 0 24 24');
      s.setAttribute('aria-hidden', 'true');
      p.setAttribute('d', t[2]);
      s.appendChild(p);
      a.appendChild(s);
      a.appendChild(document.createTextNode(t[1]));
      nav.appendChild(a);
      return a;
    });
    document.body.appendChild(nav);

    var rack = path === '/' && document.getElementById('rack');
    function mark() {
      var at = rack && rack.getBoundingClientRect().top < window.innerHeight * 0.45 ? '/#rack' : path.replace(/^\/deployments-.+/, '/deployments');
      links.forEach(function (a) {
        if (a.getAttribute('href') === at) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      });
    }
    mark();
    if (rack) window.addEventListener('scroll', mark, { passive: true });
    // Coming from another page, land on the services themselves: the banner and the live
    // notices above them arrive late and push them down, so go there again, until a touch.
    if (rack && location.hash === '#rack') {
      var touched = false, land = function () { if (!touched) rack.scrollIntoView({ behavior: 'instant' }); };
      window.addEventListener('touchstart', function () { touched = true; }, { passive: true, once: true });
      window.addEventListener('wheel', function () { touched = true; }, { passive: true, once: true });
      land();
      window.addEventListener('load', land);
      [300, 1000, 2000].forEach(function (ms) { setTimeout(land, ms); });
    }
    // A tab of the page you are on scrolls instead of loading the page again.
    nav.addEventListener('click', function (e) {
      var a = e.target.closest('a'), to = a && a.getAttribute('href');
      if (!a || to.split('#')[0] !== path) return;
      e.preventDefault();
      if (to === '/#rack' && rack) rack.scrollIntoView({ behavior: smooth });
      else window.scrollTo({ top: 0, behavior: smooth });
    });
  }
  document.addEventListener('DOMContentLoaded', build);

  // ── Back from the background ──
  // iOS keeps the app frozen for days. After 10 minutes away, load the page again, so
  // both the numbers and the site itself are current. Never over something half typed.
  var AWAY_MS = 10 * 60000, hiddenAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (!hiddenAt || Date.now() - hiddenAt < AWAY_MS) return;
    var typing = [].some.call(document.querySelectorAll('input:not([type=checkbox]):not([type=radio]), textarea'), function (i) { return i.value !== i.defaultValue; });
    if (!typing) location.reload();
  });
})();
