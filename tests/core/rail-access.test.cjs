const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { buildJourneyIndex, loadProjectTopologies } = require('../../scripts/build-journey-index.cjs');
const { createWalkingRouter } = require('../../.core-test-dist/journey/walking/walkingRouter.js');
const { localFootpath } = require('../../.core-test-dist/journey/walking/footpaths.js');
const { estimateRunningTime } = require('../../.core-test-dist/journey/index/runningTime.js');
const { connectedStationWalk, estimateWalk, routeWalk } = require('../../.core-test-dist/journey/index/pedestrian.js');
const { refineJourneyOptions } = require('../../.core-test-dist/journey/index/refinePlanner.js');
const { planFastJourney } = require('../../.core-test-dist/journey/index/fastPlanner.js');
const index = buildJourneyIndex(loadProjectTopologies());
index.hubById = new Map(index.hubs.map(h => [h.id, h]));
const morning = Date.parse('2027-01-02T10:30:00+08:00');
const closed = Date.parse('2027-01-02T03:30:00+08:00');
const station = code => index.hubs.find(h => h.members.some(m => m.provider === 'MTR' && m.stopId === code));
const pin = ({ lat, lng, name_en }) => ({ lat, lng, name: name_en });
const venue = name => {
  const [, , lat, lng] = require('../../src/data/places.json').find(([, en]) => en === name);
  return { lat, lng, name };
};

test('published Airport Express OD durations and robust Island Line timing work in both directions', () => {
  for (const [code, origin, destination, minutes] of [
    ['AEL', 'HOK', 'AIR', 24], ['AEL', 'AIR', 'AWE', 2], ['AEL', 'KOW', 'AWE', 25],
    ['ISL', 'TAK', 'CEN', 15], ['DRL', 'DIS', 'SUN', 3.5],
  ]) {
    for (const [bound, a, b] of [['O', origin, destination], ['I', destination, origin]]) {
      const service = index.routes['MTR:' + code + ':' + bound];
      const [start, end] = [a, b].map(s => service.hubs.indexOf(station(s).id)).sort((x, y) => x - y);
      assert.ok(start >= 0 && end > start);
      const estimate = estimateRunningTime(service, start, end, morning, undefined, index);
      const elapsed = estimate?.minutes ?? service.cumulativeMinutes[end] - service.cumulativeMinutes[start];
      assert.equal(elapsed, minutes, code + ' ' + bound);
    }
  }
  const loWu = index.routes['MTR:EAL:O'], spur = index.routes['MTR:EAL:O:LMC-UT'];
  assert.deepEqual(loWu.cumulativeMinutes.slice(0, -1), spur.cumulativeMinutes.slice(0, -1));
});

test('only documented indoor connections at known venue pins use an indoor estimate', async () => {
  for (const [code, name, gate] of [
    ['TAK', 'Cityplaza', /^[DE]/], ['ADM', 'Pacific Place Mall', /^F$/],
    ['CAB', 'Times Square', /^A$/], ['CEN', 'IFC Mall', /^HOK F$/],
  ]) {
    const a = station(code), b = venue(name);
    for (const walk of [estimateWalk(a, b, morning), estimateWalk(b, a, morning)]) {
      assert.match(walk.exit, gate);
      assert.equal(walk.source, 'estimated');
      assert.ok(walk.buildingMeters > 0 && walk.insideMinutes > 0);
    }
    assert.ok(!estimateWalk(a, { ...b, lat: b.lat + 0.0001 }, morning).buildingMeters);
  }
  assert.ok(!estimateWalk(station('TAK'), venue('Cityplaza'), closed).buildingMeters);
  assert.ok(!estimateWalk(station('CEN'), venue('IFC Mall'), closed).buildingMeters);
  const via = await routeWalk(station('CEN'), pin(station('HOK')), async () => {
    throw Error('No streets when exiting by the connected station');
  }, morning);
  assert.ok(via.insideMinutes > 0 && via.minutes === via.insideMinutes);
});

test('public walk between stations uses entrances, retries a transient tile error and does not send pins off site', async t => {
  const previous = global.fetch;
  t.after(() => { global.fetch = previous; });
  const requests = [];
  global.fetch = async (url, init) => {
    requests.push(url);
    assert.equal(init.cache, 'force-cache');
    const file = /^\/HK-Transit-AI\/data\/(footpaths\/-?\d+_\d+|entrances)\.bin\?/.exec(url);
    if (!file) throw Error('External fetch disabled');
    if (requests.length === 1) return new Response('', { status: 503 });
    const bytes = fs.readFileSync(path.join(__dirname, '../../public/data', file[1] + '.bin'));
    return new Response(zlib.gunzipSync(bytes));
  };
  const router = createWalkingRouter({ local: localFootpath, endpoint: '' });
  const walk = await connectedStationWalk(pin(station('CEN')), pin(station('HOK')), morning, router.route);
  assert.equal(walk.source, 'routed');
  assert.match(walk.exit, / → /);
  assert.ok(walk.meters > 50 && walk.meters < 400 && walk.geometry.length > 3);
  assert.ok(requests.filter(url => url === requests[0]).length === 2);
  const withoutTiles = createWalkingRouter({ local: async () => null, endpoint: '' });
  const fallback = await withoutTiles.route(station('CEN'), station('HOK'));
  assert.equal(fallback.source, 'estimated');
  assert.ok(requests.every(url => url.startsWith('/HK-Transit-AI/data/')));
});

test('the station choice retains the boarding sequence and destination, avoiding a parallel train change', async () => {
  const a = pin(station('MOK')), b = pin(station('CEN'));
  const initial = planFastJourney(index, a, b, 'recommended', { nowMs: morning });
  const departures = [];
  const rows = await refineJourneyOptions(index, initial, a, b, 'recommended', {
    now: () => morning,
    routeWalking: async () => { throw Error('offline'); },
    fetchDeparture: async (...args) => { departures.push(args); throw Error('offline'); },
    yieldToBrowser: async () => {},
  });
  const service = index.routes['MTR:TWL:I'];
  assert.ok(departures.some(args => args[3] === 'MOK' && args[7] === 'CEN'
    && args[6] === service.hubs.indexOf(station('MOK').id) + 1));
  assert.ok(!rows.some(o => o.boardStopId === 'MOK' && o.alightHub === station('CEN')
    && o.itinerary.transfers && o.itinerary.legs.every(l => l.provider === 'MTR')));
});
