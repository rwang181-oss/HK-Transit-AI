import type { ProviderId } from '@/src/journey/providers/types';
import type {
  JourneyArrivalWindow,
  JourneyGeometryPoint,
  JourneyPolicy,
} from '@/src/journey/model/types';

export interface IndexedServiceRef {
  routeKey: string;
  seq: number;
}

export interface IndexedHubMember {
  provider: ProviderId;
  stopId: string;
}

export interface IndexedHub {
  id: string;
  name_en: string;
  name_tc: string;
  name_sc: string;
  lat: number;
  lng: number;
  members: IndexedHubMember[];
  services: IndexedServiceRef[];
}

export interface IndexedRoute {
  routeKey: string;
  provider: ProviderId;
  route: string;
  bound: 'O' | 'I';
  routeVariant?: string;
  /** Weekday mask (Monday first), origin departure time band, headway and omitted stop sequences. */
  windows?: [number, number, number, number?, number[]?][];
  /** Stop-pair seconds (0 if missing), time-band percentages, optional schedule allowance in seconds. */
  intervals?: [number[], number[], number[]?];
  /** At each station, downstream terminus sequence plus first and last trains. */
  railHours?: [number, number, number][][];
  names?: [string, string, string, string];
  stopOverrides?: Record<number, string>;
  hubs: string[];
  cumulativeMinutes: number[];
}

/**
 * Compact transfer-point representation. At runtime the planner reads the
 * services available at hubId instead of downloading every route-pair
 * combination for busy interchanges.
 */
export interface IndexedTransferPoint {
  hubId: string;
  seq: number;
}

export interface JourneyIndexMeta {
  schemaVersion: 1;
  generatedAt: string;
  hubCount: number;
  routeCount: number;
  cellCount: number;
  transferPointCount?: number;
}

export interface JourneyIndexBundle {
  meta: JourneyIndexMeta;
  hubs: IndexedHub[];
  hubById: Map<string, IndexedHub>;
  cells: Record<string, string[]>;
  routes: Record<string, IndexedRoute>;
  routeNeighbors: Record<string, IndexedTransferPoint[]>;
}

export interface JourneyWalk {
  meters: number;
  minutes: number;
  source: 'routed' | 'estimated';
  /** Gaps beyond the street graph, distinct from an estimated walk within a building. */
  startGapMeters?: number;
  endGapMeters?: number;
  buildingMeters?: number;
  geometry?: { lat: number; lng: number }[];
  exit?: string;
  insideMinutes?: number;
}

export interface IndexedJourneyLeg {
  boardStopId?: string;
  alightStopId?: string;
  joint?: boolean;
  jointKey?: string;
  walk?: JourneyWalk;
  waitMinutes?: number;
  runningUncertainty?: number;
  provider: ProviderId;
  route: string;
  bound: 'O' | 'I';
  routeVariant?: string;
  fromSeq?: number;
  toSeq?: number;
  skippedStops?: number[];
  fromNameTc?: string;
  toNameTc?: string;
  fromHubId: string;
  toHubId: string;
  fromName: string;
  toName: string;
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  minutes: number;
  kind: 'ride' | 'transfer';
}

/**
 * Passenger-facing route object that remains structurally compatible with the
 * existing result cards and navigation store while avoiding the legacy graph.
 */
export interface IndexedJourneyOption {
  walkOnly?: boolean;
  checkedAtMs?: number;
  id: string;
  totalMinutes: number;
  walkingMinutes: number;
  walkingMeters: number;
  walkingSource: 'estimated' | 'routed';
  rideMinutes: number;
  transferMinutes: number;
  transferWaitMinutes: number;
  access?: JourneyWalk;
  egress?: JourneyWalk;
  walkToStationMin: number;
  walkToStationMeters: number;
  walkFromStationMin: number;
  walkFromStationMeters: number;
  waitMin: number;
  waitStatus: 'estimated' | 'live' | 'unavailable';
  catchable: boolean;
  nextBusMin: number;
  departureAtMs: number;
  fallbackHeadwayMinutes: number;
  itinerary: {
    totalMinutes: number;
    transfers: number;
    isDirect: boolean;
    legs: IndexedJourneyLeg[];
  };
  boardStopId: string;
  boardProvider: ProviderId | 'WALK';
  boardRoute: string;
  boardBound: 'O' | 'I';
  boardRouteVariant?: string;
  boardHub: IndexedHub;
  alightHub: IndexedHub;
  geometry: JourneyGeometryPoint[];
  arrivalWindow: JourneyArrivalWindow;
  notes: Array<'approximateWalkingGeometry' | 'estimatedWait'>;
}

export interface JourneyPoint {
  currentLocation?: boolean;
  stationEntrance?: boolean;
  lat: number;
  lng: number;
  name: string;
}

export interface FastPlannerStats {
  nearbyHubChecks: number;
  transferExpansions: number;
}

export interface FastPlannerOptions {
  via?: string[];
  nowMs?: number;
  maxResults?: number;
  maxHubCandidates?: number;
  maxTransferExpansions?: number;
  onStats?: (stats: FastPlannerStats) => void;
}

export type ProgressiveJourneyPolicy = JourneyPolicy;
