import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AppButton, AppScreen, AppText } from '@/components';
import { AuthProvider } from '@/context/AuthContext';
import { useAuth } from '@/hooks/useAuth';
import { colors, spacing } from '@/theme';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <RootNavigator />
      </AuthProvider>
    </SafeAreaProvider>
  );
}

function RootNavigator() {
  const { session, role, loading, signOut } = useAuth();

  if (loading) {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color={colors.maroon} />
      </View>
    );
  }

  if (session && !role) {
    return (
      <AppScreen>
        <View style={styles.errorBlock}>
          <AppText variant="eyebrow">Account Setup Incomplete</AppText>
          <AppText variant="heading">No Profile Found</AppText>
          <AppText variant="bodyMuted">
            This account signed in successfully, but no matching profile
            record was found. Contact an administrator to finish setting up
            this account.
          </AppText>
          <AppButton
            label="Sign Out"
            variant="outline"
            style={styles.signOutButton}
            onPress={() => signOut()}
          />
        </View>
      </AppScreen>
    );
  }

  return (
    <Stack
      // No initialRouteName here, deliberately: Stack.Protected conditionally
      // includes/excludes its children from the registered screen set based
      // on its guard (e.g. `index` isn't registered at all once a session
      // exists), so a hardcoded initialRouteName can point at a screen that
      // isn't currently present and crash ("Couldn't find a screen named
      // ... to use as initialRouteName"). Expo Router resolves the actual
      // initial screen from the current URL (web) / deep link (native) on
      // its own — this prop isn't needed for that and actively conflicts
      // with the Protected pattern.
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.background },
        animation: 'fade',
      }}
    >
      <Stack.Protected guard={!session}>
        <Stack.Screen name="index" />
        <Stack.Screen name="auth/login" />
      </Stack.Protected>

      <Stack.Protected guard={!!session && role === 'facility_user'}>
        <Stack.Screen name="facility" />
      </Stack.Protected>

      <Stack.Protected guard={!!session && role === 'courier'}>
        <Stack.Screen name="courier" />
      </Stack.Protected>

      <Stack.Protected guard={!!session && role === 'admin'}>
        <Stack.Screen name="admin" />
      </Stack.Protected>

      {/* Public customer tracking route (Phase 7) — deliberately outside every
          Stack.Protected guard above, since it must be reachable by an
          anonymous recipient with no session at all. Authorization is
          entirely server-side, via the opaque token in the URL itself (see
          customer_get_delivery_tracking_internal() in supabase/schema.sql)
          — this route never checks `session`/`role`. */}
      <Stack.Screen name="track/[token]" />
    </Stack>
  );
}

const styles = StyleSheet.create({
  loadingScreen: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBlock: {
    marginTop: spacing['3xl'],
    gap: spacing.sm,
  },
  signOutButton: {
    marginTop: spacing.xl,
  },
});
