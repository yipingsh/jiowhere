// A drawing too heavy to redraw every frame. It keeps a coarse picture of the whole island underneath,
// so nothing is ever blank, and a sharp one of the area around the view. Sharp pictures are drawn a little
// per frame, off to the side, then faded in.
import { VIEW } from './geo.js';

const MARGIN = 0.3;      // how much is drawn beyond each edge of the view
const FADE = 200;
const SLICE = 5;         // ms of drawing per frame
const PIXELS = 9e6;      // most pixels in one canvas

export function createPicture(box, { background, steps, detail }) {
  const make = () => { const canvas = box.appendChild(document.createElement('canvas')); return { canvas, ctx: canvas.getContext('2d'), cam: null }; };
  const base = make();
  let front = make(), back = make();
  let w = 1, h = 1, mx = 0, my = 0, ratio = 1;
  let job = null, fade = 0;

  const reach = (c, W, H) => ({ x0: c.x - (W * c.k) / 2, x1: c.x + (W * c.k) / 2, y0: c.y - (H * c.k) / 2, y1: c.y + (H * c.k) / 2 });
  function begin(target, c, W, H, r) {
    const { ctx, canvas } = target;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(r / c.k, 0, 0, r / c.k, r * (W / 2 - c.x / c.k), r * (H / 2 - c.y / c.k));
    ctx.lineCap = ctx.lineJoin = 'round';
    target.cam = c;
    return steps(ctx, c, reach(c, W, H));
  }
  const setFade = (t) => {
    fade = t;
    back.canvas.style.opacity = t;
    if (!background) front.canvas.style.opacity = 1 - t;
  };
  function swap() {
    [front, back] = [back, front];
    front.canvas.style.opacity = 1;
    front.canvas.style.zIndex = 0;
    back.canvas.style.zIndex = 1;
    back.canvas.style.opacity = 0;
    back.cam = null;
    job = null;
    fade = 0;
  }
  // Whether a picture drawn for one camera fills the view of another.
  function fills(c, view, spare = 0) {
    if (!c) return false;
    const a = reach(c, w + 2 * mx * (1 - spare), h + 2 * my * (1 - spare)), b = reach(view, w, h);
    return a.x0 <= b.x0 && a.x1 >= b.x1 && a.y0 <= b.y0 && a.y1 >= b.y1;
  }

  function coarse() {
    const across = detail;
    base.canvas.width = across;
    base.canvas.height = Math.round((across * VIEW.h) / VIEW.w);
    base.canvas.style.width = `${VIEW.w}px`;
    base.canvas.style.height = `${VIEW.h}px`;
    const k = VIEW.w / across;
    return begin(base, { x: VIEW.w / 2, y: VIEW.h / 2, k }, across, base.canvas.height, 1);
  }
  return {
    get ready() { return !!front.cam; },
    get busy() { return !!job; },
    resize(width, height, scaling) {
      [w, h] = [width, height];
      const grow = 1 + 2 * MARGIN;
      ratio = Math.min(scaling, Math.sqrt(PIXELS / (w * h * grow * grow)));
      // Margins are whole pixels of the screen, not of the page, or every line would be smeared across two.
      [mx, my] = [Math.round(w * MARGIN * ratio) / ratio, Math.round(h * MARGIN * ratio) / ratio];
      for (const { canvas } of [front, back]) {
        canvas.width = Math.ceil((w + 2 * mx) * ratio);
        canvas.height = Math.ceil((h + 2 * my) * ratio);
        canvas.style.width = `${canvas.width / ratio}px`;
        canvas.style.height = `${canvas.height / ratio}px`;
      }
      front.cam = back.cam = job = null;
    },
    // Draw the coarse picture of everything.
    prime() { for (const step of coarse()) step(); },
    // Draw both pictures from nothing, a little per frame. Shown once "ready".
    open(c) {
      job = { steps: [...coarse(), ...begin(back, c, w + 2 * mx, h + 2 * my, ratio)], next: 0, shown: 0 };
    },
    // Draw a sharp picture for a camera straight away.
    now(c) {
      for (const step of begin(back, c, w + 2 * mx, h + 2 * my, ratio)) step();
      swap();
    },
    // Start on a sharp picture for a camera if the latest one is not good enough.
    want(c) {
      if (job) return;
      const has = front.cam, zoom = has ? has.k / c.k : 0;
      if (Math.abs(zoom - 1) < 1e-3 && fills(has, c, 0.5)) return;
      job = { steps: begin(back, c, w + 2 * mx, h + 2 * my, ratio), next: 0, shown: 0 };
      back.canvas.style.opacity = 0;
    },
    // Do this frame's share of the work. Returns whether there is more to do.
    work(now) {
      if (!job) return false;
      if (job.next < job.steps.length) {
        const until = performance.now() + SLICE;
        for (let n = 0; n < 60 && job.next < job.steps.length && performance.now() < until; n++) job.steps[job.next++]();
        return true;
      }
      job.shown ||= now;
      const t = front.cam ? Math.min(1, (now - job.shown) / FADE) : 1;
      if (t < 1) setFade(t); else swap();
      return true;
    },
    show(cam) {
      for (const { canvas, cam: c } of [front, back]) {
        if (!c) { canvas.style.visibility = 'hidden'; continue; }
        const s = c.k / cam.k;
        canvas.style.visibility = '';
        canvas.style.transform = `translate(${w / 2 + (c.x - cam.x) / cam.k - (w / 2 + mx) * s}px, ${h / 2 + (c.y - cam.y) / cam.k - (h / 2 + my) * s}px) scale(${s})`;
      }
      base.canvas.style.transform = `translate(${w / 2 - cam.x / cam.k}px, ${h / 2 - cam.y / cam.k}px) scale(${1 / cam.k})`;
      // A see-through drawing would show its coarse copy behind the sharp one, so use only one at a time.
      base.canvas.style.visibility = !background && fills(front.cam, cam) ? 'hidden' : '';
    },
    clear() {
      job = null;
      fade = 0;
      for (const t of [base, front, back]) { t.cam = null; t.ctx.setTransform(1, 0, 0, 1, 0, 0); t.ctx.clearRect(0, 0, t.canvas.width, t.canvas.height); }
      base.canvas.style.visibility = 'hidden';
      back.canvas.style.opacity = 0;
      front.canvas.style.opacity = 1;
    },
  };
}
