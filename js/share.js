// A meet-up as a link. Everything sits after the "#", which browsers do not send to any server.
import { inSingapore } from './geo.js';

const MOST = 100;

// Pals without a place are kept too, so that everyone's number and colour stay the same.
export function toLink(base, friends, station) {
  const pals = friends.map(({ name, place }) => !place ? [name.trim()] : [
    name.trim(), +place.lat.toFixed(5), +place.lng.toFixed(5),
    place.label === 'Current location' ? 'Pinned on map' : place.label, // it is not the reader's location
  ]);
  const bytes = new TextEncoder().encode(JSON.stringify([station, ...pals]));
  const text = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  return `${base}#meet=${text}`;
}

// Returns { station, friends }, or null when the link is not one of ours or is damaged.
export function fromLink(hash) {
  try {
    const text = hash.match(/^#meet=([\w-]+)$/)[1].replaceAll('-', '+').replaceAll('_', '/');
    const [station, ...pals] = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0))));
    const friends = pals.slice(0, MOST).map(([name, lat, lng, label]) => ({
      name: String(name).slice(0, 24), place: lat === undefined ? null : { label: String(label).slice(0, 100), lat: Number(lat), lng: Number(lng) },
    }));
    const places = friends.flatMap((f) => f.place ?? []);
    return places.length >= 2 && places.every(inSingapore) ? { station: String(station), friends } : null;
  } catch { return null; }
}
