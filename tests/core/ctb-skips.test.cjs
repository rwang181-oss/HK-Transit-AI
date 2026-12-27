const test = require('node:test');
const assert = require('node:assert/strict');
const { buildJourneyIndex, loadProjectTopologies } = require('../../scripts/build-journey-index.cjs');
const { estimateRunningTime } = require('../../.core-test-dist/journey/index/runningTime.js');
const { servicePeriod } = require('../../.core-test-dist/journey/index/itinerary.js');
const { priceJourney } = require('../../.core-test-dist/journey/index/timing.js');

const index = buildJourneyIndex(loadProjectTopologies());
index.hubById = new Map(index.hubs.map(hub => [hub.id, hub]));
const route = index.routes['CTB:7:O'];
const at = Date.parse('2026-12-19T10:30:00+08:00');
const skipped = servicePeriod(route, 1, at, 21).skipped;
const duration = (a, b) => route.cumulativeMinutes[b] - route.cumulativeMinutes[a];

test('daytime stop omissions use same-direction Citybus pole pairs and retain the end-to-end schedule', () => {
  const estimate = (a, b) => estimateRunningTime(route, a, b, at, skipped, index);
  assert.equal(servicePeriod(route, 1, at, 5), null);
  assert.ok(skipped.includes(5) && skipped.includes(9));
  for (const [a, b] of [[4, 8], [8, 13], [1, 21]]) {
    const adjusted = estimate(a, b);
    assert.ok(adjusted.minutes > 0 && adjusted.minutes < duration(a, b));
    assert.ok(adjusted.uncertainty > 0);
  }
  const end = route.hubs.length - 1;
  assert.ok(Math.abs(estimate(0, end).minutes - duration(0, end)) < 0.001);
  const ride = {
    provider: route.provider, route: route.route, bound: route.bound, kind: 'ride',
    fromHubId: route.hubs[1], toHubId: route.hubs[21], fromSeq: 1, toSeq: 21, minutes: duration(1, 21),
  };
  const reprice = leg => priceJourney(index, index.hubById.get(ride.fromHubId),
    index.hubById.get(ride.toHubId), [leg], at);
  const priced = reprice(ride);
  assert.equal(priced.waitMin, 10);
  assert.equal(priced.rideMinutes, estimate(1, 21).minutes);
  assert.equal(reprice(priced.itinerary.legs[0]).rideMinutes, priced.rideMinutes);
  const noBypass = { ...route, intervals: undefined, windows: [[127, 0, 1440, 20]] };
  const changed = { ...index, routes: { ...index.routes, [route.routeKey]: noBypass } };
  const refreshed = priceJourney(changed, priced.boardHub, priced.alightHub, priced.itinerary.legs, at);
  assert.equal(refreshed.rideMinutes, duration(1, 21));
});

test('missing evidence, wrong poles at shared hubs and conflicting schedules leave the estimate unchanged', () => {
  const wrongPole = { ...route, stopOverrides: { ...route.stopOverrides, 8: 'another pole' } };
  assert.equal(estimateRunningTime(wrongPole, 1, 21, at, skipped, index), undefined);
  const isolated = { ...index, routes: { [route.routeKey]: route } };
  assert.equal(estimateRunningTime(route, 1, 21, at, skipped, isolated), undefined);
  const conflicting = { ...index, routes: Object.fromEntries(Object.entries(index.routes).map(([id, r]) =>
    [id, r.provider === 'CTB' && r !== route ? { ...r, cumulativeMinutes: r.cumulativeMinutes.map(x => x * 30) } : r])) };
  assert.equal(estimateRunningTime(route, 1, 21, at, skipped, conflicting), undefined);
});
