// The road network: loading, spreading outward from a point, and finding where the spreads meet.
// Everything is in map units (see geo.js). No DOM in here.

const Q = 50; // stored coordinates are map units x 50, about one metre

// File layout: [nodeCount, edgeCount, innerPointCount] as Uint32, then
// from[], to[] (Uint32), node x,y and inner x,y (Uint16), inner points per edge (Uint16), class per edge (Uint8).
export function encode({ nodes, edges }) {
  const inner = edges.reduce((s, e) => s + e.pts.length - 2, 0);
  const n = nodes.length, m = edges.length;
  const buf = new ArrayBuffer(12 + m * 8 + (n + inner) * 4 + m * 3);
  new Uint32Array(buf, 0, 3).set([n, m, inner]);
  const v = views(buf);
  const q = (x) => Math.max(0, Math.min(65535, Math.round(x * Q)));
  nodes.forEach((p, i) => { v.xy[i * 2] = q(p[0]); v.xy[i * 2 + 1] = q(p[1]); });
  let k = 0;
  edges.forEach((e, i) => {
    v.from[i] = e.a; v.to[i] = e.b; v.count[i] = e.pts.length - 2; v.kind[i] = e.kind;
    for (const p of e.pts.slice(1, -1)) { v.inner[k++] = q(p[0]); v.inner[k++] = q(p[1]); }
  });
  return buf;
}

function views(buf) {
  const [n, m, inner] = new Uint32Array(buf, 0, 3);
  let o = 12;
  const take = (T, len) => { const a = new T(buf, o, len); o += a.byteLength; return a; };
  return {
    from: take(Uint32Array, m), to: take(Uint32Array, m), xy: take(Uint16Array, n * 2),
    inner: take(Uint16Array, inner * 2), count: take(Uint16Array, m), kind: take(Uint8Array, m),
  };
}

export function decode(buf) {
  const v = views(buf);
  const n = v.xy.length / 2, m = v.from.length;
  const lines = new Array(m), len = new Float32Array(m), degree = new Uint32Array(n + 1);
  let k = 0;
  for (let e = 0; e < m; e++) {
    const a = v.from[e], b = v.to[e];
    const line = new Float32Array((v.count[e] + 2) * 2);
    line[0] = v.xy[a * 2] / Q; line[1] = v.xy[a * 2 + 1] / Q;
    for (let i = 2; i < line.length - 2; i++) line[i] = v.inner[k++] / Q;
    line[line.length - 2] = v.xy[b * 2] / Q; line[line.length - 1] = v.xy[b * 2 + 1] / Q;
    for (let i = 2; i < line.length; i += 2) len[e] += Math.hypot(line[i] - line[i - 2], line[i + 1] - line[i - 1]);
    lines[e] = line;
    degree[a]++; degree[b]++;
  }
  // Compressed adjacency: edges touching node i are links[start[i] .. start[i + 1]]
  const start = new Uint32Array(n + 1), links = new Uint32Array(m * 2);
  for (let i = 0; i < n; i++) start[i + 1] = start[i] + degree[i];
  const at = start.slice();
  for (let e = 0; e < m; e++) { links[at[v.from[e]]++] = e; links[at[v.to[e]]++] = e; }
  return { n, m, from: v.from, to: v.to, kind: v.kind, lines, len, start, links };
}

// Closest point on any road: { edge, along, x, y, gap }
export function snap(net, p) {
  let best = { gap: Infinity };
  for (let e = 0; e < net.m; e++) {
    const l = net.lines[e];
    let run = 0;
    for (let i = 2; i < l.length; i += 2) {
      const ax = l[i - 2], ay = l[i - 1], dx = l[i] - ax, dy = l[i + 1] - ay;
      const sq = dx * dx + dy * dy, seg = Math.sqrt(sq);
      const t = sq ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / sq)) : 0;
      const x = ax + dx * t, y = ay + dy * t, gap = Math.hypot(p.x - x, p.y - y);
      if (gap < best.gap) best = { edge: e, along: run + seg * t, x, y, gap };
      run += seg;
    }
  }
  best.along = Math.min(best.along, net.len[best.edge]);
  return best;
}

// Dijkstra from a snapped point. dist[] is road distance to every node, via[] the edge used to get there.
export function spreadFrom(net, source) {
  const dist = new Float64Array(net.n).fill(Infinity), via = new Int32Array(net.n).fill(-1);
  const heap = [], keys = [];
  const push = (node, key) => {
    let i = heap.length;
    heap.push(node); keys.push(key);
    while (i) {
      const up = (i - 1) >> 1;
      if (keys[up] <= key) break;
      heap[i] = heap[up]; keys[i] = keys[up]; i = up;
    }
    heap[i] = node; keys[i] = key;
  };
  const pop = () => {
    const top = [heap[0], keys[0]], node = heap.pop(), key = keys.pop(), size = heap.length;
    if (size) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= size) break;
        if (c + 1 < size && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= key) break;
        heap[i] = heap[c]; keys[i] = keys[c]; i = c;
      }
      heap[i] = node; keys[i] = key;
    }
    return top;
  };
  const reach = (node, d, e) => { if (d < dist[node]) { dist[node] = d; via[node] = e; push(node, d); } };
  reach(net.from[source.edge], source.along, source.edge);
  reach(net.to[source.edge], net.len[source.edge] - source.along, source.edge);
  while (heap.length) {
    const [u, d] = pop();
    if (d > dist[u]) continue;
    for (let i = net.start[u]; i < net.start[u + 1]; i++) {
      const e = net.links[i];
      reach(net.from[e] === u ? net.to[e] : net.from[e], d + net.len[e], e);
    }
  }
  return { source, dist, via };
}

// Road distance from a spread's source to a point part-way along an edge.
export function distanceTo(net, f, edge, along) {
  const d = Math.min(f.dist[net.from[edge]] + along, f.dist[net.to[edge]] + net.len[edge] - along);
  return edge === f.source.edge ? Math.min(d, Math.abs(along - f.source.along)) : d;
}

// The first spot every spread has reached: the point whose furthest friend is as near as possible.
// With two friends this is exactly where their lines first touch.
export function meet(net, spreads) {
  const step = 0.2; // about 10 m
  const candidates = [];
  let best = { reach: Infinity };
  const tryAt = (edge, along) => {
    const reach = Math.max(...spreads.map((f) => distanceTo(net, f, edge, along)));
    if (reach < best.reach) best = { edge, along, reach };
  };
  const lower = new Float64Array(net.m);
  for (let e = 0; e < net.m; e++) {
    let low = 0, ends = [0, 0];
    for (const f of spreads) {
      const a = f.dist[net.from[e]], b = f.dist[net.to[e]];
      low = Math.max(low, f.source.edge === e ? 0 : Math.min(a, b));
      ends = [Math.max(ends[0], a), Math.max(ends[1], b)];
    }
    lower[e] = low;
    ends.forEach((r, i) => { if (r < best.reach) best = { edge: e, along: i ? net.len[e] : 0, reach: r }; });
  }
  for (let e = 0; e < net.m; e++) if (lower[e] < best.reach) candidates.push(e);
  candidates.sort((a, b) => lower[a] - lower[b]);
  for (const e of candidates) {
    if (lower[e] >= best.reach) break;
    const n = Math.max(1, Math.ceil(net.len[e] / step));
    for (let i = 0; i <= n; i++) tryAt(e, (net.len[e] * i) / n);
  }
  // Then home in to well under a metre.
  const { edge, along } = best;
  for (let d = -step; d <= step; d += step / 50) tryAt(edge, Math.max(0, Math.min(net.len[edge], along + d)));
  const [x, y] = slice(net, best.edge, best.along, best.along).slice(-2);
  return { ...best, x, y };
}

// Flat [x, y, x, y...] of the part of an edge between two distances along it, in that direction.
export function slice(net, edge, a, b) {
  if (a > b) {
    const back = slice(net, edge, b, a), out = [];
    for (let i = back.length - 2; i >= 0; i -= 2) out.push(back[i], back[i + 1]);
    return out;
  }
  const l = net.lines[edge], out = [];
  const eps = 1e-9;
  let run = 0;
  for (let i = 2; i < l.length; i += 2) {
    const dx = l[i] - l[i - 2], dy = l[i + 1] - l[i - 1], seg = Math.hypot(dx, dy);
    if (run + seg >= a - eps && !out.length) {
      const t = seg ? Math.max(0, Math.min(1, (a - run) / seg)) : 0;
      out.push(l[i - 2] + dx * t, l[i - 1] + dy * t);
    }
    if (out.length) {
      if (run + seg >= b - eps) {
        const t = seg ? Math.max(0, Math.min(1, (b - run) / seg)) : 1;
        out.push(l[i - 2] + dx * t, l[i - 1] + dy * t);
        return out;
      }
      out.push(l[i], l[i + 1]);
    }
    run += seg;
  }
  if (!out.length) out.push(l[l.length - 2], l[l.length - 1]);
  out.push(l[l.length - 2], l[l.length - 1]);
  return out;
}

// Shortest route from a spread's source to a point on an edge, as flat coordinates.
export function route(net, f, edge, along) {
  const s = f.source;
  const viaA = f.dist[net.from[edge]] + along, viaB = f.dist[net.to[edge]] + net.len[edge] - along;
  if (edge === s.edge && Math.abs(along - s.along) <= Math.min(viaA, viaB)) return slice(net, edge, s.along, along);
  let node = viaA <= viaB ? net.from[edge] : net.to[edge];
  const parts = [slice(net, edge, node === net.from[edge] ? 0 : net.len[edge], along)];
  for (;;) {
    const e = f.via[node], loop = net.from[e] === net.to[e];
    const end = (loop ? s.along * 2 > net.len[e] : node === net.to[e]) ? net.len[e] : 0;
    // The source's own road is only ever used to leave the source.
    if (e === s.edge) {
      parts.push(slice(net, e, s.along, end));
      break;
    }
    parts.push(slice(net, e, net.len[e] - end, end));
    node = net.from[e] === node ? net.to[e] : net.from[e];
  }
  return parts.reverse().flat();
}

// Every stretch of road a spread covers, as { t, len, line }: t is the distance at which it enters.
// A road is entered from both ends, and the two branches stop where they meet.
export function branches(net, f, reach) {
  const out = [], s = f.source;
  const add = (t, edge, a, b) => {
    const stop = Math.min(Math.abs(b - a), reach - t);
    if (stop > 0) out.push({ t, len: stop, line: slice(net, edge, a, b > a ? a + stop : a - stop) });
  };
  add(0, s.edge, s.along, 0);
  add(0, s.edge, s.along, net.len[s.edge]);
  for (let e = 0; e < net.m; e++) {
    if (e === s.edge) continue;
    const a = f.dist[net.from[e]], b = f.dist[net.to[e]], len = net.len[e];
    if (Math.min(a, b) >= reach) continue;
    const mid = Math.max(0, Math.min(len, (b - a + len) / 2));
    add(a, e, 0, mid);
    add(b, e, len, mid);
  }
  return out.sort((p, q) => p.t - q.t);
}
