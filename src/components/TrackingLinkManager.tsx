import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import * as Linking from 'expo-linking';
import * as Clipboard from 'expo-clipboard';

import { colors, spacing } from '@/theme';
import {
  CreateTrackingLinkErrorCode,
  RegenerateTrackingLinkErrorCode,
  RevokeTrackingLinkErrorCode,
  TrackingLinkStatus,
  createTrackingLink,
  fetchTrackingLinkStatus,
  regenerateTrackingLink,
  revokeTrackingLink,
} from '@/lib/trackingLinkQueries';
import { AppButton } from './AppButton';
import { AppCard } from './AppCard';
import { AppText } from './AppText';
import { ConfirmModal } from './ConfirmModal';
import { Pill } from './Pill';

interface TrackingLinkManagerProps {
  deliveryId: string;
}

function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function isLinkActive(status: TrackingLinkStatus): boolean {
  return !status.revoked && new Date(status.expiresAt).getTime() > Date.now();
}

function createErrorMessage(code: CreateTrackingLinkErrorCode | null): string {
  switch (code) {
    case 'NOT_AUTHORIZED':
      return "You don't have permission to create a tracking link for this delivery.";
    case 'DELIVERY_NOT_FOUND':
      return 'This delivery is no longer available.';
    case 'ACTIVE_LINK_EXISTS':
      return 'An active tracking link already exists. Revoke it or generate a replacement instead.';
    default:
      return "We couldn't create a tracking link. Please try again.";
  }
}

function revokeErrorMessage(code: RevokeTrackingLinkErrorCode | null): string {
  switch (code) {
    case 'NOT_AUTHORIZED':
      return "You don't have permission to revoke this link.";
    case 'DELIVERY_NOT_FOUND':
      return 'This delivery is no longer available.';
    case 'NO_ACTIVE_LINK':
      return 'There is no active link to revoke.';
    default:
      return "We couldn't revoke this link. Please try again.";
  }
}

function regenerateErrorMessage(code: RegenerateTrackingLinkErrorCode | null): string {
  switch (code) {
    case 'NOT_AUTHORIZED':
      return "You don't have permission to generate a new link for this delivery.";
    case 'DELIVERY_NOT_FOUND':
      return 'This delivery is no longer available.';
    default:
      return "We couldn't generate a new link. Please try again.";
  }
}

// Admin/facility-only tracking-link management, shown on the delivery
// detail screen for both roles. Every mutation (create/revoke/regenerate)
// goes through a server-authoritative RPC — see src/lib/trackingLinkQueries.ts
// and the SQL comments on each RPC in supabase/schema.sql. The raw token is
// only ever available in this component's local state, immediately after a
// successful create/regenerate call — it is never re-fetched, logged, or
// persisted beyond that, matching "do not log raw tokens" (Phase 7 privacy
// requirement).
export function TrackingLinkManager({ deliveryId }: TrackingLinkManagerProps) {
  const [status, setStatus] = useState<TrackingLinkStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [issuedUrl, setIssuedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [revokeConfirmVisible, setRevokeConfirmVisible] = useState(false);
  const [regenerateConfirmVisible, setRegenerateConfirmVisible] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const result = await fetchTrackingLinkStatus(deliveryId);
    setLoading(false);
    if (result.error) {
      console.warn('Failed to load tracking link status:', result.error);
      return;
    }
    setStatus(result.link);
  }, [deliveryId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async () => {
    setCreating(true);
    setActionError(null);
    const result = await createTrackingLink(deliveryId);
    setCreating(false);

    if (result.errorCode || !result.token) {
      console.warn('Failed to create tracking link:', result.errorCode ?? result.error);
      setActionError(createErrorMessage(result.errorCode));
      return;
    }

    setIssuedUrl(Linking.createURL(`track/${result.token}`));
    setCopied(false);
    await load();
  };

  const handleRevoke = async () => {
    setRevoking(true);
    setActionError(null);
    const result = await revokeTrackingLink(deliveryId);
    setRevoking(false);

    if (!result.success) {
      console.warn('Failed to revoke tracking link:', result.errorCode ?? result.error);
      setActionError(revokeErrorMessage(result.errorCode));
      return;
    }

    setRevokeConfirmVisible(false);
    setIssuedUrl(null);
    await load();
  };

  const handleRegenerate = async () => {
    setRegenerating(true);
    setActionError(null);
    const result = await regenerateTrackingLink(deliveryId);
    setRegenerating(false);

    if (result.errorCode || !result.token) {
      console.warn('Failed to regenerate tracking link:', result.errorCode ?? result.error);
      setActionError(regenerateErrorMessage(result.errorCode));
      return;
    }

    setRegenerateConfirmVisible(false);
    setIssuedUrl(Linking.createURL(`track/${result.token}`));
    setCopied(false);
    await load();
  };

  const handleCopy = async () => {
    if (!issuedUrl) return;
    await Clipboard.setStringAsync(issuedUrl);
    setCopied(true);
  };

  if (loading) {
    return (
      <AppCard variant="panel" style={styles.card}>
        <AppText variant="label">CUSTOMER TRACKING LINK</AppText>
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      </AppCard>
    );
  }

  const active = status ? isLinkActive(status) : false;
  const statusPill = !status ? null : status.revoked ? (
    <Pill label="Revoked" tone="muted" />
  ) : active ? (
    <Pill label="Active" tone="success" />
  ) : (
    <Pill label="Expired" tone="warning" />
  );

  return (
    <AppCard variant="panel" style={styles.card}>
      <View style={styles.headerRow}>
        <AppText variant="label">CUSTOMER TRACKING LINK</AppText>
        {statusPill}
      </View>

      {actionError ? <AppText style={styles.errorText}>{actionError}</AppText> : null}

      {issuedUrl ? (
        <View style={styles.issuedBlock}>
          <AppText variant="bodyMuted">
            Share this link with the recipient. For security, it will not be shown again after you leave this
            screen.
          </AppText>
          <AppText variant="body" style={styles.tokenText} selectable>
            {issuedUrl}
          </AppText>
          <AppButton label={copied ? 'Copied' : 'Copy Link'} variant="outline" onPress={handleCopy} />
        </View>
      ) : null}

      {!status ? (
        <AppButton label="Create Tracking Link" loading={creating} onPress={handleCreate} />
      ) : active ? (
        <View style={styles.actionsRow}>
          <AppButton
            label="Revoke"
            variant="outline"
            style={styles.actionButton}
            onPress={() => {
              setActionError(null);
              setRevokeConfirmVisible(true);
            }}
          />
          <AppButton
            label="Generate Replacement"
            variant="outline"
            style={styles.actionButton}
            onPress={() => {
              setActionError(null);
              setRegenerateConfirmVisible(true);
            }}
          />
        </View>
      ) : (
        <AppButton label="Create Tracking Link" loading={creating} onPress={handleCreate} />
      )}

      {status ? (
        <View style={styles.metaBlock}>
          <AppText variant="caption">Created {formatDateTime(status.createdAt)}</AppText>
          {status.revoked && status.revokedAt ? (
            <AppText variant="caption">Revoked {formatDateTime(status.revokedAt)}</AppText>
          ) : (
            <AppText variant="caption">Expires {formatDateTime(status.expiresAt)}</AppText>
          )}
          {status.lastAccessedAt ? (
            <AppText variant="caption">
              Last viewed {formatDateTime(status.lastAccessedAt)} · {status.accessCount}{' '}
              {status.accessCount === 1 ? 'view' : 'views'}
            </AppText>
          ) : (
            <AppText variant="caption">Not yet viewed</AppText>
          )}
        </View>
      ) : null}

      <ConfirmModal
        visible={revokeConfirmVisible}
        title="Revoke tracking link"
        message="The current link will stop working immediately. The recipient will see a generic unavailable message if they try to use it again."
        primaryLabel="Revoke Link"
        primaryVariant="outline"
        primaryLoading={revoking}
        onPrimary={handleRevoke}
        secondaryLabel="Cancel"
        onSecondary={revoking ? undefined : () => setRevokeConfirmVisible(false)}
        error={actionError}
      />

      <ConfirmModal
        visible={regenerateConfirmVisible}
        title="Generate a replacement link"
        message="The current link will stop working immediately, and a new one will be issued. Share the new link with the recipient."
        primaryLabel="Generate Replacement"
        primaryLoading={regenerating}
        onPrimary={handleRegenerate}
        secondaryLabel="Cancel"
        onSecondary={regenerating ? undefined : () => setRegenerateConfirmVisible(false)}
        error={actionError}
      />
    </AppCard>
  );
}

const styles = StyleSheet.create({
  card: {
    marginBottom: spacing.xl,
    gap: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  loading: {
    marginTop: spacing.sm,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
  issuedBlock: {
    gap: spacing.sm,
    backgroundColor: colors.panelAlt,
    borderRadius: 12,
    padding: spacing.lg,
  },
  tokenText: {
    fontSize: 13,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  actionButton: {
    flex: 1,
  },
  metaBlock: {
    gap: 2,
  },
});
