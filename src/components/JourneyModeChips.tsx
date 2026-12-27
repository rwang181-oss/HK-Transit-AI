import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { JourneyPolicy } from '@/src/journey/model/types';
import { COLORS } from '@/src/utils/constants';

const modes = [
  ['recommended', '推薦', 'Best'],
  ['fastest', '最快', 'Fastest'],
  ['lessWalking', '少步行', 'Less walking'],
] as const;

export function JourneyModeChips({
  value,
  onChange,
}: {
  value: JourneyPolicy;
  onChange: (policy: JourneyPolicy) => void;
}) {
  const { i18n } = useTranslation();
  return (
    <View style={styles.row}>
      {modes.map(([key, zh, en]) => (
        <Pressable
          key={key}
          accessibilityRole="button"
          accessibilityState={{ selected: key === value }}
          onPress={() => onChange(key)}
          style={[styles.tab, key === value && styles.selected]}
        >
          <Text style={[styles.text, key === value && styles.active]}>
            {i18n.language === 'en' ? en : zh}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    marginHorizontal: 13,
    marginVertical: 9,
    padding: 3,
    backgroundColor: '#E6EBEF',
    borderRadius: 13,
    flexDirection: 'row',
  },
  tab: { flex: 1, minHeight: 39, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  selected: { backgroundColor: COLORS.jade },
  text: { fontWeight: '600', color: '#465970', fontSize: 13, textAlign: 'center' },
  active: { color: '#fff', fontWeight: '700' },
});
