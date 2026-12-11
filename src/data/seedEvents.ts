// Seed events matching the approved Figma file exactly.
// (a) IAS 301 — Lab, next Monday from today, 8:00–10:00 AM, Room 204 · BSIT 3-A,
//     every Mon & Wed, alarms 2h before (Morning Bell) + 30 min before.
// (b) Research 1 — Meeting, next Wednesday from today, 1:00–2:00 PM, Library,
//     no repeat, alarm 2h before (11:00 AM).
// Dates are computed relative to today at call time, so seeds are never in
// the past and the lab date is always a Monday.

import { nextWeekdayIso, toLocalIsoDate } from '../lib/dates';
import { newAlarm, newEventId } from '../lib/types';
import type { ScheduleEvent } from '../lib/types';

export function seedEvents(): ScheduleEvent[] {
  const today = toLocalIsoDate(new Date());
  const createdAt = new Date().toISOString();

  const labAlarm2h = newAlarm(120);
  labAlarm2h.ringtoneId = 'morning-bell';
  const labAlarm30m = newAlarm(30);
  labAlarm30m.ringtoneId = 'gentle-chime';

  const lab: ScheduleEvent = {
    id: newEventId(),
    title: 'IAS 301 — Lab',
    date: nextWeekdayIso(today, 1),
    startTime: '08:00',
    endTime: '10:00',
    location: 'Room 204 · BSIT 3-A',
    repeatWeekdays: [1, 3],
    alarms: [labAlarm2h, labAlarm30m],
    createdAt,
  };

  const meetingAlarm = newAlarm(120);
  meetingAlarm.ringtoneId = 'morning-bell';

  const meeting: ScheduleEvent = {
    id: newEventId(),
    title: 'Research 1 — Meeting',
    date: nextWeekdayIso(today, 3),
    startTime: '13:00',
    endTime: '14:00',
    location: 'Library',
    repeatWeekdays: [],
    alarms: [meetingAlarm],
    createdAt,
  };

  return [lab, meeting];
}
