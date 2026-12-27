export function formatMinutesLeft(etaTimestamp: string, now = Date.now()): number | null {
  const diff = Date.parse(etaTimestamp) - now;
  return Number.isFinite(diff) && diff >= 0 ? Math.floor(diff / 60_000) : null;
}

export function formatDistance(meters: number): string {
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}
