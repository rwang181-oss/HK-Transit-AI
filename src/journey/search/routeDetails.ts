import { serviceNote, type ServiceNote } from './routeCatalog';
import { routeStopId } from '../index/itinerary';
import type { IndexedHub, JourneyIndexBundle } from '../index/types';
import { getRouteServiceKey } from '../providers/types';
import type { ProviderId, RouteStopLink, Stop, TransitProvider } from '../providers/types';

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

export interface RouteChoice {
  provider: ProviderId;
  route: string;
  bound: 'O' | 'I';
  routeVariant?: string;
}

export interface RouteTarget extends RouteChoice {
  stopId?: string;
  stopSeq?: number;
  alightStopId?: string;
  joint?: boolean;
}

export interface StopService extends RouteChoice {
  stopId: string;
  stopSeq: number;
  terminus?: boolean;
  serviceNote?: ServiceNote;
  dest_en: string;
  dest_tc: string;
}

export function routeDetailPath(target: RouteTarget) {
  const { provider, route, bound, stopId, routeVariant, stopSeq, alightStopId, joint } = target;
  const params = new URLSearchParams({ provider, route, bound });
  if (stopId) params.set('stopId', stopId);
  if (routeVariant) params.set('variant', routeVariant);
  if (stopSeq) params.set('stopSeq', String(stopSeq));
  if (alightStopId) params.set('alightStopId', alightStopId);
  if (joint) params.set('joint', '1');
  return '/route-detail?' + params.toString();
}

export function servicesAtHub(index: JourneyIndexBundle, hub: IndexedHub, includeTermini = false): StopService[] {
  const services: StopService[] = [];
  for (const { routeKey, seq } of hub.services) {
    const service = index.routes[routeKey];
    if (!service || (!includeTermini && seq >= service.hubs.length - 1)) continue;
    const destination = index.hubById.get(service.hubs[service.hubs.length - 1])!;
    const stopId = routeStopId(service, seq, hub);
    if (!stopId) continue;
    const { provider, route, bound, routeVariant } = service;
    services.push({
      provider, route, bound, routeVariant, stopId, stopSeq: seq + 1,
      terminus: seq === service.hubs.length - 1,
      serviceNote: serviceNote(index, routeKey),
      dest_en: service.names?.[2] || destination.name_en,
      dest_tc: service.names?.[3] || destination.name_tc,
    });
  }
  return services.sort((a, b) =>
    Number(!!a.routeVariant) - Number(!!b.routeVariant)
    || a.route.localeCompare(b.route, 'en', { numeric: true }) || a.stopSeq - b.stopSeq);
}

export function servicesAtStop(index: JourneyIndexBundle, provider: ProviderId, stopId: string) {
  const hub = index.hubs.find(h => h.members.some(m => m.provider === provider && m.stopId === stopId));
  return hub ? servicesAtHub(index, hub, true).filter(row => row.provider === provider && row.stopId === stopId) : [];
}

export function matchingStop(stops: RouteDirectionStop[], stopId?: string, stopSeq?: number) {
  if (!stopId) return undefined;
  const matches = stops.filter(row => row.stop.stopId === stopId);
  return matches.find(row => row.link.seq === stopSeq)
    ?? (matches.length === 1 || !stopSeq ? matches[0] : undefined);
}

export function reverseChoice(choice: RouteChoice): RouteChoice {
  const bound = choice.bound === 'O' ? 'I' : 'O';
  const route = choice.provider === 'GMB' ? choice.route.replace(/-[OI]$/, '-' + bound) : choice.route;
  const routeVariant = choice.provider === 'MTR'
    ? choice.routeVariant?.replace(/[UD]T$/, bound === 'O' ? 'UT' : 'DT')
    : choice.routeVariant;
  return { provider: choice.provider, route, bound, routeVariant };
}
