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
import { visibleJourneys, type TransferFilter } from '@/src/journey/index/choices';
import { routeDetailPath } from '@/src/journey/search/routeDetails';
import { useForegroundTimer } from '@/src/hooks/useForegroundTimer';
import {
  createProgressiveJourneySession,
  nextHongKongDeparture,
  refreshJourneyTimes,
} from '@/src/journey/index/progressivePlanner';
import type { IndexedJourneyLeg, IndexedJourneyOption, JourneyPoint } from '@/src/journey/index/types';
import { useNavigationStore } from '@/src/stores/navigationStore';
import { journeyMapLayers } from '@/src/components/transitMapInitialization';
import { GoogleMapsLink } from '@/src/components/GoogleMapsLink';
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
    fromCurrent?: string;
    toCurrent?: string;
    fromLat: string;
    fromLng: string;
    fromName: string;
    toLat: string;
    toLng: string;
    toName: string;
  }>();
  const startNavigation = useNavigationStore((state) => state.start);
  const stopNavigation = useNavigationStore((state) => state.stop);
  const navigatingId = useNavigationStore((state) => state.option?.id);
  const navigationPhase = useNavigationStore((state) => state.phase);
  const navigationError = useNavigationStore((state) => state.error);

  const fromPoint: JourneyPoint = useMemo(
    () => ({
      lat: Number(params.fromLat || 0),
      lng: Number(params.fromLng || 0),
      name: safeDecode(params.fromName),
    }),
    [params.fromLat, params.fromLng, params.fromName]
  );
  const toPoint: JourneyPoint = useMemo(
    () => ({
      lat: Number(params.toLat || 0),
      lng: Number(params.toLng || 0),
      name: safeDecode(params.toName),
      currentLocation:
        params.toCurrent === '1' || /^(我的位置|my location)$/i.test(safeDecode(params.toName)),
    }),
    [params.toLat, params.toLng, params.toName, params.toCurrent]
  );

  const [displayedOptions, setDisplayedOptions] = useState<IndexedJourneyOption[]>([]);
  const [pendingImprovedOptions, setPendingImprovedOptions] = useState<IndexedJourneyOption[] | null>(null);
  const [policy, setPolicy] = useState<JourneyPolicy>('recommended');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [departureMs, setDepartureMs] = useState<number>();
  const [editingTime, setEditingTime] = useState(false);
  const [clock, setClock] = useState('');
  const [invalidTime, setInvalidTime] = useState(false);
  const startTime =
    departureMs == null
      ? language === 'en'
        ? 'Leave now'
        : '現在出發'
      : new Intl.DateTimeFormat(language === 'en' ? 'en-HK' : 'zh-HK', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
          timeZone: 'Asia/Hong_Kong',
        }).format(new Date(departureMs));
  const applyDeparture = () => {
    const time = nextHongKongDeparture(clock);
    if (time == null) return setInvalidTime(true);
    setDepartureMs(time);
    setEditingTime(false);
  };
  const [routeInput, setRouteInput] = useState('');
  const [via, setVia] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [railOnly, setRailOnly] = useState(false);
  const [minibusOnly, setMinibusOnly] = useState(false);
  const [transfers, setTransfers] = useState<TransferFilter>('any');
  const [explain, setExplain] = useState(false);
  const [limit, setLimit] = useState(5);
  const [now, setNow] = useState(Date.now);
  const [overrides, setOverrides] = useState<Record<string, IndexedJourneyOption | null>>({});
  const requests = useRef(new Set<string>());
  const en = language === 'en';
  const hasFilters = !!via || minibusOnly || railOnly || transfers !== 'any';
  const resetSelection = () => {
    setLimit(5);
    setSelectedId(null);
    setExpandedId(null);
    setShowRouteMap(false);
  };
  const applyVia = () => {
    setVia(routeInput.normalize('NFKC').trim().toUpperCase());
    setFiltersOpen(false);
    resetSelection();
  };
  const clearFilters = () => {
    setRouteInput('');
    setVia('');
    setMinibusOnly(false);
    setRailOnly(false);
    setTransfers('any');
    resetSelection();
  };
  const [refining, setRefining] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planAttempt, setPlanAttempt] = useState(0);
  const [showRouteMap, setShowRouteMap] = useState(false);
  const [navigationVisible, setNavigationVisible] = useState(false);
  const [startingNavigation, setStartingNavigation] = useState(false);
  const generationRef = useRef(0);

  useEffect(
    () => () => {
      stopNavigation();
    },
    [stopNavigation]
  );

  useEffect(() => {
    const generation = ++generationRef.current;
    requests.current = new Set();
    setInitialLoading(true);
    setPlanError(null);
    setDisplayedOptions([]);
    setPendingImprovedOptions(null);
    setOverrides({});
    resetSelection();
    setRefining(true);
    const current = () => generation === generationRef.current;
    let checkedWalk: IndexedJourneyOption | undefined;
    const session = createProgressiveJourneySession(fromPoint, toPoint, 'recommended', {
      departureMs,
      via: via ? via.split(/[\s+,>→、/]+/).filter(Boolean) : undefined,
      isActive: current,
      onWalkReady: (walk) => {
        checkedWalk = walk;
      },
    });
    let previewTimer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      let initial: IndexedJourneyOption[] = [];
      let previewShown = false;
      try {
        initial = await session.initial;
        if (!current()) return;
        // Give street routing a brief head start. On a slow network show an
        // interim result, then require an explicit tap to change the order.
        if (initial.length)
          previewTimer = setTimeout(() => {
            if (!current()) return;
            previewShown = true;
            // A slow operator must not hide a completed local walk behind an update banner.
            const previewWalk = checkedWalk;
            if (previewWalk) initial = initial.map((o) => (o.walkOnly ? previewWalk : o));
            setDisplayedOptions(initial);
            setInitialLoading(false);
          }, 1500);
        const final = await session.refined;
        if (!current()) return;
        if (previewShown && final.length) {
          const same = initial.length === final.length && initial.every((o, i) => o.id === final[i].id);
          if (same) setDisplayedOptions(final);
          else setPendingImprovedOptions(final);
        } else setDisplayedOptions(final);
      } catch (err) {
        if (!current()) return;
        if (initial.length) setDisplayedOptions(initial);
        else setPlanError(String(err));
      } finally {
        clearTimeout(previewTimer);
        if (current()) {
          setInitialLoading(false);
          setRefining(false);
          setNow(Date.now());
        }
      }
    })();
    return () => {
      clearTimeout(previewTimer);
      if (current()) generationRef.current++;
    };
  }, [fromPoint, toPoint, planAttempt, departureMs, via]);

  const navigationActive = navigationPhase !== 'idle' || Boolean(navigationError);
  const choices = useMemo(
    () => visibleJourneys(displayedOptions, policy, { minibusOnly, railOnly, transfers }),
    [displayedOptions, policy, minibusOnly, railOnly, transfers]
  );
  const ranked = useMemo(
    () =>
      choices.flatMap((row) => {
        const current = overrides[row.id];
        return current === null ? [] : [current || row];
      }),
    [choices, overrides]
  );
  const cards = ranked.slice(0, limit);
  const selected = ranked.find((row) => row.id === selectedId) || ranked[0];
  const fastest = Math.min(...ranked.map((row) => row.totalMinutes));
  const live = !initialLoading && !refining && !navigationVisible && departureMs == null && cards.length > 0;
  useForegroundTimer(() => setNow(Date.now()), 1000, live);
  const refresh = () => {
    const generation = generationRef.current;
    const pending = requests.current;
    const current = () => generationRef.current === generation && pending === requests.current;
    const time = Date.now();
    // A newly refined option has just queried its own departure.
    const due = cards.filter(
      (row) => !pending.has(row.id) && (!row.checkedAtMs || time - row.checkedAtMs > 10_000)
    );
    if (!due.length) return;
    due.forEach((row) => pending.add(row.id));
    void refreshJourneyTimes(
      due,
      fromPoint,
      toPoint,
      (id, row) => {
        if (current()) setOverrides((previous) => ({ ...previous, [id]: row }));
      },
      current
    )
      .catch(() => {
        if (current())
          setOverrides((previous) => ({
            ...previous,
            ...Object.fromEntries(due.map((o) => [o.id, { ...o, waitStatus: 'unavailable' as const }])),
          }));
      })
      .finally(() => {
        due.forEach((row) => pending.delete(row.id));
      });
  };
  useForegroundTimer(refresh, 30_000, live);
  // Only start additional requests when the user exposes different choices.
  const cardKey = cards.map((row) => row.id).join(',');
  useEffect(() => {
    if (live) refresh();
  }, [cardKey, live, displayedOptions]);

  const hubLabels = useMemo(() => {
    const labels = new Map<string, { en: string; zh: string }>();
    const addHub = (hub: IndexedJourneyOption['boardHub']) => {
      labels.set(hub.id, {
        en: hub.name_en || hub.name_tc || hub.id,
        zh: hub.name_tc || hub.name_sc || hub.name_en || hub.id,
      });
    };
    for (const option of [...displayedOptions, ...(pendingImprovedOptions || [])]) {
      addHub(option.boardHub);
      addHub(option.alightHub);
      for (const leg of option.itinerary.legs) {
        if (!labels.has(leg.fromHubId))
          labels.set(leg.fromHubId, { en: leg.fromName, zh: leg.fromNameTc || leg.fromName });
        if (!labels.has(leg.toHubId))
          labels.set(leg.toHubId, { en: leg.toName, zh: leg.toNameTc || leg.toName });
      }
    }
    return labels;
  }, [displayedOptions, pendingImprovedOptions]);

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

  const openEta = (leg: IndexedJourneyLeg) => {
    router.push(
      routeDetailPath({
        provider: leg.provider,
        route: leg.route,
        bound: leg.bound,
        routeVariant: leg.routeVariant,
        stopId: leg.boardStopId,
        stopSeq: leg.fromSeq == null ? undefined : leg.fromSeq + 1,
        alightStopId: leg.alightStopId,
        joint: leg.joint,
      }) as never
    );
  };

  const selectOption = (option: IndexedJourneyOption) => {
    setSelectedId(option.id);
    setExpandedId(option.id);
  };

  const changePolicy = (next: JourneyPolicy) => {
    requests.current = new Set();
    setPolicy(next);
    if (pendingImprovedOptions) {
      setDisplayedOptions(pendingImprovedOptions);
      setPendingImprovedOptions(null);
    } else if (Object.keys(overrides).length) {
      setDisplayedOptions((rows) =>
        rows.flatMap((o) => (overrides[o.id] === null ? [] : [overrides[o.id] || o]))
      );
    }
    setOverrides({});
    resetSelection();
  };

  useEffect(() => {
    if (!navigationVisible && navigationPhase === 'arrived') stopNavigation();
  }, [navigationVisible, navigationPhase, stopNavigation]);

  const start = async (option: IndexedJourneyOption) => {
    selectOption(option);
    setNavigationVisible(true);
    if (navigationActive || startingNavigation) return;
    setStartingNavigation(true);
    try {
      const end = option.walkOnly && option.geometry.at(-1);
      await startNavigation(option, end ? { ...toPoint, lat: end.lat, lng: end.lng } : toPoint);
    } finally {
      setStartingNavigation(false);
    }
  };

  const googleOrigin =
    params.fromCurrent === '1' || /^(我的位置|my location)$/i.test(fromPoint.name) ? undefined : fromPoint;
  const googleDestination = toPoint.currentLocation ? undefined : toPoint;
  const comparison = googleDestination ? (
    <GoogleMapsLink
      centered
      action="transit"
      origin={googleOrigin}
      destination={googleDestination}
      label={
        departureMs != null
          ? en
            ? 'Google Maps · Check transit now'
            : 'Google 地圖 · 查現在出發的交通'
          : undefined
      }
    />
  ) : null;

  const mapLayers = useMemo(
    () => (selected ? journeyMapLayers(selected.id, selected.geometry) : { points: [], paths: [] }),
    [selected]
  );

  const center = selected
    ? selected.geometry[Math.floor(selected.geometry.length / 2)] || fromPoint
    : { lat: (fromPoint.lat + toPoint.lat) / 2, lng: (fromPoint.lng + toPoint.lng) / 2 };
  return (
    <SafeAreaView style={styles.safeArea}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <Pressable
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel={en ? 'Back' : '返回'}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        >
          <Text style={styles.backText}>‹</Text>
        </Pressable>
        <View style={styles.headerTextBlock}>
          <Text style={styles.headerTitle}>{t('journey.routeOptions')}</Text>
          <Text style={styles.routeSummary} numberOfLines={1}>
            {fromPoint.name} → {toPoint.name}
          </Text>
        </View>
        {selected ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showRouteMap }}
            style={styles.mapToggle}
            onPress={() => setShowRouteMap((value) => !value)}
          >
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
            {selected.access?.buildingMeters ||
            selected.egress?.buildingMeters ||
            selected.access?.startGapMeters ||
            selected.egress?.endGapMeters
              ? language === 'en'
                ? 'Dashed paths include approximate links to entrances. See the walking steps.'
                : '虛線包括出入口附近的估算路段，請參閱步行詳情。'
              : selected.walkingMeters > 0 && selected.walkingSource === 'routed'
                ? language === 'en'
                  ? 'Dashed lines show walking paths. Solid lines connect stops.'
                  : '虛線為步行路徑，實線連接沿途車站。'
                : t('journey.approximateGeometry')}
          </Text>
          {comparison}
        </View>
      ) : null}
      {initialLoading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={COLORS.hkRed} />
          <Text style={styles.loadingTitle}>{t('journey.loading')}</Text>
          {comparison}
        </View>
      ) : planError ? (
        <View style={styles.center}>
          <Text style={styles.errorTitle}>{t('journey.dataError')}</Text>
          <Text style={styles.errorDetail}>{planError}</Text>
          {comparison}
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
                    <TextInput
                      accessibilityLabel={language === 'en' ? 'Departure time' : '出發時間'}
                      style={styles.timeInput}
                      placeholder="HH:mm"
                      value={clock}
                      maxLength={5}
                      onChangeText={(value) => {
                        setClock(value);
                        setInvalidTime(false);
                      }}
                      returnKeyType="done"
                      autoFocus
                      onSubmitEditing={applyDeparture}
                    />
                    <Pressable style={styles.timeButton} onPress={applyDeparture}>
                      <Text style={styles.timeAction}>{language === 'en' ? 'Apply' : '套用'}</Text>
                    </Pressable>
                    <Pressable style={styles.timeButton} onPress={() => setEditingTime(false)}>
                      <Text style={styles.timeLabel}>{language === 'en' ? 'Cancel' : '取消'}</Text>
                    </Pressable>
                    {invalidTime && (
                      <Text style={styles.timeError}>
                        {language === 'en'
                          ? 'Use 24-hour time, e.g. 10:30'
                          : '請輸入 24 小時制時間，例如 10:30'}
                      </Text>
                    )}
                  </>
                ) : (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      style={styles.timeButton}
                      onPress={() => {
                        setInvalidTime(false);
                        setEditingTime(true);
                      }}
                    >
                      <Text style={styles.timeAction}>{startTime} ▾</Text>
                    </Pressable>
                    {departureMs != null ? (
                      <>
                        <Text style={styles.timeLabel}>
                          {language === 'en' ? 'Timetable estimate' : '按班次估算'}
                        </Text>
                        <Pressable style={styles.timeButton} onPress={() => setDepartureMs(undefined)}>
                          <Text style={styles.timeAction}>
                            {language === 'en' ? 'Leave now' : '現在出發'}
                          </Text>
                        </Pressable>
                      </>
                    ) : null}
                    <View style={{ flex: 1 }} />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: filtersOpen }}
                      style={styles.timeButton}
                      onPress={() => setFiltersOpen((value) => !value)}
                    >
                      <Text style={styles.timeAction}>
                        {en ? 'Filters' : '篩選'}
                        {hasFilters ? ' ●' : ''} {filtersOpen ? '▴' : '▾'}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={en ? 'About sorting' : '排序說明'}
                      onPress={() => setExplain(!explain)}
                      style={styles.help}
                    >
                      <Text style={styles.timeAction}>?</Text>
                    </Pressable>
                  </>
                )}
              </View>
            )}
            {filtersOpen && !navigationActive && (
              <View style={styles.filters}>
                <View style={styles.filterRow}>
                  <TextInput
                    accessibilityLabel={en ? 'Route numbers' : '指定車號'}
                    style={[styles.timeInput, { flex: 1, minWidth: 126 }]}
                    placeholder={en ? 'Route no. or 2 lines, e.g. 28K+A41' : '指定車號，例如 28K+A41'}
                    placeholderTextColor={COLORS.textSecondary}
                    autoCapitalize="characters"
                    maxLength={28}
                    onChangeText={setRouteInput}
                    value={routeInput}
                    returnKeyType="search"
                    onSubmitEditing={applyVia}
                  />
                  <Pressable accessibilityRole="button" style={styles.timeButton} onPress={applyVia}>
                    <Text style={styles.timeAction}>{en ? 'Apply' : '套用'}</Text>
                  </Pressable>
                </View>
                <View style={styles.filterRow}>
                  {(['any', 'direct', 'oneTransfer'] as const).map((value, i) => (
                    <Pressable
                      accessibilityRole="button"
                      key={value}
                      accessibilityState={{ selected: transfers === value }}
                      onPress={() => {
                        setTransfers(value);
                        resetSelection();
                      }}
                      style={[styles.filter, transfers === value && styles.activeFilter]}
                    >
                      <Text style={styles.filterLabel}>
                        {
                          (en ? ['Any', 'Direct', 'Up to 1 transfer'] : ['不限', '只看直達', '最多轉乘一次'])[
                            i
                          ]
                        }
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <View style={styles.filterRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: railOnly }}
                    onPress={() => {
                      setRailOnly(!railOnly);
                      resetSelection();
                    }}
                    style={[styles.filter, railOnly && styles.activeFilter]}
                  >
                    <Text style={styles.filterLabel}>{en ? 'With MTR' : '含港鐵'}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: minibusOnly }}
                    onPress={() => {
                      setMinibusOnly(!minibusOnly);
                      resetSelection();
                    }}
                    style={[styles.filter, minibusOnly && styles.activeFilter]}
                  >
                    <Text style={styles.filterLabel}>{en ? 'With minibus' : '含小巴'}</Text>
                  </Pressable>
                </View>
              </View>
            )}
            {hasFilters && !navigationActive && (
              <View style={styles.departure}>
                <Text style={[styles.timeLabel, { flex: 1 }]}>
                  {[
                    via,
                    railOnly ? (en ? 'With MTR' : '含港鐵') : '',
                    minibusOnly ? (en ? 'With minibus' : '含小巴') : '',
                    transfers === 'direct'
                      ? en
                        ? 'Direct only'
                        : '只看直達'
                      : transfers === 'oneTransfer'
                        ? en
                          ? 'Up to 1 transfer'
                          : '最多轉乘一次'
                        : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                <Pressable accessibilityRole="button" style={styles.timeButton} onPress={clearFilters}>
                  <Text style={styles.timeAction}>{en ? 'Clear filters' : '清除篩選'}</Text>
                </Pressable>
              </View>
            )}
            <JourneyModeChips value={policy} onChange={changePolicy} />
            {explain && (
              <Text style={[styles.policyNote, styles.policyNoteText]}>{POLICY_HINTS[policy][language]}</Text>
            )}
            {refining && (
              <Text style={styles.note}>
                {en ? 'Checking walking routes and times…' : '正在核對步行路線及時間…'}
              </Text>
            )}
            {pendingImprovedOptions && (
              <Pressable
                accessibilityRole="button"
                style={styles.betterResults}
                onPress={() => changePolicy(policy)}
              >
                <Text style={styles.betterResultsTitle}>
                  {en
                    ? 'Walking routes and times ready · Show updated choices ›'
                    : '已核對步行路線及時間 · 查看更新方案 ›'}
                </Text>
              </Pressable>
            )}
            {ranked.length === 0 && refining ? null : ranked.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>{t('journey.noResult')}</Text>
                <Text style={styles.emptyText}>
                  {via
                    ? language === 'en'
                      ? 'Try another departure time or clear the route filter.'
                      : '可試其他出發時間或清除指定路線。'
                    : t('journey.noResultHelp')}
                </Text>
              </View>
            ) : (
              cards.map((option) => (
                <JourneyOptionCard
                  key={option.id}
                  googleOrigin={googleOrigin}
                  googleDestination={googleDestination}
                  option={option}
                  scheduled={departureMs != null}
                  rank={ranked.indexOf(option)}
                  policy={policy}
                  fastest={option.totalMinutes === fastest}
                  now={now}
                  selected={selected?.id === option.id}
                  expanded={expandedId === option.id}
                  hubName={hubName}
                  onSelect={() => selectOption(option)}
                  onToggle={() => {
                    setSelectedId(option.id);
                    setExpandedId(expandedId === option.id ? null : option.id);
                  }}
                  navigationActive={navigationActive}
                  navigating={navigationActive && navigatingId === option.id}
                  onStart={() => void start(option)}
                  onOpenEta={openEta}
                />
              ))
            )}

            {!showRouteMap && comparison}
            {ranked.length > limit && (
              <Pressable
                accessibilityRole="button"
                style={styles.more}
                onPress={() => setLimit((n) => n + 5)}
              >
                <Text style={styles.timeAction}>
                  {en ? 'More options' : '更多方案'} · {limit}/{ranked.length}
                </Text>
              </Pressable>
            )}
            <Text style={[styles.mapNote, { marginHorizontal: 16, marginTop: 12 }]}>
              <Text
                accessibilityRole="link"
                style={{ color: COLORS.jade }}
                onPress={() => void Linking.openURL('https://www.openstreetmap.org/copyright')}
              >
                {language === 'en'
                  ? 'Entrance data © OpenStreetMap contributors (ODbL). '
                  : '出入口資料 © OpenStreetMap 貢獻者（ODbL）。'}
              </Text>
              <Text
                accessibilityRole="link"
                style={{ color: COLORS.jade }}
                onPress={() =>
                  void Linking.openURL('https://github.com/HK-Bus-ETA/hk-bus-time-between-stops')
                }
              >
                {language === 'en' ? 'Bus intervals from HK Bus ETA. ' : '巴士站間時間參考 HK Bus ETA。'}
              </Text>
              {language === 'en'
                ? 'Pedestrian and road data © HKSAR Government and relevant organisations. Lands Department and Transport Department, CSDI Portal.'
                : '行人道路及行車線資料 © 香港特別行政區政府及相關機構。地政總署、運輸署，空間數據共享平台。'}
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
  backButton: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backText: { color: COLORS.textPrimary, fontSize: 29, lineHeight: 30, marginTop: -3 },
  headerTextBlock: { flex: 1, minWidth: 0 },
  headerTitle: { color: COLORS.textPrimary, fontSize: 16, fontWeight: '800' },
  routeSummary: { color: COLORS.textSecondary, fontSize: 11, marginTop: 3 },
  liveButton: {
    minHeight: 36,
    maxWidth: 110,
    borderRadius: 11,
    backgroundColor: COLORS.ink,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveButtonText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700', textAlign: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 },
  loadingTitle: { color: COLORS.textPrimary, fontSize: 16, fontWeight: '700', marginTop: 16 },
  errorTitle: { color: COLORS.hkRed, fontSize: 17, fontWeight: '700' },
  errorDetail: { color: COLORS.textSecondary, fontSize: 11, marginTop: 8, textAlign: 'center' },
  retryButton: {
    marginTop: 17,
    borderRadius: 12,
    backgroundColor: COLORS.hkRed,
    paddingHorizontal: 19,
    paddingVertical: 10,
  },
  retryButtonText: { color: '#FFFFFF', fontWeight: '700' },
  scroll: { flex: 1 },
  content: { paddingBottom: 28 },
  page: { width: '100%', maxWidth: 680, alignSelf: 'center' },
  departure: {
    marginHorizontal: 14,
    marginTop: 5,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  timeButton: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 6 },
  timeAction: { fontSize: 13, fontWeight: '700', color: COLORS.jade },
  timeLabel: { fontSize: 12, color: COLORS.textSecondary },
  timeInput: {
    fontSize: 16,
    width: 86,
    paddingHorizontal: 11,
    minHeight: 36,
    color: COLORS.textPrimary,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.bgCard,
  },
  timeError: { width: '100%', fontSize: 12, color: COLORS.hkRed },
  filters: {
    marginHorizontal: 13,
    marginTop: 5,
    padding: 11,
    gap: 10,
    backgroundColor: COLORS.bgCard,
    borderRadius: 14,
  },
  filterRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  filter: {
    minHeight: 38,
    paddingHorizontal: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
  },
  activeFilter: { backgroundColor: '#E7F6F3', borderColor: COLORS.jade },
  filterLabel: { fontSize: 12, color: COLORS.ink, fontWeight: '600' },
  note: { fontSize: 13, color: COLORS.textSecondary, marginHorizontal: 16, marginBottom: 9 },
  help: { minHeight: 38, width: 36, alignItems: 'center', justifyContent: 'center' },
  more: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
    marginHorizontal: 12,
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
  },
  betterResults: {
    marginHorizontal: 12,
    marginBottom: 9,
    paddingHorizontal: 13,
    paddingVertical: 11,
    borderRadius: 14,
    backgroundColor: '#E7F6F3',
    borderWidth: 1,
    borderColor: '#B7E3DA',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  betterResultsTitle: { color: COLORS.jade, fontSize: 13, fontWeight: '800' },
  policyNote: {
    marginHorizontal: 14,
    marginBottom: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#EAF2FF',
  },
  policyNoteText: { color: COLORS.textSecondary, fontSize: 13, lineHeight: 15 },
  emptyCard: {
    margin: 14,
    padding: 20,
    borderRadius: 15,
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyTitle: { color: COLORS.textPrimary, fontSize: 15, fontWeight: '700' },
  emptyText: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 17, marginTop: 6 },
  mapToggle: {
    minHeight: 36,
    borderRadius: 11,
    backgroundColor: '#E7F6F3',
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mapToggleText: { color: COLORS.jade, fontSize: 12, fontWeight: '700' },
  mapWrap: { width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 12, paddingTop: 6 },
  mapNote: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 13, marginTop: 5, marginHorizontal: 4 },
});
