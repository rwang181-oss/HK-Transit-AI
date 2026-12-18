import { haversineMeters } from '../graph/travelTime';
import { matchesLines, rideLeg, runsNear } from './itinerary';
import { stationLinks } from './pedestrian';
import { priceJourney } from './timing';
import type {
  IndexedHub,
  IndexedJourneyLeg,
  IndexedJourneyOption,
  IndexedRoute,
  JourneyIndexBundle,
  JourneyPoint,
} from './types';

type End = { hub: IndexedHub; straightMeters: number };
type Leg = { route: IndexedRoute; start: number; end: number; minutes: number; walk: number };
type Stops = Map<IndexedHub, Leg[]>;
const distance = (a: IndexedHub, b: IndexedHub) => haversineMeters(a.lat, a.lng, b.lat, b.lng);
const line = (r: IndexedRoute) => r.provider + ':' + r.route.split('~')[0];
function section(route: IndexedRoute, start: number, end: number, walk = 0): Leg {
  return {
    route,
    start,
    end,
    walk,
    minutes: Math.max(1, route.cumulativeMinutes[end] - route.cumulativeMinutes[start]),
  };
}

// Enumerate each direction from both ends. The reverse pass visits only
// services which actually reach the destination, including circular routes.
function approaches(index: JourneyIndexBundle, nearby: End[], reverse: boolean, now: number) {
  const stops: Stops = new Map();
  const seen = new Map<string, number[]>();
  for (const { hub, straightMeters } of nearby) {
    const walk = (straightMeters * 1.35) / 70;
    for (const { routeKey, seq } of hub.services) {
      const route = index.routes[routeKey];
      if (!route || (reverse ? seq === 0 : seq === route.hubs.length - 1)) continue;
      const rail = route.provider === 'MTR';
      if (!rail && straightMeters > 850) continue;
      const used = seen.get(routeKey) || [];
      if (used.length >= 2 || used.some((i) => Math.abs(i - seq) < 3)) continue;
      if (!rail && !used.length && seen.size >= 120) continue;
      if (!reverse && !runsNear(route, seq, now + walk * 60_000)) continue;
      seen.set(routeKey, [...used, seq]);
      const step = reverse ? -1 : 1;
      for (let i = seq + step; i >= 0 && i < route.hubs.length; i += step) {
        const transfer = index.hubById.get(route.hubs[i]);
        if (!transfer || transfer === hub) continue;
        const hop = reverse ? section(route, i, seq, walk) : section(route, seq, i, walk);
        if (hop.minutes > 100) break;
        const list = stops.get(transfer) || [];
        list.push(hop);
        stops.set(transfer, list);
      }
    }
  }
  return stops;
}

// The small grid exists only for this query. Test actual distances between
// poles first, then verify the pedestrian path on the shortlisted itineraries.
const grid = (h: IndexedHub) => [Math.floor(h.lng * 400), Math.floor(h.lat * 400)];
const key = (x: number, y: number) => x * 100000 + y;
export function connectingJourneys(
  index: JourneyIndexBundle,
  from: JourneyPoint,
  to: JourneyPoint,
  origins: End[],
  destinations: End[],
  now: number,
  via?: string[],
): IndexedJourneyOption[] {
  const starts = approaches(index, origins, false, now),
    ends = approaches(index, destinations, true, now);
  const rails = stationLinks(index);
  const gridStops = new Map<number, IndexedHub[]>();
  for (const h of ends.keys()) {
    const [x, y] = grid(h);
    const cell = key(x, y);
    const list = gridStops.get(cell) || [];
    list.push(h);
    gridStops.set(cell, list);
  }
  const pairs = new Map<string, { cost: number; legs: Leg[] }>();
  function propose(a: Leg, b: Leg, gap: number, middle?: Leg) {
    if (via?.length && !matchesLines(middle ? [a.route, middle.route, b.route] : [a.route, b.route], via))
      return;
    if (
      a.route === b.route ||
      line(a.route) === line(b.route) ||
      (middle && (line(a.route) === line(middle.route) || line(b.route) === line(middle.route)))
    )
      return;
    if (
      a.route.hubs[a.start] === b.route.hubs[b.end] ||
      a.route.hubs[a.start] === b.route.hubs[b.start] ||
      a.route.hubs[a.end] === b.route.hubs[b.end]
    )
      return;
    const cost = a.minutes + b.minutes + (gap * 1.35) / 70 + (a.walk + b.walk) * 1.4 + (middle?.minutes ?? 0);
    const id = [a.route.routeKey, middle?.route.routeKey, b.route.routeKey].join('>');
    if ((pairs.get(id)?.cost ?? Infinity) <= cost) return;
    const boarding = now + (a.walk + a.minutes + gap / 60 + (middle ? middle.minutes + 8 : 4)) * 60_000;
    if (!runsNear(b.route, b.start, boarding, b.end)) return;
    pairs.set(id, { cost, legs: middle ? [a, middle, b] : [a, b] });
  }
  for (const [arrival, first] of starts) {
    const [x, y] = grid(arrival);
    for (let i = x - 1; i <= x + 1; i++)
      for (let j = y - 1; j <= y + 1; j++) {
        for (const board of gridStops.get(key(i, j)) || []) {
          const gap = distance(arrival, board);
          if (gap > 220) continue;
          for (const a of first)
            for (const b of ends.get(board)!) {
              if (a.route.provider === 'MTR' || b.route.provider === 'MTR') continue;
              propose(a, b, gap);
            }
        }
      }
  }
  // Join a first/last-mile service to the rail network through actual station
  // entrances. The middle train can connect to another line or another feeder.
  function atStations(stops: Stops) {
    const byStation = new Map<IndexedHub, { leg: Leg; gap: number }[]>();
    for (const [hub, legs] of stops) {
      const train = hub.members.some((m) => m.provider === 'MTR');
      for (const station of train ? [hub] : rails.get(hub.id) || []) {
        const gap = distance(station, hub);
        const list = byStation.get(station) || [];
        for (const leg of legs) list.push({ leg, gap });
        byStation.set(station, list);
      }
    }
    return byStation;
  }
  const enter = atStations(starts),
    leave = atStations(ends);
  for (const [station, feeders] of enter)
    for (const { routeKey, seq } of station.services) {
      const train = index.routes[routeKey];
      if (train?.provider !== 'MTR') continue;
      for (let exit = seq + 1; exit < train.hubs.length; exit++) {
        const onwards = leave.get(index.hubById.get(train.hubs[exit])!);
        if (!onwards) continue;
        const middle = section(train, seq, exit);
        for (const a of feeders)
          for (const b of onwards) {
            // An interchange of two rail lines with an outlying road feeder.
            if ((a.leg.route.provider === 'MTR') === (b.leg.route.provider === 'MTR')) continue;
            propose(a.leg, b.leg, a.gap + b.gap, middle);
          }
      }
    }
  // Bound the number of full schedule and geometry evaluations by interchange
  // type so a crowded bus corridor cannot displace all of the feeder choices.
  const counts = new Map<string, number>();
  const output: IndexedJourneyOption[] = [];
  for (const pair of [...pairs.values()].sort((a, b) => a.cost - b.cost)) {
    const kind = pair.legs.map((l) => l.route.provider).join('/');
    if ((counts.get(kind) || 0) >= (via?.length ? 32 : 16)) continue;
    const legs: IndexedJourneyLeg[] = pair.legs.map(({ route, start, end, minutes }) =>
      rideLeg(
        route,
        index.hubById.get(route.hubs[start])!,
        index.hubById.get(route.hubs[end])!,
        minutes,
        start,
        end,
      ),
    );
    const trip = priceJourney(index, from, to, legs, now);
    if (!trip) continue;
    counts.set(kind, (counts.get(kind) || 0) + 1);
    output.push(trip);
  }
  return output;
}
