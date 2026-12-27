import { createRequestCache } from '../../utils/requestCache';
import { fetchGmbStopEta } from '../providers/gmbParser';
import { parseKmbServiceType } from '../providers/kmbServiceVariant';
import { mtrDepartureTime, trainServes } from '../providers/mtrTime';
import type { ETA, ProviderId } from '../providers/types';

export interface ArrivalQuery {
  provider: ProviderId;
  route: string;
  bound: 'O' | 'I';
  routeVariant?: string;
  stopId: string;
  /** One-based stop position. A loop can call at the same pole twice. */
  stopSeq?: number;
  alightStopId?: string;
}

export function supportsArrivals(provider: ProviderId) {
  return provider !== 'LRT' && provider !== 'PTRAM';
}

type RawDeparture = {
  eta: string;
  bound?: 'O' | 'I';
  destCode?: string;
  stopSeq?: number;
  dataTimestamp?: string;
};

export function validArrivals<T extends RawDeparture>(rows: T[], query: ArrivalQuery, nowMs: number): T[] {
  return rows
    .filter((row) => {
      if (!row.eta || !(Date.parse(row.eta) >= nowMs)) return false;
      // Ignore predictions generated more than four polling cycles ago, even if their ETA is future.
      if (row.dataTimestamp && !(Date.parse(row.dataTimestamp) >= nowMs - 120_000)) return false;
      if (row.bound && row.bound !== query.bound) return false;
      if (query.stopSeq && row.stopSeq && query.stopSeq !== row.stopSeq) return false;
      return (
        query.provider !== 'MTR' ||
        trainServes(
          query.route,
          query.bound,
          query.routeVariant,
          query.stopId,
          row.destCode,
          query.alightStopId
        )
      );
    })
    .sort((a, b) => Date.parse(a.eta) - Date.parse(b.eta));
}

type Request = (url: string) => Promise<unknown>;
type BusArrival = {
  eta?: string;
  dir?: 'O' | 'I';
  seq?: string | number;
  route?: string;
  stop?: string;
  service_type?: string | number;
  data_timestamp?: string;
  dest_tc?: string;
  dest_en?: string;
};
type Train = { time?: string; valid?: string; dest?: string };

/** Decode the shared response before filtering each passenger's branch, direction and stop. */
export async function requestArrivals(query: ArrivalQuery, request: Request): Promise<ETA[]> {
  const { provider, route, stopId, stopSeq, routeVariant } = query;
  if (!supportsArrivals(provider)) return [];
  if (provider === 'GMB') {
    return stopSeq ? fetchGmbStopEta(request, route, stopId, stopSeq) : [];
  }
  const id = encodeURIComponent(stopId);
  const code = encodeURIComponent(route);
  if (provider === 'MTR') {
    const payload = (await request(
      'https://rt.data.gov.hk/v1/transport/mtr/getSchedule.php?line=' + code + '&sta=' + id
    )) as { status?: number; curr_time?: string; data?: Record<string, { UP?: Train[]; DOWN?: Train[] }> };
    if (payload.status === 0) throw new Error('MTR schedule unavailable');
    const dataTimestamp = mtrDepartureTime({ time: payload.curr_time });
    const block = payload.data?.[route + '-' + stopId];
    return (['UP', 'DOWN'] as const).flatMap((direction) =>
      (block?.[direction] || []).map((train) => ({
        provider,
        route,
        stopId,
        bound: direction === 'UP' ? ('O' as const) : ('I' as const),
        eta: mtrDepartureTime(train),
        destCode: train.dest,
        dataTimestamp,
      }))
    );
  }
  const service = parseKmbServiceType(routeVariant);
  const url =
    provider === 'KMB'
      ? 'https://data.etabus.gov.hk/v1/transport/kmb/eta/' + id + '/' + code + '/' + service
      : 'https://rt.data.gov.hk/v2/transport/citybus/eta/ctb/' + id + '/' + code;
  const payload = (await request(url)) as { data?: BusArrival[] };
  if (!Array.isArray(payload.data)) throw new Error('Invalid arrival data');
  return payload.data.flatMap((row) => {
    if (!row.eta || !row.dir || (row.route && row.route !== route) || (row.stop && row.stop !== stopId))
      return [];
    if (provider === 'KMB' && row.service_type && Number(row.service_type) !== service) return [];
    return [
      {
        provider,
        route,
        stopId,
        bound: row.dir,
        eta: row.eta,
        stopSeq: Number(row.seq) || undefined,
        dataTimestamp: row.data_timestamp,
        dest_en: row.dest_en,
        dest_tc: row.dest_tc,
      },
    ];
  });
}

const requests = createRequestCache();
const waiting: Array<() => void> = [];
let active = 0;

// Nearby can show dozens of services at once. Share the same URL and bound network concurrency.
async function requestJson(url: string, fresh: boolean) {
  return requests.get(
    url,
    8_000,
    async () => {
      if (active >= 6) await new Promise<void>((resolve) => waiting.push(resolve));
      else active++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8_000);
      try {
        const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Arrival request failed ' + response.status);
        return await response.json();
      } finally {
        clearTimeout(timer);
        const next = waiting.shift();
        if (next) next();
        else active--;
      }
    },
    fresh
  );
}

export async function fetchStopArrivals(query: ArrivalQuery, fresh = false): Promise<ETA[]> {
  return validArrivals(await requestArrivals(query, (url) => requestJson(url, fresh)), query, Date.now());
}
