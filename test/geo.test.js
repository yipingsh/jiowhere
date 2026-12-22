import test from 'node:test';
import assert from 'node:assert/strict';
import { distanceKm, inSingapore, project, unproject } from '../js/geo.js';
import { LINES, STATIONS } from '../js/data.js';
import { networkOn } from '../js/network.js';
import { matchStations } from '../js/places.js';

const at = (name) => STATIONS.find((s) => s.name === name);

test('projection round-trips', () => {
  const p = project(1.35, 103.82);
  const q = unproject(p.x, p.y);
  assert.ok(Math.abs(q.lat - 1.35) < 1e-9 && Math.abs(q.lng - 103.82) < 1e-9);
});

test('distance is right for a known pair', () => {
  // Jurong East to Pasir Ris is about 23.5 km in a straight line
  const km = distanceKm(at('Jurong East'), at('Pasir Ris'));
  assert.ok(km > 22.5 && km < 24.5, `${km}`);
});

test('station data is sound', () => {
  const codes = STATIONS.flatMap((s) => s.codes.map((c) => c.code));
  assert.equal(new Set(codes).size, codes.length, 'codes are unique');
  for (const s of STATIONS) {
    assert.ok(inSingapore(s), s.name);
    for (const c of s.codes) assert.ok(LINES[c.line]);
  }
  const code = (n) => at(n).codes.map((c) => c.code).sort().join();
  assert.equal(code('Bishan'), 'CC15,NS17');
  assert.equal(code('Dhoby Ghaut'), 'CC1,NE6,NS24');
  assert.equal(code('Outram Park'), 'EW16,NE3,TE17');
  assert.equal(code('Tampines'), 'DT32,EW2');
  assert.equal(code('Choa Chu Kang'), 'BP1,NS4');
  assert.equal(code('Bukit Panjang'), 'BP6,DT1');
  assert.equal(code('Sengkang'), 'NE16,STC');
  assert.equal(code('Punggol'), 'NE17,PTC');
  const only = (prefix) => codes.filter((c) => c.startsWith(prefix)).length;
  assert.deepEqual(['BP', 'SE', 'SW', 'PE', 'PW'].map(only), [13, 5, 8, 7, 7]);
  assert.equal(STATIONS.length, 184);
});

test('stations match by name start, word start and code', () => {
  assert.equal(matchStations('bish')[0].name, 'Bishan');
  assert.equal(matchStations('ghaut')[0].name, 'Dhoby Ghaut');
  assert.equal(matchStations('ns17')[0].name, 'Bishan');
  assert.equal(matchStations('Bishan MRT')[0].name, 'Bishan');
  assert.deepEqual(matchStations('zzz'), []);
});

test('announced stations appear on their opening day in Singapore, not before', () => {
  const names = (when) => networkOn(new Date(when)).stations.map((s) => s.name);
  const before = names('2026-12-25T23:59+08:00'), after = networkOn(new Date('2026-12-26T00:00+08:00'));
  assert.equal(before.length, 184);
  assert.ok(!before.includes('Xilin'));
  assert.equal(after.stations.length, 187);
  assert.deepEqual(after.stations.find((s) => s.name === 'Sungei Bedok').codes.map((c) => c.code), ['TE31', 'DT37']);
});

test('stations that are built or planned but closed are left out', () => {
  const { stations } = networkOn(new Date('2027-01-01'));
  for (const name of ['Mount Pleasant', 'Marina South', 'Bukit Brown', 'Sungei Kadut', "Founders' Memorial", 'Tengah']) {
    assert.ok(!stations.some((s) => s.name === name), name);
  }
});

test('lines stop at their last open station', () => {
  for (const { lines, stations } of ['2026-12-22', '2026-12-27'].map((d) => networkOn(new Date(d)))) {
    for (const [key, { d }] of Object.entries(lines)) {
      const stops = stations.filter((s) => s.codes.some((c) => c.line === key)).map((s) => project(s.lat, s.lng));
      const ends = d.split('M').filter(Boolean).flatMap((w) => { const p = w.split('L').map((q) => q.trim().split(' ').map(Number)); return [p[0], p.at(-1)]; });
      const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.15;
      for (const e of ends.filter((p) => ends.filter((q) => near(p, q)).length === 1)) {
        assert.ok(stops.some((s) => Math.hypot(s.x - e[0], s.y - e[1]) < 1.5), `${key} runs past its last station at ${e}`);
      }
    }
  }
});
