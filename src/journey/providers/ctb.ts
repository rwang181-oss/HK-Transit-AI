import type {
  TransitProvider,
  Route,
  Stop,
  RouteStopLink,
  ETA,
} from './types';
import { fetchJson } from './http';
import ctbData from '@/src/data/ctb.json';

const API_BASE = 'https://rt.data.gov.hk/v2/transport/citybus';

interface CtbSnapshot {
  routes: Route[];
  stops: Stop[];
  routeStops: RouteStopLink[];
}

const data = ctbData as unknown as CtbSnapshot;
const routeStopIndex = new Map<string, RouteStopLink[]>();
for (const rs of data.routeStops) {
  const key = `${rs.route}:${rs.bound}`;
  if (!routeStopIndex.has(key)) routeStopIndex.set(key, []);
  routeStopIndex.get(key)!.push(rs);
}
for (const links of routeStopIndex.values()) links.sort((a, b) => a.seq - b.seq);

export const ctbProvider: TransitProvider = {
  id: 'CTB',

  async fetchRoutes(): Promise<Route[]> {
    return data.routes.map(route => ({ ...route, provider: 'CTB' as const }));
  },

  async fetchStops(): Promise<Stop[]> {
    return data.stops.map((s) => ({ ...s, provider: 'CTB' as const }));
  },

  async fetchRouteStops(route: string, bound: 'O' | 'I'): Promise<RouteStopLink[]> {
    return (routeStopIndex.get(`${route}:${bound}`) || []).map((rs) => ({
      ...rs,
      provider: 'CTB' as const,
    }));
  },

  async fetchTopology() {
    return {
      stops: data.stops.map((stop) => ({ ...stop, provider: 'CTB' as const })),
      links: data.routeStops.map((link) => ({ ...link, provider: 'CTB' as const })),
    };
  },

  async fetchETA(stopId: string, route: string): Promise<ETA[]> {
    const payload = await fetchJson<any>(
      `${API_BASE}/eta/ctb/${stopId}/${route}`,
      { timeoutMs: 7_000 }
    );
    return (payload?.data || [])
      .filter((entry: any) => entry?.eta)
      .map((entry: any) => ({
        route: entry.route,
        bound: entry.dir,
        stopId,
        eta: entry.eta,
        dest_en: entry.dest_en || '',
        dest_tc: entry.dest_tc || '',
        provider: 'CTB' as const,
        remark_en: entry.rmk_en || '',
        remark_tc: entry.rmk_tc || '',
      }));
  },
};
