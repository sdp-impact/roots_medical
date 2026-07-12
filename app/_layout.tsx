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
