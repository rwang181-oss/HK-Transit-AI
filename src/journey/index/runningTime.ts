import type { IndexedRoute } from './types';

function timeBand(at: number) {
  const date = new Date(at + 480 * 60000);
  const hour = date.getUTCHours();
  if (hour < 6 || hour >= 20) return 5;
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return hour < 12 ? 3 : 4;
  return hour >= 7 && hour < 10 ? 0 : hour >= 16 && hour < 20 ? 2 : 1;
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
) {
  if (!route.intervals || !(to > from) || skipped?.some((s) => s > from && s < to)) return;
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
