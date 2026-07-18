import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppButton, AppCard, AppScreen, AppText, ScreenHeader } from '@/components';
import { useAuth } from '@/hooks/useAuth';
import { AuditLogFilters, fetchAuditLog } from '@/lib/adminQueries';
import { buildCsv, buildExportMetadataLines, exportCsvFile } from '@/lib/exportUtils';
import { colors, radius, spacing } from '@/theme';
import { AuditLogEntry } from '@/types/db';

// Read-only by design — see "audit_log_select" RLS policy and
// write_audit_log() in supabase/schema.sql. There is deliberately no
// insert/update/delete path exposed to any client, including this screen.
const RESULT_LIMIT = 200;

function formatTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatValue(value: Record<string, unknown> | null): string | null {
  if (!value) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

export default function AdminAuditLogScreen() {
  const { profile } = useAuth();
  const insets = useSafeAreaInsets();
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [actionQuery, setActionQuery] = useState('');
  const [entityTypeQuery, setEntityTypeQuery] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const load = useCallback(async (filters: AuditLogFilters = {}) => {
    setError(null);
    const result = await fetchAuditLog({ ...filters, limit: RESULT_LIMIT });
    setEntries(result.entries);
    setError(result.error);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSearch = () => {
    setLoading(true);
    load({
      actionContains: actionQuery.trim() || undefined,
      entityType: entityTypeQuery.trim() || undefined,
    });
  };

  const handleRefresh = () => {
    setRefreshing(true);
    load({
      actionContains: actionQuery.trim() || undefined,
      entityType: entityTypeQuery.trim() || undefined,
    });
  };

  const appliedFiltersDescription = useMemo(() => {
    const parts: string[] = [];
    if (actionQuery.trim()) parts.push(`Action contains: "${actionQuery.trim()}"`);
    if (entityTypeQuery.trim()) parts.push(`Entity type: "${entityTypeQuery.trim()}"`);
    parts.push(`Most recent ${RESULT_LIMIT} entries`);
    return parts.join(' · ');
  }, [actionQuery, entityTypeQuery]);

  const handleExport = async () => {
    setExporting(true);
    setExportError(null);

    const metadata = buildExportMetadataLines('Audit Log Export', appliedFiltersDescription, profile?.email ?? 'unknown');
    const csv = buildCsv(
      entries,
      [
        { label: 'Timestamp', value: (e: AuditLogEntry) => formatTime(e.occurred_at) },
        { label: 'Actor Role', value: (e: AuditLogEntry) => e.actor_role ?? '' },
        { label: 'Action', value: (e: AuditLogEntry) => e.action },
        { label: 'Entity Type', value: (e: AuditLogEntry) => e.entity_type },
        { label: 'Entity ID', value: (e: AuditLogEntry) => e.entity_id ?? '' },
        { label: 'Old Value', value: (e: AuditLogEntry) => formatValue(e.old_value) ?? '' },
        { label: 'New Value', value: (e: AuditLogEntry) => formatValue(e.new_value) ?? '' },
      ],
      metadata
    );

    const result = await exportCsvFile(`audit-log-${Date.now()}.csv`, csv);

    setExporting(false);
    if (result.error) setExportError(result.error);
  };

  return (
    <AppScreen scroll={false}>
      <ScreenHeader
        eyebrow="Admin / Operations"
        title="Audit Log"
        subtitle={`${entries.length} record${entries.length === 1 ? '' : 's'}`}
        showBack
      />

      <TextInput
        value={actionQuery}
        onChangeText={setActionQuery}
        placeholder="Filter by action (e.g. delivery_cancelled)"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        onSubmitEditing={handleSearch}
        accessibilityLabel="Filter audit log by action"
      />
      <TextInput
        value={entityTypeQuery}
        onChangeText={setEntityTypeQuery}
        placeholder="Filter by entity type (e.g. delivery, courier, profile)"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        onSubmitEditing={handleSearch}
        accessibilityLabel="Filter audit log by entity type"
      />

      <View style={styles.actionRow}>
        <AppButton label="Apply Filters" variant="outline" onPress={handleSearch} />
        <AppButton label="Export CSV" variant="outline" loading={exporting} onPress={handleExport} disabled={entries.length === 0} />
      </View>
      {exportError ? <AppText style={styles.errorText}>{exportError}</AppText> : null}

      {loading ? (
        <ActivityIndicator color={colors.maroon} style={styles.loading} />
      ) : error ? (
        <AppCard variant="outline">
          <AppText style={styles.errorText}>{error}</AppText>
        </AppCard>
      ) : (
        <FlatList
          style={styles.list}
          data={entries}
          keyExtractor={(entry) => entry.id}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + spacing.md }]}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={colors.maroon} />}
          renderItem={({ item: entry }) => (
            <AppCard variant="panel">
              <View style={styles.entryHeaderRow}>
                <AppText variant="subtitle">{entry.action}</AppText>
                <AppText variant="caption">{formatTime(entry.occurred_at)}</AppText>
              </View>
              <AppText variant="caption">
                {entry.entity_type}
                {entry.entity_id ? ` · ${entry.entity_id.slice(0, 8)}` : ''}
                {entry.actor_role ? ` · by ${entry.actor_role}` : ''}
              </AppText>
              {entry.new_value ? (
                <AppText variant="bodyMuted" style={styles.valueText}>
                  {formatValue(entry.new_value)}
                </AppText>
              ) : null}
            </AppCard>
          )}
          ListEmptyComponent={
            <AppCard variant="outline">
              <AppText variant="subtitle">No audit entries found</AppText>
              <AppText variant="bodyMuted">Try a different filter.</AppText>
            </AppCard>
          }
        />
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  input: {
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    color: colors.textPrimary,
    fontSize: 14,
    marginBottom: spacing.sm,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  loading: {
    marginTop: spacing['2xl'],
  },
  list: {
    flex: 1,
  },
  listContent: {
    gap: spacing.md,
  },
  entryHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  valueText: {
    marginTop: spacing.xs,
    fontSize: 12,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
    marginBottom: spacing.sm,
  },
});
