import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import Head from 'expo-router/head';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppButton, AppCard, AppScreen, AppText, Pill, PillTone } from '@/components';
import {
  CustomerDeliveryTracking,
  CustomerTrackingErrorCode,
  customerStatusLabel,
  fetchDeliveryTracking,
} from '@/lib/customerTrackingQueries';
import { colors, spacing } from '@/theme';
import { DeliveryStatus } from '@/types/db';

// Re-checks the tracking endpoint on a timer while this screen is focused
// and visible, as a stand-in for Postgres Changes realtime. True Postgres
// Changes realtime was deliberately NOT wired here: the anon role has (and
// must keep having) zero SELECT access to `deliveries`/`delivery_events`,
// so a Postgres Changes subscription as anon would silently receive nothing
// — broadening that access was explicitly out of scope (see
// docs/SECURITY_GUIDE.md). Supabase Realtime Broadcast (channel-based, not
// table-RLS-gated) could close this gap in a future phase, but requires
// configuring Realtime Authorization at the project level, which can't be
// safely assumed or verified from a migration alone — see docs/ROADMAP.md.
//
// Phase 7.1: polling is now adaptive, not a fixed setInterval —
//   - a successful load resets the delay back to POLL_INTERVAL_MS;
//   - a 429 (rate limited) schedules the next attempt at exactly the
//     server's Retry-After value, never sooner;
//   - a terminal outcome (invalid/revoked/expired token) stops polling
//     entirely — there is nothing to gain by re-checking a dead link;
//   - a genuinely unexpected failure (network/server error) backs off
//     exponentially, capped at MAX_BACKOFF_MS, so a transient outage can't
//     turn into a request storm the moment it resolves;
//   - polling pauses while the screen is unfocused (native) or the browser
//     tab is hidden (web), and resumes with an immediate check when it
//     becomes active again.
const POLL_INTERVAL_MS = 20000;
const MAX_BACKOFF_MS = 5 * 60 * 1000;

const GENERIC_LOAD_ERROR = "We couldn't load this delivery right now. Please try again.";

function trackingErrorCopy(code: CustomerTrackingErrorCode, retryAfterSeconds: number | null): string {
  switch (code) {
    case 'INVALID_TOKEN':
      return 'This tracking link is invalid or no longer available.';
    case 'REVOKED':
      return 'This tracking link has been revoked and is no longer available.';
    case 'EXPIRED':
      return 'This tracking link has expired. Please contact the sender for an updated link.';
    case 'RATE_LIMITED': {
      const minutes = retryAfterSeconds ? Math.max(1, Math.ceil(retryAfterSeconds / 60)) : null;
      return minutes
        ? `Too many tracking attempts were made. Please wait about ${minutes} minute${minutes === 1 ? '' : 's'} and try again.`
        : 'Too many tracking attempts were made. Please wait a few minutes and try again.';
    }
    default:
      return 'This tracking link is invalid or no longer available.';
  }
}

function statusTone(status: DeliveryStatus): PillTone {
  switch (status) {
    case 'delivered':
      return 'success';
    case 'cancelled':
      return 'muted';
    case 'exception':
      return 'danger';
    case 'requested':
      return 'info';
    default:
      return 'warning';
  }
}

function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function CustomerTrackingScreen() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const insets = useSafeAreaInsets();

  const [tracking, setTracking] = useState<CustomerDeliveryTracking | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorCode, setErrorCode] = useState<CustomerTrackingErrorCode | null>(null);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null);
  const [genericError, setGenericError] = useState<string | null>(null);

  const isFetchingRef = useRef(false);
  const hasLoadedOnceRef = useRef(false);
  const isMountedRef = useRef(true);
  // True only while the screen is both focused (native) and the browser tab
  // is visible (web) — a scheduled poll is only armed while this is true.
  const isActiveRef = useRef(true);
  const timeoutIdRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backoffMsRef = useRef(POLL_INTERVAL_MS);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const clearScheduled = useCallback(() => {
    if (timeoutIdRef.current) {
      clearTimeout(timeoutIdRef.current);
      timeoutIdRef.current = null;
    }
  }, []);

  const load = useCallback(async () => {
    if (!token || isFetchingRef.current) return;
    isFetchingRef.current = true;

    if (hasLoadedOnceRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setGenericError(null);

    const result = await fetchDeliveryTracking(token);

    isFetchingRef.current = false;
    if (!isMountedRef.current) return;

    setLoading(false);
    setRefreshing(false);
    hasLoadedOnceRef.current = true;

    // Decide the next poll delay from this outcome — null means "stop
    // polling entirely" (a terminal, permanently-unusable link).
    let nextDelayMs: number | null;

    if (result.errorCode === 'RATE_LIMITED') {
      setErrorCode('RATE_LIMITED');
      setRetryAfterSeconds(result.retryAfterSeconds);
      setTracking(null);
      nextDelayMs = (result.retryAfterSeconds ?? 60) * 1000;
    } else if (result.errorCode) {
      // INVALID_TOKEN / REVOKED / EXPIRED — terminal.
      setErrorCode(result.errorCode);
      setRetryAfterSeconds(null);
      setTracking(null);
      nextDelayMs = null;
    } else if (result.error || !result.tracking) {
      // Never shown verbatim — result.error is a raw network/HTTP message,
      // logged for our own diagnosis only, never displayed.
      if (result.error) console.warn('Failed to load delivery tracking:', result.error);
      setErrorCode(null);
      setRetryAfterSeconds(null);
      setGenericError(GENERIC_LOAD_ERROR);
      backoffMsRef.current = Math.min(backoffMsRef.current * 2, MAX_BACKOFF_MS);
      nextDelayMs = backoffMsRef.current;
    } else {
      setErrorCode(null);
      setRetryAfterSeconds(null);
      setGenericError(null);
      setTracking(result.tracking);
      backoffMsRef.current = POLL_INTERVAL_MS;
      nextDelayMs = POLL_INTERVAL_MS;

      if (result.tracking.status === 'delivered' || result.tracking.status === 'cancelled') {
        AccessibilityInfo.announceForAccessibility?.(
          `Delivery status updated: ${customerStatusLabel(result.tracking.status)}`
        );
      }
    }

    clearScheduled();
    if (nextDelayMs !== null && isActiveRef.current && isMountedRef.current) {
      timeoutIdRef.current = setTimeout(() => {
        load();
      }, nextDelayMs);
    }
  }, [token, clearScheduled]);

  // A manual pull-to-refresh always resets backoff and checks immediately,
  // regardless of whatever is currently scheduled.
  const handleManualRefresh = useCallback(() => {
    backoffMsRef.current = POLL_INTERVAL_MS;
    clearScheduled();
    load();
  }, [clearScheduled, load]);

  useFocusEffect(
    useCallback(() => {
      isActiveRef.current = true;
      load();
      return () => {
        isActiveRef.current = false;
        clearScheduled();
      };
    }, [load, clearScheduled])
  );

  // Web only: pause/resume based on browser tab visibility, independent of
  // Expo Router's native "focus" concept — a backgrounded browser tab
  // should stop polling even though the screen never technically loses
  // focus in React Navigation's sense. No-ops on native (no `document`).
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        isActiveRef.current = false;
        clearScheduled();
      } else {
        isActiveRef.current = true;
        load();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [load, clearScheduled]);

  const showInvalidState = errorCode !== null;
  const showGenericError = genericError !== null && !tracking;

  return (
    <AppScreen scroll={false}>
      <Head>
        <title>Track Your Delivery — Roots Medical Courier</title>
        <meta name="robots" content="noindex, nofollow, noarchive" />
        <meta name="referrer" content="no-referrer" />
      </Head>

      <View style={styles.header}>
        <AppText variant="eyebrow">ROOTS MEDICAL COURIER</AppText>
        <AppText variant="heading">Track Your Delivery</AppText>
      </View>

      {loading && !tracking ? (
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      ) : showInvalidState ? (
        <AppCard variant="outline" style={styles.messageCard}>
          <AppText style={styles.errorText}>{trackingErrorCopy(errorCode!, retryAfterSeconds)}</AppText>
        </AppCard>
      ) : showGenericError ? (
        <AppCard variant="outline" style={styles.messageCard}>
          <AppText style={styles.errorText}>{genericError}</AppText>
          <AppButton label="Try Again" variant="outline" style={styles.retryButton} onPress={handleManualRefresh} />
        </AppCard>
      ) : tracking ? (
        <ScrollView
          style={styles.scroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + spacing.md }]}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={handleManualRefresh} tintColor={colors.maroon} />
          }
        >
          <AppCard variant="panel" style={styles.section}>
            <View style={styles.statusRow}>
              <View>
                <AppText variant="caption">DELIVERY {tracking.deliveryReference}</AppText>
                <AppText variant="title" style={styles.statusLabel}>
                  {customerStatusLabel(tracking.status)}
                </AppText>
              </View>
              <Pill label={customerStatusLabel(tracking.status)} tone={statusTone(tracking.status)} />
            </View>

            {tracking.status === 'delivered' && tracking.deliveredAt ? (
              <AppText variant="bodyMuted">Delivered {formatDateTime(tracking.deliveredAt)}</AppText>
            ) : tracking.scheduledAt ? (
              <AppText variant="bodyMuted">Requested pickup {formatDateTime(tracking.scheduledAt)}</AppText>
            ) : null}

            {tracking.courierDisplayName ? (
              <AppText variant="bodyMuted">Courier: {tracking.courierDisplayName}</AppText>
            ) : null}
          </AppCard>

          {tracking.pickupSummary || tracking.dropoffSummary ? (
            <AppCard variant="panel" style={styles.section}>
              <AppText variant="label">ROUTE</AppText>
              {tracking.pickupSummary ? (
                <AppText variant="body">From {tracking.pickupSummary}</AppText>
              ) : null}
              {tracking.dropoffSummary ? (
                <AppText variant="body">To {tracking.dropoffSummary}</AppText>
              ) : null}
            </AppCard>
          ) : null}

          <AppCard variant="panel" style={styles.section}>
            <AppText variant="label">PROGRESS</AppText>
            {tracking.timeline.length === 0 ? (
              <AppText variant="bodyMuted">No activity recorded yet.</AppText>
            ) : (
              <View>
                {tracking.timeline.map((event, index) => {
                  const isLast = index === tracking.timeline.length - 1;
                  return (
                    <View key={`${event.type}-${event.occurredAt}`} style={styles.timelineRow}>
                      <View style={styles.timelineMarkerColumn}>
                        <View style={[styles.dot, isLast && styles.dotActive]} />
                        {!isLast ? <View style={styles.line} /> : null}
                      </View>
                      <View style={styles.timelineContent}>
                        <AppText variant="subtitle" style={styles.timelineLabel}>
                          {event.label}
                        </AppText>
                        <AppText variant="caption">{formatDateTime(event.occurredAt)}</AppText>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </AppCard>

          {tracking.status === 'delivered' ? (
            <AppCard variant="panel" style={styles.section}>
              <AppText variant="label">DELIVERY CONFIRMATION</AppText>
              {tracking.recipientConfirmationName ? (
                <AppText variant="body">Received by {tracking.recipientConfirmationName}</AppText>
              ) : null}
              {tracking.proofAvailable ? (
                <AppText variant="bodyMuted">Proof of delivery was recorded for this delivery.</AppText>
              ) : null}
            </AppCard>
          ) : null}
        </ScrollView>
      ) : null}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    marginBottom: spacing.xl,
    gap: spacing.xs,
  },
  loading: {
    marginTop: spacing['2xl'],
  },
  messageCard: {
    gap: spacing.sm,
  },
  errorText: {
    color: colors.textSecondary,
    fontSize: 15,
    lineHeight: 22,
  },
  retryButton: {
    marginTop: spacing.sm,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    // paddingBottom is set inline above (insets.bottom + spacing.md), not
    // hard-coded here — see useSafeAreaInsets() usage.
  },
  section: {
    marginBottom: spacing.lg,
    gap: spacing.xs,
  },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  statusLabel: {
    marginTop: 2,
  },
  timelineRow: {
    flexDirection: 'row',
  },
  timelineMarkerColumn: {
    alignItems: 'center',
    width: 20,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.textMuted,
    marginTop: 4,
  },
  dotActive: {
    backgroundColor: colors.maroon,
  },
  line: {
    flex: 1,
    width: 1,
    backgroundColor: colors.divider,
    marginVertical: spacing.xs,
  },
  timelineContent: {
    flex: 1,
    paddingBottom: spacing.lg,
    marginLeft: spacing.sm,
  },
  timelineLabel: {
    fontSize: 14,
  },
});
