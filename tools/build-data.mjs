// Turns raw Overpass responses into js/data.js (stations, lines, coast, water).
// Usage: node tools/build-data.mjs rail.json coast.json water.json lrt.json
// The queries that produce those files are in the README.
import { readFileSync, writeFileSync } from 'node:fs';
import { inSingapore, project } from '../js/geo.js';

const [railPath, coastPath, waterPath, lrtPath] = process.argv.slice(2);
const load = (p) => JSON.parse(readFileSync(p, 'utf8')).elements;
const rail = [...load(railPath), ...load(lrtPath)];
const nodes = new Map(rail.filter((e) => e.type === 'node').map((e) => [e.id, e]));
const ways = new Map(rail.filter((e) => e.type === 'way').map((e) => [e.id, e]));
const rels = new Map(rail.filter((e) => e.type === 'relation').map((e) => [e.id, e]));

// One OSM route per branch. `reverse` puts stops in station-code order;
// `skip` lists code numbers reserved for stations that are not open.
const ROUTES = [
  { rel: 2312796, prefix: 'EW', line: 'EWL', name: 'East-West Line', color: '#009645' },
  { rel: 7981691, prefix: 'CG', line: 'EWL', reverse: true, start: 0, drop: ['Tanah Merah'] },
  { rel: 2312797, prefix: 'NS', line: 'NSL', name: 'North-South Line', color: '#dc241f', skip: [6] },
  { rel: 2293545, prefix: 'NE', line: 'NEL', name: 'North East Line', color: '#9016b2', skip: [2] },
  { rel: 7981667, prefix: 'CC', line: 'CCL', name: 'Circle Line', color: '#fa9e0d', reverse: true, skip: [18] },
  { rel: 7981668, prefix: 'CC', line: 'CCL', codes: { 'Marina Bay': 33, Bayfront: 34 } },
  { rel: 2313458, prefix: 'DT', line: 'DTL', name: 'Downtown Line', color: '#0354a6' },
  { rel: 9627856, prefix: 'TE', line: 'TEL', name: 'Thomson-East Coast Line', color: '#9d5b25', reverse: true, skip: [10, 21] },
  // LRT loops name every stop, because they pass their hub station twice.
  { rel: 9664084, line: 'BPL', name: 'Bukit Panjang LRT', color: '#748477', light: true, codes: {'Choa Chu Kang': 'BP1', 'South View': 'BP2', 'Keat Hong': 'BP3', 'Teck Whye': 'BP4', Phoenix: 'BP5', 'Bukit Panjang': 'BP6', Petir: 'BP7', Pending: 'BP8', Bangkit: 'BP9', Fajar: 'BP10', Segar: 'BP11', Jelapang: 'BP12', Senja: 'BP13'} },
  { rel: 2312985, line: 'SKL', name: 'Sengkang LRT', color: '#748477', light: true, codes: {Sengkang: 'STC', Compassvale: 'SE1', Rumbia: 'SE2', Bakau: 'SE3', Kangkar: 'SE4', Ranggung: 'SE5'} },
  { rel: 9663108, line: 'SKL', codes: {'Cheng Lim': 'SW1', Farmway: 'SW2', Kupang: 'SW3', Thanggam: 'SW4', Fernvale: 'SW5', Layar: 'SW6', Tongkang: 'SW7', Renjong: 'SW8'} },
  { rel: 9663919, line: 'PGL', name: 'Punggol LRT', color: '#748477', light: true, codes: {Punggol: 'PTC', Cove: 'PE1', Meridian: 'PE2', 'Coral Edge': 'PE3', Riviera: 'PE4', Kadaloor: 'PE5', Oasis: 'PE6', Damai: 'PE7'} },
  { rel: 9663920, line: 'PGL', codes: {'Sam Kee': 'PW1', 'Teck Lee': 'PW2', 'Punggol Point': 'PW3', Samudera: 'PW4', Nibong: 'PW5', Sumang: 'PW6', 'Soo Teck': 'PW7'} },
];

const lines = {};
const stations = new Map();
const round = (n, d = 1) => +n.toFixed(d);

function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts.at(-1)];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let max = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = len < 1e-9
      ? Math.hypot(p[0] - a[0], p[1] - a[1])
      : Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len;
    if (d > max) { max = d; idx = i; }
  }
  if (max <= tol) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), tol).slice(0, -1), ...simplify(pts.slice(idx), tol)];
}
const xy = (n) => { const p = project(n.lat, n.lon); return [p.x, p.y]; };
const path = (pts) => 'M' + pts.map((p) => p.map((v) => round(v)).join(' ')).join('L');

for (const r of ROUTES) {
  const rel = rels.get(r.rel);
  const line = (lines[r.line] ??= { name: r.name, color: r.color, light: r.light, d: '' });
  let stops = rel.members.filter((m) => /stop/.test(m.role)).map((m) => nodes.get(m.ref));
  if (r.reverse) stops = stops.reverse();
  let n = 0;
  const done = new Set();
  for (const s of stops) {
    const name = (s.tags['name:en'] || s.tags.name).replace(/ - .*/, '');
    if (done.has(name)) continue;
    done.add(name);
    if (r.drop?.includes(name)) continue;
    if (r.codes && !r.codes[name]) continue;
    do n++; while (r.skip?.includes(n));
    const known = stations.has(name), code = r.codes?.[name] ?? n;
    const st = stations.get(name) ?? { name, codes: [], pts: [] };
    st.codes.push({ code: r.light || r.prefix === undefined ? code : r.prefix + code, line: r.line });
    if (!known || r.prefix) st.pts.push([s.lat, s.lon]);
    stations.set(name, st);
  }
  for (const m of rel.members) {
    if (m.type !== 'way' || /platform/.test(m.role)) continue;
    const w = ways.get(m.ref);
    if (w?.tags?.railway && w.tags.railway !== 'platform') {
      line.d += path(simplify(w.nodes.map((id) => xy(nodes.get(id))), 0.15));
    }
  }
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const outStations = [...stations.values()].map(({ name, codes, pts }) => ({
  name, codes, lat: round(mean(pts.map((p) => p[0])), 5), lng: round(mean(pts.map((p) => p[1])), 5),
}));

// Stitch coastline ways into closed island rings; the Johor mainland never closes, so it drops out.
const same = (a, b) => a.lat === b.lat && a.lon === b.lon;
function stitch(geometries, mayReverse) {
  const open = geometries.map((g) => [...g]), closed = [];
  while (open.length) {
    const ring = open.pop();
    while (!same(ring[0], ring.at(-1))) {
      const end = ring.at(-1);
      const i = open.findIndex((g) => same(g[0], end) || (mayReverse && same(g.at(-1), end)));
      if (i < 0) break;
      const [g] = open.splice(i, 1);
      ring.push(...(same(g[0], end) ? g : g.reverse()).slice(1));
    }
    if (ring.length > 3 && same(ring[0], ring.at(-1))) closed.push(ring.map(xy));
  }
  return closed;
}
const coast = load(coastPath).map((w) => w.geometry);
const rings = stitch(coast, false);

// Johor's coast runs off the edge of the data, so join the stretches and close them out of view.
const used = new Set(), stretches = [];
for (const first of coast) {
  if (used.has(first) || coast.some((g) => g !== first && same(g.at(-1), first[0]))) continue;
  const run = [...first];
  used.add(first);
  for (let g; (g = coast.find((c) => !used.has(c) && same(c[0], run.at(-1))));) { used.add(g); run.push(...g.slice(1)); }
  if (!same(run[0], run.at(-1)) && Math.max(...run.map((p) => p.lat)) > 1.4) stretches.push(run);
}
const corner = (lat, lon) => { const p = project(lat, lon); return [p.x, p.y]; };
stretches.sort((a, b) => a[0].lon - b[0].lon);
// Beyond the data: a rough outline of the coast to the west, then well out of view.
let west = [[1.56, 103.36], [1.48, 103.39], [1.40, 103.41], [1.335, 103.437], [1.295, 103.475], [1.268, 103.503], [1.274, 103.522],
  [1.302, 103.533], [1.318, 103.552], [1.332, 103.561], [1.336, 103.580], [1.3454, 103.595]].map(([lat, lon]) => corner(lat, lon));
for (let n = 0; n < 3; n++) { // round the corners
  west = [west[0], ...west.slice(1).flatMap((b, k) => {
    const a = west[k];
    return [[a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]];
  }), west.at(-1)];
}
const beyond = [corner(1.36, 104.29), corner(1.6, 104.6), corner(2.2, 104.6), corner(2.2, 103)];
const johor = path([...west, ...stretches.flatMap((g) => simplify(g.map(xy), 0.3)), ...beyond]) + 'Z';
const area = (r) => Math.abs(r.reduce((s, p, i) => {
  const q = r[(i + 1) % r.length];
  return s + p[0] * q[1] - q[0] * p[1];
}, 0) / 2);
const land = rings.filter((r) => area(r) > 6).sort((a, b) => area(b) - area(a))
  .map((r) => path(simplify(r, 0.3)) + 'Z').join('');

// Inland water: polygons (reservoirs, wide rivers) plus centre lines for narrow rivers and canals.
const inBounds = (g) => g.every((p) => inSingapore({ lat: p.lat, lng: p.lon }));
let water = '', rivers = '';
const reservoirs = new Map();
for (const e of load(waterPath)) {
  if (e.tags.waterway) {
    if (inBounds(e.geometry) && !/yes|culvert/.test(e.tags.tunnel ?? '')) rivers += path(simplify(e.geometry.map(xy), 0.15));
    continue;
  }
  const shapes = e.type === 'way' ? stitch([e.geometry], false)
    : stitch(e.members.filter((m) => m.type === 'way' && m.geometry).map((m) => m.geometry), true);
  const big = shapes.filter((r) => area(r) > 1.2);
  water += big.map((r) => path(simplify(r, 0.12)) + 'Z').join('');
  const largest = big.sort((a, b) => area(b) - area(a))[0];
  if (largest && /Reservoir$/.test(e.tags.name ?? '') && area(largest) > 100) {
    const old = reservoirs.get(e.tags.name);
    if (!old || area(old) < area(largest)) reservoirs.set(e.tags.name, largest);
  }
}
// Label each reservoir at the inside point furthest from its shore.
function middleOf(ring) {
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best = [0, 0, -1];
  for (let i = 1; i < 30; i++) for (let j = 1; j < 30; j++) {
    const x = x0 + ((x1 - x0) * i) / 30, y = y0 + ((y1 - y0) * j) / 30;
    let inside = false, near = Infinity;
    ring.forEach((p, n) => {
      const q = ring[(n + 1) % ring.length];
      if (p[1] > y !== q[1] > y && x < ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]) + p[0]) inside = !inside;
      near = Math.min(near, Math.hypot(p[0] - x, p[1] - y));
    });
    if (inside && near > best[2]) best = [x, y, near];
  }
  return best;
}
const labels = [...reservoirs].map(([name, ring]) => {
  const [x, y] = middleOf(ring);
  return { name, x: round(x), y: round(y), size: Math.round(Math.sqrt(area(ring))) };
});

writeFileSync(new URL('../js/data.js', import.meta.url),
  `// Generated by tools/build-data.mjs from OpenStreetMap data (ODbL). Do not edit by hand.\n` +
  `export const LINES = ${JSON.stringify(lines)};\n` +
  `export const STATIONS = ${JSON.stringify(outStations).replaceAll('},{"name"', '},\n{"name"')};\n` +
  `export const LAND = ${JSON.stringify(land)};\n` +
  `export const JOHOR = ${JSON.stringify(johor)};\n` +
  `export const WATER = ${JSON.stringify(water)};\n` +
  `export const RIVERS = ${JSON.stringify(rivers)};\n` +
  `export const RESERVOIRS = ${JSON.stringify(labels)};\n`);
console.log('reservoirs:', labels.map((l) => l.name).join(', '));
console.log(`${outStations.length} stations, ${rings.length} islands, largest areas:`,
  rings.map(area).sort((a, b) => b - a).slice(0, 5).map(Math.round));
