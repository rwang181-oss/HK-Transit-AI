import { expectedWait, matchesLines, rideLeg, runsNear } from './itinerary';
import { priceJourney, interchangeWalk, serviceFor } from './timing';
import { planFastJourney } from './fastPlanner';
import { connectingJourneys } from './connections';
import { routeWalk, endpointWalk } from './pedestrian';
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
  JourneyWalk,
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
const MAX_CANDIDATES = 18;
const MAX_LIVE_REQUESTS = 8;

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
  via?: string[];
  now?: () => number;
  scheduled?: boolean;
  routeWalking: (from: JourneyPoint, to: JourneyPoint, atMs?: number) => Promise<RefinementWalkingRoute>;
  fetchDeparture: (
    provider: ProviderId,
    route: string,
    bound: 'O' | 'I',
    stopId: string,
    walkMinutes: number,
    variant?: string,
    stopSeq?: number,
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

function nearby(index: JourneyIndexBundle, point: JourneyPoint, limit = MAX_NEARBY_HUBS): NearbyHub[] {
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
    .filter((item, i) => i < limit || item.hub.members.some((member) => member.provider === 'MTR'));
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

function destinationAfter(values: DestinationService[] | undefined, seq: number): DestinationService | null {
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

function lines(option: IndexedJourneyOption) {
  return option.itinerary.legs
    .filter((l) => l.kind === 'ride')
    .map((l) => l.provider + ':' + l.route.split('~')[0]);
}

// Keep competitive alternatives across transport modes before filling the
// remaining slots. Distinct poles and timetable variants of the same public
// service are compared again after the real walks have been routed.
function shortlist(initial: IndexedJourneyOption[], options: IndexedJourneyOption[], policy: JourneyPolicy) {
  const ranked = applyJourneyPolicy(options, policy).filter((o) => {
    const route = lines(o);
    return new Set(route).size === route.length;
  });
  const best = Math.min(...ranked.map((o) => o.totalMinutes));
  const candidates: IndexedJourneyOption[] = [];
  const sequences = new Set<string>();
  function add(row: IndexedJourneyOption) {
    const key = lines(row).join('>');
    if (!sequences.has(key) && candidates.length < MAX_CANDIDATES) {
      sequences.add(key);
      candidates.push(row);
    }
  }
  for (const row of initial) add(row);
  const two = ranked.find((o) => o.itinerary.transfers === 2 && o.totalMinutes <= best + 22);
  if (two) add(two);
  // A low-walking interchange is often the better choice even when
  // another pair of minibuses has a slightly earlier arrival.
  const feasible = ranked.filter((o) => o.totalMinutes <= best + 20);
  const minimal = feasible
    .filter(
      (o) =>
        o.itinerary.transfers === 1 &&
        o.itinerary.legs.filter((l) => l.kind === 'ride').every((l) => l.provider === 'GMB'),
    )
    .sort((a, b) => a.walkingMeters - b.walkingMeters);
  if (minimal[0]) add(minimal[0]);
  const directMinibuses = new Set<string>();
  for (const row of ranked) {
    if (row.itinerary.isDirect && row.boardProvider === 'GMB' && row.totalMinutes <= best + 30) {
      add(row);
      directMinibuses.add(lines(row)[0]);
      if (directMinibuses.size === 8) break;
    }
  }
  const groups = new Set<string>();
  for (const row of ranked) {
    if (row.totalMinutes > best + 28) continue;
    const group = row.itinerary.legs
      .filter((l) => l.kind === 'ride')
      .map((l) => l.provider)
      .join('>');
    if (groups.has(group)) continue;
    groups.add(group);
    if (!row.itinerary.transfers || group.includes('GMB') || group.split('>').every((p) => p === 'MTR'))
      add(row);
  }
  for (const row of ranked.filter((o) => o.itinerary.isDirect).slice(0, 6)) add(row);
  const feeders = feasible.filter(
    (o) =>
      o.itinerary.transfers === 1 &&
      o.itinerary.legs.some((l) => l.provider === 'GMB') &&
      o.itinerary.legs.some((l) => l.kind === 'ride' && l.provider === 'MTR'),
  );
  for (const row of feeders.slice(0, 4)) add(row);
  const trainEntries = new Set<string>();
  for (const row of feasible) {
    const rides = row.itinerary.legs.filter((l) => l.kind === 'ride');
    if (
      rides.length !== 3 ||
      rides[0].provider !== 'GMB' ||
      rides[1].provider !== 'MTR' ||
      rides[2].provider !== 'MTR'
    )
      continue;
    if (!trainEntries.has(rides[1].fromHubId)) {
      trainEntries.add(rides[1].fromHubId);
      add(row);
    }
    if (trainEntries.size === 3) break;
  }
  const boarding = new Set(candidates.map((o) => lines(o)[0]));
  for (const row of ranked) {
    const first = lines(row)[0];
    if (boarding.has(first)) continue;
    boarding.add(first);
    add(row);
  }
  for (const row of ranked) add(row);
  return candidates;
}

async function discoverIndexedCandidates(
  index: JourneyIndexBundle,
  from: JourneyPoint,
  to: JourneyPoint,
  yieldToBrowser: () => Promise<void>,
  nowMs: number,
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
            nowMs,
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
            nowMs + access * 60_000,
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
  nowMs: number,
): Promise<IndexedJourneyOption | null> {
  const rides = option.itinerary.legs.filter((l) => l.kind === 'ride');
  const previousRides = rides.slice();
  const afterRide = (i: number) => {
    let elapsed = option.walkToStationMin;
    for (const leg of option.itinerary.legs) {
      elapsed += (leg.waitMinutes || 0) + leg.minutes;
      if (leg === previousRides[i]) break;
    }
    return nowMs + elapsed * 60_000;
  };
  let [access, egress, ...transfers] = await Promise.all([
    endpointWalk(index, from, option.boardHub, false, deps.routeWalking, nowMs),
    endpointWalk(index, to, option.alightHub, true, deps.routeWalking, afterRide(rides.length - 1)),
    ...rides.slice(1).map((ride, i) => {
      const previous = rides[i];
      if (previous.toHubId === ride.fromHubId) return interchangeWalk(index, previous, ride);
      return routeWalk(
        index.hubById.get(previous.toHubId)!,
        index.hubById.get(ride.fromHubId)!,
        deps.routeWalking,
        afterRide(i),
      );
    }),
  ]);
  if (deps.isActive?.() === false) return option;
  if (
    transfers.some(
      (walk, i) => walk.meters > 450 && rides[i].provider !== 'MTR' && rides[i + 1].provider !== 'MTR',
    )
  )
    return null;
  // When a hill, fence or flyover separates the closest pole, compare
  // real walks to other stops on this service before requesting its ETA.
  async function improve(alighting: boolean, walk: JourneyWalk) {
    const i = alighting ? rides.length - 1 : 0;
    const ride = rides[i],
      route = serviceFor(index, ride);
    const point = alighting ? to : from;
    const seq = alighting ? ride.toSeq! : ride.fromSeq!;
    const gap = (hub: IndexedHub) => haversineMeters(hub.lat, hub.lng, point.lat, point.lng);
    if (
      route.provider === 'MTR' ||
      walk.meters < 270 ||
      walk.meters < gap(index.hubById.get(route.hubs[seq])!) * 1.6 + 65
    )
      return walk;
    const nearby = route.hubs
      .map((id, pos) => ({ hub: index.hubById.get(id)!, pos }))
      .filter(
        ({ hub, pos }) =>
          hub &&
          pos !== seq &&
          (alighting ? pos > ride.fromSeq! : pos < ride.toSeq!) &&
          gap(hub) < Math.min(800, walk.meters * 0.85),
      )
      .sort((a, b) => gap(a.hub) - gap(b.hub));
    let chosen = ride;
    for (const { hub, pos } of nearby.slice(0, 2)) {
      const start = alighting ? ride.fromSeq! : pos,
        end = alighting ? pos : ride.toSeq!;
      const minutes = routeMinutes(route, start, end);
      if (minutes > chosen.minutes + walk.minutes) continue;
      const proposal = await endpointWalk(
        index,
        point,
        hub,
        alighting,
        deps.routeWalking,
        alighting ? afterRide(i) : nowMs,
      );
      const boarding = alighting ? afterRide(i) - ride.minutes * 60000 : nowMs + proposal.minutes * 60000;
      if (
        proposal.source !== 'routed' ||
        !runsNear(route, start, boarding, end) ||
        proposal.minutes >= walk.minutes ||
        minutes + proposal.minutes >= chosen.minutes + walk.minutes
      )
        continue;
      chosen = rideLeg(
        route,
        index.hubById.get(route.hubs[start])!,
        index.hubById.get(route.hubs[end])!,
        minutes,
        start,
        end,
      );
      walk = proposal;
    }
    rides[i] = chosen;
    return walk;
  }
  access = await improve(false, access);
  egress = await improve(true, egress);
  if (rides.some((r, i) => r !== previousRides[i])) {
    const changed = priceJourney(index, from, to, rides, nowMs, { access, egress, transfers });
    if (!changed) return null;
    option = changed;
  }
  let departure: RefinementDepartureEstimate | undefined;
  try {
    const first = rides[0];
    if (!deps.scheduled && first.provider !== 'LRT' && first.provider !== 'PTRAM')
      departure = await deps.fetchDeparture(
        first.provider,
        first.route,
        first.bound,
        option.boardStopId,
        access.minutes,
        first.routeVariant,
        first.provider === 'GMB' && first.fromSeq != null ? first.fromSeq + 1 : undefined,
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
  deps: RefineJourneyDependencies,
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
  if (deps.isActive?.() === false) return [];
  const nearbyTransfers = planFastJourney(index, from, to, policy, {
    nowMs,
    via: deps.via,
    maxResults: 100,
    maxHubCandidates: Infinity,
    maxTransferExpansions: 1200,
  });
  await yieldToBrowser();
  const connections = connectingJourneys(
    index,
    from,
    to,
    nearby(index, from, Infinity),
    nearby(index, to, Infinity),
    nowMs,
    deps.via,
  );
  const candidates = shortlist(
    initial,
    [...initial, ...nearbyTransfers, ...discovered, ...connections].filter((o) =>
      matchesLines(o.itinerary.legs, deps.via),
    ),
    policy,
  );
  const enriched = await mapWithConcurrency(candidates, ENRICH_CONCURRENCY, async (option, i) => {
    if (deps.isActive?.() === false) return option;
    const result = await refineOne(
      index,
      option,
      from,
      to,
      i < MAX_LIVE_REQUESTS ? deps : { ...deps, scheduled: true },
      nowMs,
    );
    if (result && deps.isActive?.() !== false) deps.onUpdate?.(result);
    return result;
  });
  const priced = enriched.filter((o): o is IndexedJourneyOption => o !== null);
  return applyJourneyPolicy(priced, policy);
}
