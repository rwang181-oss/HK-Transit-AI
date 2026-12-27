import { mapWithConcurrency } from '../../utils/asyncPool';
import { estimateWalk } from './pedestrian';
import { priceJourney, interchangeWalk } from './timing';
import { applyJourneyPolicy } from '../planner/routePolicies';
import { combineServices, withJointDepartures } from './joint';
import { canWalk, walkingChoice } from './choices';
import type { JourneyPolicy } from '../model/types';
import type { ProviderId } from '../providers/types';
import { createRequestCache } from '../../utils/requestCache';
import { requestArrivals, validArrivals } from '../realtime/stopArrivals';
import { selectDepartureEstimate } from '../realtime/departureSelector';
import { loadTransitNetwork } from './loader';
import { planFastJourney } from './fastPlanner';
import { refineJourneyOptions, type RefineJourneyDependencies } from './refinePlanner';
import type { IndexedJourneyOption, JourneyIndexBundle, JourneyPoint } from './types';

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
  via?: string[];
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
  onWalkReady?: (walk: IndexedJourneyOption) => void;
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
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`ETA request failed: ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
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
    stopSeq,
    alightStopId
  ) => {
    const requestedAtMs = now();
    const fallbackHeadway = DEFAULT_WAIT_MINUTES[providerId];
    const unavailableFallback = () => {
      const selected = selectDepartureEstimate([], walkMinutes, fallbackHeadway);
      return {
        ...selected,
        status: 'unavailable' as const,
        departureAtMs: requestedAtMs + Math.round(selected.minutes * 60_000),
      };
    };

    if (!stopId) return unavailableFallback();

    try {
      // Both directions share a response. Each passenger still has a different walk to the platform.
      const query = {
        provider: providerId,
        route,
        bound,
        stopId,
        routeVariant: variant,
        stopSeq,
        alightStopId,
      };
      const key = [
        providerId,
        route,
        stopId,
        providerId === 'MTR' && !overrides.getProvider ? '' : variant,
        providerId === 'GMB' ? stopSeq : undefined,
      ].join(':');
      const etaRows = await departures.get(key, 15_000, async () =>
        overrides.getProvider
          ? (await overrides.getProvider(providerId)).fetchETA(stopId, route, variant)
          : requestArrivals(query, (url) => fetchJsonWithTimeout(fetchImpl, url))
      );
      const liveMinutes = validArrivals(etaRows, query, requestedAtMs).map(
        (row) => (Date.parse(row.eta) - requestedAtMs) / 60_000
      );
      const selected = selectDepartureEstimate(liveMinutes, walkMinutes, fallbackHeadway);
      return {
        ...selected,
        departureAtMs: requestedAtMs + Math.round(selected.minutes * 60_000),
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
  const midnight = Math.floor((now + offset) / day) * day - offset;
  const time = midnight + (Number(match[1]) * 60 + Number(match[2])) * 60000;
  return time < now ? time + day : time;
}

export function createProgressiveJourneySession(
  from: JourneyPoint,
  to: JourneyPoint,
  policy: JourneyPolicy,
  deps: ProgressivePlannerDeps = {}
): ProgressiveJourneySession {
  const loadIndex = deps.loadIndex || (() => loadTransitNetwork());
  const planFast =
    deps.planFast ||
    ((index, origin, destination, choice) =>
      planFastJourney(index, origin, destination, choice, { nowMs: deps.departureMs, via: deps.via }));
  const refine = deps.refine || refineJourneyOptions;
  const refinementDeps = {
    ...(deps.refinementDeps || createProductionRefinementDeps({ now: () => deps.departureMs ?? Date.now() })),
    ...(deps.departureMs != null && { now: () => deps.departureMs!, scheduled: true }),
    ...(deps.via && { via: deps.via }),
    ...(deps.onUpdate && { onUpdate: deps.onUpdate }),
    ...(deps.isActive && { isActive: deps.isActive }),
  };

  const indexPromise = loadIndex();
  const includeWalk = !deps.planFast && !deps.refine && !deps.via?.length && canWalk(from, to);
  const initial = indexPromise.then(async (index) => {
    const rows = planFast(index, from, to, policy);
    if (deps.planFast) return rows;
    const transit = combineServices(index, rows);
    if (!includeWalk) return transit;
    const walk = await walkingChoice(index, from, to, refinementDeps.now?.() ?? Date.now(), async (a, b) =>
      estimateWalk(a, b)
    );
    return applyJourneyPolicy([walk, ...transit], policy);
  });
  const refined = initial.then(async (initialOptions) => {
    // Give the consumer of `initial` a chance to render before Stage 2 starts.
    await Promise.resolve();
    const index = await indexPromise;
    if (deps.refine) return refine(index, initialOptions, from, to, policy, refinementDeps);
    const now = refinementDeps.now?.() ?? Date.now();
    const [rows, walk] = await Promise.all([
      refine(
        index,
        initialOptions.filter((o) => !o.walkOnly),
        from,
        to,
        policy,
        {
          ...refinementDeps,
          fetchDeparture: withJointDepartures(index, refinementDeps.fetchDeparture),
        }
      ),
      includeWalk
        ? walkingChoice(index, from, to, now, refinementDeps.routeWalking).then((row) => {
            if (deps.isActive?.() !== false) deps.onWalkReady?.(row);
            return row;
          })
        : undefined,
    ]);
    if (deps.isActive?.() === false) return [];
    return combineServices(index, applyJourneyPolicy(walk ? [walk, ...rows] : rows, policy));
  });

  // Both promises share the index failure. A caller may stop after initial rejects.
  void refined.catch(() => undefined);
  return { initial, refined };
}

// Reprice only visible choices. Reuse the routed walking legs instead of
// re-running the network search or changing the passenger's reading order.
export async function refreshJourneyTimes(
  rows: IndexedJourneyOption[],
  from: JourneyPoint,
  to: JourneyPoint,
  update: (id: string, value: IndexedJourneyOption | null) => void,
  active: () => boolean,
  deps: RefineJourneyDependencies = createProductionRefinementDeps(),
  load: () => Promise<JourneyIndexBundle> = loadTransitNetwork
) {
  const index = await load();
  const fetchNext = withJointDepartures(index, deps.fetchDeparture);
  const now = deps.now || Date.now;
  await mapWithConcurrency(rows, 4, async (row) => {
    if (!active()) return;
    if (row.walkOnly) {
      const delta = now() - row.departureAtMs;
      const w = row.arrivalWindow;
      update(row.id, {
        ...row,
        departureAtMs: row.departureAtMs + delta,
        arrivalWindow: {
          ...w,
          estimatedArrivalMs: w.estimatedArrivalMs + delta,
          earliestArrivalMs: w.earliestArrivalMs + delta,
          latestArrivalMs: w.latestArrivalMs + delta,
        },
      });
      return;
    }
    const rides = row.itinerary.legs.filter((l) => l.kind === 'ride');
    const first = rides[0];
    if (!first || !row.access || !row.egress) return;
    const time = now();
    const stopSeq = first.fromSeq == null ? undefined : first.fromSeq + 1;
    const departure =
      first.provider === 'LRT' || first.provider === 'PTRAM'
        ? undefined
        : await fetchNext(
            first.provider,
            first.route,
            first.bound,
            row.boardStopId,
            row.access.minutes,
            first.routeVariant,
            stopSeq,
            first.alightStopId
          );
    if (!active()) return;
    const transfers = rides
      .slice(1)
      .map(
        (leg, i) =>
          row.itinerary.legs.find(
            (t) => t.kind === 'transfer' && t.fromHubId === rides[i].toHubId && t.toHubId === leg.fromHubId
          )?.walk ?? interchangeWalk(index, rides[i], leg)
      );
    update(
      row.id,
      priceJourney(index, from, to, rides, time, {
        access: row.access,
        egress: row.egress,
        transfers,
        departure,
      })
    );
  });
}
