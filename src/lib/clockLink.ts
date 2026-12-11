// Android Clock backup: one tap per alarm to save it in the system
// Clock app. iOS has no API to set Clock alarms, so this is Android-only.
//
// Thin native seam over `clockIntent.ts`, which holds the pure intent
// construction + send rules (and the node tests for them). This file
// only adds the Platform gate and the real expo-linking sender.

import * as Linking from 'expo-linking';
import { Platform } from 'react-native';
import { clockLinkLabel, createClockLinkGuard, sendClockIntent } from './clockIntent';
import type { AlarmSetting, ScheduleEvent } from './types';

/** One guard for the app session — a second tap for the same event+time
 * is a no-op (W58 dedup). */
const guard = createClockLinkGuard();

export function clockLinkFor(
  event: ScheduleEvent,
  alarm: AlarmSetting,
  now: Date = new Date(),
): { available: boolean; label: string } {
  if (Platform.OS !== 'android') {
    return { available: false, label: 'Clock link is Android only' };
  }
  return clockLinkLabel(event, alarm, now);
}

/**
 * Opens the system Clock's "set alarm" screen prefilled with the alarm
 * time, the event date, and the event title. Returns true only when the
 * intent was sent (or was already sent for this event+time).
 * Android only; returns false on iOS, web, when there is no future
 * occurrence, when no Clock app can handle the intent, or on any failure.
 */
export async function openClockLink(
  event: ScheduleEvent,
  alarm: AlarmSetting,
  now: Date = new Date(),
): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  return sendClockIntent(event, alarm, now, Linking, guard);
}
