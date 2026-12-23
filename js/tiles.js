// Street-level map images from OneMap (Singapore Land Authority), used only when zoomed in.
import { project } from './geo.js';

const EARTH = 156543.03; // metres per pixel at zoom 0
const METRES = 50.04;    // metres per map unit
const KEEP = 600;
const FADE = 200;
const NEW = 5;           // tiles shown for the first time per frame, since each must be sent to the graphics card

const lngOf = (x, z) => (x / 2 ** z) * 360 - 180;
const latOf = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const origin = project(0, 0);
const corner = (x, y, z) => project(latOf(y, z), lngOf(x, z));
const tileX = (x, z) => Math.floor(((x - origin.x) / (project(0, 360).x - origin.x) + 0.5) * 2 ** z);
const tileY = (y, z) => {
  const r = ((origin.y - y) / (project(0, 360).x - origin.x)) * 2 * Math.PI;
  return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z);
};

export function createTiles(onReady) {
  const cache = new Map();
  // Sharp screens use the HD set, whose tiles carry double-size lettering. The sharpest also lean towards the
  // next level of detail, because the HD set is only drawn for screens of twice the usual sharpness.
  const levelFor = (k, ratio) => Math.min(19, Math.max(12, Math.round(Math.log2(EARTH / (METRES * k)) + (ratio >= 2.5 ? 0.35 : 0)) + (ratio >= 1.4 ? 1 : 0)));

  function load(z, x, y, hd) {
    const id = `${hd}/${z}/${x}/${y}`;
    let tile = cache.get(id);
    if (tile) { cache.delete(id); cache.set(id, tile); return; } // keep recently used tiles last
    const a = corner(x, y, z), b = corner(x + 1, y + 1, z);
    tile = { img: new Image(), hd, z, x, y, x0: a.x, y0: a.y, x1: b.x, y1: b.y, ready: false, born: 0 };
    cache.set(id, tile);
    tile.img.src = `https://www.onemap.gov.sg/maps/tiles/${hd ? 'Grey_HD' : 'Grey'}/${z}/${x}/${y}.png`;
    // Decoding first keeps the work off the frame that shows the tile.
    tile.img.decode().then(() => { tile.ready = true; onReady(); }, () => setTimeout(() => cache.delete(id), 5000));
    if (cache.size > KEEP) cache.delete(cache.keys().next().value);
  }
  const span = ({ x0, y0, x1, y1 }, z) => ({ l: tileX(x0, z), r: tileX(x1, z), t: tileY(y0, z), b: tileY(y1, z) });
  function fetchArea(v, z, pad, hd) {
    const dx = (v.x1 - v.x0) * pad, dy = (v.y1 - v.y0) * pad;
    const s = span({ x0: v.x0 - dx, x1: v.x1 + dx, y0: v.y0 - dy, y1: v.y1 + dy }, z);
    const list = [];
    for (let x = s.l; x <= s.r; x++) for (let y = s.t; y <= s.b; y++) list.push([x, y]);
    const cx = (s.l + s.r) / 2, cy = (s.t + s.b) / 2;
    list.sort((p, q) => Math.hypot(p[0] - cx, p[1] - cy) - Math.hypot(q[0] - cx, q[1] - cy));
    for (const [x, y] of list) load(z, x, y, hd);
  }

  return {
    // Fetch what a view needs, plus a few wider tiles to stand in while the camera moves.
    want(view, k, ratio) {
      const z = levelFor(k, ratio), hd = ratio >= 1.4;
      fetchArea(view, Math.max(12, z - 2), 0.6, hd);
      fetchArea(view, z, 0.15, hd);
    },
    // Draw the best tiles available. Returns whether any are still fading in.
    draw(ctx, view, k, ratio, alpha, now) {
      const z = levelFor(k, ratio), hd = ratio >= 1.4, s = span(view, z);
      let missing = (s.r - s.l + 1) * (s.b - s.t + 1), fading = false;
      const seen = [];
      let fresh = 0;
      for (const t of cache.values()) {
        if (!t.ready || t.hd !== hd || t.x1 < view.x0 || t.x0 > view.x1 || t.y1 < view.y0 || t.y0 > view.y1) continue;
        if (!t.born) {
          if (fresh++ >= NEW) { fading = true; continue; }
          t.born = now;
        }
        if (now - t.born < FADE) fading = true; else if (t.z === z) missing--;
        seen.push(t);
      }
      // The right level goes on top. Under it, finer tiles over coarser ones, only where still needed.
      const order = (t) => (t.z === z ? 99 : t.z);
      const list = missing > 0 ? seen.sort((a, b) => order(a) - order(b)) : seen.filter((t) => t.z === z);
      const f = ratio / k;
      for (const t of list) {
        ctx.globalAlpha = alpha * Math.min(1, (now - t.born) / FADE);
        // A sliver of overlap hides the seams.
        ctx.drawImage(t.img, (t.x0 - view.x0) * f, (t.y0 - view.y0) * f, (t.x1 - t.x0) * f + 0.6, (t.y1 - t.y0) * f + 0.6);
      }
      ctx.globalAlpha = 1;
      return fading;
    },
  };
}
