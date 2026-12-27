const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTransitNetwork } = require('../../.core-test-dist/journey/index/loader.js');
const { nearbyHubs, NEARBY_RADIUS_METERS } = require('../../.core-test-dist/journey/index/nearby.js');
const { boardingQueries, navigationDepartures } = require('../../.core-test-dist/journey/index/navigationDepartures.js');
const { servicesAtHub, routeDetailPath } = require('../../.core-test-dist/journey/search/routeDetails.js');

(async () => {
  // Only the two static, same-origin network files are available. No operator API.
  const index = await loadTransitNetwork({
    basePath: '/data',
    fetchImpl: async (url) => ({
      ok: true,
      json: async () => JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../public/data/journey', path.basename(url)), 'utf8')),
    }),
  });
  const stanley = nearbyHubs(index, { lat: 22.219069792091, lng: 114.21291885053 });
  assert.ok(stanley.length > 0);
  assert.ok(stanley[0].distance < 25, 'Stanley Village should show a local stop, not Ocean Park');
  assert.ok(stanley.every((item, i) => item.distance <= NEARBY_RADIUS_METERS &&
    (!i || item.distance >= stanley[i - 1].distance)));
  const providers = new Set(stanley.flatMap(({ hub }) => hub.members.map((m) => m.provider)));
  assert.ok(providers.has('CTB') && providers.has('GMB'));
  const directions = servicesAtHub(index, stanley[0].hub);
  assert.ok(directions.length && directions[0].dest_tc);
  assert.ok(routeDetailPath(directions[0]).startsWith('/route-detail?'));
  assert.ok(routeDetailPath(directions[0]).includes('stopId=' + directions[0].stopId));
  const central = nearbyHubs(index, { lat: 22.282, lng: 114.158 });
  assert.ok(central.some(({ hub }) => hub.members.some((m) => m.provider === 'MTR')));
  assert.deepEqual(nearbyHubs(index, { lat: 22.1, lng: 114.1 }), []);

  function makeLeg(service) {
    const { provider, route, bound, routeVariant, hubs } = service;
    return { provider, route, bound, routeVariant, kind: 'ride',
      fromHubId: hubs[1], toHubId: hubs[hubs.length - 1], fromSeq: 1, toSeq: hubs.length - 1 };
  }
  const rail = makeLeg(Object.values(index.routes).find(r => r.provider === 'MTR' && r.hubs.length > 3));
  const [railQuery] = boardingQueries(index, rail);
  assert.ok(railQuery.stopId && railQuery.alightStopId);
  assert.equal(railQuery.stopSeq, 2);
  const joint = Object.values(index.routes).filter(r => r.provider === 'KMB' && r.route === '116')
    .map(makeLeg).find(leg => boardingQueries(index, leg).length === 2);
  assert.ok(joint, 'the joint service should resolve both operators');
  const next = Date.now() + 90_000;
  const live = await navigationDepartures(index, joint, async query => {
    if (query.provider === 'KMB') throw new Error('offline');
    return [{ eta: new Date(next).toISOString() }];
  });
  assert.deepEqual(live, [next], 'an operator failure must not hide the other departure');
  console.log('nearby.test.cjs: PASS');
})().catch((error) => { console.error(error); process.exitCode = 1; });
