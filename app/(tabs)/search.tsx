import { routeDetailPath } from '@/src/journey/search/routeDetails';
import { useMemo, useEffect, useState } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useRouteCatalogStore } from '@/src/stores/routeCatalogStore';
import { parseKmbServiceType } from '@/src/journey/providers/kmbServiceVariant';
import { railLineName } from '@/src/journey/providers/routeDisplay';
import { SearchBar } from '@/src/components/SearchBar';
import { searchRouteCatalog, type RouteCatalogEntry } from '@/src/journey/search/routeCatalog';
import { COLORS } from '@/src/utils/constants';

const PAGE_SIZE = 30;

export default function SearchScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const entries = useRouteCatalogStore((s) => s.entries);
  const errors = useRouteCatalogStore((s) => s.errors);
  const load = useRouteCatalogStore((s) => s.load);
  const loaded = useRouteCatalogStore((s) => s.loaded);
  const query = useRouteCatalogStore((s) => s.query);
  const setQuery = useRouteCatalogStore((s) => s.setQuery);
  const isEN = i18n.language === 'en';

  useEffect(() => {
    void load();
  }, [load]);

  const [limit, setLimit] = useState(PAGE_SIZE);
  useEffect(() => setLimit(PAGE_SIZE), [query]);
  const filteredRoutes = useMemo(() => {
    return searchRouteCatalog(entries, query, Infinity);
  }, [entries, query]);

  const handleRoutePress = (item: RouteCatalogEntry) => {
    router.push(routeDetailPath({ ...item, ...item.matchedStop }) as never);
  };

  return (
    <View style={styles.container}>
      <SearchBar value={query} onChangeText={setQuery} />
      {loaded && Object.keys(errors).length > 0 && (
        <Pressable accessibilityRole="button" onPress={() => void load()}>
          <Text style={styles.partialWarning}>{t('search.partialData')} · {t('common.retry')}</Text>
        </Pressable>
      )}
      {!loaded ? (
        <View style={styles.center}>
          <Text style={styles.emptyText}>{t('home.loading')}</Text>
        </View>
      ) : filteredRoutes.length === 0 && query.length > 0 ? (
        <View style={styles.center}>
          <Text style={styles.emptyText}>{t('search.noResults')}</Text>
        </View>
      ) : (
        <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
          {filteredRoutes.slice(0, limit).map((item) => {
            const dest = isEN ? item.dest_en : item.dest_tc;
            const orig = isEN ? item.orig_en : item.orig_tc;
            return (
              <Pressable
                key={item.key}
                accessibilityRole="button"
                style={styles.routeItem}
                onPress={() => handleRoutePress(item)}
              >
                <View style={styles.routeCode}>
                  <Text style={styles.routeNumber}>{item.publicRoute}</Text>
                  <Text style={styles.providerBadge}>{t(`providers.${item.provider}`)}</Text>
                </View>
                <View style={styles.routeInfo}>
                  <View style={styles.destRow}>
                    <View style={styles.boundBadge}>
                      <Text style={styles.boundText}>
                        {isEN ? '→' : '往'}
                      </Text>
                    </View>
                    <Text style={styles.routeDest} numberOfLines={2}>
                      {dest || '—'}
                    </Text>
                  </View>
                  {item.provider === 'MTR' && (
                    <Text style={styles.providerBadge}>{railLineName(item.publicRoute, isEN)}</Text>
                  )}
                  {item.provider === 'KMB' && item.routeVariant && (
                    <Text style={styles.providerBadge}>{t('search.special', { number: parseKmbServiceType(item.routeVariant) })}</Text>
                  )}
                  <Text style={styles.routeOrigin} numberOfLines={2}>
                    {isEN ? 'From ' : '由 '}{orig || '—'}
                  </Text>
                  {item.serviceNote && (
                    <Text style={styles.serviceNote}>{isEN ? item.serviceNote.en : item.serviceNote.zh}</Text>
                  )}
                  {item.matchedStop && (
                    <Text style={styles.matchedStop}>{isEN ? 'Stop ' : '第 '}{item.matchedStop.stopSeq}
                      {isEN ? ' · ' : ' 站 · '}{isEN ? item.matchedStop.name_en : item.matchedStop.name_tc}</Text>
                  )}
                </View>
              </Pressable>
            );
          })}
          {filteredRoutes.length > limit && (
            <Pressable accessibilityRole="button" onPress={() => setLimit(value => value + PAGE_SIZE)} style={styles.routeItem}>
              <Text style={styles.routeDest}>{t('search.more')} ({limit}/{filteredRoutes.length})</Text>
            </Pressable>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bgSystem },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  emptyText: { fontSize: 17, color: COLORS.textSecondary },
  list: { flex: 1, paddingVertical: 8 },
  routeItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.bgCard,
    marginHorizontal: 16,
    marginVertical: 3,
    padding: 14,
    borderRadius: 12,
  },
  routeCode: { width: 84, alignItems: 'flex-start' },
  routeNumber: {
    fontSize: 24,
    fontWeight: '700',
    color: COLORS.hkRed,
  },
  providerBadge: {
    marginTop: 3,
    fontSize: 11,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  routeInfo: { flex: 1 },
  destRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  boundBadge: {
    marginRight: 6,
  },
  boundText: {
    fontSize: 13,
    color: COLORS.hkRed,
    fontWeight: '600',
  },
  routeDest: { fontSize: 17, color: COLORS.textPrimary, flex: 1 },
  serviceNote: { color: COLORS.ink, fontSize: 13, lineHeight: 19, marginTop: 5 },
  matchedStop: { color: COLORS.jade, fontSize: 14, fontWeight: '600', marginTop: 4 },
  routeOrigin: { fontSize: 14, color: COLORS.textSecondary, marginTop: 2 },
  partialWarning: {
    marginHorizontal: 16,
    marginBottom: 6,
    color: COLORS.textSecondary,
    fontSize: 13,
  },
});
