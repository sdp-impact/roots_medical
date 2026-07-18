import { StyleSheet, View } from 'react-native';

import {
  deliveryStatusLabel,
  deliveryStatusTone,
  deliveryUrgencyLabel,
  deliveryUrgencyTone,
  slaStatusLabel,
  slaStatusTone,
} from '@/lib/deliveryDisplay';
import { spacing } from '@/theme';
import { Delivery, SlaStatus } from '@/types/db';
import { AppCard } from './AppCard';
import { AppText } from './AppText';
import { Pill } from './Pill';

interface DeliverySummaryRowProps {
  delivery: Delivery;
  onPress?: () => void;
  facilityName?: string;
  courierName?: string;
  // Phase 8. Omitted for terminal deliveries (delivered/cancelled), which
  // have no ongoing SLA to monitor — see admin_get_sla_overview().
  slaStatus?: SlaStatus;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function DeliverySummaryRow({ delivery, onPress, facilityName, courierName, slaStatus }: DeliverySummaryRowProps) {
  return (
    <AppCard variant="panel" onPress={onPress}>
      <View style={styles.topRow}>
        <View style={styles.badgeGroup}>
          <Pill
            label={deliveryUrgencyLabel[delivery.urgency]}
            tone={deliveryUrgencyTone[delivery.urgency]}
            outlined={delivery.urgency === 'stat'}
          />
          {slaStatus ? <Pill label={slaStatusLabel[slaStatus]} tone={slaStatusTone[slaStatus]} /> : null}
        </View>
        <Pill label={deliveryStatusLabel[delivery.status]} tone={deliveryStatusTone[delivery.status]} />
      </View>
      <AppText variant="subtitle">
        {delivery.pickup_name} → {delivery.dropoff_name}
      </AppText>
      {facilityName ? <AppText variant="caption">{facilityName}</AppText> : null}
      {courierName ? <AppText variant="caption">Courier: {courierName}</AppText> : null}
      <AppText variant="caption">Requested {formatDate(delivery.created_at)}</AppText>
    </AppCard>
  );
}

const styles = StyleSheet.create({
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  badgeGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
});
