import { useCallback, useRef, useState } from 'react';

import { RealtimeConnectionState } from '@/lib/realtime';

const DEFAULT_SUSTAINED_MS = 10000;

// Debounces realtime connection drops into a "sustained" warning — a
// momentary blip while reconnecting shouldn't flash a banner; only a
// disconnect lasting longer than `sustainedMs` should.
export function useConnectionWarning(sustainedMs = DEFAULT_SUSTAINED_MS) {
  const [showConnectionWarning, setShowConnectionWarning] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleConnectionStateChange = useCallback(
    (state: RealtimeConnectionState) => {
      if (state === 'connected') {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        setShowConnectionWarning(false);
        return;
      }
      if (!timerRef.current) {
        timerRef.current = setTimeout(() => setShowConnectionWarning(true), sustainedMs);
      }
    },
    [sustainedMs]
  );

  return { showConnectionWarning, handleConnectionStateChange };
}
