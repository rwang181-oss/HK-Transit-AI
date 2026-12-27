import { haversineMeters } from '../graph/travelTime';
import type { Coordinate } from '../model/types';
import type { IndexedHub, JourneyIndexBundle } from './types';

export const NEARBY_RADIUS_METERS = 800;

/** Only show places where a passenger can board. Distance is straight-line. */
export function nearbyHubs(index: JourneyIndexBundle, position: Coordinate) {
  const nearby: { hub: IndexedHub; distance: number }[] = [];
  for (const hub of index.hubs) {
    if (Math.abs(position.lat - hub.lat) > 0.01 || Math.abs(position.lng - hub.lng) > 0.01) continue;
    const distance = haversineMeters(position.lat, position.lng, hub.lat, hub.lng);
    if (distance > NEARBY_RADIUS_METERS || !Number.isFinite(distance)) continue;
    if (!hub.services.some(({ routeKey, seq }) => seq + 1 < index.routes[routeKey]?.hubs.length)) continue;
    nearby.push({ hub, distance });
  }
  return nearby.sort((a, b) => a.distance - b.distance);
}
