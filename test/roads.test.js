import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { branches, decode, distanceTo, encode, meet, route, snap, spreadFrom } from '../js/roads.js';
import { createPlanner } from '../js/planner.js';
import { KM } from '../js/geo.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);
const lengthOf = (l) => { let s = 0; for (let i = 2; i < l.length; i += 2) s += Math.hypot(l[i] - l[i - 2], l[i + 1] - l[i - 1]); return s; };

// A 5 x 5 street grid, blocks 10 units wide.
function grid() {
  const nodes = [], edges = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) nodes.push([x * 10, y * 10]);
  const add = (a, b) => edges.push({ a, b, kind: 3, pts: [nodes[a], nodes[b]] });
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
    if (x < 4) add(y * 5 + x, y * 5 + x + 1);
    if (y < 4) add(y * 5 + x, y * 5 + x + 5);
  }
  return decode(encode({ nodes, edges }));
}

test('on a grid, two people meet halfway along the shortest route', () => {
  const net = grid();
  const a = spreadFrom(net, snap(net, { x: 3, y: 0 })), b = spreadFrom(net, snap(net, { x: 40, y: 34 }));
  const spot = meet(net, [a, b]);
  close(spot.reach, (37 + 34) / 2, 0.15, 'half of the street distance');
  for (const s of [a, b]) close(lengthOf(route(net, s, spot.edge, spot.along)), spot.reach, 0.15);
});

test('people on the same road, and at the same place', () => {
  const net = grid();
  const at = (x) => spreadFrom(net, snap(net, { x, y: 0 }));
  const spot = meet(net, [at(1), at(7)]);
  close(spot.reach, 3, 0.11); close(spot.x, 4, 0.11);
  close(lengthOf(route(net, at(1), spot.edge, spot.along)), 3, 0.11);
  close(meet(net, [at(5), at(5)]).reach, 0, 0.11);
});

test('branches cover each road once, up to the reach', () => {
  const net = grid();
  const s = spreadFrom(net, snap(net, { x: 20, y: 20 }));
  close(branches(net, s, 1000).reduce((t, b) => t + b.len, 0), 400, 0.01, 'whole grid');
  close(branches(net, s, 5).reduce((t, b) => t + b.len, 0), 20, 0.01, 'four arms of 5');
  for (const b of branches(net, s, 13)) { close(lengthOf(b.line), b.len, 0.01); assert.ok(b.t + b.len <= 13.001); }
});

const buf = readFileSync(new URL('../js/roads.bin', import.meta.url));
const net = decode(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const plan = createPlanner(net);
const TAMPINES = { lat: 1.3456, lng: 103.9536 }, JURONG = { lat: 1.3331, lng: 103.7423 }, YISHUN = { lat: 1.4295, lng: 103.835 };

test('real network: distances match an independent Bellman-Ford', () => {
  const s = spreadFrom(net, snap(net, { x: 500, y: 300 }));
  const d = new Float64Array(net.n).fill(Infinity), e0 = s.source.edge;
  d[net.from[e0]] = s.source.along; d[net.to[e0]] = Math.min(d[net.to[e0]], net.len[e0] - s.source.along);
  for (let changed = true; changed;) {
    changed = false;
    for (let e = 0; e < net.m; e++) {
      const a = net.from[e], b = net.to[e], l = net.len[e];
      if (d[a] + l < d[b] - 1e-9) { d[b] = d[a] + l; changed = true; }
      if (d[b] + l < d[a] - 1e-9) { d[a] = d[b] + l; changed = true; }
    }
  }
  for (let i = 0; i < net.n; i++) { assert.ok(Number.isFinite(s.dist[i])); close(s.dist[i], d[i], 1e-5); }
});

test('real network: routes are continuous, right length and end at the spot', () => {
  const spreads = [TAMPINES, JURONG, YISHUN].map((p) => spreadFrom(net, snap(net, { x: (p.lng - 103.6) / 0.00045, y: (1.475 - p.lat) / 0.00045 })));
  const spot = meet(net, spreads);
  let furthest = 0;
  for (const s of spreads) {
    const r = route(net, s, spot.edge, spot.along), d = distanceTo(net, s, spot.edge, spot.along);
    close(lengthOf(r), d, 0.02);
    close(r.at(-2), spot.x, 1e-3); close(r.at(-1), spot.y, 1e-3);
    furthest = Math.max(furthest, d);
  }
  close(furthest, spot.reach, 1e-6);
});

test('a plan for two gives equal distances and sorted stations', () => {
  const p = plan([TAMPINES, JURONG]);
  const [a, b] = p.paths.map((x) => lengthOf(x.route) * KM);
  close(a, b, 0.2, 'km each');
  assert.ok(a + b > 23 && a + b < 40, `${a + b} km by road`);
  assert.ok(p.options[0].km <= p.options[1].km && p.options[1].km <= p.options[2].km);
  console.log('two:', p.options.map((o) => `${o.station.name} ${o.km.toFixed(2)}`).join(', '), a.toFixed(1), 'km each');
});

test('large groups are planned quickly', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ lat: 1.3 + 0.007 * i, lng: 103.7 + 0.012 * ((i * 7) % 20) }));
  const t = performance.now();
  const p = plan(many);
  const ms = performance.now() - t;
  console.log(`20 friends: ${ms.toFixed(0)} ms, ${p.paths.reduce((s, x) => s + x.branches.length, 0)} branches`);
  assert.equal(p.paths.length, 20);
  assert.ok(ms < 5000);
});
