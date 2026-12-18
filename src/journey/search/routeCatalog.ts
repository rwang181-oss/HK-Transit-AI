import type { ProviderId, Route, TransitProvider } from '../providers/types';
import type { JourneyIndexBundle } from '../index/types';
import { normalizeSearch, placeTerms } from './placeSearch';
import { formatPublicRouteCode, railLineName } from '../providers/routeDisplay';

export interface RouteCatalogEntry extends Route {
  key: string;
  publicRoute: string;
  searchableText: string;
  stopNames?: string;
}

export interface RouteCatalogResult {
  entries: RouteCatalogEntry[];
  errors: Partial<Record<ProviderId, string>>;
}

export type ProviderLoader = (id: ProviderId) => Promise<Pick<TransitProvider, 'fetchRoutes'>>;

const PROVIDERS: ProviderId[] = ['KMB', 'CTB', 'GMB', 'MTR', 'LRT', 'PTRAM'];

const providerRank = new Map(PROVIDERS.map((provider, index) => [provider, index]));

function catalogEntry(route: Route): RouteCatalogEntry {
  const { provider, bound, routeVariant } = route;
  const publicRoute = formatPublicRouteCode(provider, route.route);
  const lines = provider === 'MTR' ? [railLineName(publicRoute, true), railLineName(publicRoute, false)] : [];
  return {
    ...route, publicRoute,
    key: [provider, route.route, bound, routeVariant].filter(Boolean).join(':'),
    searchableText: [route.orig_en, route.orig_tc, route.dest_en, route.dest_tc, ...lines].map(normalizeSearch).join('|'),
  };
}

export function indexedRouteCatalog(index: JourneyIndexBundle): RouteCatalogEntry[] {
  return Object.values(index.routes).map(service => {
    const first = index.hubById.get(service.hubs[0])!;
    const last = index.hubById.get(service.hubs[service.hubs.length - 1])!;
    const [orig_en, orig_tc, dest_en, dest_tc] = service.names || [first.name_en, first.name_tc, last.name_en, last.name_tc];
    const { provider, bound, route, routeVariant } = service;
    const entry = catalogEntry({ provider, bound, route, routeVariant, orig_en, orig_tc, dest_en, dest_tc });
    entry.stopNames = service.hubs.map(id => placeTerms(index.hubById.get(id)!).join('|')).join('|');
    return entry;
  });
}

export async function loadRouteCatalog(loadProvider: ProviderLoader): Promise<RouteCatalogResult> {
  const settled = await Promise.all(PROVIDERS.map(async (provider) => {
    try {
      const rows = await (await loadProvider(provider)).fetchRoutes();
      return { provider, rows: rows || [], error: '' };
    } catch (error) {
      return { provider, rows: [] as Route[], error: error instanceof Error ? error.message : String(error) };
    }
  }));
  const errors: Partial<Record<ProviderId, string>> = {};
  const entries = settled.flatMap(({ provider, rows, error }) => {
    if (error) errors[provider] = error;
    return rows.map(route => catalogEntry({ ...route, provider }));
  });
  return { entries, errors };
}

const operatorNames: Record<string, ProviderId> = {
  輕鐵:'LRT', 轻铁:'LRT', lrt:'LRT', 山頂纜車:'PTRAM', 山顶缆车:'PTRAM',
  九巴:'KMB', kmb:'KMB', 城巴:'CTB', citybus:'CTB', ctb:'CTB', 港鐵:'MTR', 港铁:'MTR', mtr:'MTR',
  小巴:'GMB', 專線小巴:'GMB', 专线小巴:'GMB', 綠色小巴:'GMB', 绿色小巴:'GMB', 綠巴:'GMB', 绿巴:'GMB',
  gmb:'GMB', minibus:'GMB', 'green minibus':'GMB',
};

function splitRouteQuery(query: string) {
  const input = query.normalize('NFKC').trim().toLowerCase();
  const prefix = Object.keys(operatorNames).find(name => input.startsWith(name));
  return { provider: prefix && operatorNames[prefix], raw: input.slice(prefix?.length || 0).trim() };
}

export function isBusQuery(query: string): boolean {
  const { provider, raw } = splitRouteQuery(query);
  return provider !== 'MTR' && /^[a-z]{0,2}\s*\d{1,3}\s*[a-z]{0,2}(?:路|線|线|巴士)?$/.test(raw);
}

export function searchRouteCatalog(entries: RouteCatalogEntry[], query: string, limit = 30): RouteCatalogEntry[] {
  const { provider, raw } = splitRouteQuery(query);
  const normalized = normalizeSearch(raw.replace(/(巴士|路|綫|線|线)$/, ''));
  const lineQuery = normalizeSearch(raw);
  if (!normalized) return [];
  return entries
    .flatMap(entry => {
      if (provider && entry.provider !== provider) return [];
      const code = entry.publicRoute.toLowerCase();
      // Operator IDs and service_type numbers must not appear as bus numbers.
      const internal = entry.provider !== 'GMB' && entry.provider !== 'KMB'
        && [entry.route, entry.routeVariant || ''].some(value => normalizeSearch(value).includes(normalized));
      const exactLine = entry.provider === 'MTR' && [true, false].some(english =>
        normalizeSearch(railLineName(entry.publicRoute, english)) === lineQuery);
      const score = code === normalized || exactLine ? 0
        : code.startsWith(normalized) ? 1
        : code.includes(normalized) ? 2
        : internal ? 3
        : entry.searchableText.includes(normalized) ? 4
        : entry.stopNames?.includes(normalized) ? 5 : Infinity;
      return Number.isFinite(score) ? [{entry, score}] : [];
    })
    .sort((left, right) =>
      left.score - right.score ||
      Number(Boolean(left.entry.routeVariant)) - Number(Boolean(right.entry.routeVariant)) ||
      (providerRank.get(left.entry.provider) ?? PROVIDERS.length) - (providerRank.get(right.entry.provider) ?? PROVIDERS.length) ||
      left.entry.key.localeCompare(right.entry.key)
    )
    .slice(0, limit)
    .map(({ entry }) => entry);
}
