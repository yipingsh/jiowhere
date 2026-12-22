// Map projection and distance. No DOM in here.

export const VIEW = { w: 1000, h: 611 };
export const BOUNDS = { west: 103.6, east: 104.05, north: 1.475, south: 1.2 };
const SCALE = VIEW.w / (BOUNDS.east - BOUNDS.west);

// Singapore sits on the equator, so a plain equirectangular projection is effectively undistorted.
export const project = (lat, lng) => ({
  x: (lng - BOUNDS.west) * SCALE,
  y: (BOUNDS.north - lat) * SCALE,
});
export const unproject = (x, y) => ({
  lat: BOUNDS.north - y / SCALE,
  lng: BOUNDS.west + x / SCALE,
});

export const inSingapore = ({ lat, lng }) =>
  lat > BOUNDS.south && lat < BOUNDS.north && lng > BOUNDS.west && lng < BOUNDS.east;

const rad = (d) => (d * Math.PI) / 180;
export function distanceKm(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

// Map units to kilometres
export const KM = distanceKm(unproject(0, VIEW.h / 2), unproject(1, VIEW.h / 2));
