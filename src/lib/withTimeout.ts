// Bounded wait for a promise that may never settle (R7-W14): the
// native notification bridge has no timeout of its own, so a hung
// bridge call would stall the shared write queue until T6's 5 s
// watchdog fires. Racing the call against a timer bounds it instead —
// the timeout, not the watchdog, is what ends the call, and the
// queue entry rejects so the chain can advance.

/**
 * Resolves/rejects with `promise`, unless `ms` elapse first — then
 * rejects with `Error('Timed out after ${ms}ms: ${label}')`. The
 * timer is cleared as soon as the race settles, so a fast promise
 * leaves no timer behind. A late rejection from the wrapped promise
 * (after the timeout already won) is swallowed here, so it never
 * surfaces as an unhandled rejection.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms: ${label}`)), ms);
  });
  // Mark the wrapped promise handled: if it rejects after the timeout
  // already won the race, that late rejection must not surface as an
  // unhandled rejection — the race already reported the timeout.
  promise.catch(() => undefined);
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
