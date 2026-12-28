import { create } from 'zustand';
import { isUsableLocationSample } from '../journey/realtime/locationQuality';
import { useLocationStore, type LocationSample, type LocationStatus } from './locationStore';
import type { IndexedJourneyOption as NavigationJourneyOption, JourneyPoint as TripPoint } from '@/src/journey/index/types';
import {
  createWalkingSpeedState,
  estimateRemainingWalkMinutes,
  freshWalkingSpeed,
  recalculateJourneyEta,
  updateWalkingSpeed,
  type WalkingSpeedState,
} from '@/src/journey/realtime/etaEstimator';
import {
  estimateDynamicDeparture,
  remainingRideMinutes,
} from '@/src/journey/realtime/navigationTiming';
import { haversineMeters } from '@/src/journey/graph/travelTime';
import type { JourneyArrivalWindow } from '@/src/journey/model/types';
import {
  remainingFootpathMeters,
  advanceNavigationProgress,
  resolveRemainingNavigationSegments,
  resolveNavigationTarget,
  type NavigationPhase,
} from '@/src/journey/realtime/navigationProgress';

export type { NavigationPhase } from '@/src/journey/realtime/navigationProgress';

type EtaStatus = NavigationJourneyOption['waitStatus'];

interface DepartureBatch {
  times: number[];
  updatedAt: number;
}

interface NavigationState {
  phase: NavigationPhase;
  activeLegIndex: number;
  phaseStartedAtMs: number | null;
  option: NavigationJourneyOption | null;
  destination: TripPoint | null;
  currentPosition: { lat: number; lng: number } | null;
  speed: WalkingSpeedState;
  liveArrival: JourneyArrivalWindow | null;
  liveWaitMinutes: number;
  liveCatchable: boolean;
  liveDepartureStatus: EtaStatus;
  error: string | null;
  start: (option: NavigationJourneyOption, destination: TripPoint) => Promise<void>;
  stop: () => void;
  retryLocation: () => Promise<void>;
  advancePhase: () => void;
  tick: () => void;
  setDepartures: (departures: number[]) => void;
}

interface LiveTiming {
  arrival: JourneyArrivalWindow;
  waitMinutes: number;
  catchable: boolean;
  departureStatus: EtaStatus;
}

let unsubscribeLocation: (() => void) | null = null;
let navigationGeneration = 0;
const TRANSFER_HEADWAY_MINUTES: Record<string, number> = {
  KMB: 8,
  CTB: 8,
  GMB: 10,
  MTR: 4,
  LRT: 5,
  PTRAM: 8,
};

function navigationErrorForLocationStatus(status: LocationStatus): string | null {
  if (status === 'denied') return 'locationPermissionDenied';
  if (status === 'timedOut') return 'locationTimedOut';
  if (status === 'unavailable') return 'locationUnavailable';
  if (status === 'failed') return 'locationTrackingFailed';
  return null;
}

function activeWalk(option: NavigationJourneyOption, phase: NavigationPhase, activeLegIndex: number) {
  if (phase === 'walkingToDestination') return option.egress;
  if (phase === 'walkingToTransit') return option.access;
  if (phase !== 'walkingTransfer') return undefined;
  const legs = option.itinerary.legs;
  const next = legs.filter(l=>l.kind==='ride')[activeLegIndex];
  return legs[legs.findIndex(leg=>leg===next)-1]?.walk;
}

function calculateLiveTiming(
  phase: NavigationPhase,
  activeLegIndex: number,
  phaseStartedAtMs: number,
  option: NavigationJourneyOption,
  destination: TripPoint,
  position: { lat: number; lng: number } | null,
  speed: WalkingSpeedState,
  nowMs: number,
  predictions: DepartureBatch | null
): LiveTiming {
  const segment = resolveRemainingNavigationSegments(
    { phase, activeLegIndex },
    option.itinerary.legs
  );
  const rideLegs = option.itinerary.legs.filter((leg) => leg.kind === 'ride');
  const currentRide = rideLegs[activeLegIndex];
  const previousRide = rideLegs[activeLegIndex - 1];
  const transferCoordinatesAreValid = previousRide && currentRide &&
    Number.isFinite(previousRide.toLat) && Number.isFinite(previousRide.toLng) &&
    Number.isFinite(currentRide.fromLat) && Number.isFinite(currentRide.fromLng) &&
    previousRide.toLat !== 0 && previousRide.toLng !== 0 &&
    currentRide.fromLat !== 0 && currentRide.fromLng !== 0;
  const fallbackTransferMeters = transferCoordinatesAreValid
    ? haversineMeters(
        previousRide.toLat,
        previousRide.toLng,
        currentRide.fromLat,
        currentRide.fromLng
      )
    : segment.accessTransferMinutes * 70;
  const target = resolveNavigationTarget(
    { phase, activeLegIndex },
    option.itinerary.legs,
    destination
  );
  const walk = activeWalk(option, phase, activeLegIndex);
  const toTransitTargetMeters = position && target
    ? remainingFootpathMeters(walk, position, target)
    : phase === 'walkingTransfer'
      ? walk?.meters ?? fallbackTransferMeters
      : option.walkToStationMeters;
  const toDestinationMeters = position
    ? remainingFootpathMeters(option.egress, position, destination)
    : option.walkFromStationMeters;
  const walkToBoardMinutes = walk?.meters && speed.acceptedSamples < 2
    ? walk.minutes * toTransitTargetMeters / walk.meters
    : estimateRemainingWalkMinutes(Math.max(0, toTransitTargetMeters), speed.speedMps);
  const boardingWalkMinutes = phase === 'walkingToTransit' || phase === 'walkingTransfer'
    ? walkToBoardMinutes
    : 0;
  const isLaterBoarding = activeLegIndex > 0 &&
    (phase === 'walkingTransfer' || phase === 'waiting');
  const fallbackHeadwayMinutes = isLaterBoarding
    ? TRANSFER_HEADWAY_MINUTES[currentRide?.provider] ?? option.fallbackHeadwayMinutes
    : option.fallbackHeadwayMinutes;
  const baseTime = isLaterBoarding
    ? phaseStartedAtMs + (currentRide?.waitMinutes == null
      ? fallbackHeadwayMinutes : segment.accessTransferMinutes + currentRide.waitMinutes) * 60_000
    : option.departureAtMs;
  const dynamicDeparture = estimateDynamicDeparture({
    nowMs,
    departureAtMs: baseTime,
    walkMinutes: boardingWalkMinutes,
    fallbackHeadwayMinutes,
    departures: predictions?.times,
  });
  const fresh = predictions && predictions.times.length && nowMs - predictions.updatedAt <= 60_000;
  const currentRideMinutes = currentRide?.minutes || 0;
  const totalTransferCount = Math.max(0, rideLegs.length - 1);
  const laterRides = rideLegs.slice(activeLegIndex + 1);
  const remainingTransferWaitMinutes = laterRides.every(ride=>ride.waitMinutes != null)
    ? laterRides.reduce((sum,ride)=>sum+(ride.waitMinutes ?? 0),0)
    : totalTransferCount > 0
    ? option.transferWaitMinutes * segment.transferCount / totalTransferCount
    : 0;
  const remainingTransferBufferMinutes = segment.transferMinutes + remainingTransferWaitMinutes;

  let remainingWalkMeters = 0;
  let remainingWaitMinutes = 0;
  let remainingRide = 0;
  let transferBufferMinutes = 0;

  switch (phase) {
    case 'walkingToTransit':
    case 'walkingTransfer':
      remainingWalkMeters = Math.max(0, toTransitTargetMeters) + option.walkFromStationMeters;
      remainingWaitMinutes = dynamicDeparture.waitMinutes;
      remainingRide = segment.rideMinutes;
      transferBufferMinutes = remainingTransferBufferMinutes;
      break;
    case 'waiting':
      remainingWalkMeters = option.walkFromStationMeters;
      remainingWaitMinutes = dynamicDeparture.waitMinutes;
      remainingRide = segment.rideMinutes;
      transferBufferMinutes = remainingTransferBufferMinutes;
      break;
    case 'riding':
      remainingWalkMeters = option.walkFromStationMeters;
      remainingRide = remainingRideMinutes(currentRideMinutes, phaseStartedAtMs, nowMs) +
        Math.max(0, segment.rideMinutes - currentRideMinutes);
      transferBufferMinutes = remainingTransferBufferMinutes;
      break;
    case 'walkingToDestination':
      remainingWalkMeters = Math.max(0, toDestinationMeters);
      break;
    case 'arrived':
    case 'idle':
    default:
      break;
  }

  let plannedWalkMinutes: number | undefined;
  if (option.egress && speed.acceptedSamples < 2) {
    if (phase === 'walkingToDestination') {
      plannedWalkMinutes = option.egress.meters
        ? option.egress.minutes * toDestinationMeters / option.egress.meters : undefined;
    } else if (phase !== 'idle' && phase !== 'arrived') {
      plannedWalkMinutes = boardingWalkMinutes + option.egress.minutes;
    }
  }
  const arrival = recalculateJourneyEta({
    plannedWalkMinutes,
    nowMs,
    remainingWalkMeters,
    walkingSpeedMps: speed.speedMps,
    remainingWaitMinutes,
    remainingRideMinutes: remainingRide,
    transferBufferMinutes,
    hasLiveSpeed: speed.acceptedSamples >= 2,
  });

  return {
    arrival,
    waitMinutes: remainingWaitMinutes,
    catchable: phase === 'walkingToTransit' || phase === 'walkingTransfer' || phase === 'waiting'
      ? dynamicDeparture.catchable
      : true,
    departureStatus: phase === 'walkingToTransit' || phase === 'walkingTransfer' || phase === 'waiting'
      ? fresh ? dynamicDeparture.status : 'estimated'
      : option.waitStatus,
  };
}

export const useNavigationStore = create<NavigationState>((set, get) => {
  let departures: DepartureBatch | null = null;
  let previousSample: LocationSample | null = null;
  let confirmationAt: number | null = null;

  // GPS, service predictions and the foreground clock share one timing calculation.
  const update = (changes: Partial<NavigationState> = {}) => {
    const current = { ...get(), ...changes };
    const { phase, activeLegIndex, option, destination, currentPosition } = current;
    if (!option || !destination || phase === 'idle') return;
    const nowMs = Date.now();
    const speed = phase !== get().phase || useLocationStore.getState().error
      ? createWalkingSpeedState()
      : freshWalkingSpeed(current.speed, nowMs);
    const timing = calculateLiveTiming(
      phase, activeLegIndex, current.phaseStartedAtMs ?? nowMs,
      option, destination, currentPosition, speed, nowMs, departures
    );
    set({
      ...changes,
      speed,
      liveArrival: timing.arrival,
      liveWaitMinutes: timing.waitMinutes,
      liveCatchable: timing.catchable,
      liveDepartureStatus: timing.departureStatus,
    });
  };

  const applySample = (sample: LocationSample, expectedGeneration: number) => {
    if (expectedGeneration !== navigationGeneration) return;
    const current = get();
    const { option, destination, phase, activeLegIndex } = current;
    if (!option || !destination || phase === 'arrived') return;
    if (!isUsableLocationSample(sample)) {
      confirmationAt = null;
      return;
    }
    const age = Date.now() - sample.timestampMs;
    const { position, accuracyMeters, timestampMs } = sample;
    // Ignore duplicates and implausible jumps during a walking stage. Do not
    // apply a pedestrian speed limit to a train or a bus.
    if (previousSample) {
      const seconds = (timestampMs - previousSample.timestampMs) / 1_000;
      if (seconds <= 0) return;
      const previous = previousSample.position;
      const moved = haversineMeters(previous.lat, previous.lng, position.lat, position.lng);
      if (phase !== 'riding' && seconds < 30 &&
          moved > seconds * 5 + accuracyMeters + (previousSample.accuracyMeters ?? 0) + 10) {
        confirmationAt = null;
        update({ speed: createWalkingSpeedState() });
        return;
      }
    }
    previousSample = sample;
    const walking = phase === 'walkingToDestination' || phase === 'walkingToTransit' || phase === 'walkingTransfer';
    const speed = walking ? updateWalkingSpeed(current.speed, sample) : current.speed;
    const target = resolveNavigationTarget({ phase, activeLegIndex }, option.itinerary.legs, destination);
    const radius = phase === 'walkingToDestination' ? 25 : 35;
    const close = walking && target && accuracyMeters <= radius && age <= 15_000 &&
      remainingFootpathMeters(activeWalk(option, phase, activeLegIndex), position, target) <= radius;

    // A single fix, even a precise-looking one, must not mark a user as arrived.
    const confirmed = close && confirmationAt != null &&
      timestampMs - confirmationAt >= 1_000 && timestampMs - confirmationAt <= 30_000;
    if (!close || confirmed) confirmationAt = null;
    else if (confirmationAt === null || timestampMs - confirmationAt > 30_000) confirmationAt = timestampMs;
    const progress = confirmed
      ? advanceNavigationProgress({ phase, activeLegIndex }, option.itinerary.legs)
      : { phase, activeLegIndex };
    update({ ...progress, currentPosition: position, speed, error: null });
    if (progress.phase === 'arrived') stopLocation();
  };

  const stopLocation = () => {
    if (unsubscribeLocation) {
      unsubscribeLocation();
      unsubscribeLocation = null;
      useLocationStore.getState().stopTracking();
    }
    confirmationAt = null;
    previousSample = null;
  };

  return {
    phase: 'idle',
    activeLegIndex: 0,
    phaseStartedAtMs: null,
    option: null,
    destination: null,
    currentPosition: null,
    speed: createWalkingSpeedState(),
    liveArrival: null,
    liveWaitMinutes: 0,
    liveCatchable: true,
    liveDepartureStatus: 'estimated',
    error: null,

    start: async (option, destination) => {
      stopLocation();
      departures = option.waitStatus === 'live' && option.checkedAtMs != null
        ? { times: [option.departureAtMs], updatedAt: option.checkedAtMs } : null;
      const generation = ++navigationGeneration;
      update({
        phase: option.itinerary.legs.some(leg => leg.kind === 'ride') ? 'walkingToTransit' : 'walkingToDestination',
        activeLegIndex: 0,
        phaseStartedAtMs: Date.now(),
        option,
        destination,
        currentPosition: null,
        speed: createWalkingSpeedState(),
        error: null,
      });
      unsubscribeLocation = useLocationStore.getState().subscribeSamples((sample) => applySample(sample, generation));
      await useLocationStore.getState().startTracking();
      if (generation !== navigationGeneration) return;
      set({ error: navigationErrorForLocationStatus(useLocationStore.getState().status) });
    },

    stop: () => {
      navigationGeneration += 1;
      stopLocation();
      departures = null;
      set({
        phase: 'idle',
        activeLegIndex: 0,
        phaseStartedAtMs: null,
        option: null,
        destination: null,
        currentPosition: null,
        speed: createWalkingSpeedState(),
        liveArrival: null,
        liveWaitMinutes: 0,
        liveCatchable: true,
        liveDepartureStatus: 'estimated',
        error: null,
      });
    },

    retryLocation: async () => {
      if (!get().option || get().phase === 'arrived') return;
      const generation = navigationGeneration;
      confirmationAt = null;
      previousSample = null;
      update({ speed: createWalkingSpeedState() });
      await useLocationStore.getState().retryTracking();
      if (generation !== navigationGeneration) return;
      set({ error: navigationErrorForLocationStatus(useLocationStore.getState().status) });
    },

    tick: () => {
      if (get().phase !== 'arrived') update();
    },

    setDepartures: (times) => {
      const { phase } = get();
      if (phase !== 'walkingToTransit' && phase !== 'walkingTransfer' && phase !== 'waiting') return;
      const now = Date.now();
      const valid = times.filter(ms => Number.isFinite(ms) && ms >= now).sort((a,b) => a-b);
      // On failure retain the last reference time as an estimate, never as live data.
      departures = valid.length ? { times: valid, updatedAt: now }
        : { times: departures?.times ?? [], updatedAt: -Infinity };
      update();
    },

    advancePhase: () => {
      const current = get();
      if (!current.option || !current.destination) return;
      const progress = advanceNavigationProgress(current, current.option.itinerary.legs);
      confirmationAt = null;
      previousSample = null;
      if (progress.phase === 'riding' || progress.phase === 'walkingTransfer') departures = null;
      const phaseStartedAtMs = progress.phase === 'riding' || progress.phase === 'walkingTransfer'
        ? Date.now() : current.phaseStartedAtMs;
      update({ phase: progress.phase, activeLegIndex: progress.activeLegIndex, phaseStartedAtMs });
      if (progress.phase === 'arrived') stopLocation();
    },
  };
});
