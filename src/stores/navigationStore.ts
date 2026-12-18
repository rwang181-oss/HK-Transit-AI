import { create } from 'zustand';
import { useLocationStore, type LocationSample, type LocationStatus } from './locationStore';
import type { EtaStatus, JourneyOption, TripPoint } from '@/src/stores/journeyStore';
import type { IndexedJourneyOption } from '@/src/journey/index/types';
import {
  createWalkingSpeedState,
  estimateRemainingWalkMinutes,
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

type NavigationJourneyOption = JourneyOption | IndexedJourneyOption;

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
  nowMs = Date.now()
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
  const dynamicDeparture = isLaterBoarding
    ? {
        ...estimateDynamicDeparture({
          nowMs,
          departureAtMs: phaseStartedAtMs + (currentRide?.waitMinutes == null
            ? fallbackHeadwayMinutes : segment.accessTransferMinutes + currentRide.waitMinutes) * 60_000,
          walkMinutes: boardingWalkMinutes,
          fallbackHeadwayMinutes,
        }),
        status: 'estimated' as const,
      }
    : estimateDynamicDeparture({
        nowMs,
        departureAtMs: option.departureAtMs,
        walkMinutes: boardingWalkMinutes,
        fallbackHeadwayMinutes: option.fallbackHeadwayMinutes,
      });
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
      ? option.waitStatus==='live' ? dynamicDeparture.status : option.waitStatus
      : option.waitStatus,
  };
}

export const useNavigationStore = create<NavigationState>((set, get) => {
  const applySample = (sample: LocationSample, expectedGeneration: number) => {
    if (expectedGeneration !== navigationGeneration) return;
    const position = sample.position;
    const current = get();
    if (!current.option || !current.destination) return;

    const nowMs = sample.timestampMs || Date.now();
    const updatedSpeed = updateWalkingSpeed(current.speed, {
      speedMps: sample.speedMps,
      accuracyMeters: sample.accuracyMeters,
      timestampMs: nowMs,
    });
    let phase = current.phase;
    let activeLegIndex = current.activeLegIndex;
    const phaseStartedAtMs = current.phaseStartedAtMs || nowMs;
    const target = resolveNavigationTarget(
      { phase, activeLegIndex },
      current.option.itinerary.legs,
      current.destination
    );

    if (
      (phase === 'walkingToTransit' || phase === 'walkingTransfer') &&
      target &&
      remainingFootpathMeters(activeWalk(current.option,phase,activeLegIndex), position,target) <= 35
    ) {
      const progress = advanceNavigationProgress(
        { phase, activeLegIndex },
        current.option.itinerary.legs
      );
      phase = progress.phase;
      activeLegIndex = progress.activeLegIndex;
    }
    if (
      phase === 'walkingToDestination' &&
      target &&
      remainingFootpathMeters(current.option.egress, position,target) <= 25
    ) {
      const progress = advanceNavigationProgress(
        { phase, activeLegIndex },
        current.option.itinerary.legs
      );
      phase = progress.phase;
      activeLegIndex = progress.activeLegIndex;
    }

    const timing = calculateLiveTiming(
      phase,
      activeLegIndex,
      phaseStartedAtMs,
      current.option,
      current.destination,
      position,
      updatedSpeed,
      nowMs
    );
    set({
      phase,
      activeLegIndex,
      phaseStartedAtMs,
      currentPosition: position,
      speed: updatedSpeed,
      liveArrival: timing.arrival,
      liveWaitMinutes: timing.waitMinutes,
      liveCatchable: timing.catchable,
      liveDepartureStatus: timing.departureStatus,
    });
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
    unsubscribeLocation?.();
    unsubscribeLocation = null;
    useLocationStore.getState().stopTracking();
    const generation = ++navigationGeneration;
    const phase: NavigationPhase = 'walkingToTransit';
    const activeLegIndex = 0;
    const phaseStartedAtMs = Date.now();
    const speed = createWalkingSpeedState();
    const timing = calculateLiveTiming(
      phase,
      activeLegIndex,
      phaseStartedAtMs,
      option,
      destination,
      null,
      speed,
      phaseStartedAtMs
    );
    set({
      phase,
      activeLegIndex,
      phaseStartedAtMs,
      option,
      destination,
      currentPosition: null,
      speed,
      liveArrival: timing.arrival,
      liveWaitMinutes: timing.waitMinutes,
      liveCatchable: timing.catchable,
      liveDepartureStatus: timing.departureStatus,
      error: null,
    });

    unsubscribeLocation = useLocationStore.getState().subscribeSamples((sample) => applySample(sample, generation));
    await useLocationStore.getState().startTracking();
    if (generation !== navigationGeneration) return;
    set({ error: navigationErrorForLocationStatus(useLocationStore.getState().status) });
  },

  stop: () => {
    navigationGeneration += 1;
    unsubscribeLocation?.();
    unsubscribeLocation = null;
    useLocationStore.getState().stopTracking();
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
    const current = get();
    if (!current.option || !current.destination) return;
    const generation = navigationGeneration;
    await useLocationStore.getState().retryTracking();
    if (generation !== navigationGeneration) return;
    set({ error: navigationErrorForLocationStatus(useLocationStore.getState().status) });
  },

  advancePhase: () => {
    const current = get();
    if (!current.option || !current.destination) return;
    const progress = advanceNavigationProgress(
      { phase: current.phase, activeLegIndex: current.activeLegIndex },
      current.option.itinerary.legs
    );
    const nowMs = Date.now();
    const phaseStartedAtMs = progress.phase === 'riding' || progress.phase === 'walkingTransfer'
      ? nowMs
      : current.phaseStartedAtMs ?? nowMs;
    const timing = calculateLiveTiming(
      progress.phase,
      progress.activeLegIndex,
      phaseStartedAtMs,
      current.option,
      current.destination,
      current.currentPosition,
      current.speed,
      nowMs
    );
    set({
      phase: progress.phase,
      activeLegIndex: progress.activeLegIndex,
      phaseStartedAtMs,
      liveArrival: timing.arrival,
      liveWaitMinutes: timing.waitMinutes,
      liveCatchable: timing.catchable,
      liveDepartureStatus: timing.departureStatus,
    });
  },
  };
});
