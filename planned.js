/* One-off planned maintenance: the "Scheduled maintenance" banner under the header of
   every page. Add a window to WINDOWS (times with +05:30, what a visitor will notice,
   no server names); it leaves the banner by itself when it ends, and the banner hides
   after the last one. The weekly window is separate (maintenance:schedule, see CLAUDE.md). */
(function () {
  'use strict';
  var WINDOWS = [
    { start: '2026-12-24T20:45:00+05:30', end: '2026-12-25T09:00:00+05:30', what: 'Some services may be slow or away for a few minutes. Most likely from about 2:30 AM, one at a time, sign-in included.' },
    { start: '2026-12-27T22:50:00+05:30', end: '2026-12-27T23:50:00+05:30', what: 'Test of the backup internet line. The sites may be away once or twice for a minute or two.' },
    { start: '2026-12-30T23:45:00+05:30', end: '2026-12-31T00:45:00+05:30', what: 'Test of a power cut. Most services may be away for a few minutes, once when the power goes and once on the way back.' }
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
    var a = el('a', null, 'See what is running now');
    a.href = '/deployments';
    note.appendChild(a);
    inner.appendChild(note);
    box.appendChild(inner);
  }
  paint();
  setInterval(paint, 30000);
})();
