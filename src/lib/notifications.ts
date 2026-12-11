// In-app alarms as local notifications.
//
// HONEST LIMIT: this is a local notification, NOT the system Clock.
// It does not appear in the Clock app and does not have Clock's system
// privileges. On Android, with the high-importance channel below (sound
// + vibration + DND bypass), it rings locked / on silent / on DND much
// like an alarm — but battery optimization / Doze / manufacturer
// background killers can still delay or kill it, and the phone must be
// on. On iOS it is a loud notification, weaker than Clock: there is no
// API to set Clock alarms and no true alarm UI for third-party apps.
// The reliable backup on Android is the Clock link (see clockLink.ts).
//
// NOTE (UI agent): App.tsx should call
//   Notifications.setNotificationHandler({
//     handleNotification: async () => ({
//       shouldShowAlert: true,
//       shouldShowBanner: true,
//       shouldShowList: true,
//       shouldPlaySound: true,
//       shouldSetBadge: false,
//     }),
//   })
// so alarms also show while the app is in the foreground.

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { computeAlarmTimes } from './alarmTimes';
import { formatTime12h } from './parseSchedule';
import { alarmLabel } from './types';
import type { AlarmSetting, ScheduleEvent } from './types';

export const ALARM_CHANNEL_ID = 'alarms';
const NOTIFICATION_IDS_KEY = '@schedule-alarm/notification-ids/v1';

type EventNotificationIds = Record<string, string[]>;

async function readIdMap(): Promise<EventNotificationIds> {
  try {
    const raw = await AsyncStorage.getItem(NOTIFICATION_IDS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as EventNotificationIds) : {};
  } catch {
    return {};
  }
}

async function writeIdMap(map: EventNotificationIds): Promise<void> {
  try {
    await AsyncStorage.setItem(NOTIFICATION_IDS_KEY, JSON.stringify(map));
  } catch {
    // Id bookkeeping is best-effort; a failed write must not break alarms.
  }
}

async function ensureAlarmChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    await Notifications.setNotificationChannelAsync(ALARM_CHANNEL_ID, {
      name: 'Alarms',
      importance: Notifications.AndroidImportance.MAX,
      sound: 'default',
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#E8A33D',
      // Requests DND bypass; the OS only honours it once the user grants
      // Do Not Disturb access to the app in system settings.
      bypassDnd: true,
    });
  } catch {
    // Channel setup failing must not crash scheduling.
  }
}

async function hasPermission(): Promise<boolean> {
  try {
    const { status } = await Notifications.getPermissionsAsync();
    return status === 'granted';
  } catch {
    return false;
  }
}

/** Asks the user for notification permission. Returns true if granted. */
export async function requestAlarmPermissions(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.status === 'granted') return true;
    const requested = await Notifications.requestPermissionsAsync();
    return requested.status === 'granted';
  } catch {
    return false;
  }
}

/**
 * Schedules one local notification per enabled alarm, at its computed
 * time. Past times are skipped. Returns the scheduled notification ids.
 * No-ops (returns []) on web or when permission is denied.
 */
export async function scheduleEventAlarms(event: ScheduleEvent): Promise<string[]> {
  if (Platform.OS === 'web') return [];
  try {
    if (!(await hasPermission())) return [];
    await ensureAlarmChannel();

    const now = Date.now();
    const ids: string[] = [];
    for (const { alarm, at } of computeAlarmTimes(event)) {
      if (at.getTime() <= now) continue;
      const id = await Notifications.scheduleNotificationAsync({
        content: {
          title: event.title,
          body: `Alarm — ${formatTime12h(event.startTime)} · ${alarmLabel(alarm.offsetMinutes)}`,
          // Ringtone choice is stored on the alarm; the channel sound is
          // 'default' until a custom sound file is bundled (future work).
          sound: 'default',
        },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at },
      });
      ids.push(id);
    }

    const map = await readIdMap();
    map[event.id] = ids;
    await writeIdMap(map);
    return ids;
  } catch {
    return [];
  }
}

/** Cancels every scheduled notification for an event. Safe no-op if none. */
export async function cancelEventAlarms(event: ScheduleEvent): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const map = await readIdMap();
    const ids = map[event.id] ?? [];
    for (const id of ids) {
      try {
        await Notifications.cancelScheduledNotificationAsync(id);
      } catch {
        // One stale id must not block the rest.
      }
    }
    delete map[event.id];
    await writeIdMap(map);
  } catch {
    // Never throw to the UI.
  }
}

/** Schedules a single snoozed re-ring `minutes` from now. */
export async function scheduleSnooze(
  event: ScheduleEvent,
  alarm: AlarmSetting,
  minutes: number,
): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    if (!(await hasPermission())) return;
    await ensureAlarmChannel();
    await Notifications.scheduleNotificationAsync({
      content: {
        title: event.title,
        body: `Alarm — ${formatTime12h(event.startTime)} · snoozed ${minutes} min`,
        sound: 'default',
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: new Date(Date.now() + minutes * 60_000),
      },
    });
  } catch {
    // Never throw to the UI.
  }
}
