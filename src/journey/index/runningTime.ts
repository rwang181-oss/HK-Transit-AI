import publishedRailTimes from '../../data/mtr_ride_times.json';
import { routeStopId } from './itinerary';
import type { IndexedRoute, JourneyIndexBundle } from './types';

// Published platform-to-platform durations include a different dwell allowance
// from a sum of adjacent departures, especially at the airport. Keep the OD
// lookup separate from the cumulative profile used for candidate discovery.
function railRunningTime(index: JourneyIndexBundle, route: IndexedRoute, from: number, to: number) {
  const lookup = publishedRailTimes[route.route as keyof typeof publishedRailTimes];
  if (lookup && !('historicalEstimate' in lookup)) {
    const code = (seq: number) => index.hubById.get(route.hubs[seq])?.members
      .find(member => member.provider === 'MTR')?.stopId;
    const a = code(from), b = code(to);
    const table: Record<string, number> = lookup.minutes;
    const published = table[a + '-' + b] ?? table[b + '-' + a];
    if (published) return { minutes: published, uncertainty: 1 };
  }

  // Compare complete, monotonic first/last train runs to the same terminus.
  // An intermediate start, a branch or a long hold invalidates that sample.
  // Avoid a correction based on one train or two inconsistent observations.
  if (!route.railHours || to - from < 2) return;
  const base = route.cumulativeMinutes[to] - route.cumulativeMinutes[from];
  for (const [end, first, last] of route.railHours[from] || []) {
    if (end <= to) continue;
    let a = first, b = last;
    let valid = true;
    for (let i = from + 1; i <= to; i++) {
      const row = route.railHours[i]?.find(([terminus]) => terminus === end);
      const segment = route.cumulativeMinutes[i] - route.cumulativeMinutes[i - 1];
      if (!row || row[1] <= a || row[2] <= b ||
        Math.abs(row[1] - a - segment) > 1.5 || Math.abs(row[2] - b - segment) > 1.5) {
        valid = false;
        break;
      }
      a = row[1];
      b = row[2];
    }
    if (valid && Math.abs((a - first) - (b - last)) <= 1) {
      const minutes = (a - first + b - last) / 2;
      if (Math.abs(minutes - base) <= 2) return { minutes, uncertainty: Math.max(1, Math.abs(minutes - base)) };
    }
  }
}

function timeBand(at: number) {
  const date = new Date(at + 480 * 60000);
  const hour = date.getUTCHours();
  if (hour < 6 || hour >= 20) return 5;
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return hour < 12 ? 3 : 4;
  return hour >= 7 && hour < 10 ? 0 : hour >= 16 && hour < 20 ? 2 : 1;
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

// HK Bus ETA reports one shared interval per directed stop-ID pair. Other
// routes supply independent timetable checks, not extra observed samples.
function directInterval(index: JourneyIndexBundle, route: IndexedRoute, a: number, b: number, band: number) {
  const start = index.hubById.get(route.hubs[a]), end = index.hubById.get(route.hubs[b]);
  if (!start || !end || start === end) return;
  const first = routeStopId(route, a, start), last = routeStopId(route, b, end);
  if (!first || !last || first === last) return;
  const profiles = new Map<string, { minutes: number; factor: number }>();
  let sample: number | undefined;
  for (const { routeKey, seq } of start.services) {
    const other = index.routes[routeKey];
    if (!other?.intervals || other.provider !== route.provider || other.route === route.route ||
        other.hubs[seq + 1] !== end.id || routeStopId(other, seq, start) !== first ||
        routeStopId(other, seq + 1, end) !== last ||
        !other.windows?.some(w => !w[4]?.includes(seq) && !w[4]?.includes(seq + 1))) continue;
    const seconds = other.intervals[0][seq];
    const factor = other.intervals[1][band] / 100;
    const minutes = other.cumulativeMinutes[seq + 1] - other.cumulativeMinutes[seq];
    if (!(seconds >= 10 && seconds <= 3600 && minutes > 0 && factor >= 0.8 && factor <= 1.25)) continue;
    if (sample != null && sample !== seconds) return;
    sample = seconds;
    profiles.set(other.route, { minutes, factor });
  }
  if (!sample || profiles.size < 2) return;
  const checks = [...profiles.values()];
  const typical = median(checks.map(p => p.minutes));
  if (sample / 60 < typical / 2 || sample / 60 > 2 * typical) return;
  return sample / 60 * median(checks.map(p => p.factor));
}

// A merged stop list can include multiple side trips. Reweight only the
// verified bypasses, preserving the published total and untouched branches.
function skippedRunningTime(
  index: JourneyIndexBundle, route: IndexedRoute, from: number, to: number, at: number, skipped: number[],
) {
  const profile = route.cumulativeMinutes;
  const omitted = new Set(skipped);
  if (omitted.has(from) || omitted.has(to)) return;
  const band = timeBand(at);
  let saving = 0, rideSaving = 0;
  let ordinary = profile[profile.length - 1], rideOrdinary = profile[to] - profile[from];
  for (let a = 0; a < profile.length - 1; a++) {
    if (omitted.has(a) || !omitted.has(a + 1)) continue;
    let b = a + 2;
    while (omitted.has(b)) b++;
    if (b >= profile.length) break;
    const scheduled = profile[b] - profile[a];
    const inside = from <= a && b <= to;
    ordinary -= scheduled;
    if (inside) rideOrdinary -= scheduled;
    const observed = directInterval(index, route, a, b, band);
    if (observed == null || observed >= scheduled) continue;
    saving += scheduled - observed;
    if (inside) rideSaving += scheduled - observed;
  }
  if (!rideSaving || !(ordinary > 0) || saving > ordinary * 0.5) return;
  const adjustment = rideSaving - saving * Math.max(0, rideOrdinary) / ordinary;
  return { minutes: Math.max(1, profile[to] - profile[from] - adjustment), uncertainty: Math.abs(adjustment) };
}

// GTFS still determines when a service can be boarded. For the ride itself,
// compare the same directed stop pairs at the time the passenger boards.
// Always start from the original profile, never an already adjusted ride.
export function estimateRunningTime(
  route: IndexedRoute,
  from: number,
  to: number,
  at: number,
  skipped?: number[],
  index?: JourneyIndexBundle,
) {
  if (route.provider === 'MTR' && index && to > from) return railRunningTime(index, route, from, to);
  if (!(to > from)) return;
  if (skipped?.some(s => s > from && s < to))
    return index && route.provider === 'CTB' ? skippedRunningTime(index, route, from, to, at, skipped) : undefined;
  if (!route.intervals) return;
  const [seconds, factors, allowance] = route.intervals;
  const profile = route.cumulativeMinutes;
  const scheduled = profile[to] - profile[from];
  const factor = factors[timeBand(at)] / 100;
  if (!Number.isFinite(scheduled) || !(scheduled > 0) || !(factor >= 0.8 && factor <= 1.25)) return;
  let covered = 0,
    observed = 0,
    buffer = 0;
  for (let i = from; i < to; i++) {
    const sample = seconds[i];
    if (!(sample >= 10 && sample <= 3600)) continue;
    covered += profile[i + 1] - profile[i];
    buffer += (allowance?.[i] || 0) / 60;
    observed += (sample * factor) / 60;
  }
  if (covered < scheduled * 0.6) return;
  // ETA differences are noisy, especially when an operator rounds its
  // predictions or successive vehicles are confused. Conflicting sources
  // increase the arrival range rather than replacing the road profile.
  const difference = observed - covered;
  const typical = observed / factor;
  const consistency = Math.max(0, 1 - Math.abs(typical - covered) / (covered * 0.4));
  const weight = (0.8 * consistency * covered) / scheduled;
  const blended = scheduled + weight * difference;
  // Split the difference with the unscaled running profile if the
  // published duration includes extra time across the entire route.
  // As traffic increases the observed profile gets more weight.
  const roadShare = Math.max(0, Math.min(0.65, (1.25 - factor) * 2.5));
  const lower = Math.max(scheduled * 0.7, scheduled - buffer);
  const minutes = buffer ? blended + (lower - blended) * roadShare : blended;
  return {
    minutes: Math.max(1, minutes),
    uncertainty: Math.max(
      Math.abs(scheduled - minutes),
      Math.min(scheduled * 0.35, Math.abs(difference) * (1 - weight)),
    ),
  };
}
