export interface LocationPosition {
  lat: number;
  lng: number;
}

export interface LocationSample {
  position: LocationPosition;
  accuracyMeters: number | null;
  speedMps: number | null;
  timestampMs: number;
}

const LAST_KNOWN_MAX_AGE_MS = 60_000;
const LAST_KNOWN_MAX_ACCURACY_METERS = 100;

export function isUsableLocationSample(
  sample: LocationSample | null,
  nowMs = Date.now()
): sample is LocationSample & { accuracyMeters: number } {
  if (!sample) return false;
  const ageMs = nowMs - sample.timestampMs;
  const accuracy = sample.accuracyMeters;
  const { lat, lng } = sample.position;
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 &&
    ageMs >= 0 && ageMs <= LAST_KNOWN_MAX_AGE_MS &&
    typeof accuracy === 'number' && accuracy >= 0 && accuracy <= LAST_KNOWN_MAX_ACCURACY_METERS;
}
