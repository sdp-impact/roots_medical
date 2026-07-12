import { StyleSheet, View } from 'react-native';

import { colors, spacing } from '@/theme';
import { AppText } from './AppText';
import { formatDeliveryEventLabel } from '@/lib/deliveryDisplay';
import { DeliveryEvent } from '@/types/db';

interface EventTimelineProps {
  events: DeliveryEvent[];
}

function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function EventTimeline({ events }: EventTimelineProps) {
  if (events.length === 0) {
    return <AppText variant="bodyMuted">No activity recorded yet.</AppText>;
  }

  return (
    <View>
      {events.map((event, index) => {
        const isLast = index === events.length - 1;
        return (
          <View key={event.id} style={styles.row}>
            <View style={styles.markerColumn}>
              <View style={[styles.dot, isLast && styles.dotActive]} />
              {!isLast ? <View style={styles.line} /> : null}
            </View>
            <View style={styles.content}>
              <AppText variant="subtitle" style={styles.eventLabel}>
                {formatDeliveryEventLabel(event.event_type)}
              </AppText>
              <AppText variant="caption">{formatDateTime(event.created_at)}</AppText>
              {event.notes ? (
                <AppText variant="bodyMuted" style={styles.note}>
                  {event.notes}
                </AppText>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
  },
  markerColumn: {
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
  content: {
    flex: 1,
    paddingBottom: spacing.lg,
    marginLeft: spacing.sm,
  },
  eventLabel: {
    fontSize: 14,
  },
  note: {
    marginTop: spacing.xs,
  },
});
