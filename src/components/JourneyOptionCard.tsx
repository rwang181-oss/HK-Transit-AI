import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { JourneyOption } from '@/src/stores/journeyStore';
import type { JourneyPolicy } from '@/src/journey/model/types';
import { COLORS } from '@/src/utils/constants';
import { formatPublicRouteCode, railLineName } from '@/src/journey/providers/routeDisplay';

interface JourneyOptionCardProps {
  option: JourneyOption;
  rank: number;
  policy: JourneyPolicy;
  selected: boolean;
  expanded: boolean;
  scheduled?: boolean;
  hubName: (hubId: string) => string;
  onSelect: () => void;
  onToggle: () => void;
  onStart: () => void;
  onOpenEta: () => void;
}

const POLICY_LABELS: Record<JourneyPolicy, { en: string; zh: string }> = {
  recommended: { en: 'Comprehensive', zh: '綜合推薦' },
  direct: { en: 'Direct first', zh: '直達優先' },
  oneTransfer: { en: 'At most 1 transfer', zh: '最多一次換乘' },
  fastest: { en: 'Fastest', zh: '最快' },
  lessWalking: { en: 'Less walking', zh: '少步行' },
};

function formatClock(timestamp: number, locale: string): string {
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-HK' : 'zh-HK', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Hong_Kong',
  }).format(new Date(timestamp));
}

export function JourneyOptionCard({
  option,
  rank,
  policy,
  selected,
  expanded,
  scheduled,
  hubName,
  onSelect,
  onToggle,
  onStart,
  onOpenEta,
}: JourneyOptionCardProps) {
  const { t, i18n } = useTranslation();
  const language = i18n.language === 'en' ? 'en' : 'zh';
  const rides = option.itinerary.legs.filter(leg => leg.kind === 'ride');
  const serviceName = (leg: typeof rides[number]) => {
    const code = formatPublicRouteCode(leg.provider, leg.route);
    const name = leg.provider === 'MTR' ? railLineName(code, language === 'en') : code;
    return t('providers.' + leg.provider) + ' ' + name;
  };
  const services = rides.map(serviceName).join(' → ');
  const arrival = `${formatClock(option.arrivalWindow.earliestArrivalMs, i18n.language)}–${formatClock(
    option.arrivalWindow.latestArrivalMs,
    i18n.language
  )}`;
  const transferLabel = option.itinerary.isDirect
    ? language === 'en' ? 'Direct' : '直達'
    : language === 'en'
      ? `${option.itinerary.transfers} transfer${option.itinerary.transfers === 1 ? '' : 's'}`
      : `換乘 ${option.itinerary.transfers} 次`;
  const walkNotes = (walk?: JourneyOption['access']) => {
    if (!walk) return '';
    const details = [];
    if (walk.exit) details.push(language === 'en' ? 'Exit ' + walk.exit : walk.exit + ' 出入口');
    if (walk.insideMinutes) {
      const minutes = Math.round(walk.insideMinutes);
      details.push(language === 'en' ? 'incl. ~' + minutes + ' min in station' : '含站內約 ' + minutes + ' 分鐘');
    }
    if (walk.buildingMeters) {
      details.push(language === 'en' ? 'via a mapped entrance, ~' + walk.buildingMeters + ' m inside'
        : '經已標示出入口，場內約 ' + walk.buildingMeters + ' 米');
    }
    if (walk.startGapMeters) details.push(language === 'en' ? 'first ~' + walk.startGapMeters + ' m estimated'
      : '起段約 ' + walk.startGapMeters + ' 米為估算');
    if (walk.endGapMeters) details.push(language === 'en' ? 'last ~' + walk.endGapMeters + ' m estimated'
      : '末段約 ' + walk.endGapMeters + ' 米為估算');
    if (walk.source === 'estimated' && walk.meters && !walk.startGapMeters && !walk.endGapMeters)
      details.push(language === 'en' ? 'estimated walk' : '步行估算');
    return details.length ? ' · ' + details.join(' · ') : '';
  };
  const walks = [option.access, option.egress, ...option.itinerary.legs.map(l => l.walk)];
  const inside = walks.some(w => w?.insideMinutes);
  const buildings = walks.reduce((s, w) => s + (w?.buildingMeters || 0), 0);
  const gaps = walks.reduce((s, w) => s + (w?.startGapMeters || 0) + (w?.endGapMeters || 0), 0);
  const fallback = walks.some(w => w?.source === 'estimated' && w.meters && !w.startGapMeters && !w.endGapMeters);
  const en = language === 'en';
  const labels = [];
  if (option.walkingSource === 'routed' || (gaps && !fallback))
    labels.push(en ? 'Road-routed walk' : '按行人道路計算');
  if (gaps) labels.push(en ? '~' + gaps + ' m unmapped' : '接駁約 ' + gaps + ' 米為估算');
  if (buildings) labels.push(en ? '~' + buildings + ' m indoors' : '場內約 ' + buildings + ' 米為估算');
  if (inside) labels.push(en ? 'estimated station time' : '站內時間為估算');
  if (fallback || !labels.length) labels.push(en ? 'Walking estimate' : '步行時間為估算');
  const walkingSourceLabel = labels.join(' · ');

  return (
    <View style={[styles.card, selected && styles.cardSelected]}>
      <Pressable accessibilityRole="button" onPress={onSelect} style={styles.summaryButton}>
        <View style={styles.topRow}>
          <View style={styles.timeRow}>
            <Text style={styles.totalTime}>{option.totalMinutes}</Text>
            <Text style={styles.minuteLabel}>{t('eta.min')}</Text>
          </View>
          <View style={styles.arrivalBlock}>
            {rank === 0 ? (
              <Text style={styles.recommended}>{POLICY_LABELS[policy][language]}</Text>
            ) : null}
            <Text style={styles.arrival}>{t('journey.arrive')} {arrival}</Text>
          </View>
        </View>

        {rides.length > 0 ? (
          <Text style={styles.routeTitle} numberOfLines={2}>
            {services} · {hubName(rides[0].fromHubId)} → {hubName(rides[rides.length - 1].toHubId)}
          </Text>
        ) : null}

        <View style={styles.metrics}>
          <Text style={[styles.metric, option.itinerary.isDirect && styles.directMetric]}>{transferLabel}</Text>
          {option.walkingMeters > 0 && (
            <Text style={styles.metric}>
              {t('journey.walk')} {Math.round(option.walkingMeters)} m · {Math.max(1, Math.round(option.walkingMinutes))} {t('eta.min')}
            </Text>
          )}
          <Text style={styles.metric}>{en ? 'Ride' : '車程'} {Math.round(option.rideMinutes)} {t('eta.min')}</Text>
          <Text style={styles.metric}>{t('journey.wait')} {Math.round(option.waitMin + (option.transferWaitMinutes || 0))} {t('eta.min')}</Text>
        </View>

        <View style={styles.statusRow}>
          <Text style={[styles.status, option.walkingSource === 'routed' && styles.statusRouted]}>
            {option.walkingMeters > 0 || inside ? walkingSourceLabel : ''}
          </Text>
          <Text style={[styles.status, option.waitStatus === 'live' && styles.statusLive]}>
            {option.waitStatus === 'live' ? '● ' : ''}{t(`journey.etaStatus.${option.waitStatus}`)}
          </Text>
        </View>
        {!option.catchable ? <Text style={styles.warning}>{t('journey.nextServiceShort')}</Text> : null}
      </Pressable>

      {expanded ? (
        <View style={styles.details}>
          <View style={styles.detailRow}>
            <Text style={styles.stepIndex}>1</Text>
            <Text style={styles.detailText}>
              {option.walkToStationMeters > 0 ? (
                <>{t('journey.walkToBoard', {
                  minutes: Math.max(1, Math.round(option.walkToStationMin)),
                  station: hubName(option.boardHub.id),
                })} ({Math.round(option.walkToStationMeters)} m){walkNotes(option.access)}</>
              ) : t('journey.boardHere', { station: hubName(option.boardHub.id) })}
            </Text>
          </View>
          {option.itinerary.legs.map((leg, index) => (
            <View key={`${leg.kind}-${index}`} style={styles.detailRow}>
              <Text style={styles.stepIndex}>{index + 2}</Text>
              <Text style={styles.detailText}>
                {leg.kind === 'transfer'
                  ? <>
                      {t('journey.transferStep', { minutes: Math.round(leg.minutes) })}
                      {leg.walk?.meters ? ' (' + Math.round(leg.walk.meters) + ' m)' : ''}
                      {walkNotes(leg.walk)}
                    </>
                  : <>
                      {serviceName(leg)} · {hubName(leg.fromHubId)} → {hubName(leg.toHubId)}
                      {'\n'}{language === 'en' ? 'Ride ~' : '車程約 '}{Math.round(leg.minutes)} {t('eta.min')}
                      {leg.waitMinutes != null ? ' · ' + t('journey.wait') + ' ' + Math.round(leg.waitMinutes) + ' ' + t('eta.min') : ''}
                    </>}
              </Text>
            </View>
          ))}
          <View style={styles.detailRow}>
            <Text style={styles.stepIndex}>{option.itinerary.legs.length + 2}</Text>
            <Text style={styles.detailText}>
              {option.walkFromStationMeters > 0 ? (
                <>{t('journey.walkToDestination', { minutes: Math.max(1, Math.round(option.walkFromStationMin)) })} ({Math.round(option.walkFromStationMeters)} m){walkNotes(option.egress)}</>
              ) : t('journey.arriveHere')}
            </Text>
          </View>
          {!scheduled && option.boardProvider !== 'PTRAM' && option.boardProvider !== 'LRT' && option.boardStopId && option.boardRoute ? (
            <Pressable onPress={onOpenEta} style={styles.etaButton}>
              <Text style={styles.etaButtonText}>{t('journey.viewLiveEta')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View style={styles.actionRow}>
        <Pressable onPress={onToggle} style={styles.secondaryButton}>
          <Text style={styles.secondaryButtonText}>
            {expanded ? t('journey.hideDetails') : t('journey.showDetails')}
          </Text>
        </Pressable>
        {!scheduled && <Pressable onPress={onStart} style={styles.primaryButton}>
          <Text style={styles.primaryButtonText}>{t('navigation.start')}</Text>
        </Pressable>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginHorizontal: 12,
    marginBottom: 10,
    overflow: 'hidden',
  },
  cardSelected: { borderColor: COLORS.jade, borderWidth: 2 },
  summaryButton: { padding: 15 },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  timeRow: { flexDirection: 'row', alignItems: 'baseline' },
  totalTime: { fontSize: 29, lineHeight: 33, fontWeight: '800', color: COLORS.textPrimary },
  minuteLabel: { fontSize: 12, color: COLORS.textSecondary, marginLeft: 4 },
  arrivalBlock: { flex: 1, alignItems: 'flex-end' },
  recommended: { color: COLORS.jade, fontSize: 10, fontWeight: '700', marginBottom: 4 },
  arrival: { color: COLORS.textSecondary, fontSize: 11, textAlign: 'right' },
  routeTitle: { marginTop: 10, color: COLORS.textPrimary, fontSize: 14, fontWeight: '700', lineHeight: 20 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 11 },
  metric: { color: COLORS.textSecondary, fontSize: 11, backgroundColor: COLORS.bgRaised, borderRadius: 9, paddingHorizontal: 8, paddingVertical: 5 },
  directMetric: { color: COLORS.jade, backgroundColor: '#E7F6F3', fontWeight: '700' },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10 },
  status: { color: COLORS.textTertiary, fontSize: 11, flexShrink: 1, lineHeight: 16 },
  statusRouted: { color: COLORS.jade, fontWeight: '600' },
  statusLive: { color: COLORS.etaUrgent, fontWeight: '700' },
  warning: { color: COLORS.etaWarning, fontSize: 10, textAlign: 'right', marginTop: 6 },
  details: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.border, padding: 15, gap: 10, backgroundColor: COLORS.bgRaised },
  detailRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  stepIndex: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#E7F6F3', color: COLORS.jade, fontSize: 10, fontWeight: '700', textAlign: 'center', lineHeight: 22 },
  detailText: { flex: 1, color: COLORS.textSecondary, fontSize: 12, lineHeight: 18 },
  etaButton: { alignSelf: 'flex-start', borderRadius: 10, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bgCard, paddingHorizontal: 11, paddingVertical: 8, marginTop: 2 },
  etaButtonText: { color: COLORS.textPrimary, fontSize: 11, fontWeight: '700' },
  actionRow: { flexDirection: 'row', gap: 8, padding: 11, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.border },
  secondaryButton: { flex: 1, minHeight: 42, borderRadius: 12, borderWidth: 1, borderColor: COLORS.border, justifyContent: 'center', alignItems: 'center' },
  secondaryButtonText: { color: COLORS.textPrimary, fontSize: 12, fontWeight: '600' },
  primaryButton: { flex: 1.25, minHeight: 42, borderRadius: 12, backgroundColor: COLORS.hkRed, justifyContent: 'center', alignItems: 'center' },
  primaryButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
});
