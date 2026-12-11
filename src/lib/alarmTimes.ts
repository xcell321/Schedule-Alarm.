// Alarm time math: event start minus each enabled alarm's offset.
// An offset can push the alarm onto the previous day — handled by
// plain Date arithmetic on the local start time.

import type { AlarmSetting, ScheduleEvent } from './types';

export { alarmLabel } from './types';

function eventStart(event: ScheduleEvent): Date {
  const [year, month, day] = event.date.split('-').map(Number);
  const [hour, minute] = event.startTime.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

/**
 * One entry per enabled alarm, sorted earliest first. The `at` Date
 * may fall on the previous day when the offset is larger than the
 * time from midnight to the event start.
 */
export function computeAlarmTimes(event: ScheduleEvent): { alarm: AlarmSetting; at: Date }[] {
  const start = eventStart(event);
  return event.alarms
    .filter((alarm) => alarm.enabled)
    .map((alarm) => ({ alarm, at: new Date(start.getTime() - alarm.offsetMinutes * 60_000) }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}
