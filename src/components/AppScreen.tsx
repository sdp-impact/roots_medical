import { PropsWithChildren } from 'react';
import { ScrollView, StyleSheet, View, ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';

import { colors, spacing } from '@/theme';

interface AppScreenProps extends PropsWithChildren {
  scroll?: boolean;
  padded?: boolean;
  style?: ViewStyle;
}

export function AppScreen({ children, scroll = true, padded = true, style }: AppScreenProps) {
  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right', 'bottom']}>
      <StatusBar style="light" />
      {scroll ? (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <View style={[padded && styles.padded, style]}>{children}</View>
        </ScrollView>
      ) : (
        // flex: 1 here is load-bearing: a screen with scroll={false} typically
        // hosts its own bounded, internally-scrolling FlatList/ScrollView. Without
        // flex: 1 on this container, it sizes to content instead of the available
        // viewport, so that inner list never becomes height-bounded and never
        // actually scrolls, regardless of what the list itself does.
        <View style={[styles.flex, padded && styles.padded, style]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
  padded: {
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing['3xl'],
  },
});
