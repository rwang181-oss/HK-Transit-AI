import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { IndexedJourneyOption as JourneyOption, IndexedJourneyLeg } from '@/src/journey/index/types';
import type { JourneyPolicy } from '@/src/journey/model/types';
import { GoogleMapsLink } from './GoogleMapsLink';
import type { MapPoint } from '@/src/journey/geo/googleMaps';
import { boardingTarget, destinationTarget } from '@/src/journey/index/walkingTargets';
import { COLORS } from '@/src/utils/constants';
import { formatPublicRouteCode, railLineName } from '@/src/journey/providers/routeDisplay';

interface JourneyOptionCardProps {
  option: JourneyOption;
  googleOrigin?: MapPoint;
  googleDestination?: MapPoint;
  rank: number;
  fastest: boolean;
  now: number;
  policy: JourneyPolicy;
  selected: boolean;
  expanded: boolean;
  scheduled?: boolean;
  navigationActive?: boolean;
  navigating?: boolean;
  hubName: (hubId: string) => string;
  onSelect: () => void;
  onToggle: () => void;
  onStart: () => void;
  onOpenEta: (leg: IndexedJourneyLeg) => void;
}

const POLICY_LABELS: Record<JourneyPolicy, { en: string; zh: string }> = {
  recommended: { en: 'Recommended', zh: '推薦' },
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
  googleOrigin,
  googleDestination,
  rank,
  fastest,
  now,
  policy,
  selected,
  expanded,
  scheduled,
  navigationActive,
  navigating,
  hubName,
  onSelect,
  onToggle,
  onStart,
  onOpenEta,
}: JourneyOptionCardProps) {
  const { t, i18n } = useTranslation();
  const language = i18n.language === 'en' ? 'en' : 'zh';
  const rides = option.itinerary.legs.filter((leg) => leg.kind === 'ride');
  const end = googleDestination && destinationTarget(googleDestination, option.egress);
  const serviceName = (leg: (typeof rides)[number]) => {
    const code = formatPublicRouteCode(leg.provider, leg.route);
    const name = leg.provider === 'MTR' ? railLineName(code, language === 'en') : code;
    return (
      (leg.joint ? (language === 'en' ? 'KMB / Citybus' : '九巴／城巴') : t('providers.' + leg.provider)) +
      ' ' +
      name
    );
  };
  const services = rides.map(serviceName).join(' → ');
  const arrival = `${formatClock(option.arrivalWindow.earliestArrivalMs, i18n.language)}–${formatClock(
    option.arrivalWindow.latestArrivalMs,
    i18n.language
  )}`;
  const transferLabel = option.itinerary.isDirect
    ? language === 'en'
      ? 'Direct'
      : '直達'
    : language === 'en'
      ? `${option.itinerary.transfers} transfer${option.itinerary.transfers === 1 ? '' : 's'}`
      : `換乘 ${option.itinerary.transfers} 次`;
  const walkNotes = (walk?: JourneyOption['access']) => {
    if (!walk) return '';
    const details = [];
    if (walk.exit) {
      const gates = walk.exit
        .replace(/\bHOK /g, language === 'en' ? 'Hong Kong ' : '香港站 ')
        .replace(/\bCEN /g, language === 'en' ? 'Central ' : '中環站 ');
      if (option.walkOnly && gates.includes(' → ')) {
        const [a, b] = gates.split(' → ');
        const gate = (name: string, exit: string) =>
          language === 'en' ? name + ' Exit ' + exit : name + ' ' + exit + ' 出入口';
        details.push(gate(hubName(option.boardHub.id), a) + ' → ' + gate(hubName(option.alightHub.id), b));
      } else details.push(language === 'en' ? 'Exit ' + gates : gates + ' 出入口');
    }
    if (walk.insideMinutes) {
      const minutes = Math.round(walk.insideMinutes);
      details.push(
        language === 'en' ? 'incl. ~' + minutes + ' min in station' : '含站內約 ' + minutes + ' 分鐘'
      );
    }
    if (walk.buildingMeters) {
      details.push(
        language === 'en'
          ? 'via a mapped entrance, ~' + walk.buildingMeters + ' m inside'
          : '經已標示出入口，場內約 ' + walk.buildingMeters + ' 米'
      );
    }
    if (walk.startGapMeters)
      details.push(
        language === 'en'
          ? 'first ~' + walk.startGapMeters + ' m estimated'
          : '起段約 ' + walk.startGapMeters + ' 米為估算'
      );
    if (walk.endGapMeters)
      details.push(
        language === 'en'
          ? 'last ~' + walk.endGapMeters + ' m estimated'
          : '末段約 ' + walk.endGapMeters + ' 米為估算'
      );
    if (walk.source === 'estimated' && walk.meters && !walk.startGapMeters && !walk.endGapMeters)
      details.push(language === 'en' ? 'estimated walk' : '步行估算');
    return details.length ? ' · ' + details.join(' · ') : '';
  };
  const walks = [option.access, option.egress, ...option.itinerary.legs.map((l) => l.walk)];
  const inside = walks.some((w) => w?.insideMinutes);
  const buildings = walks.reduce((s, w) => s + (w?.buildingMeters || 0), 0);
  const gaps = walks.reduce((s, w) => s + (w?.startGapMeters || 0) + (w?.endGapMeters || 0), 0);
  const fallback = walks.some(
    (w) => w?.source === 'estimated' && w.meters && !w.startGapMeters && !w.endGapMeters
  );
  const en = language === 'en';
  const labels = [];
  if (option.walkingSource === 'routed' || (gaps && !fallback))
    labels.push(en ? 'Road-routed walk' : '按行人道路計算');
  if (gaps) labels.push(en ? '~' + gaps + ' m unmapped' : '接駁約 ' + gaps + ' 米為估算');
  if (buildings) labels.push(en ? '~' + buildings + ' m indoors' : '場內約 ' + buildings + ' 米為估算');
  if (inside) labels.push(en ? 'estimated station time' : '站內時間為估算');
  if (fallback || !labels.length) labels.push(en ? 'Walking estimate' : '步行時間為估算');
  const walkingSourceLabel = labels.join(' · ');

  const waitSeconds = Math.ceil((option.departureAtMs - now) / 1000 - option.walkToStationMin * 60);
  const valid = option.waitStatus === 'live' && waitSeconds > 0 && now - (option.checkedAtMs ?? 0) < 65_000;
  const expired = option.waitStatus === 'live' && !valid;
  const countdown = Math.floor(waitSeconds / 60) + ':' + String(waitSeconds % 60).padStart(2, '0');
  const total = valid
    ? Math.max(1, Math.round((option.arrivalWindow.estimatedArrivalMs - now) / 60000))
    : option.totalMinutes;
  const wait = expired ? '—' : valid ? countdown : Math.round(option.waitMin) + ' ' + t('eta.min');
  const status = expired
    ? en
      ? 'Updating departure'
      : '正在更新班次'
    : valid
      ? (en ? 'Live' : '實時') +
        ' · ' +
        formatClock(option.checkedAtMs!, i18n.language) +
        (en ? ' updated' : ' 更新')
      : t('journey.etaStatus.' + option.waitStatus);
  const best = rank === 0 && !(policy === 'fastest' && !fastest);
  return (
    <View style={[styles.card, selected && styles.cardSelected]}>
      <Pressable accessibilityRole="button" onPress={onSelect} style={styles.summaryButton}>
        <View style={styles.topRow}>
          <View style={styles.timeRow}>
            <Text style={styles.totalTime}>{expired ? '—' : total}</Text>
            <Text style={styles.minuteLabel}>{t('eta.min')}</Text>
          </View>
          <View style={styles.arrivalBlock}>
            <Text style={styles.recommended}>
              {[
                best ? POLICY_LABELS[policy][language] : '',
                fastest && (!best || policy !== 'fastest') ? t('journey.fastest') : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            {!expired && (
              <Text style={styles.arrival}>
                {t('journey.arrive')} {arrival}
              </Text>
            )}
          </View>
        </View>
        <Text style={styles.routeTitle}>
          {option.walkOnly ? (en ? 'Walk all the way' : '全程步行') : services}
        </Text>
        {rides.length > 0 && (
          <Text style={styles.stations}>
            {hubName(rides[0].fromHubId)} → {hubName(rides[rides.length - 1].toHubId)}
          </Text>
        )}
        <View style={styles.metrics}>
          {!option.walkOnly && <Text style={[styles.metric, styles.directMetric]}>{transferLabel}</Text>}
          {option.walkingMeters > 0 && (
            <Text style={styles.metric}>
              {t('journey.walk')} {option.walkingMeters} m · {Math.max(1, Math.round(option.walkingMinutes))}{' '}
              {t('eta.min')}
            </Text>
          )}
          {!option.walkOnly && (
            <Text style={styles.metric}>
              {en ? 'Ride' : '車程'} {Math.round(option.rideMinutes)} {t('eta.min')}
            </Text>
          )}
        </View>
        {!option.walkOnly && (
          <View style={styles.statusRow}>
            <Text style={styles.wait}>
              {rides.length > 1 ? (en ? 'First wait' : '首程候車') : t('journey.wait')} {wait}
            </Text>
            <Text style={[styles.status, valid && styles.statusLive]}>{status}</Text>
          </View>
        )}
        {rides.length > 1 && (
          <Text style={styles.status}>
            {en ? 'Estimated transfer wait' : '轉乘候車估算'} {Math.round(option.transferWaitMinutes)}{' '}
            {t('eta.min')}
          </Text>
        )}
        {(option.walkingMeters > 0 || inside) && (
          <Text style={[styles.status, option.walkingSource === 'routed' && styles.statusRouted]}>
            {walkingSourceLabel}
          </Text>
        )}
        {!option.catchable && !option.walkOnly && (
          <Text style={styles.warning}>{t('journey.nextServiceShort')}</Text>
        )}
      </Pressable>

      <View style={styles.actionRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={onToggle}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryButtonText}>
            {expanded ? t('journey.hideDetails') : t('journey.showDetails')}
          </Text>
        </Pressable>
        {!scheduled && (!navigationActive || navigating) && (
          <Pressable accessibilityRole="button" onPress={onStart} style={styles.primaryButton}>
            <Text style={styles.primaryButtonText}>
              {t(navigating ? 'navigation.open' : 'navigation.start')}
            </Text>
          </Pressable>
        )}
      </View>

      {expanded && (
        <View style={styles.details}>
          {!option.walkOnly && rides[0] && (
            <View style={styles.detailRow}>
              <Text style={styles.stepIndex}>1</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.detailText}>
                  {option.walkToStationMeters > 0
                    ? t('journey.walkToBoard', {
                        minutes: Math.max(1, Math.round(option.walkToStationMin)),
                        station: hubName(option.boardHub.id),
                      }) +
                      ' (' +
                      option.walkToStationMeters +
                      ' m)'
                    : t('journey.boardHere', { station: hubName(option.boardHub.id) })}
                  {walkNotes(option.access)}
                </Text>
                <GoogleMapsLink
                  action="walk"
                  destination={boardingTarget(rides[0], option.access)}
                  label={en ? 'Google Maps · Walk to boarding stop' : 'Google 地圖 · 步行到上車站'}
                />
              </View>
            </View>
          )}
          {option.itinerary.legs.map((leg, index) => (
            <View key={index} style={styles.detailRow}>
              <Text style={styles.stepIndex}>{index + 2}</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.detailText}>
                  {leg.kind === 'transfer'
                    ? t('journey.transferStep', { minutes: Math.round(leg.minutes) }) +
                      (leg.walk?.meters ? ' (' + Math.round(leg.walk.meters) + ' m)' : '') +
                      walkNotes(leg.walk)
                    : serviceName(leg) +
                      ' · ' +
                      hubName(leg.fromHubId) +
                      ' → ' +
                      hubName(leg.toHubId) +
                      '\n' +
                      (en ? 'Ride ~' : '車程約 ') +
                      Math.round(leg.minutes) +
                      ' ' +
                      t('eta.min') +
                      ' · ' +
                      t('journey.wait') +
                      ' ' +
                      (leg === rides[0]
                        ? wait
                        : Math.round(leg.waitMinutes ?? 0) +
                          ' ' +
                          t('eta.min') +
                          (en ? ' est.' : '（估算）'))}
                </Text>
                {leg.kind === 'transfer' &&
                option.itinerary.legs[index + 1]?.kind === 'ride' &&
                leg.walk?.meters ? (
                  <GoogleMapsLink
                    action="walk"
                    destination={boardingTarget(option.itinerary.legs[index + 1], leg.walk)}
                    label={en ? 'Google Maps · Walk to next stop' : 'Google 地圖 · 步行到轉車站'}
                  />
                ) : null}
                {leg.kind === 'ride' && leg.boardStopId && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onOpenEta(leg)}
                    style={styles.etaButton}
                  >
                    <Text style={styles.etaButtonText}>
                      {scheduled || leg.provider === 'LRT' || leg.provider === 'PTRAM'
                        ? en
                          ? 'Stops & save'
                          : '車站及收藏'
                        : en
                          ? 'Departures & save'
                          : '到站時間及收藏'}{' '}
                      ›
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          ))}
          <View style={styles.detailRow}>
            <Text style={styles.stepIndex}>{option.walkOnly ? 1 : option.itinerary.legs.length + 2}</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.detailText}>
                {option.walkFromStationMeters > 0
                  ? t('journey.walkToDestination', {
                      minutes: Math.max(1, Math.round(option.walkFromStationMin)),
                    }) +
                    ' (' +
                    Math.round(option.walkFromStationMeters) +
                    ' m)'
                  : t('journey.arriveHere')}
                {walkNotes(option.egress)}
              </Text>
              {end && (option.walkOnly || option.walkFromStationMeters > 0) && (
                <GoogleMapsLink
                  action="walk"
                  destination={end}
                  origin={
                    option.walkOnly && googleOrigin
                      ? option.egress?.exit?.includes('→')
                        ? option.geometry[0]
                        : googleOrigin
                      : undefined
                  }
                  label={
                    en
                      ? option.walkOnly && googleOrigin
                        ? 'Google Maps · Walking route'
                        : 'Google Maps · Walk to destination'
                      : option.walkOnly && googleOrigin
                        ? 'Google 地圖 · 查看步行路線'
                        : 'Google 地圖 · 步行到目的地'
                  }
                />
              )}
            </View>
          </View>
        </View>
      )}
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
  summaryButton: { padding: 14, paddingBottom: 10 },
  stations: { fontSize: 13, lineHeight: 19, marginTop: 3, color: '#42536A' },
  wait: { fontSize: 14, fontWeight: '700', color: COLORS.ink, fontVariant: ['tabular-nums'] },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  timeRow: { flexDirection: 'row', alignItems: 'baseline' },
  totalTime: { fontSize: 29, lineHeight: 33, fontWeight: '800', color: COLORS.textPrimary },
  minuteLabel: { fontSize: 12, color: COLORS.textSecondary, marginLeft: 4 },
  arrivalBlock: { flex: 1, alignItems: 'flex-end' },
  recommended: { color: COLORS.jade, fontSize: 10, fontWeight: '700', marginBottom: 4 },
  arrival: { color: COLORS.textSecondary, fontSize: 11, textAlign: 'right' },
  routeTitle: { marginTop: 10, color: COLORS.textPrimary, fontSize: 17, fontWeight: '700', lineHeight: 22 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 11 },
  metric: {
    color: COLORS.textSecondary,
    fontSize: 11,
    backgroundColor: COLORS.bgRaised,
    borderRadius: 9,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  directMetric: { color: COLORS.jade, backgroundColor: '#E7F6F3', fontWeight: '700' },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 10,
  },
  status: { marginTop: 3, color: COLORS.textSecondary, fontSize: 12, flexShrink: 1, lineHeight: 16 },
  statusRouted: { color: COLORS.jade, fontWeight: '600' },
  statusLive: { color: COLORS.jade, fontWeight: '700' },
  warning: { color: COLORS.etaWarning, fontSize: 10, textAlign: 'right', marginTop: 6 },
  details: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.border,
    padding: 15,
    gap: 10,
    backgroundColor: COLORS.bgRaised,
  },
  detailRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  stepIndex: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#E7F6F3',
    color: COLORS.jade,
    fontSize: 10,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 22,
  },
  detailText: { flexShrink: 1, color: COLORS.textSecondary, fontSize: 12, lineHeight: 18 },
  etaButton: {
    alignSelf: 'flex-start',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 11,
    paddingVertical: 8,
    marginTop: 2,
  },
  etaButtonText: { color: COLORS.jade, fontSize: 13, fontWeight: '700' },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
    padding: 11,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.border,
  },
  secondaryButton: {
    flex: 1,
    minHeight: 42,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  secondaryButtonText: { color: COLORS.textPrimary, fontSize: 12, fontWeight: '600' },
  primaryButton: {
    flex: 1.25,
    minHeight: 42,
    borderRadius: 12,
    backgroundColor: COLORS.hkRed,
    justifyContent: 'center',
    alignItems: 'center',
  },
  primaryButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
});
