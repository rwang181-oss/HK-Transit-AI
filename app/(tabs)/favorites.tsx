import { useEffect, useState } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useFavoriteStore, type FavoriteStop } from '@/src/stores/favoriteStore';
import { routeDetailPath, servicesAtStop, type StopService } from '@/src/journey/search/routeDetails';
import { loadTransitNetwork } from '@/src/journey/index/loader';
import { railLineName, formatPublicRouteCode } from '@/src/journey/providers/routeDisplay';
import { ArrivalTimes, StopServices } from '@/src/components/StopServices';
import { COLORS } from '@/src/utils/constants';

function LegacyStop({ stop }: { stop: FavoriteStop }) {
  const { t } = useTranslation();
  const [services, setServices] = useState<StopService[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    void loadTransitNetwork()
      .then(index => {
        if (active) setServices(servicesAtStop(index, stop.provider || 'KMB', stop.stopId));
      })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [stop.stopId, stop.provider, attempt]);
  if (failed) return <Pressable accessibilityRole="button" style={styles.button} onPress={() => setAttempt(n => n + 1)}>
    <Text style={styles.remove}>{t('search.providerUnavailable')} · {t('common.retry')}</Text>
  </Pressable>;
  return services ? <StopServices services={services} /> : <Text>{t('home.loading')}</Text>;
}

export default function FavoritesScreen() {
  const { t, i18n } = useTranslation();
  const en = i18n.language === 'en';
  const router = useRouter();
  const routes = useFavoriteStore(s => s.favoriteRoutes);
  const stops = useFavoriteStore(s => s.favoriteStops);
  const removeRoute = useFavoriteStore(s => s.removeRoute);
  const removeStop = useFavoriteStore(s => s.removeStop);
  const [expanded, setExpanded] = useState('');
  if (!routes.length && !stops.length) {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>{en ? 'No favorites yet' : '尚未有收藏'}</Text>
        <Text style={styles.muted}>{en ? 'Choose a route and tap a stop to save it.' : '選擇路線並展開車站，即可收藏。'}</Text>
        <Pressable accessibilityRole="button" style={styles.button} onPress={() => router.push('/search')}>
          <Text style={styles.link}>{en ? 'Find a route' : '查找路線'}</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <ScrollView style={styles.list} contentContainerStyle={styles.content}>
      {routes.length ? <Text style={styles.heading}>{t('favorites.routes')} · {routes.length}</Text> : null}
      {routes.map(item => {
        const path = routeDetailPath(item);
        const code = item.provider === 'MTR' ? railLineName(item.route, en) : formatPublicRouteCode(item.provider, item.route);
        const special = item.provider === 'KMB' && item.serviceType > 1
          ? ' · ' + t('search.special', { number: item.serviceType }) : '';
        return (
          <View key={path} style={styles.card}>
            <View style={styles.row}>
              <Pressable accessibilityRole="button" style={styles.main} onPress={() => router.push(path as never)}>
                <Text style={styles.title}>{t('providers.' + item.provider)} {code}{special} → {en ? item.dest_en : item.dest_tc}</Text>
                <Text style={styles.muted}>{en ? item.stopNameEn : item.stopNameTc}</Text>
                {item.serviceNote && <Text style={styles.muted}>{en ? item.serviceNote.en : item.serviceNote.zh}</Text>}
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.button} onPress={() => removeRoute(item)}>
                <Text style={styles.remove}>{t('common.delete')}</Text>
              </Pressable>
            </View>
            {item.terminus ? <Text style={styles.muted}>{en ? 'Terminus' : '終點站'}</Text> :
              <ArrivalTimes query={item} partner={item.partner} />}
          </View>
        );
      })}
      {stops.length ? <Text style={styles.heading}>{t('favorites.stops')} · {stops.length}</Text> : null}
      {stops.map(item => {
        const provider = item.provider || 'KMB';
        const key = provider + ':' + item.stopId;
        const query = item.route && item.bound ? { ...item, provider, route: item.route, bound: item.bound } : undefined;
        return (
          <View key={key} style={styles.card}>
            <View style={styles.row}>
              <Pressable accessibilityRole="button" style={styles.main} onPress={() =>
                query ? router.push(routeDetailPath(query) as never) : setExpanded(key === expanded ? '' : key)}>
                <Text style={styles.title}>{en ? item.name_en : item.name_tc}</Text>
                <Text style={styles.muted}>{t('providers.' + provider)} · {query
                  ? formatPublicRouteCode(provider, query.route) + ' ' + t(query.bound === 'O' ? 'search.outbound' : 'search.inbound')
                  : (en ? 'All routes at this stop' : '查看本站所有路線')}</Text>
                {item.serviceNote && <Text style={styles.muted}>{en ? item.serviceNote.en : item.serviceNote.zh}</Text>}
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.button} onPress={() => removeStop(item.stopId, provider)}>
                <Text style={styles.remove}>{t('common.delete')}</Text>
              </Pressable>
            </View>
            {item.terminus ? <Text style={styles.muted}>{en ? 'Terminus' : '終點站'}</Text> :
              query ? <ArrivalTimes query={query} partner={item.partner} /> : expanded === key ? <LegacyStop stop={item} /> : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: COLORS.bgSystem, gap: 12, padding: 20 },
  list: { flex: 1, backgroundColor: COLORS.bgSystem },
  content: { width: '100%', maxWidth: 700, alignSelf: 'center', paddingHorizontal: 14, paddingBottom: 24 },
  heading: { color: COLORS.textPrimary, fontSize: 18, fontWeight: '700', marginVertical: 14 },
  card: { backgroundColor: COLORS.bgCard, borderRadius: 14, padding: 14, marginBottom: 8, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  main: { flex: 1, minHeight: 46, justifyContent: 'center', gap: 5 },
  title: { color: COLORS.ink, fontWeight: '700', fontSize: 16 },
  muted: { color: COLORS.textSecondary, fontSize: 14 },
  button: { minHeight: 44, paddingHorizontal: 8, justifyContent: 'center' },
  remove: { color: COLORS.hkRed, fontSize: 14 },
  link: { color: COLORS.jade, fontWeight: '600', fontSize: 16 },
});
