const assert = require('node:assert/strict');
const { test } = require('node:test');
const details = require('../../.core-test-dist/journey/search/routeDetails.js');
const { requestArrivals, validArrivals } = require('../../.core-test-dist/journey/realtime/stopArrivals.js');
const { createProductionRefinementDeps } = require('../../.core-test-dist/journey/index/progressivePlanner.js');
const { indexedRouteCatalog, searchRouteCatalog } = require('../../.core-test-dist/journey/search/routeCatalog.js');

test('route fallback sorts links and identifies the right stop on repeated visits', async () => {
  const provider = {
    fetchStops: async () => ['b','a'].map(stopId => ({ stopId, provider:'CTB' })),
    fetchRouteStops: async () => ['b','a','a'].map((stopId, i) => ({ stopId, seq:[2,1,3][i] })),
  };
  const rows = await details.loadRouteDirection(provider, '1', 'O');
  assert.deepEqual(rows.map(row => row.stop.stopId), ['a','b','a']);
  assert.equal(details.matchingStop(rows,'a',3),rows[2]);
  assert.equal(details.matchingStop(rows,'a',8),undefined);
  assert.equal(details.matchingStop(rows,'other',1),undefined);
  assert.equal(details.matchingStop(rows,'b',11),rows[1]);
});

test('route details preserve direction, variant and exact boarding sequence', () => {
  const base = { provider:'MTR', route:'EAL', bound:'O', stopId:'ADM' };
  const branch = { ...base, routeVariant:'LMC-UT' };
  assert.notEqual(details.routeDetailPath(base), details.routeDetailPath(branch));
  assert.notEqual(details.routeDetailPath(base), details.routeDetailPath({...base, provider:'CTB'}));
  assert.notEqual(details.routeDetailPath(base), details.routeDetailPath({...base, bound:'I'}));
  assert.notEqual(details.routeDetailPath(base), details.routeDetailPath({...base, stopSeq:2}));
  assert.equal(details.reverseChoice(branch).routeVariant, 'LMC-DT');
  assert.equal(details.reverseChoice({provider:'GMB',route:'1~2006408-I',bound:'I'}).route,'1~2006408-O');
});

test('route number plus station search deep-links to the right station, terminals do not appear as boardable', () => {
  const routeKey = 'CTB:S1:O';
  const route = { provider:'CTB', route:'S1', bound:'O', hubs:['a','b','a'], routeKey };
  const hubs = ['a','b'].map((id,i)=>({
    id, name_tc:['東涌','機場'][i],name_en:['Tung Chung','Airport'][i],name_sc:'',
    members:[{provider:'CTB',stopId:id}], services:(i ? [1] : [0,2]).map(seq=>({seq,routeKey})),
  }));
  const index = { hubs, routes:{[routeKey]:route}, hubById:new Map(hubs.map(h=>[h.id,h])) };
  const entries = indexedRouteCatalog(index);
  const hit = searchRouteCatalog(entries, '城巴 S1 机场')[0];
  assert.equal(hit.matchedStop.stopSeq,2);
  assert.equal(hit.matchedStop.stopId,'b');
  assert.equal(searchRouteCatalog(entries,'城巴 S1')[0].matchedStop,undefined);
  assert.deepEqual(details.servicesAtHub(index,hubs[0]).map(r=>r.stopSeq), [1]);
  assert.deepEqual(details.servicesAtStop(index,'CTB','a').map(r=>r.terminus),[false,true]);
});

test('only fresh arrivals for the selected direction and visit of a Citybus loop survive', async () => {
  const now = Date.parse('2026-12-27T10:00:00+08:00');
  const at = minutes => new Date(now + minutes*60000).toISOString();
  const query = { provider:'CTB', route:'14', bound:'O', stopId:'002304', stopSeq:22 };
  const raw = await requestArrivals(query, async () => ({ data:[
    { dir:'O',seq:22,eta:at(5) }, { dir:'O',seq:22,eta:at(2) },
    { dir:'I',seq:22,eta:at(4) }, { dir:'O',seq:33,eta:at(7) },
    { dir:'O',seq:22,eta:null }, { dir:'O',seq:22,eta:'not-a-date' },
    { dir:'O',seq:22,eta:at(-1) }, { dir:'O',seq:22,eta:at(30),data_timestamp:at(-10) },
  ] }));
  assert.deepEqual(validArrivals(raw,query,now).map(r=>r.eta),[at(2),at(5)]);
  assert.deepEqual(validArrivals(raw,{...query,stopSeq:33},now).map(r=>r.eta),[at(7)]);
});

test('split rail services use the actual train terminal and preserve ETA seconds', async () => {
  const now = Date.parse('2026-12-27T10:00:00+08:00');
  let requests = 0;
  const deps = createProductionRefinementDeps({
    now: () => now,
    fetchImpl: async () => {
      requests++;
      return {ok:true,json:async()=>({ data:{ 'EAL-ADM':{UP:[
        { dest:'LOW', time:'2026-12-27 10:02:15' }, { dest:'LMC', time:'2026-12-27 10:09:45' },
      ]} } })};
    },
  });
  const lookup = (variant, alight) => deps.fetchDeparture('MTR','EAL','O','ADM',0,variant,1,alight);
  assert.equal((await lookup('LMC-UT')).departureAtMs, now+585000);
  assert.equal((await lookup()).departureAtMs,now+135000);
  assert.equal((await lookup('LMC-UT','HUH')).departureAtMs,now+135000);
  assert.equal(requests,1);
  const tkl = { provider:'MTR',route:'TKL',bound:'O',stopId:'TIK',routeVariant:'TKS-UT' };
  const trains = [{destCode:'POA',eta:new Date(now+60000).toISOString()},{destCode:'LHP',eta:new Date(now+90000).toISOString()}];
  assert.deepEqual(validArrivals(trains,tkl,now),[trains[1]]);
  assert.deepEqual(validArrivals(trains,{...tkl,alightStopId:'TKO'},now),trains);
});

test('27M and 27MS preserve every timetable and show how identical endpoints differ, 102 opens PolyU stop 15', () => {
  const { buildJourneyIndex, loadProjectTopologies } = require('../../scripts/build-journey-index.cjs');
  const input = loadProjectTopologies();
  const services = {};
  for (const provider of ['KMB', 'CTB', 'GMB']) {
    const source = input[provider];
    const keep = row => row.route === '102' || /^27MS?~/.test(row.route);
    const links = source.links.filter(keep);
    const ids = new Set(links.map(row => row.stopId));
    services[provider] = { routes: source.routes.filter(keep), links, stops: source.stops.filter(row => ids.has(row.stopId)) };
  }
  const index = buildJourneyIndex(services);
  index.hubById = new Map(index.hubs.map(hub => [hub.id, hub]));
  const catalog = indexedRouteCatalog(index);
  const routes = searchRouteCatalog(catalog, '27M').filter(row => row.provider === 'GMB' && row.bound === 'O');
  assert.equal(new Set(routes.map(details.routeDetailPath)).size,5);
  const summaries = routes.map(r => r.serviceNote.zh);
  assert.equal(new Set(summaries).size, 5);
  assert.equal(new Set(routes.map(r=>r.serviceNote.en)).size, 5);
  for (const count of [16,21]) {
    assert.ok(summaries.some(s => s.includes(count + ' 站') && s.includes('週一至五') && s.includes('洗衣街')));
    assert.ok(summaries.some(s => s.includes(count + ' 站') && s.includes('週六、日') && s.includes('染布房街')));
  }
  assert.ok(summaries.some(s => s.includes('7 站') && s.includes('07:30–09:00')));
  for (const query of ['理工大学', '102 理工大學']) {
    const hits = searchRouteCatalog(catalog,query).filter(e => e.publicRoute === '102');
    assert.equal(hits.length,2);
    for (const hit of hits) {
      const stop = hit.matchedStop;
      assert.equal(stop.stopSeq, 15);
      assert.equal(stop.stopId, hit.provider === 'KMB' ? '1DD522300A4B9406' : '001411');
      const rows = details.indexedRouteDirection(index,hit.provider,hit.route,hit.bound,hit.routeVariant);
      assert.equal(details.matchingStop(rows,stop.stopId,stop.stopSeq),rows[14]);
      assert.match(details.routeDetailPath({...hit, ...stop}), /stopSeq=15/);
    }
  }
});
