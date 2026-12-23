// Address search through OneMap. OneMap needs an account, and its login must not reach the browser,
// so the site asks this function instead. Set ONEMAP_EMAIL and ONEMAP_PASSWORD in Vercel to turn it on.
//   /api/places?q=simei street 1     → [{ label, detail, lat, lng }]
//   /api/places?lat=1.3456&lng=103.9 → { label } or null
const HOST = 'https://www.onemap.gov.sg/api';
let token = null; // { value, until }, kept while this function stays warm

async function login() {
  const res = await fetch(`${HOST}/auth/post/getToken`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ email: process.env.ONEMAP_EMAIL, password: process.env.ONEMAP_PASSWORD }),
  });
  if (!res.ok) throw new Error(`OneMap login failed: ${res.status}`);
  const { access_token: value, expiry_timestamp: until } = await res.json();
  token = { value, until: Number(until) * 1000 - 600000 };
}
async function ask(path, params, again = true) {
  if (!token || Date.now() > token.until) await login();
  const res = await fetch(`${HOST}${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: token.value }, signal: AbortSignal.timeout(5000),
  });
  if (res.status === 401 && again) { token = null; return ask(path, params, false); }
  if (!res.ok) throw new Error(`OneMap answered ${res.status}`);
  return res.json();
}

// OneMap lists "123 SIMEI STREET 1", so "blk 123 simei" would find nothing.
export const plain = (q) => q.replace(/\b(blk|block)\b\.?\s*(?=\d)/gi, '').trim();
const has = (s) => s && s !== 'NIL' && s !== 'null';
const tidy = (s) => s.toLowerCase().replace(/(^|[\s(/@-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

export function fromSearch({ results = [] }) {
  const seen = new Set();
  return results.flatMap((r) => {
    const address = tidy([r.BLK_NO, r.ROAD_NAME].filter(has).join(' '));
    const name = has(r.BUILDING) ? tidy(r.BUILDING) : '';
    const label = name || address || tidy(r.SEARCHVAL ?? '');
    const detail = [name && address, has(r.POSTAL) && r.POSTAL].filter(Boolean).join(', ');
    const lat = Number(r.LATITUDE), lng = Number(r.LONGITUDE);
    if (!label || !lat || !lng || seen.has(label + detail)) return [];
    seen.add(label + detail);
    return [{ label, detail, lat, lng }];
  }).slice(0, 5);
}
export function fromReverse({ GeocodeInfo = [] }) {
  // Away from any building, OneMap can answer "SINGAPORE - MAIN ISLAND", which says nothing.
  const named = (r) => has(r.BUILDINGNAME) && !/main island/i.test(r.BUILDINGNAME);
  const r = GeocodeInfo.find((g) => has(g.ROAD) || named(g));
  if (!r) return null;
  const address = tidy([r.BLOCK, r.ROAD].filter(has).join(' '));
  if (has(r.BLOCK) && address) return { label: address };
  const rough = address || (named(r) ? tidy(r.BUILDINGNAME) : '');
  return rough ? { label: `Near ${rough}` } : null;
}

export default async function handler(req, res) {
  if (!process.env.ONEMAP_EMAIL || !process.env.ONEMAP_PASSWORD) return res.status(501).json({ error: 'OneMap is not set up' });
  const { q, lat, lng } = req.query;
  try {
    let out;
    if (typeof q === 'string' && q.trim() && q.length <= 100) {
      out = fromSearch(await ask('/common/elastic/search', { searchVal: plain(q), returnGeom: 'Y', getAddrDetails: 'Y', pageNum: 1 }));
    } else if (Number(lat) > 1.1 && Number(lat) < 1.5 && Number(lng) > 103.5 && Number(lng) < 104.2) {
      out = fromReverse(await ask('/public/revgeocode', { location: `${Number(lat)},${Number(lng)}`, buffer: 50, addressType: 'All', otherFeatures: 'N' }));
    } else return res.status(400).json({ error: 'Give q, or lat and lng in Singapore' });
    res.setHeader('Cache-Control', 'private, max-age=86400');
    return res.status(200).json(out);
  } catch (e) {
    console.error(e.message);
    return res.status(502).json({ error: 'OneMap is not responding' });
  }
}
