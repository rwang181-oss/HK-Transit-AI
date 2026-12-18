import { expectedWait, rideLeg, rideServiceSequence, runsNear } from './itinerary';
import { priceJourney, interchangeWalk } from './timing';
import { planFastJourney } from './fastPlanner';
import { routeWalk } from './pedestrian';
import type { ProviderId } from '../providers/types';
import type { JourneyPolicy } from '@/src/journey/model/types';
import { haversineMeters } from '../graph/travelTime';
import { applyJourneyPolicy } from '../planner/routePolicies';
import { mapWithConcurrency } from '../../utils/asyncPool';
import type {
  IndexedHub,
  IndexedJourneyLeg,
  IndexedJourneyOption,
  IndexedRoute,
  JourneyIndexBundle,
  JourneyPoint,
} from './types';

const CELL_DEGREES = 0.01;
const MAX_WALK_METERS = 1_200;
const MAX_NEARBY_HUBS = 20;
const MAX_ROUTE_EXPANSIONS = 1_000;
const YIELD_EVERY = 100;
const WALK_FACTOR = 1.35;
const WALK_METERS_PER_MINUTE = 70;
const TRANSFER_WAIT_MINUTES = 4;
const ENRICH_CONCURRENCY = 4;
const POOL_LIMITS = { direct: 8, one: 8, two: 4 };

export interface RefinementWalkingRoute {
  meters: number;
  minutes: number;
  source: 'routed' | 'estimated';
  geometry?: Array<{ lat: number; lng: number }>;
}

export interface RefinementDepartureEstimate {
  minutes: number;
  departureAtMs: number;
  status: 'live' | 'estimated' | 'unavailable';
  catchable: boolean;
}

export interface RefineJourneyDependencies {
  now?: () => number;
  scheduled?: boolean;
  routeWalking: (from: JourneyPoint, to: JourneyPoint) => Promise<RefinementWalkingRoute>;
  fetchDeparture: (
    provider: ProviderId,
    route: string,
    bound: 'O' | 'I',
    stopId: string,
    walkMinutes: number,
    variant?: string,
    stopSeq?: number
  ) => Promise<RefinementDepartureEstimate>;
  yieldToBrowser?: () => Promise<void>;
  onUpdate?: (option: IndexedJourneyOption) => void;
  isActive?: () => boolean;
}

interface NearbyHub {
  hub: IndexedHub;
  straightMeters: number;
}

interface DestinationService {
  hub: IndexedHub;
  seq: number;
  straightMeters: number;
}

interface RouteState {
  routeKey: string;
  currentSeq: number;
  boardHub: IndexedHub;
  walkToMeters: number;
  routeKeys: string[];
  legs: IndexedJourneyLeg[];
  rideMinutes: number;
}

function validCoordinates(value: { lat: number; lng: number }): boolean {
  return Number.isFinite(value.lat) && Number.isFinite(value.lng) && value.lat !== 0 && value.lng !== 0;
}

function nearby(index: JourneyIndexBundle, point: JourneyPoint): NearbyHub[] {
  const gx = Math.floor(point.lng / CELL_DEGREES);
  const gy = Math.floor(point.lat / CELL_DEGREES);
  const ids = new Set<string>();
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (const id of index.cells[`${gx + dx}:${gy + dy}`] || []) ids.add(id);
    }
  }
  return [...ids]
    .map((id) => index.hubById.get(id))
    .filter((hub): hub is IndexedHub => Boolean(hub && validCoordinates(hub)))
    .map((hub) => ({
      hub,
      straightMeters: haversineMeters(point.lat, point.lng, hub.lat, hub.lng),
    }))
    .filter((item) => item.straightMeters <= MAX_WALK_METERS)
    .sort((a, b) => a.straightMeters - b.straightMeters)
    .filter(
      (item, i) => i < MAX_NEARBY_HUBS || item.hub.members.some((member) => member.provider === 'MTR')
    );
}

function destinationServices(items: NearbyHub[]): Map<string, DestinationService[]> {
  const output = new Map<string, DestinationService[]>();
  for (const item of items) {
    for (const service of item.hub.services) {
      const list = output.get(service.routeKey) || [];
      list.push({ hub: item.hub, seq: service.seq, straightMeters: item.straightMeters });
      output.set(service.routeKey, list);
    }
  }
  for (const list of output.values())
    list.sort((a, b) => a.straightMeters - b.straightMeters || a.seq - b.seq);
  return output;
}

function destinationAfter(
  values: DestinationService[] | undefined,
  seq: number
): DestinationService | null {
  if (!values) return null;
  let best: DestinationService | null = null;
  for (const value of values) {
    if (value.seq <= seq) continue;
    if (!best || value.straightMeters < best.straightMeters) best = value;
  }
  return best;
}

function routeMinutes(route: IndexedRoute, fromSeq: number, toSeq: number): number {
  if (toSeq <= fromSeq) return Infinity;
  const from = Number(route.cumulativeMinutes[fromSeq]);
  const to = Number(route.cumulativeMinutes[toSeq]);
  return Number.isFinite(from) && Number.isFinite(to) && to >= from ? Math.max(1, to - from) : Infinity;
}

function serviceSignature(option: IndexedJourneyOption): string {
  return rideServiceSequence(option.itinerary.legs);
}

function optionSignature(option: IndexedJourneyOption): string {
  return `${serviceSignature(option)}|${option.boardHub.id}|${option.alightHub.id}`;
}

function retainPools(options: IndexedJourneyOption[]): IndexedJourneyOption[] {
  const best = new Map<string, IndexedJourneyOption>();
  for (const option of options) {
    if (option.itinerary.transfers > 2) continue;
    const signature = optionSignature(option);
    const previous = best.get(signature);
    if (!previous || option.totalMinutes < previous.totalMinutes) best.set(signature, option);
  }
  const values = [...best.values()].sort((a, b) => a.totalMinutes - b.totalMinutes);
  const take = (transfers: number, limit: number) => {
    const selected: IndexedJourneyOption[] = [];
    const sequences = new Set<string>();
    for (const option of values) {
      if (selected.length >= limit) break;
      if (option.itinerary.transfers !== transfers) continue;
      const sequence = serviceSignature(option);
      if (sequences.has(sequence)) continue;
      selected.push(option);
      sequences.add(sequence);
    }
    for (const option of values) {
      if (selected.length >= limit) break;
      if (option.itinerary.transfers !== transfers || selected.includes(option)) continue;
      selected.push(option);
    }
    return selected;
  };
  return [...take(0, POOL_LIMITS.direct), ...take(1, POOL_LIMITS.one), ...take(2, POOL_LIMITS.two)];
}

async function discoverIndexedCandidates(
  index: JourneyIndexBundle,
  from: JourneyPoint,
  to: JourneyPoint,
  yieldToBrowser: () => Promise<void>,
  nowMs: number
): Promise<IndexedJourneyOption[]> {
  const boardHubs = nearby(index, from);
  const destinations = destinationServices(nearby(index, to));
  const queue: RouteState[] = [];
  const railQueue: RouteState[] = [];
  const enqueue = (state: RouteState) => {
    // Finish rail interchanges before a busy roadside hub consumes the search budget.
    (index.routes[state.routeKey].provider === 'MTR' ? railQueue : queue).push(state);
  };
  for (const board of boardHubs) {
    for (const service of board.hub.services) {
      const route = index.routes[service.routeKey];
      const boarding = nowMs + ((board.straightMeters * WALK_FACTOR) / WALK_METERS_PER_MINUTE) * 60_000;
      if (!route || !runsNear(route, service.seq, boarding)) continue;
      enqueue({
        routeKey: service.routeKey,
        currentSeq: service.seq,
        boardHub: board.hub,
        walkToMeters: board.straightMeters,
        routeKeys: [service.routeKey],
        legs: [],
        rideMinutes: 0,
      });
    }
  }

  const output: IndexedJourneyOption[] = [];
  const visited = new Set<string>();
  let expansions = 0;

  // The limit bounds new states, not processing of the ones already queued.
  let railCursor = 0;
  let cursor = 0;
  while (railCursor < railQueue.length || cursor < queue.length) {
    const state = railQueue[railCursor] ? railQueue[railCursor++] : queue[cursor++];
    const stateKey = `${state.boardHub.id}|${state.routeKeys.join('>')}|${state.currentSeq}`;
    if (visited.has(stateKey)) continue;
    visited.add(stateKey);
    const route = index.routes[state.routeKey];
    if (!route) continue;

    const destination = destinationAfter(destinations.get(state.routeKey), state.currentSeq);
    if (
      destination &&
      destination.hub.id !== state.boardHub.id &&
      destination.hub.id !== route.hubs[state.currentSeq]
    ) {
      const minutes = routeMinutes(route, state.currentSeq, destination.seq);
      if (Number.isFinite(minutes)) {
        const fromHub = index.hubById.get(route.hubs[state.currentSeq]);
        if (fromHub) {
          const trip = priceJourney(
            index,
            from,
            to,
            [
              ...state.legs,
              rideLeg(route, fromHub, destination.hub, minutes, state.currentSeq, destination.seq),
            ],
            nowMs
          );
          if (trip) output.push(trip);
        }
      }
    }

    if (state.routeKeys.length >= 3 || expansions >= MAX_ROUTE_EXPANSIONS) continue;

    for (const point of index.routeNeighbors[state.routeKey] || []) {
      if (point.seq <= state.currentSeq) continue;
      const segmentMinutes = routeMinutes(route, state.currentSeq, point.seq);
      if (!Number.isFinite(segmentMinutes)) continue;
      const transferHub = index.hubById.get(point.hubId);
      const fromHub = index.hubById.get(route.hubs[state.currentSeq]);
      if (!transferHub || !fromHub || fromHub.id === transferHub.id || transferHub.id === state.boardHub.id)
        continue;

      for (const nextService of transferHub.services) {
        if (expansions >= MAX_ROUTE_EXPANSIONS) break;
        expansions += 1;
        if (expansions % YIELD_EVERY === 0) await yieldToBrowser();
        if (nextService.routeKey === state.routeKey || state.routeKeys.includes(nextService.routeKey))
          continue;
        const nextRoute = index.routes[nextService.routeKey];
        if (!nextRoute || nextService.seq >= nextRoute.hubs.length - 1) continue;
        if (route.provider === nextRoute.provider && route.route === nextRoute.route) continue;
        if (state.routeKeys.length === 2 && !destinations.has(nextService.routeKey)) continue;
        const access = (state.walkToMeters * WALK_FACTOR) / WALK_METERS_PER_MINUTE;
        const elapsed =
          access +
          expectedWait(
            index.routes[state.routeKeys[0]],
            state.legs[0]?.fromSeq ?? state.currentSeq,
            nowMs + access * 60_000
          ) +
          state.rideMinutes +
          segmentMinutes +
          state.legs.length * TRANSFER_WAIT_MINUTES;
        if (!runsNear(nextRoute, nextService.seq, nowMs + elapsed * 60_000)) continue;
        enqueue({
          routeKey: nextService.routeKey,
          currentSeq: nextService.seq,
          boardHub: state.boardHub,
          walkToMeters: state.walkToMeters,
          routeKeys: [...state.routeKeys, nextService.routeKey],
          legs: [
            ...state.legs,
            rideLeg(route, fromHub, transferHub, segmentMinutes, state.currentSeq, point.seq),
          ],
          rideMinutes: state.rideMinutes + segmentMinutes,
        });
      }
      if (expansions >= MAX_ROUTE_EXPANSIONS) break;
    }
  }
  return output;
}

async function refineOne(
  index: JourneyIndexBundle,
  option: IndexedJourneyOption,
  from: JourneyPoint,
  to: JourneyPoint,
  deps: RefineJourneyDependencies,
  nowMs: number
): Promise<IndexedJourneyOption | null> {
  const rides = option.itinerary.legs.filter((l) => l.kind === 'ride');
  const [access, egress, ...transfers] = await Promise.all([
    routeWalk(from, option.boardHub, deps.routeWalking),
    routeWalk(option.alightHub, to, deps.routeWalking),
    ...rides.slice(1).map((ride, i) => {
      const previous = rides[i];
      if (previous.toHubId === ride.fromHubId) return interchangeWalk(index, previous, ride);
      return routeWalk(
        index.hubById.get(previous.toHubId)!,
        index.hubById.get(ride.fromHubId)!,
        deps.routeWalking
      );
    }),
  ]);
  if (deps.isActive?.() === false) return option;
  let departure: RefinementDepartureEstimate | undefined;
  try {
    const first = rides[0];
    if (!deps.scheduled) departure = await deps.fetchDeparture(
      first.provider,
      first.route,
      first.bound,
      option.boardStopId,
      access.minutes,
      first.routeVariant,
      first.provider === 'GMB' && first.fromSeq != null ? first.fromSeq + 1 : undefined
    );
  } catch {
    // The timetable still works without live arrivals.
  }
  return priceJourney(index, from, to, rides, nowMs, { access, egress, transfers, departure });
}

export async function refineJourneyOptions(
  index: JourneyIndexBundle,
  initial: IndexedJourneyOption[],
  from: JourneyPoint,
  to: JourneyPoint,
  policy: JourneyPolicy,
  deps: RefineJourneyDependencies
): Promise<IndexedJourneyOption[]> {
  if (deps.isActive?.() === false) return [];
  const yieldToBrowser =
    deps.yieldToBrowser || (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  const nowMs =
    deps.now?.() ??
    (initial.length
      ? initial[0].arrivalWindow.estimatedArrivalMs - initial[0].totalMinutes * 60_000
      : Date.now());
  const discovered = await discoverIndexedCandidates(index, from, to, yieldToBrowser, nowMs);
  // Revisit the larger feeder pool after first paint. Give distinct services a
  // turn before checking different boarding stops on the same service.
  const nearbyTransfers = planFastJourney(index, from, to, policy, {
    nowMs,
    maxResults: 12,
    maxTransferExpansions: 1000,
  });
  const retained = retainPools([...initial, ...nearbyTransfers, ...discovered]);
  const visible = new Set(initial.map(optionSignature));
  const alternatives = applyJourneyPolicy(
    retained.filter((row) => !visible.has(optionSignature(row))),
    policy
  );
  const sequences = new Set(initial.map(serviceSignature));
  const candidates = [...initial];
  // Include a competitive minibus connection when several near-identical
  // bus services otherwise occupy all visible positions.
  const before = Math.min(...[...initial, ...alternatives].map((o) => o.totalMinutes));
  const minibus = alternatives.find(
    (o) =>
      o.totalMinutes <= before + 12 &&
      o.itinerary.legs.some((leg) => leg.provider === 'GMB') &&
      !sequences.has(serviceSignature(o))
  );
  if (minibus && !initial.some((o) => o.itinerary.legs.some((l) => l.provider === 'GMB'))) {
    candidates.push(minibus);
    sequences.add(serviceSignature(minibus));
  }
  const otherBoardings: IndexedJourneyOption[] = [];
  const lines = new Set(candidates.map((o) => o.boardProvider + ':' + o.boardRoute));
  for (const row of alternatives) {
    const key = serviceSignature(row);
    if (!sequences.has(key)) {
      const line = row.boardProvider + ':' + row.boardRoute;
      if (lines.has(line)) otherBoardings.push(row);
      else candidates.push(row);
      lines.add(line);
      sequences.add(key);
    }
  }
  candidates.push(...otherBoardings);
  // Reserve one position for a competitive two-change service before the
  // request limit is exhausted by similar one-change options.
  const extra = candidates.findIndex(o=>o.itinerary.transfers===2 && o.totalMinutes<=before+12);
  if (extra >= 8) candidates.splice(7,0,...candidates.splice(extra,1));
  const enriched = await mapWithConcurrency(candidates.slice(0, 8), ENRICH_CONCURRENCY, async (option) => {
    if (deps.isActive?.() === false) return option;
    const result = await refineOne(index, option, from, to, deps, nowMs);
    if (result && deps.isActive?.() !== false) deps.onUpdate?.(result);
    return result;
  });
  const priced = enriched.filter((o): o is IndexedJourneyOption => o !== null);
  return applyJourneyPolicy(priced, policy);
}
