import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  SafeAreaView,
  ScrollView,
  useWindowDimensions,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { JourneyPolicy } from '@/src/journey/model/types';
import { minibusSuggestions } from '@/src/journey/index/suggestions';
import { formatPublicRouteCode, railLineName } from '@/src/journey/providers/routeDisplay';
import { applyJourneyPolicy } from '@/src/journey/planner/routePolicies';
import { createProgressiveJourneySession, nextHongKongDeparture } from '@/src/journey/index/progressivePlanner';
import { hasMeaningfullyBetterResults } from '@/src/journey/index/betterResults';
import type { IndexedJourneyOption, JourneyPoint } from '@/src/journey/index/types';
import { useNavigationStore } from '@/src/stores/navigationStore';
import { journeyMapLayers } from '@/src/components/transitMapInitialization';
import { TransitMap } from '@/src/components/TransitMap';
import { JourneyModeChips } from '@/src/components/JourneyModeChips';
import { JourneyOptionCard } from '@/src/components/JourneyOptionCard';
import { NavigationModal } from '@/src/components/NavigationModal';
import { COLORS } from '@/src/utils/constants';

function safeDecode(value: string | undefined): string {
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const POLICY_HINTS: Record<JourneyPolicy, { en: string; zh: string }> = {
  recommended: {
    en: 'Balances travel time, walking distance and transfers. Long walks lower the ranking.',
    zh: '綜合車程、步行距離及換乘次數。步行過遠的直達路線會排後。',
  },
  direct: {
    en: 'All direct services are placed before routes requiring a transfer.',
    zh: '所有直達路線會排在需要換乘的路線之前。',
  },
  oneTransfer: {
    en: 'Routes requiring more than one transfer are hidden.',
    zh: '隱藏需要換乘兩次或以上的路線。',
  },
  fastest: {
    en: 'Sorted by the complete estimated journey time.',
    zh: '按完整預計行程時間排序。',
  },
  lessWalking: {
    en: 'Sorted by walking distance, then transfers and total time.',
    zh: '按步行距離排序，再比較換乘次數及總時間。',
  },
};

export default function JourneyResultScreen() {
  const { t, i18n } = useTranslation();
  const language = i18n.language === 'en' ? 'en' : 'zh';
  const router = useRouter();
  const { height } = useWindowDimensions();
  const params = useLocalSearchParams<{
    fromLat: string;
    fromLng: string;
    fromName: string;
    toLat: string;
    toLng: string;
    toName: string;
  }>();
  const startNavigation = useNavigationStore((state) => state.start);
  const stopNavigation = useNavigationStore((state) => state.stop);
  const navigationPhase = useNavigationStore((state) => state.phase);
  const navigationError = useNavigationStore((state) => state.error);

  const fromPoint: JourneyPoint = useMemo(() => ({
    lat: Number(params.fromLat || 0),
    lng: Number(params.fromLng || 0),
    name: safeDecode(params.fromName),
  }), [params.fromLat, params.fromLng, params.fromName]);
  const toPoint: JourneyPoint = useMemo(() => ({
    lat: Number(params.toLat || 0),
    lng: Number(params.toLng || 0),
    name: safeDecode(params.toName),
  }), [params.toLat, params.toLng, params.toName]);

  const [displayedOptions, setDisplayedOptions] = useState<IndexedJourneyOption[]>([]);
  const [initialOptions, setInitialOptions] = useState<IndexedJourneyOption[] | null>(null);
  const [policy, setPolicy] = useState<JourneyPolicy>('recommended');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [departureMs, setDepartureMs] = useState<number>();
  const [editingTime, setEditingTime] = useState(false);
  const [clock, setClock] = useState('');
  const [invalidTime, setInvalidTime] = useState(false);
  const startTime = departureMs == null ? language === 'en' ? 'Leave now' : '現在出發'
    : new Intl.DateTimeFormat(language === 'en' ? 'en-HK' : 'zh-HK', {
        month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false, timeZone:'Asia/Hong_Kong',
      }).format(new Date(departureMs));
  const applyDeparture = () => {
    const time = nextHongKongDeparture(clock);
    if (time == null) return setInvalidTime(true);
    setDepartureMs(time);
    setEditingTime(false);
  };
  const [routeInput, setRouteInput] = useState('');
  const [via, setVia] = useState('');
  const applyVia = () => setVia(routeInput.normalize('NFKC').trim().toUpperCase());
  const [shortcut, setShortcut] = useState<string | null>(null);
  const [minibusOnly, setMinibusOnly] = useState(false);
  const [refining, setRefining] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planAttempt, setPlanAttempt] = useState(0);
  const [showRouteMap, setShowRouteMap] = useState(false);
  const [navigationVisible, setNavigationVisible] = useState(false);
  const [startingNavigation, setStartingNavigation] = useState(false);
  const generationRef = useRef(0);

  useEffect(() => () => {
    stopNavigation();
  }, [stopNavigation]);

  useEffect(() => {
    const generation = ++generationRef.current;
    setShortcut(null);
    setInitialLoading(true);
    setMinibusOnly(false);
    setRefining(false);
    setPlanError(null);
    setDisplayedOptions([]);
    setInitialOptions(null);
    setSelectedId(null);
    setExpandedId(null);
    setShowRouteMap(false);
    setPolicy('recommended');

    const session = createProgressiveJourneySession(fromPoint, toPoint, 'recommended', {
      departureMs,
      via: via ? via.split(/[\s+,>→、/]+/).filter(Boolean) : undefined,
      isActive: () => generation === generationRef.current,
      onUpdate: updated => {
        if (generation !== generationRef.current) return;
        setDisplayedOptions(current => current.some(row => row.id === updated.id)
          ? current.map(row => row.id === updated.id ? updated : row)
          : current);
      },
    });
    void (async () => {
      let initial: IndexedJourneyOption[];
      try {
        initial = await session.initial;
      } catch (caught) {
        if (generation !== generationRef.current) return;
        setPlanError(String(caught));
        setInitialLoading(false);
        return;
      }

      if (generation !== generationRef.current) return;
      setDisplayedOptions(initial);
      setInitialLoading(false);
      setRefining(true);
      const firstRanked = applyJourneyPolicy([...initial], 'recommended');
      setSelectedId(firstRanked[0]?.id || null);
      setExpandedId(firstRanked[0]?.id || null);

      try {
        const refined = await session.refined;
        if (generation !== generationRef.current) return;
        // Surface every routed alternative, even when the top ETA changed by
        // less than five minutes. Preserve the user's expanded service by ID.
        setDisplayedOptions(refined);
        if (initial.length && refined.length) setInitialOptions(initial);
      } catch {
        // Background refinement never removes already displayed Stage-1 routes.
      } finally {
        if (generation === generationRef.current) setRefining(false);
      }
    })();

    return () => {
      if (generation === generationRef.current) generationRef.current += 1;
    };
  }, [fromPoint.lat, fromPoint.lng, fromPoint.name, toPoint.lat, toPoint.lng, toPoint.name, planAttempt, departureMs, via]);

  const allRanked = useMemo(
    () => applyJourneyPolicy([...displayedOptions], policy),
    [displayedOptions, policy]
  );
  const withMinibus = useMemo(() => allRanked.filter(option =>
    option.itinerary.legs.some(leg => leg.kind === 'ride' && leg.provider === 'GMB')), [allRanked]);
  const filterActive = minibusOnly && withMinibus.length > 0;
  const ranked = filterActive ? withMinibus : allRanked;
  const selected = ranked.find((option) => option.id === selectedId) || ranked[0] || null;
  const suggestions = useMemo(() => policy === 'recommended' && !via && !refining && !filterActive
    ? minibusSuggestions(ranked) : [], [policy, via, refining, filterActive, ranked]);
  const showSelectedFirst = suggestions.length && selected && shortcut === selected.id;
  const cards = showSelectedFirst ? [selected, ...ranked.filter(o => o !== selected)] : ranked;
  const hasDirect = ranked.some((option) => option.itinerary.isDirect);
  const betterResultsAvailable = useMemo(
    () => Boolean(
      initialOptions && !filterActive &&
      hasMeaningfullyBetterResults(initialOptions, displayedOptions, policy) && selectedId !== ranked[0]?.id
    ),
    [displayedOptions, initialOptions, policy, ranked, selectedId, filterActive]
  );

  const hubLabels = useMemo(() => {
    const labels = new Map<string, { en: string; zh: string }>();
    const addHub = (hub: IndexedJourneyOption['boardHub']) => {
      labels.set(hub.id, {
        en: hub.name_en || hub.name_tc || hub.id,
        zh: hub.name_tc || hub.name_sc || hub.name_en || hub.id,
      });
    };
    for (const option of [
      ...displayedOptions,
      ...(initialOptions || []),
    ]) {
      addHub(option.boardHub);
      addHub(option.alightHub);
      for (const leg of option.itinerary.legs) {
        if (!labels.has(leg.fromHubId)) labels.set(leg.fromHubId, { en: leg.fromName, zh: leg.fromNameTc || leg.fromName });
        if (!labels.has(leg.toHubId)) labels.set(leg.toHubId, { en: leg.toName, zh: leg.toNameTc || leg.toName });
      }
    }
    return labels;
  }, [displayedOptions, initialOptions]);

  const hubName = (hubId: string): string => {
    const value = hubLabels.get(hubId);
    if (!value) return hubId;
    return language === 'en' ? value.en : value.zh;
  };

  useEffect(() => {
    if (ranked.length && !ranked.some((option) => option.id === selectedId)) {
      setSelectedId(ranked[0].id);
      setExpandedId(ranked[0].id);
    }
  }, [ranked, selectedId]);

  useEffect(() => {
    if (navigationVisible && !startingNavigation && navigationPhase === 'idle' && !navigationError) {
      setNavigationVisible(false);
    }
  }, [navigationVisible, startingNavigation, navigationPhase, navigationError]);

  const openEta = (option: IndexedJourneyOption) => {
    if (!option.boardStopId || !option.boardRoute) return;
    const query = new URLSearchParams({
      provider: option.boardProvider,
      route: option.boardRoute,
      stopId: option.boardStopId,
      bound: option.boardBound,
      name: hubName(option.boardHub.id) || option.boardHub.name_en,
    });
    if (option.boardRouteVariant) query.set('variant', option.boardRouteVariant);
    const fromSeq = option.itinerary.legs[0]?.fromSeq;
    if (option.boardProvider === 'GMB' && fromSeq != null) query.set('stopSeq', String(fromSeq + 1));
    router.push(`/journey/stop-eta?${query.toString()}` as never);
  };

  const selectOption = (option: IndexedJourneyOption) => {
    setSelectedId(option.id);
    setExpandedId(option.id);
  };

  const changePolicy = (next: JourneyPolicy) => {
    setShortcut(null);
    setPolicy(next);
    setMinibusOnly(false);
    const nextRanked = applyJourneyPolicy([...displayedOptions], next);
    setSelectedId(nextRanked[0]?.id || null);
    setExpandedId(nextRanked[0]?.id || null);
    setShowRouteMap(false);
  };

  const applyBetterResults = () => {
    if (!initialOptions) return;
    const nextRanked = applyJourneyPolicy([...displayedOptions], policy);
    setInitialOptions(null);
    setSelectedId(nextRanked[0]?.id || null);
    setExpandedId(nextRanked[0]?.id || null);
    setShowRouteMap(false);
  };

  const start = async (option: IndexedJourneyOption) => {
    selectOption(option);
    setNavigationVisible(true);
    setStartingNavigation(true);
    try {
      await startNavigation(option, toPoint);
    } finally {
      setStartingNavigation(false);
    }
  };

  const mapLayers = useMemo(() => selected ? journeyMapLayers(selected.id, selected.geometry)
    : { points: [], paths: [] }, [selected]);

  const center = selected
    ? selected.geometry[Math.floor(selected.geometry.length / 2)] || fromPoint
    : { lat: (fromPoint.lat + toPoint.lat) / 2, lng: (fromPoint.lng + toPoint.lng) / 2 };
  const navigationActive = navigationPhase !== 'idle' || Boolean(navigationError);
  const directUnavailable = policy === 'direct' && !hasDirect;

  return (
    <SafeAreaView style={styles.safeArea}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <Pressable style={styles.backButton} onPress={() => router.back()}>
          <Text style={styles.backText}>‹</Text>
        </Pressable>
        <View style={styles.headerTextBlock}>
          <Text style={styles.headerTitle}>{t('journey.routeOptions')}</Text>
          <Text style={styles.routeSummary} numberOfLines={1}>
            {fromPoint.name} → {toPoint.name}
          </Text>
        </View>
        {selected ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showRouteMap }}
            style={styles.mapToggle} onPress={() => setShowRouteMap(value => !value)}>
            <Text style={styles.mapToggleText}>
              {showRouteMap ? t('journey.hideRouteMap') : t('journey.viewRouteMap')}
            </Text>
          </Pressable>
        ) : null}
        {navigationActive ? (
          <Pressable style={styles.liveButton} onPress={() => setNavigationVisible(true)}>
            <Text style={styles.liveButtonText}>{t('navigation.open')}</Text>
          </Pressable>
        ) : null}
      </View>

      {showRouteMap && selected ? (
        <View style={styles.mapWrap}>
          <TransitMap
            center={center}
            points={mapLayers.points}
            paths={mapLayers.paths}
            height={Math.min(270, Math.round(height * 0.32))}
          />
          <Text style={styles.mapNote}>
            {selected.access?.buildingMeters || selected.egress?.buildingMeters ||
              selected.access?.startGapMeters || selected.egress?.endGapMeters
              ? language === 'en' ? 'Dashed paths include approximate links to entrances. See the walking steps.'
                : '虛線包括出入口附近的估算路段，請參閱步行詳情。'
              : selected.walkingMeters > 0 && selected.walkingSource === 'routed'
              ? language === 'en' ? 'Dashed lines show walking paths. Solid lines connect stops.' : '虛線為步行路徑，實線連接沿途車站。'
              : t('journey.approximateGeometry')}
          </Text>
        </View>
      ) : null}
      {initialLoading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={COLORS.hkRed} />
          <Text style={styles.loadingTitle}>{t('journey.loading')}</Text>
        </View>
      ) : planError ? (
        <View style={styles.center}>
          <Text style={styles.errorTitle}>{t('journey.dataError')}</Text>
          <Text style={styles.errorDetail}>{planError}</Text>
          <Pressable style={styles.retryButton} onPress={() => setPlanAttempt((value) => value + 1)}>
            <Text style={styles.retryButtonText}>{t('common.retry')}</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          <View style={styles.page}>
            {!navigationActive && (
              <View style={styles.departure}>
                {editingTime ? (
                  <>
                    <Text style={styles.timeLabel}>{language === 'en' ? 'HK time' : '香港時間'}</Text>
                    <TextInput accessibilityLabel={language === 'en' ? 'Departure time' : '出發時間'}
                      style={styles.timeInput} placeholder="HH:mm" value={clock} maxLength={5}
                      onChangeText={value=>{setClock(value);setInvalidTime(false);}}
                      returnKeyType="done" autoFocus onSubmitEditing={applyDeparture} />
                    <Pressable style={styles.timeButton} onPress={applyDeparture}>
                      <Text style={styles.timeAction}>{language === 'en' ? 'Apply' : '套用'}</Text>
                    </Pressable>
                    <Pressable style={styles.timeButton} onPress={()=>setEditingTime(false)}>
                      <Text style={styles.timeLabel}>{language === 'en' ? 'Cancel' : '取消'}</Text>
                    </Pressable>
                    {invalidTime && <Text style={styles.timeError}>{language === 'en' ? 'Use 24-hour time, e.g. 10:30' : '請輸入 24 小時制時間，例如 10:30'}</Text>}
                  </>
                ) : (
                  <>
                    <Pressable accessibilityRole="button" style={styles.timeButton}
                      onPress={()=>{setInvalidTime(false);setEditingTime(true);}}>
                      <Text style={styles.timeAction}>{startTime} ▾</Text>
                    </Pressable>
                    {departureMs != null ? <>
                      <Text style={styles.timeLabel}>{language === 'en' ? 'Timetable estimate' : '按班次估算'}</Text>
                      <Pressable style={styles.timeButton} onPress={()=>setDepartureMs(undefined)}>
                        <Text style={styles.timeAction}>{language === 'en' ? 'Leave now' : '現在出發'}</Text>
                      </Pressable>
                    </> : <Text style={styles.timeLabel}>{language === 'en' ? 'Hong Kong time' : '香港時間'}</Text>}
                  </>
                )}
              </View>
            )}
            {!navigationActive && (
              <View style={styles.departure}>
                <TextInput accessibilityLabel={language==='en'?'Route numbers':'指定路線'}
                  style={[styles.timeInput,{flex:1,minWidth:128}]} value={routeInput}
                  placeholder={language==='en'?'Route number or 2 routes joined by +':'指定路線，可用 + 連接轉車路線'}
                  placeholderTextColor={COLORS.textTertiary}
                  autoCapitalize="characters" maxLength={28} onChangeText={setRouteInput}
                  returnKeyType="search" onSubmitEditing={applyVia}/>
                <Pressable accessibilityRole="button" style={styles.timeButton} onPress={applyVia}>
                  <Text style={styles.timeAction}>{language==='en'?'Search routes':'查路線'}</Text>
                </Pressable>
                {via ? <Pressable accessibilityRole="button" style={styles.timeButton}
                  onPress={()=>{setRouteInput('');setVia('');}}>
                  <Text style={styles.timeLabel}>{language==='en'?'Clear':'清除'}</Text>
                </Pressable> : null}
              </View>
            )}
            <View style={styles.countRow}>
              <Text style={styles.countTitle}>{t('journey.optionsFound', { count: ranked.length })}</Text>
              <View style={styles.countMetaRow}>
                {refining ? <ActivityIndicator size="small" color={COLORS.jade} /> : null}
                {withMinibus.length > 0 && withMinibus.length < allRanked.length ? (
                  <Pressable accessibilityRole="button" accessibilityState={{ selected: filterActive }}
                    style={styles.minibusFilter} onPress={() => {
                      setMinibusOnly(!filterActive);
                      selectOption(filterActive ? allRanked[0] : withMinibus[0]);
                      setShowRouteMap(false);
                    }}>
                    <Text style={styles.minibusFilterText}>
                      {filterActive ? language === 'en' ? 'Show all' : '顯示全部'
                        : (language === 'en' ? 'With minibus' : '含小巴') + ' (' + withMinibus.length + ')'}
                    </Text>
                  </Pressable>
                ) : (
                  <Text style={styles.countMeta}>
                    {refining ? t('journey.refiningRoutes') : t('journey.selectRouteHint')}
                  </Text>
                )}
              </View>
            </View>

            {betterResultsAvailable ? (
              <Pressable style={styles.betterResults} onPress={applyBetterResults}>
                <View style={styles.betterResultsText}>
                  <Text style={styles.betterResultsTitle}>{t('journey.betterRoutesFound')}</Text>
                  <Text style={styles.betterResultsHint}>{t('journey.betterRoutesFoundHint')}</Text>
                </View>
                <Text style={styles.betterResultsArrow}>→</Text>
              </Pressable>
            ) : null}

            <JourneyModeChips value={policy} onChange={changePolicy} />
            <View style={[styles.policyNote, directUnavailable && styles.policyWarning]}>
              <Text style={[styles.policyNoteText, directUnavailable && styles.policyWarningText]}>
                {directUnavailable
                  ? language === 'en'
                    ? 'No direct route was found within the walking range. The best low-transfer alternatives are shown.'
                    : '步行範圍內找不到直達路線，現顯示換乘較少的替代方案。'
                  : POLICY_HINTS[policy][language]}
              </Text>
            </View>

            {suggestions.length > 0 ? (
              <View style={styles.feederBox}>
                <Text style={styles.feederTitle}>
                  {language === 'en' ? 'Minibus connections' : '小巴接駁建議'}
                </Text>
                {suggestions.map(({ hub, options }) => (
                  <View key={options[0].id} style={styles.feederRow}>
                    <Text style={styles.feederStop}>{hubName(hub)}</Text>
                    <View style={styles.feederButtons}>
                      {options.map(o => {
                        const lines = o.itinerary.legs.filter(l => l.kind === 'ride').map(l =>
                          l.provider === 'MTR' ? railLineName(l.route, language === 'en')
                            : formatPublicRouteCode(l.provider, l.route)).join(' → ');
                        return (
                          <Pressable key={o.id} accessibilityRole="button"
                            accessibilityState={{ selected: o === selected }}
                            style={[styles.feederButton, o === selected && styles.feederActive]}
                            onPress={() => { setShortcut(o.id); selectOption(o); setShowRouteMap(false); }}>
                            <Text style={styles.feederCode}>{lines} · {o.totalMinutes} {t('eta.min')}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
            {ranked.length === 0 && refining ? null : ranked.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>{t('journey.noResult')}</Text>
                <Text style={styles.emptyText}>{via ? language==='en'?'Try another departure time or clear the route filter.':'可試其他出發時間或清除指定路線。' : t('journey.noResultHelp')}</Text>
              </View>
            ) : (
              cards.map((option) => (
                <JourneyOptionCard
                  key={option.id}
                  option={option}
                  scheduled={departureMs != null}
                  rank={ranked.indexOf(option)}
                  policy={policy}
                  selected={selected?.id === option.id}
                  expanded={expandedId === option.id}
                  hubName={hubName}
                  onSelect={() => selectOption(option)}
                  onToggle={() => {
                    setSelectedId(option.id);
                    setExpandedId(expandedId === option.id ? null : option.id);
                  }}
                  onStart={() => void start(option)}
                  onOpenEta={() => openEta(option)}
                />
              ))
            )}

            <Text style={[styles.mapNote,{marginHorizontal:16,marginTop:12}]}>
              <Text accessibilityRole="link" style={{ color: COLORS.jade }}
                onPress={() => void Linking.openURL('https://www.openstreetmap.org/copyright')}>
                {language === 'en' ? 'Entrance data © OpenStreetMap contributors (ODbL). '
                  : '出入口資料 © OpenStreetMap 貢獻者（ODbL）。'}
              </Text>
              <Text accessibilityRole="link" style={{ color: COLORS.jade }}
                onPress={() => void Linking.openURL('https://github.com/HK-Bus-ETA/hk-bus-time-between-stops')}>
                {language === 'en' ? 'Bus intervals from HK Bus ETA. ' : '巴士站間時間參考 HK Bus ETA。'}
              </Text>
              {language==='en'?'Pedestrian and road data © HKSAR Government and relevant organisations. Lands Department and Transport Department, CSDI Portal.':'行人道路及行車線資料 © 香港特別行政區政府及相關機構。地政總署、運輸署，空間數據共享平台。'}
            </Text>
          </View>
        </ScrollView>
      )}

      <NavigationModal
        visible={navigationVisible}
        starting={startingNavigation}
        onClose={() => setNavigationVisible(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.bgSystem },
  header: {
    minHeight: 66,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  backButton: { width: 38, height: 38, borderRadius: 12, backgroundColor: COLORS.bgCard, borderWidth: 1, borderColor: COLORS.border, alignItems: 'center', justifyContent: 'center' },
  backText: { color: COLORS.textPrimary, fontSize: 29, lineHeight: 30, marginTop: -3 },
  headerTextBlock: { flex: 1, minWidth: 0 },
  headerTitle: { color: COLORS.textPrimary, fontSize: 16, fontWeight: '800' },
  routeSummary: { color: COLORS.textSecondary, fontSize: 11, marginTop: 3 },
  liveButton: { minHeight: 36, maxWidth: 110, borderRadius: 11, backgroundColor: COLORS.ink, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center' },
  liveButtonText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700', textAlign: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 },
  loadingTitle: { color: COLORS.textPrimary, fontSize: 16, fontWeight: '700', marginTop: 16 },
  errorTitle: { color: COLORS.hkRed, fontSize: 17, fontWeight: '700' },
  errorDetail: { color: COLORS.textSecondary, fontSize: 11, marginTop: 8, textAlign: 'center' },
  retryButton: { marginTop: 17, borderRadius: 12, backgroundColor: COLORS.hkRed, paddingHorizontal: 19, paddingVertical: 10 },
  retryButtonText: { color: '#FFFFFF', fontWeight: '700' },
  scroll: { flex: 1 },
  content: { paddingBottom: 28 },
  page: { width: '100%', maxWidth: 680, alignSelf: 'center' },
  countRow: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 5, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  departure: { marginHorizontal: 14, marginTop: 5, flexDirection: 'row', alignItems:'center', flexWrap:'wrap', gap: 8 },
  timeButton: { minHeight: 36, justifyContent:'center', paddingHorizontal: 6 },
  timeAction: { fontSize: 13, fontWeight:'700', color:COLORS.jade },
  timeLabel: { fontSize: 12, color:COLORS.textSecondary },
  timeInput: { fontSize: 14, width: 86, paddingHorizontal: 11, minHeight: 36, color:COLORS.textPrimary, borderRadius:10, borderWidth:1, borderColor:COLORS.border, backgroundColor:COLORS.bgCard },
  timeError: { width:'100%', fontSize:12, color:COLORS.hkRed },
  minibusFilter: { borderRadius: 11, paddingVertical: 9, paddingHorizontal: 13, backgroundColor: '#E7F6F3', borderWidth: 1, borderColor: '#B7E3DA' },
  minibusFilterText: { color: COLORS.jade, fontWeight: '700', fontSize: 12 },
  feederBox: { marginHorizontal: 12, marginBottom: 10, padding: 12, borderRadius: 14, backgroundColor: COLORS.bgCard, borderWidth: 1, borderColor: COLORS.border },
  feederTitle: { fontWeight: '800', fontSize: 13, color: COLORS.textPrimary },
  feederRow: { flexDirection: 'row', marginTop: 7, alignItems: 'center', gap: 8 },
  feederStop: { color: COLORS.textSecondary, width: '25%', fontSize: 11, lineHeight: 16 },
  feederButtons: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  feederButton: { backgroundColor: '#E7F6F3', borderWidth: 1, borderColor: 'transparent', borderRadius: 9, paddingHorizontal: 8, paddingVertical: 8, maxWidth: '100%' },
  feederActive: { borderColor: COLORS.jade },
  feederCode: { color: COLORS.jade, fontSize: 12, fontWeight: '700' },
  countTitle: { color: COLORS.textPrimary, fontSize: 15, fontWeight: '800' },
  countMetaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6, flex: 1 },
  countMeta: { color: COLORS.textTertiary, fontSize: 10, textAlign: 'right', flexShrink: 1 },
  betterResults: { marginHorizontal: 12, marginBottom: 9, paddingHorizontal: 13, paddingVertical: 11, borderRadius: 14, backgroundColor: '#E7F6F3', borderWidth: 1, borderColor: '#B7E3DA', flexDirection: 'row', alignItems: 'center', gap: 10 },
  betterResultsText: { flex: 1 },
  betterResultsTitle: { color: COLORS.jade, fontSize: 13, fontWeight: '800' },
  betterResultsHint: { color: COLORS.textSecondary, fontSize: 10, marginTop: 2 },
  betterResultsArrow: { color: COLORS.jade, fontSize: 19, fontWeight: '800' },
  policyNote: { marginHorizontal: 14, marginBottom: 9, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 10, backgroundColor: '#EAF2FF' },
  policyNoteText: { color: COLORS.textSecondary, fontSize: 10, lineHeight: 15 },
  policyWarning: { backgroundColor: '#FFF2E5' },
  policyWarningText: { color: COLORS.etaWarning },
  emptyCard: { margin: 14, padding: 20, borderRadius: 15, backgroundColor: COLORS.bgCard, borderWidth: 1, borderColor: COLORS.border },
  emptyTitle: { color: COLORS.textPrimary, fontSize: 15, fontWeight: '700' },
  emptyText: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 17, marginTop: 6 },
  mapToggle: { minHeight: 36, borderRadius: 11, backgroundColor: '#E7F6F3', paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center' },
  mapToggleText: { color: COLORS.jade, fontSize: 12, fontWeight: '700' },
  mapWrap: { width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 12, paddingTop: 6 },
  mapNote: { color: COLORS.textTertiary, fontSize: 9, lineHeight: 13, marginTop: 5, marginHorizontal: 4 },
});
