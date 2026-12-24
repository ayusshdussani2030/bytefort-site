/* One-off planned maintenance: the "Scheduled maintenance" banner under the header of
   every page. Add a window to WINDOWS (times with +05:30, what a visitor will notice,
   no server names); it leaves the banner by itself when it ends, and the banner hides
   after the last one. The weekly window is separate (maintenance:schedule, see CLAUDE.md). */
(function () {
  'use strict';
  var WINDOWS = [
    { start: '2026-12-24T19:20:00+05:30', end: '2026-12-24T21:30:00+05:30', what: 'Sign-in, and apps that need it, drop out a few times, up to about 10 minutes each.' },
    { start: '2026-12-24T21:30:00+05:30', end: '2026-12-25T03:00:00+05:30', what: 'Other work. A service may be away for a few minutes.' }
  ];
  // Windows that have not ended, soonest first, each with `now` = running by the clock.
  function current(list, now) {
    return list.filter(function (w) { return Date.parse(w.end) > now; })
      .sort(function (a, b) { return Date.parse(a.start) - Date.parse(b.start); })
      .map(function (w) { return { start: w.start, end: w.end, what: w.what, now: Date.parse(w.start) <= now }; });
  }
  window.BF_PLANNED = { WINDOWS: WINDOWS, current: current };
  if (typeof document === 'undefined') return;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function ist(t, o) { return new Date(t).toLocaleString('en-GB', Object.assign({ timeZone: 'Asia/Kolkata' }, o)); }
  // 12-hour clock (owner, 2026-12-24): 9:30 PM
  function time(t) { return new Date(t).toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s/g, ' '); }
  var box = null, shown = '';
  function paint() {
    var list = current(WINDOWS, Date.now());
    var key = list.map(function (w) { return w.start + w.now; }).join();
    if (key === shown) return;
    shown = key;
    if (!box) {
      box = el('section', 'planned');
      box.setAttribute('aria-label', 'Scheduled maintenance');
      var header = document.querySelector('header.bar');
      if (!header) return;
      header.insertAdjacentElement('afterend', box);
    }
    box.hidden = !list.length;
    box.textContent = '';
    if (!list.length) return;
    var inner = el('div', 'shell'), ul = el('ul');
    inner.appendChild(el('p', 'planned-t', 'Scheduled maintenance'));
    list.forEach(function (w) {
      var li = el('li', w.now ? 'now' : null);
      li.appendChild(el('span', 'when', ist(w.start, { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + time(w.start) + ' – ' + time(w.end) + ' IST'));
      li.appendChild(el('span', null, (w.now ? 'Now: ' : '') + w.what));
      ul.appendChild(li);
    });
    inner.appendChild(ul);
    var note = el('p', 'planned-n', 'Times are approximate. ');
    if (location.pathname.indexOf('/deployments') !== 0) {
      var a = el('a', null, 'See what is running now');
      a.href = '/deployments';
      note.appendChild(a);
    }
    inner.appendChild(note);
    box.appendChild(inner);
  }
  paint();
  setInterval(paint, 30000);
})();
