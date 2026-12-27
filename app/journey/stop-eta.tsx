import { Redirect, useLocalSearchParams } from 'expo-router';
import type { ProviderId } from '@/src/journey/providers/types';
import { routeDetailPath } from '@/src/journey/search/routeDetails';

export default function LegacyJourneyEta() {
  const { provider, route, stopId, bound, variant, stopSeq, alightStopId } = useLocalSearchParams<{
    provider: ProviderId; route: string; stopId: string; bound?: string;
    variant?: string; stopSeq?: string; alightStopId?: string;
  }>();
  const path = routeDetailPath({
    provider, route, stopId, bound: bound === 'I' ? 'I' : 'O',
    routeVariant: variant, stopSeq: Number(stopSeq), alightStopId,
  });
  return <Redirect href={path as never} />;
}
