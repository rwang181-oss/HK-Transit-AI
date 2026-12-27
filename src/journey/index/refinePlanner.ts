import { expectedWait, matchesLines, rideLeg, routeStopId, runsNear, servicePeriod } from './itinerary';
import { estimateRunningTime } from './runningTime';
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
const MAX_CANDIDATES = 24;
const MAX_LIVE_REQUESTS = 8;

export interface RefinementWalkingRoute {
  meters: number;
  minutes: number;
  source: 'routed' | 'estimated';
  startGapMeters?: number;
  endGapMeters?: number;
  buildingMeters?: number;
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
    alightStopId?: string,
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
  // An existing through train serves both platforms. Do not spend a live
  // lookup or a shortlist slot changing to a slower parallel train. Retain
  // genuine express connections and journeys beginning at a different hub.
  const directRail = new Map<string, number>();
  const endpoints = (row: IndexedJourneyOption) => row.boardHub.id + '>' + row.alightHub.id;
  for (const row of options) {
    if (!row.itinerary.isDirect || row.boardProvider !== 'MTR') continue;
    const key = endpoints(row);
    directRail.set(key, Math.min(row.totalMinutes, directRail.get(key) ?? Infinity));
  }
  const redundant = (row: IndexedJourneyOption) =>
    row.itinerary.transfers > 0 && row.itinerary.legs.every(leg => leg.provider === 'MTR') &&
    (directRail.get(endpoints(row)) ?? Infinity) <= row.totalMinutes;
  const ranked = applyJourneyPolicy(options, policy).filter((o) => {
    if (redundant(o)) return false;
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
  for (const row of initial) if (!redundant(row)) add(row);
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
  // Rank the best approach to each station separately. Many routes can
  // converge at one station and would otherwise crowd out a nearer feeder.
  const byEntry = new Map<string, IndexedJourneyOption>();
  const viaLine = new Map<string, IndexedJourneyOption[]>();
  const feederTerminals = new Map<string, IndexedJourneyOption>();
  const atPole = new Map<string, IndexedJourneyOption[]>();
  const feederCost = (o: IndexedJourneyOption) => o.totalMinutes + o.walkingMeters / 50;
  for (const row of ranked) {
    if (row.boardProvider !== 'GMB' || !row.itinerary.transfers || row.totalMinutes > best + 30) continue;
    const rides = row.itinerary.legs.filter((l) => l.kind === 'ride');
    const [a, b] = rides;
    if (rides.length === 2 && b.provider === 'MTR') {
      const approaches = viaLine.get(b.route) || [];
      if (
        !approaches.length ||
        (approaches.length === 1 &&
          row.boardHub === approaches[0].boardHub &&
          lines(approaches[0])[0] !== lines(row)[0] &&
          row.totalMinutes <= approaches[0].totalMinutes + 10)
      )
        approaches.push(row);
      viaLine.set(b.route, approaches);
    }
    if (
      rides.length === 2 &&
      b.provider === 'GMB' &&
      b.fromSeq === 0 &&
      a.toSeq! - a.fromSeq! >= 2 &&
      b.toSeq! >= 2 &&
      !feederTerminals.has(row.boardHub.id)
    )
      feederTerminals.set(row.boardHub.id, row);
    if (rides.length === 3 && b.provider === 'MTR' && rides[2].provider === 'MTR') {
      const prev = byEntry.get(b.fromHubId);
      if (!prev || feederCost(row) < feederCost(prev)) byEntry.set(b.fromHubId, row);
    }
    // Also retain distinct onward buses serving the same short interchange.
    // Their waits and the walk from their alighting stops can differ greatly.
    if (
      rides.length !== 2 ||
      (b.provider !== 'KMB' && b.provider !== 'CTB') ||
      a.toSeq! - a.fromSeq! < 2 ||
      b.toSeq! - b.fromSeq! < 2 ||
      (row.itinerary.legs.find((l) => l.kind === 'transfer')?.walk?.meters || 0) > 90
    )
      continue;
    const pole = a.toHubId;
    const group = atPole.get(pole) || [];
    if (!group.some((o) => lines(o)[1] === lines(row)[1])) group.push(row);
    atPole.set(pole, group);
  }
  const compareFeeders = (a: IndexedJourneyOption, b: IndexedJourneyOption) => feederCost(a) - feederCost(b);
  for (const row of [...byEntry.values()].sort(compareFeeders).slice(0, 3)) add(row);
  const poles = [...atPole.values()].sort((a, b) => compareFeeders(a[0], b[0])).slice(0, 2);
  for (let i = 0; i < 3; i++) for (const group of poles) if (group[i]) add(group[i]);
  for (const group of [...viaLine.values()].slice(0, 3)) for (const row of group) add(row);
  for (const row of [...feederTerminals.values()].slice(0, 3)) add(row);
  const directMinibuses = new Set<string>();
  for (const row of ranked) {
    if (row.itinerary.isDirect && row.boardProvider === 'GMB' && row.totalMinutes <= best + 30) {
      add(row);
      directMinibuses.add(lines(row)[0]);
      if (directMinibuses.size === 8) break;
    }
  }
  // Give direct and one-rail connections their own turn before filling
  // the rest by overall rank. Several branches can share one rail line.
  for (const row of ranked.filter((o) => o.itinerary.isDirect).slice(0, 8)) add(row);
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
  const feeders = ranked.filter(
    (o) =>
      o.itinerary.transfers === 1 &&
      o.totalMinutes <= best + 28 &&
      o.itinerary.legs.some((l) => l.provider === 'GMB') &&
      o.itinerary.legs.some((l) => l.kind === 'ride' && l.provider === 'MTR'),
  );
  const railFeeders = new Set<string>();
  for (const row of feeders) {
    const code = lines(row).find((line) => line.startsWith('GMB:'))!;
    if (!railFeeders.has(code)) add(row);
    railFeeders.add(code);
    if (railFeeders.size === 5) break;
  }
  const boarding = new Set(candidates.map((o) => lines(o)[0]));
  for (const row of ranked) {
    const first = lines(row)[0];
    if (boarding.has(first)) continue;
    boarding.add(first);
    add(row);
  }
  for (const row of ranked) add(row);
  // A short working and a regular departure can have the same public
  // number. Keep bounded fallbacks until the actual walks have confirmed
  // the transfer clock. Prefer another service at the same interchange.
  const variants = new Map<string, IndexedJourneyOption[]>();
  for (const option of ranked) {
    const key = lines(option).join('>');
    if (!sequences.has(key)) continue;
    const list = variants.get(key) || [];
    if (!list.some((o) => o.id === option.id)) list.push(option);
    variants.set(key, list);
  }
  return candidates.map((primary) => {
    const interchange = (option: IndexedJourneyOption) =>
      option.itinerary.legs
        .filter((l) => l.kind === 'ride')
        .map((l) => l.fromHubId)
        .join('>');
    const hubs = interchange(primary);
    const alternatives = (variants.get(lines(primary).join('>')) || [])
      .filter((item) => item.id !== primary.id)
      .sort((a, b) => Number(interchange(b) === hubs) - Number(interchange(a) === hubs))
      .slice(0, 2);
    return { primary, alternatives };
  });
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
      (walk, i) =>
        rides[i].provider !== 'MTR' &&
        rides[i + 1].provider !== 'MTR' &&
        (walk.meters > 450 ||
          (walk.source !== 'routed' &&
            haversineMeters(rides[i].toLat, rides[i].toLng, rides[i + 1].fromLat, rides[i + 1].fromLng) >
              220)),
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
    let bestCost = ride.minutes + walk.minutes;
    for (const { hub, pos } of nearby.slice(0, 2)) {
      const start = alighting ? ride.fromSeq! : pos,
        end = alighting ? pos : ride.toSeq!;
      const minutes = routeMinutes(route, start, end);
      const proposal = await endpointWalk(
        index,
        point,
        hub,
        alighting,
        deps.routeWalking,
        alighting ? afterRide(i) : nowMs,
      );
      const boarding = alighting ? afterRide(i) - ride.minutes * 60000 : nowMs + proposal.minutes * 60000;
      if (proposal.source !== 'routed' || !runsNear(route, start, boarding, end) ||
          proposal.minutes >= walk.minutes) continue;
      // Compare both poles using the same calibrated ride profile. Otherwise
      // a skipped detour on the new leg gets counted only for the alternative.
      const skipped = route.provider === 'CTB' ? servicePeriod(route, start, boarding, end)?.skipped : undefined;
      const cost = proposal.minutes +
        (estimateRunningTime(route, start, end, boarding, skipped, index)?.minutes ?? minutes);
      if (cost >= bestCost) continue;
      bestCost = cost;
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
        first.fromSeq != null ? first.fromSeq + 1 : undefined,
        first.toSeq != null
          ? routeStopId(serviceFor(index, first), first.toSeq, index.hubById.get(first.toHubId)!)
          : undefined,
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
  const enriched = await mapWithConcurrency(
    candidates,
    ENRICH_CONCURRENCY,
    async ({ primary, alternatives }, i) => {
      if (deps.isActive?.() === false) return primary;
      let result = await refineOne(
        index,
        primary,
        from,
        to,
        i < MAX_LIVE_REQUESTS ? deps : { ...deps, scheduled: true },
        nowMs,
      );
      // A retry must not spend a second live ETA request from the same slot.
      for (const alternative of alternatives) {
        if (result || deps.isActive?.() === false) break;
        result = await refineOne(index, alternative, from, to, { ...deps, scheduled: true }, nowMs);
      }
      if (result && deps.isActive?.() !== false) deps.onUpdate?.(result);
      return result;
    },
  );
  const priced = enriched.filter((o): o is IndexedJourneyOption => o !== null);
  // Only replace a short final hop if a verified onward walk from the same
  // alighting point is already available and no slower, with no extra walk.
  return applyJourneyPolicy(priced.filter(row => {
    if (!row.itinerary.transfers || deps.via?.length) return true;
    const rides = row.itinerary.legs.filter(leg => leg.kind === 'ride');
    if (rides.at(-1)!.minutes >= 3) return true;
    return !priced.some(alternative => {
      if (alternative.itinerary.transfers !== row.itinerary.transfers - 1 ||
          alternative.alightHub.id !== rides.at(-2)!.toHubId ||
          alternative.totalMinutes > row.totalMinutes || alternative.walkingMeters > row.walkingMeters ||
          alternative.egress?.source !== 'routed') return false;
      return alternative.itinerary.legs.filter(leg => leg.kind === 'ride').every((leg, i) =>
        leg.provider === rides[i].provider && leg.route === rides[i].route &&
        leg.bound === rides[i].bound && leg.routeVariant === rides[i].routeVariant &&
        leg.fromHubId === rides[i].fromHubId && leg.toHubId === rides[i].toHubId);
    });
  }), policy);
}
