// Delete ordering and seed-save gating (R5-C3): the two orderings
// App must get right — delete before cancel, and never present seeds
// as saved when the seed write failed. The pure orchestration lives
// here so it is unit-testable; App wires in the real storage and
// notification calls.

import type { ScheduleOutcome } from './notifications';
import type { ScheduleEvent } from './types';

export type DeleteDeps = {
  deleteEvent: (id: string) => Promise<boolean>;
  cancelEventAlarms: (event: ScheduleEvent) => Promise<void>;
};

/**
 * W30: the event must be gone from storage BEFORE its alarms are
 * cancelled — a failing delete leaves the alarms intact, so the user
 * keeps a working alarm instead of a deleted event's orphaned silence.
 * Returns true only when the event was deleted and the alarms
 * cancelled.
 */
export async function deleteEventThenCancel(
  event: ScheduleEvent,
  deps: DeleteDeps,
): Promise<boolean> {
  const deleted = await deps.deleteEvent(event.id);
  if (!deleted) return false;
  await deps.cancelEventAlarms(event);
  return true;
}

/**
 * W29: the first-run seeds count as loaded only when the seed write
 * actually succeeded. Returns the seeds on success, null on failure
 * — the caller shows the load-error state instead of presenting
 * unsaved seeds as the user's schedule.
 */
export function resolveSeedSave(seeds: ScheduleEvent[], saved: boolean): ScheduleEvent[] | null {
  return saved ? seeds : null;
}

/**
 * Rollback rule (R6 W7): a save whose scheduling failed or was denied
 * did not set the alarm — the saved event must roll back to alarms
 * OFF instead of claiming success. A clean schedule keeps the alarms.
 */
export function shouldRollbackSave(outcome: ScheduleOutcome): boolean {
  return outcome.status === 'failed' || outcome.status === 'denied';
}
