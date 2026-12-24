// Street-level map images from OneMap (Singapore Land Authority), used only when zoomed in.
//
// Only one level of detail is on show at a time. The next one takes over once it covers the whole view, so
// slow internet never leaves a patchwork of large and small lettering. Everything beyond the land this map
// keeps (Malaysia, Tekong, the southern islands) is painted over as sea, and its tiles are not fetched.
import { VIEW, project } from './geo.js';

const EARTH = 156543.03; // metres per pixel at zoom 0
const METRES = 50.04;    // metres per map unit
const KEEP = 800;
const FADE = 200;
const NEW = 5;           // tiles sent to the graphics card per frame, so that a full set does not cause a hitch
const STRETCH = 2;       // how many levels away a stand-in may be before the plain map looks better
const SEA = '#d1d1d1', GROUND = '#f2f2f2'; // the colours of the tiles themselves
const SHORE = 4;         // map units (about 200 m) kept around land, for piers and small differences in coastline
const PAD = 200;         // map units of sea around the mask, wider than the largest tile

const lngOf = (x, z) => (x / 2 ** z) * 360 - 180;
const latOf = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const origin = project(0, 0);
const corner = (x, y, z) => project(latOf(y, z), lngOf(x, z));
const tileX = (x, z) => Math.floor(((x - origin.x) / (project(0, 360).x - origin.x) + 0.5) * 2 ** z);
const tileY = (y, z) => {
  const r = ((origin.y - y) / (project(0, 360).x - origin.x)) * 2 * Math.PI;
  return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z);
};

export function createTiles(land, onReady) {
  const cache = new Map();
  let shown = null, before = null, turned = 0; // the level on show, the one it replaced, and when
  let veil = 0, last = 0;                      // how far tiles as a whole are faded in, and when they were last drawn

  // While tiles are see-through they are put together here first. Fading them one by one would let what the
  // mask hides show through.
  const sheet = document.createElement('canvas'), sheetCtx = sheet.getContext('2d');

  // Sea everywhere, with a hole where the land is. Coarse is fine: its edges fall on sea of the same colour.
  const mask = Object.assign(document.createElement('canvas'), { width: VIEW.w + 2 * PAD, height: VIEW.h + 2 * PAD });
  const m = mask.getContext('2d', { willReadFrequently: true });
  m.fillStyle = SEA;
  m.fillRect(0, 0, mask.width, mask.height);
  m.translate(PAD, PAD);
  m.globalCompositeOperation = 'destination-out';
  m.lineWidth = 2 * SHORE;
  m.lineJoin = 'round';
  m.fill(land);
  m.stroke(land);
  const covered = m.getImageData(0, 0, mask.width, mask.height).data;
  const known = new Map();
  // Whether a tile shows any of the land.
  function useful(z, x, y) {
    const id = `${z}/${x}/${y}`;
    if (known.has(id)) return known.get(id);
    const a = corner(x, y, z), b = corner(x + 1, y + 1, z);
    const x1 = Math.min(mask.width - 1, Math.ceil(b.x + PAD)), y1 = Math.min(mask.height - 1, Math.ceil(b.y + PAD));
    let found = false;
    for (let j = Math.max(0, Math.floor(a.y + PAD)); j <= y1 && !found; j++) {
      for (let i = Math.max(0, Math.floor(a.x + PAD)); i <= x1 && !found; i++) found = covered[(j * mask.width + i) * 4 + 3] < 255;
    }
    known.set(id, found);
    return found;
  }

  // Sharp screens use the HD set, whose tiles carry double-size lettering. The sharpest also lean towards the
  // next level of detail, because the HD set is only drawn for screens of twice the usual sharpness.
  const levelFor = (k, ratio) => Math.min(19, Math.max(12, Math.round(Math.log2(EARTH / (METRES * k)) + (ratio >= 2.5 ? 0.35 : 0)) + (ratio >= 1.4 ? 1 : 0)));

  function load(z, x, y, hd) {
    const id = `${hd}/${z}/${x}/${y}`;
    let tile = cache.get(id);
    if (tile) { cache.delete(id); cache.set(id, tile); } // keep recently used tiles last
    if (tile && !tile.retry) return;
    if (!tile) {
      const a = corner(x, y, z), b = corner(x + 1, y + 1, z);
      tile = { hd, z, x, y, x0: a.x, y0: a.y, x1: b.x, y1: b.y, ready: false, warm: false, born: 0, tries: 0 };
      cache.set(id, tile);
    }
    tile.retry = false;
    tile.img = new Image();
    tile.img.src = `https://www.onemap.gov.sg/maps/tiles/${hd ? 'Grey_HD' : 'Grey'}/${z}/${x}/${y}.png`;
    // Decoding first keeps the work off the frame that shows the tile.
    tile.img.decode().then(() => { tile.ready = true; onReady(); }, () => {
      if (cache.get(id) !== tile) return; // no longer wanted
      tile.tries++;
      onReady();
      setTimeout(() => { tile.retry = true; onReady(); }, 3000 * tile.tries);
    });
    if (cache.size > KEEP) cache.delete(cache.keys().next().value);
  }

  // The tiles of one level that a view needs, nearest the middle first.
  function needed(v, z, pad = 0) {
    const dx = (v.x1 - v.x0) * pad, dy = (v.y1 - v.y0) * pad;
    const l = tileX(v.x0 - dx, z), r = tileX(v.x1 + dx, z), t = tileY(v.y0 - dy, z), b = tileY(v.y1 + dy, z);
    const list = [];
    for (let x = l; x <= r; x++) for (let y = t; y <= b; y++) if (useful(z, x, y)) list.push([x, y]);
    const cx = (l + r) / 2, cy = (t + b) / 2;
    return list.sort((p, q) => Math.hypot(p[0] - cx, p[1] - cy) - Math.hypot(q[0] - cx, q[1] - cy));
  }
  // How much of a view a level can fill, from 0 to 1. A tile that keeps failing does not hold up the rest.
  function share(v, z, hd, test) {
    const list = needed(v, z);
    const have = list.filter(([x, y]) => { const t = cache.get(`${hd}/${z}/${x}/${y}`); return t && (t[test] || t.tries > 1); });
    return list.length ? have.length / list.length : 1;
  }

  function choose(view, z, hd) {
    const full = (l) => share(view, l, hd, 'warm') === 1;
    if (full(z)) return z;
    const now = shown === null ? 0 : share(view, shown, hd, 'warm');
    if (shown === z && now >= 0.5) return z; // moving about: the edges fill in on their own
    for (let d = 1; d <= STRETCH; d++) for (const l of [z - d, z + d]) if (l >= 12 && l <= 19 && full(l)) return l;
    return now >= 0.5 && Math.abs(shown - z) <= STRETCH ? shown : null;
  }

  return {
    // Fetch what a view needs, then its surroundings, ready for when the camera moves.
    want(view, k, ratio) {
      const z = levelFor(k, ratio), hd = ratio >= 1.4, wide = Math.max(12, z - 2);
      // Drop what is still on its way for somewhere else, so that it does not hold up this view.
      const w = view.x1 - view.x0, h = view.y1 - view.y0;
      for (const [id, t] of cache) {
        if (t.ready || t.tries) continue;
        const near = t.x1 > view.x0 - w && t.x0 < view.x1 + w && t.y1 > view.y0 - h && t.y0 < view.y1 + h;
        if (near && (t.z === z || t.z === wide)) continue;
        cache.delete(id);
        t.img.src = '';
      }
      const get = (l, pad) => { for (const [x, y] of needed(view, l, pad)) load(l, x, y, hd); };
      get(wide, 0);
      get(z, 0);
      if (share(view, z, hd, 'ready') < 1) return;
      get(wide, 0.6);
      get(z, 0.3);
    },
    // Draw the best level available. Returns whether there is more to do on the next frame.
    draw(ctx, view, k, ratio, alpha, now) {
      const z = levelFor(k, ratio), hd = ratio >= 1.4, f = ratio / k;
      const { width, height } = ctx.canvas, dt = Math.min(50, now - last);
      last = now;
      const put = (t, c) => c.drawImage(t.img, (t.x0 - view.x0) * f, (t.y0 - view.y0) * f, (t.x1 - t.x0) * f + 0.6, (t.y1 - t.y0) * f + 0.6); // a sliver of overlap hides the seams
      const inView = [];
      let fresh = 0, busy = false;
      for (const t of cache.values()) {
        if (!t.ready || t.hd !== hd || t.x1 < view.x0 || t.x0 > view.x1 || t.y1 < view.y0 || t.y0 > view.y1) continue;
        if (!t.warm) {
          busy = true;
          if (fresh++ >= NEW) continue;
          ctx.globalAlpha = 0.004; // too faint to see, but it gets the picture onto the graphics card
          put(t, ctx);
          t.warm = true;
        }
        inView.push(t);
      }

      const swapping = now - turned < FADE;
      const next = choose(view, z, hd);
      if (next !== null && next !== shown && !(swapping && veil > 0)) {
        before = veil > 0 ? shown : null;
        shown = next;
        turned = now;
        for (const t of inView) if (t.z === shown) t.born = before === null ? -FADE : now; // appear together
      }
      const goal = next === null ? 0 : 1;
      if (veil !== goal) { veil = goal ? Math.min(1, veil + dt / FADE) : Math.max(0, veil - dt / FADE); busy = true; }
      if (!veil) { shown = before = null; return busy; }

      const a = alpha * veil;
      const c = a < 1 ? sheetCtx : ctx;
      if (a < 1 && (sheet.width !== width || sheet.height !== height)) Object.assign(sheet, { width, height });
      c.globalAlpha = 1;
      c.fillStyle = SEA;
      c.fillRect(0, 0, width, height);
      c.setTransform(f, 0, 0, f, -view.x0 * f, -view.y0 * f);
      c.fillStyle = GROUND;
      c.fill(land);
      c.setTransform(1, 0, 0, 1, 0, 0);
      if (now - turned < FADE) {
        busy = true;
        for (const t of inView) if (t.z === before) put(t, c);
      }
      for (const t of inView) {
        if (t.z !== shown) continue;
        t.born ||= now;
        const age = Math.min(1, (now - t.born) / FADE);
        if (age < 1) busy = true;
        c.globalAlpha = age;
        put(t, c);
      }
      c.globalAlpha = 1;
      c.drawImage(mask, view.x0 + PAD, view.y0 + PAD, view.x1 - view.x0, view.y1 - view.y0, 0, 0, width, height);
      if (a < 1) {
        ctx.globalAlpha = a;
        ctx.drawImage(sheet, 0, 0);
        ctx.globalAlpha = 1;
      }
      return busy || (next !== null && next !== shown);
    },
  };
}
