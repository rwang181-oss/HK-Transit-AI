const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { buildJourneyIndex, loadProjectTopologies } = require('../../scripts/build-journey-index.cjs');
const { createProgressiveJourneySession } = require('../../.core-test-dist/journey/index/progressivePlanner');
const { runsNear, expectedWait } = require('../../.core-test-dist/journey/index/itinerary');
const { conservativeWalkingRoute } = require('../../.core-test-dist/journey/walking/walkingRouter');
const index = buildJourneyIndex(loadProjectTopologies());
index.hubById = new Map(index.hubs.map((h) => [h.id, h]));
const at = Date.parse('2026-12-19T10:30:00+08:00');
const trip = async (a, b, via) => {
  const rows = await createProgressiveJourneySession(
    { lat: a[0], lng: a[1], name: 'a' },
    { lat: b[0], lng: b[1], name: 'b' },
    'recommended',
    {
      via,
      departureMs: at,
      loadIndex: async () => index,
      refinementDeps: {
        routeWalking: conservativeWalkingRoute,
        fetchDeparture: async () => assert.fail('scheduled ETA'),
        yieldToBrowser: async () => {},
      },
    },
  ).refined;
  return rows.map((o) =>
    o.itinerary.legs
      .filter((l) => l.kind === 'ride')
      .map((l) => l.provider + ':' + l.route.split('~')[0])
      .join('/'),
  );
};
test('weekday and weekend trunk services coexist with late diversions on Citybus', () => {
  const r = index.routes['CTB:7:O'];
  assert.ok(runsNear(r, 0, at));
  assert.ok(!runsNear(r, 0, at - 8 * 3600000));
  assert.ok(expectedWait(r, 0, at) > 0);
});
test('a direct minibus serving a dense destination remains visible alongside rail alternatives', async () => {
  const lines = await trip([22.2609, 114.13009], [22.28019, 114.18424]);
  assert.ok(lines.includes('GMB:10'), lines.join(' '));
});
test('separate roadside poles can connect two minibuses or a minibus and a bus', async () => {
  const lines = await trip([22.41951, 114.20516], [22.37994, 114.20129]);
  assert.ok(lines.includes('GMB:28K/GMB:811'), lines.join(' '));
  assert.ok(lines.includes('GMB:28K/KMB:A41'), lines.join(' '));
  const withBus = await trip([22.41951, 114.20516], [22.37994, 114.20129], ['28K', 'A41']);
  assert.deepEqual(withBus, ['GMB:28K/KMB:A41']);
  assert.deepEqual(await trip([22.41951, 114.20516], [22.37994, 114.20129], ['A41', '28K']), []);
});
test('minibus feeders survive an interchange between two MTR lines', async () => {
  const lines = await trip([22.24956, 114.15436], [22.28121, 114.1284]);
  assert.ok(lines.some((l) => l.startsWith('GMB:') && l.endsWith('/MTR:SIL/MTR:ISL')));
  assert.ok(lines.includes('GMB:39C/MTR:SIL/MTR:ISL'), lines.join(' '));
  const filtered = await trip([22.24956, 114.15436], [22.28121, 114.1284], ['39C']);
  assert.ok(filtered.includes('GMB:39C/MTR:SIL/MTR:ISL'), filtered.join(' '));
  for (const want of ['GMB:63A/GMB:23', 'CTB:7'])
    assert.ok(lines.includes(want), want + ' in ' + lines.join(' '));
});
test('grade-separated segments do not intersect, one-way links and hours are respected', () => {
  const { findFootpath, makeGraph } = require('../../.core-test-dist/journey/walking/footpaths');
  const links = [
    [1, 0, 1, 1, 0, 1000, 0, 0, 10000, 30000, 10000, 30100],
    [2, 1, 2, 2, 1, 1000, 0, [1, [[32, 600, 700]]], 10000, 30100, 10100, 30100],
    [3, 2, 3, 1, 0, 1000, 0, 0, 10100, 30100, 10100, 30000],
    [4, 4, 5, 1, 0, 1000, 0, 0, 10000, 30050, 10100, 30050],
  ];
  const a = { lat: 22.3, lng: 114.1 },
    b = { lat: 22.3, lng: 114.101 };
  const graph = makeGraph(links);
  const path = findFootpath([graph], a, b, at);
  assert.ok(path.meters >= 299 && path.geometry.length >= 4);
  assert.equal(findFootpath([graph], b, a, at), null);
  assert.equal(findFootpath([graph], a, b, at + 7200000), null);
});

test('Citybus patterns preserve departure gaps, split circular trips and skipped poles', () => {
  const day = index.routes['CTB:7:O'];
  assert.equal(expectedWait(day, 0, at), 10);
  assert.equal(runsNear(day, 0, at, 5), false);
  assert.equal(runsNear(day, 0, at, 13), true);
  const loop = index.routes['CTB:22X:I'];
  assert.ok(loop.windows.some((w) => w[0] & 32));
  assert.ok(loop.cumulativeMinutes.at(-1) > 0 && loop.cumulativeMinutes.at(-1) < 8);
  const evening = index.routes['CTB:X962:O'];
  assert.ok(!runsNear(evening, 0, at));
  const pm = Date.parse('2026-12-18T17:45:00+08:00');
  assert.equal(expectedWait(evening, 0, pm), 5);
  assert.equal(
    runsNear(
      {
        ...evening,
        windows: [
          [16, 1000, 1000, 0],
          [16, 1100, 1100, 0],
        ],
      },
      0,
      pm,
    ),
    false,
  );
  const night = { ...day, windows: [[16, 1450, 1500, 12]] };
  assert.equal(expectedWait(night, 0, Date.parse('2026-12-19T00:30:00+08:00')), 6);
  assert.equal(runsNear({ ...day, route: 'NA9', windows: undefined }, 0, at), false);
});
test('whole-network road profiles preserve bus totals, monotonic stops and plausible express weights', () => {
  const times = require('../../src/data/bus_times.json');
  const intervals = require('../../src/data/bus_intervals.json');
  let roads = 0,
    city = 0;
  for (const [key, route] of Object.entries(index.routes)) {
    const timing = times[key];
    if (!timing) continue;
    const [, duration, , road] = timing;
    const cumulative = route.cumulativeMinutes;
    if (route.provider === 'CTB' && route.windows?.length) city++;
    if (!road) continue;
    assert.equal(cumulative.length, route.hubs.length, key);
    assert.ok(road.every((m) => m > 0));
    assert.ok(
      cumulative.every((m, i) => Number.isFinite(m) && (!i || m > cumulative[i - 1])),
      key,
    );
    // The weekly KMB snapshot can change the stops before the next timetable import.
    // Check that reroutes reject stale data even when their stop count is unchanged.
    if (route.provider === 'KMB') {
      const stops = route.hubs.map((id, i) => route.stopOverrides?.[i] ??
        index.hubById.get(id).members.find((m) => m.provider === 'KMB').stopId);
      const signature = createHash('sha256').update(stops.join(',')).digest('hex').slice(0, 16);
      if (signature !== timing[0]) {
        assert.equal(route.windows, undefined, key);
        if (intervals[key]?.[0] !== signature) assert.equal(route.intervals, undefined, key);
        continue;
      }
    }
    roads++;
    assert.equal(road.length, route.hubs.length - 1, key);
    if (route.provider !== 'GMB') assert.ok(Math.abs(cumulative.at(-1) - duration) < 0.001, key);
  }
  assert.ok(roads > 3000 && city >= 640);
  const motorway = index.routes['KMB:271:O'].cumulativeMinutes;
  assert.ok(motorway[8] - motorway[7] < 22);
  assert.ok(index.routes['GMB:101M~2003240-I:I'].cumulativeMinutes.at(-1) > 25);
});
test('surface rail through loops, tram transfers and competing direct minibuses are visible', async () => {
  const loop = index.routes['LRT:706:O'];
  assert.equal(loop.hubs[0], loop.hubs.at(-1));
  assert.equal(loop.hubs.length, 16);
  assert.ok((await trip([22.4682, 114.00401], [22.44788, 114.00447])).includes('LRT:706'));
  assert.ok(
    (await trip([22.27053, 114.14979], [22.28467, 114.15822], ['PT', '9'])).includes('PTRAM:PT/GMB:9'),
  );
  const routes = await trip([22.2704, 114.13118], [22.28401, 114.13776]);
  for (const code of ['22', '22S', '31']) assert.ok(routes.includes('GMB:' + code), routes.join(' '));
});
test('offline production tiles can move a boarding point to a faster walk on the same service', async (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const old = global.fetch;
  t.after(() => {
    global.fetch = old;
  });
  let loaded = 0;
  global.fetch = async (url) => {
    const file = /\/footpaths\/(-?\d+_\d+)\.bin\?/.exec(url);
    if (!file) throw Error('external network disabled');
    loaded++;
    return new Response(
      fs.readFileSync(path.join(__dirname, '../../public/data/footpaths/', file[1] + '.bin')),
    );
  };
  const s = createProgressiveJourneySession(
    { lat: 22.41951, lng: 114.20516, name: 'Campus' },
    { lat: 22.37994, lng: 114.20129, name: 'Hospital' },
    'recommended',
    { via: ['73A'], departureMs: at, loadIndex: async () => index },
  );
  const option = (await s.refined).find((o) => o.itinerary.isDirect);
  assert.ok(loaded > 0 && loaded < 14);
  assert.ok(option.access.geometry.length > 10);
  assert.ok(option.access.meters > 400 && option.access.meters < 850);
  assert.equal(option.access.source, 'routed');
  assert.ok(option.egress.endGapMeters > 50 && option.egress.endGapMeters < 85);
  assert.ok(option.egress.geometry.length > 5);
  assert.equal(option.walkingSource, 'estimated');
  assert.equal(option.itinerary.legs[0].fromHubId, option.boardHub.id);
  assert.equal(option.geometry.at(-1).kind, 'end');
});

test('a longer headway widens the displayed arrival range', () => {
  const { priceJourney } = require('../../.core-test-dist/journey/index/timing');
  const { rideLeg } = require('../../.core-test-dist/journey/index/itinerary');
  const service = index.routes['CTB:7:O'];
  const [from, to] = service.hubs.slice(0, 2).map((id) => index.hubById.get(id));
  const ride = rideLeg(service, from, to, 3, 0, 1);
  function windowFor(interval) {
    const routes = { [service.routeKey]: { ...service, windows: [[127, 0, 1440, interval]] } };
    const plan = priceJourney({ ...index, routes }, from, to, [ride], at);
    const { latestArrivalMs, earliestArrivalMs } = plan.arrivalWindow;
    return latestArrivalMs - earliestArrivalMs;
  }
  assert.ok(windowFor(30) > windowFor(5));
});

test('measured sections use local boarding time, retain missing data and do not double-apply', () => {
  const { estimateRunningTime } = require('../../.core-test-dist/journey/index/runningTime');
  const service = {
    cumulativeMinutes: [0, 2, 6, 9],
    intervals: [
      [120, 240, 0],
      [120, 100, 115, 80, 100, 95],
    ],
  };
  const weekend = estimateRunningTime(service, 0, 2, at);
  const peak = estimateRunningTime(service, 0, 2, Date.parse('2026-12-18T08:15:00+08:00'));
  assert.ok(weekend.minutes < 6 && peak.minutes > 6);
  assert.deepEqual(weekend, estimateRunningTime(service, 0, 2, at));
  assert.equal(estimateRunningTime(service, 2, 3, at), undefined);
  assert.equal(estimateRunningTime(service, 0, 2, at, [1]), undefined);
  assert.equal(estimateRunningTime({ ...service, intervals: undefined }, 0, 2, at), undefined);
  assert.equal(
    estimateRunningTime(
      {
        ...service,
        intervals: [
          [60, 30],
          [100, 100, 100, 100, 100, 100],
        ],
      },
      0,
      2,
      at,
    ).minutes,
    6,
  );
  assert.ok(Object.values(index.routes).filter((r) => r.intervals).length > 3000);
  for (const route of Object.values(index.routes)) {
    if (!route.intervals) continue;
    const [times, factors, buffer] = route.intervals;
    assert.equal(times.length, route.hubs.length - 1);
    assert.equal(factors.length, 6);
    if (buffer) assert.equal(buffer.length, times.length);
    const estimate = estimateRunningTime(route, 0, times.length, at);
    if (estimate) assert.ok(Number.isFinite(estimate.minutes) && estimate.minutes >= 1, route.routeKey);
  }
});

test('real walking tiles and minibus connections work without any prior route number', async (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const old = global.fetch;
  t.after(() => {
    global.fetch = old;
  });
  global.fetch = async (url) => {
    const match = /\/data\/(entrances|footpaths\/-?\d+_\d+)\.bin\?/.exec(url);
    if (!match) throw Error('offline');
    return new Response(fs.readFileSync(path.join(__dirname, '../../public/data/', match[1] + '.bin')));
  };
  const plan = (y, x, v, u, departureMs = at) =>
    createProgressiveJourneySession(
      { name: 'from', lat: y, lng: x },
      { name: 'to', lat: v, lng: u },
      'recommended',
      { departureMs, loadIndex: async () => index },
    ).refined;
  const lines = (option) =>
    option.itinerary.legs
      .filter((l) => l.kind === 'ride')
      .map((l) => l.route.split('~')[0])
      .join('>');
  const minibuses = (rows) => rows.filter(o => o.itinerary.legs.some(l=>l.provider==='GMB'));
  const campus = await plan(22.41951, 114.20516, 22.37994, 114.20129);
  const toBus = minibuses(campus).find((o) => lines(o) === '28K>A41');
  assert.ok(toBus, minibuses(campus).map(lines).join(' '));
  assert.ok(toBus.itinerary.legs[1].walk.meters < 100);
  assert.match(toBus.itinerary.legs[2].fromNameTc, /希爾頓/);
  // After the longer walk a peak-only departure can be missed. The
  // regular pattern serving the same stop pair should still be available.
  const peak = await plan(22.41951, 114.20516, 22.37994, 114.20129, Date.parse('2026-12-21T17:45:00+08:00'));
  assert.ok(minibuses(peak).some(o => lines(o) === '28K>A41'));
  const toRail = minibuses(await plan(22.24956, 114.15436, 22.28121, 114.1284)).find(
    (o) => lines(o) === '39C>SIL>ISL',
  );
  assert.ok(toRail);
  assert.equal(toRail.itinerary.legs[1].walk.exit, 'B');
  assert.ok(toRail.itinerary.legs[1].walk.meters < 230);
  assert.ok(toRail.itinerary.legs[3].walk.insideMinutes > 0);
  assert.equal(toRail.walkingSource, 'routed');
  const mall = (await plan(22.34075, 114.18026, 22.29835, 114.1681))[0];
  assert.ok(mall.egress.buildingMeters > 0 && mall.egress.buildingMeters < mall.egress.meters);
  assert.equal(mall.egress.geometry.at(-1).lat, 22.29835);
  const twoMinibuses = (await plan(22.35898, 114.10758, 22.37626, 114.11152)).find(
    (o) => lines(o) === '312>95M',
  );
  assert.ok(twoMinibuses);
  const between = twoMinibuses.itinerary.legs[1].walk;
  assert.ok(between.source === 'routed' && between.meters > 220 && between.meters <= 450);
  const feeder = (await plan(22.4273, 114.23118, 22.37276, 114.17869)).map(lines);
  assert.ok(feeder.includes('807K>EAL') && feeder.includes('807C>EAL'));
});
