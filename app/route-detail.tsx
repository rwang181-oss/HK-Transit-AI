import { serviceNote, type ServiceNote } from '@/src/journey/search/routeCatalog';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { ArrivalQuery } from '@/src/journey/realtime/stopArrivals';
import { ArrivalTimes } from '@/src/components/StopServices';
import { GoogleMapsLink } from '@/src/components/GoogleMapsLink';
import { loadTransitNetwork } from '@/src/journey/index/loader';
import { findJointStop } from '@/src/journey/index/joint';
import type { JourneyIndexBundle } from '@/src/journey/index/types';
import { getProvider } from '@/src/journey/providers';
import { getRouteServiceKey, type ProviderId } from '@/src/journey/providers/types';
import { parseKmbServiceType } from '@/src/journey/providers/kmbServiceVariant';
import { formatPublicRouteCode, railLineName } from '@/src/journey/providers/routeDisplay';
import {
  indexedRouteDirection, loadRouteDirection, matchingStop, reverseChoice, routeDetailPath,
  type RouteChoice, type RouteDirectionStop, type RouteTarget,
} from '@/src/journey/search/routeDetails';
import { useFavoriteStore } from '@/src/stores/favoriteStore';
import { COLORS } from '@/src/utils/constants';

const providers: ProviderId[] = ['KMB', 'CTB', 'GMB', 'MTR', 'LRT', 'PTRAM'];

function serviceKey(choice: RouteChoice) {
  return getRouteServiceKey(choice.provider, choice.route, choice.bound, choice.routeVariant);
}

interface Direction {
  stops: RouteDirectionStop[];
  index?: JourneyIndexBundle;
  reverse?: RouteChoice;
}

async function loadDirection(target: RouteTarget): Promise<Direction> {
  const { provider, route, bound, routeVariant } = target;
  const reverse = reverseChoice(target);
  const index = await loadTransitNetwork().catch(() => null);
  if (index) {
    const stops = indexedRouteDirection(index, provider, route, bound, routeVariant);
    if (stops.length) {
      return { stops, index, reverse: index.routes[serviceKey(reverse)] ? reverse : undefined };
    }
  }
  const adapter = await getProvider(provider);
  const [stops, routes] = await Promise.all([
    loadRouteDirection(adapter, route, bound, routeVariant),
    adapter.fetchRoutes().catch(() => []),
  ]);
  if (!stops.length) throw new Error('Unknown route');
  return { stops, reverse: routes.some(r => serviceKey(r) === serviceKey(reverse)) ? reverse : undefined };
}

export default function RouteDetailScreen() {
  const { t } = useTranslation();
  const { provider, route, bound, variant, stopId, stopSeq, alightStopId, joint } = useLocalSearchParams<{
    provider: ProviderId; route: string; bound: string; variant?: string;
    stopId?: string; stopSeq?: string; alightStopId?: string; joint?: string;
  }>();
  if (!providers.includes(provider) || !route || typeof route !== 'string' || (bound !== 'O' && bound !== 'I')) {
    return <View style={styles.center}><Text>{t('search.providerUnavailable')}</Text></View>;
  }
  const original = { provider, route, bound: bound as 'O' | 'I', routeVariant: variant, stopId,
    stopSeq: Number(stopSeq) || undefined, alightStopId, joint: joint === '1' };
  return <Directions key={routeDetailPath(original)} original={original} />;
}

function Directions({ original }: { original: RouteTarget }) {
  const [target, setTarget] = useState(original);
  return <StopList key={routeDetailPath(target)} target={target} onReverse={choice =>
    setTarget(serviceKey(choice) === serviceKey(original) ? original : choice)} />;
}

function StopList({ target, onReverse }: { target: RouteTarget; onReverse: (choice: RouteChoice) => void }) {
  const { t, i18n } = useTranslation();
  const en = i18n.language === 'en';
  const [direction, setDirection] = useState<Direction>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState<RouteDirectionStop>();
  const scroll = useRef<ScrollView>(null);
  const scrollPending = useRef(Boolean(target.stopId));
  const { provider, route, routeVariant } = target;
  const name = provider === 'MTR' ? railLineName(route, en) : formatPublicRouteCode(provider, route);
  const special = provider === 'KMB' && routeVariant
    ? ' · ' + t('search.special', { number: parseKmbServiceType(routeVariant) }) : '';
  const title = t('providers.' + provider) + ' ' + name + special;

  useEffect(() => {
    let active = true;
    setFailed(false);
    void loadDirection(target).then(data => {
      if (!active) return;
      setExpanded(matchingStop(data.stops, target.stopId, target.stopSeq));
      setDirection(data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [target, retry]);

  const stops = direction?.stops || [];
  const index = direction?.index;
  const service = index?.routes[serviceKey(target)];
  const note = index && serviceNote(index, serviceKey(target));
  const first = stops[0]?.stop;
  const last = stops[stops.length - 1]?.stop;
  const origin = en ? service?.names?.[0] || first?.name_en : service?.names?.[1] || first?.name_tc;
  const dest_en = service?.names?.[2] || last?.name_en || '';
  const dest_tc = service?.names?.[3] || last?.name_tc || '';
  const missing = target.stopId && !matchingStop(stops, target.stopId, target.stopSeq);
  const partner = expanded && index && service && findJointStop(index, service, expanded.link.seq - 1);
  const other = partner ? {
    provider: partner.route.provider, route: partner.route.route, bound: partner.route.bound,
    routeVariant: partner.route.routeVariant, stopId: partner.stopId, stopSeq: partner.seq + 1,
  } : undefined;

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ title }} />
      {!direction ? (
        <View style={styles.center}>
          <Text style={styles.message}>{failed ? t('search.providerUnavailable') : t('home.loading')}</Text>
          {failed && <Pressable accessibilityRole="button" style={styles.action} onPress={() => setRetry(n => n + 1)}>
            <Text style={styles.actionText}>{t('common.retry')}</Text>
          </Pressable>}
        </View>
      ) : (
        <>
          <View style={styles.toolbar}>
            <Text style={styles.heading}>{origin} → {en ? dest_en : dest_tc}</Text>
            {direction.reverse && <Pressable accessibilityRole="button" style={styles.action} onPress={() => onReverse(direction.reverse!)}>
              <Text style={styles.actionText}>⇄ {en ? 'Reverse' : '換方向'}</Text>
            </Pressable>}
          </View>
          {note && <Text style={styles.note}>{en ? note.en : note.zh}</Text>}
          {missing ? (
            <Text style={styles.notice}>{en ? 'This stop has changed. Choose a stop below.' : '原車站或站序已變更，請重新選站。'}</Text>
          ) : null}
          <ScrollView ref={scroll} contentContainerStyle={styles.list}>
            {stops.map(row => {
              const { link, stop } = row;
              const open = expanded === row;
              const stopName = en ? stop.name_en : stop.name_tc;
              return (
                <View key={link.seq + '-' + link.stopId} style={[styles.stop, open && styles.active]}
                  onLayout={event => {
                    if (open && scrollPending.current && target.stopId === stop.stopId) {
                      scrollPending.current = false;
                      scroll.current?.scrollTo({ y: event.nativeEvent.layout.y, animated: true });
                    }
                  }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }}
                    style={styles.stopHeader}
                    onPress={() => {
                      scrollPending.current = false;
                      setExpanded(open ? undefined : row);
                    }}>
                    <Text style={styles.sequence}>{link.seq}</Text>
                    <Text style={styles.stopName}>{stopName || stop.stopId}</Text>
                    <Text style={styles.message}>{open ? '−' : '+'}</Text>
                  </Pressable>
                  {open && (
                    <View style={styles.panel}>
                      {row === stops[stops.length - 1] ? (
                        <Text style={styles.message}>{en ? 'Terminus' : '終點站'}</Text>
                      ) : (
                        <ArrivalTimes detailed query={{
                          ...target, stopId: stop.stopId, stopSeq: link.seq,
                          alightStopId: stop.stopId === target.stopId ? target.alightStopId : undefined,
                        }} partner={other} />
                      )}
                      <GoogleMapsLink action="walk" destination={stop}
                        label={en ? 'Walk to stop in Google Maps' : 'Google 地圖帶我到站'} />
                      <FavoriteActions row={row} target={target} note={note} dest_en={dest_en} dest_tc={dest_tc} partner={other} terminus={row === stops[stops.length - 1]} />
                    </View>
                  )}
                </View>
              );
            })}
          </ScrollView>
        </>
      )}
    </View>
  );
}

function FavoriteActions({ row, target, dest_en, dest_tc, partner, terminus, note }: {
  row: RouteDirectionStop; target: RouteTarget; dest_en: string; dest_tc: string; partner?: ArrivalQuery; terminus: boolean; note?: ServiceNote;
}) {
  const { i18n } = useTranslation();
  const en = i18n.language === 'en';
  const { isRouteFavorited, isStopFavorited, addRoute, addStop, removeRoute, removeStop } = useFavoriteStore();
  const { stop, link } = row;
  const { provider, route, bound, routeVariant } = target;
  const identity = { provider, route, bound, routeVariant, stopId: stop.stopId, stopSeq: link.seq, joint: !!partner, partner, terminus, serviceNote: note };
  const savedRoute = isRouteFavorited(identity);
  const savedStop = isStopFavorited(stop.stopId, provider);
  return (
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" accessibilityState={{ selected: savedRoute }} style={styles.action}
        onPress={() => savedRoute ? removeRoute(identity) : addRoute({
          ...identity, dest_en, dest_tc, serviceType: parseKmbServiceType(routeVariant),
          stopNameEn: stop.name_en, stopNameTc: stop.name_tc,
        })}>
        <Text style={styles.actionText}>{savedRoute ? '★ ' : '☆ '}
          {en ? (savedRoute ? 'Saved route' : 'Save route') : (savedRoute ? '已收藏路線' : '收藏路線')}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ selected: savedStop }} style={styles.action}
        onPress={() => savedStop ? removeStop(stop.stopId, provider) : addStop({
          ...identity, name_en: stop.name_en, name_tc: stop.name_tc,
        })}>
        <Text style={styles.actionText}>{savedStop ? '★ ' : '☆ '}
          {en ? (savedStop ? 'Saved stop' : 'Save stop') : (savedStop ? '已收藏車站' : '收藏車站')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bgSystem },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
  message: { color: COLORS.textSecondary, fontSize: 15 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  heading: { flex: 1, color: COLORS.ink, fontSize: 16, fontWeight: '700' },
  list: { paddingBottom: 24, width: '100%', maxWidth: 700, alignSelf: 'center' },
  note: { fontSize: 13, color: COLORS.textSecondary, marginHorizontal: 16, marginBottom: 10 },
  notice: { color: COLORS.hkRed, fontSize: 14, marginHorizontal: 16, marginBottom: 10 },
  stop: { backgroundColor: COLORS.bgCard, marginHorizontal: 12, marginVertical: 3, borderRadius: 12,
    borderColor: COLORS.border, borderWidth: 1 },
  active: { borderColor: COLORS.jade },
  stopHeader: { flexDirection: 'row', alignItems: 'center', padding: 14, minHeight: 50 },
  sequence: { color: COLORS.hkRed, width: 34, fontSize: 16, fontWeight: '700' },
  stopName: { flex: 1, color: COLORS.textPrimary, fontSize: 16 },
  panel: { marginLeft: 48, paddingRight: 10, paddingBottom: 10, gap: 10 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  action: { minHeight: 42, borderRadius: 12, backgroundColor: '#DEF3EF', justifyContent: 'center', paddingHorizontal: 12 },
  actionText: { color: COLORS.jade, fontWeight: '600', fontSize: 14 },
});
