import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { colors, spacing } from '@/theme';
import { AppText } from './AppText';

interface ProofChecklistProps {
  photoComplete: boolean;
  signatureComplete: boolean;
  confirmationComplete: boolean;
}

function ChecklistRow({ label, complete }: { label: string; complete: boolean }) {
  return (
    <View
      style={styles.row}
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${label}: ${complete ? 'complete' : 'incomplete'}`}
    >
      <Ionicons
        name={complete ? 'checkmark-circle' : 'ellipse-outline'}
        size={20}
        color={complete ? colors.success : colors.textMuted}
        importantForAccessibility="no"
      />
      <AppText variant="body">{label}</AppText>
    </View>
  );
}

export function ProofChecklist({ photoComplete, signatureComplete, confirmationComplete }: ProofChecklistProps) {
  return (
    <View style={styles.list}>
      <ChecklistRow label="Delivery photo" complete={photoComplete} />
      <ChecklistRow label="Recipient signature" complete={signatureComplete} />
      <ChecklistRow label="Courier confirmation" complete={confirmationComplete} />
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
});
