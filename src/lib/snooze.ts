// Snooze controls (R5-D10/W42): the cycle control and the Toggle must
// agree on one value. Toggling off stores the current value and
// restores it on re-enable — it never overwrites a cycled value with
// a hardcoded one.

import { DEFAULT_SNOOZE_MINUTES } from './types';

export const SNOOZE_STEPS = [5, 10, 15, 20];

/** Next snooze value when the cycle control is tapped. */
export function cycleSnoozeMinutes(current: number): number {
  return SNOOZE_STEPS[(SNOOZE_STEPS.indexOf(current) + 1) % SNOOZE_STEPS.length];
}

/** Value to store when snooze is toggled off (0 = disabled). */
export function disableSnooze(current: number): { value: number; stored: number } {
  return { value: 0, stored: current };
}

/** Value to restore when snooze is toggled back on. */
export function enableSnooze(stored: number | null): number {
  return stored ?? DEFAULT_SNOOZE_MINUTES;
}
