import { Redirect, useLocalSearchParams } from 'expo-router';
import { createKmbServiceVariant } from '@/src/journey/providers/kmbServiceVariant';
import { routeDetailPath } from '@/src/journey/search/routeDetails';

// Preserve bookmarks and links from versions that only knew KMB.
export default function LegacyKmbEta() {
  const { routeId, stopId, serviceType, bound, stopSeq } = useLocalSearchParams<{
    routeId: string; stopId?: string; serviceType?: string; bound?: string; stopSeq?: string;
  }>();
  const path = routeDetailPath({
    provider: 'KMB', route: routeId, bound: bound === 'I' ? 'I' : 'O',
    stopId, stopSeq: Number(stopSeq), routeVariant: createKmbServiceVariant(Number(serviceType)),
  });
  return <Redirect href={path as never} />;
}
