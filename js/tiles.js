// Street-level map images from OneMap (Singapore Land Authority), used only when zoomed in.
import { project } from './geo.js';

const EARTH = 156543.03; // metres per pixel at zoom 0
const METRES = 50.04;    // metres per map unit
const KEEP = 400;
const cache = new Map();

const lngOf = (x, z) => (x / 2 ** z) * 360 - 180;
const latOf = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const tileX = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
const tileY = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z);
};

function load(url, onReady) {
  let tile = cache.get(url);
  if (tile) { cache.delete(url); cache.set(url, tile); return tile; } // keep recently used tiles last
  tile = { img: new Image(), ready: false };
  tile.img.onload = () => { tile.ready = true; onReady(); };
  tile.img.onerror = () => { setTimeout(() => cache.delete(url), 5000); };
  tile.img.src = url;
  cache.set(url, tile);
  if (cache.size > KEEP) cache.delete(cache.keys().next().value);
  return tile;
}

// The tiles covering a view, as { img, ready, x0, y0, x1, y1 } in map units.
// Sharp screens use the HD set, whose tiles carry double-size lettering.
export function tilesFor({ west, east, north, south }, k, ratio, onReady) {
  const hd = ratio >= 1.4;
  const z = Math.min(19, Math.max(12, Math.round(Math.log2(EARTH / (METRES * k))) + (hd ? 1 : 0)));
  const out = [];
  for (let x = tileX(west, z); x <= tileX(east, z); x++) {
    for (let y = tileY(north, z); y <= tileY(south, z); y++) {
      const a = project(latOf(y, z), lngOf(x, z)), b = project(latOf(y + 1, z), lngOf(x + 1, z));
      const tile = load(`https://www.onemap.gov.sg/maps/tiles/${hd ? 'Grey_HD' : 'Grey'}/${z}/${x}/${y}.png`, onReady);
      out.push({ img: tile.img, ready: tile.ready, x0: a.x, y0: a.y, x1: b.x, y1: b.y });
    }
  }
  return out;
}
