import { haversineMeters } from '../graph/travelTime';
import { getRouteServiceKey } from '../providers/types';
import { routeStopId } from './itinerary';
import type { IndexedRoute, JourneyIndexBundle, IndexedJourneyLeg, IndexedJourneyOption } from './types';
import type { RefineJourneyDependencies } from './refinePlanner';

interface MatchedStop {
  route: IndexedRoute;
  seq: number;
  stopId: string;
}
const pairs = new WeakMap<JourneyIndexBundle, Map<string, Map<number, MatchedStop>>>();

// The companies need not assign the same bound, pole name or sequence number.
// Match a monotone run of geographically close poles, ending at the same terminus.
// Never join by route number alone (e.g. KMB 1 and Citybus 1).
function match(index: JourneyIndexBundle, a: IndexedRoute, b: IndexedRoute) {
  const near = (i: number, j: number) => {
    const p = index.hubById.get(a.hubs[i]),
      q = index.hubById.get(b.hubs[j]);
    return p && q ? haversineMeters(p.lat, p.lng, q.lat, q.lng) : Infinity;
  };
  const last = a.hubs.length - 1,
    end = b.hubs.length - 1;
  if (near(last, end) > 110 || Math.min(last, end) < 2) return;
  // Some Citybus patterns include a single extra departure stop (905).
  // Only combine the shared portion and never invent a departure there.
  const startA = near(0, 0) <= 110 ? 0 : near(1, 0) <= 110 ? 1 : 0;
  const startB = startA || near(0, 0) <= 110 ? 0 : 1;
  if (near(startA, startB) > 110) return;
  const stops = new Map<number, MatchedStop>();
  let previous = startB - 1;
  for (let i = startA; i <= last; i++) {
    let best = -1,
      cost = Infinity;
    for (let j = previous + 1; j <= end; j++) {
      if ((i === startA) !== (j === startB) || (i === last) !== (j === end)) continue;
      const meters = near(i, j);
      if (meters > (i === startA || i === last ? 110 : 85)) continue;
      const score = meters + 100 * Math.abs(i / last - j / end);
      if (score < cost) {
        best = j;
        cost = score;
      }
    }
    if (best < 0) continue;
    const stopId = routeStopId(b, best, index.hubById.get(b.hubs[best])!);
    if (stopId) stops.set(i, { route: b, seq: best, stopId });
    previous = best;
  }
  if (stops.size >= Math.ceil(0.65 * Math.max(a.hubs.length, b.hubs.length))) return stops;
}

export function findJointStop(
  index: JourneyIndexBundle,
  route: IndexedRoute,
  seq: number
): MatchedStop | undefined {
  if (route.provider !== 'KMB' && route.provider !== 'CTB') return;
  let cache = pairs.get(index);
  if (!cache) {
    cache = new Map();
    pairs.set(index, cache);
  }
  let matches = cache.get(route.routeKey);
  if (!matches) {
    matches = new Map();
    const partner = route.provider === 'KMB' ? 'CTB' : 'KMB';
    for (const bound of ['O', 'I'] as const) {
      const other = index.routes[getRouteServiceKey(partner, route.route, bound)];
      if (!other) continue;
      const aligned = match(index, route, other);
      if (aligned && aligned.size > matches.size) matches = aligned;
    }
    cache.set(route.routeKey, matches);
  }
  return matches.get(seq);
}

function markLeg(index: JourneyIndexBundle, leg: IndexedJourneyLeg) {
  if (leg.kind !== 'ride' || leg.fromSeq == null || leg.toSeq == null) return leg;
  const service = index.routes[getRouteServiceKey(leg.provider, leg.route, leg.bound, leg.routeVariant)];
  if (!service) return leg;
  const start = findJointStop(index, service, leg.fromSeq);
  const end = start && findJointStop(index, service, leg.toSeq);
  if (!start || !end || start.seq >= end.seq) return leg;
  return { ...leg, joint: true, jointKey: [service.routeKey, start.route.routeKey].sort().join('+') };
}

export function combineServices(index: JourneyIndexBundle, options: IndexedJourneyOption[]) {
  const seen = new Set<string>();
  const merged: IndexedJourneyOption[] = [];
  for (const option of options) {
    const legs = option.itinerary.legs.map((l) => markLeg(index, l));
    const rides = legs.filter((l) => l.kind === 'ride');
    if (!rides.some((l) => l.joint)) {
      merged.push(option);
      continue;
    }
    const key = rides
      .map((l) => l.jointKey || getRouteServiceKey(l.provider, l.route, l.bound, l.routeVariant))
      .join('/');
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...option, itinerary: { ...option.itinerary, legs } });
  }
  return merged;
}

// Pick the first reachable departure across both operators. The same request
// cache is shared across competing options and overlapping boarding stops.
export function withJointDepartures(
  index: JourneyIndexBundle,
  fetchOne: RefineJourneyDependencies['fetchDeparture']
): RefineJourneyDependencies['fetchDeparture'] {
  return async (...args) => {
    const [provider, code, bound, id, walk, variant, stopSeq, alightStopId] = args;
    if (provider !== 'KMB' && provider !== 'CTB') return fetchOne(...args);
    const service = index.routes[getRouteServiceKey(provider, code, bound, variant)];
    if (!service) return fetchOne(...args);
    const seq =
      stopSeq != null
        ? stopSeq - 1
        : service.hubs.findIndex((h, i) => routeStopId(service, i, index.hubById.get(h)!) === id);
    const other = seq >= 0 && findJointStop(index, service, seq);
    if (!other) return fetchOne(...args);
    const partner = other.route;
    const endSeq = alightStopId
      ? service.hubs.findIndex(
          (h, i) => i > seq && routeStopId(service, i, index.hubById.get(h)!) === alightStopId
        )
      : -1;
    const end = endSeq >= 0 ? findJointStop(index, service, endSeq) : undefined;
    if (alightStopId && (!end || end.seq <= other.seq)) return fetchOne(...args);
    const [own, alternate] = await Promise.allSettled([
      fetchOne(...args),
      fetchOne(
        partner.provider,
        partner.route,
        partner.bound,
        other.stopId,
        walk,
        partner.routeVariant,
        other.seq + 1,
        end?.stopId
      ),
    ]);
    if (own.status === 'rejected') {
      if (alternate.status === 'fulfilled') return alternate.value;
      throw own.reason;
    }
    if (alternate.status === 'rejected') return own.value;
    const a = own.value,
      b = alternate.value;
    if (b.status === 'live' && (a.status !== 'live' || b.departureAtMs < a.departureAtMs)) return b;
    return a.status === 'unavailable' ? b : a;
  };
}
