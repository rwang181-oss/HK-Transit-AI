const { createHash } = require('node:crypto');
const railTimes = require('../src/data/mtr_hours.json');
const publishedRailTimes = require('../src/data/mtr_ride_times.json');
const intervalData = require('../src/data/bus_intervals.json');
const busTimes = require('../src/data/bus_times.json');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(ROOT, 'public', 'data', 'journey');
const CELL_DEGREES = 0.01;
const MERGE_CELL_DEGREES = 0.005;
// A common station name can span several streets. Keep the boarding pole
// at its own location, and let the planner price the walk between stops.
const MAX_SAME_NAME_MERGE_DISTANCE_M = 20;

const MODE_SPEED = {
  KMB: { kmh: 20, dwell: 0.6, circuity: 1.45 },
  CTB: { kmh: 20, dwell: 0.6, circuity: 1.45 },
  GMB: { kmh: 25, dwell: 0.5, circuity: 1.35 },
  LRT: { kmh: 32, dwell: 0.48, circuity: 1.13 },
  PTRAM: { kmh: 12, dwell: 0.45, circuity: 1.12 },
  MTR: { kmh: 35, dwell: 1.0, circuity: 1.12 },
};

function cleanStopName(name) {
  return String(name || '')
    .replace(/[（(][A-Za-z]{1,3}\d{3,4}[)）]/g, ' ')
    .replace(/\b[A-Za-z]{1,3}\d{3,4}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeName(name) {
  return cleanStopName(name)
    .toLowerCase()
    .replace(/[（(].*?[)）]/g, ' ')
    .replace(/\b(terminus|station|bus stop|public transport interchange|stop)\b/g, ' ')
    .replace(/[站總巴士公共運輸交匯處]/g, ' ')
    .replace(/[^a-z0-9一-鿿 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function hasCoordinates(value) {
  return Number.isFinite(value.lat) && Number.isFinite(value.lng) && value.lat !== 0 && value.lng !== 0;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function estimateLegMinutes(from, to, provider) {
  if (!hasCoordinates(from) || !hasCoordinates(to)) return 3;
  if (from.id === to.id) return 0;
  const meters = haversineMeters(from.lat, from.lng, to.lat, to.lng);
  const km = meters / 1000;
  const config = MODE_SPEED[provider] || MODE_SPEED.KMB;
  return Math.max(1, ((km * config.circuity) / config.kmh) * 60 + config.dwell);
}

function median(values) {
  values.sort((x, y) => x - y);
  return (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2;
}

// First trains can originate midway along a line, and a last train can
// wait for a connection. Only compare departures moving towards a shared
// terminus on this branch. Use first trains to resolve conflicting samples.
function railSectionMinutes(line, stops, index, railBranches) {
  const a = stops[index - 1].stopId;
  const b = stops[index].stopId;
  const published = publishedRailTimes[line]?.minutes;
  const section = published?.[a + '-' + b] ?? published?.[b + '-' + a];
  if (section != null && !publishedRailTimes[line].historicalEstimate) return section;
  const times = railTimes[line] || {};
  const first = [], last = [], through = [];
  for (const [dest, hours] of Object.entries(times[a] || {})) {
    const other = times[b]?.[dest];
    if (!other) continue;
    // Include trains on a shared trunk even if they diverge after this pair.
    // Both Lo Wu and Lok Ma Chau trains use the same track south of Sheung Shui.
    const direction = railBranches.get(line + ':' + a + ':' + b)?.get(dest);
    if (!direction) {
      // A shuttle may also run through beyond its listed terminus. Only
      // retain corroborated times as a last resort when there is no match.
      const start = other[0] - hours[0], finish = other[1] - hours[1];
      if (Math.abs(start - finish) <= 1 && Math.abs(finish) >= 1 && Math.abs(finish) <= 15)
        through.push(Math.abs(finish));
      continue;
    }
    for (const [which, samples] of [first, last].entries()) {
      const delta = (other[which] - hours[which]) * direction;
      if (delta >= 1 && delta <= 15) samples.push(delta);
    }
  }
  if (!last.length) return first.length ? median(first) : through.length ? median(through) : section ?? null;
  if (Math.max(...last) - Math.min(...last) <= 1 || !first.length) return median(last);
  return median([...last, ...first]);
}

function stableHash(input) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function mergeHubKey(normalizedName, stop) {
  if (!hasCoordinates(stop)) return normalizedName;
  const gx = Math.floor(stop.lng / MERGE_CELL_DEGREES);
  const gy = Math.floor(stop.lat / MERGE_CELL_DEGREES);
  return `${normalizedName}:${gx}:${gy}`;
}

function canMerge(existing, stop) {
  if (!hasCoordinates(existing) || !hasCoordinates(stop)) return true;
  return haversineMeters(existing.lat, existing.lng, stop.lat, stop.lng) <= MAX_SAME_NAME_MERGE_DISTANCE_M;
}

function cellKey(lat, lng) {
  return `${Math.floor(lng / CELL_DEGREES)}:${Math.floor(lat / CELL_DEGREES)}`;
}

function normalizeStop(provider, raw) {
  return {
    stopId: String(raw.stopId || raw.stop || raw.code || ''),
    name_en: String(raw.name_en || raw.nameEn || raw.en || ''),
    name_tc: String(raw.name_tc || raw.nameTc || raw.tc || ''),
    name_sc: String(raw.name_sc || raw.nameSc || raw.sc || ''),
    lat: finiteNumber(raw.lat ?? raw.latitude),
    lng: finiteNumber(raw.lng ?? raw.long ?? raw.longitude),
    provider,
  };
}

function normalizeLink(provider, raw) {
  const direction = String(raw.direction || raw.dir || '');
  return {
    route: String(raw.route || raw.line || ''),
    bound: raw.bound === 'I' || direction === 'DT' || direction.endsWith('-DT') ? 'I' : 'O',
    direction,
    service_type: String(raw.service_type || '1'),
    seq: finiteNumber(raw.seq),
    stopId: String(raw.stopId || raw.stop || raw.stationCode || raw.code || ''),
    provider,
  };
}

function routeKeyForLink(link) {
  const routeKey = `${link.provider}:${link.route}:${link.bound}`;
  const routeVariant = routeVariantForLink(link);
  return routeVariant
    ? `${routeKey}:${routeVariant}`
    : routeKey;
}

function routeVariantForLink(link) {
  if (link.provider === 'KMB' && Number(link.service_type) > 1) return `serviceType=${link.service_type}`;
  const ordinaryDirection = link.bound === 'I' ? 'DT' : 'UT';
  return link.provider === 'MTR' && link.direction && link.direction !== ordinaryDirection
    ? link.direction
    : undefined;
}

function topologyFromSnapshot(provider, payload) {
  if (provider === 'MTR') {
    const positions = require('../src/data/mtr_positions.json');
    const rows = Array.isArray(payload) ? payload : [];
    const stopMap = new Map();
    const links = [];
    for (const row of rows) {
      const stop = normalizeStop('MTR', row);
      if (!stop.stopId) continue;
      if (positions[stop.stopId]) [stop.lat, stop.lng] = positions[stop.stopId];
      if (!stopMap.has(stop.stopId)) stopMap.set(stop.stopId, stop);
      const link = normalizeLink('MTR', row);
      if (link.route && link.seq > 0) links.push(link);
    }
    return { stops: [...stopMap.values()], links };
  }

  const rawStops = Array.isArray(payload?.stops) ? payload.stops : [];
  const rawLinks = Array.isArray(payload?.links)
    ? payload.links
    : Array.isArray(payload?.routeStops)
      ? payload.routeStops
      : [];
  return {
    routes: payload?.routes || [],
    stops: rawStops.map((stop) => normalizeStop(provider, stop)).filter((stop) => stop.stopId),
    links: rawLinks
      .map((link) => normalizeLink(provider, link))
      .filter((link) => link.route && link.stopId && link.seq > 0),
  };
}

function loadProjectTopologies(rootDir = ROOT) {
  const dataDir = path.join(rootDir, 'src', 'data');
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
  return {
    KMB: topologyFromSnapshot('KMB', read('kmb.json')),
    CTB: topologyFromSnapshot('CTB', read('ctb.json')),
    GMB: topologyFromSnapshot('GMB', read('gmb.json')),
    ...read('surface_rail.json'),
    MTR: topologyFromSnapshot('MTR', read('mtr_stations.json')),
  };
}

function mergeStops(topologies, options = {}) {
  const hubs = [];
  const nameIndex = new Map();
  const usedIds = new Set();
  const memberToHub = new Map();
  const idByMember = options.idByMember || {};

  for (const provider of ['KMB', 'CTB', 'GMB', 'MTR', 'LRT', 'PTRAM']) {
    const topology = topologies[provider];
    if (!topology) continue;
    for (const rawStop of topology.stops || []) {
      const stop = normalizeStop(provider, rawStop);
      // A rail station and a nearby bus terminus are distinct boarding points.
      const normalized = provider === 'MTR' ? `MTR:${stop.stopId}` : normalizeName(`${stop.name_en} ${stop.name_tc}`);
      if (!stop.stopId || !normalized) continue;
      const cleanEn = cleanStopName(stop.name_en);
      const cleanTc = cleanStopName(stop.name_tc);
      const cleanSc = cleanStopName(stop.name_sc);
      const candidates = nameIndex.get(normalized) || [];
      let hub = candidates.find((candidate) => canMerge(candidate, stop));

      if (!hub) {
        const memberKey = `${provider}:${stop.stopId}`;
        const baseId = idByMember[memberKey] || `hub-${stableHash(mergeHubKey(normalized, stop))}`;
        const id = usedIds.has(baseId) ? `${baseId}-${memberKey}` : baseId;
        usedIds.add(id);
        hub = {
          id,
          name_en: cleanEn,
          name_tc: cleanTc,
          name_sc: cleanSc,
          lat: stop.lat,
          lng: stop.lng,
          members: [],
          services: [],
        };
        hubs.push(hub);
        candidates.push(hub);
        nameIndex.set(normalized, candidates);
      } else {
        if (!hub.name_en && cleanEn) hub.name_en = cleanEn;
        if (!hub.name_tc && cleanTc) hub.name_tc = cleanTc;
        if (!hub.name_sc && cleanSc) hub.name_sc = cleanSc;
        if (!hasCoordinates(hub) && hasCoordinates(stop)) {
          hub.lat = stop.lat;
          hub.lng = stop.lng;
        }
      }

      if (!hub.members.some((member) => member.provider === provider && member.stopId === stop.stopId)) {
        hub.members.push({ provider, stopId: stop.stopId });
      }
      memberToHub.set(`${provider}:${stop.stopId}`, hub);
    }
  }

  for (const hub of hubs) {
    hub.members.sort((a, b) => `${a.provider}:${a.stopId}`.localeCompare(`${b.provider}:${b.stopId}`));
  }
  hubs.sort((a, b) => a.id.localeCompare(b.id));
  return { hubs, memberToHub };
}

function buildJourneyIndex(topologies, options = {}) {
  const normalizedTopologies = {};
  for (const [provider, topology] of Object.entries(topologies || {})) {
    if (!topology) continue;
    normalizedTopologies[provider] = {
      stops: (topology.stops || []).map((stop) => normalizeStop(provider, stop)),
      links: (topology.links || topology.routeStops || []).map((link) => normalizeLink(provider, link)),
    };
  }

  const { hubs, memberToHub } = mergeStops(normalizedTopologies, options);
  const hubById = new Map(hubs.map((hub) => [hub.id, hub]));
  const routes = {};
  const grouped = new Map();
  const endpoints = new Map();
  for (const [provider, topology] of Object.entries(topologies)) {
    for (const route of topology?.routes || []) {
      endpoints.set(routeKeyForLink(normalizeLink(provider, route)), route);
    }
  }

  for (const [provider, topology] of Object.entries(normalizedTopologies)) {
    for (const link of topology.links || []) {
      if (!link.route || !link.stopId || link.seq <= 0) continue;
      const routeKey = routeKeyForLink(link);
      if (!grouped.has(routeKey)) grouped.set(routeKey, []);
      grouped.get(routeKey).push(link);
    }
  }

  const railBranches = new Map();
  for (const links of grouped.values()) {
    links.sort((a, b) => a.seq - b.seq);
    if (links[0]?.provider !== 'MTR') continue;
    for (let i = 1; i < links.length; i++) {
      const key = links[0].route + ':' + links[i - 1].stopId + ':' + links[i].stopId;
      const directions = railBranches.get(key) || new Map();
      links.forEach(({ stopId }, j) => directions.set(stopId, j >= i ? 1 : -1));
      railBranches.set(key, directions);
    }
  }
  for (const [routeKey, links] of grouped.entries()) {
    const first = links[0];
    const hubIds = [];
    const stopOverrides = {};
    for (const link of links) {
      const hub = memberToHub.get(`${link.provider}:${link.stopId}`);
      if (!hub) continue;
      // Adjacent platforms at a shared hub may have distinct ETA and stop IDs.
      // A merged hub can contain both directions' poles. Keep the actual boarding ID.
      if (hub.members.find(m => m.provider === link.provider)?.stopId !== link.stopId) {
        stopOverrides[hubIds.length] = link.stopId;
      }
      hubIds.push(hub.id);
    }
    if (hubIds.length < 2) continue;

    const cumulativeMinutes = [0];
    for (let index = 1; index < hubIds.length; index += 1) {
      const previous = hubById.get(hubIds[index - 1]);
      const current = hubById.get(hubIds[index]);
      const railMinutes = first.provider === 'MTR'
        ? railSectionMinutes(first.route, links, index, railBranches) : null;
      const segment = railMinutes ?? (previous && current ? estimateLegMinutes(previous, current, first.provider) : 3);
      cumulativeMinutes.push(Number((cumulativeMinutes[index - 1] + segment).toFixed(3)));
    }

    // A route number can survive a reroute. Only use matched times while the
    // exact ordered operator stop IDs are still the ones in the GTFS import.
    const timing = busTimes[routeKey];
    const evidence = intervalData[routeKey];
    const signature = (timing || evidence) && createHash('sha256').update(links.map(link => link.stopId).join(',')).digest('hex').slice(0, 16);
    const matched = timing && signature === timing[0] && timing[1] > 0;
    const distances = matched && timing[3];
    const minibus = first.provider === 'GMB';
    const profiled = distances && distances.length === hubIds.length - 1 && distances.every(m => m > 0);
    const expressMinutes = [0];
    if (profiled) {
      // Split each inter-stop road section into a local approach (junctions
      // and dwell) and a faster uninterrupted part. Long motorway stretches
      // should not absorb the bulk of the published end-to-end duration.
      distances.forEach((metres, i) => {
        const km = metres / 1000;
        const local = Math.min(km, minibus ? 2.5 : 0.7);
        const segment = minibus
          ? 0.27 + local * 60 / 22 + (km - local) * 60 / 54
          : 0.6 + local * 60 / 19 + (km - local) * 60 / 66;
        cumulativeMinutes[i + 1] = cumulativeMinutes[i] + segment;
        expressMinutes.push(expressMinutes[i] + (minibus ? 0 : (km - local) * 60 / 66));
      });
    }
    const total = cumulativeMinutes[cumulativeMinutes.length - 1];
    const road = profiled && matched && timing[1] > total ? cumulativeMinutes.slice() : null;
    if (matched && total > 0) {
      // Some minibus timetables assume clear roads with no intermediate
      // stops. Retain slower scheduled journeys and allow for local traffic.
      const duration = minibus && profiled ? Math.max(total, timing[1]) : timing[1];
      // Preserve the published total, distributing extra running time over
      // the streets with stops and junctions instead of the motorway.
      const express = expressMinutes.at(-1);
      const localScale = duration > total ? (duration - express) / (total - express) : duration / total;
      for (let i = 1; i < cumulativeMinutes.length; i++) {
        const fixed = duration > total ? expressMinutes[i] || 0 : 0;
        cumulativeMinutes[i] = Number((fixed + (cumulativeMinutes[i] - fixed) * localScale).toFixed(3));
      }
    }
    const endpoint = endpoints.get(routeKey);
    if (endpoint?.elapsed?.length === hubIds.length) {
      cumulativeMinutes.splice(0, hubIds.length, ...endpoint.elapsed);
    }
    const windows = endpoint?.windows?.length ? endpoint.windows : matched ? timing[2] : undefined;
    const railHours = first.provider === 'MTR' && links.map(({ stopId }, seq) =>
      Object.entries(railTimes[first.route]?.[stopId] || {})
        .map(([terminus, hours]) => [links.findIndex(r => r.stopId === terminus), ...hours])
        .filter(([end]) => end > seq)
    );
    const intervals = evidence && evidence[0] === signature && evidence[1].length === hubIds.length - 1
      ? [evidence[1], evidence[2]] : null;
    if (intervals && road) {
      // Retain the additional time assigned from an end-to-end timetable
      // separately. A short section need not incur all of that allowance.
      intervals.push(road.slice(1).map((value, i) => Math.max(0, Math.round(60 *
        (cumulativeMinutes[i + 1] - cumulativeMinutes[i] - value + road[i])))));
    }
    routes[routeKey] = {
      ...(intervals && { intervals }),
      ...(railHours && { railHours }),
      ...(windows && { windows }),
      ...(endpoint && { names: [endpoint.orig_en, endpoint.orig_tc, endpoint.dest_en, endpoint.dest_tc] }),
      ...(Object.keys(stopOverrides).length && { stopOverrides }),
      routeKey,
      provider: first.provider,
      route: first.route,
      bound: first.bound,
      routeVariant: routeVariantForLink(first),
      hubs: hubIds,
      cumulativeMinutes,
    };

    hubIds.forEach((hubId, seq) => {
      const hub = hubById.get(hubId);
      if (!hub) return;
      if (!hub.services.some((service) => service.routeKey === routeKey && service.seq === seq)) {
        hub.services.push({ routeKey, seq });
      }
    });
  }

  const cells = {};
  for (const hub of hubs) {
    hub.services.sort((a, b) => a.routeKey.localeCompare(b.routeKey) || a.seq - b.seq);
    if (!hasCoordinates(hub)) continue;
    const key = cellKey(hub.lat, hub.lng);
    if (!cells[key]) cells[key] = [];
    cells[key].push(hub.id);
  }
  for (const ids of Object.values(cells)) ids.sort();

  // Compact transfer-point index. The previous route-pair Cartesian expansion
  // produced a 100+ MB file at busy interchange hubs. Each route now stores
  // only the hubs where another service is available; the runtime planner
  // reads the target services from hub.services and bounds those expansions.
  const routeNeighbors = {};
  let transferPointCount = 0;
  for (const routeKey of Object.keys(routes)) routeNeighbors[routeKey] = [];
  for (const hub of hubs) {
    const services = hub.services.filter((service) => routes[service.routeKey]);
    if (services.length < 2) continue;
    for (const service of services) {
      routeNeighbors[service.routeKey].push({ hubId: hub.id, seq: service.seq });
      transferPointCount += 1;
    }
  }
  for (const points of Object.values(routeNeighbors)) {
    points.sort((a, b) => a.seq - b.seq || a.hubId.localeCompare(b.hubId));
  }

  const meta = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    hubCount: hubs.length,
    routeCount: Object.keys(routes).length,
    cellCount: Object.keys(cells).length,
    transferPointCount,
  };

  return { meta, hubs, cells, routes, routeNeighbors };
}

// Send the ordered stop lists once. The reverse indexes are cheap to rebuild locally.
function compactNetwork(index) {
  const offsets = new Map(index.hubs.map((hub, i) => [hub.id, i]));
  const stations = index.hubs.map(hub => [
    hub.id, hub.name_en, hub.name_tc, hub.name_sc === hub.name_tc ? '' : hub.name_sc,
    Number(hub.lat.toFixed(6)), Number(hub.lng.toFixed(6)),
    hub.members.map(({ provider, stopId }) => [provider, stopId]),
  ]);
  const services = Object.values(index.routes).map(route => [
    route.routeKey, route.hubs.map(id => offsets.get(id)), route.cumulativeMinutes,
    route.names, route.stopOverrides, route.windows, ...(route.intervals ? [null, route.intervals] : route.railHours ? [route.railHours] : []),
  ]);
  return {
    'stations.json': { meta: index.meta, stations, places: require('../src/data/places.json') },
    'services.json': { generatedAt: index.meta.generatedAt, services },
  };
}

function writeJourneyIndex(index, outDir = DEFAULT_OUT_DIR) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = {
    ...compactNetwork(index),
    'meta.json': index.meta,
    'hubs.json': index.hubs,
    'cells.json': index.cells,
    'routes.json': index.routes,
    'route-neighbors.json': index.routeNeighbors,
  };
  for (const [name, value] of Object.entries(files)) {
    const file = path.join(outDir, name);
    fs.writeFileSync(file, JSON.stringify(value));
    console.log(`journey-index ${name}: ${fs.statSync(file).size} bytes`);
  }
}

function main() {
  const topologies = loadProjectTopologies();
  const index = buildJourneyIndex(topologies);
  writeJourneyIndex(index);
  // Source-only verification can generate JSON without installing web packages.
  const leaflet = path.join(ROOT, 'node_modules', 'leaflet');
  if (fs.existsSync(leaflet)) {
    const target = path.join(DEFAULT_OUT_DIR, 'leaflet');
    fs.mkdirSync(target, { recursive: true });
    fs.copyFileSync(path.join(leaflet, 'dist', 'leaflet.css'), path.join(target, 'leaflet.css'));
    fs.copyFileSync(path.join(leaflet, 'LICENSE'), path.join(target, 'LICENSE'));
    fs.cpSync(path.join(leaflet, 'dist', 'images'), path.join(target, 'images'), { recursive: true });
  }
  console.log(`journey-index ready: ${index.hubs.length} hubs, ${Object.keys(index.routes).length} routes, ${Object.keys(index.cells).length} cells`);
}

if (require.main === module) main();

module.exports = {
  buildJourneyIndex,
  compactNetwork,
  writeJourneyIndex,
  cellKey,
  topologyFromSnapshot,
  loadProjectTopologies,
};
