import type { ETA } from './types';

export interface GmbEtaFilter {
  routeId?: string;
  routeSeq?: number;
  stopSeq?: number;
}

export interface ParsedGmbEta {
  eta: string;
  remarks_en: string;
  remarks_tc: string;
}

function sameNumber(value: unknown, expected: number | undefined): boolean {
  if (expected == null) return true;
  return Number(value) === expected;
}

export function parseGmbEtaResponse(
  payload: any,
  filter: GmbEtaFilter = {}
): ParsedGmbEta[] {
  const blocks = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.data?.route_stops)
      ? payload.data.route_stops
      : payload?.data && typeof payload.data === 'object'
        ? [payload.data]
        : [];

  const result: ParsedGmbEta[] = [];
  for (const block of blocks) {
    if (filter.routeId != null && block?.route_id != null && String(block.route_id) !== String(filter.routeId)) continue;
    if (block?.route_seq != null && !sameNumber(block.route_seq, filter.routeSeq)) continue;
    if (block?.stop_seq != null && !sameNumber(block.stop_seq, filter.stopSeq)) continue;
    if (block?.enabled === false) continue;

    const etaRows = Array.isArray(block?.eta) ? block.eta : [];
    for (const etaRow of etaRows) {
      const eta = String(etaRow?.timestamp || etaRow?.eta || etaRow?.eta_timestamp || '');
      if (!eta) continue;
      result.push({
        eta,
        remarks_en: String(etaRow?.remarks_en || ''),
        remarks_tc: String(etaRow?.remarks_tc || ''),
      });
    }
  }
  return result;
}

// A loop can visit the same pole twice. Query the actual position in the
// selected direction, and reject stale stop lists after a route change.
export async function fetchGmbStopEta(
  request: (url: string) => Promise<unknown>, route: string, stopId: string, stopSeq: number
): Promise<ETA[]> {
  const key = /~(\d+)-([OI])$/.exec(route);
  if (!key || !Number.isSafeInteger(stopSeq) || stopSeq < 1) return [];
  const [, routeId, bound] = key;
  const routeSeq = bound === 'I' ? 2 : 1;
  const response = await request(
    'https://data.etagmb.gov.hk/eta/route-stop/' + routeId + '/' + routeSeq + '/' + stopSeq
  ) as { generated_timestamp?: string; data?: { stop_id?: number | string } };
  if (response?.data?.stop_id != null && String(response.data.stop_id) !== stopId) return [];
  return parseGmbEtaResponse(response, { routeId, routeSeq, stopSeq }).map(row => ({
    route, bound: bound === 'I' ? 'I' : 'O', stopId, eta: row.eta, provider: 'GMB',
    remark_en: row.remarks_en, remark_tc: row.remarks_tc, stopSeq, dataTimestamp: response?.generated_timestamp,
  }));
}
