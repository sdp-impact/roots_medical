import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { router } from 'expo-router';

import { AppButton, AppCard, AppScreen, AppText, ScreenHeader } from '@/components';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/lib/supabase';
import { deliveryItemTypeLabel, deliveryUrgencyLabel } from '@/lib/deliveryDisplay';
import { colors, radius, spacing } from '@/theme';
import { DeliveryItemType, DeliveryUrgency } from '@/types/db';

const itemTypes: DeliveryItemType[] = [
  'lab_specimen',
  'prescription',
  'medical_supply',
  'documents',
  'other',
];

const urgencyLevels: DeliveryUrgency[] = ['standard', 'priority', 'stat'];

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, selected && styles.chipSelected]}>
      <AppText style={[styles.chipLabel, selected && styles.chipLabelSelected]}>{label}</AppText>
    </Pressable>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  multiline?: boolean;
  keyboardType?: 'default' | 'phone-pad';
}

function Field({ label, value, onChangeText, placeholder, multiline, keyboardType }: FieldProps) {
  return (
    <View style={styles.field}>
      <AppText variant="label">{label}</AppText>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        style={[styles.input, multiline && styles.textArea]}
        multiline={multiline}
        numberOfLines={multiline ? 4 : undefined}
        keyboardType={keyboardType ?? 'default'}
      />
    </View>
  );
}

export default function NewDeliveryScreen() {
  const { profile } = useAuth();

  const [itemType, setItemType] = useState<DeliveryItemType>('lab_specimen');
  const [urgency, setUrgency] = useState<DeliveryUrgency>('standard');
  const [itemDescription, setItemDescription] = useState('');
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [requestedPickupAt, setRequestedPickupAt] = useState('');

  const [pickupName, setPickupName] = useState('');
  const [pickupAddress, setPickupAddress] = useState('');
  const [pickupCity, setPickupCity] = useState('');
  const [pickupState, setPickupState] = useState('');
  const [pickupZip, setPickupZip] = useState('');
  const [pickupContactName, setPickupContactName] = useState('');
  const [pickupContactPhone, setPickupContactPhone] = useState('');

  const [dropoffName, setDropoffName] = useState('');
  const [dropoffAddress, setDropoffAddress] = useState('');
  const [dropoffCity, setDropoffCity] = useState('');
  const [dropoffState, setDropoffState] = useState('');
  const [dropoffZip, setDropoffZip] = useState('');
  const [dropoffContactName, setDropoffContactName] = useState('');
  const [dropoffContactPhone, setDropoffContactPhone] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requiredFields: [string, string][] = [
    [pickupName, 'Pickup location name'],
    [pickupAddress, 'Pickup address'],
    [pickupCity, 'Pickup city'],
    [pickupState, 'Pickup state'],
    [pickupZip, 'Pickup ZIP'],
    [pickupContactName, 'Pickup contact name'],
    [pickupContactPhone, 'Pickup contact phone'],
    [dropoffName, 'Drop-off location name'],
    [dropoffAddress, 'Drop-off address'],
    [dropoffCity, 'Drop-off city'],
    [dropoffState, 'Drop-off state'],
    [dropoffZip, 'Drop-off ZIP'],
    [dropoffContactName, 'Drop-off contact name'],
    [dropoffContactPhone, 'Drop-off contact phone'],
  ];

  const handleSubmit = async () => {
    if (!profile?.facility_id) {
      setError('Your account is not linked to a facility yet. Contact an administrator.');
      return;
    }

    const missing = requiredFields.find(([value]) => !value.trim());
    if (missing) {
      setError(`${missing[1]} is required.`);
      return;
    }

    let requestedPickupIso: string | null = null;
    if (requestedPickupAt.trim()) {
      const parsed = new Date(requestedPickupAt.trim());
      if (Number.isNaN(parsed.getTime())) {
        setError('Requested pickup time must be a valid date (e.g. 2026-07-15T14:00).');
        return;
      }
      requestedPickupIso = parsed.toISOString();
    }

    setError(null);
    setSubmitting(true);

    const { data: delivery, error: insertError } = await supabase
      .from('deliveries')
      .insert({
        facility_id: profile.facility_id,
        requested_by: profile.id,
        pickup_name: pickupName.trim(),
        pickup_address: pickupAddress.trim(),
        pickup_city: pickupCity.trim(),
        pickup_state: pickupState.trim(),
        pickup_zip: pickupZip.trim(),
        pickup_contact_name: pickupContactName.trim(),
        pickup_contact_phone: pickupContactPhone.trim(),
        dropoff_name: dropoffName.trim(),
        dropoff_address: dropoffAddress.trim(),
        dropoff_city: dropoffCity.trim(),
        dropoff_state: dropoffState.trim(),
        dropoff_zip: dropoffZip.trim(),
        dropoff_contact_name: dropoffContactName.trim(),
        dropoff_contact_phone: dropoffContactPhone.trim(),
        item_type: itemType,
        item_description: itemDescription.trim() || null,
        urgency,
        special_instructions: specialInstructions.trim() || null,
        requested_pickup_at: requestedPickupIso,
      })
      .select()
      .single();

    if (insertError || !delivery) {
      setSubmitting(false);
      setError(insertError?.message ?? 'Could not create the delivery request.');
      return;
    }

    const { error: eventError } = await supabase.from('delivery_events').insert({
      delivery_id: delivery.id,
      actor_profile_id: profile.id,
      event_type: 'delivery_requested',
      status: 'requested',
    });

    setSubmitting(false);

    if (eventError) {
      // The delivery was created; surface the event log failure but still proceed.
      console.warn('Failed to record delivery_requested event:', eventError.message);
    }

    router.replace(`/facility/delivery/${delivery.id}`);
  };

  return (
    <AppScreen>
      <ScreenHeader
        eyebrow="Facility Portal"
        title="Request Courier"
        subtitle="Enter delivery details for pickup and drop-off."
        showBack
      />

      {error ? (
        <AppCard variant="outline" style={styles.errorCard}>
          <AppText style={styles.errorText}>{error}</AppText>
        </AppCard>
      ) : null}

      <View style={styles.section}>
        <AppText variant="label">ITEM TYPE</AppText>
        <View style={styles.chipWrap}>
          {itemTypes.map((type) => (
            <Chip
              key={type}
              label={deliveryItemTypeLabel[type]}
              selected={itemType === type}
              onPress={() => setItemType(type)}
            />
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <AppText variant="label">URGENCY</AppText>
        <View style={styles.chipWrap}>
          {urgencyLevels.map((level) => (
            <Chip
              key={level}
              label={deliveryUrgencyLabel[level]}
              selected={urgency === level}
              onPress={() => setUrgency(level)}
            />
          ))}
        </View>
      </View>

      <Field label="ITEM DESCRIPTION" value={itemDescription} onChangeText={setItemDescription} placeholder="Optional" />

      <AppText variant="title" style={styles.groupTitle}>Pickup</AppText>
      <Field label="LOCATION NAME" value={pickupName} onChangeText={setPickupName} placeholder="Facility name" />
      <Field label="ADDRESS" value={pickupAddress} onChangeText={setPickupAddress} placeholder="Street address" />
      <View style={styles.row}>
        <View style={styles.rowItem}>
          <Field label="CITY" value={pickupCity} onChangeText={setPickupCity} />
        </View>
        <View style={styles.rowItemSmall}>
          <Field label="STATE" value={pickupState} onChangeText={setPickupState} placeholder="GA" />
        </View>
        <View style={styles.rowItemSmall}>
          <Field label="ZIP" value={pickupZip} onChangeText={setPickupZip} keyboardType="phone-pad" />
        </View>
      </View>
      <Field label="CONTACT NAME" value={pickupContactName} onChangeText={setPickupContactName} />
      <Field label="CONTACT PHONE" value={pickupContactPhone} onChangeText={setPickupContactPhone} keyboardType="phone-pad" />

      <AppText variant="title" style={styles.groupTitle}>Drop-off</AppText>
      <Field label="LOCATION NAME" value={dropoffName} onChangeText={setDropoffName} placeholder="Recipient or facility name" />
      <Field label="ADDRESS" value={dropoffAddress} onChangeText={setDropoffAddress} placeholder="Street address" />
      <View style={styles.row}>
        <View style={styles.rowItem}>
          <Field label="CITY" value={dropoffCity} onChangeText={setDropoffCity} />
        </View>
        <View style={styles.rowItemSmall}>
          <Field label="STATE" value={dropoffState} onChangeText={setDropoffState} placeholder="GA" />
        </View>
        <View style={styles.rowItemSmall}>
          <Field label="ZIP" value={dropoffZip} onChangeText={setDropoffZip} keyboardType="phone-pad" />
        </View>
      </View>
      <Field label="CONTACT NAME" value={dropoffContactName} onChangeText={setDropoffContactName} />
      <Field label="CONTACT PHONE" value={dropoffContactPhone} onChangeText={setDropoffContactPhone} keyboardType="phone-pad" />

      <Field
        label="REQUESTED PICKUP TIME"
        value={requestedPickupAt}
        onChangeText={setRequestedPickupAt}
        placeholder="Optional, e.g. 2026-07-15T14:00"
      />
      <Field
        label="SPECIAL INSTRUCTIONS"
        value={specialInstructions}
        onChangeText={setSpecialInstructions}
        placeholder="Optional notes for the courier"
        multiline
      />

      <AppButton
        label="Submit Request"
        size="lg"
        fullWidth
        loading={submitting}
        style={styles.submit}
        onPress={handleSubmit}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.sm,
    marginBottom: spacing.xl,
  },
  groupTitle: {
    marginTop: spacing.md,
    marginBottom: spacing.sm,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  chip: {
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    backgroundColor: colors.panel,
  },
  chipSelected: {
    backgroundColor: colors.maroonSoft,
    borderColor: colors.maroon,
  },
  chipLabel: {
    fontSize: 13,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  chipLabelSelected: {
    color: colors.textPrimary,
  },
  field: {
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  input: {
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    color: colors.textPrimary,
    fontSize: 15,
  },
  textArea: {
    minHeight: 96,
    textAlignVertical: 'top',
  },
  row: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  rowItem: {
    flex: 2,
  },
  rowItemSmall: {
    flex: 1,
  },
  errorCard: {
    borderColor: colors.danger,
    marginBottom: spacing.lg,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
  submit: {
    marginTop: spacing.md,
    marginBottom: spacing.xl,
  },
});
