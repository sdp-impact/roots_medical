import { Image, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';

import { AppScreen, AppText, RoleCard } from '@/components';
import { colors, spacing } from '@/theme';

export default function LandingScreen() {
  return (
    <AppScreen>
      <View style={styles.brandBlock}>
        <Image
          source={require('../assets/brand/logo.png')}
          style={styles.logo}
          resizeMode="contain"
        />
        <AppText variant="eyebrow">Roots Medical Courier</AppText>
        <AppText variant="display" style={styles.headline}>
          Rooted in Health.{'\n'}Delivered with Care.
        </AppText>
        <AppText variant="bodyMuted">
          Scheduled, on-demand, and STAT courier services for healthcare
          organizations and approved business clients across Middle Georgia
          and Metro Atlanta.
        </AppText>
      </View>

      <View style={styles.divider} />

      <AppText variant="label" style={styles.sectionLabel}>
        CONTINUE AS
      </AppText>

      <View style={styles.roleList}>
        <RoleCard
          title="Facility / Customer"
          description="Request and track medical and business courier deliveries."
          icon="business-outline"
          onPress={() => router.push('/auth/login?role=facility')}
        />
        <RoleCard
          title="Courier / Driver"
          description="View assigned jobs and manage pickup and delivery."
          icon="car-outline"
          onPress={() => router.push('/auth/login?role=courier')}
        />
        <RoleCard
          title="Admin / Dispatch"
          description="Manage dispatch, couriers, facilities, and records."
          icon="grid-outline"
          onPress={() => router.push('/auth/login?role=admin')}
        />
      </View>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  brandBlock: {
    marginTop: spacing['2xl'],
    gap: spacing.sm,
  },
  logo: {
    width: 56,
    height: 56,
    marginBottom: spacing.sm,
  },
  headline: {
    marginBottom: spacing.xs,
  },
  divider: {
    height: 1,
    backgroundColor: colors.divider,
    marginVertical: spacing['2xl'],
  },
  sectionLabel: {
    marginBottom: spacing.md,
  },
  roleList: {
    gap: spacing.md,
  },
});
