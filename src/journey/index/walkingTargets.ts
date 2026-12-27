import exits from '../../data/mtr_exits.json';
import positions from '../../data/mtr_positions.json';
import { haversineMeters } from '../graph/travelTime';
import type { Coordinate } from '../model/types';
import type { IndexedJourneyLeg, JourneyWalk } from './types';

const stations = Object.entries(positions);

// Use only an actual station pin, never a nearby building or bus pole.
function stationAt(point: Coordinate) {
  return stations.find(([, [lat, lng]]) =>
    Math.abs(lat - point.lat) < 0.00001 && haversineMeters(lat, lng, point.lat, point.lng) < 1
  )?.[0];
}

function entrance(station: string | undefined, exit: string): Coordinate | undefined {
  if (!station) return;
  // The planner prefixes a gate when transferring through the connected station.
  const linked = /^(CEN|HOK) (.+)$/.exec(exit);
  if (linked && station !== 'CEN' && station !== 'HOK') return;
  const gates = (exits as Record<string, (number | string)[][]>)[linked?.[1] ?? station];
  const gate = gates?.find(([name]) => name === (linked?.[2] ?? exit));
  if (gate) return { lat: Number(gate[1]), lng: Number(gate[2]) };
}

export function boardingTarget(leg: IndexedJourneyLeg, walk?: JourneyWalk): Coordinate {
  const stop = { lat: leg.fromLat, lng: leg.fromLng };
  if (leg.provider !== 'MTR' || !walk?.exit) return stop;
  return entrance(leg.boardStopId || stationAt(stop), walk.exit) ?? stop;
}

export function destinationTarget(point: Coordinate, walk?: JourneyWalk): Coordinate {
  const end = { lat: point.lat, lng: point.lng };
  // A walk leaving a train includes the *origin* station's exit. Only a
  // destination selected as a station can replace the final street coordinate.
  if (!walk?.exit || walk.insideMinutes) return end;
  const gate = walk.exit.split('→').pop()?.trim() ?? '';
  return entrance(stationAt(end), gate) ?? end;
}
