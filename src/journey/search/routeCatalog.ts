import { routeStopId } from '../index/itinerary';
import type { ProviderId, Route, TransitProvider } from '../providers/types';
import type { IndexedRoute, JourneyIndexBundle } from '../index/types';
import { normalizeSearch, placeTerms } from './placeSearch';
import { formatPublicRouteCode, railLineName } from '../providers/routeDisplay';

export interface RouteCatalogEntry extends Route {
  key: string;
  publicRoute: string;
  searchableText: string;
  stopNames?: string;
  serviceNote?: ServiceNote;
  matchedStop?: { stopId: string; stopSeq: number; name_en: string; name_tc: string };
  findStop?: (term: string) => RouteCatalogEntry['matchedStop'];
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

export interface ServiceNote { en: string; zh: string }

const notes = new WeakMap<JourneyIndexBundle, Map<string, ServiceNote>>();

function serviceDays(mask: number, en: boolean) {
  const common: Record<number, string[]> = {
    31: ['Mon–Fri', '週一至五'], 63: ['Mon–Sat', '週一至六'],
    96: ['Sat–Sun', '週六、日'], 127: ['Daily', '每日'],
  };
  if (common[mask]) return common[mask][en ? 0 : 1];
  const days = en ? ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'] : Array.from('一二三四五六日');
  return (en ? '' : '週') + days.filter((_, i) => mask & (1 << i)).join(en ? ', ' : '、');
}

function departureHours(service: IndexedRoute, en: boolean, samePath: boolean) {
  const windows = service.windows || [];
  if (!windows.length) return '';
  const time = (minutes: number) =>
    String(Math.floor(minutes / 60) % 24).padStart(2, '0') + ':' + String(Math.floor(minutes % 60)).padStart(2, '0');
  // The feed records departures from the origin, not arrival times at the selected stop.
  if ((windows.length === 1 && windows[0][2] - windows[0][1] <= 360) || (samePath && windows.length <= 2)) {
    return windows.map(([days, first, last]) => serviceDays(days, en) + ' ' + time(first) +
      (last === first ? '' : '–' + time(last))).join(' / ');
  }
  return serviceDays(windows.reduce((mask, row) => mask | row[0], 0), en);
}

/** Compare passenger-facing endpoints. Keep every operator service ID for its own stop sequence and ETA. */
export function serviceNote(index: JourneyIndexBundle, routeKey: string): ServiceNote | undefined {
  const cached = notes.get(index);
  if (cached) return cached.get(routeKey);
  const result = new Map<string, ServiceNote>();
  const groups = new Map<string, IndexedRoute[]>();
  for (const route of Object.values(index.routes)) {
    if (route.provider !== 'GMB' && route.provider !== 'KMB') continue;
    const from = route.names?.[1] || index.hubById.get(route.hubs[0])?.name_tc;
    const to = route.names?.[3] || index.hubById.get(route.hubs[route.hubs.length - 1])?.name_tc;
    const key = [route.provider, formatPublicRouteCode(route.provider,route.route), from, to].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(route);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const service of group) {
      const count = service.hubs.length;
      const others = group.filter(other => other !== service);
      const equalLength = others.filter(other => other.hubs.length === count);
      const peers = equalLength.length ? equalLength : others;
      const samePath = equalLength.some(other => other.hubs.every((id,i) => id === service.hubs[i]));
      // A common origin and stop count can hide different streets in the middle of a route.
      const viaId = service.hubs.find((id,i) => i > 0 && i < count - 1 &&
        peers.every(other => other.hubs[i] !== id));
      const via = viaId && index.hubById.get(viaId);
      const boarding = !via && peers.every(other => other.hubs[0] !== service.hubs[0])
        ? index.hubById.get(service.hubs[0]) : undefined;
      const label = (en: boolean) => [
        count + (en ? ' stops' : ' 站'),
        departureHours(service, en, samePath),
        via ? (en ? 'via ' + via.name_en : '經' + via.name_tc) : '',
        boarding ? (en ? 'from ' + boarding.name_en : '由' + boarding.name_tc + '開出') : '',
      ].filter(Boolean).join(' · ');
      result.set(service.routeKey, { en: label(true), zh: label(false) });
    }
  }
  notes.set(index, result);
  return result.get(routeKey);
}

export function indexedRouteCatalog(index: JourneyIndexBundle): RouteCatalogEntry[] {
  return Object.values(index.routes).map(service => {
    const first = index.hubById.get(service.hubs[0])!;
    const last = index.hubById.get(service.hubs[service.hubs.length - 1])!;
    const [orig_en, orig_tc, dest_en, dest_tc] = service.names || [first.name_en, first.name_tc, last.name_en, last.name_tc];
    const { provider, bound, route, routeVariant } = service;
    const entry = catalogEntry({ provider, bound, route, routeVariant, orig_en, orig_tc, dest_en, dest_tc });
    entry.serviceNote = serviceNote(index, service.routeKey);
    entry.stopNames = service.hubs.map(id => placeTerms(index.hubById.get(id)!).join('|')).join('|');
    entry.findStop = term => {
      let best = Infinity;
      let hit: RouteCatalogEntry['matchedStop'];
      for (const [seq, id] of service.hubs.entries()) {
        const hub = index.hubById.get(id)!;
        for (const text of placeTerms(hub)) {
          const score = text === term ? 0 : text.startsWith(term) ? 1 : text.includes(term) ? 2 : Infinity;
          if (score >= best) continue;
          best = score;
          hit = { stopId: routeStopId(service, seq, hub), stopSeq: seq + 1, name_en: hub.name_en, name_tc: hub.name_tc };
        }
        if (best === 0) break;
      }
      return hit;
    };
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
  const routeOnly = isBusQuery(query);
  const combined = routeOnly ? null : /^([a-z]{0,2}\d{1,3}[a-z]{0,2})\s+(.+)$/i.exec(raw);
  const text = combined?.[2] || raw;
  const normalized = normalizeSearch(text.replace(/(巴士|路|綫|線|线)$/, ''));
  const station = normalizeSearch(text).replace(/(站|station)$/, '') || normalized;
  const lineQuery = normalizeSearch(raw);
  if (!normalized) return [];
  return entries
    .flatMap(entry => {
      if (provider && entry.provider !== provider) return [];
      const code = entry.publicRoute.toLowerCase();
      if (combined && code !== combined[1]) return [];
      // Operator IDs and service_type numbers must not appear as bus numbers.
      const internal = entry.provider !== 'GMB' && entry.provider !== 'KMB'
        && [entry.route, entry.routeVariant || ''].some(value => normalizeSearch(value).includes(normalized));
      const exactLine = entry.provider === 'MTR' && [true, false].some(english =>
        normalizeSearch(railLineName(entry.publicRoute, english)) === lineQuery);
      const term = entry.provider === 'MTR' ? station : normalized;
      const score = code === normalized || exactLine ? 0
        : code.startsWith(normalized) ? 1
        : code.includes(normalized) ? 2
        : internal ? 3
        : entry.searchableText.includes(normalized) ? 4
        : entry.stopNames?.includes(term) ? 5 : Infinity;
      return Number.isFinite(score) ? [{entry, score, term}] : [];
    })
    .sort((left, right) =>
      left.score - right.score ||
      Number(Boolean(left.entry.routeVariant)) - Number(Boolean(right.entry.routeVariant)) ||
      (providerRank.get(left.entry.provider) ?? PROVIDERS.length) - (providerRank.get(right.entry.provider) ?? PROVIDERS.length) ||
      left.entry.key.localeCompare(right.entry.key)
    )
    .slice(0, limit)
    .map(({ entry, score, term }) => {
      if (score < 4 || !entry.stopNames?.includes(term) || routeOnly) return entry;
      const matchedStop = entry.findStop?.(term);
      return matchedStop ? { ...entry, matchedStop } : entry;
    });
}
