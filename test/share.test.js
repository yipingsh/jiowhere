import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromLink, toLink } from '../js/share.js';

const pals = [
  { name: 'Wei Ling 😀', place: { label: '123 Simei Street 1', lat: 1.345306618, lng: 103.953187956 } },
  { name: '', place: { label: 'Current location', lat: 1.3331, lng: 103.7423 } },
];
const hash = (link) => new URL(link).hash;

test('a shared link brings back the same meet-up', () => {
  const got = fromLink(hash(toLink('https://example.test/', pals, 'Eunos')));
  assert.equal(got.station, 'Eunos');
  assert.deepEqual(got.friends[0], { name: 'Wei Ling 😀', place: { label: '123 Simei Street 1', lat: 1.34531, lng: 103.95319 } });
  assert.equal(got.friends[1].place.label, 'Pinned on map');
});

test('damaged or foreign links are ignored', () => {
  const good = hash(toLink('https://example.test/', pals, 'Eunos'));
  const abroad = hash(toLink('https://example.test/', [pals[0], { name: '', place: { label: 'x', lat: 51.5, lng: 0 } }], 'Eunos'));
  for (const bad of ['', '#', '#other', '#meet=', '#meet=!!', good.slice(0, 40), abroad, hash(toLink('https://example.test/', [pals[0]], 'Eunos'))]) {
    assert.equal(fromLink(bad), null, bad);
  }
});

test('a big group keeps every name, and a pal without a place keeps their spot', () => {
  const group = Array.from({ length: 40 }, (_, i) => ({ name: i % 3 ? `Pal's name ${i}` : '', place: i === 4 ? null : { label: `Place ${i}`, lat: 1.3 + i / 1000, lng: 103.8 } }));
  const { friends } = fromLink(hash(toLink('https://example.test/', group, 'Eunos')));
  assert.deepEqual(friends.map((f) => f.name), group.map((f) => f.name));
  assert.equal(friends[4].place, null);
});
