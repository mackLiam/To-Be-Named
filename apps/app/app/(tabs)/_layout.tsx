import { Feather } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { StyleSheet, View, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { TAB_ICON_SIZE, tabBarLabelStyle, tabBarStyle } from '../../src/theme/navigation';
import { colors } from '../../src/theme/tokens';

type IconName = keyof typeof Feather.glyphMap;

function tabIcon(name: IconName) {
  return ({ color, focused }: { color: ColorValue; focused: boolean }) => (
    <View>
      {focused && <View style={styles.marker} />}
      <Feather name={name} color={color as string} size={TAB_ICON_SIZE} />
    </View>
  );
}

export default function TabsLayout() {
  // Height follows the real inset: a fixed 84 pt clips on some devices and
  // wastes space on web and Android, where the bottom inset is 0.
  const insets = useSafeAreaInsets();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.textPrimary,
        tabBarInactiveTintColor: colors.textTertiary,
        tabBarStyle: tabBarStyle(insets.bottom),
        tabBarLabelStyle,
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Home', tabBarIcon: tabIcon('home') }} />
      <Tabs.Screen name="shop" options={{ title: 'Shop', tabBarIcon: tabIcon('shopping-bag') }} />
      <Tabs.Screen name="orders" options={{ title: 'Orders', tabBarIcon: tabIcon('package') }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile', tabBarIcon: tabIcon('user') }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  // Sits on the bar's top edge, above the icon.
  marker: {
    position: 'absolute',
    top: -10,
    alignSelf: 'center',
    width: 24,
    height: 3,
    backgroundColor: colors.action,
  },
});
