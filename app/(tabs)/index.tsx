import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import {
  useJourneyStore,
  type PlaceSuggestion,
  type TripPoint,
} from '@/src/stores/journeyStore';
import { loadSearchPlaces, loadTransitNetwork } from '@/src/journey/index/loader';
import { isBusQuery } from '@/src/journey/search/routeCatalog';
import { useRouteCatalogStore } from '@/src/stores/routeCatalogStore';
import { useMapPickerStore } from '@/src/stores/mapPickerStore';
import { isUsableLocationSample, useLocationStore } from '@/src/stores/locationStore';
import { useWeatherStore } from '@/src/stores/weatherStore';
import { COLORS } from '@/src/utils/constants';
import { changeLanguage } from '@/src/utils/i18n';
import { languageSwitchLabel, nextLanguage, type AppLanguage } from '@/src/utils/languageSwitch';

type Target = 'from' | 'to';

function providerSummary(item: PlaceSuggestion, translate: (key: string) => string): string {
  if (item.kind === 'place') return item.secondary || '';
  return (item.providers || []).map((provider) => translate(`providers.${provider}`)).join(' · ');
}

export default function JourneyScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const lang: AppLanguage = i18n.language === 'zh-HK' ? 'zh-HK' : 'en';
  const searchAny = useJourneyStore((state) => state.searchAny);
  const pendingMapPick = useMapPickerStore((state) => state.pending);
  const setPendingMapPick = useMapPickerStore((state) => state.setPending);
  const {
    latestSample,
    loading: locationLoading,
    requestError: locationRequestError,
    locateOnce,
    retryLocate: retryLocation,
  } = useLocationStore();
  const { weather, refresh: refreshWeather } = useWeatherStore();

  const [fromPoint, setFromPoint] = useState<TripPoint | null>(null);
  const [toPoint, setToPoint] = useState<TripPoint | null>(null);
  const [fromQuery, setFromQuery] = useState('');
  const [toQuery, setToQuery] = useState('');
  const [activeField, setActiveField] = useState<Target | null>(null);
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const originRevision = useRef(0);
  const [addresses, setAddresses] = useState<PlaceSuggestion[] | null>(null);
  const [lookingUpAddress, setLookingUpAddress] = useState(false);
  const addressRequest = useRef<AbortController | null>(null);
  const activeQuery = (activeField === 'from' ? fromQuery : activeField === 'to' ? toQuery : '').trim();
  const routeQuery = isBusQuery(activeQuery);
  const openRoutes = () => {
    useRouteCatalogStore.getState().setQuery(activeQuery);
    router.push('/search');
  };
  const searchAddress = async () => {
    if (activeQuery.length < 2 || addressRequest.current) return;
    const controller = new AbortController();
    addressRequest.current = controller;
    setLookingUpAddress(true);
    const results = await searchAny(activeQuery, lang, controller.signal, true).catch(() => []);
    if (controller.signal.aborted) return;
    addressRequest.current = null;
    setAddresses(results);
    setLookingUpAddress(false);
  };
  const submitSearch = () => {
    if (routeQuery) openRoutes();
    else void searchAddress();
  };

  const myLocationLabel = t('journey.myLocation');

  useEffect(() => {
    const ambientTimer = setTimeout(() => {
      void refreshWeather();
    }, 250);
    return () => clearTimeout(ambientTimer);
  }, [refreshWeather]);

  useEffect(() => {
    if (!pendingMapPick) return;
    const point: TripPoint = {
      lat: pendingMapPick.lat,
      lng: pendingMapPick.lng,
      name: pendingMapPick.name,
    };
    if (pendingMapPick.target === 'from') {
      originRevision.current++;
      setFromPoint(point);
      setFromQuery(point.name);
    } else {
      setToPoint(point);
      setToQuery(point.name);
    }
    setActiveField(null);
    setSuggestions([]);
    setPendingMapPick(null);
  }, [pendingMapPick, setPendingMapPick]);

  useEffect(() => {
    setSuggestions([]);
    setAddresses(null);
    setLookingUpAddress(false);
    if (!activeField || activeQuery.length < 2) {
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      void searchAny(activeQuery, lang, controller.signal, false)
        .then(items => {
          if (!controller.signal.aborted) setSuggestions(items.slice(0, 8));
        })
        .catch(() => {
          if (!controller.signal.aborted) setSuggestions([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 100);
    return () => {
      controller.abort();
      addressRequest.current?.abort();
      addressRequest.current = null;
      clearTimeout(timer);
    };
  }, [activeField, activeQuery, searchAny, lang]);

  const focusField = (field: Target) => {
    setActiveField(field);
    void loadSearchPlaces().catch(() => undefined);
  };

  const selectSuggestion = (item: PlaceSuggestion) => {
    const point: TripPoint = { lat: item.lat, lng: item.lng, name: item.name };
    void loadTransitNetwork().catch(() => undefined);
    if (activeField === 'from') {
      originRevision.current++;
      setFromPoint(point);
      setFromQuery(item.name);
    } else {
      setToPoint(point);
      setToQuery(item.name);
    }
    setActiveField(null);
    setSuggestions([]);
  };

  const useCurrentLocation = async (retry = false) => {
    const revision = ++originRevision.current;
    const sample = await (retry ? retryLocation() : locateOnce());
    if (!sample || revision !== originRevision.current) return;
    setFromPoint({ ...sample.position, name: myLocationLabel });
    setFromQuery(myLocationLabel);
    setActiveField(field => field === 'from' ? null : field);
  };

  const swapPoints = () => {
    originRevision.current++;
    setActiveField(null);
    setFromPoint(toPoint);
    setToPoint(fromPoint);
    setFromQuery(toQuery);
    setToQuery(fromQuery);
  };

  const openMapPicker = () => {
    const target: Target = activeField || (!fromPoint ? 'from' : 'to');
    const params = new URLSearchParams({ target });
    if (fromPoint) {
      params.set('fromLat', String(fromPoint.lat));
      params.set('fromLng', String(fromPoint.lng));
    }
    if (toPoint) {
      params.set('toLat', String(toPoint.lat));
      params.set('toLng', String(toPoint.lng));
    }
    if (isUsableLocationSample(latestSample)) {
      params.set('myLat', String(latestSample.position.lat));
      params.set('myLng', String(latestSample.position.lng));
    }
    router.push(`/journey/map-picker?${params.toString()}` as never);
  };

  const planJourney = () => {
    if (!fromPoint || !toPoint) return;
    const params = new URLSearchParams({
      fromLat: String(fromPoint.lat),
      fromLng: String(fromPoint.lng),
      fromName: fromPoint.name,
      toLat: String(toPoint.lat),
      toLng: String(toPoint.lng),
      toName: toPoint.name,
    });
    router.push(`/journey/result?${params.toString()}` as never);
  };

  const weatherParts = [
    weather.temperatureC == null ? null : `${Math.round(weather.temperatureC)}°`,
    weather.uvIndex == null ? null : `UV ${weather.uvIndex}`,
    t(`weather.rain.${weather.rainIntensity}`),
  ].filter(Boolean);
  const readyToPlan = Boolean(fromPoint && toPoint);
  const locationFailed = locationRequestError !== null;

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={styles.page}>
          <View style={styles.brandRow}>
            <Text style={styles.brand}>HK Transit</Text>
            <View style={styles.headerControls}>
              {weatherParts.length > 0 ? (
                <View style={styles.weatherPill}>
                  <Text style={styles.weatherText} numberOfLines={1}>{weatherParts.join(' · ')}</Text>
                </View>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={lang === 'en' ? '切換至繁體中文' : 'Switch to English'}
                onPress={() => void changeLanguage(nextLanguage(lang))}
                style={styles.languageButton}
              >
                <Text style={styles.languageText}>{languageSwitchLabel(lang)}</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.searchCard}>
            <View style={styles.routeRail}>
              <View style={styles.startDot} />
              <View style={styles.railLine} />
              <View style={styles.endDot} />
            </View>
            <View style={styles.fields}>
              <View style={styles.fieldRow}>
                <TextInput
                  accessibilityLabel={t('journey.from')}
                  value={fromQuery}
                  onFocus={() => focusField('from')}
                  onSubmitEditing={submitSearch}
                  returnKeyType="search"
                  onChangeText={(value) => {
                    originRevision.current++;
                    setFromQuery(value);
                    setFromPoint(null);
                    setActiveField('from');
                  }}
                  placeholder={t('journey.fromPlaceholder')}
                  placeholderTextColor={COLORS.textTertiary}
                  style={[styles.input, activeField === 'from' && styles.inputActive]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('journey.myLocation')}
                  style={styles.locationButton}
                  onPress={() => useCurrentLocation()}
                >
                  {locationLoading ? (
                    <ActivityIndicator size="small" color={COLORS.jade} />
                  ) : (
                    <Text style={styles.locationIcon}>◎</Text>
                  )}
                </Pressable>
              </View>
              <View style={styles.divider} />
              <TextInput
                accessibilityLabel={t('journey.to')}
                value={toQuery}
                onFocus={() => focusField('to')}
                onSubmitEditing={submitSearch}
                returnKeyType="search"
                onChangeText={(value) => {
                  setToQuery(value);
                  setToPoint(null);
                  setActiveField('to');
                }}
                placeholder={t('journey.toPlaceholder')}
                placeholderTextColor={COLORS.textTertiary}
                style={[styles.input, activeField === 'to' && styles.inputActive]}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('journey.swap')}
              style={styles.swapButton}
              onPress={swapPoints}
            >
              <Text style={styles.swapText}>⇅</Text>
            </Pressable>
          </View>
          {locationFailed ? (
            <View style={styles.locationNotice}>
              <Text style={styles.locationNoticeText}>{t(`location.errors.${locationRequestError}`)}</Text>
              <Pressable style={styles.locationRetry} onPress={() => void useCurrentLocation(true)}>
                <Text style={styles.locationRetryText}>{t('common.retry')}</Text>
              </Pressable>
            </View>
          ) : null}

          {(activeQuery.length >= 2 || routeQuery) ? (
            <View style={styles.suggestionCard}>
              {routeQuery && (
                <Pressable accessibilityRole="button" style={styles.searchingRow} onPress={openRoutes}>
                  <Text style={styles.linkText}>{t('search.findRoute', { route: activeQuery })} →</Text>
                </Pressable>
              )}
              {[...(addresses || []), ...suggestions].map((item) => (
                <Pressable
                  key={item.id}
                  onPress={() => selectSuggestion(item)}
                  style={styles.suggestionRow}
                >
                  <View style={[styles.suggestionIcon, item.kind === 'place' && styles.placeIcon]}>
                    <Text>{item.kind === 'hub' ? '◉' : '⌖'}</Text>
                  </View>
                  <View style={styles.suggestionTextBlock}>
                    <Text style={styles.suggestionName} numberOfLines={1}>{item.name}</Text>
                    <Text style={styles.suggestionMeta} numberOfLines={1}>
                      {providerSummary(item, t)}
                    </Text>
                  </View>
                </Pressable>
              ))}
              {!searching && !lookingUpAddress && !addresses?.length && activeQuery.length >= 2 && (
                <Pressable accessibilityRole="button" onPress={searchAddress} style={styles.searchingRow}>
                  <Text style={styles.linkText}>{t('search.address', { query: activeQuery })} →</Text>
                </Pressable>
              )}
              {!searching && !lookingUpAddress && addresses?.length === 0 && suggestions.length === 0 && (
                <View style={styles.searchingRow}><Text style={styles.searchingText}>{t('search.noPlace')}</Text></View>
              )}
              {suggestions.some(item => item.kind === 'place') && (
                <Text style={styles.dataCredit}>
                  {lang === 'en' ? 'Place data © Lands Department, Hong Kong SAR Government' : '地點資料 © 香港特別行政區政府地政總署'}
                </Text>
              )}
              {searching || lookingUpAddress ? (
                <View style={styles.searchingRow}>
                  <ActivityIndicator size="small" color={COLORS.hkRed} />
                  <Text style={styles.searchingText}>{t('journey.searching')}</Text>
                </View>
              ) : null}
            </View>
          ) : null}

          <Pressable style={styles.mapPickerButton} onPress={openMapPicker}>
            <Text style={styles.mapPickerIcon}>⌖</Text>
            <View style={styles.mapPickerTextBlock}>
              <Text style={styles.mapPickerTitle}>{t('journey.mapPicker')}</Text>
              <Text style={styles.mapPickerHint}>{t('journey.mapPickerHomeHint')}</Text>
            </View>
            <Text style={styles.mapPickerArrow}>›</Text>
          </Pressable>
        </View>
      </ScrollView>

      <View style={styles.fixedAction}>
        <View style={styles.fixedActionInner}>
          <Pressable
            accessibilityRole="button"
            disabled={!readyToPlan}
            onPress={planJourney}
            style={[styles.planButton, !readyToPlan && styles.planButtonDisabled]}
          >
            <Text style={styles.planButtonText}>{t('journey.searchRoutes')}</Text>
            <Text style={styles.planArrow}>→</Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.bgSystem },
  container: { flex: 1 },
  content: { paddingBottom: 20 },
  page: { width: '100%', maxWidth: 680, alignSelf: 'center' },
  brandRow: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  brand: { color: COLORS.textPrimary, fontSize: 21, fontWeight: '800', flexShrink: 1 },
  headerControls: { flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1 },
  weatherPill: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 9,
    paddingVertical: 7,
    maxWidth: 116,
  },
  weatherText: { color: COLORS.textSecondary, fontSize: 10, fontWeight: '600' },
  languageButton: {
    minWidth: 42,
    minHeight: 34,
    paddingHorizontal: 9,
    borderRadius: 12,
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  languageText: { color: COLORS.hkRed, fontSize: 12, fontWeight: '700' },
  searchCard: {
    marginHorizontal: 12,
    marginTop: 8,
    backgroundColor: COLORS.bgCard,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 11,
    flexDirection: 'row',
    alignItems: 'center',
    shadowColor: '#102A43',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.05,
    shadowRadius: 14,
    elevation: 2,
  },
  routeRail: { width: 22, alignItems: 'center', alignSelf: 'stretch', justifyContent: 'center' },
  startDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: COLORS.jade },
  railLine: { width: 2, flex: 1, minHeight: 28, backgroundColor: COLORS.border, marginVertical: 4 },
  endDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: COLORS.hkRed },
  fields: { flex: 1, marginLeft: 7 },
  fieldRow: { flexDirection: 'row', alignItems: 'center' },
  input: { flex: 1, minHeight: 45, color: COLORS.textPrimary, fontSize: 15, paddingHorizontal: 10, borderRadius: 12 },
  inputActive: { backgroundColor: COLORS.bgRaised },
  divider: { height: 1, backgroundColor: COLORS.border, marginHorizontal: 10 },
  locationButton: { width: 40, height: 40, borderRadius: 12, backgroundColor: '#E7F6F3', alignItems: 'center', justifyContent: 'center' },
  locationIcon: { color: COLORS.jade, fontSize: 22, fontWeight: '700' },
  locationNotice: { marginTop: 10, padding: 12, borderRadius: 12, backgroundColor: '#FFF4ED', flexDirection: 'row', alignItems: 'center', gap: 10 },
  locationNoticeText: { color: '#9A3412', fontSize: 12, lineHeight: 17, flex: 1 },
  locationRetry: { borderRadius: 9, backgroundColor: '#FFFFFF', paddingHorizontal: 10, paddingVertical: 7 },
  locationRetryText: { color: COLORS.hkRed, fontSize: 12, fontWeight: '700' },
  swapButton: { width: 40, height: 40, borderRadius: 13, backgroundColor: COLORS.bgRaised, alignItems: 'center', justifyContent: 'center', marginLeft: 9 },
  swapText: { color: COLORS.textPrimary, fontSize: 19, fontWeight: '700' },
  mapPickerButton: {
    marginHorizontal: 12,
    marginTop: 12,
    minHeight: 58,
    paddingHorizontal: 14,
    borderRadius: 17,
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
    flexDirection: 'row',
    alignItems: 'center',
  },
  mapPickerIcon: { fontSize: 20, color: COLORS.jade, width: 30, textAlign: 'center' },
  mapPickerTextBlock: { flex: 1, marginLeft: 8 },
  mapPickerTitle: { color: COLORS.textPrimary, fontSize: 14, fontWeight: '700' },
  mapPickerHint: { color: COLORS.textTertiary, fontSize: 10, marginTop: 3 },
  mapPickerArrow: { color: COLORS.textTertiary, fontSize: 25, marginLeft: 8 },
  suggestionCard: { marginHorizontal: 12, marginTop: 9, backgroundColor: COLORS.bgCard, borderRadius: 18, borderWidth: 1, borderColor: COLORS.border, overflow: 'hidden', zIndex: 5 },
  suggestionRow: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.border },
  suggestionIcon: { width: 34, height: 34, borderRadius: 12, backgroundColor: '#E7F6F3', alignItems: 'center', justifyContent: 'center' },
  placeIcon: { backgroundColor: COLORS.sky },
  suggestionTextBlock: { flex: 1, marginLeft: 11 },
  suggestionName: { color: COLORS.textPrimary, fontSize: 14, fontWeight: '600' },
  suggestionMeta: { color: COLORS.textTertiary, fontSize: 11, marginTop: 3 },
  searchingRow: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  linkText: { color: COLORS.hkRed, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  dataCredit: { fontSize: 10, color: COLORS.textSecondary, paddingHorizontal: 14, paddingBottom: 10 },
  searchingText: { color: COLORS.textSecondary, fontSize: 13 },
  fixedAction: { backgroundColor: COLORS.bgSystem, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.border },
  fixedActionInner: { width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12 },
  planButton: { minHeight: 56, backgroundColor: COLORS.hkRed, borderRadius: 18, paddingHorizontal: 19, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  planButtonDisabled: { opacity: 0.4 },
  planButtonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  planArrow: { color: '#FFFFFF', fontSize: 23 },
});
