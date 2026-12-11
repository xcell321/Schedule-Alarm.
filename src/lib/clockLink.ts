// Android Clock backup: one tap per alarm to save it in the system
// Clock app. iOS has no API to set Clock alarms, so this is Android-only.

import * as Linking from 'expo-linking';
import { Platform } from 'react-native';
import { computeAlarmTimes } from './alarmTimes';
import { formatTime12h } from './parseSchedule';
import type { AlarmSetting, ScheduleEvent } from './types';

function alarmTimeParts(event: ScheduleEvent, alarm: AlarmSetting): { hour: number; minute: number } {
  const found = computeAlarmTimes(event).find((entry) => entry.alarm.id === alarm.id);
  const at = found ? found.at : null;
  if (at) return { hour: at.getHours(), minute: at.getMinutes() };
  // Fallback if the alarm is disabled (computeAlarmTimes skips it):
  // derive the time from the event start minus the offset.
  const [year, month, day] = event.date.split('-').map(Number);
  const [hour, minute] = event.startTime.split(':').map(Number);
  const start = new Date(year, month - 1, day, hour, minute, 0, 0);
  const derived = new Date(start.getTime() - alarm.offsetMinutes * 60_000);
  return { hour: derived.getHours(), minute: derived.getMinutes() };
}

export function clockLinkFor(
  event: ScheduleEvent,
  alarm: AlarmSetting,
): { available: boolean; label: string } {
  if (Platform.OS !== 'android') {
    return { available: false, label: 'Clock link is Android only' };
  }
  const { hour, minute } = alarmTimeParts(event, alarm);
  const time12 = formatTime12h(
    `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  );
  return { available: true, label: `Add to Clock · ${time12}` };
}

/**
 * Opens the system Clock's "set alarm" screen prefilled with the alarm
 * time and the event title. Returns true if the intent was sent.
 * Android only; returns false on iOS, web, or any failure.
 */
export async function openClockLink(event: ScheduleEvent, alarm: AlarmSetting): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  try {
    const { hour, minute } = alarmTimeParts(event, alarm);
    await Linking.sendIntent('android.intent.action.SET_ALARM', [
      { key: 'android.intent.extra.alarm.HOUR', value: hour },
      { key: 'android.intent.extra.alarm.MINUTES', value: minute },
      { key: 'android.intent.extra.alarm.MESSAGE', value: event.title },
      { key: 'android.intent.extra.alarm.SKIP_UI', value: false },
    ]);
    return true;
  } catch {
    return false;
  }
}
