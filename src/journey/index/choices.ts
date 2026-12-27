import { haversineMeters } from '../graph/travelTime';
import type { JourneyPolicy } from '../model/types';
import { applyJourneyPolicy } from '../planner/routePolicies';
import { journeyGeometry } from './itinerary';
import { connectedStationWalk, estimateWalk, type RouteWalking } from './pedestrian';
import type {
  IndexedHub,
  IndexedJourneyOption,
  JourneyIndexBundle,
  JourneyPoint,
  JourneyWalk,
} from './types';

function endpoint(point: JourneyPoint, id: string): IndexedHub {
  return {
    ...point,
    id,
    name_en: point.name,
    name_tc: point.name,
    name_sc: point.name,
    members: [],
    services: [],
  };
}

export function canWalk(from: JourneyPoint, to: JourneyPoint) {
  return haversineMeters(from.lat, from.lng, to.lat, to.lng) <= 1200;
}

export async function walkingChoice(
  index: JourneyIndexBundle,
  from: JourneyPoint,
  to: JourneyPoint,
  now: number,
  route: RouteWalking
): Promise<IndexedJourneyOption> {
  let walk: JourneyWalk;
  try {
    walk = (await connectedStationWalk(from, to, now, route)) ?? (await route(from, to, now));
  } catch {
    walk = estimateWalk(from, to);
  }
  const minutes = Math.max(0, Math.ceil(walk.minutes));
  const arrival = now + minutes * 60000;
  const margin = Math.ceil(minutes * (walk.source === 'routed' ? 0.12 : 0.25)) * 60000;
  const start = walk.geometry?.[0],
    end = walk.geometry?.at(-1);
  return {
    id: 'walk-only',
    walkOnly: true,
    egress: walk,
    totalMinutes: minutes,
    walkingMeters: Math.round(walk.meters),
    walkingMinutes: walk.minutes,
    walkingSource: walk.source,
    rideMinutes: 0,
    transferMinutes: 0,
    transferWaitMinutes: 0,
    walkToStationMin: 0,
    walkToStationMeters: 0,
    walkFromStationMin: walk.minutes,
    walkFromStationMeters: walk.meters,
    waitMin: 0,
    waitStatus: 'estimated',
    catchable: true,
    nextBusMin: 0,
    departureAtMs: now,
    fallbackHeadwayMinutes: 0,
    itinerary: { totalMinutes: 0, transfers: 0, isDirect: true, legs: [] },
    boardStopId: '',
    boardProvider: 'WALK',
    boardRoute: '',
    boardBound: 'O',
    boardHub: endpoint(from, 'origin'),
    alightHub: endpoint(to, 'destination'),
    geometry: journeyGeometry(
      index,
      start ? { ...start, name: from.name } : from,
      end ? { ...end, name: to.name } : to,
      [],
      undefined,
      walk.geometry
    ),
    arrivalWindow: {
      estimatedArrivalMs: arrival,
      earliestArrivalMs: Math.max(now, arrival - margin),
      latestArrivalMs: arrival + margin,
      remainingMinutes: minutes,
      confidence: 'estimated',
    },
    notes: walk.source === 'routed' ? [] : ['approximateWalkingGeometry'],
  };
}

export type TransferFilter = 'any' | 'direct' | 'oneTransfer';
export interface JourneyFilters {
  minibusOnly?: boolean;
  railOnly?: boolean;
  transfers?: TransferFilter;
}

// A tiny feeder is usually unnecessary if walking saves time and adds
// at most ~3 minutes on foot. Keep the vehicle for the less-walking view,
// when explicitly filtered, and whenever there is no verified footpath.
function replaceableHop(option: IndexedJourneyOption, alternatives: IndexedJourneyOption[]) {
  const rides = option.itinerary.legs.filter((l) => l.kind === 'ride');
  if (!rides.length) return false;
  return alternatives.some((other) => {
    if (other.totalMinutes >= option.totalMinutes || other.walkingMeters > option.walkingMeters + 210)
      return false;
    if (other.walkOnly) return other.walkingSource === 'routed' && rides.every((r) => r.minutes < 3);
    if (other.itinerary.transfers !== option.itinerary.transfers - 1) return false;
    const shorter = other.itinerary.legs.filter((l) => l.kind === 'ride');
    const same = (offset: number) =>
      shorter.every((a, i) => {
        const b = rides[i + offset];
        return (
          a.provider === b.provider &&
          a.route === b.route &&
          a.bound === b.bound &&
          a.routeVariant === b.routeVariant &&
          a.fromHubId === b.fromHubId &&
          a.toHubId === b.toHubId
        );
      });
    return (
      (rides.at(-1)!.minutes < 3 && other.egress?.source === 'routed' && same(0)) ||
      (rides[0].minutes < 3 && other.access?.source === 'routed' && same(1))
    );
  });
}

// Apply explicit filters before dominance so a request for a minibus still
// reveals it when a train wins the overall time and walking comparison.
export function visibleJourneys(
  rows: IndexedJourneyOption[],
  policy: JourneyPolicy,
  filters: JourneyFilters = {}
) {
  const pool = rows.filter(
    (o) =>
      (!filters.minibusOnly || o.itinerary.legs.some((l) => l.kind === 'ride' && l.provider === 'GMB')) &&
      (!filters.railOnly || o.itinerary.legs.some((l) => l.kind === 'ride' && l.provider === 'MTR')) &&
      (filters.transfers !== 'direct' || o.itinerary.isDirect) &&
      (filters.transfers !== 'oneTransfer' || o.itinerary.transfers <= 1)
  );
  const ranked = applyJourneyPolicy(pool, policy);
  const comparable = policy === 'lessWalking' ? ranked : ranked.filter((o) => !replaceableHop(o, ranked));
  return comparable.filter(
    (b, i) =>
      b.walkOnly ||
      !comparable.some((a, j) => {
        if (i === j || (a.walkOnly && a.walkingSource !== 'routed')) return false;
        const t = a.totalMinutes - b.totalMinutes;
        const w = a.walkingMeters - b.walkingMeters;
        const c = a.itinerary.transfers - b.itinerary.transfers;
        return t <= 0 && w <= 0 && c <= 0 && (t < 0 || w < 0 || c < 0);
      })
  );
}
