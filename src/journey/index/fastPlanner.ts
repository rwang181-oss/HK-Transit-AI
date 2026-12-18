import { expectedWait, matchesLines, rideLeg, rideServiceSequence, runsNear } from './itinerary';
import { priceJourney } from './timing';
import { stationLinks } from './pedestrian';
import type { JourneyPolicy } from '@/src/journey/model/types';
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
  transferMeters?: number;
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
  stats: FastPlannerStats,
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
    if (selectedIds.has(item.hub.id) || !item.hub.members.some((member) => member.provider === 'MTR'))
      continue;
    const replace = selected
      .map((value) => value.hub.members.some((member) => member.provider === 'MTR'))
      .lastIndexOf(false);
    if (replace >= 0) selected[replace] = item;
  }
  return selected.sort(
    (a, b) =>
      Number(b.hub.members.some((m) => m.provider === 'MTR')) -
        Number(a.hub.members.some((m) => m.provider === 'MTR')) || a.straightMeters - b.straightMeters,
  );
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
  afterSeq: number,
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
  const rough =
    candidate.rideMinutes +
    (candidate.transferMeters || 0) / WALK_METERS_PER_MINUTE +
    candidate.walkToMeters / WALK_METERS_PER_MINUTE +
    candidate.walkFromMeters / WALK_METERS_PER_MINUTE;
  const previousRough = previous
    ? previous.rideMinutes +
      (previous.transferMeters || 0) / WALK_METERS_PER_MINUTE +
      previous.walkToMeters / WALK_METERS_PER_MINUTE +
      previous.walkFromMeters / WALK_METERS_PER_MINUTE
    : Infinity;
  if (!previous || rough < previousRough) output.set(key, candidate);
}

function buildDirectCandidates(
  index: JourneyIndexBundle,
  boardHubs: NearbyHub[],
  destinationByRoute: Map<string, DestinationService[]>,
  output: Map<string, Candidate>,
  nowMs: number,
): void {
  for (const board of boardHubs) {
    for (const service of board.hub.services) {
      const route = index.routes[service.routeKey];
      const boardMs = nowMs + ((board.straightMeters * WALK_ROUTE_FACTOR) / WALK_METERS_PER_MINUTE) * 60_000;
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
  nowMs: number,
): void {
  // A terminus can be a useful interchange even if no other route shares
  // its pole. Find rail feeders in both directions before busy same-stop pairs.
  const nearbyRail = stationLinks(index);
  const connected = new Map<string, IndexedHub[]>();
  for (const [id, hubs] of nearbyRail) {
    const useful = hubs.filter((hub) =>
      hub.services.some((service) => destinationByRoute.has(service.routeKey)),
    );
    if (useful.length) connected.set(id, useful);
  }
  // Cover nearby feeder stops before allocating the remaining work to
  // corridors with many bus services at a single pole.
  const priority = (item: NearbyHub) =>
    item.straightMeters - (item.hub.members.some((m) => m.provider === 'GMB') ? 250 : 0);
  const ordered = [...boardHubs].sort((a, b) => priority(a) - priority(b));
  for (const phase of ['lastMile', 'firstMile', 'sameStop']) {
    const crossing = phase !== 'sameStop';
    const share = phase === 'lastMile' ? 0.25 : phase === 'firstMile' ? 0.65 : 1;
    const budget = Math.ceil(maxTransferExpansions * share);
    outer: for (const board of ordered) {
      const railStart = board.hub.members.some((m) => m.provider === 'MTR');
      if (crossing && (phase === 'lastMile') !== railStart) continue;
      for (const firstService of board.hub.services) {
        if (stats.transferExpansions >= budget) break outer;
        const firstRoute = index.routes[firstService.routeKey];
        const boardMs =
          nowMs + ((board.straightMeters * WALK_ROUTE_FACTOR) / WALK_METERS_PER_MINUTE) * 60_000;
        if (!firstRoute || !runsNear(firstRoute, firstService.seq, boardMs)) continue;
        for (let seq = firstService.seq + 1; seq < firstRoute.hubs.length; seq++) {
          const id = firstRoute.hubs[seq];
          const arriving = index.hubById.get(id);
          if (!arriving || id === board.hub.id) continue;
          const boards = crossing ? connected.get(id) : [arriving];
          if (!boards) continue;
          for (const departing of boards) {
            if (departing.id === board.hub.id) continue;
            for (const second of departing.services) {
              if (stats.transferExpansions >= budget) break outer;
              const dest = findDestinationAfter(destinationByRoute.get(second.routeKey), second.seq);
              if (!dest || [id, departing.id, board.hub.id].includes(dest.hub.id)) continue;
              const next = index.routes[second.routeKey];
              if (
                !next ||
                (next.provider === firstRoute.provider &&
                  next.route.split('~')[0] === firstRoute.route.split('~')[0])
              )
                continue;
              const firstMin = rideMinutes(firstRoute, firstService.seq, seq);
              const secondMin = rideMinutes(next, second.seq, dest.seq);
              if (!Number.isFinite(firstMin + secondMin)) continue;
              const transferTime =
                boardMs + (firstMin + expectedWait(firstRoute, firstService.seq, boardMs, seq)) * 60_000;
              if (!runsNear(next, second.seq, transferTime, dest.seq)) continue;
              stats.transferExpansions++;
              pushCandidate(output, {
                boardHub: board.hub,
                alightHub: dest.hub,
                routeKeys: [firstService.routeKey, second.routeKey],
                rideMinutes: firstMin + secondMin,
                transferMeters:
                  haversineMeters(arriving.lat, arriving.lng, departing.lat, departing.lng) *
                  WALK_ROUTE_FACTOR,
                walkToMeters: board.straightMeters * WALK_ROUTE_FACTOR,
                walkFromMeters: dest.straightMeters * WALK_ROUTE_FACTOR,
                legs: [
                  rideLeg(firstRoute, board.hub, arriving, firstMin, firstService.seq, seq),
                  rideLeg(next, departing, dest.hub, secondMin, second.seq, dest.seq),
                ],
              });
            }
          }
        }
      }
    }
  }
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
  options: FastPlannerOptions = {},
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
  buildOneTransferCandidates(
    index,
    boardHubs,
    destinationByRoute,
    candidates,
    stats,
    maxTransferExpansions,
    nowMs,
  );

  const converted = [...candidates.values()]
    .filter((row) => matchesLines(row.legs, options.via))
    .map((candidate) => priceJourney(index, from, to, candidate.legs, nowMs))
    .filter((option): option is IndexedJourneyOption => !!option);
  options.onStats?.({ ...stats });
  return takeDiverseRanked(applyJourneyPolicy(converted, policy), maxResults);
}
