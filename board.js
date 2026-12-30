/* The boards: dark panels that draw the homelab as a picture instead of a list, on the
   homepage, /status and /deployments. This file holds what they share: the small drawings
   (icons.js) and the lines between boxes, measured from where the boxes stand. Styling:
   "Boards" in styles.css. */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function shape(tag, attrs, into) {
    var e = document.createElementNS(NS, tag);
    Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (into) into.appendChild(e);
    return e;
  }
  function icon(name, fallback) {
    var set = window.BF_ICONS || {}, i = set[name] || set[fallback] || set.server;
    var s = shape('svg', { 'class': 'bd-ico' + (i && i.f ? ' fill' : ''), viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    if (i) shape('path', { d: i.f || i.s }, s);
    return s;
  }

  // An angular line through these points, its corners rounded.
  function bend(pts) {
    pts = pts.filter(function (p, i) { return !i || Math.abs(p[0] - pts[i - 1][0]) + Math.abs(p[1] - pts[i - 1][1]) > 0.5; });
    var d = 'M' + pts[0].map(Math.round).join(' ');
    for (var i = 1; i < pts.length - 1; i++) {
      var a = pts[i - 1], b = pts[i], c = pts[i + 1];
      var la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]), r = Math.min(12, la / 2, lc / 2);
      var p = [b[0] - (b[0] - a[0]) / la * r, b[1] - (b[1] - a[1]) / la * r], q = [b[0] + (c[0] - b[0]) / lc * r, b[1] + (c[1] - b[1]) / lc * r];
      d += 'L' + p.map(Math.round).join(' ') + 'Q' + b.map(Math.round).join(' ') + ' ' + q.map(Math.round).join(' ');
    }
    return d + 'L' + pts[pts.length - 1].map(Math.round).join(' ');
  }

  // Lines behind the boxes of `map`. plan(at, size) returns [{pts, kind}]; at(node) is where a
  // node stands. kind: on (green, moving), part (orange, moving), idle (dotted), down (red, cut).
  // Call the returned function after a change; a new size redraws by itself.
  function wires(map, plan) {
    var svg = shape('svg', { 'class': 'bd-wires', 'aria-hidden': 'true' }), drawn = '';
    map.insertBefore(svg, map.firstChild);
    function draw() {
      var o = map.getBoundingClientRect();
      if (!o.width) return;
      var at = function (n) {
        var r = n.getBoundingClientRect(), l = r.left - o.left, t = r.top - o.top;
        return { l: l, r: l + r.width, t: t, b: t + r.height, x: l + r.width / 2, y: t + r.height / 2 };
      };
      var list = plan(at, { w: o.width, h: o.height }).map(function (w) { return { d: bend(w.pts), kind: w.kind }; });
      var key = JSON.stringify([Math.round(o.width), Math.round(o.height), list]);
      if (key === drawn) return;          // nothing moved: the dots keep running
      drawn = key;
      svg.textContent = '';
      svg.setAttribute('viewBox', '0 0 ' + o.width + ' ' + o.height);
      list.forEach(function (w) {
        shape('path', { 'class': 'w ' + w.kind, d: w.d }, svg);
        if (w.kind === 'on' || w.kind === 'part') shape('path', { 'class': 'w go', d: w.d }, svg);
      });
    }
    if (window.ResizeObserver) new ResizeObserver(draw).observe(map);
    else window.addEventListener('resize', draw);
    draw();
    return draw;
  }

  window.BF_BOARD = { el: el, icon: icon, shape: shape, wires: wires };
})();
