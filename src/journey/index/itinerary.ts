import type { Coordinate, JourneyGeometryPoint } from '../model/types';
import type { IndexedHub, IndexedJourneyLeg, IndexedRoute, JourneyIndexBundle, JourneyPoint } from './types';
import { getRouteServiceKey } from '../providers/types';

// Approximate weekly service envelopes. Allow arriving up to 25 minutes
// before the first trip or 5 minutes after the last estimated passing time.
export function runsNear(route: IndexedRoute, seq: number, boardingMs: number): boolean {
  if (!route.windows?.length) return true;
  const origin = new Date(boardingMs + (480 - route.cumulativeMinutes[seq]) * 60_000);
  const day = (origin.getUTCDay() + 6) % 7;
  const minutes = origin.getUTCHours() * 60 + origin.getUTCMinutes();
  return route.windows.some(([mask, start, end]) => {
    // GTFS may use 24:xx or 25:xx for services after midnight.
    for (const shift of [-1, 0, 1]) {
      const clock = minutes - shift * 1440;
      if ((mask & (1 << ((day + shift + 7) % 7))) && clock >= start - 25 && clock <= end + 5) return true;
    }
    return false;
  });
}

// The same stretch of shared track can be served by several train branches.
// Keep the real service variant on the chosen ride for station and ETA lookups.
export function rideServiceSequence(legs: IndexedJourneyLeg[]): string {
  return legs.filter(leg => leg.kind === 'ride').map(leg => getRouteServiceKey(
    leg.provider, leg.route, leg.bound, leg.provider === 'MTR' ? undefined : leg.routeVariant
  )).join('>');
}

export function rideLeg(
  route: IndexedRoute, from: IndexedHub, to: IndexedHub, minutes: number, fromSeq: number, toSeq: number
): IndexedJourneyLeg {
  return {
    provider: route.provider, route: route.route, bound: route.bound, routeVariant: route.routeVariant,
    fromSeq, toSeq, fromHubId: from.id, toHubId: to.id,
    fromName: from.name_en, toName: to.name_en, fromNameTc: from.name_tc, toNameTc: to.name_tc,
    fromLat: from.lat, fromLng: from.lng, toLat: to.lat, toLng: to.lng, minutes, kind: 'ride',
  };
}

export function routeStopId(route: IndexedRoute, seq: number, hub: IndexedHub): string {
  return route.stopOverrides?.[seq] ?? hub.members.find(m => m.provider === route.provider)?.stopId ?? '';
}

// Only stops where the passenger takes action need markers. The other stations
// are waypoints on the line, including repeated visits on circular services.
export function journeyGeometry(
  index: JourneyIndexBundle, from: JourneyPoint, to: JourneyPoint,
  legs: IndexedJourneyLeg[], access?: Coordinate[], egress?: Coordinate[]
): JourneyGeometryPoint[] {
  const points: JourneyGeometryPoint[] = [{ lat: from.lat, lng: from.lng, kind: 'start', label: from.name }];
  function walk(path?: Coordinate[]) {
    for (const { lat, lng } of path?.slice(1, -1) || []) {
      if (Number.isFinite(lat) && Number.isFinite(lng)) points.push({ lat, lng, kind: 'walk' });
    }
  }
  walk(access);
  for (const leg of legs) {
    if (leg.kind !== 'ride') continue;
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
