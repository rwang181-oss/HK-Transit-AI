import type { Coordinate, JourneyGeometryPoint } from '../model/types';
import type {
  IndexedHub,
  IndexedJourneyLeg,
  IndexedRoute,
  JourneyIndexBundle,
  JourneyPoint,
} from './types';
import { getRouteServiceKey } from '../providers/types';

// Schedules use Hong Kong local time. GTFS can place late departures on the previous service day.
function servicePeriod(route: IndexedRoute, seq: number, boardingMs: number, toSeq: number) {
  const rail = route.railHours?.[seq];
  const ranges: NonNullable<IndexedRoute['windows']> | undefined = rail?.length
    ? rail.filter(([end]) => end >= toSeq).map(([, start, end]) => [127, start, end])
    : route.windows;
  if (!ranges) return undefined;
  const origin = new Date(boardingMs + (480 - (rail?.length ? 0 : route.cumulativeMinutes[seq])) * 60_000);
  const day = (origin.getUTCDay() + 6) % 7;
  const minutes = origin.getUTCHours() * 60 + origin.getUTCMinutes();
  let upcoming;
  for (const [mask, start, end, headway] of ranges) {
    for (const shift of [-1, 0, 1]) {
      const clock = minutes - shift * 1440;
      if (!(mask & (1 << ((day + shift + 7) % 7))) || clock < start - 25 || clock > end) continue;
      const match = { headway, untilStart: start - clock, remaining: end - clock };
      if (clock >= start) return match;
      if (!upcoming || match.untilStart < upcoming.untilStart) upcoming = match;
    }
  }
  return upcoming || null;
}

export function runsNear(route: IndexedRoute, seq: number, boardingMs: number, toSeq = seq + 1): boolean {
  // Coliseum and racecourse dispersal services have no ordinary daily
  // departures. Keep them in the catalogue, not in untimed transfers.
  if (
    !route.windows?.length &&
    (route.provider === 'CTB' || route.provider === 'KMB') &&
    /R$/.test(route.route) &&
    /香港體育館|跑馬地馬場/.test(route.names?.[1] || '')
  )
    return false;
  return servicePeriod(route, seq, boardingMs, toSeq) !== null;
}

const WAIT = { MTR: 4, KMB: 8, CTB: 8, GMB: 10 };
export function expectedWait(route: IndexedRoute, seq: number, boardingMs: number, toSeq = seq + 1) {
  const period = servicePeriod(route, seq, boardingMs, toSeq);
  if (period && period.untilStart > 0) return period.untilStart;
  const wait = period?.headway ? period.headway / 2 : WAIT[route.provider];
  return period ? Math.min(period.remaining, wait) : wait;
}

// The same stretch of shared track can be served by several train branches.
// Keep the real service variant on the chosen ride for station and ETA lookups.
export function rideServiceSequence(legs: IndexedJourneyLeg[]): string {
  return legs
    .filter((leg) => leg.kind === 'ride')
    .map((leg) =>
      getRouteServiceKey(
        leg.provider,
        leg.route,
        leg.bound,
        leg.provider === 'MTR' ? undefined : leg.routeVariant
      )
    )
    .join('>');
}

export function rideLeg(
  route: IndexedRoute,
  from: IndexedHub,
  to: IndexedHub,
  minutes: number,
  fromSeq: number,
  toSeq: number
): IndexedJourneyLeg {
  return {
    provider: route.provider,
    route: route.route,
    bound: route.bound,
    routeVariant: route.routeVariant,
    fromSeq,
    toSeq,
    fromHubId: from.id,
    toHubId: to.id,
    fromName: from.name_en,
    toName: to.name_en,
    fromNameTc: from.name_tc,
    toNameTc: to.name_tc,
    fromLat: from.lat,
    fromLng: from.lng,
    toLat: to.lat,
    toLng: to.lng,
    minutes,
    kind: 'ride',
  };
}

export function routeStopId(route: IndexedRoute, seq: number, hub: IndexedHub): string {
  return route.stopOverrides?.[seq] ?? hub.members.find((m) => m.provider === route.provider)?.stopId ?? '';
}

// Only stops where the passenger takes action need markers. The other stations
// are waypoints on the line, including repeated visits on circular services.
export function journeyGeometry(
  index: JourneyIndexBundle,
  from: JourneyPoint,
  to: JourneyPoint,
  legs: IndexedJourneyLeg[],
  access?: Coordinate[],
  egress?: Coordinate[]
): JourneyGeometryPoint[] {
  const points: JourneyGeometryPoint[] = [
    { lat: from.lat, lng: from.lng, kind: 'start', label: from.name },
  ];
  function walk(path?: Coordinate[]) {
    for (const { lat, lng } of path?.slice(1, -1) || []) {
      if (Number.isFinite(lat) && Number.isFinite(lng)) points.push({ lat, lng, kind: 'walk' });
    }
  }
  walk(access);
  for (const leg of legs) {
    if (leg.kind === 'transfer') {
      if (leg.fromHubId !== leg.toHubId) {
        if (leg.walk?.geometry && leg.walk.geometry.length > 2) walk(leg.walk.geometry);
        else
          points.push({
            lat: (leg.fromLat + leg.toLat) / 2,
            lng: (leg.fromLng + leg.toLng) / 2,
            kind: 'walk',
          });
        points.push({ lat: leg.toLat, lng: leg.toLng, kind: 'stop', label: leg.toName });
      }
      continue;
    }
    if (points[points.length - 1].kind !== 'stop') {
      points.push({ lat: leg.fromLat, lng: leg.fromLng, kind: 'stop', label: leg.fromName });
    }
    const route = index.routes[getRouteServiceKey(leg.provider, leg.route, leg.bound, leg.routeVariant)];
    if (route && leg.fromSeq != null && leg.toSeq != null) {
      for (let seq = leg.fromSeq + 1; seq < leg.toSeq; seq++) {
        const hub = index.hubById.get(route.hubs[seq]);
        if (hub?.lat && hub.lng) points.push({ lat: hub.lat, lng: hub.lng });
      }
    }
    points.push({ lat: leg.toLat, lng: leg.toLng, kind: 'stop', label: leg.toName });
  }
  walk(egress);
  points.push({ lat: to.lat, lng: to.lng, kind: 'end', label: to.name });
  return points;
}
