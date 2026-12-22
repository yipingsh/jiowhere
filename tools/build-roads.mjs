// Turns raw Overpass road ways into the compact network file js/roads.bin.
// Usage: node tools/build-roads.mjs major.json minor.json
import { readFileSync, writeFileSync } from 'node:fs';
import { inSingapore, project } from '../js/geo.js';
import { encode } from '../js/roads.js';

const KIND = { motorway: 0, trunk: 0, primary: 1, secondary: 2, tertiary: 2 };
const seen = new Set();
const ways = process.argv.slice(2).flatMap((p) => JSON.parse(readFileSync(p, 'utf8')).elements)
  .filter((w) => !seen.has(w.id) && seen.add(w.id) && !['private', 'no', 'military'].includes(w.tags.access));

const pos = new Map(), uses = new Map();
for (const w of ways) {
  w.nodes.forEach((id, i) => {
    const g = w.geometry[i], p = project(g.lat, g.lon);
    pos.set(id, inSingapore({ lat: g.lat, lng: g.lon }) ? [p.x, p.y] : null);
    uses.set(id, (uses.get(id) ?? 0) + (i === 0 || i === w.nodes.length - 1 ? 2 : 1));
  });
}

// Split ways wherever they meet another road.
let edges = [];
for (const w of ways) {
  const kind = KIND[w.tags.highway.replace('_link', '')] ?? 3;
  let from = 0;
  for (let i = 1; i < w.nodes.length; i++) {
    if (uses.get(w.nodes[i]) < 2) continue;
    const ids = w.nodes.slice(from, i + 1);
    if (ids.every((id) => pos.get(id))) edges.push({ a: ids[0], b: ids.at(-1), kind, pts: ids.map((id) => pos.get(id)) });
    from = i;
  }
}

const touching = () => {
  const m = new Map();
  for (const e of edges) for (const id of new Set([e.a, e.b])) (m.get(id) ?? m.set(id, []).get(id)).push(e);
  return m;
};

// Keep only the biggest connected piece, so every point can reach every other.
{
  const at = touching(), done = new Set();
  let best = new Set();
  for (const id of at.keys()) {
    if (done.has(id)) continue;
    const group = new Set([id]), queue = [id];
    while (queue.length) for (const e of at.get(queue.pop())) for (const n of [e.a, e.b]) {
      if (!group.has(n)) { group.add(n); queue.push(n); }
    }
    group.forEach((n) => done.add(n));
    if (group.size > best.size) best = group;
  }
  edges = edges.filter((e) => best.has(e.a));
}

// Join edges through nodes that are just bends in one road.
{
  const at = touching(), dead = new Set();
  for (const [id, list] of at) {
    if (list.length !== 2) continue;
    const [e, f] = list;
    if (e === f || e.kind !== f.kind || e.a === e.b || f.a === f.b) continue;
    const left = e.b === id ? e.pts : [...e.pts].reverse(), right = f.a === id ? f.pts : [...f.pts].reverse();
    const a = e.b === id ? e.a : e.b, b = f.a === id ? f.b : f.a;
    if (a === b) continue;
    Object.assign(e, { a, b, pts: [...left, ...right.slice(1)] });
    dead.add(f);
    at.set(b, at.get(b).map((x) => (x === f ? e : x)));
  }
  edges = edges.filter((e) => !dead.has(e));
}

function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts.at(-1), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let max = 0, at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = len < 1e-9 ? Math.hypot(p[0] - a[0], p[1] - a[1])
      : Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len;
    if (d > max) { max = d; at = i; }
  }
  if (max <= tol) return [a, b];
  return [...simplify(pts.slice(0, at + 1), tol).slice(0, -1), ...simplify(pts.slice(at), tol)];
}

const index = new Map(), nodes = [];
const idx = (id) => { if (!index.has(id)) { index.set(id, nodes.length); nodes.push(pos.get(id)); } return index.get(id); };
const out = edges.map((e) => ({ a: idx(e.a), b: idx(e.b), kind: e.kind, pts: simplify(e.pts, 0.08) }));
const buf = encode({ nodes, edges: out });
writeFileSync(new URL('../js/roads.bin', import.meta.url), new Uint8Array(buf));
console.log(`${nodes.length} junctions, ${out.length} roads, ${out.reduce((s, e) => s + e.pts.length, 0)} points, ${(buf.byteLength / 1024).toFixed(0)} KB`);
