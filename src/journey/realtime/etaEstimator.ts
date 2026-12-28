import type { JourneyArrivalWindow } from '@/src/journey/model/types';

export interface WalkingSpeedState {
  /** Smoothed planning pace, never a measurement for display. */
  speedMps: number;
  measuredMps: number | null;
  acceptedSamples: number;
  lastTimestampMs: number | null;
}

export interface WalkingSpeedSample {
  speedMps: number | null;
  accuracyMeters: number | null;
  timestampMs: number;
}

const DEFAULT_SPEED_MPS = 1.25;
const MIN_WALKING_SPEED_MPS = 0.45;
const MAX_WALKING_SPEED_MPS = 2.8;
const MAX_ACCURACY_METERS = 65;
const SPEED_MAX_AGE_MS = 15_000;
const SMOOTHING_ALPHA = 0.32;

export function createWalkingSpeedState(initialSpeedMps = DEFAULT_SPEED_MPS): WalkingSpeedState {
  return {
    speedMps: Math.min(MAX_WALKING_SPEED_MPS, Math.max(MIN_WALKING_SPEED_MPS, initialSpeedMps)),
    measuredMps: null,
    acceptedSamples: 0,
    lastTimestampMs: null,
  };
}

export function freshWalkingSpeed(state: WalkingSpeedState, nowMs: number): WalkingSpeedState {
  if (state.lastTimestampMs == null) return state;
  const age = nowMs - state.lastTimestampMs;
  return age >= 0 && age <= SPEED_MAX_AGE_MS ? state : createWalkingSpeedState();
}

export function updateWalkingSpeed(
  state: WalkingSpeedState,
  sample: WalkingSpeedSample
): WalkingSpeedState {
  const { speedMps: speed, accuracyMeters: accuracy, timestampMs } = sample;
  if (!Number.isFinite(timestampMs) ||
      (state.lastTimestampMs != null && timestampMs <= state.lastTimestampMs)) return state;
  const measuredMps = speed != null && Number.isFinite(speed) && speed >= 0 &&
    speed <= MAX_WALKING_SPEED_MPS && accuracy != null && accuracy >= 0 &&
    accuracy <= MAX_ACCURACY_METERS ? speed : null;
  // A stop is a real reading. Neither a stop nor an unknown speed predicts the pace after resuming.
  if (measuredMps == null || measuredMps < MIN_WALKING_SPEED_MPS) {
    return { ...createWalkingSpeedState(), measuredMps, lastTimestampMs: timestampMs };
  }

  const prior = freshWalkingSpeed(state, timestampMs);
  return {
    speedMps: prior.speedMps * (1 - SMOOTHING_ALPHA) + measuredMps * SMOOTHING_ALPHA,
    measuredMps,
    acceptedSamples: prior.acceptedSamples + 1,
    lastTimestampMs: timestampMs,
  };
}

export function estimateRemainingWalkMinutes(
  remainingMeters: number,
  walkingSpeedMps: number
): number {
  if (remainingMeters <= 0) return 0;
  const bounded = Math.min(MAX_WALKING_SPEED_MPS, Math.max(MIN_WALKING_SPEED_MPS, walkingSpeedMps));
  return remainingMeters / bounded / 60;
}

export interface RecalculateJourneyEtaInput {
  nowMs: number;
  remainingWalkMeters: number;
  plannedWalkMinutes?: number;
  walkingSpeedMps: number;
  remainingWaitMinutes: number;
  remainingRideMinutes: number;
  transferBufferMinutes: number;
  hasLiveSpeed?: boolean;
}

export function recalculateJourneyEta(input: RecalculateJourneyEtaInput): JourneyArrivalWindow {
  const walkingMinutes = input.plannedWalkMinutes ?? estimateRemainingWalkMinutes(
    Math.max(0, input.remainingWalkMeters),
    input.walkingSpeedMps
  );
  const remainingMinutes = Math.max(
    0,
    walkingMinutes +
      Math.max(0, input.remainingWaitMinutes) +
      Math.max(0, input.remainingRideMinutes) +
      Math.max(0, input.transferBufferMinutes)
  );
  const uncertainty = Math.max(2, Math.min(12, remainingMinutes * (input.hasLiveSpeed ? 0.12 : 0.2)));
  const estimatedArrivalMs = input.nowMs + remainingMinutes * 60_000;

  return {
    remainingMinutes: Math.round(remainingMinutes),
    estimatedArrivalMs,
    earliestArrivalMs: estimatedArrivalMs - uncertainty * 60_000,
    latestArrivalMs: estimatedArrivalMs + uncertainty * 60_000,
    confidence: input.hasLiveSpeed ? 'live' : 'estimated',
  };
}
