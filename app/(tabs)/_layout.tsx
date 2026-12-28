import { Platform, Pressable, Text } from 'react-native';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { changeLanguage } from '@/src/utils/i18n';
import { COLORS } from '@/src/utils/constants';

function TabIcon({ symbol, active }: { symbol: string; active: boolean }) {
  return <Text style={{ fontSize: 17, opacity: active ? 1 : 0.55 }}>{symbol}</Text>;
}

function tabBarSpacing(bottomInset: number) {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return { minHeight: 58 };
  const homeScreen = (window.navigator as Navigator & { standalone?: boolean }).standalone ||
    window.matchMedia?.('(display-mode: standalone) and (pointer: coarse)').matches;
  // Some home-screen launches report a zero inset. Keep the entire tap row above the gesture area.
  const paddingBottom = 6 + Math.max(bottomInset, homeScreen ? 34 : 0);
  return { height: 58 + paddingBottom, paddingBottom };
}

export default function TabLayout() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const insets = useSafeAreaInsets();

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: COLORS.hkRed,
        tabBarInactiveTintColor: COLORS.textSecondary,
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
        tabBarStyle: {
          backgroundColor: COLORS.bgCard,
          borderTopColor: COLORS.border,
          ...tabBarSpacing(insets.bottom),
          paddingTop: 5,
        },
        headerStyle: { backgroundColor: COLORS.bgSystem },
        headerShadowVisible: false,
        headerTitleStyle: { color: COLORS.textPrimary, fontSize: 20, fontWeight: '700' },
        headerRight: () => (
          <Pressable
            accessibilityRole="button"
            onPress={() => changeLanguage(lang === 'en' ? 'zh-HK' : 'en')}
            style={{ paddingHorizontal: 16, minHeight: 40, justifyContent: 'center' }}
          >
            <Text style={{ fontSize: 14, color: COLORS.hkRed, fontWeight: '700' }}>
              {lang === 'en' ? '繁中' : 'EN'}
            </Text>
          </Pressable>
        ),
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t('journey.title'),
          tabBarLabel: t('journey.title'),
          headerShown: false,
          tabBarIcon: ({ focused }) => <TabIcon symbol="⌁" active={focused} />,
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          title: t('search.title'),
          tabBarLabel: t('search.title'),
          tabBarIcon: ({ focused }) => <TabIcon symbol="⌕" active={focused} />,
        }}
      />
      <Tabs.Screen
        name="nearby"
        options={{
          title: t('nearby.title'),
          tabBarLabel: t('nearby.title'),
          tabBarIcon: ({ focused }) => <TabIcon symbol="◎" active={focused} />,
        }}
      />
      <Tabs.Screen
        name="favorites"
        options={{
          title: t('favorites.title'),
          tabBarLabel: t('favorites.title'),
          tabBarIcon: ({ focused }) => <TabIcon symbol="♡" active={focused} />,
        }}
      />
    </Tabs>
  );
}
