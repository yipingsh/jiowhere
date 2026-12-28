import { LINES } from './data.js';
import { inSingapore } from './geo.js';
import { createMap } from './map.js';
import { addressAt, locateMe, matchStations, postcodeIn, searchPlaces } from './places.js';
import { loadPlanner } from './planner.js';
import { fromLink, toLink } from './share.js';

const $ = (id) => document.getElementById(id);
const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = `<use href="#i-${name}"/>`;
  return svg;
};
const make = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const km = (n) => `${n < 10 ? n.toFixed(1) : Math.round(n)} km`;
const STORE = 'jiowhere-friends';
const COLORS = ['#1f62c4', '#b3247a', '#007a72', '#b5481a', '#6a3fc0', '#3d7a1f', '#a12f3d', '#6f6300'];

let nextId = 1;
const newFriend = (data = {}) => ({ id: nextId++, name: '', place: null, ...data });
const shared = fromLink(location.hash);
let friends = shared ? shared.friends.map(newFriend) : load();
let opening = !!shared; // until a shared meet-up starts playing
let visiting = shared && record(); // a shared meet-up as it arrived, until someone edits it
let armed = null;   // whose location a map tap sets
let result = null;  // a plan from planner.js, plus { chosen, shown }
let planner = null; // ready once the road network has loaded
let busy = false;   // the animation is playing for the first time
let failed = false; // the road network could not be loaded
let run = 0;        // ignores the end of an animation that was interrupted

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE))
      .map(({ name, place }) => newFriend({ name: String(name), place: place && inSingapore(place) ? place : null }));
    if (saved.length) return saved;
  } catch { /* nothing saved yet, or storage is blocked */ }
  return [newFriend(), newFriend()];
}
function record() { return JSON.stringify(friends.map(({ name, place }) => ({ name, place }))); }
function save() {
  const now = record();
  if (visiting) {
    if (now === visiting) return; // just looking, so leave the reader's own pals alone
    visiting = null;
    history.replaceState(null, '', location.pathname);
  }
  try {
    localStorage.setItem(STORE, now);
  } catch { /* the app works without saving */ }
}

const nameOf = (f) => f.name.trim() || `Pal ${friends.indexOf(f) + 1}`;
const initialsOf = (f) => (f.name.trim()
  ? f.name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase()
  : String(friends.indexOf(f) + 1));
const colorOf = (f) => COLORS[friends.indexOf(f) % COLORS.length];
const placed = () => friends.filter((f) => f.place);
const forMap = () => placed().map((f) => ({ place: f.place, name: nameOf(f), initials: initialsOf(f), color: colorOf(f) }));

const map = createMap($('map-wrap'), {
  // How much of the map the panel covers, and on phones the corner under the zoom buttons.
  insets: () => (innerWidth > 800 ? { left: $('panel').offsetLeft + $('panel').offsetWidth, bottom: 0 } : {
    left: 0, bottom: 32 + parseFloat(getComputedStyle($('map-wrap')).paddingBottom), corner: { w: 52, h: 132 },
  }),
  onPick(place) {
    const f = target();
    if (!f || result) return false;
    setPlace(f, place);
    nameSpot(f);
    return true;
  },
  onAdd(place) {
    if (result) return;
    const f = newFriend({ place });
    friends.push(f);
    changed(true, place);
    nameSpot(f);
    // On phones this would scroll the map out of sight.
    if (innerWidth > 800) rows.get(f).li.scrollIntoView({ block: 'nearest' });
  },
  onMove(index, place) {
    const f = placed()[index];
    setPlace(f, place ?? f.place);
    nameSpot(f);
  },
  onDetail: (close) => { $('streets').hidden = !close; },
  onUnpin(index) {
    const f = placed()[index];
    f.place = null;
    rows.get(f).where.value = '';
    changed(false);
  },
});
const target = () => (armed && friends.includes(armed) && !armed.place ? armed : friends.find((f) => !f.place));

/* ---------- friend rows ---------- */

const rows = new Map();
const PICK = 'Pick a match from the list to set this.';

function buildRow(f) {
  const token = make('span', { className: 'token', ariaHidden: 'true' });
  const name = make('input', { className: 'name', value: f.name, maxLength: 24, autocomplete: 'off' });
  const listId = `places-${f.id}`;
  const where = make('input', { className: 'where', value: f.place?.label ?? '', placeholder: 'Address, postcode or station', autocomplete: 'off' });
  where.setAttribute('role', 'combobox');
  where.setAttribute('aria-expanded', 'false');
  where.setAttribute('aria-controls', listId);
  where.setAttribute('aria-autocomplete', 'list');
  const list = make('ul', { className: 'options', id: listId, hidden: true });
  list.setAttribute('role', 'listbox');
  const note = make('p', { className: 'note' });
  const remove = make('button', { type: 'button', className: 'remove' }, icon('close'));
  const li = make('li', { className: 'friend' }, token,
    make('div', { className: 'fields' }, make('div', { className: 'who' }, name, remove), where, list, note));

  name.addEventListener('input', () => { f.name = name.value; save(); refresh(); if (!result) map.showPeople(forMap()); });
  remove.addEventListener('click', () => {
    const i = friends.indexOf(f);
    friends.splice(i, 1);
    const last = !friends.length;
    if (last) friends.push(newFriend());
    changed();
    if (last) rows.get(friends[0]).where.focus({ preventScroll: true });
    else rows.get(friends[Math.min(i, friends.length - 1)]).remove.focus();
  });

  let options = [], active = -1, away = false, timer, request;
  const close = () => { list.hidden = true; active = -1; where.setAttribute('aria-expanded', 'false'); where.removeAttribute('aria-activedescendant'); };
  const highlight = (i) => {
    active = i;
    [...list.children].forEach((o, n) => o.setAttribute('aria-selected', String(n === i)));
    if (i >= 0) {
      where.setAttribute('aria-activedescendant', `${listId}-${i}`);
      list.children[i].scrollIntoView({ block: 'nearest' });
    }
  };
  // The list floats over the panel, so keep it attached to its field while things scroll.
  const dock = () => {
    if (list.hidden) return;
    const box = where.getBoundingClientRect(), below = innerHeight - box.bottom - 16, up = below < 180 && box.top > below;
    Object.assign(list.style, {
      left: `${box.left}px`, width: `${box.width}px`, maxHeight: `${Math.min(300, up ? box.top - 16 : below)}px`,
      top: up ? 'auto' : `${box.bottom + 6}px`, bottom: up ? `${innerHeight - box.top + 6}px` : 'auto',
    });
  };
  const show = (items) => {
    options = items;
    list.replaceChildren(...items.map((o, i) => {
      const li = make('li', { id: `${listId}-${i}` }, ...(o.locate ? [icon('locate')] : []), make('span', { textContent: o.label }));
      if (o.codes) li.append(pills(o.codes));
      else if (o.detail) li.append(make('small', { textContent: o.detail }));
      li.setAttribute('role', 'option');
      li.addEventListener('pointerdown', (e) => e.preventDefault());
      li.addEventListener('click', () => choose(o));
      return li;
    }));
    list.hidden = !items.length;
    dock();
    where.setAttribute('aria-expanded', String(!!items.length));
    highlight(where.value.trim() && items.length ? 0 : -1);
  };
  const say = (text) => { note.textContent = text; };
  const cancel = () => { clearTimeout(timer); request?.abort(); };
  const choose = async (o) => {
    cancel();
    close();
    if (!o.locate) return setPlace(f, { label: o.label, lat: o.lat, lng: o.lng });
    say('Finding you…');
    try {
      const here = await locateMe();
      if (friends.includes(f)) setPlace(f, here);
    } catch (e) { say(e.message); }
  };
  const HERE = { label: 'Use my current location', locate: true };

  // Everything at a postcode is the same address, so there is nothing to pick between.
  const takePostcode = () => {
    const code = postcodeIn(where.value), o = code && options.find((p) => p.detail?.endsWith(code));
    if (!o || f.place || !friends.includes(f)) return false;
    choose({ ...o, label: o.detail.match(/^\d\S* [^,]+/)?.[0] ?? o.label }); // the address, not one of its shops
    return true;
  };
  const look = () => {
    cancel();
    say('');
    const q = where.value.trim();
    if (!q) return show([HERE]);
    const local = matchStations(q).map((s) => ({ label: s.name, codes: s.codes, lat: s.lat, lng: s.lng }));
    show(local);
    if (q.length < 3) return;
    timer = setTimeout(async () => {
      request = new AbortController();
      const { signal } = request;
      try {
        const found = await searchPlaces(q, signal);
        if (signal.aborted) return;
        const keep = active;
        show([...local, ...found.filter((p) => !local.some((s) => s.label === p.label))]);
        if (keep > 0) highlight(keep);
        if (!options.length) say(postcodeIn(q) ? 'No match for this postal code.' : 'No match for this address.');
        else if (document.activeElement !== where && !takePostcode()) say(PICK);
      } catch (e) {
        if (!signal.aborted) say('Address search isn’t responding. Station names and the map still work.');
      }
    }, 300);
  };
  where.addEventListener('focus', () => { away = false; armed = f; refresh(); if (!f.place) look(); });
  where.addEventListener('input', () => {
    if (f.place) { f.place = null; changed(false); } else refresh();
    look();
  });
  where.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return close();
    if (list.hidden) return;
    const n = options.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight((active + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight((active - 1 + n) % n); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(options[active]); }
  });
  // Closing a phone's keyboard also leaves the box, so the list stays until something else is tapped.
  const leave = (e) => {
    away = where !== e.target && !list.contains(e.target);
    if (away && document.activeElement !== where) { close(); if (!postcodeIn(where.value)) cancel(); }
  };
  where.addEventListener('blur', (e) => {
    const q = where.value.trim();
    if (takePostcode() || (postcodeIn(q) && !options.length)) return; // or as soon as the search is back
    if (away || e.relatedTarget || !q || f.place) { cancel(); close(); }
    if (q && !f.place && !note.textContent) say(PICK);
  });

  return { li, token, name, where, note, remove, say, dock, leave };
}

// Say which address a hand-placed pin landed on, so it can be checked at a glance.
async function nameSpot(f) {
  const { place } = f;
  if (!place.pinned) return;
  const label = await addressAt(place).catch(() => null);
  if (!label || f.place !== place) return;
  place.label = label;
  rows.get(f).where.value = label;
  save();
}

function setPlace(f, place) {
  f.place = place;
  const row = rows.get(f);
  row.where.value = place.label;
  row.say('');
  if (armed === f) armed = null;
  changed(false, place);
}

// Any edit to who or where makes the current answer stale.
function changed(rebuild = true, added = null) {
  save();
  result = null;
  busy = false;
  run++;
  if (rebuild) {
    for (const f of rows.keys()) if (!friends.includes(f)) rows.delete(f);
    for (const f of friends) if (!rows.has(f)) rows.set(f, buildRow(f));
    $('friends').replaceChildren(...friends.map((f) => rows.get(f).li));
  }
  refresh();
  map.showPeople(forMap(), added);
}

function refresh() {
  for (const f of friends) {
    const r = rows.get(f), who = nameOf(f);
    r.token.textContent = initialsOf(f);
    r.li.classList.toggle('set', !!f.place);
    r.li.style.setProperty('--mine', colorOf(f));
    r.name.placeholder = `Pal ${friends.indexOf(f) + 1}`;
    r.name.setAttribute('aria-label', `Name of pal ${friends.indexOf(f) + 1}`);
    r.where.setAttribute('aria-label', `Where ${who} is starting from`);
    // The last pal cannot go, so the button clears them instead, once there is something to clear.
    const last = friends.length === 1;
    r.remove.setAttribute('aria-label', `${last ? 'Clear' : 'Remove'} ${who}`);
    r.remove.hidden = last && !f.name && !f.place && !r.where.value;
  }
  const ready = placed().length >= 2, next = target(), find = $('find');
  find.disabled = !busy && (!ready || !planner);
  find.textContent = busy ? 'Skip animation'
    : failed ? 'Couldn’t load the map. Please refresh'
    : ready && !planner ? 'Loading map…' : 'Find meeting point';
  const mouse = matchMedia('(hover: hover)').matches;
  const unpin = mouse && placed().length ? ' Drag a pin to adjust it, or right-click to remove it.' : '';
  $('hint').textContent = busy ? '' : (next ? `Or zoom in and click the map to place ${nameOf(next)}.`
    : `Double-${mouse ? 'click' : 'tap'} the map to add another pal.`) + unpin;
  document.body.classList.toggle('placing', !!next && !result);
  document.body.classList.toggle('playing', busy || (opening && !failed));
  document.body.classList.toggle('answered', !!result?.shown);
  drawAnswer();
}

/* ---------- the answer ---------- */

const pills = (codes) => make('span', { className: 'pills' }, ...codes.map(({ code, line }) => {
  const p = make('span', { className: 'pill', textContent: code, title: LINES[line].name });
  p.style.setProperty('--line-color', LINES[line].color);
  if (line === 'CCL') p.classList.add('dark-text');
  return p;
}));

function drawAnswer() {
  const shown = !!result?.shown;
  $('answer').hidden = !shown;
  $('setup').hidden = shown;
  if (!shown) return;
  const { chosen, options } = result, group = placed();
  $('station').textContent = chosen.station.name;
  $('codes').replaceChildren(pills(chosen.station.codes));
  $('why').textContent = `${km(chosen.km)} from where ${group.length === 2 ? 'both' : `all ${group.length}`} routes meet`;
  $('distances').replaceChildren(...group.map((f, i) => {
    const li = make('li', { className: 'distance' }, make('span', { className: 'token', textContent: initialsOf(f) }),
      make('span', { textContent: nameOf(f) }), make('span', { textContent: km(chosen.from[i]) }));
    li.style.setProperty('--mine', colorOf(f));
    return li;
  }));
  $('others').replaceChildren(...options.filter((o) => o !== chosen).map((o) => {
    const b = make('button', { type: 'button' }, make('span', { textContent: o.station.name }), pills(o.station.codes), make('small', { textContent: km(o.km) }));
    b.addEventListener('click', () => {
      map.skip();
      result.chosen = o;
      map.switchStation(o.station, o.onward);
      refresh();
      $('station').focus();
    });
    return b;
  }));
}

function find(wanted) {
  const everyone = placed();
  if (everyone.length < 2 || !planner) return;
  const plan = planner(everyone.map((f) => f.place));
  result = { ...plan, chosen: plan.options.find((o) => o.station.name === wanted) ?? plan.options[0], shown: false };
  busy = true;
  opening = false;
  const mine = ++run;
  refresh();
  play(() => {
    if (mine !== run) return;
    busy = false;
    result.shown = true;
    refresh();
    $('station').focus({ preventScroll: true });
  });
}
function play(done) {
  const { station, onward } = result.chosen;
  scrollTo({ top: 0 });
  map.play({
    friends: forMap().map((f, i) => ({ ...f, ...result.paths[i] })),
    reach: result.reach, spot: result.spot, station, onward,
  }, done);
}

$('find').addEventListener('click', () => (busy ? map.skip() : find()));
$('replay').addEventListener('click', () => play());
let shareTimer;
$('share').addEventListener('click', async () => {
  const url = toLink(location.origin + location.pathname, friends, result.chosen.station.name);
  // Phones have a good share sheet. Elsewhere, copying is quicker.
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); } catch { prompt('Copy this link', url); return; }
  $('share-text').textContent = 'Link copied';
  clearTimeout(shareTimer);
  shareTimer = setTimeout(() => { $('share-text').textContent = 'Share'; }, 2000);
});
addEventListener('hashchange', () => { if (fromLink(location.hash)) location.reload(); });
$('zoom-in').addEventListener('click', () => map.zoomBy(0.45));
$('zoom-out').addEventListener('click', () => map.zoomBy(1 / 0.45));
$('zoom-fit').addEventListener('click', () => map.resetView());
$('edit').addEventListener('click', () => changed(false));
document.addEventListener('scroll', () => rows.forEach((r) => r.dock()), { capture: true, passive: true });
addEventListener('resize', () => rows.forEach((r) => r.dock()));
document.addEventListener('pointerdown', (e) => rows.forEach((r) => r.leave(e)), { capture: true });
$('add').addEventListener('click', () => {
  const f = newFriend();
  friends.push(f);
  changed();
  rows.get(f).where.focus({ preventScroll: true });
  rows.get(f).li.scrollIntoView({ block: 'nearest' });
});
changed();

loadPlanner().then(({ net, plan }) => {
  planner = plan;
  map.setRoads(net);
}).catch(() => { failed = true; }).finally(() => {
  refresh();
  if (visiting && planner) find(shared.station);
});
