import {
  expectedWait,
  journeyGeometry,
  rideServiceSequence,
  routeStopId,
  runsNear,
  servicePeriod,
} from './itinerary';
import { estimateWalk, transferLeg } from './pedestrian';
import type {
  IndexedJourneyLeg,
  IndexedJourneyOption,
  JourneyIndexBundle,
  JourneyPoint,
  JourneyWalk,
} from './types';
import { estimateRunningTime } from './runningTime';
import { getRouteServiceKey } from '../providers/types';

export function serviceFor(index: JourneyIndexBundle, leg: IndexedJourneyLeg) {
  return index.routes[getRouteServiceKey(leg.provider, leg.route, leg.bound, leg.routeVariant)];
}

function arrivalWindow(
  totalMinutes: number,
  nowMs: number,
  legs: IndexedJourneyLeg[],
  live: boolean,
  walking: number,
  routed: boolean,
) {
  // A regular service can arrive anywhere in its interval. Combine the
  // individual wait allowances rather than using the same fixed range for a
  // frequent train and an infrequent bus. This is a planning estimate.
  const rides = legs.filter((l) => l.kind === 'ride');
  const waits = rides.map((ride, i) => (live && i === 0 ? 1 : ride.waitMinutes || 0));
  const traffic = rides.map((ride) =>
    Math.max(ride.runningUncertainty || 0, ride.minutes * (ride.provider === 'MTR' ? 0.04 : 0.12)),
  );
  const allowance = Math.ceil(Math.hypot(walking * (routed ? 0.1 : 0.25), ...waits, ...traffic));
  const estimatedArrivalMs = nowMs + totalMinutes * 60_000;
  return {
    estimatedArrivalMs,
    earliestArrivalMs: Math.max(nowMs, estimatedArrivalMs - Math.max(2, allowance) * 60_000),
    latestArrivalMs: estimatedArrivalMs + Math.max(4, allowance + 2) * 60_000,
    remainingMinutes: totalMinutes,
    confidence: 'estimated' as const,
  };
}

interface Timings {
  access: JourneyWalk;
  egress: JourneyWalk;
  transfers: JourneyWalk[];
  departure?: {
    minutes: number;
    departureAtMs: number;
    status: IndexedJourneyOption['waitStatus'];
    catchable: boolean;
  };
}

// Use a single elapsed-time clock for both search stages. A transfer walk is
// part of the displayed walking total and must never be added twice.
export function priceJourney(
  index: JourneyIndexBundle,
  from: JourneyPoint,
  to: JourneyPoint,
  rides: IndexedJourneyLeg[],
  nowMs: number,
  timings?: Timings,
): IndexedJourneyOption | null {
  const first = rides[0];
  const boardHub = index.hubById.get(first.fromHubId)!;
  const alightHub = index.hubById.get(rides[rides.length - 1].toHubId)!;
  const access = timings?.access ?? estimateWalk(from, boardHub, nowMs);
  const walks = [access];
  const legs: IndexedJourneyLeg[] = [];
  let elapsed = access.minutes;
  let transferWaitMinutes = 0,
    waitMin = 0,
    transferMinutes = 0;
  let rideMinutes = 0;
  for (const [i, ride] of rides.entries()) {
    if (i) {
      const prev = rides[i - 1];
      const a = index.hubById.get(prev.toHubId)!;
      const b = index.hubById.get(ride.fromHubId)!;
      const walk = timings?.transfers[i - 1] ?? interchangeWalk(index, prev, ride);
      if (walk.minutes || a.id !== b.id) legs.push(transferLeg(a, b, walk));
      walks.push(walk);
      transferMinutes += walk.minutes;
      elapsed += walk.minutes;
    }
    const route = serviceFor(index, ride);
    const atStop = nowMs + elapsed * 60_000;
    if (!route || !runsNear(route, ride.fromSeq!, atStop, ride.toSeq)) return null;
    const wait =
      !i && timings?.departure?.status === 'live'
        ? Math.max(0, timings.departure.minutes - access.minutes)
        : expectedWait(route, ride.fromSeq!, atStop, ride.toSeq);
    if (i) transferWaitMinutes += wait;
    else waitMin = wait;
    const skippedStops =
      route.provider === 'CTB'
        ? servicePeriod(route, ride.fromSeq!, atStop, ride.toSeq!)?.skipped
        : undefined;
    const estimate = estimateRunningTime(
      route,
      ride.fromSeq!,
      ride.toSeq!,
      atStop + wait * 60000,
      skippedStops,
      index,
    );
    // A refresh can cross into a different stopping pattern. Never carry
    // an earlier bypass adjustment into a ride with no applicable sample.
    const minutes = estimate?.minutes ?? (ride.runningUncertainty != null && ride.fromSeq != null && ride.toSeq != null
      ? Math.max(1, route.cumulativeMinutes[ride.toSeq] - route.cumulativeMinutes[ride.fromSeq])
      : ride.minutes);
    legs.push({
      ...ride,
      boardStopId: routeStopId(route, ride.fromSeq!, index.hubById.get(ride.fromHubId)!),
      alightStopId: routeStopId(route, ride.toSeq!, index.hubById.get(ride.toHubId)!),
      minutes,
      runningUncertainty: estimate?.uncertainty,
      waitMinutes: wait,
      skippedStops,
    });
    rideMinutes += minutes;
    elapsed += wait + minutes;
  }

  const egress = timings?.egress ?? estimateWalk(alightHub, to, nowMs + elapsed * 60_000);
  walks.push(egress);
  const walkingMinutes = access.minutes + transferMinutes + egress.minutes;
  const walkingMeters = Math.round(walks.reduce((sum, walk) => sum + walk.meters, 0));
  // Indoor time and outdoor geometry have different provenance. A change
  // of platforms does not turn the street walk into a straight-line guess.
  const routed = walks.every((walk) => walk.source === 'routed' || (!walk.meters && !!walk.insideMinutes));
  const totalMinutes = Math.round(elapsed + egress.minutes);
  const waitStatus = timings?.departure?.status || 'estimated';
  const nextBusMin = access.minutes + waitMin;
  const transfers = rides.length - 1;
  const id = [
    rideServiceSequence(rides),
    ...rides.map((leg) => leg.fromHubId + ':' + leg.fromSeq + '-' + leg.toSeq),
  ].join('|');
  const notes: IndexedJourneyOption['notes'] = [];
  if (!routed) notes.push('approximateWalkingGeometry');
  if (waitStatus !== 'live' || transfers) notes.push('estimatedWait');
  return {
    id,
    totalMinutes,
    walkingMinutes,
    walkingMeters,
    walkingSource: routed ? 'routed' : 'estimated',
    rideMinutes,
    transferMinutes,
    transferWaitMinutes,
    access,
    egress,
    walkToStationMin: access.minutes,
    walkToStationMeters: Math.round(access.meters),
    walkFromStationMin: egress.minutes,
    walkFromStationMeters: Math.round(egress.meters),
    waitMin,
    waitStatus,
    catchable: timings?.departure?.catchable ?? true,
    nextBusMin,
    departureAtMs: waitStatus === 'live' ? timings!.departure!.departureAtMs : nowMs + nextBusMin * 60_000,
    fallbackHeadwayMinutes: Math.max(
      1,
      expectedWait(serviceFor(index, first), first.fromSeq!, nowMs + access.minutes * 60_000, first.toSeq) *
        2,
    ),
    itinerary: {
      totalMinutes: Math.round(rideMinutes + transferMinutes),
      transfers,
      isDirect: !transfers,
      legs,
    },
    boardStopId: routeStopId(serviceFor(index, first), first.fromSeq!, boardHub),
    boardProvider: first.provider,
    boardRoute: first.route,
    boardBound: first.bound,
    boardRouteVariant: first.routeVariant,
    boardHub,
    alightHub,
    geometry: journeyGeometry(
      index,
      access.exit && !access.insideMinutes && access.geometry?.length
        ? { ...from, ...access.geometry[0] }
        : from,
      egress.exit && !egress.insideMinutes && egress.geometry?.length
        ? { ...to, ...egress.geometry.at(-1)! }
        : to,
      legs,
      access.geometry,
      egress.geometry,
    ),
    checkedAtMs: timings?.departure ? nowMs : undefined,
    arrivalWindow: arrivalWindow(totalMinutes, nowMs, legs, waitStatus === 'live', walkingMinutes, routed),
    notes,
  };
}

export function interchangeWalk(
  index: JourneyIndexBundle,
  a: IndexedJourneyLeg,
  b: IndexedJourneyLeg,
): JourneyWalk {
  if (a.toHubId === b.fromHubId && a.provider === 'MTR' && b.provider === 'MTR') {
    return { meters: 0, minutes: 3, insideMinutes: 3, source: 'estimated' };
  }
  return estimateWalk(index.hubById.get(a.toHubId)!, index.hubById.get(b.fromHubId)!);
}
