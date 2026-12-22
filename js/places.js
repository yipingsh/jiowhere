// Turning what someone types into a location: MRT stations from local data, everything else from Photon.
import { STATIONS } from './network.js';
import { BOUNDS, distanceKm, inSingapore } from './geo.js';

export function matchStations(query, limit = 3) {
  const q = query.toLowerCase().replace(/\s*\b(mrt|station)\b/g, '').trim();
  if (!q) return [];
  const rank = (s) => {
    const name = s.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    if (s.codes.some((c) => c.code.toLowerCase() === q)) return 0;
    if (name.includes(' ' + q)) return 1;
    return -1;
  };
  return STATIONS.map((s) => [rank(s), s]).filter(([r]) => r >= 0)
    .sort((a, b) => a[0] - b[0]).slice(0, limit).map(([, s]) => s);
}

export async function searchPlaces(query, signal) {
  const params = new URLSearchParams({
    q: query, limit: '8', lang: 'en',
    bbox: [BOUNDS.west, BOUNDS.south, BOUNDS.east, BOUNDS.north].join(),
  });
  const res = await fetch(`https://photon.komoot.io/api/?${params}`, { signal });
  if (!res.ok) throw new Error(`Search failed: ${res.status}`);
  const seen = new Set();
  return (await res.json()).features.flatMap((f) => {
    const p = f.properties;
    const [lng, lat] = f.geometry.coordinates;
    const address = [p.housenumber, p.street].filter(Boolean).join(' ');
    const label = p.name || address;
    const detail = [p.name && address, p.district || p.locality, p.postcode].filter(Boolean).join(', ');
    if (p.countrycode !== 'SG' || !label || !inSingapore({ lat, lng })) return [];
    if (seen.has(label + p.district)) return [];
    seen.add(label + p.district);
    return [{ label, detail, lat, lng }];
  }).slice(0, 5);
}

export async function addressAt({ lat, lng }) {
  const params = new URLSearchParams({ lat: lat.toFixed(6), lon: lng.toFixed(6), lang: 'en', limit: '8' });
  const res = await fetch(`https://photon.komoot.io/reverse?${params}`);
  if (!res.ok) return null;
  // Results come nearest first. A full address close by says more than a street or postal code alone.
  const found = (await res.json()).features.filter((f) => f.properties.countrycode === 'SG').map((f) => ({
    ...f.properties, away: distanceKm({ lat, lng }, { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }),
  }));
  const exact = found.find((p) => p.housenumber && p.street && p.away < 0.08);
  if (exact) return `${exact.housenumber} ${exact.street}`;
  const rough = found.find((p) => p.street || p.name);
  return rough ? `Near ${rough.street || rough.name}` : null;
}

export const locateMe = () => new Promise((resolve, reject) => {
  if (!navigator.geolocation) return reject(new Error('This browser can’t share your location.'));
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      const here = { label: 'Current location', lat: coords.latitude, lng: coords.longitude };
      if (inSingapore(here)) resolve(here);
      else reject(new Error('You seem to be outside Singapore. Type a place instead.'));
    },
    () => reject(new Error('Couldn’t get your location. Type a place instead.')),
    { timeout: 10000, maximumAge: 60000 },
  );
});
