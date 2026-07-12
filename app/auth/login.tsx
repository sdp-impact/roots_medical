import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { AppButton, AppCard, AppScreen, AppText } from '@/components';
import { useAuth } from '@/hooks/useAuth';
import { colors, radius, spacing } from '@/theme';
import { ProfileRole } from '@/types/db';

const roleTitles: Record<string, string> = {
  facility: 'Facility / Customer Sign In',
  courier: 'Courier Sign In',
  admin: 'Admin / Dispatch Sign In',
};

const roleHome: Record<ProfileRole, string> = {
  facility_user: '/facility',
  courier: '/courier',
  admin: '/admin',
};

export default function LoginScreen() {
  const { role: roleParam } = useLocalSearchParams<{ role?: string }>();
  const title = (roleParam && roleTitles[roleParam]) || 'Sign In';
  const { signIn } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSignIn = async () => {
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }

    setError(null);
    setLoading(true);
    const result = await signIn(email.trim(), password);
    setLoading(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    if (result.role) {
      router.replace(roleHome[result.role] as never);
    }
    // If no role was resolved, the root layout shows an account-setup screen.
  };

  return (
    <AppScreen>
      <View style={styles.backRow}>
        <Ionicons
          name="chevron-back"
          size={20}
          color={colors.textSecondary}
          onPress={() => router.back()}
        />
      </View>

      <View style={styles.header}>
        <AppText variant="eyebrow">Roots Medical Courier</AppText>
        <AppText variant="heading">{title}</AppText>
        <AppText variant="bodyMuted">
          Sign in with the credentials provided by Roots Medical Courier.
        </AppText>
      </View>

      {error ? (
        <AppCard variant="outline" style={styles.errorCard}>
          <AppText style={styles.errorText}>{error}</AppText>
        </AppCard>
      ) : null}

      <View style={styles.form}>
        <View style={styles.field}>
          <AppText variant="label">EMAIL</AppText>
          <TextInput
            value={email}
            onChangeText={setEmail}
            placeholder="you@organization.com"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            editable={!loading}
            style={styles.input}
          />
        </View>

        <View style={styles.field}>
          <AppText variant="label">PASSWORD</AppText>
          <TextInput
            value={password}
            onChangeText={setPassword}
            placeholder="••••••••"
            placeholderTextColor={colors.textMuted}
            secureTextEntry
            editable={!loading}
            style={styles.input}
          />
        </View>

        <AppButton
          label="Sign In"
          fullWidth
          size="lg"
          loading={loading}
          style={styles.submit}
          onPress={handleSignIn}
        />

        <AppText variant="caption" style={styles.footnote}>
          Don&apos;t have an account yet? Test accounts must be created in
          Supabase before you can sign in — see the Phase 2 setup notes for
          how to create one.
        </AppText>
      </View>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  backRow: {
    marginTop: spacing.md,
    marginBottom: spacing.lg,
  },
  header: {
    gap: spacing.sm,
    marginBottom: spacing['2xl'],
  },
  errorCard: {
    borderColor: colors.danger,
    marginBottom: spacing.lg,
  },
  errorText: {
    color: colors.danger,
    fontSize: 14,
  },
  form: {
    gap: spacing.lg,
  },
  field: {
    gap: spacing.sm,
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
  submit: {
    marginTop: spacing.sm,
  },
  footnote: {
    textAlign: 'center',
  },
});
