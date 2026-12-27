import { useState } from 'react';
import { Platform, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { googleMapsUrl, type MapsRequest } from '../journey/geo/googleMaps';
import { COLORS } from '../utils/constants';

type Props = MapsRequest & { label?: string; centered?: boolean };

export function GoogleMapsLink({ label, centered, ...request }: Props) {
  const { i18n } = useTranslation();
  const en = i18n.language === 'en';
  const [failed, setFailed] = useState(false);
  const href = googleMapsUrl(request);
  if (!href) return null;
  const title =
    label ??
    {
      open: en ? 'Open Google Maps' : '開啟 Google 地圖',
      search: en ? 'Search in Google Maps' : '用 Google 地圖搜尋',
      walk: en ? 'Walk with Google Maps' : 'Google 地圖步行導航',
      transit: en ? 'Compare transit in Google Maps' : '用 Google 地圖比較公共交通',
    }[request.action];
  const style = [styles.link, centered && styles.center];
  const content = <Text style={styles.text}>{title} ↗</Text>;
  if (Platform.OS === 'web') {
    // A real anchor keeps the itinerary open, supports long-press/copy and
    // leaves universal link handling to the OS without sending a referrer.
    const anchor = { href, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } };
    return (
      <View {...anchor} accessibilityRole="link" accessibilityLabel={title} style={style}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={title}
      style={style}
      onPress={() => {
        setFailed(false);
        void Linking.openURL(href).catch(() => setFailed(true));
      }}
    >
      {content}
      {failed && (
        <Text style={styles.error}>
          {en ? 'Could not open Maps. Tap to retry.' : '無法開啟地圖，點按重試。'}
        </Text>
      )}
    </Pressable>
  );
}
const styles = StyleSheet.create({
  link: {
    alignSelf: 'flex-start',
    justifyContent: 'center',
    minHeight: 36,
    flexShrink: 1,
    paddingVertical: 5,
  },
  center: { alignSelf: 'center', minHeight: 42 },
  text: { fontSize: 13, lineHeight: 18, fontWeight: '600', color: COLORS.jade },
  error: { fontSize: 12, color: COLORS.hkRed },
});
