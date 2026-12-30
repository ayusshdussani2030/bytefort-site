/* The three boards of the homepage: the live map of every service, "Pull a plug" (what takes
   over when a part dies) and the machines, drawn. script.js knows the states and calls
   start() once and paint() after every reading; drawing helpers are in board.js. */
(function () {
  'use strict';
  var B = window.BF_BOARD, el = B.el, icon = B.icon;
  function $(id) { return document.getElementById(id); }
  function setText(n, t) { if (n && n.textContent !== t) n.textContent = t; }
  function setClass(n, c) { if (n && n.className !== c) n.className = c; }
  function button(cls) { var b = el('button', cls); b.type = 'button'; return b; }

  // ── The map: who comes in, the three doors, every service behind them ──
  var DOORS = [
    { id: 'public', name: 'Open to anyone', icon: 'open' },
    { id: 'signin', name: 'Sign in first', icon: 'key' },
    { id: 'lan', name: 'Home only', icon: 'home' }
  ];
  var SERVICES = [], tiles = {}, doors = {}, boxes = [], seen = {}, picked = null, redraw = null;

  function far(name, sub, ic) {
    var d = el('div', 'bd-far');
    d.appendChild(icon(ic));
    var t = el('div');
    t.appendChild(el('b', null, name));
    t.appendChild(el('span', 'bd-meta', sub));
    d.appendChild(t);
    return d;
  }

  function tile(s) {
    var t;
    if (s.link === false) { t = el('div', 'bd-tile'); t.tabIndex = 0; }
    else {
      t = el('a', 'bd-tile');
      t.href = 'https://' + (s.host ? s.host.split('/')[0] : s.key + '.bytefort.xyz') + (s.path || '/');
      t.rel = 'noopener';
    }
    t.dataset.key = s.key;
    var top = el('span', 'bd-tile-top'), led = el('i', 'bd-led');
    top.appendChild(icon(s.key, s.cat));
    top.appendChild(led);
    t.appendChild(top);
    t.appendChild(el('b', null, s.name));
    var foot = el('span', 'bd-tile-foot'), word = el('span', null, 'checking');
    foot.appendChild(word);
    if (s.access !== 'public') foot.appendChild(icon(s.access === 'signin' ? 'key' : 'home'));
    t.appendChild(foot);
    tiles[s.key] = { root: t, led: led, word: word, s: s };
    return t;
  }

  function buildMap(cats) {
    var map = $('serviceMap');
    var pair = el('div', 'bd-pair');
    var net = far('The internet', 'phones and laptops, anywhere', 'globe'), home = far('At home', 'home Wi-Fi, or the VPN', 'home');
    pair.appendChild(net); pair.appendChild(home);
    map.appendChild(pair);

    var door = el('div', 'bd-door');
    door.appendChild(el('span', 'bd-tag', 'The front door'));
    DOORS.forEach(function (d) {
      var b = button('bd-lane');
      b.setAttribute('aria-pressed', 'false');
      var head = el('span', 'bd-lane-t');
      head.appendChild(icon(d.icon));
      head.appendChild(el('b', null, d.name));
      b.appendChild(head);
      var tube = el('span', 'bd-tube'), fill = el('i');
      tube.appendChild(fill);
      b.appendChild(tube);
      var n = el('span', 'bd-meta');
      b.appendChild(n);
      b.addEventListener('click', function () { pick(picked === d.id ? null : d.id); });
      door.appendChild(b);
      doors[d.id] = { root: b, fill: fill, n: n };
    });
    map.appendChild(door);

    // Two rows on a wide screen: the first two categories, then the rest.
    var rows = [el('div', 'bd-row'), el('div', 'bd-row')];
    cats.forEach(function (c, i) {
      var list = SERVICES.filter(function (s) { return s.cat === c.id; });
      var box = el('section', 'bd-box'), cols = Math.ceil(list.length / 3);
      box.style.setProperty('--cols', cols);
      var h = el('h3');
      h.appendChild(icon(c.id));
      h.appendChild(document.createTextNode(c.label));
      box.appendChild(h);
      var g = el('div', 'bd-tiles');
      list.forEach(function (s) { g.appendChild(tile(s)); });
      box.appendChild(g);
      boxes.push({ root: box, list: list, row: i < 2 ? 0 : 1 });
      rows[i < 2 ? 0 : 1].appendChild(box);
    });
    rows.forEach(function (r) { map.appendChild(r); });

    redraw = B.wires(map, function (at) {
      var out = [], n = at(net), h = at(home), d = at(door);
      DOORS.forEach(function (x, i) {
        var l = at(doors[x.id].root), from = i < 2 ? n : h, y = (n.b + d.t) / 2;
        out.push({ pts: [[from.x, from.b], [from.x, y], [l.x, y], [l.x, d.t]], kind: wireOf(group('access', x.id)) });
      });
      var b = boxes.map(function (x) { return at(x.root); });
      var phone = b.length > 1 && Math.abs(b[0].x - b[1].x) < 2;
      boxes.forEach(function (x, i) {
        var kind = wireOf(x.list), pts;
        if (phone) pts = [[d.l + 9, d.b], [d.l + 9, b[i].t + 25], [b[i].l, b[i].t + 25]];
        else if (x.row === 0) pts = [[b[i].x, d.b], [b[i].x, b[i].t]];
        else {
          var gx = (b[0].r + b[1].l) / 2, y = (Math.max(b[0].b, b[1].b) + b[i].t) / 2;
          pts = [[gx, d.b], [gx, y], [b[i].x, y], [b[i].x, b[i].t]];
        }
        out.push({ pts: pts, kind: kind });
      });
      // The ones with trouble last, so that they are drawn on top.
      var rank = { on: 0, idle: 1, part: 2, down: 3 };
      return out.sort(function (a, c) { return rank[a.kind] - rank[c.kind]; });
    });
    card(map);
  }
  function group(field, id) { return SERVICES.filter(function (s) { return s[field] === id; }); }
  function count(list) {
    var c = { on: 0, down: 0, wait: 0, known: 0, all: list.length };
    list.forEach(function (s) {
      var k = seen[s.key] && seen[s.key].kind;
      if (k === 'on' || k === 'down' || k === 'wait') { c[k]++; c.known++; }
    });
    return c;
  }
  function wireOf(list) {
    var c = count(list);
    if (!c.known) return 'idle';
    if (c.down + c.wait === 0) return 'on';
    return c.on ? 'part' : 'down';
  }
  function pick(id) {
    picked = id;
    Object.keys(doors).forEach(function (k) { doors[k].root.setAttribute('aria-pressed', k === id ? 'true' : 'false'); });
    Object.keys(tiles).forEach(function (k) { tiles[k].root.classList.toggle('dim', !!id && tiles[k].s.access !== id); });
  }

  // What a service is, in a small card beside the pointer or the focused tile.
  function card(map) {
    var c = el('div', 'bd-card'), open = null;
    c.setAttribute('role', 'tooltip');
    document.body.appendChild(c);
    function show(t) {
      var x = tiles[t.dataset.key], v = seen[t.dataset.key] || {};
      open = t;
      c.textContent = '';
      c.appendChild(el('b', null, x.s.name));
      c.appendChild(el('span', 'st ' + (v.kind || ''), [v.word, v.note || v.up].filter(Boolean).join(' · ')));
      c.appendChild(el('p', null, x.s.desc));
      var r = t.getBoundingClientRect();
      c.classList.add('show');
      var y = r.bottom + 10;
      if (y + c.offsetHeight > window.innerHeight - 8) y = Math.max(8, r.top - c.offsetHeight - 10);
      c.style.left = Math.max(8, Math.min(window.innerWidth - c.offsetWidth - 8, r.left)) + 'px';
      c.style.top = y + 'px';
    }
    function hide() { open = null; c.classList.remove('show'); }
    map.addEventListener('pointerover', function (e) {
      var t = e.pointerType !== 'touch' && e.target.closest('.bd-tile');
      if (t && t !== open) show(t);
    });
    map.addEventListener('pointerout', function (e) {
      if (open && !(e.relatedTarget && open.contains(e.relatedTarget))) hide();
    });
    map.addEventListener('focusin', function (e) { var t = e.target.closest('.bd-tile'); if (t && (t.matches(':focus-visible') || t.tagName === 'DIV')) show(t); });
    map.addEventListener('focusout', hide);
    window.addEventListener('scroll', hide, { passive: true });
  }

  function paint(states) {
    seen = states;
    SERVICES.forEach(function (s) {
      var t = tiles[s.key], v = seen[s.key];
      setClass(t.led, 'bd-led' + (v.kind ? ' ' + v.kind : ''));
      t.root.classList.toggle('is-down', v.kind === 'down');
      t.root.classList.toggle('is-wait', v.kind === 'wait');
      setText(t.word, v.kind === 'on' ? (typeof v.ms === 'number' ? v.ms + ' ms' : 'up') : v.kind === 'wait' ? 'in repair' : v.word);
    });
    DOORS.forEach(function (d) {
      var c = count(group('access', d.id)), x = doors[d.id];
      setText(x.n, c.known ? c.on + ' of ' + c.all + ' up' : c.all + ' services');
      x.fill.style.width = c.known ? c.on / c.all * 100 + '%' : '0';
      setClass(x.fill, c.on === c.all ? 'full' : '');
    });
    var a = count(SERVICES), bad = SERVICES.filter(function (s) { return seen[s.key].kind === 'down'; }).map(function (s) { return s.name; });
    setText($('mapUp'), a.known ? String(a.on) : '–');
    setText($('mapSay'), !a.known ? 'no reading right now' : 'of ' + a.all + ' are up' +
      (bad.length ? '. ' + (bad.length > 2 ? bad.length + ' are down' : bad.join(' and ') + (bad.length > 1 ? ' are down' : ' is down')) : '') +
      (a.wait ? '. ' + a.wait + ' in maintenance' : ''));
    if (redraw) redraw();
  }

  // ── Pull a plug ──────────────────────────────────────────────
  // Everything here is what the homelab does by itself; no part of it is live.
  var PARTS = [['door', 'Front door', 'door'], ['login', 'Sign-in', 'key'], ['names', 'Name server', 'dns'], ['apps', 'Apps', 'apps']];
  var cut = {}, plug = {}, plugDraw = null;
  // plug:start (tested by maintenance-worker/home.test.mjs)
  // Which parts still work when `cut` are gone, and what happens, in one or two sentences.
  // Parts: line1, line2, s1, s2 (servers) and s1.door, s1.login, s1.names, s2.door ...
  function outcome(cut) {
    function ok(k) { return !cut[k] && !(k.indexOf('.') > 0 && cut[k.split('.')[0]]); }
    function pair(p) { return (ok('s1.' + p) ? 1 : 0) + (ok('s2.' + p) ? 1 : 0); }
    var lines = (ok('line1') ? 1 : 0) + (ok('line2') ? 1 : 0), servers = (ok('s1') ? 1 : 0) + (ok('s2') ? 1 : 0);
    var say = [], dark = !lines || !servers || !pair('door');
    if (!Object.keys(cut).some(function (k) { return cut[k]; })) return { say: 'Tap any part to cut it, and see what takes over.', dark: false };
    if (!lines) say.push('Both internet lines are out, so nobody outside gets in. At home everything still works.');
    else if (lines === 1) say.push('One internet line is out. Everything moves to the other line by itself.');
    if (!servers) say.push('Both servers are off, so every service at home is down.');
    else {
      if (servers === 1) {
        var left = [pair('door') && 'a front door', pair('login') && 'a sign-in', pair('names') && 'a name server'].filter(Boolean);
        say.push('One server is dead. ' + (left.length ? 'The other already runs ' + left.join(', ').replace(/, ([^,]*)$/, ' and $1') + ', and most' : 'Most')
          + ' apps start again ' + (left.length ? 'there' : 'on the other') + ' from the shared storage. The few that need their own graphics card wait.');
      }
      if (!pair('door')) say.push('Without a front door no site opens.');
      else if (servers === 2 && pair('door') === 1) say.push('One front door is gone. The other takes over its address in seconds.');
      if (!pair('login')) say.push('Nobody new can sign in.');
      else if (servers === 2 && pair('login') === 1) say.push('One sign-in is gone. The other copy answers.');
      if (!pair('names')) say.push('Servers no longer find each other by name.');
      else if (servers === 2 && pair('names') === 1) say.push('One name server is gone. Every machine knows the other one too.');
    }
    if (dark) say.push('This page stays up: it doesn\'t live here, it is served from the cloud.');
    return { say: say.join(' '), dark: dark };
  }
  // plug:end
  function off(k) { return !!(cut[k] || (k.indexOf('.') > 0 && cut[k.split('.')[0]])); }

  function part(key, name, ic, cls, sub) {
    var b = button(cls);
    b.appendChild(icon(ic));
    var t = el('span');
    t.appendChild(el('b', null, name));
    if (sub) t.appendChild(el('span', 'bd-meta', sub));
    b.appendChild(t);
    b.appendChild(el('i', 'bd-led on'));
    b.addEventListener('click', function () { cut[key] = !cut[key]; paintPlug(); });
    plug[key] = b;
    return b;
  }
  function buildPlug() {
    var map = $('plugMap'), row1 = el('div', 'bd-pair'), row2 = el('div', 'bd-pair'), row3 = el('div', 'bd-pair');
    var net = far('The internet', 'everyone outside', 'globe'), cloud = far('The cloud', 'this page is served from here', 'disk');
    row1.appendChild(net); row1.appendChild(cloud);
    row2.appendChild(part('line1', 'Internet line 1', 'line', 'bd-part'));
    row2.appendChild(part('line2', 'Internet line 2', 'line', 'bd-part'));
    var router = el('div', 'bd-fixed');
    router.appendChild(icon('router'));
    router.appendChild(el('b', null, 'Router'));
    ['s1', 's2'].forEach(function (s, i) {
      var box = el('div', 'bd-server');
      box.appendChild(part(s, 'Server ' + (i + 1), 'server', 'bd-part bd-whole'));
      var g = el('div', 'bd-parts');
      PARTS.forEach(function (p) {
        if (p[0] === 'apps') {
          var a = el('div', 'bd-part bd-still'), t = el('span');
          a.appendChild(icon(p[2]));
          t.appendChild(el('b', null, p[1]));
          a.appendChild(t);
          a.appendChild(el('i', 'bd-led on'));
          plug[s + '.apps'] = a;
          g.appendChild(a);
        } else g.appendChild(part(s + '.' + p[0], p[1], p[2], 'bd-part'));
      });
      box.appendChild(g);
      plug[s + 'box'] = box;
      row3.appendChild(box);
    });
    var disk = el('div', 'bd-fixed');
    disk.appendChild(icon('disk'));
    disk.appendChild(el('b', null, 'Shared storage'));
    [row1, row2, router, row3, disk].forEach(function (x) { map.appendChild(x); });

    plugDraw = B.wires(map, function (at) {
      var n = at(net), r = at(router), d = at(disk), out = [];
      var first = !off('line1') ? 'line1' : 'line2';           // line 1 carries the traffic while it works
      ['line1', 'line2'].forEach(function (k) {
        var l = at(plug[k]), y = (n.b + l.t) / 2, y2 = (l.b + r.t) / 2;
        var kind = off(k) ? 'down' : k === first ? 'on' : 'idle';
        out.push({ pts: [[n.x, n.b], [n.x, y], [l.x, y], [l.x, l.t]], kind: kind });
        out.push({ pts: [[l.x, l.b], [l.x, y2], [r.x, y2], [r.x, r.t]], kind: kind });
      });
      var carry = !off('s1.door') ? 's1' : 's2';
      ['s1', 's2'].forEach(function (k) {
        var s = at(plug[k + 'box']), y = (r.b + s.t) / 2, y2 = (s.b + d.t) / 2;
        out.push({ pts: [[r.x, r.b], [r.x, y], [s.x, y], [s.x, s.t]], kind: off(k) ? 'down' : k === carry && !off(k + '.door') ? 'on' : 'idle' });
        out.push({ pts: [[s.x, s.b], [s.x, y2], [d.x, y2], [d.x, d.t]], kind: off(k) ? 'down' : 'on' });
      });
      var rank = { idle: 0, down: 1, on: 2 };
      return out.sort(function (a, b) { return rank[a.kind] - rank[b.kind]; });
    });
    $('plugReset').addEventListener('click', function () { cut = {}; paintPlug(); });
    paintPlug();
  }
  function paintPlug() {
    var o = outcome(cut), any = Object.keys(cut).some(function (k) { return cut[k]; });
    setText($('plugSay'), o.say);
    $('plugReset').hidden = !any;
    Object.keys(plug).forEach(function (k) {
      var n = plug[k], dead = off(k);
      n.classList.toggle('dead', dead);
      if (n.tagName === 'BUTTON') n.setAttribute('aria-pressed', cut[k] ? 'true' : 'false');
      var led = n.querySelector(':scope > .bd-led');
      if (led) setClass(led, 'bd-led ' + (dead ? 'down' : 'on'));
    });
    ['s1', 's2'].forEach(function (s, i) {
      var other = i ? 's1' : 's2', takes = off(other) && !off(s);
      plug[s + '.apps'].classList.toggle('takes', takes);
      setText(plug[s + '.apps'].querySelector('b'), takes ? 'Apps of both servers' : 'Apps');
      ['door', 'login', 'names'].forEach(function (p) { plug[s + '.' + p].classList.toggle('takes', off(other + '.' + p) && !off(s + '.' + p)); });
    });
    plug.line2.classList.toggle('takes', off('line1') && !off('line2'));
    plug.line1.classList.toggle('takes', off('line2') && !off('line1'));
    plugDraw();
  }

  var ROAD = [
    ['pen', 'Written', 'Every change is a file, never a click on a server'],
    ['check', 'Checked', 'Tests and safety rules can stop it'],
    ['apps', 'Tried on a copy', 'Risky ones run on a small copy of the homelab first'],
    ['box', 'Installed', 'By itself, once everything passed'],
    ['eye', 'Watched', 'Every service, all day'],
    ['wrench', 'Repaired', 'Known faults get fixed without a human']
  ];
  function buildRoad() {
    ROAD.forEach(function (r) {
      var li = el('li'), c = el('span', 'bd-stop');
      c.appendChild(icon(r[0]));
      li.appendChild(c);
      var t = el('div');
      t.appendChild(el('b', null, r[1]));
      t.appendChild(el('span', 'bd-meta', r[2]));
      li.appendChild(t);
      $('changeRoad').appendChild(li);
    });
  }

  // ── The machines, drawn to count ─────────────────────────────
  function lights(n, cls) {
    var g = el('div', 'bd-count ' + cls);
    for (var i = 0; i < n; i++) g.appendChild(el('i'));
    return g;
  }
  function fact(big, unit, text, drawing, wide) {
    var f = el('div', 'bd-fact' + (wide ? ' wide' : '')), p = el('p');
    var b = el('b', null, big);
    if (unit) b.appendChild(el('small', null, unit));
    p.appendChild(b);
    p.appendChild(el('span', null, text));
    f.appendChild(p);
    f.appendChild(drawing);
    return f;
  }
  function buildIron() {
    var box = $('ironMap'), row = el('div', 'bd-plates');
    [['Server 1', 'runs the services', 8], ['Server 2', 'runs the services', 8], ['Storage', 'holds every disk', 12]].forEach(function (m) {
      var p = el('div', 'bd-plate'), h = el('p'), bays = el('div', 'bays');
      h.appendChild(el('b', null, m[0]));
      h.appendChild(el('span', 'bd-meta', m[1]));
      p.appendChild(h);
            for (var i = 0; i < m[2]; i++) { var bay = el('span', 'bay'); bay.appendChild(el('i')); bay.lastChild.style.animationDelay = -(i * 0.37 + m[2] * 0.1) + 's'; bays.appendChild(bay); }
      p.appendChild(bays);
      row.appendChild(p);
    });
    box.appendChild(row);
    var tubes = el('div', 'bd-speeds');
    [['10', 'g10', 'between the servers'], ['1', 'g1', 'the spare path']].forEach(function (x) {
      var r = el('div'), t = el('span', 'bd-tube ' + x[1]);
      t.appendChild(el('i', 'full'));
      r.appendChild(t);
      r.appendChild(el('span', 'bd-meta', x[0] + ' gigabit, ' + x[2]));
      tubes.appendChild(r);
    });
    box.appendChild(fact('64', '', 'things computed at the same time, one light each', lights(64, 'threads')));
    box.appendChild(fact('384', 'GB', 'of memory that corrects its own errors, 4 GB a light', lights(96, 'memory')));
    box.appendChild(fact('10', '×', 'as fast as normal home cabling, drawn to scale', tubes));
    box.appendChild(fact('430', 'W', 'for the two servers: ten of these a day, one kWh each', lights(10, 'units10')));
  }

  window.BF_HOME = {
    start: function (services, cats) { SERVICES = services; buildMap(cats); buildPlug(); buildRoad(); buildIron(); },
    paint: paint,
    tile: function (key) { return tiles[key] && tiles[key].root; }
  };
})();
