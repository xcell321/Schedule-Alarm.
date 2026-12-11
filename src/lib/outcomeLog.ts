// Last scheduling outcome + minimal failure log (R5-E2/S10, S39).
//
// The last `ScheduleOutcome` is persisted beside the events store, so
// a dismissed 'failed' leaves a record the next launch can show —
// before today the outcome lived only in App state and died with the
// session. Scheduling failures are also appended to a small in-memory
// ring (capped; `console` only in dev). No network, no new dependency.
// Nothing here ever throws: persistence is best-effort and reports a
// boolean, so a storage failure can never break scheduling itself.

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ScheduleOutcome } from './notifications';

export const OUTCOME_KEY = '@schedule-alarm/last-outcome/v1';

/** A `ScheduleOutcome` with the wall-clock time it was recorded. */
export interface PersistedOutcome extends ScheduleOutcome {
  at: string;
}

/** Pure parse of a stored outcome: returns the record when its shape
 * matches, or null for missing / corrupt / wrong-shaped payloads. */
export function parseLastOutcome(raw: string | null): PersistedOutcome | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (
    record.status !== 'ok' &&
    record.status !== 'denied' &&
    record.status !== 'failed'
  ) {
    return null;
  }
  if (typeof record.scheduled !== 'number' || typeof record.skippedPast !== 'number') return null;
  if (typeof record.at !== 'string' || record.at === '') return null;
  return parsed as PersistedOutcome;
}

/** Persists the last outcome with a timestamp. Never throws — false
 * when the write failed. */
export async function saveLastOutcome(outcome: ScheduleOutcome): Promise<boolean> {
  const record: PersistedOutcome = { ...outcome, at: new Date().toISOString() };
  try {
    await AsyncStorage.setItem(OUTCOME_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/** Reads the persisted last outcome, or null when nothing was stored
 * or the stored payload is corrupt. Never throws. */
export async function loadLastOutcome(): Promise<PersistedOutcome | null> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(OUTCOME_KEY);
  } catch {
    return null;
  }
  return parseLastOutcome(raw);
}

/** One recorded scheduling failure: when it happened and why. */
export interface FailureRecord {
  at: string;
  reason: string;
}

/** Maximum failure-log entries kept in memory (ring: oldest drops). */
export const MAX_FAILURE_LOG_ENTRIES = 20;

const failureLog: FailureRecord[] = [];

/** Names the cause of a failed outcome from its flags, so the log
 * says why instead of only that something failed. */
export function failureReasonFor(outcome: ScheduleOutcome): string {
  if (outcome.readBackFailed) return 'OS read-back failed';
  if (outcome.mapWriteFailed) return 'id-map write failed';
  if (outcome.permissionTransient) return 'permission check failed (transient)';
  if (outcome.channelFailed) return 'alarm channel setup failed';
  if ((outcome.pastEvents ?? 0) > 0 && outcome.scheduled === 0) {
    return 'all alarms already past';
  }
  return 'scheduling failed';
}

/** Appends a failure to the in-memory ring (oldest drops past the cap)
 * and, in dev only, to the console. Never throws. */
export function logSchedulingFailure(reason: string): void {
  failureLog.push({ at: new Date().toISOString(), reason });
  if (failureLog.length > MAX_FAILURE_LOG_ENTRIES) {
    failureLog.splice(0, failureLog.length - MAX_FAILURE_LOG_ENTRIES);
  }
  if (process.env.NODE_ENV !== 'production') {
    console.warn(`[scheduling] failed: ${reason}`);
  }
}

/** A copy of the failure log, oldest first. */
export function getFailureLog(): FailureRecord[] {
  return [...failureLog];
}

/** Test seam: empties the in-memory failure log. */
export function clearFailureLog(): void {
  failureLog.length = 0;
}

/**
 * Records one scheduling attempt: persists it as the last outcome,
 * and logs it when it failed. Returns whether the persist succeeded.
 * Never throws.
 */
export async function recordSchedulingOutcome(outcome: ScheduleOutcome): Promise<boolean> {
  if (outcome.status === 'failed') {
    logSchedulingFailure(failureReasonFor(outcome));
  }
  return saveLastOutcome(outcome);
}
