// Detail edit-form state (R5-D1/D3): the form fields are derived from the
// event props in exactly one place, so Cancel (discard) and a prop
// change (e.g. a Repeat toggle landing while the screen is open) both
// re-derive the same fields — never a stale copy typed earlier.

import type { ScheduleEvent } from './types';

export interface DetailFormFields {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  location: string;
  repeatDays: number[];
}

/** The edit form's fields, read from the current event props. */
export function formFieldsFromEvent(event: ScheduleEvent): DetailFormFields {
  return {
    title: event.title,
    date: event.date,
    startTime: event.startTime,
    endTime: event.endTime,
    location: event.location,
    repeatDays: [...event.repeatWeekdays],
  };
}

/** True when the form fields differ from the event props — i.e. the
 * user has typed edits that Cancel / Android Back would discard (D6). */
export function detailFormIsDirty(fields: DetailFormFields, event: ScheduleEvent): boolean {
  const original = formFieldsFromEvent(event);
  return (
    fields.title !== original.title ||
    fields.date !== original.date ||
    fields.startTime !== original.startTime ||
    fields.endTime !== original.endTime ||
    fields.location !== original.location ||
    fields.repeatDays.length !== original.repeatDays.length ||
    fields.repeatDays.some((d, i) => d !== original.repeatDays[i])
  );
}
export function createSaveGuard(): {
  tryStart: () => boolean;
  finish: () => void;
} {
  let inFlight = false;
  return {
    tryStart(): boolean {
      if (inFlight) return false;
      inFlight = true;
      return true;
    },
    finish(): void {
      inFlight = false;
    },
  };
}
