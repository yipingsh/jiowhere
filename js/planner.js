// Works out the whole plan for a group: how everyone spreads, where they meet, and the nearest stations.
import { STATIONS } from './network.js';
import { KM, project } from './geo.js';
import { branches, decode, distanceTo, meet, route, snap, spreadFrom } from './roads.js';

export function createPlanner(net) {
  const stations = STATIONS.map((station) => {
    const p = project(station.lat, station.lng);
    return { station, p, on: snap(net, p) };
  });

  return function plan(places) {
    const points = places.map((p) => project(p.lat, p.lng));
    const spreads = points.map((p) => spreadFrom(net, snap(net, p)));
    const spot = meet(net, spreads);
    const paths = spreads.map((s, i) => ({
      branches: branches(net, s, spot.reach),
      route: [points[i].x, points[i].y, ...route(net, s, spot.edge, spot.along)],
    }));
    // Straight-line, because paths often meet on an expressway where the road way round is meaningless on foot.
    const options = stations
      .map((s) => ({ ...s, away: Math.hypot(s.p.x - spot.x, s.p.y - spot.y) }))
      .sort((a, b) => a.away - b.away)
      .slice(0, 3)
      .map(({ station, p, on, away }) => ({
        station,
        km: away * KM,
        from: spreads.map((s) => (s.source.gap + distanceTo(net, s, on.edge, on.along) + on.gap) * KM),
        onward: [spot.x, spot.y, p.x, p.y],
      }));
    return { spot, reach: spot.reach, paths, options };
  };
}

export async function loadPlanner() {
  const res = await fetch(new URL('./roads.bin', import.meta.url));
  if (!res.ok) throw new Error(`Roads failed to load: ${res.status}`);
  const net = decode(await res.arrayBuffer());
  return { net, plan: createPlanner(net) };
}
