// Android Clock backup: one tap per alarm to save it in the system
// Clock app. iOS has no API to set Clock alarms, so this is Android-only.
//
// Pure intent construction + send rules live here (no native imports,
// so node tests can cover them); `clockLink.ts` is the thin seam that
// adds the Platform gate and the real expo-linking sender.

import { computeAlarmTimes } from './alarmTimes';
import { MS_PER_MINUTE } from './constants';
import { toLocalIsoDate } from './dates';
import { formatDateLong, formatTime12h } from './parseSchedule';
import type { AlarmSetting, ScheduleEvent } from './types';

export type ClockIntentExtra = { key: string; value: string | number | boolean };

/** The native sender, behind a seam so tests can drive the send rules
 * without a device. The default sender is expo-linking (see clockLink.ts). */
export type ClockLinkSender = {
  canOpenURL: (url: string) => Promise<boolean>;
  sendIntent: (action: string, extras?: ClockIntentExtra[]) => Promise<void>;
};

/** Intent URI used to ask the OS whether any Clock app can take SET_ALARM. */
const SET_ALARM_CHECK_URL = 'intent:#Intent;action=android.intent.action.SET_ALARM;end';
const SET_ALARM_ACTION = 'android.intent.action.SET_ALARM';

/** First future ring time for this alarm, or null when there is none.
 * Enabled alarms come from `computeAlarmTimes`; a disabled alarm (which
 * it skips) falls back to start-minus-offset — but only when that time
 * is still future. The old fallback derived from the event date even
 * when it was past, so a past event could still produce a link whose
 * alarm rang on the wrong day. */
export function clockAlarmOccurrence(
  event: ScheduleEvent,
  alarm: AlarmSetting,
  now: Date,
): { at: Date } | null {
  const found = computeAlarmTimes(event, now).find((entry) => entry.alarm.id === alarm.id);
  if (found) return { at: found.at };
  const [year, month, day] = event.date.split('-').map(Number);
  const [hour, minute] = event.startTime.split(':').map(Number);
  const start = new Date(year, month - 1, day, hour, minute, 0, 0);
  const derived = new Date(start.getTime() - alarm.offsetMinutes * MS_PER_MINUTE);
  return derived.getTime() > now.getTime() ? { at: derived } : null;
}

/** The SET_ALARM intent extras for this alarm, or null when there is no
 * future occurrence. AOSP defines no date extra for SET_ALARM, so the
 * date rides in the message the Clock app displays — the user sees
 * which day the alarm is for instead of silently getting the next
 * occurrence of that time. */
export function clockIntentExtras(
  event: ScheduleEvent,
  alarm: AlarmSetting,
  now: Date,
): ClockIntentExtra[] | null {
  const occurrence = clockAlarmOccurrence(event, alarm, now);
  if (!occurrence) return null;
  const { at } = occurrence;
  return [
    { key: 'android.intent.extra.alarm.HOUR', value: at.getHours() },
    { key: 'android.intent.extra.alarm.MINUTES', value: at.getMinutes() },
    {
      key: 'android.intent.extra.alarm.MESSAGE',
      value: `${event.title} — ${formatDateLong(toLocalIsoDate(at))}`,
    },
    { key: 'android.intent.extra.alarm.SKIP_UI', value: false },
  ];
}

/** Label + availability for the "Add to Clock" button. */
export function clockLinkLabel(
  event: ScheduleEvent,
  alarm: AlarmSetting,
  now: Date,
): { available: boolean; label: string } {
  const occurrence = clockAlarmOccurrence(event, alarm, now);
  if (!occurrence) return { available: false, label: 'No future alarm time to add' };
  const { at } = occurrence;
  const time12 = formatTime12h(
    `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
  );
  return { available: true, label: `Add to Clock · ${time12}` };
}

/** Dedup guard: one sent intent per event + alarm + ring time. A send is
 * recorded only after it succeeds — a failed send stays retryable. */
export function createClockLinkGuard(): {
  alreadySent: (key: string) => boolean;
  markSent: (key: string) => void;
} {
  const sent = new Set<string>();
  return {
    alreadySent: (key) => sent.has(key),
    markSent: (key) => {
      sent.add(key);
    },
  };
}

export function clockLinkKey(event: ScheduleEvent, alarm: AlarmSetting, at: Date): string {
  return `${event.id}:${alarm.id}:${at.toISOString()}`;
}

/** Sends the Clock intent. Returns true only when the intent was sent
 * (or was already sent for this event+time — a second tap is a no-op);
 * false when there is no future occurrence, no Clock app can handle the
 * intent, or the send fails. */
export async function sendClockIntent(
  event: ScheduleEvent,
  alarm: AlarmSetting,
  now: Date,
  sender: ClockLinkSender,
  guard: ReturnType<typeof createClockLinkGuard>,
): Promise<boolean> {
  const occurrence = clockAlarmOccurrence(event, alarm, now);
  if (!occurrence) return false;
  const key = clockLinkKey(event, alarm, occurrence.at);
  if (guard.alreadySent(key)) return true;
  // Availability first: report failure when no Clock app can take the
  // intent instead of claiming success. If the check itself is
  // unsupported and throws, try the send — its rejection still reports false.
  let available: boolean;
  try {
    available = await sender.canOpenURL(SET_ALARM_CHECK_URL);
  } catch {
    available = true;
  }
  if (!available) return false;
  const extras = clockIntentExtras(event, alarm, now);
  if (!extras) return false;
  try {
    await sender.sendIntent(SET_ALARM_ACTION, extras);
  } catch {
    return false;
  }
  guard.markSent(key);
  return true;
}
