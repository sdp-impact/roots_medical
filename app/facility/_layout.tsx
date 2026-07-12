import { Stack } from 'expo-router';

import { colors } from '@/theme';

export default function FacilityLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen name="new-delivery" />
      <Stack.Screen name="deliveries" />
      <Stack.Screen name="delivery/[id]" />
    </Stack>
  );
}
