import type { JourneyPolicy } from '../model/types';
import type { ProviderId } from '../providers/types';
import { createRequestCache } from '../../utils/requestCache';
import { fetchGmbStopEta } from '../providers/gmbParser';
import { mtrDepartureTime } from '../providers/mtrTime';
import { parseKmbServiceType } from '../providers/kmbServiceVariant';
import { selectDepartureEstimate } from '../realtime/departureSelector';
import { loadTransitNetwork } from './loader';
import { planFastJourney } from './fastPlanner';
import {
  refineJourneyOptions,
  type RefineJourneyDependencies,
} from './refinePlanner';
import type {
  IndexedJourneyOption,
  JourneyIndexBundle,
  JourneyPoint,
} from './types';

const DEFAULT_WAIT_MINUTES: Record<ProviderId, number> = {
  KMB: 8,
  CTB: 8,
  GMB: 10,
  MTR: 4,
  LRT: 5,
  PTRAM: 8,
};

interface LightweightEtaRow {
  bound?: 'O' | 'I';
  eta: string;
}

interface EtaProviderLike {
  fetchETA(stopId: string, route: string, variant?: string): Promise<LightweightEtaRow[]>;
}

export interface ProgressiveJourneySession {
  initial: Promise<IndexedJourneyOption[]>;
  refined: Promise<IndexedJourneyOption[]>;
}

export interface ProgressivePlannerDeps {
  via?:string[];
  departureMs?: number;
  loadIndex?: () => Promise<JourneyIndexBundle>;
  planFast?: (
    index: JourneyIndexBundle,
    from: JourneyPoint,
    to: JourneyPoint,
    policy: JourneyPolicy
  ) => IndexedJourneyOption[];
  refine?: (
    index: JourneyIndexBundle,
    initial: IndexedJourneyOption[],
    from: JourneyPoint,
    to: JourneyPoint,
    policy: JourneyPolicy,
    deps: RefineJourneyDependencies
  ) => Promise<IndexedJourneyOption[]>;
  refinementDeps?: RefineJourneyDependencies;
  onUpdate?: RefineJourneyDependencies['onUpdate'];
  isActive?: RefineJourneyDependencies['isActive'];
}

export interface ProductionRefinementOverrides {
  routeWalking?: RefineJourneyDependencies['routeWalking'];
  getProvider?: (providerId: ProviderId) => Promise<EtaProviderLike>;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

async function fetchJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs = 7_000
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      cache: 'default',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`ETA request failed: ${response.status}`);
    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLightweightEta(
  fetchImpl: typeof fetch,
  providerId: ProviderId,
  stopId: string,
  route: string,
  variant?: string,
  stopSeq?: number
): Promise<LightweightEtaRow[]> {
  if (providerId === 'KMB') {
    const payload = await fetchJsonWithTimeout(
      fetchImpl,
      `https://data.etabus.gov.hk/v1/transport/kmb/eta/${encodeURIComponent(stopId)}/${encodeURIComponent(route)}/${parseKmbServiceType(variant)}`
    ) as { data?: Array<{ eta?: string; dir?: 'O' | 'I' }> };
    return (payload.data || [])
      .filter((row) => Boolean(row.eta))
      .map((row) => ({ eta: row.eta!, bound: row.dir }));
  }

  if (providerId === 'CTB') {
    const payload = await fetchJsonWithTimeout(
      fetchImpl,
      `https://rt.data.gov.hk/v2/transport/citybus/eta/ctb/${encodeURIComponent(stopId)}/${encodeURIComponent(route)}`
    ) as { data?: Array<{ eta?: string; dir?: 'O' | 'I' }> };
    return (payload.data || [])
      .filter((row) => Boolean(row.eta))
      .map((row) => ({ eta: row.eta!, bound: row.dir }));
  }

  if (providerId === 'MTR') {
    const payload = await fetchJsonWithTimeout(
      fetchImpl,
      `https://rt.data.gov.hk/v1/transport/mtr/getSchedule.php?line=${encodeURIComponent(route)}&sta=${encodeURIComponent(stopId)}`
    ) as {
      data?: Record<string, { UP?: Array<{ time?: string; valid?: string }>; DOWN?: Array<{ time?: string; valid?: string }> }>;
    };
    const block = payload.data?.[`${route}-${stopId}`];
    return [
      ...(block?.UP || []).map(mtrDepartureTime).filter(Boolean).map((eta) => ({ eta, bound: 'O' as const })),
      ...(block?.DOWN || []).map(mtrDepartureTime).filter(Boolean).map((eta) => ({ eta, bound: 'I' as const })),
    ];
  }

  if (providerId === 'GMB' && stopSeq) {
    return fetchGmbStopEta(url => fetchJsonWithTimeout(fetchImpl, url), route, stopId, stopSeq);
  }
  throw new Error('Missing boarding sequence');
}

/**
 * Create Stage-2-only network adapters. Constructing these adapters performs
 * no network request and imports no raw provider topology. Walking and ETA are
 * touched only after the Stage-1 promise has resolved.
 */
export function createProductionRefinementDeps(
  overrides: ProductionRefinementOverrides = {}
): RefineJourneyDependencies {
  const now = overrides.now || Date.now;
  const fetchImpl = overrides.fetchImpl || fetch;
  const departures = createRequestCache({ now });
  const routeWalking: RefineJourneyDependencies['routeWalking'] =
    overrides.routeWalking ||
    (async (from, to, atMs) => {
      const { walkingRouter } = await import('../walking/walkingRouter');
      return walkingRouter.route(from, to, atMs ?? now());
    });

  const fetchDeparture: RefineJourneyDependencies['fetchDeparture'] = async (
    providerId,
    route,
    bound,
    stopId,
    walkMinutes,
    variant,
    stopSeq
  ) => {
    const requestedAtMs = now();
    const fallbackHeadway = DEFAULT_WAIT_MINUTES[providerId];
    const unavailableFallback = () => {
      const selected = selectDepartureEstimate([], walkMinutes, fallbackHeadway);
      return {
        ...selected,
        status: 'unavailable' as const,
        departureAtMs: requestedAtMs + selected.minutes * 60_000,
      };
    };

    if (!stopId) return unavailableFallback();

    try {
      // Both directions share a response. Each passenger still has a different walk to the platform.
      const key = [providerId, route, stopId, providerId === 'MTR' ? '' : variant, stopSeq].join(':');
      const etaRows = await departures.get(key, 15_000, async () => overrides.getProvider
        ? (await overrides.getProvider(providerId)).fetchETA(stopId, route, variant)
        : fetchLightweightEta(fetchImpl, providerId, stopId, route, variant, stopSeq));
      const liveMinutes = etaRows
        .filter((row) => !row.bound || row.bound === bound)
        .map((row) => Math.ceil((new Date(row.eta).getTime() - requestedAtMs) / 60_000))
        .filter((minutes) => Number.isFinite(minutes) && minutes >= 0)
        .sort((a, b) => a - b);
      const selected = selectDepartureEstimate(liveMinutes, walkMinutes, fallbackHeadway);
      return {
        ...selected,
        departureAtMs: requestedAtMs + selected.minutes * 60_000,
      };
    } catch {
      return unavailableFallback();
    }
  };

  return { routeWalking, fetchDeparture };
}

// A clock entry refers to the next occurrence in Hong Kong, independent of
// the device time zone. A scheduled trip never consumes current vehicle ETAs.
export function nextHongKongDeparture(input: string, now = Date.now()): number | null {
  const match = /^([01]?\d|2[0-3]):?([0-5]\d)$/.exec(input.trim().normalize('NFKC'));
  if (!match) return null;
  const offset = 8 * 3600000;
  const day = 24 * 3600000;
  const midnight = Math.floor((now + offset) / day)*day - offset;
  const time = midnight + (Number(match[1])*60 + Number(match[2])) * 60000;
  return time < now ? time + day : time;
}

export function createProgressiveJourneySession(
  from: JourneyPoint,
  to: JourneyPoint,
  policy: JourneyPolicy,
  deps: ProgressivePlannerDeps = {}
): ProgressiveJourneySession {
  const loadIndex = deps.loadIndex || (() => loadTransitNetwork());
  const planFast = deps.planFast || ((index, origin, destination, choice) =>
    planFastJourney(index, origin, destination, choice, { nowMs: deps.departureMs, via:deps.via }));
  const refine = deps.refine || refineJourneyOptions;
  const refinementDeps = {
    ...(deps.refinementDeps || createProductionRefinementDeps({now:()=>deps.departureMs??Date.now()})),
    ...(deps.departureMs != null && { now: () => deps.departureMs!, scheduled: true }),
    ...(deps.via && {via:deps.via}),
    ...(deps.onUpdate && { onUpdate: deps.onUpdate }),
    ...(deps.isActive && { isActive: deps.isActive }),
  };

  const indexPromise = loadIndex();
  const initial = indexPromise.then((index) => planFast(index, from, to, policy));
  const refined = initial.then(async (initialOptions) => {
    // Give the consumer of `initial` a chance to render before Stage 2 starts.
    await Promise.resolve();
    const index = await indexPromise;
    return refine(index, initialOptions, from, to, policy, refinementDeps);
  });

  // Both promises share the index failure. A caller may stop after initial rejects.
  void refined.catch(() => undefined);
  return { initial, refined };
}
