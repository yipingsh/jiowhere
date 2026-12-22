// The map: canvas layers for terrain and the lines spreading along roads, with an SVG on top for stations, routes and pins.
import { LAND, LINES, RESERVOIRS, RIVERS, STATIONS, WATER } from './data.js';
import { project, unproject } from './geo.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent?.append(e);
  return e;
};
const clamp = (t, a = 0, b = 1) => Math.min(b, Math.max(a, t));
const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t) => 1 - (1 - t) ** 3;
const mix = (a, b, t) => a + (b - a) * t;
const at = (p) => project(p.lat, p.lng);

const HOME = [{ x: 15, y: 25 }, { x: 975, y: 590 }];
const SEA = '#b3d3dc', GROUND = '#f3f7f1';
// Per road class: colour, and width in map units with a floor and ceiling in screen pixels.
const ROADS = [
  { color: '#aebbb5', w: 0.95, min: 1, max: 6 },
  { color: '#bdc8c2', w: 0.7, min: 0.8, max: 5 },
  { color: '#c9d2cc', w: 0.5, min: 0.6, max: 4 },
  { color: '#dbe2dc', w: 0.3, min: 0.35, max: 3 },
];
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// Timeline, in ms
const FLY = 900, SPREAD = 5000, PAUSE = 500, TRACE = 1900, HOP = 700;

export function createMap(wrap, { onPick }) {
  const svg = wrap.querySelector('svg');
  const [ground, spread] = ['ground', 'spread'].map((c) => {
    const canvas = wrap.querySelector(`.${c}`);
    return { canvas, ctx: canvas.getContext('2d') };
  });

  const land = new Path2D(LAND), water = new Path2D(WATER), rivers = new Path2D(RIVERS);
  const rail = Object.values(LINES).map(({ d, color }) => ({ path: new Path2D(d), color }));
  let roads = null;

  const names = el('g', { class: 'waters' }, svg);
  const dots = el('g', { class: 'stations' }, svg);
  for (const s of STATIONS) {
    const p = at(s);
    const c = el('circle', { cx: p.x, cy: p.y, class: s.codes.length > 1 ? 'interchange' : '' }, dots);
    el('title', {}, c).textContent = s.name;
  }
  const routes = el('g', { class: 'routes' }, svg);
  const overlay = el('g', {}, svg);

  let cam = null;      // { x, y, k }: centre in map units, and map units per CSS pixel
  let focus = HOME;
  let frame = 0;
  let moving = false;
  let dim = 0;         // 0: MRT lines in full colour, 1: faded behind the spreading lines
  let pins = [];       // things kept at constant screen size: { g, x, y, s }
  let scene = null;

  const size = () => ({ w: wrap.clientWidth || 1, h: wrap.clientHeight || 1 });
  const dpr = () => Math.min(2, devicePixelRatio || 1);

  /* ---------- camera and terrain ---------- */

  function fit(points) {
    const { w, h } = size();
    const home = points === HOME;
    const pad = home ? 12 : Math.min(72, w * 0.14);
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const k = Math.max((x1 - x0) / (w - pad * 2), (y1 - y0) / (h - pad * 2), home ? 0 : 0.06);
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k };
  }

  function aim(ctx, c = cam) {
    const { w, h } = size(), r = dpr();
    ctx.setTransform(r / c.k, 0, 0, r / c.k, r * (w / 2 - c.x / c.k), r * (h / 2 - c.y / c.k));
    ctx.lineCap = ctx.lineJoin = 'round';
  }
  function wipe({ canvas, ctx }) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function drawGround() {
    const { ctx } = ground, { k } = cam;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = SEA;
    ctx.fillRect(0, 0, ground.canvas.width, ground.canvas.height);
    aim(ctx);
    ctx.fillStyle = GROUND;
    ctx.fill(land);
    ctx.fillStyle = ctx.strokeStyle = SEA;
    ctx.fill(water, 'evenodd');
    ctx.lineWidth = clamp(0.4, 0.8 * k, 4 * k);
    ctx.stroke(rivers);
    if (roads) {
      for (let i = ROADS.length - 1; i >= 0; i--) {
        const { color, w, min, max } = ROADS[i];
        ctx.strokeStyle = color;
        ctx.lineWidth = clamp(w, min * k, max * k);
        ctx.stroke(roads[i]);
      }
    }
    ctx.globalAlpha = 1 - dim * 0.72;
    ctx.lineWidth = (size().w < 600 ? 2 : 3) * k;
    for (const { path, color } of rail) { ctx.strokeStyle = color; ctx.stroke(path); }
    ctx.globalAlpha = 1;
  }

  function look(c) {
    cam = c;
    const { w, h } = size();
    svg.setAttribute('viewBox', `${c.x - (w * c.k) / 2} ${c.y - (h * c.k) / 2} ${w * c.k} ${h * c.k}`);
    svg.style.setProperty('--k', c.k);
    [...names.children].forEach((t, i) => { t.style.display = RESERVOIRS[i].size / c.k > 62 ? '' : 'none'; });
    drawGround();
    // While the camera glides, slide the finished lines along with it instead of redrawing them.
    if (scene?.painted) {
      const p = scene.painted, s = p.k / c.k;
      const x = w / 2 - (c.x - p.x) / c.k - (p.w / 2) * s, y = h / 2 - (c.y - p.y) / c.k - (p.h / 2) * s;
      spread.canvas.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
    }
    for (const p of pins) place(p);
  }
  const place = (p) => p.g.setAttribute('transform', `translate(${p.x} ${p.y}) scale(${cam.k * p.s})`);

  RESERVOIRS.forEach((r) => {
    const t = el('text', { 'text-anchor': 'middle' }, names);
    r.name.split(' ').forEach((word, i, all) => {
      el('tspan', { x: r.x, y: r.y, dy: `${(i - (all.length - 1) / 2) * 1.05 + 0.3}em` }, t).textContent = word;
    });
  });

  /* ---------- pins ---------- */

  function pin(cls, p, s = 1) {
    const item = { g: el('g', { class: cls }, overlay), x: p.x, y: p.y, s };
    pins.push(item);
    place(item);
    return item;
  }
  function label(g, text, y) {
    el('text', { y, 'text-anchor': 'middle', class: 'label' }, g).textContent = text;
  }
  function person(f) {
    const item = pin('person', at(f.place));
    el('circle', { r: 15, fill: f.color }, item.g);
    el('text', { 'text-anchor': 'middle', dy: '0.35em', class: 'initials' }, item.g).textContent = f.initials;
    label(item.g, f.name, 31);
  }
  function drawStation(station, people) {
    const p = at(station);
    const item = pin('meet', p, 0);
    el('circle', { r: 17, class: 'halo' }, item.g);
    el('circle', { r: 9, class: 'core' }, item.g);
    // Put the name on whichever side has fewer friends' pins close by.
    const { k } = fit(focus);
    const near = people.filter((q) => Math.abs(q.x - p.x) < 110 * k && Math.abs(q.y - p.y) < 100 * k);
    const above = near.filter((q) => q.y < p.y).length;
    label(item.g, station.name, above > near.length - above ? 39 : -26);
    return item;
  }

  function clear() {
    cancelAnimationFrame(frame);
    moving = false;
    pins = [];
    scene = null;
    routes.replaceChildren();
    overlay.replaceChildren();
    svg.classList.remove('tracing');
    spread.canvas.style.transform = '';
    spread.canvas.classList.remove('settled');
    wipe(spread);
  }

  function animate(ms, draw, done) {
    cancelAnimationFrame(frame);
    moving = false;
    if (calm.matches || ms === 0) { draw(ms); done?.(); return; }
    moving = true;
    const t0 = performance.now();
    const step = (now) => {
      const t = clamp(now - t0, 0, ms);
      draw(t);
      if (t < ms) frame = requestAnimationFrame(step);
      else { moving = false; done?.(); }
    };
    frame = requestAnimationFrame(step);
  }
  function glide(ms, to, faded, done) {
    const from = cam, was = dim;
    const still = from.k === to.k && from.x === to.x && from.y === to.y && was === faded;
    animate(still ? 0 : ms, (t) => {
      const e = ms ? ease(t / ms) : 1;
      dim = still ? faded : mix(was, faded, e);
      look(still ? to : { x: mix(from.x, to.x, e), y: mix(from.y, to.y, e), k: mix(from.k, to.k, e) });
    }, done);
  }

  // Show the starting points only.
  function showPeople(friends) {
    clear();
    friends.forEach(person);
    focus = HOME;
    glide(600, fit(HOME), 0);
  }

  /* ---------- spreading lines ---------- */

  // Add the part of a branch between two distances from its start to the current path.
  function extend(ctx, line, a, b) {
    let run = 0, drawing = false;
    for (let i = 2; i < line.length; i += 2) {
      const x = line[i - 2], y = line[i - 1], dx = line[i] - x, dy = line[i + 1] - y;
      const seg = Math.hypot(dx, dy);
      if (run + seg >= a && seg) {
        if (!drawing) { const t = clamp((a - run) / seg); ctx.moveTo(x + dx * t, y + dy * t); drawing = true; }
        if (run + seg >= b) { const t = clamp((b - run) / seg); ctx.lineTo(x + dx * t, y + dy * t); return; }
        ctx.lineTo(line[i], line[i + 1]);
      }
      run += seg;
    }
  }
  const visible = (c) => {
    const { w, h } = size(), m = 12;
    const x0 = c.x - (w * c.k) / 2 - m, x1 = c.x + (w * c.k) / 2 + m, y0 = c.y - (h * c.k) / 2 - m, y1 = c.y + (h * c.k) / 2 + m;
    return ({ line: l }) => {
      const n = l.length - 2;
      return (l[0] > x0 && l[0] < x1 && l[1] > y0 && l[1] < y1) || (l[n] > x0 && l[n] < x1 && l[n + 1] > y0 && l[n + 1] < y1);
    };
  };
  const lineWidth = () => clamp(0.5, 1.2 * cam.k, 3.5 * cam.k);

  // Lines growing from each pin along every road at one speed, branching at each junction.
  // Each frame draws only the newly covered stretch.
  function grow(friends) {
    const { ctx } = spread, inView = visible(cam);
    const fronts = friends.map((f) => ({ color: f.color, branches: f.branches.filter(inView), next: 0, live: [] }));
    let before = 0;
    aim(ctx);
    ctx.lineWidth = lineWidth();
    return (now) => {
      for (const f of fronts) {
        while (f.next < f.branches.length && f.branches[f.next].t <= now) f.live.push(f.branches[f.next++]);
        ctx.beginPath();
        f.live = f.live.filter((b) => {
          extend(ctx, b.line, Math.max(0, before - b.t), Math.min(b.len, now - b.t));
          return now - b.t < b.len;
        });
        ctx.strokeStyle = f.color;
        ctx.stroke();
      }
      before = now;
    };
  }

  // Redraw all the finished lines at the current camera.
  function repaint() {
    if (!scene?.painted) return;
    const { ctx } = spread, inView = visible(cam);
    spread.canvas.style.transform = '';
    wipe(spread);
    aim(ctx);
    ctx.lineWidth = lineWidth();
    for (const f of scene.friends) {
      ctx.beginPath();
      for (const b of f.branches) if (inView(b)) extend(ctx, b.line, 0, b.len);
      ctx.strokeStyle = f.color;
      ctx.stroke();
    }
    scene.painted = { ...cam, ...size() };
  }

  /* ---------- routes ---------- */

  function drawRoute(line, color, cls) {
    let d = 'M';
    for (let i = 0; i < line.length; i += 2) d += `${i ? 'L' : ''}${line[i].toFixed(3)} ${line[i + 1].toFixed(3)}`;
    const attrs = { d, pathLength: 1, 'stroke-dasharray': '1 2', 'stroke-dashoffset': 1.001 };
    const casing = el('path', { ...attrs, class: `casing ${cls}` }, routes);
    const top = el('path', { ...attrs, class: `route ${cls}`, stroke: color }, routes);
    return {
      show(t) {
        for (const p of [casing, top]) {
          p.setAttribute('stroke-dashoffset', 1.001 - t * 1.001);
          p.style.opacity = t > 0 ? 1 : 0;
        }
      },
      remove() { casing.remove(); top.remove(); },
    };
  }

  // Spread out from everyone, then retrace the shortest routes, then carry on to the station.
  function play({ friends, reach, spot, station, onward }, done) {
    clear();
    svg.classList.add('tracing');
    const starts = friends.map((f) => at(f.place));
    focus = [...starts, spot, at(station)];
    friends.forEach(person);
    const mine = scene = { friends, starts, painted: null };
    const next = (fn) => () => { if (scene === mine) fn(); };

    glide(FLY, fit(focus), 1, next(() => {
      const advance = grow(friends);
      animate(SPREAD, (t) => advance(reach * (t / SPREAD)), next(() => {
        scene.painted = { ...cam, ...size() };
        const mid = pin('middle', spot, 0);
        el('path', { d: 'M0-8L8 0L0 8L-8 0Z' }, mid.g);
        animate(PAUSE, (t) => {
          mid.s = easeOut(clamp(t / 250));
          place(mid);
        }, next(() => {
          spread.canvas.classList.add('settled');
          const lines = friends.map((f) => drawRoute(f.route, f.color, ''));
          animate(TRACE, (t) => lines.forEach((l) => l.show(ease(t / TRACE))), next(() => arrive(station, onward, done)));
        }));
      }));
    }));
  }

  function arrive(station, onward, done) {
    scene.hop?.remove();
    if (scene.meet) { scene.meet.g.remove(); pins = pins.filter((p) => p !== scene.meet); }
    scene.hop = drawRoute(onward, '#14202b', 'onward');
    scene.meet = drawStation(station, scene.starts);
    animate(HOP, (t) => {
      scene.hop.show(ease(clamp(t / (HOP * 0.7))));
      scene.meet.s = easeOut(clamp((t / HOP - 0.55) / 0.45));
      place(scene.meet);
    }, done);
  }

  // Swap to one of the other nearby stations without replaying everything.
  function switchStation(station, onward) {
    if (!scene?.meet) return;
    focus = [...focus, at(station)];
    const mine = scene;
    glide(400, fit(focus), 1, () => {
      if (scene !== mine) return;
      repaint();
      arrive(station, onward);
    });
  }

  svg.addEventListener('click', (e) => {
    const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    let near = null, best = 12 * cam.k;
    for (const s of STATIONS) {
      const p = at(s), d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d < best) { best = d; near = s; }
    }
    onPick(near ? { label: near.name, lat: near.lat, lng: near.lng } : { label: 'Pinned on map', ...unproject(point.x, point.y) });
  });

  function resize() {
    const { w, h } = size(), r = dpr();
    for (const { canvas } of [ground, spread]) {
      canvas.width = Math.round(w * r);
      canvas.height = Math.round(h * r);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
  }
  let last = size();
  resize();
  look(fit(HOME));
  new ResizeObserver(() => {
    const now = size(), was = last;
    if (now.w === was.w && now.h === was.h) return;
    last = now;
    resize();
    if (moving) { look(cam); return repaint(); }
    if (!scene || now.w !== was.w) { look(fit(focus)); return repaint(); }
    // The answer panel took some height: hold the picture still, then glide to the new fit.
    look({ ...cam, y: cam.y + ((now.h - was.h) * cam.k) / 2 });
    repaint();
    glide(500, fit(focus), 1, repaint);
  }).observe(wrap);

  return {
    showPeople, play, switchStation,
    setRoads(net) {
      roads = ROADS.map(() => new Path2D());
      net.lines.forEach((l, e) => {
        const p = roads[net.kind[e]];
        p.moveTo(l[0], l[1]);
        for (let i = 2; i < l.length; i += 2) p.lineTo(l[i], l[i + 1]);
      });
      look(cam);
    },
  };
}
