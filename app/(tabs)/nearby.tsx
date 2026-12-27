import { useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { useTranslation } from 'react-i18next';
import { isUsableLocationSample, useLocationStore } from '@/src/stores/locationStore';
import { NearbyStopCard } from '@/src/components/NearbyStopCard';
import { useForegroundTimer } from '@/src/hooks/useForegroundTimer';
import { loadTransitNetwork } from '@/src/journey/index/loader';
import { nearbyHubs, NEARBY_RADIUS_METERS } from '@/src/journey/index/nearby';
import type { JourneyIndexBundle } from '@/src/journey/index/types';
import { COLORS } from '@/src/utils/constants';

const PAGE_SIZE = 5;

export default function NearbyScreen() {
  const { t, i18n } = useTranslation();
  const en = i18n.language === 'en';
  const { latestSample, rejectedAccuracyMeters, requestError, loading, locateOnce, locateIfGranted } = useLocationStore();
  const [, checkAge] = useState(0);
  const [index, setIndex] = useState<JourneyIndexBundle | null>(null);
  const [indexError, setIndexError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [limit, setLimit] = useState(PAGE_SIZE);

  useForegroundTimer(() => {
    checkAge(n => n + 1);
    void locateIfGranted();
  }, 30_000);
  useEffect(() => {
    let cancelled = false;
    setIndexError(false);
    void loadTransitNetwork().then(
      (network) => { if (!cancelled) setIndex(network); },
      () => { if (!cancelled) setIndexError(true); }
    );
    return () => { cancelled = true; };
  }, [attempt]);

  const sample = isUsableLocationSample(latestSample) ? latestSample : null;
  const stops = useMemo(() => index && sample ? nearbyHubs(index, sample.position) : [], [index, sample]);
  const locationMessage = requestError === 'inaccurate' && rejectedAccuracyMeters ?
    t('location.poorAccuracy',{meters:rejectedAccuracyMeters}) :
    requestError ? t(`location.errors.${requestError}`)
    : latestSample && !sample ? t('location.errors.inaccurate') : t('nearby.locationPrompt');

  const locate = (
    <Pressable accessibilityRole="button" style={styles.button} disabled={loading}
      onPress={() => { setLimit(PAGE_SIZE); void locateOnce(); }}>
      {loading ? <ActivityIndicator color={COLORS.jade} /> : (
        <Text style={styles.buttonText}>
          {sample ? (en ? 'Locate again' : '重新定位') : requestError ? t('common.retry') : t('nearby.findNearby')}
        </Text>
      )}
    </Pressable>
  );

  if (!sample) {
    return (
      <View style={styles.center}>
        <Text style={styles.message}>{loading ? t('nearby.loading') : locationMessage}</Text>
        {locate}
      </View>
    );
  }

  return (
    <ScrollView style={styles.list} contentContainerStyle={styles.content}>
      <View style={styles.toolbar}>
        <View style={styles.meta}>
          <Text style={styles.range}>{en ? 'Within' : '直線距離'} {NEARBY_RADIUS_METERS} m{en ? ' · straight line' : ' 內'}</Text>
          <Text style={styles.accuracy}>{requestError ? (en ? 'Last fix · ' : '上次定位 · ') : ''}{t('navigation.locationAccuracy', { meters: Math.round(sample.accuracyMeters) })}</Text>
        </View>
        {locate}
      </View>
      {requestError && !loading ? <Text style={styles.warning}>{locationMessage}</Text> : null}
      {indexError ? (
        <View style={styles.center}>
          <Text style={styles.message}>{en ? 'Could not load nearby stops.' : '未能載入附近車站。'}</Text>
          <Pressable style={styles.button} accessibilityRole="button" onPress={() => setAttempt(n => n + 1)}>
            <Text style={styles.buttonText}>{t('common.retry')}</Text>
          </Pressable>
        </View>
      ) : !index ? (
        <ActivityIndicator color={COLORS.jade} />
      ) : !stops.length ? (
        <Text style={styles.message}>{t('nearby.noStops')}</Text>
      ) : (
        <>
          {stops.slice(0, limit).map(({ hub, distance }) => (
            <NearbyStopCard key={hub.id} hub={hub} distance={distance} index={index} />
          ))}
          {stops.length > limit ? (
            <Pressable accessibilityRole="button" style={styles.button} onPress={() => setLimit(n => n + PAGE_SIZE)}>
              <Text style={styles.buttonText}>{en ? 'More stops' : '更多車站'} ({limit}/{stops.length})</Text>
            </Pressable>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, backgroundColor: COLORS.bgSystem },
  message: { fontSize: 16, color: COLORS.textSecondary, textAlign: 'center', marginVertical: 18 },
  warning: { color: '#92400E', marginHorizontal: 16, marginBottom: 10 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10 },
  meta: { flex: 1, marginRight: 8 },
  range: { fontSize: 14, fontWeight: '600', color: COLORS.ink },
  accuracy: { color: COLORS.textSecondary, fontSize: 12, marginTop: 3 },
  button: { minHeight: 44, minWidth: 88, backgroundColor: '#DEF3EF', paddingHorizontal: 14, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
  buttonText: { color: COLORS.jade, fontSize: 15, fontWeight: '600' },
  list: { flex: 1, backgroundColor: COLORS.bgSystem },
  content: { paddingBottom: 16, width: '100%', maxWidth: 680, alignSelf: 'center' },
});
