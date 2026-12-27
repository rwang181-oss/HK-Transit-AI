import type { Coordinate } from '../model/types';

export type MapPoint = Coordinate & { name?: string; currentLocation?: boolean };
export interface MapsRequest {
  action: 'open' | 'search' | 'transit' | 'walk';
  query?: string;
  origin?: MapPoint;
  destination?: MapPoint;
}

// Accept a copied pin, not the camera centre of a shared map. Short links
// cannot be resolved offline and are never fetched or followed automatically.
export function copiedHongKongPoint(text: string): Coordinate | null {
  const match = /^\s*(\d{1,2}(?:\.\d+)?)\s*[,，]\s*(\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!match) return null;
  const lat = Number(match[1]),
    lng = Number(match[2]);
  return lat >= 22.12 && lat <= 22.59 && lng >= 113.8 && lng <= 114.52 ? { lat, lng } : null;
}

function pin(point?: MapPoint) {
  if (
    !point ||
    point.currentLocation ||
    !Number.isFinite(point.lat) ||
    !Number.isFinite(point.lng) ||
    Math.abs(point.lat) > 90 ||
    Math.abs(point.lng) > 180 ||
    (!point.lat && !point.lng)
  )
    return;
  return point.lat + ',' + point.lng;
}

// Google Maps URLs support place search and directions. The app cannot pin
// a bus number or a departure time in transit mode. Do not send a GPS fix
// as the origin: Maps should locate the passenger once the link is opened.
export function googleMapsUrl({ action, query, origin, destination }: MapsRequest): string | null {
  const base = 'https://www.google.com/maps/';
  const params = new URLSearchParams({ api: '1' });
  if (action === 'open') return base + '@?api=1&map_action=map';
  if (action === 'search') {
    const text = query?.trim();
    if (!text) return null;
    const coords = copiedHongKongPoint(text);
    params.set('query', coords ? pin(coords)! : /香港|hong\s*kong/i.test(text) ? text : text + ', Hong Kong');
    const url = base + 'search/?' + params;
    return url.length <= 2048 ? url : null;
  }
  const end = pin(destination);
  if (!end) return null;
  params.set('destination', end);
  if (origin && !origin.currentLocation) {
    const start = pin(origin);
    if (!start) return null;
    params.set('origin', start);
  }
  params.set('travelmode', action === 'walk' ? 'walking' : 'transit');
  if (action === 'walk' && !params.has('origin')) params.set('dir_action', 'navigate');
  return base + 'dir/?' + params;
}
