import type { IndexedJourneyLeg, JourneyIndexBundle } from './types';
import { routeStopId } from './itinerary';
import { findJointStop } from './joint';
import { getRouteServiceKey } from '../providers/types';
import { fetchStopArrivals, supportsArrivals, type ArrivalQuery } from '../realtime/stopArrivals';

/** Resolve the actual boarding pole and direction of this leg, including transfers. */
export function boardingQueries(index: JourneyIndexBundle, leg: IndexedJourneyLeg): ArrivalQuery[] {
  if (leg.kind !== 'ride' || !supportsArrivals(leg.provider)) return [];
  const { provider, route, bound, routeVariant, fromSeq, toSeq } = leg;
  const service = index.routes[getRouteServiceKey(provider, route, bound, routeVariant)];
  const from = index.hubById.get(leg.fromHubId);
  const to = index.hubById.get(leg.toHubId);
  if (!service || !from || !to || fromSeq == null || toSeq == null ||
      service.hubs[fromSeq] !== from.id || service.hubs[toSeq] !== to.id) return [];
  const stopId = routeStopId(service, fromSeq, from);
  if (!stopId) return [];
  const queries: ArrivalQuery[] = [{
    provider, route, bound, routeVariant, stopId, stopSeq: fromSeq + 1, alightStopId: routeStopId(service, toSeq, to),
  }];
  const start = findJointStop(index, service, fromSeq);
  const end = start && findJointStop(index, service, toSeq);
  if (start && end && end.seq > start.seq) {
    queries.push({
      provider: start.route.provider, route: start.route.route, bound: start.route.bound,
      routeVariant: start.route.routeVariant, stopId: start.stopId, stopSeq: start.seq + 1, alightStopId: end.stopId,
    });
  }
  return queries;
}

export async function navigationDepartures(
  index: JourneyIndexBundle, leg: IndexedJourneyLeg, fetchOne = fetchStopArrivals
): Promise<number[]> {
  const results = await Promise.allSettled(boardingQueries(index, leg).map(query=>fetchOne(query)));
  return results.flatMap(result => result.status === 'fulfilled' ? result.value.map(row => Date.parse(row.eta)) : [])
    .filter(ms => ms >= Date.now()).sort((a, b) => a - b);
}
