import { loadSearchPlaces } from '../index/loader';
import type { ProviderId } from '../providers/types';
import { searchPlaces } from './placeSearch';

export interface TripPoint {
  currentLocation?: boolean;
  lat: number;
  lng: number;
  name: string;
}

export interface PlaceSuggestion extends TripPoint {
  id: string;
  kind: 'hub' | 'place';
  hubId?: string;
  providers?: ProviderId[];
  secondary?: string;
}

export async function searchAny(
  query: string,
  language = 'en',
  signal?: AbortSignal,
  online = false
): Promise<PlaceSuggestion[]> {
  const trimmed = query.trim();
  if (!trimmed || signal?.aborted) return [];
  if (!online) {
    const places = await loadSearchPlaces().catch(() => []);
    if (signal?.aborted) return [];
    return searchPlaces(places, trimmed).map((hub) => {
      const name = language === 'en' ? hub.name_en : hub.name_tc;
      return {
        id: hub.id,
        kind: hub.members.length ? ('hub' as const) : ('place' as const),
        hubId: hub.members.length ? hub.id : undefined,
        lat: hub.lat,
        lng: hub.lng,
        name: name || hub.name_tc || hub.name_en,
        secondary: language === 'en' ? hub.name_tc : hub.name_en,
        providers: [...new Set(hub.members.map((member) => member.provider))],
      };
    });
  }
  const { geocodeAddress } = await import('../geo/geocode');
  const points = await geocodeAddress(trimmed, signal);
  return points.map((point, index) => ({
    id: `place:${index}:${point.lat.toFixed(5)}:${point.lng.toFixed(5)}`,
    kind: 'place' as const,
    lat: point.lat,
    lng: point.lng,
    name: point.name,
    secondary: point.detail,
  }));
}
