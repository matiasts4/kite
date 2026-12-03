// Kite Code — Unique Dispatch Request ID Generator
// Generates monotonic UUID-backed request IDs for frontend `dispatch_*` IPC invocations so
// concurrent/sequential calls never collide in Rust's idempotency receipt cache while callers
// performing deliberate retries can still supply an explicit `requestId`.

let dispatchIdSeq = 0;

/**
 * Generates a unique per-invocation `dispatch_*` request ID prefixed by operation name
 * (`run`, `send`, `read`, `kill`).
 */
export function createDispatchRequestId(op: string): string {
  dispatchIdSeq = (dispatchIdSeq + 1) % 1_000_000;
  const suffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${op}-${suffix}-${dispatchIdSeq}`;
}
