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

/** Key for the persisted failure-log ring (R7 W20): the in-memory ring
 * alone died with the process, and the single last outcome was
 * overwritten by the next clean reconcile — the ring now survives a
 * restart so the Home history section has something to show. */
export const FAILURE_LOG_KEY = '@schedule-alarm/failure-log/v1';

/** A `ScheduleOutcome` with the wall-clock time it was recorded. */
export interface PersistedOutcome extends ScheduleOutcome {
  at: string;
  /** Wall-clock time of the last `ok` outcome (R9 W6): the only
   * timestamp the horizon fallback reads. Failed / denied outcomes
   * never move it — they only move `at` — so the warning can still
   * fire exactly when scheduling is broken. Absent when no `ok`
   * outcome has ever been recorded (or the stored record predates
   * this field). */
  lastSuccessfulReplanAt?: string;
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
  const result = parsed as PersistedOutcome;
  // R9 W6: the successful-re-plan timestamp is accepted only as a
  // non-empty string — anything else (number, empty, junk) is
  // dropped, never trusted, and never rejects the whole record.
  if (
    typeof record.lastSuccessfulReplanAt === 'string' &&
    record.lastSuccessfulReplanAt !== ''
  ) {
    result.lastSuccessfulReplanAt = record.lastSuccessfulReplanAt;
  } else {
    delete result.lastSuccessfulReplanAt;
  }
  return result;
}

/** Persists the last outcome with a timestamp. Never throws — false
 * when the write failed. */
export async function saveLastOutcome(outcome: ScheduleOutcome): Promise<boolean> {
  return saveOutcomeRecord({ ...outcome, at: new Date().toISOString() });
}

/** Writes one already-stamped outcome record. Never throws — false
 * when the write failed. */
async function saveOutcomeRecord(record: PersistedOutcome): Promise<boolean> {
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
 * Pure parse of a stored failure log (R7 W20): returns the records,
 * oldest first, capped at `MAX_FAILURE_LOG_ENTRIES` (a stored ring
 * longer than the cap keeps its most recent entries — oldest drops,
 * same as the in-memory ring). Missing / corrupt / wrong-shaped
 * payloads — or entries without a string `at` and `reason` — parse
 * to `[]`, never throw.
 */
export function parseFailureLog(raw: string | null): FailureRecord[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const records: FailureRecord[] = [];
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    if (typeof record.at !== 'string' || record.at === '') return [];
    if (typeof record.reason !== 'string') return [];
    records.push({ at: record.at, reason: record.reason });
  }
  if (records.length > MAX_FAILURE_LOG_ENTRIES) {
    records.splice(0, records.length - MAX_FAILURE_LOG_ENTRIES);
  }
  return records;
}

/**
 * Persists the in-memory failure ring (R7 W20). Never throws — false
 * when the write failed. The ring is already capped by
 * `logSchedulingFailure`, so what lands is at most 20 records.
 */
export async function persistFailureLog(): Promise<boolean> {
  try {
    await AsyncStorage.setItem(FAILURE_LOG_KEY, JSON.stringify(failureLog));
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the persisted failure ring back, oldest first, capped at 20
 * (R7 W20). Corrupt data loads as `[]`. Never throws.
 */
export async function loadPersistedFailureLog(): Promise<FailureRecord[]> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(FAILURE_LOG_KEY);
  } catch {
    return [];
  }
  return parseFailureLog(raw);
}

/**
 * Records one scheduling attempt: persists it as the last outcome,
 * and logs it when it failed. Returns whether the persist succeeded.
 * Never throws.
 */
export async function recordSchedulingOutcome(outcome: ScheduleOutcome): Promise<boolean> {
  if (outcome.status === 'failed') {
    logSchedulingFailure(failureReasonFor(outcome));
    // R7 W20: the ring is persisted whenever a failure is logged, so
    // the record survives a restart instead of dying with the process.
    // Best-effort — a failed ring write never breaks the outcome save.
    await persistFailureLog();
  }
  // R9 W6: `at` keeps meaning "when the last outcome of any status
  // was recorded"; only an `ok` outcome moves
  // `lastSuccessfulReplanAt`, to the new `at`. Any other status
  // carries the previously persisted value forward — a corrupt or
  // missing stored record means the field is absent, never a
  // fabricated timestamp.
  const at = new Date().toISOString();
  const previous = await loadLastOutcome();
  const record: PersistedOutcome = {
    ...outcome,
    at,
    ...(outcome.status === 'ok'
      ? { lastSuccessfulReplanAt: at }
      : previous?.lastSuccessfulReplanAt
        ? { lastSuccessfulReplanAt: previous.lastSuccessfulReplanAt }
        : {}),
  };
  return saveOutcomeRecord(record);
}
