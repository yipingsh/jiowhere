// The map. Terrain is drawn to canvases once per camera position and moved with CSS transforms, so
// zooming never redraws the road network. Pins and highlighted routes sit on top in SVG.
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
const INK = '#17212b', SEA = '#c4dbe4', GROUND = '#f5f6f4';
// Per road class: colour, and width in map units with a floor and ceiling in screen pixels.
const ROADS = [
  { color: '#bcc4c6', w: 0.95, min: 1, max: 6 },
  { color: '#cbd1d2', w: 0.7, min: 0.8, max: 5 },
  { color: '#d6dbdb', w: 0.5, min: 0.6, max: 4 },
  { color: '#e3e6e5', w: 0.3, min: 0.35, max: 3 },
];
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// Timeline, in ms
const FLY = 850, SPREAD = 4200, PAUSE = 350, TRACE = 1500, HOP = 550;

export function createMap(wrap, { onPick, onUnpin, insets }) {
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

  const size = () => ({ w: wrap.clientWidth || 1, h: wrap.clientHeight || 1 });
  const dpr = () => Math.min(2, devicePixelRatio || 1);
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
    const { ctx, canvas } = target, { k } = c;
    target.cam = c;
    target.dim = dim;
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
    if (roads) {
      for (let i = ROADS.length - 1; i >= 0; i--) {
        const { color, w, min, max } = ROADS[i];
        ctx.strokeStyle = color;
        ctx.lineWidth = clamp(w, min * k, max * k);
        ctx.stroke(roads[i]);
      }
    }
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
    el('circle', { r: 14, fill: f.color }, item.g);
    el('text', { 'text-anchor': 'middle', dy: '0.35em', class: 'initials' }, item.g).textContent = f.initials;
    label(item.g, f.name, 30);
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

  // Show the starting points only.
  function showPeople(friends) {
    clear();
    friends.forEach(person);
    focus = HOME;
    fly(fit(HOME), false);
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
          animate(TRACE, (t) => lines.forEach((l) => l.show(ease(t / TRACE))), next(() => arrive(station, onward, done)));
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

  svg.addEventListener('click', (e) => {
    const box = svg.getBoundingClientRect(), { w, h } = size();
    const x = cam.x + (e.clientX - box.left - w / 2) * cam.k, y = cam.y + (e.clientY - box.top - h / 2) * cam.k;
    let near = null, best = 12 * cam.k;
    for (const s of stops) {
      const d = Math.hypot(s.x - x, s.y - y);
      if (d < best) { best = d; near = s.station; }
    }
    onPick(near ? { label: near.name, lat: near.lat, lng: near.lng } : { label: 'Pinned on map', ...unproject(x, y) });
  });

  svg.addEventListener('contextmenu', (e) => {
    const box = svg.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
    const people = pins.filter((p) => p.g.classList.contains('person'));
    let hit = -1, best = 22;
    people.forEach((p, i) => {
      const s = toScreen(p), d = Math.hypot(s.x - x, s.y - y);
      if (d <= best) { best = d; hit = i; } // on a tie, the later pin is the one drawn on top
    });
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
    const c = fit(focus);
    paint(ground, c);
    look(c);
    if (scene?.settled) {
      wipe();
      grow(scene.friends)(Infinity);
      spread.canvas.classList.add('settled');
    }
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
    showPeople, play, skip, switchStation,
    setRoads(net) {
      roads = ROADS.map(() => new Path2D());
      net.lines.forEach((l, e) => {
        const p = roads[net.kind[e]];
        p.moveTo(l[0], l[1]);
        for (let i = 2; i < l.length; i += 2) p.lineTo(l[i], l[i + 1]);
      });
      refresh(false);
    },
  };
}
