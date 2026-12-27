import type { JourneyGeometryPoint } from '../journey/model/types';

export interface MapPoint {
  id: string;
  lat: number;
  lng: number;
  label?: string;
  kind?: 'start' | 'end' | 'stop' | 'me';
}

export interface MapPath {
  id: string;
  points: Array<{ lat: number; lng: number }>;
  color?: string;
  dashed?: boolean;
}

export function journeyMapLayers(id: string, geometry: JourneyGeometryPoint[]) {
  const points: MapPoint[] = [];
  const paths: MapPath[] = [];
  const start = geometry[0];
  const end = geometry[geometry.length - 1];
  let first = -1;
  let last = -1;
  const sameLocation = (a: JourneyGeometryPoint, b: JourneyGeometryPoint) => a.lat === b.lat && a.lng === b.lng;
  geometry.forEach((point, index) => {
    if (!point.kind || point.kind === 'walk') return;
    if (point.kind === 'stop') {
      if (first < 0) first = index;
      last = index;
      if (sameLocation(start, point) || sameLocation(end, point)) return;
    }
    points.push({ ...point, id: id + ':point:' + index, kind: point.kind });
  });
  if (first < 0 || last === first) {
    paths.push({ id, points: geometry, ...(first < 0 && id === 'walk-only' && {dashed:true}) });
  } else {
    if (!sameLocation(start, geometry[first])) {
      paths.push({ id: id + ':access', points: geometry.slice(0, first + 1), dashed: true });
    }
    let startIndex = first;
    for (let i = first + 1; i < last; i++) {
      if (geometry[i].kind !== 'walk') continue;
      if (i - 1 > startIndex) paths.push({ id: id + ':ride:' + i, points: geometry.slice(startIndex, i) });
      const beginWalk = i - 1;
      while (i < last && geometry[i].kind === 'walk') i++;
      paths.push({ id: id + ':walk:' + i, points: geometry.slice(beginWalk, i+1), dashed: true });
      startIndex = i;
    }
    if (startIndex < last) paths.push({ id, points: geometry.slice(startIndex, last + 1) });
    if (!sameLocation(end, geometry[last])) {
      paths.push({ id: id + ':egress', points: geometry.slice(last), dashed: true });
    }
  }
  return { points, paths };
}

export interface TransitMapInitializationInput {
  center: { lat: number; lng: number };
  points: MapPoint[];
  paths: MapPath[];
  followPoint: { lat: number; lng: number } | null;
  followZoom: number | undefined;
}

export interface TransitMapInitializationValue {
  mapCenter: { lat: number; lng: number };
  mapZoom: number;
  points: MapPoint[];
  paths: MapPath[];
  shouldFitBounds: boolean;
}

export function createTransitMapInitialization(initial: TransitMapInitializationInput) {
  let latest = initial;
  return {
    update(next: TransitMapInitializationInput): void {
      latest = next;
    },
    consume(): TransitMapInitializationValue {
      return {
        mapCenter: latest.followPoint ?? latest.center,
        mapZoom: latest.followPoint ? latest.followZoom ?? 16 : 15,
        points: latest.points,
        paths: latest.paths,
        shouldFitBounds: !latest.followPoint,
      };
    },
  };
}
