const test = require('node:test');
const assert = require('node:assert/strict');
const { buildJourneyIndex, loadProjectTopologies } = require('../../scripts/build-journey-index.cjs');
const {
  combineServices,
  findJointStop,
  withJointDepartures,
} = require('../../.core-test-dist/journey/index/joint.js');
const { canWalk, visibleJourneys, walkingChoice } = require('../../.core-test-dist/journey/index/choices.js');
const {
  refreshJourneyTimes,
  createProgressiveJourneySession,
} = require('../../.core-test-dist/journey/index/progressivePlanner.js');
const { planFastJourney } = require('../../.core-test-dist/journey/index/fastPlanner.js');
const index = buildJourneyIndex(loadProjectTopologies());
index.hubById = new Map(index.hubs.map((h) => [h.id, h]));
const time = Date.parse('2027-01-02T10:30:00+08:00');
const point = (route, i) => {
  const hub = index.hubById.get(route.hubs.at(i));
  return { lat: hub.lat, lng: hub.lng, name: hub.name_tc };
};
const line = index.routes['KMB:116:O'];
const a = point(line, 0),
  b = point(line, -1);

test('match the same direction by stop alignment, even with opposite bound names and an extra start stop', () => {
  for (const route of ['103', '116', '680', '905', 'S1', 'R8']) {
    for (const key of ['O', 'I']) {
      const service = index.routes['KMB:' + route + ':' + key];
      if (!service) continue;
      const match = findJointStop(index, service, 0);
      assert.equal(match?.route.provider, 'CTB', service.routeKey);
      assert.equal(findJointStop(index, match.route, match.seq)?.route.routeKey, service.routeKey);
    }
  }
  assert.equal(findJointStop(index, index.routes['CTB:905:O'], 0), undefined);
  assert.equal(findJointStop(index, index.routes['KMB:1:O'], 0), undefined);
});
test('merge joint cards, keep independent services and use earliest valid partner arrival', async () => {
  const other = findJointStop(index, line, 0).route;
  const option = (r) => ({
    itinerary: {
      legs: [
        {
          kind: 'ride',
          provider: r.provider,
          route: r.route,
          bound: r.bound,
          fromSeq: 0,
          toSeq: r.hubs.length - 1,
        },
      ],
    },
  });
  const merged = combineServices(index, [line, other, index.routes['CTB:1:O']].map(option));
  assert.equal(merged.length, 2);
  assert.equal(merged[0].itinerary.legs[0].joint, true);
  const calls = [];
  const fetch = withJointDepartures(index, async (provider, code, bound, id, walk, variant, seq) => {
    calls.push([provider, bound, seq]);
    return { status: 'live', departureAtMs: time + (provider === 'CTB' ? 4 : 6) * 60000 };
  });
  assert.equal((await fetch('KMB', '116', 'O', '', 2, undefined, 1)).departureAtMs, time + 240000);
  assert.deepEqual(calls, [
    ['KMB', 'O', 1],
    ['CTB', 'I', 1],
  ]);
});
test('filter before removing dominated cards so a minibus is still discoverable', () => {
  const row = (provider, minutes, meters) => ({
    totalMinutes: minutes,
    walkingMeters: meters,
    itinerary: { transfers: 0, isDirect: true, legs: [{ provider, kind: 'ride' }] },
  });
  const rows = [row('KMB', 5, 100), row('GMB', 7, 200), row('CTB', 6, 50)];
  assert.deepEqual(visibleJourneys(rows, 'fastest'), [rows[0], rows[2]]);
  assert.deepEqual(visibleJourneys(rows, 'lessWalking'), [rows[2], rows[0]]);
  assert.deepEqual(visibleJourneys(rows, 'recommended', { minibusOnly: true }), [rows[1]]);
});
test('walk-only within 1.2 km survives a router outage and never requests a vehicle ETA', async () => {
  const near = { ...a, lat: a.lat + 0.01 };
  assert.equal(canWalk(a, near), true);
  assert.equal(canWalk(a, { ...a, lat: a.lat + 0.011 }), false);
  const row = await walkingChoice(index, a, near, time, async () => {
    throw Error('offline');
  });
  assert.equal(row.walkingSource, 'estimated');
  assert.equal(row.itinerary.legs.length, 0);
  let updated;
  await refreshJourneyTimes(
    [row],
    a,
    near,
    (_, r) => (updated = r),
    () => true,
    { now: () => time + 30000, fetchDeparture: assert.fail },
    async () => index
  );
  assert.equal(updated.arrivalWindow.estimatedArrivalMs, row.arrivalWindow.estimatedArrivalMs + 30000);
});
test('live timetable refresh reuses walks, leaves card identity intact, and ignores an obsolete response', async () => {
  const [row] = planFastJourney(index, a, b, 'recommended', { nowMs: time });
  let value;
  let active = true;
  const run = () =>
    refreshJourneyTimes(
      [row],
      a,
      b,
      (_, r) => (value = r),
      () => active,
      {
        now: () => time,
        routeWalking: assert.fail,
        fetchDeparture: async () => ({
          minutes: 10,
          departureAtMs: time + 600000,
          catchable: true,
          status: 'live',
        }),
      },
      async () => index
    );
  await run();
  assert.equal(value.id, row.id);
  assert.equal(value.checkedAtMs, time);
  assert.equal(value.waitStatus, 'live');
  assert.equal(value.access, row.access);
  value = null;
  const refresh = run();
  active = false;
  await refresh;
  assert.equal(value, null);
});
test('a routed walk replaces a one-minute shuttle but the less walking view can still show it', () => {
  const walk = {
    walkOnly: true,
    walkingSource: 'routed',
    totalMinutes: 2,
    walkingMeters: 128,
    itinerary: { isDirect: true, transfers: 0, legs: [] },
  };
  const vehicle = {
    totalMinutes: 8,
    walkingMeters: 111,
    itinerary: { isDirect: true, transfers: 0, legs: [{ kind: 'ride', provider: 'GMB', minutes: 1 }] },
  };
  assert.deepEqual(visibleJourneys([vehicle, walk], 'recommended'), [walk]);
  assert.equal(visibleJourneys([vehicle, walk], 'lessWalking')[0], vehicle);
  assert.equal(visibleJourneys([vehicle, walk], 'recommended', { minibusOnly: true })[0], vehicle);
});

test('a short walk is in the fast preview and is refined independently of operator replies', async () => {
  const start = { lat: 22.28215, lng: 114.15768, name: 'Central' };
  const end = { lat: 22.28467, lng: 114.15822, name: 'Hong Kong' };
  let done = false,
    release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let walkReady;
  const ready = new Promise((resolve) => {
    walkReady = resolve;
  });
  const session = createProgressiveJourneySession(start, end, 'recommended', {
    loadIndex: async () => index,
    onWalkReady: walkReady,
    refinementDeps: {
      now: () => time,
      yieldToBrowser: async () => {},
      routeWalking: async (from, to) => ({ minutes: 2, meters: 128, source: 'routed', geometry: [from, to] }),
      fetchDeparture: async () => {
        await pending;
        return { status: 'unavailable', minutes: 10, departureAtMs: time + 600000, catchable: true };
      },
    },
  });
  const preview = await session.initial;
  assert.ok(preview.some((o) => o.walkOnly));
  session.refined.then(() => {
    done = true;
  });
  const walk = await ready;
  assert.equal(walk.walkingSource, 'routed');
  assert.equal(done, false);
  release();
  const refined = await session.refined;
  assert.equal(refined.filter((o) => o.walkOnly).length, 1);
});
