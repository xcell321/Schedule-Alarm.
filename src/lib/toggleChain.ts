// Toggle serialisation (R5-C1): the toggle chain extracted from
// `App.tsx` (`toggleChainRef`, optimistic update, rollback) into
// testable pure helpers.
//
// The rules these helpers pin:
// - W17: a toggle is computed functionally from the LATEST state
//   (never a render-captured snapshot) — two fast taps on different
//   alarms compose instead of the second overwriting the first.
// - S23: two taps before a re-render compute the same `next` — the
//   second is a duplicate of the in-flight tap, not a second toggle.
// - S24: rollback restores ONLY the failed alarm's value — a second
//   toggle that already landed survives.
// - S31: an unknown `alarmId` is a no-op — no persist, no reschedule.

import { schedulingOutcomeCopy } from './notifications';
import type { ScheduleOutcome } from './notifications';
import { withAlarmToggled } from './types';
import type { ScheduleEvent } from './types';

/**
 * The toggled event computed from the `event` passed in, plus whether
 * `alarmId` is known. Callers must pass the latest state (e.g. inside
 * a functional `setEvents` update) — applying two toggles to the same
 * stale snapshot loses the first one, by construction.
 */
export function nextToggleState(
  event: ScheduleEvent,
  alarmId: string,
  next: boolean,
): { event: ScheduleEvent; known: boolean } {
  const known = event.alarms.some((alarm) => alarm.id === alarmId);
  return { event: known ? withAlarmToggled(event, alarmId, next) : event, known };
}

/**
 * Per-alarm rollback (S24): restores only `alarmId` to
 * `previousEnabled`, leaving every other alarm untouched. An unknown
 * `alarmId` returns the event unchanged.
 */
export function rollbackToggle(
  event: ScheduleEvent,
  alarmId: string,
  previousEnabled: boolean,
): ScheduleEvent {
  if (!event.alarms.some((alarm) => alarm.id === alarmId)) return event;
  return {
    ...event,
    alarms: event.alarms.map((alarm) =>
      alarm.id === alarmId ? { ...alarm, enabled: previousEnabled } : alarm,
    ),
  };
}

/**
 * Same-frame double-tap guard (S23): one in-flight toggle per key
 * (an alarm id, or `repeat:<eventId>` for the Detail Repeats toggle).
 * A claim with the same `next` as the in-flight one is a duplicate
 * tap before a re-render — dropped. A claim with a different `next`
 * is a genuine second tap after a re-render — allowed through, so
 * OFF→ON still lands ON. Release when the chain link settles.
 */
export function createToggleGuard(): {
  claim: (key: string, next: boolean) => boolean;
  release: (key: string) => void;
} {
  const inFlight = new Map<string, boolean>();
  return {
    claim(key: string, next: boolean): boolean {
      const current = inFlight.get(key);
      if (current !== undefined && current === next) return false;
      inFlight.set(key, next);
      return true;
    },
    release(key: string): void {
      inFlight.delete(key);
    },
  };
}

/**
 * Repeat toggle state (R5-C2, R5-D3/S63): the days for a Repeats ON/OFF flip.
 * Turning off clears the days; turning on keeps the event's existing
 * days, or the days remembered from before the last turn-off
 * (`preservedDays`), or Mon & Wed when it has none of either — never
 * inventing days when the event had real ones.
 */
export function nextRepeatState(
  event: ScheduleEvent,
  next: boolean,
  preservedDays: number[] = [],
): { event: ScheduleEvent; days: number[] } {
  const days = next
    ? event.repeatWeekdays.length > 0
      ? event.repeatWeekdays
      : preservedDays.length > 0
        ? [...preservedDays].sort((a, b) => a - b)
        : [1, 3]
    : [];
  return { event: { ...event, repeatWeekdays: days }, days };
}

/**
 * Rollback rule (R5-C5/W33): a toggle-ON rolls back when the schedule
 * attempt did not set the alarm — denied, or failed (including a
 * partial failure: this alarm cannot be confirmed set, so the UI must
 * not claim it is ON). A toggle-OFF never rolls back — turning an
 * alarm off needs no permission and cannot fail to unset.
 */
export function shouldRollbackToggle(outcome: ScheduleOutcome, next: boolean): boolean {
  return next === true && (outcome.status === 'denied' || outcome.status === 'failed');
}

/**
 * Partial-id cancel rule (R6 W6): a failed toggle-ON that scheduled
 * some ids before failing leaves those ids ringing — cancel them after
 * the rollback persist, so storage OFF and the OS agree. Nothing
 * scheduled means nothing to cancel; a toggle-OFF never rolls back,
 * so it never cancels here.
 */
export function shouldCancelPartialIds(outcome: ScheduleOutcome, next: boolean): boolean {
  return (
    next === true &&
    outcome.status === 'failed' &&
    (outcome.scheduled > 0 || (outcome.unrecordedIds?.length ?? 0) > 0)
  );
}

/**
 * Alert rule (R5-C5/S65): turning an alarm OFF while denied raises no
 * "Alarm not set" alert — nothing was being set. Turning one ON
 * alerts exactly when the outcome has something to tell the user.
 */
export function toggleOutcomeNeedsAlert(next: boolean, outcome: ScheduleOutcome): boolean {
  if (next === false) return false;
  return schedulingOutcomeCopy(outcome) !== null;
}
