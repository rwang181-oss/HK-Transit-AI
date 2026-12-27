import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { LiveJourneyPanel } from '@/src/components/LiveJourneyPanel';
import { TransitMap } from '@/src/components/TransitMap';
import { buildNavigationMapModel } from '@/src/journey/realtime/navigationMapModel';
import { resolveNavigationTarget } from '@/src/journey/realtime/navigationProgress';
import { createLiveRouteController } from '@/src/journey/realtime/liveRouteController';
import { walkingRouter, type WalkingRoute } from '@/src/journey/walking/walkingRouter';
import { isUsableLocationSample, useLocationStore } from '@/src/stores/locationStore';
import { useNavigationStore } from '@/src/stores/navigationStore';
import { COLORS, ETA_REFRESH_INTERVAL } from '@/src/utils/constants';
import { useForegroundTimer } from '@/src/hooks/useForegroundTimer';
import { loadTransitNetwork } from '@/src/journey/index/loader';
import { navigationDepartures } from '@/src/journey/index/navigationDepartures';
import { boardingTarget, destinationTarget } from '@/src/journey/index/walkingTargets';
import { GoogleMapsLink } from './GoogleMapsLink';

interface NavigationModalProps {
  visible: boolean;
  starting: boolean;
  onClose: () => void;
}

export function NavigationModal({ visible, starting, onClose }: NavigationModalProps) {
  const { t, i18n } = useTranslation();
  const {
    option,
    destination,
    phase,
    activeLegIndex,
    currentPosition: lastPosition,
    tick,
    setDepartures,
    error: navigationError,
    retryLocation,
  } = useNavigationStore();
  const {
    latestSample,
    status: locationStatus,
    error: locationError,
    requestError: locationRequestError,
  } = useLocationStore();
  const [liveRoute, setLiveRoute] = useState<WalkingRoute | null>(null);
  const [retryPending, setRetryPending] = useState(false);
  const retryPendingRef = useRef(false);
  const controllerRef = useRef<ReturnType<typeof createLiveRouteController> | null>(null);
  const routeContextRef = useRef('');
  const arrivalRevision = useRef(0);
  const navigating = Boolean(option) && phase !== 'idle' && phase !== 'arrived';
  const boarding = phase === 'walkingToTransit' || phase === 'walkingTransfer' || phase === 'waiting';
  const ride = option?.itinerary.legs.filter(leg => leg.kind === 'ride')[activeLegIndex];
  useEffect(() => () => { arrivalRevision.current++; }, [option, activeLegIndex, boarding]);
  useForegroundTimer(tick, 1_000, navigating);
  useForegroundTimer(() => {
    if (!ride) return;
    const revision = ++arrivalRevision.current;
    void loadTransitNetwork()
      .then(index => navigationDepartures(index, ride))
      .catch(() => [])
      .then(times => { if (revision === arrivalRevision.current) setDepartures(times); });
  }, ETA_REFRESH_INTERVAL, navigating && boarding && Boolean(ride));
  const target = useMemo(
    () => option && destination
      ? resolveNavigationTarget(
          { phase, activeLegIndex },
          option.itinerary.legs,
          destination
        )
      : null,
    [option, destination, phase, activeLegIndex]
  );
  const walkingTarget = useMemo(() => {
    if (!option || !target || Math.abs(target.lat) > 90 || Math.abs(target.lng) > 180) return null;
    if (phase === 'walkingToDestination') {
      if (!destination || destination.currentLocation) return null;
      return destinationTarget(destination, option.egress);
    }
    if (!ride) return null;
    if (phase === 'walkingToTransit') return boardingTarget(ride, option.access);
    if (phase !== 'walkingTransfer') return null;
    const legs = option.itinerary.legs;
    const transfer = legs[legs.indexOf(ride) - 1];
    const walk = transfer?.kind === 'transfer' && transfer.toHubId === ride.fromHubId ? transfer.walk : undefined;
    return boardingTarget(ride, walk);
  }, [option, target, phase, ride, destination]);
  const usableLocationSample = lastPosition
    && isUsableLocationSample(latestSample)
    && latestSample.position.lat === lastPosition.lat
    && latestSample.position.lng === lastPosition.lng
      ? latestSample
      : null;
  const currentPosition = usableLocationSample ? lastPosition : null;
  const mapModel = useMemo(() => buildNavigationMapModel({
    phase,
    currentPosition,
    target,
    liveRoute: currentPosition ? liveRoute : null,
    optionGeometry: option?.geometry ?? [],
    currentPositionLabel: t('navigation.youAreHere'),
  }), [phase, currentPosition, target, liveRoute, option, t]);
  const terminalLocationError = locationError ?? (
    locationStatus === 'denied'
    || locationStatus === 'timedOut'
    || locationStatus === 'unavailable'
    || locationStatus === 'failed'
      ? locationRequestError
      : locationStatus === 'tracking' && !usableLocationSample ? 'inaccurate' : null
  );
  const locationFailureText = navigationError
    ? t(`navigation.errors.${navigationError}`)
    : terminalLocationError
      ? t(`location.errors.${terminalLocationError}`)
      : null;
  const locating = retryPending
    || locationStatus === 'requesting'
    || locationStatus === 'locating';

  const retryLocationOnce = async () => {
    if (retryPendingRef.current || locationStatus === 'requesting' || locationStatus === 'locating') {
      return;
    }
    retryPendingRef.current = true;
    setRetryPending(true);
    try {
      await retryLocation();
    } finally {
      retryPendingRef.current = false;
      setRetryPending(false);
    }
  };

  useEffect(() => {
    if (!visible) return undefined;
    const controller = createLiveRouteController(
      (from, to) => walkingRouter.route(from, to),
      setLiveRoute
    );
    controllerRef.current = controller;
    routeContextRef.current = '';
    return () => {
      controller.reset();
      if (controllerRef.current === controller) controllerRef.current = null;
      routeContextRef.current = '';
      setLiveRoute(null);
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const routeContext = target
      ? [phase, target.kind, target.id, target.lat, target.lng].join(':')
      : phase;
    if (routeContext !== routeContextRef.current) {
      routeContextRef.current = routeContext;
      setLiveRoute(null);
    }
    const walkingPhase = phase === 'walkingToTransit'
      || phase === 'walkingTransfer'
      || phase === 'walkingToDestination';
    const validPosition = currentPosition
      && Number.isFinite(currentPosition.lat)
      && Number.isFinite(currentPosition.lng)
      && currentPosition.lat >= -90
      && currentPosition.lat <= 90
      && currentPosition.lng >= -180
      && currentPosition.lng <= 180;
    if (!walkingPhase || !validPosition || !target) {
      controllerRef.current?.reset();
      return;
    }
    controllerRef.current?.update({
      phase,
      position: currentPosition,
      target,
    });
  }, [visible, phase, currentPosition, target]);

  return (
    <Modal
      animationType="slide"
      presentationStyle="fullScreen"
      visible={visible}
      onRequestClose={onClose}
    >
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>{t('navigation.live')}</Text>
            <Text style={styles.title}>{t('journey.navigationSheetTitle')}</Text>
          </View>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.closeButton}>
            <Text style={styles.closeText}>{t('common.close')}</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.content}>
          {visible && target && mapModel.center ? (
            <View style={styles.mapCard}>
              <TransitMap
                center={mapModel.center}
                points={mapModel.points}
                paths={mapModel.paths}
                height={360}
                followPoint={currentPosition}
                followZoom={17}
              />
              <View style={styles.mapStatus}>
                <View style={styles.targetTextBlock}>
                  <Text style={styles.mapStatusLabel}>{t('navigation.nextTarget')}</Text>
                  <Text style={styles.mapStatusValue} numberOfLines={1}>
                    {i18n?.language !== 'en' && target?.kind === 'stop'
                      ? (phase === 'riding' ? ride?.toNameTc : ride?.fromNameTc) || target.name
                      : target?.name ?? '—'}
                  </Text>
                </View>
                <View style={styles.routeStatus}>
                  {mapModel.routeSource ? (
                    <Text style={[
                      styles.routeStatusText,
                      mapModel.routeSource === 'estimated' && styles.estimatedStatus,
                    ]}>
                      {t(mapModel.routeSource === 'estimated'
                        ? 'navigation.estimatedRoute'
                        : 'navigation.routedPath')}
                    </Text>
                  ) : null}
                </View>
              </View>
              {walkingTarget && (
                <View style={styles.walkingLink}>
                  <GoogleMapsLink action="walk" destination={walkingTarget} />
                </View>
              )}
              {phase !== 'arrived' && <View style={styles.locationStatus}>
                {locating ? (
                  <>
                    <ActivityIndicator size="small" color={COLORS.hkRed} />
                    <Text style={styles.locationStatusText}>{t('navigation.locating')}</Text>
                  </>
                ) : locationFailureText ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('common.retry')}
                    onPress={() => void retryLocationOnce()}
                    style={styles.locationRetry}
                  >
                    <Text style={[styles.locationStatusText, styles.locationErrorStatus]}>
                      {locationFailureText} {t('common.retry')}
                    </Text>
                  </Pressable>
                ) : !usableLocationSample ? (
                  <>
                    <ActivityIndicator size="small" color={COLORS.hkRed} />
                    <Text style={styles.locationStatusText}>{t('navigation.locating')}</Text>
                  </>
                ) : (
                  <>
                    <Text style={styles.locationStatusText}>
                      {t(locationStatus === 'tracking'
                        ? 'navigation.locationTracking'
                        : 'navigation.locationUpdated')}
                    </Text>
                    {typeof usableLocationSample.accuracyMeters === 'number' ? (
                      <Text style={styles.locationMetaText}>
                        {t('navigation.locationAccuracy', {
                          meters: Math.round(usableLocationSample.accuracyMeters),
                        })}
                      </Text>
                    ) : null}
                    <Text style={styles.locationMetaText}>
                      {t('navigation.locationUpdated', {
                        seconds: Math.max(0, Math.round((Date.now() - usableLocationSample.timestampMs) / 1_000)),
                      })}
                    </Text>
                  </>
                )}
              </View>}
            </View>
          ) : option ? (
            <View style={styles.unavailableCard}>
              <Text style={styles.mapStatusLabel}>{t('navigation.nextTarget')}</Text>
              <Text style={styles.unavailableText}>{t('navigation.targetUnavailable')}</Text>
            </View>
          ) : null}
          {starting && !navigationError && !terminalLocationError ? (
            <View style={styles.startingCard}>
              <ActivityIndicator size="small" color={COLORS.hkRed} />
              <View style={styles.startingTextBlock}>
                <Text style={styles.startingTitle}>{t('navigation.starting')}</Text>
                <Text style={styles.startingText}>{t('journey.locationNeeded')}</Text>
              </View>
            </View>
          ) : null}
          <LiveJourneyPanel embedded />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.bgSystem },
  header: {
    minHeight: 68,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  eyebrow: { color: COLORS.hkRed, fontSize: 10, fontWeight: '700', letterSpacing: 0.7 },
  title: { color: COLORS.textPrimary, fontSize: 20, fontWeight: '800', marginTop: 2 },
  closeButton: { minHeight: 40, minWidth: 62, borderRadius: 12, backgroundColor: COLORS.bgCard, borderWidth: 1, borderColor: COLORS.border, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  closeText: { color: COLORS.textPrimary, fontSize: 13, fontWeight: '700' },
  content: { padding: 16, gap: 14, width: '100%', maxWidth: 680, alignSelf: 'center' },
  mapCard: { borderRadius: 20, backgroundColor: COLORS.bgCard, borderWidth: 1, borderColor: COLORS.border, overflow: 'hidden' },
  mapStatus: { minHeight: 66, paddingHorizontal: 15, paddingVertical: 11, flexDirection: 'row', alignItems: 'center', gap: 12 },
  targetTextBlock: { flex: 1, minWidth: 0 },
  mapStatusLabel: { color: COLORS.textSecondary, fontSize: 10, fontWeight: '700', letterSpacing: 0.4 },
  mapStatusValue: { color: COLORS.textPrimary, fontSize: 14, fontWeight: '700', marginTop: 3 },
  routeStatus: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 7, maxWidth: '48%' },
  walkingLink: { paddingHorizontal: 15, paddingBottom: 8, alignItems: 'flex-start' },
  routeStatusText: { color: '#176B4D', fontSize: 11, lineHeight: 15, fontWeight: '700', textAlign: 'right' },
  estimatedStatus: { color: '#9A6700' },
  locationErrorStatus: { color: '#B42318' },
  locationStatus: { minHeight: 42, paddingHorizontal: 15, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.border, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  locationStatusText: { color: '#176B4D', fontSize: 11, lineHeight: 16, fontWeight: '700' },
  locationMetaText: { color: COLORS.textSecondary, fontSize: 10, lineHeight: 15 },
  locationRetry: { minHeight: 32, justifyContent: 'center' },
  unavailableCard: { minHeight: 84, borderRadius: 16, backgroundColor: COLORS.bgCard, borderWidth: 1, borderColor: COLORS.border, justifyContent: 'center', paddingHorizontal: 18 },
  unavailableText: { color: COLORS.textSecondary, fontSize: 13, lineHeight: 19, marginTop: 5 },
  startingCard: { minHeight: 72, borderRadius: 16, backgroundColor: COLORS.bgCard, borderWidth: 1, borderColor: COLORS.border, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, gap: 14 },
  startingTextBlock: { flex: 1 },
  startingTitle: { color: COLORS.textPrimary, fontSize: 14, fontWeight: '700' },
  startingText: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 16, marginTop: 3 },
});
