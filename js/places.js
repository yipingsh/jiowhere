// Turning what someone types into a location: MRT stations from local data, everything else from OneMap
// (through api/places.js), or from Photon when OneMap is not set up or not responding.
import { STATIONS } from './data.js';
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

// Services sometimes hang rather than fail, so give up on them after a few seconds.
const get = (url, signal) => {
  const late = AbortSignal.timeout(6000);
  return fetch(url, { signal: signal ? AbortSignal.any([signal, late]) : late });
};
let oneMap = true;
// Undefined means OneMap had no answer to give, so try elsewhere.
async function askOneMap(params, signal) {
  if (!oneMap) return undefined;
  try {
    const res = await get(`/api/places?${new URLSearchParams(params)}`, signal);
    if (res.status === 501 || res.status === 404) oneMap = false;
    return res.ok ? await res.json() : undefined;
  } catch (e) {
    if (signal?.aborted) throw e;
    return undefined;
  }
}

// The postcode in "S(098585)", "098 585" or "1 Harbourfront Walk, Singapore 098585". Searching those as typed finds nothing.
export function postcodeIn(text) {
  const spaced = text.match(/^\s*(?:s|sg|singapore)?[\s(]*(\d{3})\s+(\d{3})[\s)]*$/i);
  return spaced ? spaced[1] + spaced[2] : text.match(/(?:^|\D)(\d{6})(?!\d)/)?.[1];
}

export async function searchPlaces(text, signal) {
  const postcode = postcodeIn(text), query = postcode ?? text;
  const official = await askOneMap({ q: query }, signal);
  // OneMap lists every postcode, so one it does not know is a typo.
  if (official?.length || (official && postcode)) return official.filter(inSingapore);
  try {
    return await askPhoton(query, signal);
  } catch (e) {
    if (official && !signal?.aborted) return []; // OneMap did answer, it just had no match
    throw e;
  }
}

async function askPhoton(query, signal) {
  const params = new URLSearchParams({
    q: query, limit: '8', lang: 'en',
    bbox: [BOUNDS.west, BOUNDS.south, BOUNDS.east, BOUNDS.north].join(),
  });
  const res = await get(`https://photon.komoot.io/api/?${params}`, signal);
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
  const official = await askOneMap({ lat: lat.toFixed(6), lng: lng.toFixed(6) });
  if (official) return official.label;
  const params = new URLSearchParams({ lat: lat.toFixed(6), lon: lng.toFixed(6), lang: 'en', limit: '8' });
  const res = await get(`https://photon.komoot.io/reverse?${params}`);
  if (!res.ok) return null;
  // Results come nearest first. A full address close by says more than a street or postal code alone.
  const found = (await res.json()).features.filter((f) => f.properties.countrycode === 'SG').map((f) => ({
    ...f.properties, away: distanceKm({ lat, lng }, { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }),
  }));
  const exact = found.find((p) => p.housenumber && p.street && p.away < 0.08);
  if (exact) return `${exact.housenumber} ${exact.street}`;
  // Constituencies, land parcels, postal codes and the country itself are no help in finding a spot.
  const vague = (p) => ['boundary', 'landuse'].includes(p.osm_key) || ['country', 'postcode'].includes(p.osm_value);
  const rough = found.find((p) => p.street || (p.name && !vague(p)));
  return rough ? `Near ${(rough.street || rough.name).split(',')[0]}` : null;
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
