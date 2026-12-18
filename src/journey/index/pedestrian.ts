import exits from '../../data/mtr_exits.json';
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

function portals(station: Point) {
  const code = stationCode(station);
  if (!code) return [];
  const rows = (exits as Record<string, (number | string)[][]>)[code] || [];
  return rows.map(([name, lat, lng]) => ({
    name: String(name),
    lat: Number(lat),
    lng: Number(lng),
    stationEntrance: true,
  }));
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

function approaches(a: Point, b: Point) {
  const entering = !!stationCode(b);
  const station = entering ? b : a;
  const street = entering ? a : b;
  if (distance(a, b) < 20) return [];
  return portals(station)
    .map((gate) => {
      const insideMeters = Math.round(distance(station, gate));
      // The map has the entrance and station centre, not a full indoor floor plan.
      const insideMinutes = 1.25 + insideMeters / 70;
      const outside = distance(gate, street);
      return { gate, insideMeters, insideMinutes, outside, entering };
    })
    .sort((x, y) => x.outside + 0.4 * x.insideMeters - y.outside - 0.4 * y.insideMeters);
}

type Approach = ReturnType<typeof approaches>[number];
function includeStation(walk: JourneyWalk, a: Point, b: Point, entry?: Approach): JourneyWalk {
  if (!entry) return walk;
  const geometry = walk.geometry?.slice() || [];
  if (entry.entering) geometry.push(asPoint(b));
  else geometry.unshift(asPoint(a));
  return {
    ...walk,
    geometry,
    exit: entry.gate.name,
    insideMinutes: entry.insideMinutes,
    meters: walk.meters + entry.insideMeters,
    minutes: walk.minutes + entry.insideMinutes,
  };
}

export function estimateWalk(a: Point, b: Point): JourneyWalk {
  if (distance(a, b) < 1) {
    return { meters: 0, minutes: 0, source: 'routed' };
  }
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
  const entries = approaches(a, b);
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
  const walk = await query(entries[0]);
  if (
    entries[1] &&
    (!walk ||
      (walk.source === 'routed' && walk.meters - entries[0].insideMeters > entries[0].outside * 1.6 + 70))
  ) {
    const alternatives = await Promise.all(entries.slice(1, 3).map(query));
    let best = walk;
    for (const alternate of alternatives) {
      if (alternate?.source === 'routed' && (!best || alternate.minutes < best.minutes)) best = alternate;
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
