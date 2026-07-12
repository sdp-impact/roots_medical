import { StyleSheet, View } from 'react-native';

import { deliveryStatusLabel, deliveryStatusTone, deliveryUrgencyLabel, deliveryUrgencyTone } from '@/lib/deliveryDisplay';
import { spacing } from '@/theme';
import { Delivery } from '@/types/db';
import { AppCard } from './AppCard';
import { AppText } from './AppText';
import { Pill } from './Pill';

interface DeliverySummaryRowProps {
  delivery: Delivery;
  onPress?: () => void;
  facilityName?: string;
  courierName?: string;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function DeliverySummaryRow({ delivery, onPress, facilityName, courierName }: DeliverySummaryRowProps) {
  return (
    <AppCard variant="panel" onPress={onPress}>
      <View style={styles.topRow}>
        <Pill
          label={deliveryUrgencyLabel[delivery.urgency]}
          tone={deliveryUrgencyTone[delivery.urgency]}
          outlined={delivery.urgency === 'stat'}
        />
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
});
