import exits from '../../data/mtr_exits.json';
import positions from '../../data/mtr_positions.json';
import places from '../../data/places.json';
import { haversineMeters } from '../graph/travelTime';
import type { Coordinate } from '../model/types';
import type { IndexedHub, JourneyIndexBundle, JourneyPoint, JourneyWalk, IndexedJourneyLeg } from './types';

type Point = JourneyPoint | IndexedHub;
export type RouteWalking = (from: JourneyPoint, to: JourneyPoint, atMs?: number) => Promise<JourneyWalk>;
const distance = (a: Coordinate, b: Coordinate) => haversineMeters(a.lat, a.lng, b.lat, b.lng);
const stationCode = (point: Point) =>
  'members' in point ? point.members.find((m) => m.provider === 'MTR')?.stopId : undefined;
const asPoint = (p: Point): JourneyPoint => ({
  lat: p.lat,
  lng: p.lng,
  name: 'name_en' in p ? p.name_en : p.name,
  ...('stationEntrance' in p && p.stationEntrance && { stationEntrance: true }),
});

function portals(station: Point | string) {
  const code = typeof station === 'string' ? station : stationCode(station);
  if (!code) return [];
  const rows = (exits as Record<string, (number | string)[][]>)[code] || [];
  return rows.map(([name, lat, lng]) => ({
    name: String(name),
    lat: Number(lat),
    lng: Number(lng),
    stationEntrance: true,
  }));
}

// A saved station pin means an entrance for a street journey. Never route a
// non-passenger through the paid Central / Hong Kong interchange passage.
const stationPins = Object.entries(positions).map(([code, [lat, lng]]) => ({ code, lat, lng }));
function pinCode(point: JourneyPoint) {
  return stationPins.find(pin => Math.abs(pin.lat - point.lat) < 0.00001 && distance(pin, point) < 1)?.code;
}

export async function connectedStationWalk(
  from: JourneyPoint, to: JourneyPoint, atMs: number, route: RouteWalking,
): Promise<JourneyWalk | undefined> {
  const origin = pinCode(from), destination = pinCode(to);
  if ((!origin && !destination) || origin === destination) return;
  const starts = origin ? portals(origin) : [from];
  const ends = destination ? portals(destination) : [to];
  const pairs = starts.flatMap(a => ends.map(b => ({ a, b, gap: distance(a, b) })))
    .sort((x, y) => x.gap - y.gap);
  let best: JourneyWalk | undefined;
  for (const { a, b, gap } of pairs.slice(0, 5)) {
    if (best?.source === 'routed' && gap > best.meters) break;
    const walk = await route(a, b, atMs).catch(() => undefined);
    if (!walk || (gap > 1 && !walk.meters)) continue;
    if (!best || (walk.source === 'routed' && (best.source !== 'routed' || walk.minutes < best.minutes))) {
      const exit = [origin && a.name, destination && b.name].filter(Boolean).join(' → ');
      best = { ...walk, exit };
    }
  }
  return best;
}

// Verified building links, joined only to their iGeoCom POI pins. A nearby
// bus pole or arbitrary map tap must use a street route. Floor changes and
// indoor distances are estimates even when an entrance is documented.
const mallLinks = [
  // https://www.cityplaza.com/en/location-and-parking/how-to-get-here
  { venue: 'Cityplaza', station: 'TAK', gates: /^[DE]\d?$/, opens: 360, closes: 1440 },
  // https://ifc.com.hk/en/mall/location/
  { venue: 'IFC Mall', station: 'HOK', gates: /^F$/ },
  // https://www.pacificplace.com.hk/en/locationandparking
  { venue: 'Pacific Place Mall', station: 'ADM', gates: /^F$/ },
  // https://office.timessquare.com.hk/location/
  { venue: 'Times Square', station: 'CAB', gates: /^A$/ },
].flatMap(link => places.filter(([, en]) => en === link.venue)
  .map(([, , lat, lng]) => ({ ...link, lat: Number(lat), lng: Number(lng) })));

function hkMinute(atMs: number) {
  const date = new Date(atMs + 8 * 3600000);
  return date.getUTCHours() * 60 + date.getUTCMinutes();
}

// https://www.mtr.com.hk/en/customer/services/aestations_hk.html
// Central (1) opens 05:56–01:14 and Hong Kong (44) 05:40–01:24.
// https://www.mtr.com.hk/en/customer/services/service_hours_search.php?query_type=search&station=1
// https://www.mtr.com.hk/en/customer/services/service_hours_search.php?query_type=search&station=44
function linkedStation(code: string, atMs?: number) {
  if (atMs == null || (code !== 'CEN' && code !== 'HOK')) return;
  const time = hkMinute(atMs);
  if (time < 356 && time >= 64) return; // allow ten minutes to clear the passage
  return stationPins.find(pin => pin.code === (code === 'CEN' ? 'HOK' : 'CEN'));
}

function indoorConnection(a: Point, b: Point, atMs: number): JourneyWalk | undefined {
  const entering = !!stationCode(b);
  const station = entering ? b : a;
  const other = entering ? a : b;
  const code = stationCode(station);
  if (!code || 'members' in other || other.stationEntrance) return;
  const peer = linkedStation(code, atMs);
  if (peer && distance(other, peer) < 1) {
    const meters = Math.round(distance(station, peer) * 1.1);
    const minutes = 1.25 + meters / 70;
    return { meters, minutes, insideMinutes: minutes, geometry: [asPoint(a), asPoint(b)], source: 'estimated' };
  }
  const mall = mallLinks.find(link => (link.station === code || link.station === peer?.code)
    && distance(other, link) < 1);
  if (!mall) return;
  const gate = portals(mall.station).filter(p => mall.gates.test(p.name))
    .sort((p, q) => distance(p, other) - distance(q, other))[0];
  if (!gate) return;
  const via = peer && mall.station === peer.code ? peer : undefined;
  const path = [asPoint(station), ...(via ? [via] : []), gate, other];
  const concourse = via ? distance(station, via) * 1.1 + distance(via, gate) : distance(station, gate);
  const insideMinutes = 1.25 + concourse / 70;
  const buildingMeters = Math.ceil(distance(gate, other) * 1.2);
  const minutes = insideMinutes + buildingMeters / 65;
  const time = hkMinute(atMs);
  if ((mall.opens != null && time < mall.opens) || (mall.closes != null && time + minutes > mall.closes)) return;
  return {
    meters: Math.round(concourse) + buildingMeters, minutes, insideMinutes, buildingMeters,
    source: 'estimated', exit: via ? via.code + ' ' + gate.name : gate.name,
    geometry: entering ? path.reverse() : path,
  };
}

// Generate only rail-road links. Include single-service stops and termini, which
// are absent from the same-stop transfer index. The on-street walk is routed later.
const links = new WeakMap<JourneyIndexBundle, Map<string, IndexedHub[]>>();
export function stationLinks(index: JourneyIndexBundle): Map<string, IndexedHub[]> {
  const cached = links.get(index);
  if (cached) return cached;
  const result = new Map<string, IndexedHub[]>();
  const connect = (a: IndexedHub, b: IndexedHub) => {
    const list = result.get(a.id) || [];
    list.push(b);
    result.set(a.id, list);
  };
  for (const rail of index.hubs) {
    if (!stationCode(rail)) continue;
    const gates: JourneyPoint[] = portals(rail);
    if (!gates.length) gates.push(asPoint(rail));
    const nearby = new Map<IndexedHub, number>();
    const cells = new Set<string>();
    for (const gate of gates) {
      const x = Math.floor(gate.lng / 0.01),
        y = Math.floor(gate.lat / 0.01);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) cells.add(x + dx + ':' + (y + dy));
    }
    for (const cell of cells) {
      for (const id of index.cells[cell] || []) {
        const road = index.hubById.get(id);
        if (!road || stationCode(road) || distance(road, rail) > 750) continue;
        const meters = Math.min(...gates.map((gate) => distance(gate, road)));
        if (meters <= 230) nearby.set(road, meters);
      }
    }
    for (const [road] of [...nearby].sort((a, b) => a[1] - b[1])) {
      connect(road, rail);
      connect(rail, road);
    }
  }
  links.set(index, result);
  return result;
}

function approaches(a: Point, b: Point, atMs?: number) {
  const entering = !!stationCode(b);
  const station = entering ? b : a;
  const street = entering ? a : b;
  const code = stationCode(station);
  if (!code || distance(a, b) < 20) return [];
  const peer = linkedStation(code, atMs);
  const options = (via?: typeof peer) => portals(via?.code || code)
    .map((gate) => {
      const insideMeters = Math.round(via ? distance(station, via) * 1.1 + distance(via, gate) : distance(station, gate));
      // The map has the entrance and station centre, not a full indoor floor plan.
      const insideMinutes = 1.25 + insideMeters / 70;
      const outside = distance(gate, street);
      return { gate, insideMeters, insideMinutes, outside, entering, via };
    })
    .sort((x, y) => x.outside + 0.4 * x.insideMeters - y.outside - 0.4 * y.insideMeters);
  const own = options();
  if (!peer || distance(peer, street) >= distance(station, street)) return own;
  return [...own.slice(0, 2), ...options(peer).slice(0, 3)];
}

type Approach = ReturnType<typeof approaches>[number];
function includeStation(walk: JourneyWalk, a: Point, b: Point, entry?: Approach): JourneyWalk {
  if (!entry) return walk;
  const geometry = walk.geometry?.slice() || [];
  const via = entry.via ? [entry.via] : [];
  if (entry.entering) geometry.push(...via, asPoint(b));
  else geometry.unshift(asPoint(a), ...via);
  return {
    ...walk,
    geometry,
    exit: entry.via ? entry.via.code + ' ' + entry.gate.name : entry.gate.name,
    insideMinutes: entry.insideMinutes,
    meters: walk.meters + entry.insideMeters,
    minutes: walk.minutes + entry.insideMinutes,
  };
}

export function estimateWalk(a: Point, b: Point, atMs?: number): JourneyWalk {
  if (distance(a, b) < 1) {
    return { meters: 0, minutes: 0, source: 'routed' };
  }
  const indoor = atMs == null ? undefined : indoorConnection(a, b, atMs);
  if (indoor) return indoor;
  const entry = approaches(a, b)[0];
  const meters = Math.round((entry?.outside ?? distance(a, b)) * 1.35);
  const geometry = [asPoint(a), ...(entry ? [entry.gate] : []), asPoint(b)];
  return includeStation(
    {
      meters,
      minutes: Math.max(1, meters / 70),
      source: 'estimated',
      geometry: entry ? (entry.entering ? geometry.slice(0, -1) : geometry.slice(1)) : geometry,
    },
    a,
    b,
    entry,
  );
}

export async function routeWalk(
  a: Point,
  b: Point,
  route: RouteWalking,
  atMs?: number,
): Promise<JourneyWalk> {
  if (stationCode(a) && stationCode(b) && distance(a, b) < 1) return estimateWalk(a, b);
  const indoor = atMs == null ? undefined : indoorConnection(a, b, atMs);
  if (indoor && !indoor.exit) return indoor;
  const entries = approaches(a, b, atMs);
  const query = async (entry?: Approach) => {
    const from = entry && !entry.entering ? entry.gate : asPoint(a);
    const to = entry?.entering ? entry.gate : asPoint(b);
    try {
      const walk = await route(from, to, atMs);
      return includeStation(walk, a, b, entry);
    } catch {
      /* Keep this segment usable even if another route request fails. */
    }
    return null;
  };
  const first = await query(entries[0]);
  const walk = indoor && (first?.source !== 'routed' || first.minutes >= indoor.minutes) ? indoor : first;
  if (
    entries[1] &&
    !indoor && (!walk || walk.startGapMeters || walk.endGapMeters || entries.some(e => e.via) ||
      (walk.source === 'routed' && walk.meters - entries[0].insideMeters > entries[0].outside * 1.6 + 70))
  ) {
    const alternatives = await Promise.all(entries.slice(1, entries.some(e => e.via) ? 5 : 3).map(query));
    let best = walk;
    for (const alternate of alternatives) {
      if (alternate?.source === 'routed' && (!best || best.source !== 'routed' || alternate.minutes < best.minutes)) best = alternate;
    }
    if (best) return best;
  }
  return walk || { ...estimateWalk(a, b), source: 'estimated' };
}

// A station selected as a place has a centroid coordinate. Do not force
// passengers off a bus to walk on the street to the middle of the tracks.
// Route to a public entrance and allow for the concourse where necessary.
export async function endpointWalk(
  index: JourneyIndexBundle,
  point: JourneyPoint,
  stop: IndexedHub,
  alighting: boolean,
  route: RouteWalking,
  atMs: number,
) {
  const cell = Math.floor(point.lng / 0.01) + ':' + Math.floor(point.lat / 0.01);
  const station =
    !stationCode(stop) &&
    (index.cells[cell] || [])
      .map((id) => index.hubById.get(id))
      .find((h): h is IndexedHub => !!h && !!stationCode(h) && distance(h, point) < 1);
  if (station && portals(station).length) {
    // The station itself is the requested place. The journey starts/ends
    // at its entrance, whereas someone boarding a train needs the platform.
    const options = portals(station).sort((a, b) => distance(stop, a) - distance(stop, b));
    let best: JourneyWalk | undefined;
    for (const gate of options.slice(0, 3)) {
      if (best?.source === 'routed' && distance(stop, gate) > best.meters) break;
      const walk = alighting
        ? await routeWalk(stop, gate, route, atMs)
        : await routeWalk(gate, stop, route, atMs);
      if (!best || (walk.source === 'routed' && (best.source === 'estimated' || walk.minutes < best.minutes)))
        best = { ...walk, exit: gate.name };
    }
    if (best) return best;
  }
  return alighting ? routeWalk(stop, point, route, atMs) : routeWalk(point, stop, route, atMs);
}

export function transferLeg(from: IndexedHub, to: IndexedHub, walk: JourneyWalk): IndexedJourneyLeg {
  return {
    kind: 'transfer',
    walk,
    minutes: walk.minutes,
    provider: 'MTR',
    route: '',
    bound: 'O',
    fromHubId: from.id,
    toHubId: to.id,
    fromLat: from.lat,
    fromLng: from.lng,
    toLat: to.lat,
    toLng: to.lng,
    fromName: from.name_en,
    toName: to.name_en,
    fromNameTc: from.name_tc,
    toNameTc: to.name_tc,
  };
}
