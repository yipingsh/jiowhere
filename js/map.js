// The map, from the bottom up: land, water and roads (a Picture, redrawn only once the camera settles);
// train lines, stations and street tiles (cheap, so redrawn every frame); the coloured spread; and pins
// and routes in SVG.
import { LAND, LINES, RESERVOIRS, RIVERS, RUNWAYS, SENTOSA, STATIONS, TAXIWAYS, WATER } from './data.js';
import { VIEW, project, unproject } from './geo.js';
import { createPicture } from './picture.js';
import { createTiles } from './tiles.js';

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
const INK = '#17212b', SEA = '#c4dbe4', GROUND = '#f5f6f4', RUNWAY = '#c9cfd1', TAXIWAY = '#dce0e0';
// Per road class: colour, and width in map units with a floor and ceiling in screen pixels.
const ROADS = [
  { color: '#bcc4c6', w: 0.95, min: 1, max: 6 },
  { color: '#cbd1d2', w: 0.7, min: 0.8, max: 5 },
  { color: '#d6dbdb', w: 0.5, min: 0.6, max: 4 },
  { color: '#e3e6e5', w: 0.3, min: 0.35, max: 3 },
];
const CLOSEST = 0.008;  // map units per pixel at full zoom, about 0.4 m
const NAMES = 0.42;     // closer than this, reservoirs are named
const STREETS = 0.14;   // closer than this, street-level tiles take over
const HEAD = 23;        // how far a pin's round head sits above its tip, in pixels
const CELL = 60;        // roads are grouped into squares this size, so only those in view are drawn
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// Timeline, in ms
const FLY = 850, SPREAD = 4200, PAUSE = 350, TRACE = 1500, HOP = 550;

export function createMap(wrap, { onPick, onAdd, onMove, onUnpin, onDetail, insets }) {
  const svg = wrap.querySelector('svg');
  const layer = (canvas) => ({ canvas, ctx: canvas.getContext('2d'), cam: null });
  const live = layer(wrap.querySelector('.live')), spread = layer(wrap.querySelector('.spread')), tips = layer(wrap.querySelector('.tips'));
  const ground = createPicture(wrap.querySelector('.ground'), { background: SEA, steps: groundSteps, detail: 2600 });
  const trail = createPicture(wrap.querySelector('.trail'), { steps: trailSteps, detail: 1600 });
  const land = new Path2D(LAND), water = new Path2D(WATER), rivers = new Path2D(RIVERS), runways = new Path2D(RUNWAYS), taxiways = new Path2D(TAXIWAYS);
  const tiles = createTiles(land, () => { dirty = true; wake(); });
  // The Sentosa Express is only for show: its stops cannot be picked or suggested.
  const rail = [{ ...SENTOSA, light: true }, ...Object.values(LINES)].map(({ d, color, light }) => ({ path: new Path2D(d), color, light }));
  const stops = STATIONS.map((s) => ({ ...at(s), station: s, big: s.codes.length > 1 }));
  let roads = [];

  const routes = el('g', { class: 'routes' }, svg);
  const overlay = el('g', {}, svg);

  let cam = null;      // { x, y, k }: centre in map units, and map units per CSS pixel
  let focus = HOME;
  let dim = 0;         // how far rail lines are faded behind the spreading lines, 0 to 1
  let streets = 0;     // how far street tiles are faded in, 0 to 1
  let detailed = null;
  let glide = null;    // a zoom in progress: { k, p, q } keeps map point q under screen point p
  let flying = false;
  let movedAt = -1e9;  // when the camera last moved by hand
  let turnedAt = -1e9; // when the wheel last turned
  let dirty = false, ticking = 0, ticked = 0;
  let frame = 0;
  let current = null;  // the running animation, so it can be finished early
  let fast = false;
  let pins = [];       // things kept at constant screen size: { g, x, y, s }
  let scene = null;
  let manual = false;  // whether the person has zoomed or panned away from the automatic view

  // The size being drawn for. It stays put while the paths play, since phones change height as the address
  // bar slides away, and catches up afterwards.
  const measure = () => ({ w: wrap.clientWidth || 1, h: wrap.clientHeight || 1 });
  let last = measure(), late = false;
  const size = () => last;
  // Match the screen's real pixels, within a sane total for very large windows.
  const dpr = () => { const { w, h } = size(); return Math.min(devicePixelRatio || 1, Math.sqrt(9e6 / (w * h))); };
  let ratio = dpr();   // the pixel scaling the canvases are currently sized for
  const alike = (a, b) => a && b && a.x === b.x && a.y === b.y && a.k === b.k;

  /* ---------- camera ---------- */

  // Centre the points in the part of the map that no panel covers.
  function fit(points, right = 0) {
    const { w, h } = size(), cover = insets();
    const home = points === HOME;
    const pad = home ? 16 : Math.min(76, w * 0.13);
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const k = Math.max((x1 - x0) / (w - cover.left - right - pad * 2), (y1 - y0) / (h - cover.bottom - pad * 2), home ? 0 : 0.06);
    const c = { x: (x0 + x1) / 2 + ((right - cover.left) / 2) * k, y: (y0 + y1) / 2 + (cover.bottom / 2) * k, k };
    // On phones the zoom buttons sit in the top right corner. Make room if a pin would end up behind them.
    const { corner } = cover, PIN = { w: 18, h: 44 };
    const hidden = corner && !home && !right && points.some((p) => w / 2 + (p.x - c.x) / k > w - corner.w - PIN.w && h / 2 + (p.y - c.y) / k < corner.h + PIN.h);
    return hidden ? fit(points, corner.w) : c;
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

  const viewOf = ({ x, y, k }) => { const { w, h } = size(); return { x0: x - (w * k) / 2, x1: x + (w * k) / 2, y0: y - (h * k) / 2, y1: y + (h * k) / 2 }; };

  // Move the camera and show it at once.
  function look(c) {
    cam = c;
    render(performance.now());
  }
  function render(now) {
    dirty = false;
    const { w, h } = size();
    ground.show(cam);
    if (trail.ready) trail.show(cam); else if (scene?.settled) shift(spread);
    if (drawLive(now)) { dirty = true; wake(); }
    routes.setAttribute('transform', `translate(${w / 2 - cam.x / cam.k} ${h / 2 - cam.y / cam.k}) scale(${1 / cam.k})`);
    routes.style.setProperty('--k', cam.k);
    pins.forEach(place);
  }

  // One loop does everything that is spread over several frames, and stops when there is nothing left.
  function wake() { ticking ||= requestAnimationFrame(tick); }
  function tick(now) {
    ticking = 0;
    const dt = Math.min(50, now - ticked);
    ticked = now;
    if (glide) step(dt);
    const wantsStreets = cam.k < STREETS * 1.2 && (!scene || manual);
    if (streets !== +wantsStreets) { streets = clamp(streets + (wantsStreets ? dt : -dt) / 250); dirty = true; }
    const moving = !!glide || flying || now - movedAt < 90, to = aimedAt();
    // Heavy drawing waits until the camera rests. Until then the last pictures are stretched to fit.
    if (!moving) {
      ground.want(to);
      if (scene?.done && trail.ready && !ground.busy) trail.want(to);
    }
    // Tiles are fetched for where a zoom is heading, once the wheel pauses.
    if (wantsStreets && !flying && now - turnedAt > 70) tiles.want(viewOf(to), to.k, ratio);
    const drawing = [ground.work(now), trail.work(now)].some(Boolean);
    if (drawing || dirty) render(now);
    if (trail.ready && spread.cam && scene?.done) wipe();
    if (drawing || moving || now - turnedAt < 90 || (streets > 0 && streets < 1)) wake();
  }
  const place = (p) => {
    const { x, y } = toScreen(p);
    p.g.setAttribute('transform', `translate(${x} ${y}) scale(${p.s})`);
  };

  /* ---------- terrain ---------- */

  const near = (list, v) => list.filter((r) => r.x1 > v.x0 && r.x0 < v.x1 && r.y1 > v.y0 && r.y0 < v.y1);

  function groundSteps(ctx, { k }, view) {
    return [
      () => {
        ctx.fillStyle = GROUND;
        ctx.fill(land);
        ctx.fillStyle = ctx.strokeStyle = SEA;
        ctx.fill(water, 'evenodd');
        ctx.lineWidth = clamp(0.4, 0.8 * k, 4 * k);
        ctx.stroke(rivers);
        ctx.strokeStyle = TAXIWAY;
        ctx.lineWidth = clamp(0.8 * k, 0.5, 1.6);
        ctx.stroke(taxiways);
        // Wider than life when zoomed out, so airports are recognisable. Square ends set them apart from roads.
        ctx.lineCap = 'butt';
        ctx.strokeStyle = RUNWAY;
        ctx.lineWidth = clamp(2.7 * k, 1.2, 5.5);
        ctx.stroke(runways);
        ctx.lineCap = 'round';
      },
      ...near(roads, view).map(({ kind, path }) => () => {
        const { color, w, min, max } = ROADS[kind];
        ctx.strokeStyle = color;
        ctx.lineWidth = clamp(w, min * k, max * k);
        ctx.stroke(path);
      }),
    ];
  }
  // Finer on small screens, where the roads are packed closer together.
  const spreadWidth = (k) => (size().w < 800 ? clamp(0.3, 0.9 * k, 3 * k) : clamp(0.5, 1.1 * k, 3 * k));
  function trailSteps(ctx, { k }, view) {
    return near(scene?.cells ?? [], view).map(({ kind, path }) => () => {
      ctx.strokeStyle = kind;
      ctx.lineWidth = spreadWidth(k);
      ctx.stroke(path);
    });
  }

  // Group lines into squares, so that only those in view are drawn and the work can be split up.
  function gather(add) {
    const cells = new Map();
    add((kind, line, trace) => {
      const id = `${kind} ${Math.floor(line[0] / CELL)} ${Math.floor(line[1] / CELL)}`;
      let c = cells.get(id);
      if (!c) cells.set(id, c = { kind, path: new Path2D(), x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
      trace(c.path);
      for (let i = 0; i < line.length; i += 2) {
        c.x0 = Math.min(c.x0, line[i]); c.x1 = Math.max(c.x1, line[i]);
        c.y0 = Math.min(c.y0, line[i + 1]); c.y1 = Math.max(c.y1, line[i + 1]);
      }
    });
    return [...cells.values()];
  }

  // Train lines, stations and street tiles. Returns whether tiles are still fading in.
  function drawLive(now) {
    const { ctx, canvas } = live, { k } = cam, view = viewOf(cam);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    aim(ctx, cam);
    const small = size().w < 800;
    ctx.globalAlpha = mix(1, 0.3, dim);
    for (const { path, color, light } of rail) {
      ctx.lineWidth = (small ? 1.8 : 2.6) * (light ? 0.7 : 1) * k;
      ctx.strokeStyle = color;
      ctx.stroke(path);
    }
    ctx.globalAlpha = mix(1, 0.55, dim);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = INK;
    ctx.lineWidth = (small ? 0.7 : 1) * k;
    ctx.beginPath();
    // Sentosa's stops are close together, so they are a little smaller. From further out, VivoCity (the
    // first) is left out because it would sit on top of HarbourFront.
    const sentosa = SENTOSA.stops.slice(k < 0.4 ? 0 : 1).map((s) => ({ ...s, scale: 0.75 }));
    for (const { x, y, big, scale = 1 } of [...sentosa, ...stops]) {
      const r = scale * clamp(big ? 0.62 : 0.42, (small ? 1.1 : 1.6) * (big ? 1.5 : 1) * k, (big ? 5 : 3.6) * k);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, 7);
    }
    ctx.fill();
    ctx.stroke();
    // Names are set in screen pixels, because browsers round very small type.
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.textAlign = 'center';
    ctx.font = '500 11.5px Figtree, system-ui, sans-serif';
    ctx.fillStyle = '#4c7585';
    // Reservoir names come in all together, and never in the opening view, however large the screen.
    const named = Math.min(NAMES, fit(HOME).k * 0.7);
    ctx.globalAlpha = clamp((named - k) / (named * 0.15));
    for (const { name, x, y } of ctx.globalAlpha ? RESERVOIRS : []) {
      const s = toScreen({ x, y }), words = name.split(' ');
      words.forEach((word, i) => ctx.fillText(word, s.x, s.y + (i - (words.length - 1) / 2 + 0.33) * 13));
    }
    // Tiles fade in with zoom, so there is no moment where the map suddenly changes.
    const alpha = streets * clamp((STREETS * 1.2 - k) / (STREETS * 0.2));
    if (detailed !== alpha > 0) onDetail(detailed = alpha > 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    return alpha > 0 && tiles.draw(ctx, view, k, ratio, alpha, now);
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

  // Travel to a view while its sharp picture is being drawn.
  function fly(to, faded, done) {
    const from = cam, shade = dim, end = +faded;
    glide = null;
    if (alike(from, to) && shade === end) { look(to); wake(); done?.(); return; }
    flying = true;
    ground.want(to);
    wake();
    animate(FLY, (t) => {
      const e = ease(t / FLY), k = from.k * (to.k / from.k) ** e;
      const m = Math.abs(to.k - from.k) < 1e-6 ? e : (k - from.k) / (to.k - from.k);
      dim = mix(shade, end, e);
      look(e === 1 ? to : { x: mix(from.x, to.x, m), y: mix(from.y, to.y, m), k });
    }, () => { flying = false; wake(); done?.(); });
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
    current = null;
    flying = false;
    trail.clear();
    pins = [];
    scene = null;
    routes.replaceChildren();
    overlay.replaceChildren();
    const now = measure();
    late = false;
    if (now.w !== last.w || now.h !== last.h) { last = now; resize(); look(cam); }
    wipe();
  }
  function blank({ ctx, canvas }) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  function wipe() {
    const { canvas } = spread;
    blank(spread);
    blank(tips);
    canvas.style.transform = '';
    canvas.classList.remove('settled');
    spread.cam = null;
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
    if (manual) { dim = 0; look(cam); wake(); } else fly(fit(HOME), false);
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
  // Finished roads are drawn once and kept. Those still growing are redrawn whole every frame on a canvas of
  // their own, because adding a little to a line each frame would leave its edges rough.
  function grow(friends) {
    const inView = visible(cam);
    const fronts = friends.map((f) => ({ color: f.color, branches: f.branches.filter(inView), next: 0, live: [] }));
    spread.cam = cam;
    aim(spread.ctx, cam);
    spread.ctx.lineWidth = spreadWidth(cam.k);
    return (now, last) => {
      blank(tips);
      aim(tips.ctx, cam);
      tips.ctx.lineWidth = spreadWidth(cam.k);
      for (const f of fronts) {
        while (f.next < f.branches.length && f.branches[f.next].t <= now) f.live.push(f.branches[f.next++]);
        for (const { ctx } of [spread, tips]) { ctx.beginPath(); ctx.strokeStyle = f.color; }
        f.live = f.live.filter((b) => {
          const growing = !last && now - b.t < b.len;
          extend((growing ? tips : spread).ctx, b.line, 0, Math.min(b.len, now - b.t));
          return growing;
        });
        spread.ctx.stroke();
        tips.ctx.stroke();
      }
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
      animate(SPREAD, (t) => advance(reach * (t / SPREAD), t === SPREAD), next(() => {
        scene.settled = true;
        const mid = pin('middle', spot, 0);
        el('circle', { r: 6 }, mid.g);
        animate(PAUSE, (t) => { mid.s = easeOut(clamp(t / 250)); place(mid); }, next(() => {
          spread.canvas.classList.add('settled');
          scene.cells = gather((put) => {
            for (const f of friends) for (const b of f.branches) put(f.color, b.line, (path) => extend(path, b.line, 0, b.len));
          });
          const lines = friends.map((f) => drawRoute(f.route, f.color, ''));
          animate(TRACE, (t) => lines.forEach((l) => l.show(ease(t / TRACE))), next(() => arrive(station, onward, () => {
            mine.done = true;
            trail.open(cam);
            wake();
            done?.();
            if (late) { late = false; last = measure(); refresh(true); }
          })));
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
  // Keep the map in reach: the further out, the closer the view is held to the whole island.
  function limit(c) {
    const home = fit(HOME), k = clamp(c.k, CLOSEST, Math.max(home.k, CLOSEST)), slack = 60 + 1400 * (1 - k / home.k);
    return {
      x: clamp(c.x, Math.max(0, home.x - slack), Math.min(VIEW.w, home.x + slack)),
      y: clamp(c.y, Math.max(0, home.y - slack), Math.min(VIEW.h, home.y + slack)), k,
    };
  }
  // Where the camera must be to zoom by a factor while the point under the pointer stays put.
  function zoomed(factor, p) {
    const { w, h } = size(), q = toMap(p);
    const { k } = limit({ ...cam, k: cam.k * factor });
    return limit({ x: q.x - (p.x - w / 2) * k, y: q.y - (p.y - h / 2) * k, k });
  }
  function move(c) {
    manual = true;
    glide = null;
    cam = limit(c);
    movedAt = performance.now();
    dirty = true;
    wake();
  }

  // Zoom smoothly by a factor around a point. Further turns of the wheel carry on from where this is heading.
  function zoomTo(factor, p) {
    manual = true;
    const from = glide?.k ?? cam.k;
    turnedAt = performance.now();
    glide = { k: limit({ ...cam, k: from * factor }).k, p, q: toMap(p) };
    if (calm.matches) { cam = aimedAt(); glide = null; dirty = true; }
    wake();
  }
  const around = ({ p, q }, k) => { const { w, h } = size(); return limit({ x: q.x - (p.x - w / 2) * k, y: q.y - (p.y - h / 2) * k, k }); };
  const aimedAt = () => (glide ? around(glide, glide.k) : cam);
  function step(dt) {
    const left = Math.log(glide.k / cam.k) * Math.exp(-dt / 75);
    if (Math.abs(left) < 0.002) { cam = aimedAt(); glide = null; } else cam = around(glide, glide.k / Math.exp(left));
    dirty = true;
  }

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!ready()) return;
    const turn = e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? 0.012 : 0.003);
    zoomTo(Math.exp(clamp(turn, -0.6, 0.6)), local(e));
  }, { passive: false });

  function zoomBy(factor) {
    if (!ready()) return;
    const { w, h } = size(), cover = insets();
    zoomTo(factor, { x: (w + cover.left) / 2, y: (h - cover.bottom) / 2 });
  }
  function resetView() {
    if (!ready()) return;
    manual = false;
    fly(fit(focus), dim > 0);
  }

  const touches = new Map();
  let dragged = false, held = null;
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const p = local(e);
    if (!touches.size) dragged = false;
    if (glide) { glide = null; wake(); }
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

  // A click places whoever has no location yet. With nobody waiting, a double click adds someone new.
  // Timed here because phones do not reliably send "dblclick".
  let tapped = null;
  svg.addEventListener('click', (e) => {
    const p = local(e), first = tapped;
    tapped = null;
    if (dragged) return;
    if (first && e.timeStamp - first.time < 400 && Math.hypot(p.x - first.x, p.y - first.y) < 24) {
      if (first.spare) onAdd(placeAt(p));
      return;
    }
    if (personAt(p) >= 0) return;
    if (current && !scene) skip();
    tapped = { ...p, time: e.timeStamp, spare: !onPick(placeAt(p)) };
  });
  svg.addEventListener('contextmenu', (e) => {
    const hit = personAt(local(e));
    if (hit < 0) return;
    e.preventDefault();
    onUnpin(hit);
  });

  function resize() {
    const { w, h } = size(), r = ratio = dpr();
    for (const { canvas } of [live, spread, tips]) {
      canvas.width = Math.ceil(w * r);
      canvas.height = Math.ceil(h * r);
      canvas.style.width = `${canvas.width / r}px`; // exactly one canvas pixel per screen pixel
      canvas.style.height = `${canvas.height / r}px`;
    }
    ground.resize(w, h, r);
    trail.resize(w, h, r);
  }
  // Redraw everything where it stands, for a new window size, the road data or the web font arriving.
  function refresh(sized) {
    skip();
    if (sized || ratio !== dpr()) resize();
    glide = null;
    cam = manual ? limit(cam) : fit(focus);
    ground.now(cam);
    if (scene?.done) {
      trail.prime();
      trail.now(cam);
    }
    look(cam);
    wake();
  }
  resize();
  cam = fit(HOME);
  ground.prime();
  ground.now(cam);
  look(cam);
  new ResizeObserver(() => {
    const now = measure();
    if (now.w === last.w && now.h === last.h) { late = false; return; }
    if (scene && !scene.done) { late = true; return; }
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
      roads = gather((put) => net.lines.forEach((l, e) => put(net.kind[e], l, (path) => {
        path.moveTo(l[0], l[1]);
        for (let i = 2; i < l.length; i += 2) path.lineTo(l[i], l[i + 1]);
      }))).sort((a, b) => b.kind - a.kind); // big roads last, so they sit on top
      ground.prime();
      refresh(false);
    },
  };
}
