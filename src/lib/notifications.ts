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
import { computeAlarmTimes, isPastEvent } from './alarmTimes';
import { formatTime12h } from './parseSchedule';
import { runExclusive } from './storage';
import { alarmLabel } from './types';
import type { AlarmSetting, ScheduleEvent } from './types';

export const ALARM_CHANNEL_ID = 'alarms';
const NOTIFICATION_IDS_KEY = '@schedule-alarm/notification-ids/v1';

type EventNotificationIds = Record<string, string[]>;

/**
 * The native modules, loaded lazily on first use instead of at module
 * top level. `react-native` and `expo-notifications` ship Flow-typed
 * entry points the node loader cannot parse, so a static import makes
 * this module unimportable under node/tsx — and the pure helpers below
 * (`summariseScheduling`, `planReconciliation`) must stay unit-testable
 * there. On device Metro resolves the same modules; behaviour there is
 * unchanged. The promise is cached, so the native layer loads once.
 */
type NativeModules = {
  Notifications: typeof import('expo-notifications');
  Platform: typeof import('react-native').Platform;
};

let nativeModules: Promise<NativeModules> | null = null;

function getNativeModules(): Promise<NativeModules> {
  nativeModules ??= Promise.all([import('expo-notifications'), import('react-native')]).then(
    ([Notifications, reactNative]) => ({ Notifications, Platform: reactNative.Platform }),
  );
  return nativeModules;
}

/**
 * Pure validator for a stored notification id-map: returns only entries
 * whose key is a string and whose value is an array of non-empty
 * strings; everything else is dropped. A corrupt value (e.g. a number
 * where an id array belongs) used to reach the cancel loops, where
 * `for (const id of ids)` threw outside the per-id try/catch and made
 * reconcile fail while the stale map was never cleared.
 */
export function sanitizeIdMap(parsed: unknown): EventNotificationIds {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const clean: EventNotificationIds = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!Array.isArray(value)) continue;
    const ids = value.filter((id): id is string => typeof id === 'string' && id !== '');
    clean[key] = ids;
  }
  return clean;
}

/**
 * Pure merge for a reconcile that threw mid-event: returns the map with
 * the in-flight event's partial ids recorded, so the alarms already
 * scheduled for it can be cancelled later instead of ringing orphaned.
 * With no partial ids there is nothing to record and the map is
 * returned unchanged.
 */
export function withPartialEventIds(
  map: EventNotificationIds,
  eventId: string,
  ids: string[],
): EventNotificationIds {
  if (ids.length === 0) return map;
  return { ...map, [eventId]: ids };
}

/**
 * Pure count for a reconcile that threw: how many of the in-flight
 * event's ids still need adding to the reported `scheduled` count.
 * A mid-event throw leaves the event out of the fresh map, so its
 * partial ids were never counted — add them once. But a throw at the
 * final `writeIdMap` (or the `!mapOk` throw) happens after the loop
 * already added every event's ids, so an event already in the map
 * adds 0 — counting it again would inflate the reported outcome.
 */
export function unrecordedPartialCount(
  freshMap: EventNotificationIds,
  inFlightEventId: string | null,
  inFlightIds: string[],
): number {
  if (inFlightEventId === null) return 0;
  if (Object.prototype.hasOwnProperty.call(freshMap, inFlightEventId)) return 0;
  return inFlightIds.length;
}

/**
 * Pure orphan diff: returns every OS scheduled notification id that
 * appears in no value of the stored id-map. Every notification this
 * app creates is an alarm id, so there is no legitimate unknown id to
 * preserve — an id with no map record is an orphan to cancel.
 */
export function findOrphanIds(osIds: string[], map: EventNotificationIds): string[] {
  const known = new Set(Object.values(map).flat());
  return osIds.filter((id) => !known.has(id));
}

/**
 * OS read-back seam: returns the identifiers of every notification
 * currently scheduled in the OS. Never throws — `[]` on web or any
 * error. Not called from any node test (native-bridge boundary).
 */
export async function getOsScheduledNotificationIds(): Promise<string[]> {
  try {
    const native = await getNativeModules();
    if (native.Platform.OS === 'web') return [];
    const list = await native.Notifications.getAllScheduledNotificationsAsync();
    return list.map((n) => n.identifier);
  } catch {
    return [];
  }
}

async function readIdMap(): Promise<EventNotificationIds> {
  try {
    const raw = await AsyncStorage.getItem(NOTIFICATION_IDS_KEY);
    if (!raw) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Unparseable stored JSON: repair by clearing the map.
      await writeIdMap({});
      return {};
    }
    const clean = sanitizeIdMap(parsed);
    if (JSON.stringify(clean) !== JSON.stringify(parsed)) {
      // Sanitizing dropped something: write the repaired map back so
      // the corrupt entries are gone for good. Best-effort, never throws.
      await writeIdMap(clean);
    }
    return clean;
  } catch {
    return {};
  }
}

/**
 * Best-effort write that reports its result: true when the map was
 * stored, false when storage failed. Callers surface a false as a
 * failed scheduling outcome instead of silent success.
 */
async function writeIdMap(map: EventNotificationIds): Promise<boolean> {
  try {
    await AsyncStorage.setItem(NOTIFICATION_IDS_KEY, JSON.stringify(map));
    return true;
  } catch {
    // Id bookkeeping is best-effort; a failed write must not break alarms —
    // but the caller now reports it instead of pretending success.
    return false;
  }
}

/** Records one event's notification ids through the shared write queue. */
async function recordEventIds(eventId: string, ids: string[]): Promise<boolean> {
  return runExclusive(async () => {
    const map = await readIdMap();
    map[eventId] = ids;
    return writeIdMap(map);
  });
}

async function ensureAlarmChannel(native: NativeModules): Promise<void> {
  if (native.Platform.OS !== 'android') return;
  try {
    await native.Notifications.setNotificationChannelAsync(ALARM_CHANNEL_ID, {
      name: 'Alarms',
      importance: native.Notifications.AndroidImportance.MAX,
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

async function hasPermission(native: NativeModules): Promise<boolean> {
  try {
    const { status } = await native.Notifications.getPermissionsAsync();
    return status === 'granted';
  } catch {
    return false;
  }
}

/** Asks the user for notification permission. Returns true if granted. */
export async function requestAlarmPermissions(): Promise<boolean> {
  try {
    const native = await getNativeModules();
    if (native.Platform.OS === 'web') return false;
    const current = await native.Notifications.getPermissionsAsync();
    if (current.status === 'granted') return true;
    const requested = await native.Notifications.requestPermissionsAsync();
    return requested.status === 'granted';
  } catch {
    return false;
  }
}

/** Truthful outcome of a scheduling attempt: what happened, how many
 * notifications were actually scheduled, and how many wanted alarms had
 * already passed their ring time. */
export type ScheduleOutcome = {
  status: 'ok' | 'denied' | 'failed';
  scheduled: number;
  skippedPast: number;
};

/**
 * Pure outcome rule, the tested seam: an error is always 'failed' (and
 * nothing may be relied on as scheduled); without an error, a missing
 * permission is 'denied' (also nothing scheduled); granted with nothing
 * scheduled but alarms skipped-past — or wholly past events — is 'failed'
 * too — the event saved but nothing can ring; otherwise 'ok' with the
 * counts as measured. `skippedPast` passes through in every case — a
 * past alarm is skipped whether permission was granted or not.
 */
export function summariseScheduling(args: {
  granted: boolean;
  scheduled: number;
  skippedPast: number;
  pastEvents?: number;
  error?: unknown;
}): ScheduleOutcome {
  if (args.error !== undefined) {
    return { status: 'failed', scheduled: 0, skippedPast: args.skippedPast };
  }
  if (!args.granted) {
    return { status: 'denied', scheduled: 0, skippedPast: args.skippedPast };
  }
  if (args.scheduled === 0 && (args.skippedPast > 0 || (args.pastEvents ?? 0) > 0)) {
    return { status: 'failed', scheduled: 0, skippedPast: args.skippedPast };
  }
  return { status: 'ok', scheduled: args.scheduled, skippedPast: args.skippedPast };
}

/**
 * Pure outcome rule for a reconcile that failed mid-loop: the ids
 * created before the throw WERE recorded (the partial map was written
 * back), so the count is trustworthy and must be reported, not zeroed.
 * This differs from `summariseScheduling`'s error branch on purpose:
 * that branch forces `scheduled: 0` because nothing may be relied on —
 * here the recorded ids can be cancelled later, so the caller reports
 * how many actually exist. `skippedPast` passes through unchanged.
 */
export function summarisePartialFailure(args: {
  granted: boolean;
  scheduled: number;
  skippedPast: number;
}): ScheduleOutcome {
  return { status: 'failed', scheduled: args.scheduled, skippedPast: args.skippedPast };
}

/** Pure reconcile plan: how many alarms the forward window wants, how
 * many of them are still in the future, and how many already passed. */
export interface ReconcilePlan {
  /** Alarms the forward window wants (scheduled + skipped-past). */
  wanted: number;
  /** Alarms still in the future, so actually schedulable. */
  scheduled: number;
  /** Wanted alarms whose ring time already passed. */
  skippedPast: number;
  /** Events with at least one enabled alarm, zero future alarm times,
   * and zero alarm times in the forward window from today — wholly past,
   * outside the window. */
  pastEvents: number;
}

/**
 * Pure plan for one reconcile pass. The window is the same window
 * `computeAlarmTimes` uses, counted twice — once from the start of today
 * (everything the window wants) and once from `now` (what is still
 * schedulable). Alarms whose ring time fell before today started belong
 * to yesterday's plan, not this window's, so they are not counted.
 */
export function planReconciliation(
  events: ScheduleEvent[],
  now: Date = new Date(),
): ReconcilePlan {
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let wanted = 0;
  let scheduled = 0;
  let pastEvents = 0;
  for (const event of events) {
    wanted += computeAlarmTimes(event, dayStart).length;
    scheduled += computeAlarmTimes(event, now).length;
    if (isPastEvent(event, now) && computeAlarmTimes(event, dayStart).length === 0) {
      pastEvents += 1;
    }
  }
  return { wanted, scheduled, skippedPast: wanted - scheduled, pastEvents };
}

/** Schedules one alarm notification; returns the OS notification id. */
async function scheduleOneAlarm(
  native: NativeModules,
  event: ScheduleEvent,
  alarm: AlarmSetting,
  at: Date,
): Promise<string> {
  return native.Notifications.scheduleNotificationAsync({
    content: {
      title: event.title,
      body: `Alarm — ${formatTime12h(event.startTime)} · ${alarmLabel(alarm.offsetMinutes)}`,
      // Ringtone choice is stored on the alarm; the channel sound is
      // 'default' until a custom sound file is bundled (future work).
      sound: 'default',
    },
    trigger: { type: native.Notifications.SchedulableTriggerInputTypes.DATE, date: at },
  });
}

/**
 * Schedules one local notification per enabled alarm, at its computed
 * time. Returns a truthful outcome: 'denied' when permission is not
 * granted (nothing scheduled), 'failed' when scheduling — or recording
 * the ids — fails, 'ok' with the count scheduled. Past times are
 * counted in `skippedPast`, never silently dropped. No-op on web
 * ('denied').
 */
export async function scheduleEventAlarms(event: ScheduleEvent): Promise<ScheduleOutcome> {
  const plan = planReconciliation([event]);
  let granted = false;
  const ids: string[] = [];
  try {
    const native = await getNativeModules();
    if (native.Platform.OS === 'web') {
      return summariseScheduling({ granted: false, scheduled: 0, skippedPast: plan.skippedPast, pastEvents: plan.pastEvents });
    }
    granted = await hasPermission(native);
    if (!granted) {
      return summariseScheduling({ granted: false, scheduled: 0, skippedPast: plan.skippedPast, pastEvents: plan.pastEvents });
    }
    await ensureAlarmChannel(native);
    for (const { alarm, at } of computeAlarmTimes(event)) {
      ids.push(await scheduleOneAlarm(native, event, alarm, at));
    }
    const mapOk = await recordEventIds(event.id, ids);
    if (!mapOk) {
      return summarisePartialFailure({ granted, scheduled: ids.length, skippedPast: plan.skippedPast });
    }
    return summariseScheduling({ granted, scheduled: ids.length, skippedPast: plan.skippedPast, pastEvents: plan.pastEvents });
  } catch (error) {
    // Best-effort: record any ids scheduled before the failure, so a
    // later cancel or reconcile can remove them instead of leaving
    // orphaned alarms ringing with no record.
    if (ids.length > 0) {
      await recordEventIds(event.id, ids).catch(() => undefined);
    }
    return summarisePartialFailure({ granted, scheduled: ids.length, skippedPast: plan.skippedPast });
  }
}

/** Cancels every scheduled notification for an event. Safe no-op if none. */
export async function cancelEventAlarms(event: ScheduleEvent): Promise<void> {
  try {
    const native = await getNativeModules();
    if (native.Platform.OS === 'web') return;
    await runExclusive(async () => {
      const map = await readIdMap();
      const ids = map[event.id] ?? [];
      for (const id of ids) {
        try {
          await native.Notifications.cancelScheduledNotificationAsync(id);
        } catch {
          // One stale id must not block the rest.
        }
      }
      delete map[event.id];
      await writeIdMap(map);
    });
  } catch {
    // Never throw to the UI.
  }
}

/**
 * Reconciles the OS schedule with the stored events, in one pass:
 * cancels every id in the stored id-map, schedules fresh from the
 * expanded `computeAlarmTimes` for all events, then writes the fresh
 * id-map — the whole pass inside the shared write queue, so no
 * concurrent schedule/cancel can interleave a stale map. Idempotent:
 * a restart never duplicates, and an OS-cleared schedule is rebuilt.
 */
export async function reconcileAlarms(events: ScheduleEvent[]): Promise<ScheduleOutcome> {
  const plan = planReconciliation(events);
  let granted = false;
  try {
    const native = await getNativeModules();
    if (native.Platform.OS === 'web') {
      return summariseScheduling({ granted: false, scheduled: 0, skippedPast: plan.skippedPast, pastEvents: plan.pastEvents });
    }
    granted = await hasPermission(native);
    if (!granted) {
      return summariseScheduling({ granted: false, scheduled: 0, skippedPast: plan.skippedPast, pastEvents: plan.pastEvents });
    }
    await ensureAlarmChannel(native);
    let scheduled = 0;
    let partialFailed = false;
    // In-flight event tracking for the catch below: `event` and `ids`
    // are const inside the loop body and out of scope in the catch, so
    // these hoisted variables carry the partial ids at throw time.
    let inFlightEventId: string | null = null;
    let inFlightIds: string[] = [];
    await runExclusive(async () => {
      const staleMap = await readIdMap();
      for (const ids of Object.values(staleMap)) {
        for (const id of ids) {
          try {
            await native.Notifications.cancelScheduledNotificationAsync(id);
          } catch {
            // One stale id must not block the rest.
          }
        }
      }
      // Heal orphans: cancel any OS id with no map record, best-effort
      // per id. Read after the stale cancel (so already-cancelled ids
      // are not mistaken for orphans) and before scheduling fresh (so
      // fresh ids are never in the read set).
      const osIds = await getOsScheduledNotificationIds();
      for (const id of findOrphanIds(osIds, staleMap)) {
        try {
          await native.Notifications.cancelScheduledNotificationAsync(id);
        } catch {
          // One stale id must not block the rest.
        }
      }
      const freshMap: EventNotificationIds = {};
      try {
        for (const event of events) {
          const ids: string[] = [];
          inFlightEventId = event.id;
          inFlightIds = ids;
          for (const { alarm, at } of computeAlarmTimes(event)) {
            ids.push(await scheduleOneAlarm(native, event, alarm, at));
          }
          freshMap[event.id] = ids;
          scheduled += ids.length;
        }
        const mapOk = await writeIdMap(freshMap);
        if (!mapOk) {
          throw new Error('Failed to record scheduled notification ids');
        }
      } catch {
        // A throw mid-loop leaves OS notifications with no record unless
        // the partial map is written back now: events completed before
        // the throw keep their ids, and the in-flight event's partial
        // ids are included too, so a later cancel or reconcile can
        // remove them instead of leaving orphaned alarms ringing.
        // Best-effort, inside the same queue block — never rethrows,
        // and never a nested runExclusive.
        const mergedMap =
          inFlightEventId !== null
            ? withPartialEventIds(freshMap, inFlightEventId, inFlightIds)
            : freshMap;
        // Only ids the loop never counted: a throw at the final write
        // (after the loop) already has this event's ids in `scheduled`.
        scheduled += unrecordedPartialCount(freshMap, inFlightEventId, inFlightIds);
        await writeIdMap(mergedMap);
        partialFailed = true;
      }
    });
    if (partialFailed) {
      return summarisePartialFailure({ granted, scheduled, skippedPast: plan.skippedPast });
    }
    return summariseScheduling({ granted, scheduled, skippedPast: plan.skippedPast, pastEvents: plan.pastEvents });
  } catch (error) {
    return summariseScheduling({ granted, scheduled: 0, skippedPast: plan.skippedPast, pastEvents: plan.pastEvents, error });
  }
}

/** Schedules a single snoozed re-ring `minutes` from now. */
export async function scheduleSnooze(
  event: ScheduleEvent,
  alarm: AlarmSetting,
  minutes: number,
): Promise<void> {
  try {
    const native = await getNativeModules();
    if (native.Platform.OS === 'web') return;
    if (!(await hasPermission(native))) return;
    await ensureAlarmChannel(native);
    await native.Notifications.scheduleNotificationAsync({
      content: {
        title: event.title,
        body: `Alarm — ${formatTime12h(event.startTime)} · snoozed ${minutes} min`,
        sound: 'default',
      },
      trigger: {
        type: native.Notifications.SchedulableTriggerInputTypes.DATE,
        date: new Date(Date.now() + minutes * 60_000),
      },
    });
  } catch {
    // Never throw to the UI.
  }
}
