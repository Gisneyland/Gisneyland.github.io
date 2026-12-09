const assert = require('node:assert/strict');
const test = require('node:test');
const model = require('../assets/js/cdc-upload-model.js');

test('institution and seeded landmark entries with the same place identity deduplicate before tie resolution', () => {
  const places = [
    { name: '風城部屋', label: '風城部屋', coordinates: [120.9719, 24.8036] },
    { institutionId: 'inst-1', name: '風城部屋', label: '風城部屋', coordinates: [120.9719, 24.8036] },
    { name: '其他地點', label: '其他地點', coordinates: [121, 25] },
    { institutionId: 'inst-2', name: '風城部屋', label: '風城部屋', coordinates: [121, 24.8036] }
  ];
  const identities = [...new Set(places.map(model.placeIdentity))];
  assert.equal(identities.length, 3);
  assert.equal(model.placeIdentity(places[0]), model.placeIdentity(places[1]));
  assert.notEqual(model.placeIdentity(places[0]), model.placeIdentity(places[3]));
});
