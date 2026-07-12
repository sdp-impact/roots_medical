// Appends the raw technical reason in parentheses so it's visible directly
// on-screen (not just in a console that may not be reachable, e.g. testing
// on a physical device via Expo Go without an attached terminal). Safe to
// keep in production — these are all client-side/network/RPC error
// strings, never secrets.
export function withDetail(message: string, reason: unknown): string {
  const detail =
    reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : JSON.stringify(reason);
  return `${message} (${detail})`;
}
