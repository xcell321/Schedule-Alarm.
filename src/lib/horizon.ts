import { ALARM_HORIZON_DAYS, HORIZON_WARNING_DAYS, MS_PER_MINUTE } from './constants';

/** Milliseconds in one day, from the shared minute constant (S30). */
const MS_PER_DAY = 24 * 60 * MS_PER_MINUTE;

/**
 * R8 W5: true when the last successful re-plan is within
 * `HORIZON_WARNING_DAYS` of its `ALARM_HORIZON_DAYS` horizon running
 * out (or already past it). Null or unparseable timestamps never warn.
 * No status/scheduled filtering here — the caller passes only the
 * timestamp of a successful re-plan.
 */
export function isHorizonExpiring(reconciledAt: string | null, now: Date = new Date()): boolean {
  if (reconciledAt === null) return false;
  const reconciledMs = new Date(reconciledAt).getTime();
  if (Number.isNaN(reconciledMs)) return false;
  const expiry = reconciledMs + ALARM_HORIZON_DAYS * MS_PER_DAY;
  return expiry - now.getTime() <= HORIZON_WARNING_DAYS * MS_PER_DAY;
}
