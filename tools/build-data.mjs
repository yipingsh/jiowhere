// Turns raw Overpass responses into js/data.js (stations, lines, coast, water, airports).
// Usage: node tools/build-data.mjs rail.json coast.json water.json lrt.json east.json air.json sentosa.json
// To refresh the map, run these on https://overpass-turbo.eu, save each result as JSON, then run this and build-roads.mjs.
// After a new station opens, also check ROUTES below for route ids and skipped station codes.
//
// rail:  [out:json];relation["route"~"^(subway|light_rail)$"](1.22,103.6,1.46,104.05);out body;>;out body qt;
// coast: [out:json];way["natural"="coastline"](1.19,103.6,1.475,104.09);out geom;
//
// east:  [out:json];(way["railway"~"^(subway|construction)$"](1.305,103.935,1.34,103.97);node["railway"="stop"](1.305,103.935,1.34,103.97););out body geom;
// sentosa: [out:json];relation["route"="monorail"](1.24,103.8,1.27,103.84);out body geom;
// lrt:   [out:json];relation["type"="route"]["name"~"LRT"](1.33,103.73,1.43,103.93);out body;>;out body qt;
//
// The rest start with: [out:json][timeout:60];area["ISO3166-1"="SG"][admin_level=2]->.a;
// water: (way(area.a)["natural"="water"];relation(area.a)["natural"="water"];way(area.a)["waterway"~"^(river|canal)$"];);out body geom qt;
// major: way(area.a)["highway"~"^(motorway|trunk|primary|secondary|tertiary)(_link)?$"];out body geom qt;
// minor: way(area.a)["highway"~"^(residential|unclassified|living_street)$"];out body geom qt;
// air:   way(area.a)["aeroway"~"^(runway|taxiway)$"];out body geom qt;
import { readFileSync, writeFileSync } from 'node:fs';
import { inSingapore, project } from '../js/geo.js';

const [railPath, coastPath, waterPath, lrtPath, eastPath, airPath, sentosaPath] = process.argv.slice(2);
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

// Stretches that OpenStreetMap's route relations do not include yet. Ways run in order from an existing
// station; "-" means against the direction they are mapped in. Drop these once the relations have them.
const EXTENSIONS = [
  { line: 'TEL', from: 'Bayshore', ways: [-1296061288, -1388559110, -1388559119, 1388559120],
    stops: { 'Bedok South': [12853507550, 'TE30'], 'Sungei Bedok': [12853507543, 'TE31'] } },
  { line: 'DTL', from: 'Expo', ways: [1388559109, 1388559113, -1388559115],
    stops: { Xilin: [12853507533, 'DT36'], 'Sungei Bedok': [12853507556, 'DT37'] } },
];

const lines = {};
const tracks = {};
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
      (tracks[r.line] ??= []).push(w.nodes.map((id) => xy(nodes.get(id))));
    }
  }
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const outStations = [...stations.values()].map(({ name, codes, pts }) => ({
  name, codes, lat: round(mean(pts.map((p) => p[0])), 5), lng: round(mean(pts.map((p) => p[1])), 5),
}));

// Tracks run on past the last station into depots and turnbacks. Cut each loose end back to its station.
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function nearestOn(pts, p) {
  let best = { away: Infinity };
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]], len = gap(a, b) ** 2 || 1;
    const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len));
    const at = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], away = gap(at, p);
    if (away < best.away) best = { away, at, i };
  }
  return best;
}
const after = (pts, p) => { const { at, i } = nearestOn(pts, p); return [at, ...pts.slice(i)]; };
const touches = (a, b) => gap(a, b) < 1e-6;
for (const [key, ways] of Object.entries(tracks)) {
  const stops = outStations.filter((s) => s.codes.some((c) => c.line === key)).map((s) => ({ name: s.name, at: xy({ lat: s.lat, lon: s.lng }) }));
  const loose = (p) => ways.flatMap((w) => [w[0], w.at(-1)]).filter((q) => touches(p, q)).length === 1;
  for (const end of ways.flatMap((w) => [w[0], w.at(-1)]).filter(loose)) {
    // Follow the track inwards for up to 3 km, remembering where it comes closest to the end station.
    const stop = stops.reduce((a, b) => (gap(b.at, end) < gap(a.at, end) ? b : a));
    const chain = [];
    let p = end, run = 0, best = { away: Infinity };
    while (run < 60) {
      const next = ways.filter((w) => !chain.includes(w) && (touches(w[0], p) || touches(w.at(-1), p)));
      if (next.length !== 1) break;
      const w = next[0];
      if (!touches(w[0], p)) w.reverse();
      chain.push(w);
      const near = nearestOn(w, stop.at);
      if (near.away < best.away) best = { away: near.away, n: chain.length - 1 };
      p = w.at(-1);
      run += w.reduce((s, q, i) => s + (i ? gap(q, w[i - 1]) : 0), 0);
    }
    if (best.away > 3) throw new Error(`${key}: loose end near ${stop.name} never reaches it`);
    for (const w of chain.slice(0, best.n)) ways.splice(ways.indexOf(w), 1);
    ways[ways.indexOf(chain[best.n])] = after(chain[best.n], stop.at);
  }
  lines[key].d = ways.map((w) => path(simplify(w, 0.15))).join('');
}

const east = new Map(load(eastPath).map((e) => [e.id, e]));
for (const { line, from, ways, stops } of EXTENSIONS) {
  const start = outStations.find((s) => s.name === from);
  const added = Object.entries(stops).map(([name, [id, code]]) => {
    const { lat, lon } = east.get(id);
    return { name, codes: [{ code, line }], lat: round(lat, 5), lng: round(lon, 5) };
  });
  let track = ways.flatMap((id) => { const g = east.get(Math.abs(id)).geometry.map(xy); return id < 0 ? g.reverse() : g; });
  track = after(track, xy({ lat: start.lat, lon: start.lng }));
  track = after(track.reverse(), xy({ lat: added.at(-1).lat, lon: added.at(-1).lng })).reverse();
  lines[line].d += path(simplify(track, 0.15));
  for (const s of added) {
    const known = outStations.find((o) => o.name === s.name);
    if (known) known.codes.push(...s.codes); else outStations.push(s);
  }
}

// The Sentosa Express is drawn but never suggested, so it stays out of LINES and STATIONS.
// The route towards Beach is enough, since the way back runs alongside.
const express = load(sentosaPath).find((e) => e.type === 'relation' && e.tags.to === 'Beach').members;
const sentosa = {
  color: '#718571',
  d: express.filter((m) => m.type === 'way').map((m) => path(simplify(m.geometry.map(xy), 0.05))).join(''),
  stops: express.filter((m) => m.type === 'node').map((m) => { const [x, y] = xy(m); return { x: round(x), y: round(y) }; }),
};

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
const rings = stitch(load(coastPath).map((w) => w.geometry), false);
const inside = ([x, y], ring) => ring.reduce((hit, p, n) => {
  const q = ring[(n + 1) % ring.length];
  return p[1] > y !== q[1] > y && x < ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]) + p[0] ? !hit : hit;
}, false);
// Pulau Tekong is a military island with no stations, so leave it off.
const middleOfTekong = project(1.41, 104.05);
const tekong = rings.find((r) => inside([middleOfTekong.x, middleOfTekong.y], r));
// The same goes for Tekong's small neighbours, some of which belong to Johor.
const northEast = project(1.37, 104.005);
const beyondChangi = (ring) => ring.every(([x, y]) => x > northEast.x && y < northEast.y);
// Of the southern islands, keep only Sentosa and those beside it.
const southOfSentosa = project(1.245, 104).y;
const farSouth = (ring) => mean(ring.map((p) => p[1])) > southOfSentosa;
// Two islets on Malaysia's side of the border, north of Ubin and west of Tuas.
const malaysian = [[1.4277, 103.9772], [1.3154, 103.61]].map(([lat, lng]) => project(lat, lng));
const abroad = (ring) => malaysian.some((p) => inside([p.x, p.y], ring));
// Land still being reclaimed off Changi, which the street map does not show either.
const unfinished = project(1.3347, 104.0378);
const gone = rings.filter((r) => r === tekong || beyondChangi(r) || farSouth(r) || abroad(r) || inside([unfinished.x, unfinished.y], r));
const onGone = (ring) => ring.some((p) => gone.some((r) => inside(p, r)));
const area = (r) => Math.abs(r.reduce((s, p, i) => {
  const q = r[(i + 1) % r.length];
  return s + p[0] * q[1] - q[0] * p[1];
}, 0) / 2);
const kept = rings.filter((r) => !gone.includes(r) && area(r) > 6).sort((a, b) => area(b) - area(a));
// The sea walls and southern edge of Changi Naval Base, which the coastline leaves out, as the street map
// draws them. They overlap the land, so they must run the same way round or the overlap would be cut out.
const NAVAL_BASE = [
  [[1.33065,104.0322],[1.33065,104.03241],[1.3242,104.0326],[1.3242,104.03231],[1.32493,104.03185],[1.32508,104.03187],[1.32541,104.03231]],
  [[1.3187,104.02862],[1.3187,104.02904],[1.31602,104.02904],[1.31602,104.0326],[1.3155,104.03248],[1.31552,104.02866]],
  [[1.31581,104.03225],[1.31581,104.03248],[1.31114,104.0326],[1.31114,104.03231]],
  [[1.31592,104.02277],[1.31592,104.02302],[1.31147,104.02313],[1.31116,104.02348],[1.31122,104.02726],[1.31086,104.02728],[1.31076,104.02287]],
  [[1.31602,104.03239],[1.31759,104.03344],[1.31881,104.03413],[1.31889,104.03428],[1.31875,104.03445],[1.31858,104.03438],[1.31743,104.03361],[1.31606,104.03277]],
];
const turn = (r) => Math.sign(r.reduce((s, p, i) => s + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0));
const walls = NAVAL_BASE.map((s) => s.map(([lat, lon]) => xy({ lat, lon }))).map((r) => (turn(r) === turn(kept[0]) ? r : r.reverse()));
const land = kept.map((r) => path(simplify(r, 0.3)) + 'Z').join('')
  + walls.map((r) => 'M' + r.map((p) => p.map((v) => round(v, 2)).join(' ')).join('L') + 'Z').join('');

// Paved runways and taxiways on the land that is shown.
const paved = (kind) => load(airPath).filter((e) => e.tags.aeroway === kind && e.tags.surface !== 'grass')
  .map((e) => e.geometry.map(xy)).filter((line) => kept.some((r) => inside(line[0], r)))
  .map((line) => path(simplify(line, 0.15))).join('');

// Inland water: polygons (reservoirs, wide rivers) plus centre lines for narrow rivers and canals.
const inBounds = (g) => g.every((p) => inSingapore({ lat: p.lat, lng: p.lon }));
let water = '', rivers = '';
const reservoirs = new Map();
for (const e of load(waterPath)) {
  if (e.tags.waterway) {
    if (inBounds(e.geometry) && !onGone(e.geometry.map(xy)) && !/yes|culvert/.test(e.tags.tunnel ?? '')) rivers += path(simplify(e.geometry.map(xy), 0.15));
    continue;
  }
  if (e.tags.building || e.tags.water === 'wastewater') continue; // covered tanks and sewage works
  const shapes = e.type === 'way' ? stitch([e.geometry], false)
    : stitch(e.members.filter((m) => m.type === 'way' && m.geometry).map((m) => m.geometry), true);
  const big = shapes.filter((r) => area(r) > 1.2 && !onGone(r));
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
  return { name, x: round(x), y: round(y) };
});

writeFileSync(new URL('../js/data.js', import.meta.url),
  `// Generated by tools/build-data.mjs from OpenStreetMap data (ODbL). Do not edit by hand.\n` +
  `export const LINES = ${JSON.stringify(lines)};\n` +
  `export const STATIONS = ${JSON.stringify(outStations).replaceAll('},{"name"', '},\n{"name"')};\n` +
  `export const SENTOSA = ${JSON.stringify(sentosa)};\n` +
  `export const LAND = ${JSON.stringify(land)};\n` +
  `export const WATER = ${JSON.stringify(water)};\n` +
  `export const RIVERS = ${JSON.stringify(rivers)};\n` +
  `export const RUNWAYS = ${JSON.stringify(paved('runway'))};\n` +
  `export const TAXIWAYS = ${JSON.stringify(paved('taxiway'))};\n` +
  `export const RESERVOIRS = ${JSON.stringify(labels)};\n`);
console.log('reservoirs:', labels.map((l) => l.name).join(', '));
console.log(`${outStations.length} stations, ${rings.length} islands, largest areas:`,
  rings.map(area).sort((a, b) => b - a).slice(0, 5).map(Math.round));
