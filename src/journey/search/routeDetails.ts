import { routeStopId } from '../index/itinerary';
import type { JourneyIndexBundle } from '../index/types';
import { getRouteServiceKey } from '../providers/types';
import type { ETA, ProviderId, RouteStopLink, Stop, TransitProvider } from '../providers/types';

export interface RouteDirectionStop {
  link: RouteStopLink;
  stop: Stop;
}

export function indexedRouteDirection(
  index: JourneyIndexBundle, provider: ProviderId, route: string, bound: 'O' | 'I', routeVariant?: string
): RouteDirectionStop[] {
  const service = index.routes[getRouteServiceKey(provider, route, bound, routeVariant)];
  if (!service) return [];
  return service.hubs.map((id, seq) => {
    const hub = index.hubById.get(id)!;
    const stopId = routeStopId(service, seq, hub);
    const { lat, lng, name_en, name_tc, name_sc } = hub;
    return {
      link: { route, bound, provider, routeVariant, seq: seq + 1, stopId },
      stop: { stopId, provider, lat, lng, name_en, name_tc, name_sc },
    };
  });
}

export async function loadRouteDirection(
  provider: Pick<TransitProvider, 'fetchStops' | 'fetchRouteStops'>,
  route: string,
  bound: 'O' | 'I',
  routeVariant?: string
): Promise<RouteDirectionStop[]> {
  const [stops, links] = await Promise.all([
    provider.fetchStops(),
    provider.fetchRouteStops(route, bound, routeVariant),
  ]);
  const stopsById = new Map(stops.map((stop) => [stop.stopId, stop]));

  return links
    .sort((left, right) => left.seq - right.seq)
    .flatMap((link) => {
      const stop = stopsById.get(link.stopId);
      return stop ? [{ link, stop }] : [];
    });
}

export async function loadStopEta(
  provider: Pick<TransitProvider, 'fetchETA'>,
  stopId: string,
  route: string,
  routeVariant?: string
): Promise<ETA[]> {
  return provider.fetchETA(stopId, route, routeVariant);
}

export function filterStopEtaByBound(etas: ETA[], bound: 'O' | 'I'): ETA[] {
  return etas.filter((eta) => eta.bound === bound);
}

export function getRouteStopStateKey(
  provider: ProviderId,
  route: string,
  bound: 'O' | 'I',
  stopId: string,
  routeVariant?: string
): string {
  return routeVariant
    ? `${provider}:${route}:${bound}:${routeVariant}:${stopId}`
    : `${provider}:${route}:${bound}:${stopId}`;
}
