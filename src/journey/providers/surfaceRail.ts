import network from '../../data/surface_rail.json';
import type { Route, RouteStopLink, TransitProvider } from './types';

// Timetable only. Never send a light rail stop or Peak Tram ID to the
// heavy rail API, which has a different station and direction namespace.
export function surfaceRail(id: 'PTRAM' | 'LRT'): TransitProvider {
  const data = network[id];
  return {
    id,
    async fetchRoutes() {
      return data.routes.map((row) => ({ ...row, provider: id, bound: row.bound as Route['bound'] }));
    },
    async fetchStops() {
      return data.stops.map((row) => ({ ...row, provider: id }));
    },
    async fetchRouteStops(route, bound): Promise<RouteStopLink[]> {
      return data.links
        .filter((l) => l.route === route && l.bound === bound)
        .map((l) => ({ ...l, provider: id, bound }));
    },
    async fetchETA() {
      return [];
    },
  };
}
