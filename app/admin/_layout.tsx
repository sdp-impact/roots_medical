import { Stack } from 'expo-router';

import { colors } from '@/theme';

export default function AdminLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen name="deliveries" />
      <Stack.Screen name="couriers" />
      <Stack.Screen name="audit-log" />
      <Stack.Screen name="delivery/[id]" />
    </Stack>
  );
}
