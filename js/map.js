// The map. Terrain is drawn to canvases once per camera position and moved with CSS transforms, so
// zooming never redraws the road network. Pins and highlighted routes sit on top in SVG.
import { LAND, RESERVOIRS, RIVERS, WATER } from './data.js';
import { LINES, STATIONS } from './network.js';
import { VIEW, project, unproject } from './geo.js';
import { tilesFor } from './tiles.js';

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

const HOME = [{ x: 15, y: 25 }, { x: 975, y: 535 }];
const INK = '#17212b', SEA = '#c4dbe4', GROUND = '#f5f6f4';
// Per road class: colour, and width in map units with a floor and ceiling in screen pixels.
const ROADS = [
  { color: '#bcc4c6', w: 0.95, min: 1, max: 6 },
  { color: '#cbd1d2', w: 0.7, min: 0.8, max: 5 },
  { color: '#d6dbdb', w: 0.5, min: 0.6, max: 4 },
  { color: '#e3e6e5', w: 0.3, min: 0.35, max: 3 },
];
const CLOSEST = 0.008;  // map units per pixel at full zoom, about 0.4 m
const STREETS = 0.14;   // closer than this, street-level tiles take over
const HEAD = 23;        // how far a pin's round head sits above its tip, in pixels
const CELL = 60;        // roads are grouped into squares this size, so only those in view are drawn
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// Timeline, in ms
const FLY = 850, SPREAD = 4200, PAUSE = 350, TRACE = 1500, HOP = 550;

export function createMap(wrap, { onPick, onMove, onUnpin, onDetail, insets }) {
  const svg = wrap.querySelector('svg');
  const layer = (canvas) => ({ canvas, ctx: canvas.getContext('2d'), cam: null });
  let [ground, spare] = [...wrap.querySelectorAll('.ground')].map(layer);
  const spread = layer(wrap.querySelector('.spread'));

  const land = new Path2D(LAND), water = new Path2D(WATER), rivers = new Path2D(RIVERS);
  const rail = Object.values(LINES).map(({ d, color, light }) => ({ path: new Path2D(d), color, light }));
  const stops = STATIONS.map((s) => ({ ...at(s), station: s, big: s.codes.length > 1 }));
  let roads = null;

  const routes = el('g', { class: 'routes' }, svg);
  const overlay = el('g', {}, svg);

  let cam = null;      // { x, y, k }: centre in map units, and map units per CSS pixel
  let focus = HOME;
  let dim = false;     // whether rail lines are faded behind the spreading lines
  let frame = 0;
  let current = null;  // the running animation, so it can be finished early
  let fast = false;
  let pins = [];       // things kept at constant screen size: { g, x, y, s }
  let scene = null;
  let manual = false;  // whether the person has zoomed or panned away from the automatic view

  const size = () => ({ w: wrap.clientWidth || 1, h: wrap.clientHeight || 1 });
  // Match the screen's real pixels, within a sane total for very large windows.
  const dpr = () => { const { w, h } = size(); return Math.min(devicePixelRatio || 1, Math.sqrt(1.2e7 / (w * h))); };
  let ratio = dpr();   // the pixel scaling the canvases are currently sized for
  const alike = (a, b) => a && b && a.x === b.x && a.y === b.y && a.k === b.k;

  /* ---------- camera ---------- */

  // Centre the points in the part of the map that no panel covers.
  function fit(points) {
    const { w, h } = size(), cover = insets();
    const home = points === HOME;
    const pad = home ? 16 : Math.min(76, w * 0.13);
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const k = Math.max((x1 - x0) / (w - cover.left - pad * 2), (y1 - y0) / (h - cover.bottom - pad * 2), home ? 0 : 0.06);
    return { x: (x0 + x1) / 2 - (cover.left / 2) * k, y: (y0 + y1) / 2 + (cover.bottom / 2) * k, k };
  }
  const toScreen = (p) => {
    const { w, h } = size();
    return { x: w / 2 + (p.x - cam.x) / cam.k, y: h / 2 + (p.y - cam.y) / cam.k };
  };

  function aim(ctx, c) {
    const { w, h } = size(), r = ratio;
    ctx.setTransform(r / c.k, 0, 0, r / c.k, r * (w / 2 - c.x / c.k), r * (h / 2 - c.y / c.k));
    ctx.lineCap = ctx.lineJoin = 'round';
  }
  // Show a canvas drawn for one camera as it would look from the current one.
  function shift({ canvas, cam: c }) {
    if (!c) return;
    const { w, h } = size(), s = c.k / cam.k;
    canvas.style.transform = alike(c, cam) ? ''
      : `translate(${w / 2 + (c.x - cam.x) / cam.k - (w / 2) * s}px, ${h / 2 + (c.y - cam.y) / cam.k - (h / 2) * s}px) scale(${s})`;
  }

  function look(c) {
    cam = c;
    const { w, h } = size();
    shift(ground);
    shift(spare);
    if (scene?.settled) shift(spread);
    routes.setAttribute('transform', `translate(${w / 2 - c.x / c.k} ${h / 2 - c.y / c.k}) scale(${1 / c.k})`);
    routes.style.setProperty('--k', c.k);
    pins.forEach(place);
  }
  const place = (p) => {
    const { x, y } = toScreen(p);
    p.g.setAttribute('transform', `translate(${x} ${y}) scale(${p.s})`);
  };

  /* ---------- terrain ---------- */

  function paint(target, c) {
    const { ctx, canvas } = target, { k } = c, { w, h } = size();
    target.cam = c;
    target.dim = dim;
    const x0 = c.x - (w * k) / 2, x1 = c.x + (w * k) / 2, y0 = c.y - (h * k) / 2, y1 = c.y + (h * k) / 2;
    const close = k < STREETS && (!dim || manual);
    const a = unproject(x0, y0), b = unproject(x1, y1);
    const tiles = close ? tilesFor({ west: a.lng, north: a.lat, east: b.lng, south: b.lat }, k, ratio, redrawSoon) : [];
    const covered = close && tiles.every((t) => t.ready);
    onDetail(close);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = SEA;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    aim(ctx, c);
    ctx.fillStyle = GROUND;
    ctx.fill(land);
    ctx.fillStyle = ctx.strokeStyle = SEA;
    ctx.fill(water, 'evenodd');
    ctx.lineWidth = clamp(0.4, 0.8 * k, 4 * k);
    ctx.stroke(rivers);
    if (roads && !covered) {
      const near = roads.filter((r) => r.x1 > x0 && r.x0 < x1 && r.y1 > y0 && r.y0 < y1);
      for (let i = ROADS.length - 1; i >= 0; i--) {
        const { color, w: width, min, max } = ROADS[i];
        ctx.strokeStyle = color;
        ctx.lineWidth = clamp(width, min * k, max * k);
        for (const r of near) if (r.kind === i) ctx.stroke(r.path);
      }
    }
    // Place tiles on whole pixels so no seams show between them.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const px = (x) => Math.round(((x - x0) / k) * ratio), py = (y) => Math.round(((y - y0) / k) * ratio);
    for (const t of tiles) if (t.ready) ctx.drawImage(t.img, px(t.x0), py(t.y0), px(t.x1) - px(t.x0), py(t.y1) - py(t.y0));
    if (covered) return; // the tiles carry their own rail lines, stations and names
    aim(ctx, c);
    const small = size().w < 800;
    ctx.globalAlpha = dim ? 0.3 : 1;
    for (const { path, color, light } of rail) {
      ctx.lineWidth = (small ? 1.8 : 2.6) * (light ? 0.7 : 1) * k;
      ctx.strokeStyle = color;
      ctx.stroke(path);
    }
    ctx.globalAlpha = dim ? 0.55 : 1;
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = INK;
    ctx.lineWidth = (small ? 0.7 : 1) * k;
    ctx.beginPath();
    for (const { x, y, big } of stops) {
      const r = clamp(big ? 0.62 : 0.42, (small ? 1.1 : 1.6) * (big ? 1.5 : 1) * k, (big ? 5 : 3.6) * k);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, 7);
    }
    ctx.fill();
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    ctx.font = `500 ${11.5 * k}px Figtree, system-ui, sans-serif`;
    ctx.fillStyle = '#4c7585';
    for (const { name, x, y, size: across } of RESERVOIRS) {
      if (across / k < 70) continue;
      const words = name.split(' ');
      words.forEach((word, i) => ctx.fillText(word, x, y + (i - (words.length - 1) / 2 + 0.33) * 13 * k));
    }
  }

  function animate(ms, draw, done) {
    cancelAnimationFrame(frame);
    current = null;
    if (calm.matches || fast || ms === 0) { draw(ms); done?.(); return; }
    current = { ms, draw, done };
    let t0 = 0;
    const step = (now) => {
      t0 ||= now;
      const t = clamp(now - t0, 0, ms);
      draw(t);
      if (t < ms) { frame = requestAnimationFrame(step); return; }
      current = null;
      done?.();
    };
    frame = requestAnimationFrame(step);
  }
  // Finish everything that is playing, immediately.
  function skip() {
    if (!current) return;
    const { ms, draw, done } = current;
    cancelAnimationFrame(frame);
    current = null;
    fast = true;
    draw(ms);
    done?.();
    fast = false;
  }

  // Draw the destination once, then slide and cross-fade between the two pictures.
  function fly(to, faded, done) {
    if (alike(cam, to) && alike(ground.cam, to) && ground.dim === faded) { look(to); done?.(); return; }
    const from = cam, out = to.k > from.k;
    dim = faded;
    paint(spare, to);
    spare.canvas.style.opacity = 0;
    ground.canvas.style.zIndex = 0;
    spare.canvas.style.zIndex = 1;
    animate(FLY, (t) => {
      const e = ease(t / FLY);
      const k = from.k * (to.k / from.k) ** e;
      const m = Math.abs(to.k - from.k) < 1e-6 ? e : (k - from.k) / (to.k - from.k);
      spare.canvas.style.opacity = out ? clamp(e / 0.35) : clamp((e - 0.3) / 0.7);
      look(e === 1 ? to : { x: mix(from.x, to.x, m), y: mix(from.y, to.y, m), k });
    }, () => {
      [ground, spare] = [spare, ground];
      spare.cam = null;
      spare.canvas.style.opacity = 0;
      done?.();
    });
  }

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
    el('path', { d: `M0 0C-3-7-13-12-13-${HEAD}A13 13 0 1 1 13-${HEAD}C13-12 3-7 0 0Z`, fill: f.color }, item.g);
    el('text', { y: -HEAD, 'text-anchor': 'middle', dy: '0.35em', class: 'initials' }, item.g).textContent = f.initials;
    label(item.g, f.name, 16);
  }
  function drawStation(station, people) {
    const p = at(station);
    const item = pin('meet', p, 0);
    el('circle', { r: 16, class: 'halo' }, item.g);
    el('circle', { r: 6.5, class: 'core' }, item.g);
    // Put the name on whichever side has fewer friends' pins close by.
    const near = people.filter((q) => Math.abs(q.x - p.x) < 110 * cam.k && Math.abs(q.y - p.y) < 100 * cam.k);
    const above = near.filter((q) => q.y < p.y).length;
    label(item.g, station.name, above > near.length - above ? 37 : -25);
    return item;
  }

  function clear() {
    cancelAnimationFrame(frame);
    // If a flight was interrupted, carry on from whichever picture is more complete.
    if (current && spare.cam && Number(spare.canvas.style.opacity) > 0.5) [ground, spare] = [spare, ground];
    ground.canvas.style.opacity = 1;
    spare.canvas.style.opacity = 0;
    spare.cam = null;
    current = null;
    pins = [];
    scene = null;
    routes.replaceChildren();
    overlay.replaceChildren();
    wipe();
  }
  function wipe() {
    const { ctx, canvas } = spread;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.style.transform = '';
    canvas.classList.remove('settled');
  }

  // Show the starting points only. Someone who has zoomed in stays there, unless the new pin is out of sight.
  function showPeople(friends, added) {
    if (scene) manual = false;
    clear();
    friends.forEach(person);
    focus = HOME;
    if (manual && added) {
      const p = toScreen(at(added)), { w, h } = size();
      if (p.x < insets().left || p.x > w || p.y < 0 || p.y > h - insets().bottom) manual = false;
    }
    if (manual) { dim = false; redraw(); } else fly(fit(HOME), false);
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

  // Lines growing from each pin along every road at one speed, branching at each junction.
  // Each frame draws only the newly covered stretch.
  function grow(friends) {
    const { ctx } = spread, inView = visible(cam);
    const fronts = friends.map((f) => ({ color: f.color, branches: f.branches.filter(inView), next: 0, live: [] }));
    let before = 0;
    spread.cam = cam;
    aim(ctx, cam);
    ctx.lineWidth = clamp(0.5, 1.1 * cam.k, 3 * cam.k);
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
    manual = false;
    const starts = friends.map((f) => at(f.place));
    focus = [...starts, spot, at(station)];
    for (const { route: r } of friends) for (let i = 0; i < r.length; i += 2) focus.push({ x: r[i], y: r[i + 1] });
    friends.forEach(person);
    const mine = scene = { friends, starts, spot };
    const next = (fn) => () => { if (scene === mine) fn(); };

    fly(fit(focus), true, next(() => {
      const advance = grow(friends);
      animate(SPREAD, (t) => advance(reach * (t / SPREAD)), next(() => {
        scene.settled = true;
        const mid = pin('middle', spot, 0);
        el('circle', { r: 6 }, mid.g);
        animate(PAUSE, (t) => { mid.s = easeOut(clamp(t / 250)); place(mid); }, next(() => {
          spread.canvas.classList.add('settled');
          const lines = friends.map((f) => drawRoute(f.route, f.color, ''));
          animate(TRACE, (t) => lines.forEach((l) => l.show(ease(t / TRACE))), next(() => arrive(station, onward, () => { mine.done = true; done(); })));
        }));
      }));
    }));
  }

  function arrive(station, onward, done) {
    scene.hop?.remove();
    if (scene.meet) { scene.meet.g.remove(); pins = pins.filter((p) => p !== scene.meet); }
    scene.hop = drawRoute(onward, INK, 'onward');
    scene.meet = drawStation(station, scene.starts);
    const { hop, meet } = scene;
    animate(HOP, (t) => {
      hop.show(ease(clamp(t / (HOP * 0.7))));
      meet.s = easeOut(clamp((t / HOP - 0.5) / 0.5));
      place(meet);
    }, done);
  }

  // Swap to one of the other nearby stations without replaying everything.
  function switchStation(station, onward) {
    if (scene?.meet) arrive(station, onward);
  }

  /* ---------- zooming, panning and placing ---------- */

  const local = (e) => { const box = svg.getBoundingClientRect(); return { x: e.clientX - box.left, y: e.clientY - box.top }; };
  const toMap = (p) => { const { w, h } = size(); return { x: cam.x + (p.x - w / 2) * cam.k, y: cam.y + (p.y - h / 2) * cam.k }; };
  const people = () => pins.filter((p) => p.g.classList.contains('person'));
  const personAt = (p) => {
    let hit = -1, best = 22;
    people().forEach((q, i) => {
      const s = toScreen(q), d = Math.hypot(s.x - p.x, s.y - HEAD * 0.8 - p.y);
      if (d <= best) { best = d; hit = i; } // on a tie, the later pin is the one drawn on top
    });
    return hit;
  };
  // A spot on the map as a place, snapping to a station when the pointer is right on one.
  function placeAt(p) {
    const q = toMap(p);
    let near = null, best = 12 * cam.k;
    for (const s of stops) {
      const d = Math.hypot(s.x - q.x, s.y - q.y);
      if (d < best) { best = d; near = s.station; }
    }
    return near ? { label: near.name, lat: near.lat, lng: near.lng } : { label: 'Pinned on map', pinned: true, ...unproject(q.x, q.y) };
  }

  // Gestures wait until the animation has finished; a camera flight just jumps to its end.
  function ready() {
    if (scene && !scene.done) return false;
    if (current) skip();
    return true;
  }
  const limit = (c) => ({
    x: clamp(c.x, 0, VIEW.w), y: clamp(c.y, 0, VIEW.h), k: clamp(c.k, CLOSEST, Math.max(fit(HOME).k, CLOSEST)),
  });
  // Where the camera must be to zoom by a factor while the point under the pointer stays put.
  function zoomed(factor, p) {
    const { w, h } = size(), q = toMap(p);
    const { k } = limit({ ...cam, k: cam.k * factor });
    return limit({ x: q.x - (p.x - w / 2) * k, y: q.y - (p.y - h / 2) * k, k });
  }
  function move(c) {
    manual = true;
    look(limit(c));
    redrawSoon();
  }

  // Redraw sharply at the current camera. While a gesture runs, this happens a few times a second.
  let timer = 0;
  function redrawSoon() {
    timer ||= setTimeout(() => { timer = 0; redraw(); }, 110);
  }
  function redraw() {
    if (current || (scene && !scene.done)) return;
    paint(ground, cam);
    look(cam);
    if (scene) repaintSpread();
  }
  function repaintSpread() {
    wipe();
    grow(scene.friends)(Infinity);
    spread.canvas.classList.add('settled');
  }

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!ready()) return;
    const step = e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? 0.012 : 0.003);
    move(zoomed(Math.exp(clamp(step, -0.6, 0.6)), local(e)));
  }, { passive: false });

  function zoomBy(factor) {
    if (!ready()) return;
    const { w, h } = size(), cover = insets(), from = cam;
    const p = { x: (w + cover.left) / 2, y: (h - cover.bottom) / 2 };
    const to = zoomed(factor, p);
    manual = true;
    animate(220, (t) => {
      const e = easeOut(t / 220), k = from.k * (to.k / from.k) ** e;
      const f = Math.abs(to.k - from.k) < 1e-9 ? e : (k - from.k) / (to.k - from.k);
      look(e === 1 ? to : { x: mix(from.x, to.x, f), y: mix(from.y, to.y, f), k });
    }, redraw);
  }
  function resetView() {
    if (!ready()) return;
    manual = false;
    fly(fit(focus), dim, () => { if (scene) repaintSpread(); });
  }

  const touches = new Map();
  let dragged = false, held = null;
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const p = local(e);
    if (!touches.size) dragged = false;
    touches.set(e.pointerId, p);
    svg.setPointerCapture(e.pointerId);
    const hit = scene || touches.size > 1 ? -1 : personAt(p);
    const item = people()[hit], tip = item && toScreen(item);
    held = item ? { index: hit, item, dx: tip.x - p.x, dy: tip.y - p.y } : null;
  });
  svg.addEventListener('pointermove', (e) => {
    const p = local(e), was = touches.get(e.pointerId);
    if (!was) { svg.classList.toggle('over-pin', !scene && e.pointerType === 'mouse' && personAt(p) >= 0); return; }
    if (!dragged && touches.size === 1 && Math.hypot(p.x - was.x, p.y - was.y) < 5) return;
    if (!ready()) return;
    dragged = true;
    svg.classList.add('dragging');
    if (held) {
      Object.assign(held.item, toMap({ x: p.x + held.dx, y: p.y + held.dy }));
      place(held.item);
      touches.set(e.pointerId, p);
      return;
    }
    if (touches.size === 1) {
      touches.set(e.pointerId, p);
      move({ ...cam, x: cam.x - (p.x - was.x) * cam.k, y: cam.y - (p.y - was.y) * cam.k });
      return;
    }
    const other = [...touches].find(([id]) => id !== e.pointerId)[1];
    const gap = (a, b) => Math.max(20, Math.hypot(a.x - b.x, a.y - b.y));
    const before = { x: (was.x + other.x) / 2, y: (was.y + other.y) / 2 }, after = { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 };
    touches.set(e.pointerId, p);
    const c = zoomed(gap(was, other) / gap(p, other), before);
    move({ ...c, x: c.x - (after.x - before.x) * c.k, y: c.y - (after.y - before.y) * c.k });
  });
  const release = (e) => {
    if (!touches.delete(e.pointerId)) return;
    if (held && dragged) {
      const { index, item } = held;
      if (e.type === 'pointerup') onMove(index, placeAt(toScreen(item)));
      else onMove(index, null);
    }
    held = null;
    if (!touches.size) svg.classList.remove('dragging');
  };
  svg.addEventListener('pointerup', release);
  svg.addEventListener('pointercancel', release);

  svg.addEventListener('click', (e) => {
    if (dragged || personAt(local(e)) >= 0) return;
    if (current && !scene) skip();
    onPick(placeAt(local(e)));
  });
  svg.addEventListener('contextmenu', (e) => {
    const hit = personAt(local(e));
    if (hit < 0) return;
    e.preventDefault();
    onUnpin(hit);
  });

  function resize() {
    const { w, h } = size(), r = ratio = dpr();
    for (const { canvas } of [ground, spare, spread]) {
      canvas.width = Math.round(w * r);
      canvas.height = Math.round(h * r);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
  }
  // Redraw everything where it stands, for a new window size, the road data or the web font arriving.
  function refresh(sized) {
    skip();
    if (sized || ratio !== dpr()) resize();
    const c = manual ? limit(cam) : fit(focus);
    paint(ground, c);
    look(c);
    if (scene?.settled) repaintSpread();
  }
  resize();
  cam = fit(HOME);
  paint(ground, cam);
  look(cam);
  let last = size();
  new ResizeObserver(() => {
    const now = size();
    if (now.w === last.w && now.h === last.h) return;
    last = now;
    refresh(true);
  }).observe(wrap);
  // Pixel scaling can change without a resize, such as when the window moves to another monitor.
  const watchScaling = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
    refresh(true);
    watchScaling();
  }, { once: true });
  watchScaling();
  document.fonts?.ready.then(() => { if (!current) refresh(false); });

  return {
    showPeople, play, skip, switchStation, zoomBy, resetView,
    setRoads(net) {
      const cells = new Map();
      net.lines.forEach((l, e) => {
        const kind = net.kind[e], id = `${kind} ${Math.floor(l[0] / CELL)} ${Math.floor(l[1] / CELL)}`;
        let c = cells.get(id);
        if (!c) cells.set(id, c = { kind, path: new Path2D(), x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
        for (let i = 0; i < l.length; i += 2) {
          if (i) c.path.lineTo(l[i], l[i + 1]); else c.path.moveTo(l[0], l[1]);
          c.x0 = Math.min(c.x0, l[i]); c.x1 = Math.max(c.x1, l[i]);
          c.y0 = Math.min(c.y0, l[i + 1]); c.y1 = Math.max(c.y1, l[i + 1]);
        }
      });
      roads = [...cells.values()];
      refresh(false);
    },
  };
}
