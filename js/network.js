// The rail network as it runs today. Extensions with a confirmed opening date are already
// in the data and join the map by themselves once that day starts in Singapore.
import { EXTENSIONS, LINES as BUILT, STATIONS as OPEN } from './data.js';

export function networkOn(when) {
  const stations = [...OPEN], lines = structuredClone(BUILT);
  for (const { opens, line, d, stations: added } of EXTENSIONS) {
    if (when < new Date(`${opens}T00:00+08:00`)) continue;
    lines[line].d += d;
    for (const s of added) {
      const i = stations.findIndex((o) => o.name === s.name);
      if (i < 0) stations.push(s);
      else stations[i] = { ...stations[i], codes: [...stations[i].codes, ...s.codes] };
    }
  }
  return { lines, stations };
}

export const { lines: LINES, stations: STATIONS } = networkOn(new Date());
