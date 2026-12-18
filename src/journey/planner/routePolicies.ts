import type { JourneyPolicy } from '@/src/journey/model/types';

export interface PolicyOption {
  totalMinutes: number;
  walkingMeters: number;
  waitMin: number;
  itinerary: {
    transfers: number;
    isDirect: boolean;
  };
}

// The direct-service preference tapers off when reaching it involves a long walk.
// This score affects ranking only. It never changes the passenger's travel time.
function recommendedCost(option: PolicyOption): number {
  const changes = option.itinerary.transfers;
  const transferPenalty = changes ? 15 + (changes - 1) * 8 : 0;
  return option.totalMinutes + transferPenalty + Math.max(0, option.walkingMeters - 600) / 50;
}

function compareRecommended(a: PolicyOption, b: PolicyOption): number {
  return recommendedCost(a) - recommendedCost(b) ||
    a.itinerary.transfers - b.itinerary.transfers ||
    a.walkingMeters - b.walkingMeters || a.waitMin - b.waitMin;
}

export function applyJourneyPolicy<T extends PolicyOption>(
  options: T[],
  policy: JourneyPolicy
): T[] {
  const visible = policy === 'oneTransfer'
    ? options.filter((option) => option.itinerary.transfers <= 1)
    : [...options];

  return visible.sort((a, b) => {
    switch (policy) {
      case 'direct':
        if (a.itinerary.isDirect !== b.itinerary.isDirect) {
          return a.itinerary.isDirect ? -1 : 1;
        }
        return compareRecommended(a, b);
      case 'fastest':
        return (
          a.totalMinutes - b.totalMinutes ||
          a.itinerary.transfers - b.itinerary.transfers ||
          a.walkingMeters - b.walkingMeters
        );
      case 'lessWalking':
        return (
          a.walkingMeters - b.walkingMeters ||
          a.itinerary.transfers - b.itinerary.transfers ||
          a.totalMinutes - b.totalMinutes
        );
      case 'oneTransfer':
      case 'recommended':
      default:
        return compareRecommended(a, b);
    }
  });
}
