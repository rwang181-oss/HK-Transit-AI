import { useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { COLORS } from '@/src/utils/constants';
import { formatDistance } from '@/src/utils/formatters';
import { servicesAtHub } from '@/src/journey/search/routeDetails';
import type { JourneyIndexBundle, IndexedHub } from '@/src/journey/index/types';
import { GoogleMapsLink } from '@/src/components/GoogleMapsLink';
import { StopServices } from './StopServices';

interface NearbyStopCardProps {
  index: JourneyIndexBundle;
  hub: IndexedHub;
  distance: number;
}

export function NearbyStopCard({ index, hub, distance }: NearbyStopCardProps) {
  const { i18n } = useTranslation();
  const services = useMemo(() => servicesAtHub(index, hub), [index, hub]);
  const name = i18n.language === 'en' ? hub.name_en || hub.name_tc : hub.name_tc || hub.name_en;
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Text style={styles.name}>{name}</Text>
        <Text style={styles.distance}>{formatDistance(distance)}</Text>
      </View>
      <GoogleMapsLink action="walk" destination={hub}
        label={i18n.language === 'en' ? 'Walk with Google Maps' : 'Google 地圖步行'} />
      <StopServices services={services} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: COLORS.bgCard, borderRadius: 16, padding: 14, marginHorizontal: 16, marginVertical: 5,
    borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.border },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  name: { fontSize: 16, fontWeight: '700', color: COLORS.ink, flex: 1, marginRight: 8 },
  distance: { fontSize: 13, color: COLORS.textSecondary },
});
