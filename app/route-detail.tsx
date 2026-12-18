import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { loadTransitNetwork } from '@/src/journey/index/loader';
import { fetchGmbStopEta } from '@/src/journey/providers/gmbParser';
import { fetchJson } from '@/src/journey/providers/http';
import { getProvider } from '@/src/journey/providers';
import type { ETA, ProviderId } from '@/src/journey/providers/types';
import { formatPublicRouteCode } from '@/src/journey/providers/routeDisplay';
import {
  indexedRouteDirection,
  loadRouteDirection,
  loadStopEta,
  filterStopEtaByBound,
  getRouteStopStateKey,
  type RouteDirectionStop,
} from '@/src/journey/search/routeDetails';
import { COLORS } from '@/src/utils/constants';

const providerIds: ProviderId[] = ['KMB', 'CTB', 'GMB', 'MTR', 'LRT', 'PTRAM'];

function isProviderId(value: string | undefined): value is ProviderId {
  return Boolean(value && providerIds.includes(value as ProviderId));
}

function describeEta(eta: ETA): string {
  const minutes = Math.round((new Date(eta.eta).getTime() - Date.now()) / 60_000);
  return minutes <= 0 ? '0' : String(minutes);
}

export default function RouteDetailScreen() {
  const { t, i18n } = useTranslation();
  const { provider: providerParam, route, bound: boundParam, variant: variantParam, stopId: stopIdParam } = useLocalSearchParams<{
    provider?: string;
    route?: string;
    bound?: string;
    variant?: string;
    stopId?: string;
  }>();
  const provider = Array.isArray(providerParam) ? undefined : providerParam;
  const routeCode = Array.isArray(route) ? '' : route || '';
  const bound = boundParam === 'I' ? 'I' : boundParam === 'O' ? 'O' : undefined;
  const routeVariant = Array.isArray(variantParam) ? undefined : variantParam || undefined;
  const savedStopId = Array.isArray(stopIdParam) ? undefined : stopIdParam || undefined;
  const publicRouteCode = isProviderId(provider) ? formatPublicRouteCode(provider, routeCode) : routeCode;
  const isEN = i18n.language === 'en';
  const [stops, setStops] = useState<RouteDirectionStop[]>([]);
  const [expandedStop, setExpandedStop] = useState<RouteDirectionStop | null>(null);
  const [arrival, setArrival] = useState<{ key: string; rows?: ETA[]; failed?: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const scrollViewRef = useRef<ScrollView>(null);

  useEffect(() => {
    if (!isProviderId(provider) || !routeCode || !bound) {
      setLoading(false);
      setLoadError(true);
      return;
    }

    let active = true;
    setLoading(true);
    setLoadError(false);
    const loadStops = async () => {
      if (typeof document !== 'undefined') {
        const index = await loadTransitNetwork().catch(() => null);
        const local = index && indexedRouteDirection(index, provider, routeCode, bound, routeVariant);
        if (local?.length) return local;
      }
      return loadRouteDirection(await getProvider(provider), routeCode, bound, routeVariant);
    };
    void loadStops()
      .then((rows) => {
        if (active) {
          setStops(rows);
          setLoadError(!rows.length);
        }
      })
      .catch(() => {
        if (active) setLoadError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [provider, routeCode, bound, routeVariant]);

  useEffect(() => {
    const saved = stops.find(({stop}) => stop.stopId === savedStopId);
    setExpandedStop(saved || null);
  }, [stops, savedStopId]);

  useEffect(() => {
    if (!expandedStop || !isProviderId(provider) || !routeCode || !bound) return;
    const { stopId, seq } = expandedStop.link;
    const key = getRouteStopStateKey(provider, routeCode, bound, stopId, routeVariant) + ':' + seq;
    let active = true;
    let inFlight = false;
    const refresh = async () => {
      if (inFlight || (typeof document !== 'undefined' && document.hidden)) return;
      inFlight = true;
      try {
        const rows = provider === 'GMB'
          ? await fetchGmbStopEta(fetchJson, routeCode, stopId, seq)
          : await loadStopEta(await getProvider(provider), stopId, routeCode, routeVariant);
        if (active) setArrival({ key, rows: filterStopEtaByBound(rows, bound) });
      } catch {
        if (active) setArrival({ key, failed: true });
      } finally {
        inFlight = false;
      }
    };
    setArrival(null);
    void refresh();
    const timer = setInterval(refresh, 30_000);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', refresh);
    };
  }, [bound, expandedStop, provider, routeCode, routeVariant]);

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ title: publicRouteCode || t('search.title') }} />
      {loading ? (
        <View style={styles.center}><Text style={styles.message}>{t('home.loading')}</Text></View>
      ) : loadError ? (
        <View style={styles.center}><Text style={styles.message}>{t('search.providerUnavailable')}</Text></View>
      ) : (
        <ScrollView ref={scrollViewRef} style={styles.list}>
          {stops.map((row) => {
            const { link, stop } = row;
            const stopKey = isProviderId(provider) && routeCode && bound
              ? getRouteStopStateKey(provider, routeCode, bound, stop.stopId, routeVariant) + ':' + link.seq
              : stop.stopId;
            const expanded = expandedStop === row;
            const stopEtas = arrival?.key === stopKey ? arrival.rows : undefined;
            const stopName = isEN ? stop.name_en : stop.name_tc;
            return (
              <Pressable
                key={`${link.stopId}-${link.seq}`}
                style={styles.stopRow}
                onLayout={(event) => {
                  if (stop.stopId === savedStopId && expanded) {
                    scrollViewRef.current?.scrollTo({ y: event.nativeEvent.layout.y, animated: true });
                  }
                }}
                onPress={() => setExpandedStop(expanded ? null : row)}
              >
                <View style={styles.stopHeader}>
                  <Text style={styles.sequence}>{link.seq}</Text>
                  <Text style={styles.stopName}>{stopName || stop.stopId}</Text>
                </View>
                {expanded && (
                  <View style={styles.etaPanel}>
                    {arrival?.key === stopKey && arrival.failed ? (
                      <Text style={styles.etaError}>{t('eta.loadError')}</Text>
                    ) : !stopEtas ? (
                      <Text style={styles.etaText}>{t('home.loading')}</Text>
                    ) : stopEtas.length === 0 ? (
                      <Text style={styles.etaText}>{t('eta.unavailable')}</Text>
                    ) : (
                      stopEtas.map((eta, index) => (
                        <Text key={`${eta.eta}-${index}`} style={styles.etaText}>
                          {t('eta.nextBus')}: {describeEta(eta)} {t('eta.min')}
                        </Text>
                      ))
                    )}
                  </View>
                )}
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bgSystem },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  message: { color: COLORS.textSecondary, fontSize: 16, textAlign: 'center' },
  list: { flex: 1, paddingVertical: 8 },
  stopRow: { backgroundColor: COLORS.bgCard, marginHorizontal: 16, marginVertical: 3, borderRadius: 12, padding: 14 },
  stopHeader: { flexDirection: 'row', alignItems: 'center' },
  sequence: { color: COLORS.hkRed, fontSize: 16, fontWeight: '700', width: 30 },
  stopName: { color: COLORS.textPrimary, flex: 1, fontSize: 16 },
  etaPanel: { marginLeft: 30, marginTop: 10 },
  etaText: { color: COLORS.textSecondary, fontSize: 14, marginTop: 2 },
  etaError: { color: COLORS.hkRed, fontSize: 14 },
});
