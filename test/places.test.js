import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import handler, { plain } from '../api/places.js';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; delete process.env.ONEMAP_EMAIL; delete process.env.ONEMAP_PASSWORD; });
const call = async (query) => {
  const out = { headers: {} };
  const res = { setHeader: (k, v) => { out.headers[k] = v; }, status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
  await handler({ query }, res);
  return out;
};
const reply = (status, body) => new Response(JSON.stringify(body), { status });
const setUp = () => { process.env.ONEMAP_EMAIL = 'test@example.com'; process.env.ONEMAP_PASSWORD = 'not-a-real-one'; };

test('without a login the function says so, so the site can use Photon', async () => {
  assert.equal((await call({ q: 'simei' })).status, 501);
});

test('search logs in once, renews a refused token, and tidies addresses', async () => {
  setUp();
  let logins = 0, refused = false;
  globalThis.fetch = async (url, { headers } = {}) => {
    if (url.includes('getToken')) return reply(200, { access_token: `t${++logins}`, expiry_timestamp: String(Date.now() / 1000 + 86400) });
    if (headers.Authorization === 't1') { refused = true; return reply(401, {}); }
    return reply(200, { results: [
      { SEARCHVAL: 'X', BLK_NO: '123', ROAD_NAME: 'SIMEI STREET 1', BUILDING: 'NIL', POSTAL: '520123', LATITUDE: '1.3456', LONGITUDE: '103.9536' },
      { SEARCHVAL: 'Y', BLK_NO: '3', ROAD_NAME: 'SIMEI STREET 6', BUILDING: 'EASTPOINT MALL', POSTAL: '528833', LATITUDE: '1.3429', LONGITUDE: '103.9528' },
    ] });
  };
  const { status, body } = await call({ q: 'simei' });
  assert.equal(status, 200);
  assert.ok(refused);
  assert.equal(logins, 2);
  assert.deepEqual(body.map((p) => [p.label, p.detail]), [['123 Simei Street 1', '520123'], ['Eastpoint Mall', '3 Simei Street 6, 528833']]);
});

test('a pin gets its address, and trouble at OneMap is reported', async () => {
  setUp();
  globalThis.fetch = async (url) => (url.includes('getToken') ? reply(200, { access_token: 't', expiry_timestamp: '9999999999' })
    : reply(200, { GeocodeInfo: [{ BLOCK: '230', ROAD: 'SIMEI STREET 4', BUILDINGNAME: 'null' }] }));
  assert.deepEqual((await call({ lat: '1.3425', lng: '103.9575' })).body, { label: '230 Simei Street 4' });
  assert.equal((await call({ lat: '51.5', lng: '0' })).status, 400);
  const log = console.error; console.error = () => {};
  globalThis.fetch = async () => reply(500, {});
  assert.equal((await call({ q: 'simei' })).status, 502);
  console.error = log;
});

test('a pin in the forest is never named after the whole island', async () => {
  setUp();
  const island = { BLOCK: 'null', ROAD: 'NIL', BUILDINGNAME: 'SINGAPORE - MAIN ISLAND' };
  const at = async (...GeocodeInfo) => {
    globalThis.fetch = async (url) => reply(200, url.includes('getToken') ? { access_token: 't', expiry_timestamp: '9999999999' } : { GeocodeInfo });
    return (await call({ lat: '1.41', lng: '103.815' })).body;
  };
  assert.equal(await at(island), null); // the site then asks Photon
  assert.deepEqual(await at(island, { ROAD: 'SELETAR EXPRESSWAY' }), { label: 'Near Seletar Expressway' });
});

test('the backup service skips constituencies and the country', async () => {
  const { addressAt } = await import('../js/places.js');
  const spot = (properties) => ({ properties: { countrycode: 'SG', ...properties }, geometry: { coordinates: [103.79, 1.365] } });
  globalThis.fetch = async (url) => (url.startsWith('/api') ? reply(200, null) : reply(200, { features: [
    spot({ name: 'Holland-Bukit Timah GRC', osm_key: 'boundary', osm_value: 'political' }),
    spot({ name: 'Singapore', osm_key: 'place', osm_value: 'country' }),
    spot({ name: 'Bukit Saleh', osm_key: 'natural', osm_value: 'peak' }),
  ] }));
  assert.equal(await addressAt({ lat: 1.365, lng: 103.79 }), 'Near Bukit Saleh');
});

test('block prefixes are dropped before searching', () => {
  assert.equal(plain('Blk 123 Simei'), '123 Simei');
  assert.equal(plain('block 230A simei street 4'), '230A simei street 4');
  assert.equal(plain('Block Arcade'), 'Block Arcade');
});
