const test = require('node:test');
const assert = require('node:assert/strict');
const { buildJourneyIndex, loadProjectTopologies } = require('../../scripts/build-journey-index.cjs');
const { planFastJourney } = require('../../.core-test-dist/journey/index/fastPlanner.js');
const { refineJourneyOptions } = require('../../.core-test-dist/journey/index/refinePlanner.js');
const { createProductionRefinementDeps } = require('../../.core-test-dist/journey/index/progressivePlanner.js');
const { searchRouteCatalog, loadRouteCatalog } = require('../../.core-test-dist/journey/search/routeCatalog.js');
const { createWalkingRouter } = require('../../.core-test-dist/journey/walking/walkingRouter.js');

const data = buildJourneyIndex(loadProjectTopologies());
data.hubById = new Map(data.hubs.map(hub => [hub.id, hub]));
const from = { name: 'Mong Kok', lat: 22.31939, lng: 114.1693 };
const to = { name: 'Central', lat: 22.28194, lng: 114.1582 };

test('KMB ordinary and short-working stops never interleave', () => {
  const stops = ['A','B','C','D'].map((name_en, i) => ({ stopId: name_en, name_en, lat: 22.32, lng: 114.1 + i * .01 }));
  const links = stops.map((stop,i) => ({ stopId: stop.stopId, route: '101', bound: 'O', seq: 1 + i % 2, service_type: i < 2 ? '1' : '9' }));
  const { routes } = buildJourneyIndex({ KMB: { stops, links } }, { idByMember: { 'KMB:A':'a','KMB:B':'b','KMB:C':'c','KMB:D':'d' } });
  assert.deepEqual(routes['KMB:101:O'].hubs, ['a','b']);
  assert.deepEqual(routes['KMB:101:O:serviceType=9'].hubs, ['c','d']);
});

test('the KMB fallback parser preserves special service IDs across cache reads', () => {
  const { parseKmbTopology } = require('../../.core-test-dist/journey/data/kmbTopology.js');
  const topology = parseKmbTopology({
    stops: [{ stopId:'s', lat:22.3, lng:114.1 }],
    routeStops: [{route:'101',bound:'O',stopId:'s',seq:1,service_type:'9'}],
  });
  assert.equal(topology.links[0].routeVariant, 'serviceType=9');
  assert.equal(parseKmbTopology(topology).links[0].routeVariant, 'serviceType=9');
});

test('the bundled 101 sequence contains no interleaved return trips', () => {
  assert.ok(data.routes['KMB:101:O'].cumulativeMinutes.at(-1) < 180);
  assert.ok(data.routes['KMB:101:O:serviceType=9']);
});

test('a hub lookup never loses another stop with the same name in a grid cell', () => {
  assert.equal(data.hubById.size, data.hubs.length);
});

test('MTR station positions exist and do not inherit coordinates from bus termini', () => {
  const stations = data.hubs.filter(h => h.members.some(m => m.provider === 'MTR'));
  assert.equal(stations.filter(h => !h.lat || !h.lng).length, 0);
  const central = stations.find(h => h.members.some(m => m.stopId === 'CEN'));
  assert.ok(Math.abs(central.lng - 114.1582) < .002);
  assert.equal(central.name_tc, '中環');
});

test('Mong Kok to Central includes the direct Tsuen Wan line via intermediate stations', () => {
  const result = planFastJourney(data, from, to, 'recommended');
  const line = result.find(o => o.boardRoute === 'TWL' && o.itinerary.isDirect);
  assert.ok(line);
  assert.equal(line.boardStopId, 'MOK');
  assert.ok(line.geometry.some(p => Math.abs(p.lat - 22.3049) < .002 && Math.abs(p.lng - 114.1717) < .002));
});

test('selecting both stations directly adds no phantom walk and requests no pedestrian route', async () => {
  const station = code => data.hubs.find(h => h.members.some(m => m.provider === 'MTR' && m.stopId === code));
  const origin = station('MOK');
  const destination = station('CEN');
  const direct = planFastJourney(data, origin, destination, 'recommended').find(o => o.boardRoute === 'TWL' && o.itinerary.isDirect);
  assert.equal(direct.walkingMeters, 0);
  assert.equal(direct.walkingMinutes, 0);
  let calls = 0;
  const router = createWalkingRouter({ fetchImpl: async () => { calls++; throw new Error('offline'); } });
  const result = await router.route(origin, origin);
  assert.equal(calls, 0);
  assert.equal(result.minutes, 0);
  assert.equal(result.meters, 0);
});

test('refinement counts only waiting after the access walk and draws the returned footpath', async () => {
  const [initial] = planFastJourney(data, from, to, 'recommended');
  const bend = { lat: 22.31903, lng: 114.16928 };
  const refined = await refineJourneyOptions(data, [initial], from, to, 'recommended', {
    routeWalking: async (a, b) => ({ minutes: 6, meters: 400, source: 'routed', geometry: [a, bend, b] }),
    fetchDeparture: async () => ({ minutes: 9, departureAtMs: 540000, status: 'live', catchable: true }),
    yieldToBrowser: async () => {},
  });
  assert.ok(refined.length);
  assert.equal(refined[0].waitMin, 3);
  assert.equal(refined[0].nextBusMin, 9);
  assert.ok(refined[0].geometry.some(p => p.kind === 'walk' && p.lat === bend.lat));
});

test('MTR departures use Hong Kong time and skip invalid trains', async () => {
  const deps = createProductionRefinementDeps({
    now: () => Date.parse('2026-12-18T11:30:00Z'),
    fetchImpl: async () => ({ ok:true, json:async()=>({data:{'TWL-MOK':{DOWN:[
      {time:'2026-12-18 19:31:00', valid:'N'}, {time:'2026-12-18 19:33:00', valid:'Y'},
    ]}}}) }),
  });
  const eta = await deps.fetchDeparture('MTR','TWL','I','MOK',0);
  assert.equal(eta.status, 'live');
  assert.equal(eta.minutes, 3);
});

test('map marks walking paths separately and avoids duplicate markers at a station', () => {
  const { journeyMapLayers } = require('../../.core-test-dist/components/transitMapInitialization.js');
  const path = [
    {lat:22,lng:114,kind:'start'}, {lat:22,lng:114,kind:'stop'},
    {lat:22.1,lng:114}, {lat:22.2,lng:114,kind:'stop'},
    {lat:22.21,lng:114,kind:'walk'}, {lat:22.25,lng:114,kind:'end'},
  ];
  const {points, paths} = journeyMapLayers('selected', path);
  assert.deepEqual(points.map(p=>p.kind), ['start','stop','end']);
  assert.equal(paths.length, 2);
  assert.deepEqual(paths[0].points, path.slice(1,4));
  assert.deepEqual(paths[1].points, path.slice(3));
  assert.equal(paths[1].dashed, true);
});

test('multiple journey choices share the same station timetable but keep individual walking cutoffs', async () => {
  let calls = 0;
  const deps = createProductionRefinementDeps({ now: () => Date.parse('2026-12-18T11:30:00Z'),
    fetchImpl: async () => {
      calls++;
      return { ok:true, json:async()=>({data:{'TWL-MOK':{DOWN:[
        {time:'2026-12-18 19:31:00'}, {time:'2026-12-18 19:34:00'},
      ]}}}) };
    },
  });
  const rows = await Promise.all([0,2].map(walk => deps.fetchDeparture('MTR','TWL','I','MOK',walk)));
  assert.deepEqual(rows.map(row=>row.minutes), [1,4]);
  assert.equal(calls,1);
});

test('rail line names are searchable and shared branch journeys appear once', () => {
  const { indexedRouteCatalog } = require('../../.core-test-dist/journey/search/routeCatalog.js');
  const entries = indexedRouteCatalog(data);
  for (const query of ['港鐵荃灣綫','荃湾线','Tsuen Wan Line']) {
    const hits = searchRouteCatalog(entries,query);
    assert.equal(hits[0]?.route,'TWL');
  }
  const station = code => data.hubs.find(h => h.members.some(m=>m.provider==='MTR' && m.stopId === code));
  const options = planFastJourney(data,station('UNI'),station('HUH'),'recommended');
  assert.equal(options.filter(row=>row.boardRoute==='EAL' && row.itinerary.isDirect &&
    row.boardStopId==='UNI' && row.alightHub.id===station('HUH').id).length, 1);
});

test('live ETA for a KMB variant requests that variant, not service 1', async () => {
  let url;
  const deps = createProductionRefinementDeps({ fetchImpl: async input => {
    url = String(input);
    return { ok:true, json:async()=>({data:[]}) };
  }});
  await deps.fetchDeparture('KMB','101','O','abc',3,'serviceType=9');
  assert.ok(url.endsWith('/abc/101/9'));
});

test('concurrent lookups for the same footpath share one network request', async () => {
  let calls = 0;
  const router = createWalkingRouter({ fetchImpl: async () => {
    calls++;
    return { ok:true, json:async()=>({trip:{summary:{length:0.3,time:200}}}) };
  }});
  await Promise.all([router.route(from,to),router.route(from,to)]);
  assert.equal(calls,1);
});

test('bus search handles passenger input without returning numeric minibus IDs', async () => {
  const { entries } = await loadRouteCatalog(async provider => ({fetchRoutes: async () =>
    provider === 'KMB' ? [{route:'203E',bound:'O',orig_tc:'彩虹',orig_en:'Choi Hung',dest_tc:'九龍站',dest_en:'Kowloon Station'}] :
    provider === 'GMB' ? [{route:'1~2031234-I',bound:'I'}] : [] }));
  assert.equal(searchRouteCatalog(entries, '九巴 ２０３ e')[0]?.publicRoute, '203E');
  assert.deepEqual(searchRouteCatalog(entries, '203').map(r => r.publicRoute), ['203E']);
});

test('compact web data works without provider APIs, preserves service stops and reuses in-flight requests', async () => {
  const { loadTransitNetwork, loadSearchPlaces } = require('../../.core-test-dist/journey/index/loader.js');
  const { compactNetwork } = require('../../scripts/build-journey-index.cjs');
  const requests = [];
  const fetchImpl = async url => {
    requests.push(url);
    return { ok:true, json:async()=>compactNetwork(data)[new URL(url,'https://test').pathname.split('/').pop()] };
  };
  const options = { fetchImpl, buildId:'test123' };
  const [network,places] = await Promise.all([loadTransitNetwork(options),loadSearchPlaces(options)]);
  assert.equal(requests.length,2);
  assert.ok(requests.every(url=>url.endsWith('?build=test123')));
  assert.ok(places.some(p=>p.name_tc==='香港理工大學'));
  assert.deepEqual(network.routes['KMB:101:O'],data.routes['KMB:101:O']);
  assert.equal(network.hubById.size, data.hubs.length);
  assert.equal(planFastJourney(network,from,to,'recommended')[0].boardRoute,'TWL');
});

test('station search ranks exact MTR names ahead of nearby streets in either script', () => {
  const { searchPlaces } = require('../../.core-test-dist/journey/search/placeSearch.js');
  for (const query of ['中环站','中環','Central Station']) {
    const [place] = searchPlaces(data.hubs,query);
    assert.equal(place.name_tc,'中環');
    assert.ok(place.members.some(m=>m.provider==='MTR'));
  }
});

test('route search finds a bus by intermediate stop and keeps the direction of Citybus 101', () => {
  const { indexedRouteCatalog } = require('../../.core-test-dist/journey/search/routeCatalog.js');
  const entries = indexedRouteCatalog(data);
  const ctb = entries.find(e=>e.key === 'CTB:101:O');
  assert.equal(ctb.orig_tc,'堅尼地城');
  assert.ok(searchRouteCatalog(entries,'香港眼科醫院',100).some(e=>e.publicRoute === '203E'));
  assert.equal(entries.length,new Set(entries.map(e=>e.key)).size);
});

test('a route search can open the correct boarding poles without any operator requests', () => {
  const { indexedRouteDirection } = require('../../.core-test-dist/journey/search/routeDetails.js');
  const snapshot = require('../../src/data/kmb.json');
  for (const [route, bound, type] of [['101','O','9'],['6C','I','1'],['203E','I','1']]) {
    const rows = indexedRouteDirection(data,'KMB',route,bound,type === '1' ? undefined : 'serviceType='+type);
    const raw = snapshot.routeStops.filter(row => row.route === route && row.bound === bound && row.service_type === type);
    assert.ok(rows.length > 1);
    assert.deepEqual(rows.map(row=>row.stop.stopId), raw.map(row=>row.stopId));
  }
});

test('unrelated services at busy stops cannot use up the entire transfer budget', () => {
  const index = buildJourneyIndex({KMB:{
    stops: ['A','X','D','Z'].map((name_en,i)=>({stopId:name_en,name_en,lat:22.3,lng:114.1+i*.035})),
    links: [['A','A','X'],['B','X','Z'],['C','X','D']].flatMap(([route,start,end]) =>
      [start,end].map((stopId,i)=>({route,bound:'O',seq:i+1,stopId}))),
  }});
  index.hubById=new Map(index.hubs.map(h=>[h.id,h]));
  const options = planFastJourney(index,{lat:22.3,lng:114.1},{lat:22.3,lng:114.17},'fastest',{maxTransferExpansions:1});
  assert.deepEqual(options[0]?.itinerary.legs.map(l=>l.route),['A','C']);
});

test('a direct train should not be suggested as a transfer onto the same line in reverse', () => {
  const options = planFastJourney(data, from, to, 'recommended');
  for(const o of options) {
    const legs=o.itinerary.legs;
    assert.ok(!legs.some((leg,i)=>i && leg.route===legs[i-1].route && leg.provider===legs[i-1].provider));
  }
});

test('the airport bus uses the matched GTFS full-trip duration instead of downtown speed on the expressway', () => {
  assert.equal(data.routes['CTB:A21:O'].cumulativeMinutes.at(-1), 84);
  assert.equal(data.routes['KMB:101:O'].cumulativeMinutes.at(-1), 74);
  assert.equal(data.routes['KMB:101:O:serviceType=2'].cumulativeMinutes.at(-1), 47);
});

test('Hong Kong boarding windows distinguish night services, special trips and the direction of travel', () => {
  const { runsNear } = require('../../.core-test-dist/journey/index/itinerary.js');
  const hk = time => Date.parse('2026-12-18T'+time+':00+08:00');
  assert.equal(runsNear(data.routes['CTB:N23:I'], 0, hk('12:00')),false);
  assert.equal(runsNear(data.routes['CTB:N23:I'], 0, hk('00:15')),true);
  assert.equal(runsNear(data.routes['KMB:101X:O'], 0, hk('07:12')),true);
  assert.equal(runsNear(data.routes['KMB:101X:O'], 0, hk('18:10')),false);
  assert.equal(runsNear(data.routes['KMB:101X:O:serviceType=2'], 0, hk('18:10')),true);
  assert.equal(runsNear(data.routes['KMB:101:O'], 0, hk('12:00')),true);
  assert.equal(runsNear({route:'no timetable'}, 0, hk('12:00')),true);
});

test('refinement publishes updated route times while other requests are still pending', async () => {
  const initial = planFastJourney(data, from, to, 'recommended');
  const live = [];
  let release;
  const pause = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const done = refineJourneyOptions(data,initial,from,to,'recommended',{
    routeWalking: async () => ({minutes:3,meters:219,source:'estimated'}),
    fetchDeparture: async () => {
      if (++calls > 1) await pause;
      return {minutes:8,departureAtMs:480000,status:'live',catchable:true};
    },
    yieldToBrowser:async()=>{},
    onUpdate: option => live.push(option),
  });
  await new Promise(resolve => setImmediate(resolve));
  release();
  assert.equal(live[0]?.id,initial[0].id);
  assert.equal(live[0]?.waitMin,5);
  await done;
  assert.ok(calls <= 8);
});

test('an inactive journey does not schedule further network calls', async () => {
  const initial = planFastJourney(data,from,to,'recommended');
  let calls = 0;
  await refineJourneyOptions(data,initial,from,to,'recommended',{
    routeWalking:async()=>{calls++;throw Error('stale');},
    fetchDeparture:async()=>{calls++;throw Error('stale');},
    yieldToBrowser:async()=>{},
    isActive:()=>false,
  });
  assert.equal(calls,0);
});

test('a dense set of bus services cannot crowd out a two-change rail journey', async () => {
  const disney = {lat:22.315, lng:114.045, name:'Disneyland'};
  const yauMaTei = {lat:22.313, lng:114.17, name:'Yau Ma Tei'};
  const rows = await refineJourneyOptions(data,[],disney,yauMaTei,'recommended',{
    routeWalking:async()=>{throw Error('offline');}, fetchDeparture:async()=>{throw Error('offline');}, yieldToBrowser:async()=>{},
  });
  assert.ok(rows.some(r=>r.itinerary.legs.map(l=>l.route).join('-')==='DRL-TCL-TWL'));
});

test('the refreshed road services have a complete ordered stop list and unique ETA keys', () => {
  const { indexedRouteDirection } = require('../../.core-test-dist/journey/search/routeDetails.js');
  for (const provider of ['CTB','GMB']) {
    const snapshot = require('../../src/data/' + provider.toLowerCase() + '.json');
    const grouped = new Map();
    for (const link of snapshot.routeStops) {
      const key = link.route + ':' + link.bound;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(link);
    }
    assert.equal(grouped.size, snapshot.routes.length);
    for (const route of snapshot.routes) {
      const links = grouped.get(route.route + ':' + route.bound);
      assert.ok(links?.length >= 2);
      const indexed = indexedRouteDirection(data, provider, route.route, route.bound);
      assert.deepEqual(indexed.map(r=>r.stop.stopId),links.map(r=>r.stopId));
      links.forEach((link,i) => {
        assert.equal(link.seq,i+1);
        if (provider === 'GMB') {
          assert.equal(link.stopSeq, link.seq);
          assert.equal(link.routeSeq,route.bound === 'O' ? 1 : 2);
          assert.equal(link.sourceRouteId, route.sourceRouteId);
          assert.ok(route.route.endsWith('~' + route.sourceRouteId + '-' + route.bound));
        }
      });
    }
  }
});

test('new Citybus and minibus routes are searchable with both operator names', () => {
  const { indexedRouteCatalog } = require('../../.core-test-dist/journey/search/routeCatalog.js');
  const entries = indexedRouteCatalog(data);
  for (const [query, code, provider] of [
    ['Citybus 20X','20X','CTB'], ['城巴 B14','B14','CTB'], ['专线小巴 24S','24S','GMB'], ['GMB 508X','508X','GMB'],
  ]) {
    const [row] = searchRouteCatalog(entries, query);
    assert.equal(row?.publicRoute,code,query);
    assert.equal(row?.provider,provider);
  }
});

test('minibus full-trip times match the published route and direction', () => {
  const route = data.routes['GMB:1~2006408-O:O'];
  assert.ok(route.windows?.length);
  assert.equal(route.cumulativeMinutes.at(-1),26);
});

test('two visits to the same stop on a circular minibus have independent ETAs', async () => {
  const paths = [];
  const now = Date.parse('2026-12-18T10:10:00Z');
  const deps = createProductionRefinementDeps({ now: () => now, fetchImpl: async url => {
    paths.push(new URL(url).pathname);
    return { ok:true, json:async()=>({data:{stop_id:20012345,enabled:true,
      eta:[{timestamp:new Date(now + (url.endsWith('/2') ? 3 : 7)*60000).toISOString()}]}}) };
  }});
  const arrivals = await Promise.all([2,6].map(seq =>
    deps.fetchDeparture('GMB','1~2006408-I','I','20012345',0,undefined,seq)));
  assert.deepEqual(paths,['/eta/route-stop/2006408/2/2','/eta/route-stop/2006408/2/6']);
  assert.deepEqual(arrivals.map(row=>row.minutes),[3,7]);
  const mismatched = await deps.fetchDeparture('GMB','1~2006408-I','I','20000010',0,undefined,1);
  assert.notEqual(mismatched.status,'live');
});
