import stations from '../../data/mtr_stations.json';

// The MTR API returns Hong Kong wall time without a timezone designator.
export function mtrDepartureTime(row: { time?: string; valid?: string }): string {
  const time = row.time?.trim();
  if (!time || row.valid === 'N') return '';
  const iso = time.replace(' ', 'T');
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(iso) ? iso + '+08:00' : iso;
}

const names = new Map(stations.map(stop => [stop.code, stop]));
export function stationName(code: string, english: boolean) {
  const stop = names.get(code);
  return stop ? english ? stop.en : stop.tc : code;
}

const patterns = new Map<string, string[]>();
for (const stop of stations) {
  const key = stop.line + ':' + stop.dir;
  if (!patterns.has(key)) patterns.set(key, []);
  patterns.get(key)!.push(stop.code);
}

/** Shared track accepts either branch only if the train reaches the requested alighting station. */
export function trainServes(
  line: string, bound: 'O' | 'I', variant: string | undefined, boarding: string,
  trainDestination?: string, alighting?: string
) {
  const direction = bound === 'O' ? 'UT' : 'DT';
  const selected = patterns.get(line + ':' + (variant || direction));
  const branch = line === 'EAL' || line === 'TKL';
  if (!trainDestination) return !branch;
  if (!selected) return false;
  const target = alighting || (branch ? selected[selected.length - 1] : trainDestination);
  for (const [key, stops] of patterns) {
    if (!key.startsWith(line + ':') || !key.endsWith(direction)) continue;
    const from = stops.indexOf(boarding);
    const to = stops.indexOf(target);
    if (from >= 0 && to > from && stops.indexOf(trainDestination) >= to) return true;
  }
  return false;
}
