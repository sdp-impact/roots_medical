import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';

import { AppButton, AppCard, AppScreen, AppText, ConfirmModal, ScreenHeader } from '@/components';
import { useAuth } from '@/hooks/useAuth';
import { checkCourierSignOut, CourierSignOutStatus } from '@/lib/courierQueries';
import { colors, spacing } from '@/theme';

type ModalState = 'none' | 'blocked' | 'confirm';

const GENERIC_STATUS_ERROR = "We couldn't verify your delivery status. Please try again.";
const GENERIC_SIGN_OUT_ERROR = "We couldn't sign you out. Please try again.";

export default function CourierProfileScreen() {
  const { profile, signOut } = useAuth();

  // Proactively-loaded sign-out eligibility, refreshed on focus (see
  // useFocusEffect below). The Sign Out button reads this cached value
  // rather than issuing a fresh RPC call on every tap.
  const [status, setStatus] = useState<CourierSignOutStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [modalState, setModalState] = useState<ModalState>('none');
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const isFetchingRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadStatus = useCallback(async () => {
    if (isFetchingRef.current) return; // a request is already in flight
    isFetchingRef.current = true;
    setStatusLoading(true);
    setStatusError(null);

    const result = await checkCourierSignOut();

    isFetchingRef.current = false;
    if (!isMountedRef.current) return;

    setStatusLoading(false);

    if (result.error) {
      console.warn('Courier sign-out status check failed:', result.error);
      setStatus(null);
      setStatusError(GENERIC_STATUS_ERROR);
      return;
    }

    setStatus(result.status);
  }, []);

  // Refresh whenever Profile regains focus (e.g. returning from Jobs), and
  // once on initial mount. isFetchingRef/isMountedRef above prevent this
  // from overlapping with itself or updating state after unmount.
  useFocusEffect(
    useCallback(() => {
      loadStatus();
    }, [loadStatus])
  );

  const handleSignOutPress = () => {
    if (!status) return; // button is disabled in this state; defensive no-op
    setSignOutError(null);
    setModalState(status.canSignOut ? 'confirm' : 'blocked');
  };

  const handleConfirmSignOut = async () => {
    if (signingOut) return;
    setSignOutError(null);
    setSigningOut(true);

    const { error } = await signOut();

    setSigningOut(false);

    if (error) {
      console.warn('Courier sign out failed:', error);
      setSignOutError(GENERIC_SIGN_OUT_ERROR);
      return;
    }

    setModalState('none');
  };

  const activeDeliveries = status?.activeDeliveries ?? 0;
  const deliveryWord = activeDeliveries === 1 ? 'delivery' : 'deliveries';
  const pronoun = activeDeliveries === 1 ? 'it' : 'them';
  const blockedMessage = `You have ${activeDeliveries} active ${deliveryWord} remaining. Complete or transfer ${pronoun} before signing out.`;

  return (
    <AppScreen>
      <ScreenHeader eyebrow="Courier" title="Profile" showBack />

      <AppCard variant="panel" style={styles.section}>
        <AppText variant="label">NAME</AppText>
        <AppText variant="body">{profile?.full_name || 'Unnamed Courier'}</AppText>
      </AppCard>

      <AppCard variant="panel" style={styles.section}>
        <AppText variant="label">EMAIL</AppText>
        <AppText variant="body">{profile?.email}</AppText>
      </AppCard>

      {profile?.phone ? (
        <AppCard variant="panel" style={styles.section}>
          <AppText variant="label">PHONE</AppText>
          <AppText variant="body">{profile.phone}</AppText>
        </AppCard>
      ) : null}

      {/* Status section — the natural place to add a real online/offline
          control later. `status.accountActive` reflects whether the
          courier's account is enabled, not live availability. */}
      <View style={styles.statusHeaderRow}>
        <AppText variant="title">Status</AppText>
        {statusLoading && status ? <ActivityIndicator size="small" color={colors.maroon} /> : null}
      </View>

      {statusLoading && !status ? (
        <AppCard variant="panel" style={styles.section}>
          <ActivityIndicator color={colors.maroon} />
        </AppCard>
      ) : statusError ? (
        <AppCard variant="outline" style={styles.section}>
          <AppText style={styles.errorText}>{statusError}</AppText>
          <AppButton
            label="Try Again"
            variant="outline"
            style={styles.retryButton}
            onPress={loadStatus}
          />
        </AppCard>
      ) : status ? (
        <AppCard variant="panel" style={styles.section}>
          <View style={styles.statusRow}>
            <AppText variant="label">ACTIVE DELIVERIES</AppText>
            <AppText variant="subtitle">{status.activeDeliveries}</AppText>
          </View>
          {status.accountActive !== null ? (
            <AppText variant="body">
              Account status: {status.accountActive ? 'Active' : 'Inactive'}
            </AppText>
          ) : null}
        </AppCard>
      ) : null}

      <AppButton
        label="Sign Out"
        variant="outline"
        size="lg"
        fullWidth
        disabled={!status}
        loading={statusLoading}
        style={styles.signOutButton}
        onPress={handleSignOutPress}
      />

      <ConfirmModal
        visible={modalState === 'blocked'}
        title="Complete deliveries first"
        message={blockedMessage}
        primaryLabel="Go to Jobs"
        onPrimary={() => {
          setModalState('none');
          router.push('/courier');
        }}
        secondaryLabel="Cancel"
        onSecondary={() => setModalState('none')}
      />

      <ConfirmModal
        visible={modalState === 'confirm'}
        title="Sign out?"
        message="You'll need to sign back in to view your jobs."
        primaryLabel="Sign Out"
        primaryLoading={signingOut}
        onPrimary={handleConfirmSignOut}
        secondaryLabel="Cancel"
        onSecondary={signingOut ? undefined : () => setModalState('none')}
        error={signOutError}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  section: {
    marginBottom: spacing.lg,
    gap: spacing.xs,
  },
  statusHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
  retryButton: {
    marginTop: spacing.sm,
  },
  signOutButton: {
    marginTop: spacing.md,
  },
});
