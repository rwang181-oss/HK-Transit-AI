export type JourneyPolicy = 'recommended' | 'direct' | 'oneTransfer' | 'fastest' | 'lessWalking';
export type ConfidenceLevel = 'live' | 'estimated' | 'unavailable';

export interface Coordinate {
  lat: number;
  lng: number;
}

export interface JourneyGeometryPoint extends Coordinate {
  kind?: 'start' | 'walk' | 'stop' | 'end';
  label?: string;
}

export interface JourneyArrivalWindow {
  estimatedArrivalMs: number;
  earliestArrivalMs: number;
  latestArrivalMs: number;
  remainingMinutes: number;
  confidence: 'live' | 'estimated';
}
