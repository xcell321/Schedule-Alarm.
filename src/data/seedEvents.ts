// Seed events matching the approved Figma file exactly.
// (a) IAS 301 — Lab, Fri Dec 11 2026, 8:00–10:00 AM, Room 204 · BSIT 3-A,
//     every Mon & Wed, alarms 2h before (Morning Bell) + 30 min before.
// (b) Research 1 — Meeting, Fri Dec 11 2026, 1:00–2:00 PM, Library,
//     no repeat, alarm 2h before (11:00 AM).

import { newAlarm, newEventId } from '../lib/types';
import type { ScheduleEvent } from '../lib/types';

const CREATED_AT = '2026-12-11T00:00:00.000Z';

export function seedEvents(): ScheduleEvent[] {
  const labAlarm2h = newAlarm(120);
  labAlarm2h.ringtoneId = 'morning-bell';
  const labAlarm30m = newAlarm(30);
  labAlarm30m.ringtoneId = 'gentle-chime';

  const lab: ScheduleEvent = {
    id: newEventId(),
    title: 'IAS 301 — Lab',
    date: '2026-12-11',
    startTime: '08:00',
    endTime: '10:00',
    location: 'Room 204 · BSIT 3-A',
    repeatWeekdays: [1, 3],
    alarms: [labAlarm2h, labAlarm30m],
    createdAt: CREATED_AT,
  };

  const meetingAlarm = newAlarm(120);
  meetingAlarm.ringtoneId = 'morning-bell';

  const meeting: ScheduleEvent = {
    id: newEventId(),
    title: 'Research 1 — Meeting',
    date: '2026-12-11',
    startTime: '13:00',
    endTime: '14:00',
    location: 'Library',
    repeatWeekdays: [],
    alarms: [meetingAlarm],
    createdAt: CREATED_AT,
  };

  return [lab, meeting];
}
