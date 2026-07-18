import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';

import { AppButton, AppCard, AppScreen, AppText, ConfirmModal, Pill, ScreenHeader } from '@/components';
import { useAuth } from '@/hooks/useAuth';
import {
  checkCourierSignOut,
  courierSetAvailability,
  fetchOwnAvailability,
  CourierSignOutStatus,
  SetAvailabilityErrorCode,
} from '@/lib/courierQueries';
import { courierAvailabilityLabel, courierAvailabilityTone } from '@/lib/deliveryDisplay';
import { colors, spacing } from '@/theme';
import { CourierAvailabilityStatus } from '@/types/db';

type ModalState = 'none' | 'blocked' | 'confirm';

const GENERIC_STATUS_ERROR = "We couldn't verify your delivery status. Please try again.";
const GENERIC_SIGN_OUT_ERROR = "We couldn't sign you out. Please try again.";
const GENERIC_AVAILABILITY_ERROR = "We couldn't update your availability. Please try again.";

const ACCOUNT_INACTIVE_MESSAGE = 'Your account is inactive. Contact an administrator to activate it before going Available.';

function availabilityErrorMessage(code: SetAvailabilityErrorCode): string {
  switch (code) {
    case 'NOT_A_COURIER':
      return 'This account is not set up as a courier.';
    case 'ALREADY_BUSY':
      return "You can't switch to Available while you have an active delivery.";
    case 'ACCOUNT_INACTIVE':
      return ACCOUNT_INACTIVE_MESSAGE;
    default:
      return GENERIC_AVAILABILITY_ERROR;
  }
}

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

  const [availability, setAvailability] = useState<CourierAvailabilityStatus | null>(null);
  const [courierActive, setCourierActive] = useState<boolean | null>(null);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityUpdating, setAvailabilityUpdating] = useState(false);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);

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

  const loadAvailability = useCallback(async () => {
    setAvailabilityLoading(true);
    const result = await fetchOwnAvailability();
    if (!isMountedRef.current) return;
    setAvailabilityLoading(false);
    setAvailability(result.status);
    setCourierActive(result.active);
  }, []);

  // Refresh whenever Profile regains focus (e.g. returning from Jobs), and
  // once on initial mount. isFetchingRef/isMountedRef above prevent this
  // from overlapping with itself or updating state after unmount.
  useFocusEffect(
    useCallback(() => {
      loadStatus();
      loadAvailability();
    }, [loadStatus, loadAvailability])
  );

  const handleSetAvailability = async (next: 'available' | 'break') => {
    if (availabilityUpdating) return;
    setAvailabilityUpdating(true);
    setAvailabilityError(null);

    const result = await courierSetAvailability(next);

    setAvailabilityUpdating(false);

    if (result.errorCode) {
      setAvailabilityError(availabilityErrorMessage(result.errorCode));
      return;
    }

    if (result.error) {
      console.warn('Failed to update courier availability:', result.error);
      setAvailabilityError(GENERIC_AVAILABILITY_ERROR);
      return;
    }

    if (result.status) setAvailability(result.status);
  };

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

      {/* Dispatch-facing availability (Phase 8) — separate from
          `status.accountActive` below, which reflects whether the
          courier's account is enabled, not live availability. 'Busy'
          applies automatically while an active delivery is assigned and
          isn't settable here; 'Offline' is admin-only this phase.
          `courierActive === false` (0011) means the account hasn't been
          administratively activated yet — "Set Available" is disabled
          below, server-enforced by courier_set_availability's
          ACCOUNT_INACTIVE rejection regardless of what the UI allows.
          "Go on Break" stays enabled; it doesn't make a courier
          dispatchable. Activation is a Supabase/manual admin action, not
          something this screen can do. */}
      <View style={styles.statusHeaderRow}>
        <AppText variant="title">Availability</AppText>
        {availabilityLoading && availability ? <ActivityIndicator size="small" color={colors.maroon} /> : null}
      </View>

      <AppCard variant="panel" style={styles.section}>
        {availabilityLoading && !availability ? (
          <ActivityIndicator color={colors.maroon} />
        ) : availability ? (
          <>
            <View style={styles.statusRow}>
              <AppText variant="label">CURRENT STATUS</AppText>
              <Pill label={courierAvailabilityLabel[availability]} tone={courierAvailabilityTone[availability]} />
            </View>
            {courierActive === false ? (
              <AppText style={styles.errorText}>Account inactive — {ACCOUNT_INACTIVE_MESSAGE}</AppText>
            ) : null}
            {availabilityError ? <AppText style={styles.errorText}>{availabilityError}</AppText> : null}
            {availability === 'busy' ? (
              <AppText variant="bodyMuted">
                Busy applies automatically while you have an active delivery.
              </AppText>
            ) : availability === 'offline' && courierActive !== false ? (
              <AppText variant="bodyMuted">
                You're offline. Contact dispatch, or set yourself Available below to start receiving jobs.
              </AppText>
            ) : null}
            {availability !== 'busy' ? (
              <View style={styles.availabilityActions}>
                <AppButton
                  label="Set Available"
                  variant={availability === 'available' ? 'secondary' : 'outline'}
                  disabled={availability === 'available' || courierActive === false}
                  loading={availabilityUpdating}
                  onPress={() => handleSetAvailability('available')}
                />
                <AppButton
                  label="Go on Break"
                  variant={availability === 'break' ? 'secondary' : 'outline'}
                  disabled={availability === 'break'}
                  loading={availabilityUpdating}
                  onPress={() => handleSetAvailability('break')}
                />
              </View>
            ) : null}
          </>
        ) : null}
      </AppCard>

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
  availabilityActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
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
