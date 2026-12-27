import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { routeDetailPath, type StopService } from '../journey/search/routeDetails';
import { fetchStopArrivals, supportsArrivals, type ArrivalQuery } from '../journey/realtime/stopArrivals';
import { useForegroundTimer } from '../hooks/useForegroundTimer';
import type { ETA } from '../journey/providers/types';
import { formatPublicRouteCode, railLineName } from '../journey/providers/routeDisplay';
import { parseKmbServiceType } from '../journey/providers/kmbServiceVariant';
import { COLORS, ETA_REFRESH_INTERVAL } from '../utils/constants';
import { stationName } from '../journey/providers/mtrTime';
import { formatMinutesLeft } from '../utils/formatters';

interface ArrivalProps {
  query: ArrivalQuery;
  partner?: ArrivalQuery;
  detailed?: boolean;
}

export function ArrivalTimes(props: ArrivalProps) {
  const key = routeDetailPath(props.query) + (props.partner ? routeDetailPath(props.partner) : '');
  return <ArrivalList key={key} {...props} />;
}

function ArrivalList({ query, partner, detailed }: ArrivalProps) {
  const { t, i18n } = useTranslation();
  const en = i18n.language === 'en';
  const [data, setData] = useState<{ rows: ETA[]; error: boolean; time: number }>();
  const [now, setNow] = useState(Date.now);
  const pending = useRef(false);
  const enabled = supportsArrivals(query.provider);
  const refresh = async (fresh = false) => {
    if (pending.current) return;
    pending.current = true;
    try {
      const inputs = partner ? [query, partner] : [query];
      const results = await Promise.allSettled(inputs.map((input) => fetchStopArrivals(input, fresh)));
      const rows = results
        .flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
        .sort((a, b) => Date.parse(a.eta) - Date.parse(b.eta));
      setNow(Date.now());
      setData({ rows, error: results.some((row) => row.status === 'rejected'), time: Date.now() });
    } finally {
      pending.current = false;
    }
  };
  useForegroundTimer(refresh, ETA_REFRESH_INTERVAL, enabled);
  useForegroundTimer(() => setNow(Date.now()), detailed ? 1000 : 5000, enabled);

  if (!enabled) return <Text style={styles.hint}>{en ? 'Timetable only' : '只提供班次估算'}</Text>;
  if (!data) return <Text style={styles.hint}>{t('home.loading')}</Text>;
  const age = Math.max(0, now - data.time);
  const hhmm = new Date(data.time + 8 * 3600_000).toISOString().slice(11, 16);
  const updated = en ? 'Checked ' + hhmm : hhmm + ' 查詢';
  const stale = age >= ETA_REFRESH_INTERVAL * 2;
  const labels = stale
    ? []
    : data.rows.flatMap((row) => {
        const minutes = formatMinutesLeft(row.eta, now);
        if (minutes == null) return [];
        const value = minutes ? minutes + ' ' + t('eta.min') : t('eta.arriving');
        if (detailed && row.destCode) return [stationName(row.destCode, en) + ' ' + value];
        return [partner ? t('providers.' + row.provider) + ' ' + value : value];
      });
  return (
    <View style={styles.arrivals}>
      {labels.length ? (
        <Text style={styles.live}>
          {detailed ? t('eta.nextBus') + '  ' : ''}
          {labels.slice(0, detailed ? 3 : 2).join(' · ')}
        </Text>
      ) : !data.error && !stale ? (
        <Text style={styles.hint}>{t('eta.unavailable')}</Text>
      ) : null}
      {data.error || stale ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.retry')}
          onPress={() => refresh(true)}
          style={styles.retry}
        >
          <Text style={styles.error}>
            {labels.length ? (en ? 'Partial data' : '部分資料未能更新') : t('eta.loadError')} ·{' '}
            {t('common.retry')}
          </Text>
        </Pressable>
      ) : detailed ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={en ? 'Refresh departures' : '更新到站時間'}
          style={styles.retry}
          onPress={() => refresh(true)}
        >
          <Text style={styles.hint}>
            {updated} ·{' '}
            {t('eta.refreshingIn', { seconds: Math.max(0, Math.ceil((ETA_REFRESH_INTERVAL - age) / 1000)) })}{' '}
            ↻
          </Text>
        </Pressable>
      ) : labels.length ? (
        <Text style={styles.checked}>{updated}</Text>
      ) : null}
    </View>
  );
}

export function StopServices({ services }: { services: StopService[] }) {
  const { t, i18n } = useTranslation();
  const en = i18n.language === 'en';
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  return (
    <View>
      {!services.length && (
        <Text style={styles.hint}>{en ? 'No departures at this stop' : '本站沒有可上車的路線'}</Text>
      )}
      {(expanded ? services : services.slice(0, 3)).map((service) => {
        const code =
          service.provider === 'MTR'
            ? railLineName(service.route, en)
            : formatPublicRouteCode(service.provider, service.route);
        const extra =
          service.provider === 'KMB' && service.routeVariant
            ? ' · ' + t('search.special', { number: parseKmbServiceType(service.routeVariant) })
            : '';
        const repeated = services.some(
          (other) =>
            other !== service &&
            other.provider === service.provider &&
            other.route === service.route &&
            other.bound === service.bound &&
            other.routeVariant === service.routeVariant
        );
        const path = routeDetailPath(service);
        return (
          <View style={styles.service} key={path}>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push(path as never)}
              style={styles.description}
            >
              <Text style={styles.route}>
                {t('providers.' + service.provider)} {code}
                {extra}
                {repeated ? ' · #' + service.stopSeq : ''}
              </Text>
              <Text style={styles.destination}>{en ? 'To ' + service.dest_en : '往 ' + service.dest_tc}</Text>
              {service.serviceNote && (
                <Text style={styles.destination}>{en ? service.serviceNote.en : service.serviceNote.zh}</Text>
              )}
            </Pressable>
            <View style={styles.times}>
              {service.terminus ? (
                <Text style={styles.hint}>{en ? 'Terminus' : '終點站'}</Text>
              ) : (
                <ArrivalTimes query={service} />
              )}
            </View>
          </View>
        );
      })}
      {services.length > 3 && (
        <Pressable accessibilityRole="button" style={styles.more} onPress={() => setExpanded(!expanded)}>
          <Text style={styles.route}>
            {expanded ? (en ? 'Show less' : '收起') : t('search.more') + ' (' + (services.length - 3) + ')'}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  service: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.border,
  },
  description: { flex: 1, minHeight: 48, justifyContent: 'center', paddingVertical: 8 },
  times: { maxWidth: '44%', alignItems: 'flex-end' },
  route: { fontSize: 14, fontWeight: '700', color: COLORS.ink },
  destination: { fontSize: 13, color: COLORS.textSecondary, marginTop: 3 },
  arrivals: { gap: 4 },
  live: { fontWeight: '700', fontSize: 14, color: COLORS.jade },
  checked: { fontSize: 11, textAlign: 'right', color: COLORS.textSecondary },
  hint: { fontSize: 12, color: COLORS.textSecondary },
  error: { fontSize: 13, color: COLORS.hkRed },
  retry: { minHeight: 40, justifyContent: 'center' },
  more: { alignItems: 'center', paddingVertical: 12 },
});
