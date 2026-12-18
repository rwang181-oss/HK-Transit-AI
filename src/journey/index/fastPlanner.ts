import { journeyGeometry, rideLeg, rideServiceSequence, routeStopId, runsNear } from './itinerary';
import type { ProviderId } from '../providers/types';
import type { JourneyMode, JourneyPolicy } from '@/src/journey/model/types';
import { haversineMeters } from '../graph/travelTime';
import { applyJourneyPolicy } from '../planner/routePolicies';
import type {
  FastPlannerOptions,
  FastPlannerStats,
  IndexedHub,
  IndexedJourneyLeg,
  IndexedJourneyOption,
  IndexedRoute,
  JourneyIndexBundle,
  JourneyPoint,
} from './types';

const CELL_DEGREES = 0.01;
const MAX_WALK_METERS = 1_200;
const WALK_ROUTE_FACTOR = 1.35;
const WALK_METERS_PER_MINUTE = 70;
const DEFAULT_MAX_RESULTS = 5;
const DEFAULT_MAX_HUB_CANDIDATES = 28;
const DEFAULT_MAX_TRANSFER_EXPANSIONS = 300;
const TRANSFER_WAIT_MINUTES = 4;
const DEFAULT_WAIT_MINUTES: Record<ProviderId, number> = {
  KMB: 8,
  CTB: 8,
  GMB: 10,
  MTR: 4,
};

interface NearbyHub {
  hub: IndexedHub;
  straightMeters: number;
}

interface DestinationService {
  hub: IndexedHub;
  seq: number;
  straightMeters: number;
}

interface Candidate {
  boardHub: IndexedHub;
  alightHub: IndexedHub;
  legs: IndexedJourneyLeg[];
  routeKeys: string[];
  rideMinutes: number;
  walkToMeters: number;
  walkFromMeters: number;
}

function validCoordinate(value: { lat: number; lng: number }): boolean {
  return Number.isFinite(value.lat) && Number.isFinite(value.lng) && value.lat !== 0 && value.lng !== 0;
}

function cellCoordinates(point: { lat: number; lng: number }): { x: number; y: number } {
  return {
    x: Math.floor(point.lng / CELL_DEGREES),
    y: Math.floor(point.lat / CELL_DEGREES),
  };
}

function nearbyHubs(
  index: JourneyIndexBundle,
  point: JourneyPoint,
  limit: number,
  stats: FastPlannerStats
): NearbyHub[] {
  const { x, y } = cellCoordinates(point);
  const ids = new Set<string>();
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (const hubId of index.cells[`${x + dx}:${y + dy}`] || []) ids.add(hubId);
    }
  }

  const nearby: NearbyHub[] = [];
  for (const hubId of ids) {
    stats.nearbyHubChecks += 1;
    const hub = index.hubById.get(hubId);
    if (!hub || !validCoordinate(hub)) continue;
    const straightMeters = haversineMeters(point.lat, point.lng, hub.lat, hub.lng);
    if (straightMeters <= MAX_WALK_METERS) nearby.push({ hub, straightMeters });
  }
  nearby.sort((a, b) => a.straightMeters - b.straightMeters);

  const selected: NearbyHub[] = [];
  const selectedIds = new Set<string>();
  const coveredRoutes = new Set<string>();
  for (const item of nearby) {
    if (selected.length >= limit) break;
    if (!item.hub.services.some((service) => !coveredRoutes.has(service.routeKey))) continue;
    selected.push(item);
    selectedIds.add(item.hub.id);
    item.hub.services.forEach((service) => coveredRoutes.add(service.routeKey));
  }
  for (const item of nearby) {
    if (selected.length >= limit) break;
    if (selectedIds.has(item.hub.id)) continue;
    selected.push(item);
    selectedIds.add(item.hub.id);
  }
  for (const item of nearby) {
    if (selectedIds.has(item.hub.id) || !item.hub.members.some(member => member.provider === 'MTR')) continue;
    const replace = selected.map(value => value.hub.members.some(member => member.provider === 'MTR')).lastIndexOf(false);
    if (replace >= 0) selected[replace] = item;
  }
  return selected.sort((a,b) => Number(b.hub.members.some(m => m.provider === 'MTR')) -
    Number(a.hub.members.some(m => m.provider === 'MTR')) || a.straightMeters - b.straightMeters);
}

function rideMinutes(route: IndexedRoute, fromSeq: number, toSeq: number): number {
  if (toSeq <= fromSeq) return Infinity;
  const from = Number(route.cumulativeMinutes[fromSeq]);
  const to = Number(route.cumulativeMinutes[toSeq]);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return Infinity;
  return Math.max(1, to - from);
}

function destinationServices(items: NearbyHub[]): Map<string, DestinationService[]> {
  const byRoute = new Map<string, DestinationService[]>();
  for (const item of items) {
    for (const service of item.hub.services) {
      const values = byRoute.get(service.routeKey) || [];
      values.push({ hub: item.hub, seq: service.seq, straightMeters: item.straightMeters });
      byRoute.set(service.routeKey, values);
    }
  }
  for (const values of byRoute.values()) {
    values.sort((a, b) => a.straightMeters - b.straightMeters || a.seq - b.seq);
  }
  return byRoute;
}

function findDestinationAfter(
  values: DestinationService[] | undefined,
  afterSeq: number
): DestinationService | null {
  if (!values) return null;
  let best: DestinationService | null = null;
  for (const value of values) {
    if (value.seq <= afterSeq) continue;
    if (!best || value.straightMeters < best.straightMeters) best = value;
  }
  return best;
}

function candidateSignature(candidate: Candidate): string {
  return `${rideServiceSequence(candidate.legs)}|${candidate.boardHub.id}|${candidate.alightHub.id}`;
}

function pushCandidate(output: Map<string, Candidate>, candidate: Candidate): void {
  const key = candidateSignature(candidate);
  const previous = output.get(key);
  const rough = candidate.rideMinutes + candidate.walkToMeters / WALK_METERS_PER_MINUTE + candidate.walkFromMeters / WALK_METERS_PER_MINUTE;
  const previousRough = previous
    ? previous.rideMinutes + previous.walkToMeters / WALK_METERS_PER_MINUTE + previous.walkFromMeters / WALK_METERS_PER_MINUTE
    : Infinity;
  if (!previous || rough < previousRough) output.set(key, candidate);
}

function buildDirectCandidates(
  index: JourneyIndexBundle,
  boardHubs: NearbyHub[],
  destinationByRoute: Map<string, DestinationService[]>,
  output: Map<string, Candidate>,
  nowMs: number
): void {
  for (const board of boardHubs) {
    for (const service of board.hub.services) {
      const route = index.routes[service.routeKey];
      const boardMs = nowMs + board.straightMeters * WALK_ROUTE_FACTOR / WALK_METERS_PER_MINUTE * 60_000;
      if (!route || !runsNear(route, service.seq, boardMs)) continue;
      const destination = findDestinationAfter(destinationByRoute.get(service.routeKey), service.seq);
      if (!destination || destination.hub.id === board.hub.id) continue;
      const minutes = rideMinutes(route, service.seq, destination.seq);
      if (!Number.isFinite(minutes)) continue;
      pushCandidate(output, {
        boardHub: board.hub,
        alightHub: destination.hub,
        routeKeys: [service.routeKey],
        rideMinutes: minutes,
        walkToMeters: board.straightMeters * WALK_ROUTE_FACTOR,
        walkFromMeters: destination.straightMeters * WALK_ROUTE_FACTOR,
        legs: [rideLeg(route, board.hub, destination.hub, minutes, service.seq, destination.seq)],
      });
    }
  }
}

function buildOneTransferCandidates(
  index: JourneyIndexBundle,
  boardHubs: NearbyHub[],
  destinationByRoute: Map<string, DestinationService[]>,
  output: Map<string, Candidate>,
  stats: FastPlannerStats,
  maxTransferExpansions: number,
  nowMs: number
): void {
  outer: for (const board of boardHubs) {
    for (const firstService of board.hub.services) {
      const firstRoute = index.routes[firstService.routeKey];
      const boardMs = nowMs + board.straightMeters * WALK_ROUTE_FACTOR / WALK_METERS_PER_MINUTE * 60_000;
      if (!firstRoute || !runsNear(firstRoute, firstService.seq, boardMs)) continue;
      for (const transferPoint of index.routeNeighbors[firstService.routeKey] || []) {
        if (transferPoint.seq <= firstService.seq) continue;
        const firstRideMinutes = rideMinutes(firstRoute, firstService.seq, transferPoint.seq);
        if (!Number.isFinite(firstRideMinutes)) continue;
        const transferHub = index.hubById.get(transferPoint.hubId);
        if (!transferHub || transferHub.id === board.hub.id) continue;

        for (const secondService of transferHub.services) {
          if (stats.transferExpansions >= maxTransferExpansions) break outer;
          if (secondService.routeKey === firstService.routeKey) continue;
          const secondRoute = index.routes[secondService.routeKey];
          if (!secondRoute || (firstRoute.provider === secondRoute.provider && firstRoute.route === secondRoute.route)) continue;
          const destination = findDestinationAfter(destinationByRoute.get(secondService.routeKey), secondService.seq);
          if (!destination || destination.hub.id === transferHub.id || destination.hub.id === board.hub.id) continue;
          const transferMs = boardMs + (DEFAULT_WAIT_MINUTES[firstRoute.provider] + firstRideMinutes) * 60_000;
          if (!runsNear(secondRoute, secondService.seq, transferMs)) continue;
          stats.transferExpansions += 1;
          const secondRideMinutes = rideMinutes(secondRoute, secondService.seq, destination.seq);
          if (!Number.isFinite(secondRideMinutes)) continue;

          pushCandidate(output, {
            boardHub: board.hub,
            alightHub: destination.hub,
            routeKeys: [firstService.routeKey, secondService.routeKey],
            rideMinutes: firstRideMinutes + secondRideMinutes,
            walkToMeters: board.straightMeters * WALK_ROUTE_FACTOR,
            walkFromMeters: destination.straightMeters * WALK_ROUTE_FACTOR,
            legs: [
              rideLeg(firstRoute, board.hub, transferHub, firstRideMinutes, firstService.seq, transferPoint.seq),
              rideLeg(secondRoute, transferHub, destination.hub, secondRideMinutes, secondService.seq, destination.seq),
            ],
          });
        }
      }
    }
  }
}

function buildArrivalWindow(totalMinutes: number, nowMs: number) {
  const estimatedArrivalMs = nowMs + totalMinutes * 60_000;
  return {
    estimatedArrivalMs,
    earliestArrivalMs: Math.max(nowMs, estimatedArrivalMs - 2 * 60_000),
    latestArrivalMs: estimatedArrivalMs + 5 * 60_000,
    remainingMinutes: totalMinutes,
    confidence: 'estimated' as const,
  };
}

function estimatedComfort(walkingMinutes: number, rideMinutesValue: number, waitMin: number) {
  return {
    outdoorExposureMinutes: Math.round(walkingMinutes + waitMin),
    indoorTransitMinutes: 0,
    walkingBurden: walkingMinutes <= 8 ? 'low' as const : walkingMinutes <= 18 ? 'medium' as const : 'high' as const,
    weatherPenalty: 0,
    score: 0,
    confidence: 'estimated' as const,
    reasons: ['estimatedComfort'],
  };
}

function candidateToOption(
  index: JourneyIndexBundle,
  candidate: Candidate,
  from: JourneyPoint,
  to: JourneyPoint,
  ordinal: number
): IndexedJourneyOption {
  const firstLeg = candidate.legs[0];
  const transfers = Math.max(0, candidate.legs.filter((leg) => leg.kind === 'ride').length - 1);
  const waitMin = DEFAULT_WAIT_MINUTES[firstLeg.provider];
  const transferWaitMinutes = transfers * TRANSFER_WAIT_MINUTES;
  const walkToStationMeters = Math.round(candidate.walkToMeters);
  const walkFromStationMeters = Math.round(candidate.walkFromMeters);
  const walkToStationMin = walkToStationMeters ? Math.max(1, walkToStationMeters / WALK_METERS_PER_MINUTE) : 0;
  const walkFromStationMin = walkFromStationMeters ? Math.max(1, walkFromStationMeters / WALK_METERS_PER_MINUTE) : 0;
  const walkingMeters = walkToStationMeters + walkFromStationMeters;
  const walkingMinutes = walkToStationMin + walkFromStationMin;
  const rideMinutesValue = candidate.rideMinutes;
  const totalMinutes = Math.round(walkingMinutes + rideMinutesValue + waitMin + transferWaitMinutes);
  const nowMs = Date.now();
  const boardStopId = routeStopId(index.routes[candidate.routeKeys[0]], firstLeg.fromSeq!, candidate.boardHub);
  const geometry = journeyGeometry(index, from, to, candidate.legs);
  const comfortScores = Object.fromEntries(
    (['recommended', 'fastest', 'shade', 'rain', 'indoor'] as JourneyMode[]).map((mode) => [mode, 0])
  ) as Record<JourneyMode, number>;

  return {
    id: `indexed-${candidate.routeKeys.join('-')}-${candidate.boardHub.id}-${candidate.alightHub.id}-${ordinal}`,
    totalMinutes,
    walkingMinutes,
    walkingMeters,
    walkingSource: 'estimated',
    rideMinutes: rideMinutesValue,
    transferMinutes: 0,
    transferWaitMinutes,
    walkToStationMin,
    walkToStationMeters,
    walkFromStationMin,
    walkFromStationMeters,
    waitMin,
    waitStatus: 'estimated',
    catchable: true,
    nextBusMin: walkToStationMin + waitMin,
    departureAtMs: nowMs + (walkToStationMin + waitMin) * 60_000,
    fallbackHeadwayMinutes: waitMin,
    itinerary: {
      totalMinutes: Math.round(rideMinutesValue),
      transfers,
      isDirect: transfers === 0,
      legs: candidate.legs,
    },
    boardStopId,
    boardProvider: firstLeg.provider,
    boardRoute: firstLeg.route,
    boardBound: firstLeg.bound,
    boardRouteVariant: firstLeg.routeVariant,
    boardHub: candidate.boardHub,
    alightHub: candidate.alightHub,
    geometry,
    comfortMetrics: estimatedComfort(walkingMinutes, rideMinutesValue, waitMin),
    comfortScores,
    arrivalWindow: buildArrivalWindow(totalMinutes, nowMs),
    notes: ['approximateWalkingGeometry', 'estimatedComfort', 'estimatedWait'],
  };
}

function serviceSequence(option: IndexedJourneyOption): string {
  return rideServiceSequence(option.itinerary.legs);
}

function takeDiverseRanked(ranked: IndexedJourneyOption[], limit: number): IndexedJourneyOption[] {
  const selected: IndexedJourneyOption[] = [];
  const selectedIds = new Set<string>();
  const coveredSequences = new Set<string>();

  for (const option of ranked) {
    if (selected.length >= limit) break;
    const sequence = serviceSequence(option);
    if (coveredSequences.has(sequence)) continue;
    selected.push(option);
    selectedIds.add(option.id);
    coveredSequences.add(sequence);
  }

  for (const option of ranked) {
    if (selected.length >= limit) break;
    if (selectedIds.has(option.id)) continue;
    selected.push(option);
    selectedIds.add(option.id);
  }
  return selected;
}

export function planFastJourney(
  index: JourneyIndexBundle,
  from: JourneyPoint,
  to: JourneyPoint,
  policy: JourneyPolicy,
  options: FastPlannerOptions = {}
): IndexedJourneyOption[] {
  if (!validCoordinate(from) || !validCoordinate(to)) return [];
  const maxResults = Math.max(1, options.maxResults ?? DEFAULT_MAX_RESULTS);
  const maxHubCandidates = Math.max(1, options.maxHubCandidates ?? DEFAULT_MAX_HUB_CANDIDATES);
  const maxTransferExpansions = Math.max(0, options.maxTransferExpansions ?? DEFAULT_MAX_TRANSFER_EXPANSIONS);
  const stats: FastPlannerStats = { nearbyHubChecks: 0, transferExpansions: 0 };

  const boardHubs = nearbyHubs(index, from, maxHubCandidates, stats);
  const alightHubs = nearbyHubs(index, to, maxHubCandidates, stats);
  const destinationByRoute = destinationServices(alightHubs);
  const candidates = new Map<string, Candidate>();

  const nowMs = options.nowMs ?? Date.now();
  buildDirectCandidates(index, boardHubs, destinationByRoute, candidates, nowMs);
  buildOneTransferCandidates(index, boardHubs, destinationByRoute, candidates, stats, maxTransferExpansions, nowMs);

  const converted = [...candidates.values()].map((candidate, candidateIndex) =>
    candidateToOption(index, candidate, from, to, candidateIndex)
  );
  options.onStats?.({ ...stats });
  return takeDiverseRanked(applyJourneyPolicy(converted, policy), maxResults);
}
