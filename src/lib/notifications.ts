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
import { computeAlarmTimes, hasFutureOccurrence } from './alarmTimes';
import { MS_PER_MINUTE, RECONCILE_BRIDGE_CONCURRENCY, RECONCILE_CHUNK_EVENTS } from './constants';
import { formatTime12h } from './parseSchedule';
import { recordSchedulingOutcome } from './outcomeLog';
import { MAX_SNOOZE_MINUTES } from './validateEvent';
import { runExclusive } from './storage';
import { withTimeout } from './withTimeout';
import { alarmLabel } from './types';
import type { AlarmSetting, ScheduleEvent } from './types';

export const ALARM_CHANNEL_ID = 'alarms';
export const NOTIFICATION_IDS_KEY = '@schedule-alarm/notification-ids/v1';

/**
 * Bound for every native notification-bridge call (R7-W14): 3 s, below
 * the 5 s write-queue watchdog, so a hung bridge call is ended by the
 * timeout — not the watchdog — and the queue entry rejects so the
 * chain can advance per T6.
 */
export const BRIDGE_TIMEOUT_MS = 3_000;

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

/**
 * Cached lazy loader (R5-A8/W55): loads once, and resets the cache on
 * rejection — a transient load failure must not poison the session, so
 * the next attempt retries instead of reusing the rejection. Exported
 * for the unit test, which drives it with an injected loader (the real
 * loader below passes the native imports; no bridge is mocked).
 */
export function createCachedLoader<T>(load: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | null = null;
  return () => {
    cached ??= load();
    void cached.catch(() => {
      cached = null;
    });
    return cached;
  };
}

const loadNativeModules = createCachedLoader(async (): Promise<NativeModules> => {
  const [Notifications, reactNative] = await Promise.all([
    import('expo-notifications'),
    import('react-native'),
  ]);
  return { Notifications, Platform: reactNative.Platform };
});

function getNativeModules(): Promise<NativeModules> {
  return loadNativeModules();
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
 * returned unchanged. R5-A10 (S7): an id already in the map is the
 * first copy's entry — a second iteration for the same id never
 * overwrites it.
 */
export function withPartialEventIds(
  map: EventNotificationIds,
  eventId: string,
  ids: string[],
): EventNotificationIds {
  if (ids.length === 0) return map;
  if (Object.prototype.hasOwnProperty.call(map, eventId)) return map;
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
 * Pure dirty-check for a reconcile pass (R5-A7/W31): true when the pass
 * has anything to do — an OS id with no map record (orphan), a recorded
 * id missing from the OS (stale), a map entry for a deleted event, or
 * any event whose recorded count differs from what the plan wants
 * (missing or extra recordings). False means the OS list, the map, and
 * the plan already agree, so the pass can return without the
 * cancel/schedule loops. The single OS read-back that feeds this check
 * is the only bridge call a clean pass makes (S3: no second read-back
 * inside the pass).
 */
export function reconcileIsDirty(
  osIds: string[],
  map: EventNotificationIds,
  events: ScheduleEvent[],
  now: Date = new Date(),
): boolean {
  const osSet = new Set(osIds);
  const mappedSet = new Set(Object.values(map).flat());
  if (osSet.size !== mappedSet.size) return true;
  for (const id of osSet) {
    if (!mappedSet.has(id)) return true;
  }
  const eventIds = new Set(events.map((event) => event.id));
  for (const key of Object.keys(map)) {
    if (!eventIds.has(key)) return true;
  }
  for (const event of events) {
    if ((map[event.id] ?? []).length !== computeAlarmTimes(event, now).length) return true;
  }
  return false;
}

/**
 * Pure orphan diff: returns every OS scheduled notification id that
 * appears in no value of the stored id-map. Every notification this
 * app creates is an alarm id, so there is no legitimate unknown id to
 * preserve — an id with no map record is an orphan to cancel.
 * Ids in `inFlightIds` — produced by the OS for a save whose queue
 * entry has not recorded them yet — are live, never orphans (R5-A1):
 * healing them would cancel an alarm the save is about to record.
 */
export function findOrphanIds(
  osIds: string[],
  map: EventNotificationIds,
  inFlightIds: string[] = [],
): string[] {
  const known = new Set(Object.values(map).flat());
  const inFlight = new Set(inFlightIds);
  return osIds.filter((id) => !known.has(id) && !inFlight.has(id));
}

/**
 * OS read-back seam: returns the identifiers of every notification
 * currently scheduled in the OS. Throws on any error (R5-A2) — a
 * failure is surfaced to the caller, never swallowed into `[]`,
 * because `[]` means "nothing scheduled" and would let reconcile heal
 * live alarms it cannot see. `[]` on web only (no OS schedule there).
 * Not called from any node test except the surfacing test (the native
 * import itself rejects under node — the bridge boundary). The optional
 * `injected` parameter is the test seam (same shape as
 * `requestAlarmPermissionsDetailed`); production callers omit it.
 */
export async function getOsScheduledNotificationIds(
  injected?: NativeModules,
): Promise<string[]> {
  const native = injected ?? (await getNativeModules());
  if (native.Platform.OS === 'web') return [];
  const list = await withTimeout(
    native.Notifications.getAllScheduledNotificationsAsync(),
    BRIDGE_TIMEOUT_MS,
    'getAllScheduledNotificationsAsync',
  );
  return list.map((n) => n.identifier);
}

/**
 * Outcome of reading the stored id-map (R5-A5). `'ok'` carries the
 * (sanitised) map; `'unreadable'` means the stored JSON is unparseable
 * or the read itself threw — the caller must heal via the OS read-back
 * before acting, and must never silently treat it as an empty map: an
 * empty map would orphan every live alarm the corrupt record used to
 * cover. `repaired` says sanitising dropped something, so the caller
 * writes the repaired map back.
 */
export type IdMapRead =
  | { status: 'ok'; map: EventNotificationIds; repaired: boolean }
  | { status: 'unreadable' };

/** Pure id-map parse: the tested seam for R5-A5. Never throws. */
export function parseIdMap(raw: string | null): IdMapRead {
  if (!raw) return { status: 'ok', map: {}, repaired: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'unreadable' };
  }
  const clean = sanitizeIdMap(parsed);
  return { status: 'ok', map: clean, repaired: JSON.stringify(clean) !== JSON.stringify(parsed) };
}

export async function readIdMap(): Promise<IdMapRead> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(NOTIFICATION_IDS_KEY);
  } catch {
    return { status: 'unreadable' };
  }
  const result = parseIdMap(raw);
  if (result.status === 'ok' && result.repaired) {
    // Sanitizing dropped something: write the repaired map back so
    // the corrupt entries are gone for good. Best-effort, never throws.
    // Never on 'unreadable': an unreadable map is never cleared.
    await writeIdMap(result.map);
  }
  return result;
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

async function ensureAlarmChannel(native: NativeModules): Promise<boolean> {
  if (native.Platform.OS !== 'android') return true;
  try {
    await withTimeout(
      native.Notifications.setNotificationChannelAsync(ALARM_CHANNEL_ID, {
        name: 'Alarms',
        importance: native.Notifications.AndroidImportance.MAX,
        sound: 'default',
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#E8A33D',
        // Requests DND bypass; the OS only honours it once the user grants
        // Do Not Disturb access to the app in system settings.
        bypassDnd: true,
      }),
      BRIDGE_TIMEOUT_MS,
      'setNotificationChannelAsync',
    );
    return true;
  } catch {
    // R5-A8 (W56): channel setup failing must not crash scheduling —
    // but the caller now surfaces it in the outcome instead of
    // silently succeeding.
    return false;
  }
}

/** Permission outcome (R5-A8/S68): a throw is `transient`, never
 * `false`-as-denied — the caller must retry, not go change settings. */
export type PermissionStatus = 'granted' | 'denied' | 'transient';

export async function checkPermission(native: NativeModules): Promise<PermissionStatus> {
  try {
    const { status } = await withTimeout(
      native.Notifications.getPermissionsAsync(),
      BRIDGE_TIMEOUT_MS,
      'getPermissionsAsync',
    );
    return status === 'granted' ? 'granted' : 'denied';
  } catch {
    return 'transient';
  }
}

async function hasPermission(native: NativeModules): Promise<boolean> {
  return (await checkPermission(native)) === 'granted';
}

/** Asks the user for notification permission. Returns the detailed
 * outcome (R9-W9): `'granted'` only when the OS says granted,
 * `'denied'` only when the OS/dialog says denied, `'transient'` when
 * the bounded silent read times out or throws before any answer — a
 * transient failure is never a denial, so the caller may ask again.
 * Only the silent permission read is bounded (R8-W3): the system dialog
 * may take the user longer than BRIDGE_TIMEOUT_MS to answer, so the
 * request stays raw and is never cut off. The optional `injected`
 * parameter is the test seam (same shape as checkPermission(native));
 * production callers omit it and the lazy loader runs. */
export async function requestAlarmPermissionsDetailed(
  injected?: NativeModules,
): Promise<PermissionStatus> {
  try {
    const native = injected ?? (await getNativeModules());
    if (native.Platform.OS === 'web') return 'denied';
    const current = await withTimeout(
      native.Notifications.getPermissionsAsync(),
      BRIDGE_TIMEOUT_MS,
      'getPermissionsAsync',
    );
    if (current.status === 'granted') return 'granted';
    const requested = await native.Notifications.requestPermissionsAsync();
    return requested.status === 'granted' ? 'granted' : 'denied';
  } catch {
    return 'transient';
  }
}

/** Boolean wrapper for `requestAlarmPermissionsDetailed`: true only
 * on `'granted'`. Kept for its existing callers (Home permission
 * card); new callers that must tell transient from denied use the
 * detailed function. */
export async function requestAlarmPermissions(injected?: NativeModules): Promise<boolean> {
  return (await requestAlarmPermissionsDetailed(injected)) === 'granted';
}

/** Truthful outcome of a scheduling attempt: what happened, how many
 * notifications were actually scheduled, and how many wanted alarms had
 * already passed their ring time. */
export type ScheduleOutcome = {
  status: 'ok' | 'denied' | 'failed';
  scheduled: number;
  skippedPast: number;
  /** Wholly-past events seen in this pass (R5-A4: reported whenever
   * non-zero, not only when nothing scheduled). */
  pastEvents?: number;
  /** The OS read-back threw, so the pass ran on unknown state (R5-A2). */
  readBackFailed?: boolean;
  /** Total pending OS notifications seen by the read-back (R5-A2/S9). */
  osPendingCount?: number;
  /** The id-map write failed, so scheduled ids were never recorded
   * (R5-A3): the reported `scheduled` count is 0 for those ids. */
  mapWriteFailed?: boolean;
  /** The alarm channel could not be set up (R5-A8/W56): scheduling
   * went ahead, but the outcome says so instead of silent success. */
  channelFailed?: boolean;
  /** The permission check itself threw (R5-A8/S68): transient, not a
   * denial — retry instead of sending the user to Settings. */
  permissionTransient?: boolean;
  /** The stored id-map was unreadable (R6-W5): the single-event path
   * failed truthfully instead of cancelling all OS alarms — only a
   * reconcile heals that way. */
  idMapUnreadable?: boolean;
  /** The ids this pass scheduled but the id-map write never recorded
   * (R7-W7/D7): `scheduled` still reports 0 for them — only recorded
   * ids count — but the caller cancels exactly these ids directly via
   * the native bridge, since no map-based path can see them. */
  unrecordedIds?: string[];
};

/**
 * User-facing copy for a scheduling outcome (R5-C5/S13): one place
 * owns the message, so the Alert in App and the status banner say the
 * same true thing. `null` means nothing to tell the user (ok). A
 * partial failure — `scheduled > 0` with status `'failed'` — says
 * "some alarms are set", never "none set" and never "all set".
 */
export function schedulingOutcomeCopy(
  outcome: ScheduleOutcome,
): { title: string; message: string } | null {
  if (outcome.status === 'ok') return null;
  if (outcome.status === 'denied') {
    return {
      title: 'Alarm not set',
      message: 'Alarms are off — notifications are denied. Turn them on in Settings, then try again.',
    };
  }
  if (outcome.scheduled > 0) {
    return {
      title: 'Some alarms set',
      message: 'Some alarms are set, but not all of them — try again.',
    };
  }
  return {
    title: 'Alarm not set',
    message: 'An alarm could not be scheduled — try again.',
  };
}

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
  /** R5-A2: the OS read-back failed — the outcome is 'failed' and
   * nothing may be relied on as scheduled. */
  readBackFailed?: boolean;
  /** R5-A2/S9: total pending OS notifications from the read-back. */
  osPendingCount?: number;
  /** R5-A8/S68: how the permission check resolved — `transient` is a
   * retryable failure, never a denial. */
  permissionStatus?: PermissionStatus;
  /** R5-A8/W56: the alarm channel could not be set up. */
  channelFailed?: boolean;
}): ScheduleOutcome {
  const withCount = (outcome: ScheduleOutcome): ScheduleOutcome => {
    // Optional fields are only attached when measured, so existing
    // exact-shape assertions on the base outcome keep passing.
    if (args.osPendingCount !== undefined) outcome.osPendingCount = args.osPendingCount;
    // R5-A4: the past-event count is reported whenever it is non-zero,
    // not only when nothing scheduled — a live schedule must not mask
    // the past events in the same pass.
    if ((args.pastEvents ?? 0) > 0) outcome.pastEvents = args.pastEvents;
    if (args.channelFailed) outcome.channelFailed = true;
    return outcome;
  };
  if (args.error !== undefined) {
    return withCount({ status: 'failed', scheduled: 0, skippedPast: args.skippedPast });
  }
  if (args.readBackFailed) {
    return withCount({
      status: 'failed',
      scheduled: 0,
      skippedPast: args.skippedPast,
      readBackFailed: true,
    });
  }
  if (args.permissionStatus === 'transient') {
    return withCount({
      status: 'failed',
      scheduled: 0,
      skippedPast: args.skippedPast,
      permissionTransient: true,
    });
  }
  if (!args.granted) {
    return withCount({ status: 'denied', scheduled: 0, skippedPast: args.skippedPast });
  }
  if (args.scheduled === 0 && (args.skippedPast > 0 || (args.pastEvents ?? 0) > 0)) {
    return withCount({ status: 'failed', scheduled: 0, skippedPast: args.skippedPast });
  }
  return withCount({ status: 'ok', scheduled: args.scheduled, skippedPast: args.skippedPast });
}

/**
 * Pure count rule for a failed id-map write (R5-A3): ids that were
 * scheduled but never recorded count as 0 — only recorded ids may be
 * reported as scheduled. A successful write reports the ids as-is.
 */
export function reportedPartialCount(scheduled: number, mapWriteOk: boolean): number {
  return mapWriteOk ? scheduled : 0;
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
  /** R5-A3: the (catch-path) map write-back failed, so the ids in
   * `scheduled` were never recorded — the caller already downgraded
   * the count to 0 via `reportedPartialCount`; the flag says why. */
  mapWriteFailed?: boolean;
  /** R5-A8/W56: the alarm channel could not be set up. */
  channelFailed?: boolean;
  /** R6-W5: the stored id-map was unreadable, so the single-event
   * path failed without cancelling any OS alarm. */
  idMapUnreadable?: boolean;
  /** R7-W7/D7: ids that were scheduled but never recorded (the map
   * write failed) — the caller cancels these directly by id. */
  unrecordedIds?: string[];
}): ScheduleOutcome {
  const outcome: ScheduleOutcome = {
    status: 'failed',
    scheduled: args.scheduled,
    skippedPast: args.skippedPast,
  };
  if (args.mapWriteFailed) outcome.mapWriteFailed = true;
  if (args.channelFailed) outcome.channelFailed = true;
  if (args.idMapUnreadable) outcome.idMapUnreadable = true;
  if (args.unrecordedIds !== undefined) outcome.unrecordedIds = args.unrecordedIds;
  return outcome;
}

/**
 * Pure heal-scope policy (R6-W5): on an unreadable id-map, a
 * single-event path must NOT cancel all OS alarms — it owns one event
 * and cannot rebuild the others, so it fails truthfully instead. Only
 * a reconcile, which owns all events and rebuilds all of them, heals
 * by cancelling all OS alarms. Both single-event call sites consult
 * this helper; the reconcile heal is unchanged.
 */
export function shouldCancelAllOnUnreadableMap(scope: 'single-event' | 'reconcile'): boolean {
  return scope === 'reconcile';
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
  /** Events with at least one enabled alarm and zero future alarm
   * times — wholly past (R6-W2: a same-day event whose ring times all
   * passed counts here, even though its times are in the window). */
  pastEvents: number;
}

/** Pure plan for one event (R5-A9/S2/S42): exactly ONE expansion —
 * the forward-window list from the start of today. `scheduled` is
 * filtered from that same list (ring time after `now`), never a second
 * expansion, and `pastEvent` is derived from those two counts plus
 * `hasFutureOccurrence` — a far-future repeating event has zero
 * scheduled alarms inside the window but is not past (R8 W6).
 * Alarms whose ring time fell before today started belong to
 * yesterday's plan, not this window's, so they are not counted. */
export interface EventPlan {
  /** Alarms the forward window wants (scheduled + skipped-past). */
  wanted: number;
  /** Alarms still in the future, so actually schedulable. */
  scheduled: number;
  /** True when the event has at least one enabled alarm, zero future
   * alarm times inside the window, AND no future ring time ever —
   * wholly past (R6-W2). A far-future repeating event is not past
   * (R8 W6). */
  pastEvent: boolean;
}

export function planOneEvent(event: ScheduleEvent, now: Date = new Date()): EventPlan {
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const times = computeAlarmTimes(event, dayStart);
  const scheduled = times.filter(({ at }) => at.getTime() > now.getTime()).length;
  const hasEnabledAlarm = event.alarms.some((alarm) => alarm.enabled);
  return {
    wanted: times.length,
    scheduled,
    pastEvent: hasEnabledAlarm && scheduled === 0 && !hasFutureOccurrence(event, now),
  };
}

/**
 * Pure plan for one reconcile pass: the sum of one `planOneEvent` per
 * event. `skippedPast` is wanted minus scheduled.
 */
export function planReconciliation(
  events: ScheduleEvent[],
  now: Date = new Date(),
): ReconcilePlan {
  let wanted = 0;
  let scheduled = 0;
  let pastEvents = 0;
  for (const event of events) {
    const one = planOneEvent(event, now);
    wanted += one.wanted;
    scheduled += one.scheduled;
    if (one.pastEvent) pastEvents += 1;
  }
  return { wanted, scheduled, skippedPast: wanted - scheduled, pastEvents };
}

/** Schedules one alarm notification; returns the OS notification id.
 * Exported for the unit test, which drives it with a fake native (the
 * real bridge is never mocked) — the public schedule paths load the
 * native modules themselves and cannot take a fake. */
export async function scheduleOneAlarm(
  native: NativeModules,
  event: ScheduleEvent,
  alarm: AlarmSetting,
  at: Date,
): Promise<string> {
  // R8-W4: withTimeout bounds the WAIT, not the native call — a call
  // that lands after the timeout already won still returns an id, and
  // that id would ring unrecorded (and a user re-toggle would then
  // double-ring). The race below stays the timeout signal; this handler
  // cancels a late-landed id the moment its native call resolves, so
  // no phantom ring survives. A late rejection stays swallowed (the
  // existing withTimeout behaviour). The timed-out caller still gets
  // the timeout rejection and the id is still excluded from the
  // recorded ids/map — the cancellation is the only change.
  const nativeCall = native.Notifications.scheduleNotificationAsync({
    content: {
      title: event.title,
      body: `Alarm — ${formatTime12h(event.startTime)} · ${alarmLabel(alarm.offsetMinutes)}`,
      // Ringtone choice is stored on the alarm; the channel sound is
      // 'default' until a custom sound file is bundled (future work).
      sound: 'default',
    },
    trigger: { type: native.Notifications.SchedulableTriggerInputTypes.DATE, date: at },
  });
  let timedOut = false;
  void nativeCall.then(
    (id) => {
      if (timedOut) {
        // Best-effort: cancelNotificationIds never throws, and the
        // void keeps this handler from rejecting into the caller.
        void cancelNotificationIds(native, [id]);
      }
    },
    () => undefined,
  );
  try {
    return await withTimeout(nativeCall, BRIDGE_TIMEOUT_MS, 'scheduleNotificationAsync');
  } catch (error) {
    timedOut = true;
    throw error;
  }
}

/**
 * The one cancel loop (R5-A6/S45): cancels each id, best-effort per id
 * — one stale id must not block the rest. Every cancel site calls this
 * instead of carrying its own copy of the loop. R7-W15: the ids cancel
 * in parallel — each keeps its own 3 s bound (T7) and its own
 * try/catch, so one slow or stale id never holds the rest.
 */
async function cancelNotificationIds(native: NativeModules, ids: string[]): Promise<void> {
  await Promise.all(
    ids.map(async (id) => {
      try {
        await withTimeout(
          native.Notifications.cancelScheduledNotificationAsync(id),
          BRIDGE_TIMEOUT_MS,
          'cancelScheduledNotificationAsync',
        );
      } catch {
        // One stale id must not block the rest.
      }
    }),
  );
}

/**
 * Cancels the ids recorded for one event and drops its map entry.
 * Caller holds the shared queue and writes the map afterwards — never
 * a nested `runExclusive`.
 */
async function cancelRecordedIdsLocked(
  native: NativeModules,
  map: EventNotificationIds,
  eventId: string,
): Promise<void> {
  await cancelNotificationIds(native, map[eventId] ?? []);
  delete map[eventId];
}

/**
 * Heals orphans, schedules fresh ids for one event, and writes the map.
 * Caller holds the shared queue and passes a readable map. Returns
 * whether the map write succeeded. The ids scheduled in this entry are
 * passed as in-flight to the orphan diff, never orphans (R5-A1).
 */
async function scheduleFreshLocked(
  native: NativeModules,
  event: ScheduleEvent,
  map: EventNotificationIds,
  ids: string[],
): Promise<boolean> {
  // S11: heal on the save path too — an orphan left by a crashed save
  // is cancelled here, before fresh ids are scheduled. Permission was
  // already checked by the caller, so healing never runs while denied.
  const osIds = await getOsScheduledNotificationIds();
  await cancelNotificationIds(native, findOrphanIds(osIds, map, ids));
  // R7-W15: one event's alarms schedule in parallel — each call keeps
  // its 3 s bound (T7). Every call settles before any failure is
  // reported (allSettled, never Promise.all): a single rejection must
  // not cancel the others, and the ids that did land are collected
  // first so the caller's catch can record them as partial ids.
  const times = computeAlarmTimes(event);
  const results = await Promise.allSettled(
    times.map(({ alarm, at }) => scheduleOneAlarm(native, event, alarm, at)),
  );
  for (const result of results) {
    if (result.status === 'fulfilled') ids.push(result.value);
  }
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
  map[event.id] = ids;
  return writeIdMap(map);
}

/**
 * Schedules one local notification per enabled alarm, at its computed
 * time. Returns a truthful outcome: 'denied' when permission is not
 * granted (nothing scheduled), 'failed' when scheduling — or recording
 * the ids — fails, 'ok' with the count scheduled. Past times are
 * counted in `skippedPast`, never silently dropped. No-op on web
 * ('denied').
 *
 * `cancelFirst` (R5-A6/W22) makes this a reschedule: the event's old
 * ids are cancelled inside the SAME queue entry as the fresh schedule,
 * so no second reschedule can interleave between cancel and schedule.
 */
async function scheduleWithOptionalCancel(
  event: ScheduleEvent,
  cancelFirst: boolean,
): Promise<ScheduleOutcome> {
  let granted = false;
  let channelFailed = false;
  // R5-A9: the plan's skipped-past count, hoisted so the catch below
  // can report it when the plan was computed — 0 when the plan never
  // ran (denied/transient return before any expansion, S4).
  let skippedPast = 0;
  const ids: string[] = [];
  // R6-W4: hoisted so the outer catch can report them — set when the
  // queue entry itself recorded the partial ids of a mid-loop throw.
  // `recordedInQueue` says the record happened inside the entry;
  // `queueRecordOk` says it actually landed (an unrecorded partial
  // set counts as 0, like any failed map write).
  let recordedInQueue = false;
  let queueRecordOk = false;
  try {
    const native = await getNativeModules();
    if (native.Platform.OS === 'web') {
      return summariseScheduling({ granted: false, scheduled: 0, skippedPast: 0 });
    }
    // R5-A8 (S68): a throwing permission check is transient, never
    // denied — the outcome says retry, not "go to Settings".
    const permission = await checkPermission(native);
    if (permission === 'transient') {
      return summariseScheduling({
        granted: false,
        scheduled: 0,
        skippedPast: 0,
        permissionStatus: 'transient',
      });
    }
    granted = permission === 'granted';
    if (!granted) {
      return summariseScheduling({ granted: false, scheduled: 0, skippedPast: 0 });
    }
    // R5-A9: the plan is computed once, after the permission check,
    // inside the try — denied never pays for plan expansion (S4), and
    // a throwing plan lands in the catch below as a failed outcome
    // (S28) instead of escaping.
    const plan = planReconciliation([event]);
    skippedPast = plan.skippedPast;
    channelFailed = !(await ensureAlarmChannel(native));
    // R5-A1: the whole schedule loop — heal, schedule, record — runs
    // inside one shared-queue entry (the same queue reconcile uses),
    // so no reconcile can interleave between scheduling an id and
    // recording it and heal it as an orphan. Never a nested
    // runExclusive: the map is read/written directly inside this entry.
    let mapOk = false;
    // R6-W5: set when the stored id-map was unreadable — the
    // single-event path fails truthfully below instead of healing.
    let idMapUnreadable = false;
    await runExclusive(async () => {
      const read = await readIdMap();
      let map: EventNotificationIds;
      if (read.status === 'unreadable') {
        // R6-W5: fail truthfully, heal only in reconcile — a
        // single-event path must NOT cancel all OS alarms on an
        // unreadable map (see shouldCancelAllOnUnreadableMap): the
        // stored record is gone, so every OS id is unattributable,
        // and cancelling them all would silence other events the
        // next reconcile has to rebuild. No OS call is made here.
        if (!shouldCancelAllOnUnreadableMap('single-event')) {
          idMapUnreadable = true;
          return;
        }
        await cancelNotificationIds(native, await getOsScheduledNotificationIds());
        map = {};
      } else {
        map = read.map;
        if (cancelFirst) {
          await cancelRecordedIdsLocked(native, map, event.id);
        }
      }
      try {
        mapOk = await scheduleFreshLocked(native, event, map, ids);
      } catch (error) {
        // R6-W4: a mid-loop throw leaves OS ids with no record unless
        // they are written back HERE, inside this same queue entry —
        // the old outer-catch record raced a reconcile heal that
        // could cancel them as orphans first. Write into the
        // already-loaded map with the raw writeIdMap (verified
        // queue-free); never the queueing record helper here — it
        // queues, and a nested runExclusive deadlocks. Rethrow so
        // the outer catch reports the failure; it records nothing.
        if (ids.length > 0) {
          map[event.id] = ids;
          queueRecordOk = await writeIdMap(map);
        }
        recordedInQueue = true;
        mapOk = false;
        throw error;
      }
    });
    if (idMapUnreadable) {
      // R6-W5: the schedule never ran and no OS alarm was cancelled
      // — the outcome says the map was unreadable, so the caller
      // reports failure instead of silent success. The next
      // reconcile heals (cancels all OS alarms and rebuilds).
      return summarisePartialFailure({
        granted,
        scheduled: 0,
        skippedPast: plan.skippedPast,
        idMapUnreadable: true,
        channelFailed: channelFailed ? true : undefined,
      });
    }
    if (!mapOk) {
      // R5-A3: the ids were scheduled but never recorded — report 0,
      // not `ids.length`, with the distinct reason. The next save
      // retries, and its heal step (above) cancels this unrecorded set
      // first (S12), so the retry cannot duplicate.
      // R7-W7: the ids travel on the outcome as `unrecordedIds`, so
      // the rollback can cancel them directly by id — no map-based
      // path can see them.
      return summarisePartialFailure({
        granted,
        scheduled: reportedPartialCount(ids.length, mapOk),
        skippedPast: plan.skippedPast,
        mapWriteFailed: true,
        unrecordedIds: ids,
        channelFailed: channelFailed ? true : undefined,
      });
    }
    return summariseScheduling({
      granted,
      scheduled: ids.length,
      skippedPast: plan.skippedPast,
      pastEvents: plan.pastEvents,
      channelFailed: channelFailed ? true : undefined,
    });
  } catch {
    // R6-W4: ids scheduled before a mid-loop throw were already
    // recorded inside the same queue entry (recordedInQueue) — this
    // catch records nothing: the old record call here raced a
    // reconcile heal. Failures from outside the queue entry
    // (permission/plan/channel) reach here with no ids scheduled, so
    // the reported count is 0. When the in-queue record failed, the
    // ids are unrecorded and the reported count is 0, not
    // `ids.length` (R5-A3).
    if (ids.length > 0 && recordedInQueue) {
      return summarisePartialFailure({
        granted,
        scheduled: reportedPartialCount(ids.length, queueRecordOk),
        skippedPast,
        mapWriteFailed: queueRecordOk ? undefined : true,
        // R7-W7: when the in-queue record failed, the ids are
        // unrecorded — they travel on the outcome so the rollback can
        // cancel them directly by id.
        unrecordedIds: queueRecordOk ? undefined : ids,
        channelFailed: channelFailed ? true : undefined,
      });
    }
    return summarisePartialFailure({
      granted,
      scheduled: 0,
      skippedPast,
      channelFailed: channelFailed ? true : undefined,
    });
  }
}

/** Schedules one event's alarms (see `scheduleWithOptionalCancel`).
 * The outcome is persisted as the last outcome (R5-E2/S10) and a
 * failure is logged (S39) — recording never throws, so it cannot
 * break the outcome the caller sees. */
export async function scheduleEventAlarms(event: ScheduleEvent): Promise<ScheduleOutcome> {
  const outcome = await scheduleWithOptionalCancel(event, false);
  await recordSchedulingOutcome(outcome);
  return outcome;
}

/**
 * Cancels an event's old alarms and schedules fresh ones, atomically:
 * cancel + schedule run inside one shared-queue entry, so no second
 * reschedule can interleave between them and orphan ids (R5-A6/W22).
 * App.tsx's `reschedule` calls this instead of cancel-then-schedule.
 */
export async function rescheduleEventAlarms(event: ScheduleEvent): Promise<ScheduleOutcome> {
  const outcome = await scheduleWithOptionalCancel(event, true);
  await recordSchedulingOutcome(outcome);
  return outcome;
}

/**
 * Result of cancelling one event's alarms (R7-W6/D6): `'ok'` when the
 * event's recorded alarms were cancelled (or there were none to
 * cancel); `'failed'` when the stored id-map was unreadable — the OS
 * alarms were left untouched, so the caller must say so instead of
 * reporting success. Never throws; the caller decides the user signal.
 */
export type CancelOutcome = {
  status: 'ok' | 'failed';
  idMapUnreadable?: boolean;
};

/** Cancels every scheduled notification for an event. Safe no-op if none.
 * Returns whether the cancel landed: an unreadable id-map is 'failed'
 * with the flag, never a silent no-op. The map is read BEFORE any
 * native call — the unreadable decision needs no bridge at all, and
 * when the map holds no entry for this event there is nothing to
 * cancel, so no native call is made either. */
export async function cancelEventAlarms(event: ScheduleEvent): Promise<CancelOutcome> {
  try {
    return await runExclusive(async (): Promise<CancelOutcome> => {
      const read = await readIdMap();
      if (read.status === 'unreadable') {
        // R6-W5: leave the OS untouched — a single-event cancel must
        // NOT cancel all OS alarms on an unreadable map (see
        // shouldCancelAllOnUnreadableMap): cancelling them all would
        // silence other events. The next granted reconcile heals it.
        if (!shouldCancelAllOnUnreadableMap('single-event')) {
          return { status: 'failed', idMapUnreadable: true };
        }
        // R5-A5: heal via the OS read-back before acting on the
        // unreadable map — but never while permission is denied: the
        // read-back cannot be trusted then, so leave the OS alone and
        // let the next granted reconcile heal it instead.
        const native = await getNativeModules();
        if (native.Platform.OS === 'web') return { status: 'failed', idMapUnreadable: true };
        if (!(await hasPermission(native))) return { status: 'failed', idMapUnreadable: true };
        await cancelNotificationIds(native, await getOsScheduledNotificationIds());
        await writeIdMap({});
        return { status: 'ok' };
      }
      const map = read.map;
      if (!Object.prototype.hasOwnProperty.call(map, event.id)) {
        // Nothing recorded for this event — nothing to cancel, and no
        // native call is needed to report that.
        return { status: 'ok' };
      }
      const native = await getNativeModules();
      if (native.Platform.OS === 'web') return { status: 'ok' };
      await cancelRecordedIdsLocked(native, map, event.id);
      await writeIdMap(map);
      return { status: 'ok' };
    });
  } catch {
    // Never throw to the UI.
    return { status: 'failed' };
  }
}

/**
 * Cancels OS notifications by id, directly — not via the stored
 * id-map (R7-W7/D7). For ids a failed map write never recorded: no
 * map-based path can see them, so the rollback cancels exactly these
 * ids here. Best-effort per id, like the map-based loop; never throws.
 * No-op on web and for an empty list.
 */
export async function cancelNotificationsByIds(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    const native = await getNativeModules();
    if (native.Platform.OS === 'web') return;
    await cancelNotificationIds(native, ids);
  } catch {
    // Never throw to the UI.
  }
}

/**
 * Counts the recorded ids in an id-map — the reported `scheduled`
 * count for a reconcile chunk (R9 W11): only ids in a map that was
 * actually written count (R5-A3).
 */
function countMapIds(map: EventNotificationIds): number {
  return Object.values(map).reduce((total, ids) => total + ids.length, 0);
}

/**
 * Writes back one reconcile chunk's partial id-map (R9 W11): the
 * chunk's entries are merged into the stored map — never an
 * overwrite — so a save or reschedule that landed between chunks
 * keeps its entry instead of being silently dropped by a later
 * chunk's write. Entries for events the pass no longer lists
 * (`goneKeys`, whose stale ids the setup entry already cancelled)
 * are dropped, so the map still converges to the current list.
 * An unreadable stored map falls back to the chunk map alone (the
 * old reconcile treated an unreadable map as `{}` the same way).
 * Returns whether the write landed (R5-A3: only recorded ids count).
 */
async function writeChunkMap(
  chunkMap: EventNotificationIds,
  goneKeys: string[],
): Promise<boolean> {
  const read = await readIdMap();
  if (read.status === 'unreadable') return writeIdMap(chunkMap);
  const merged: EventNotificationIds = { ...read.map };
  for (const key of goneKeys) delete merged[key];
  for (const [key, ids] of Object.entries(chunkMap)) merged[key] = ids;
  return writeIdMap(merged);
}

/**
 * Reconciles the OS schedule with the stored events, in chunks:
 * the setup entry plans once and heals orphans, then each chunk of
 * `RECONCILE_CHUNK_EVENTS` events is its own shared-queue entry
 * covering that chunk's cancel + schedule + partial id-map
 * write-back — the queue is released between chunks, so a save or
 * toggle issued mid-pass lands between chunks instead of blocking
 * behind the whole loop (R9 W11). The permission check and channel
 * setup run before the queue entries; the OS read-back for
 * orphan-healing runs inside the setup entry, and ids scheduled
 * inside a chunk entry are created after that read, so they are
 * never in the orphan set. Idempotent: a restart never duplicates,
 * and an OS-cleared schedule is rebuilt.
 *
 * R7-W2: the events are NOT passed in — they are read from `getEvents`
 * INSIDE the setup entry, after the pre-queue awaits above. A caller
 * that captured the list at call time would rebuild from a stale
 * snapshot: a toggle or save landing while this function awaits
 * permission/channel would be silently wiped, outcome 'ok'. Reading
 * inside the entry means the pass always rebuilds from the latest
 * events — the plan is computed from those fresh events, inside the
 * entry too, for the same reason.
 *
 * R9-W11: the plan is computed once, in the setup entry — a save that
 * lands between chunks is picked up by the NEXT pass, not this one.
 * No per-pass cap is enforced here (T12, blocked on the cap-policy
 * decision): a large pass still attempts every wanted schedule, but
 * in chunks, and the outcome counts only the ids that actually
 * landed and were recorded.
 *
 * The optional `injected` parameter is the test seam (same shape as
 * `requestAlarmPermissionsDetailed` / `scheduleOneAlarm`); production
 * callers omit it and the lazy loader runs.
 */
export async function reconcileAlarmsInner(
  getEvents: () => ScheduleEvent[],
  injected?: NativeModules,
): Promise<ScheduleOutcome> {
  let granted = false;
  let channelFailed: boolean;
  // R5-A9: the plan's counts, hoisted so the outer catch can report
  // them when the plan was computed — 0 when the plan never ran or
  // threw (S28: a throwing plan is a failed outcome, never a stale one).
  let skippedPast = 0;
  let pastEvents = 0;
  // R7-W2: the plan's scheduled count, hoisted with the rest — the
  // clean-pass outcome below reports it, and the plan now lives
  // inside the setup entry (see below).
  let plannedScheduled = 0;
  try {
    const native = injected ?? (await getNativeModules());
    if (native.Platform.OS === 'web') {
      return summariseScheduling({ granted: false, scheduled: 0, skippedPast: 0 });
    }
    // R5-A8 (S68): a throwing permission check is transient, never denied.
    const permission = await checkPermission(native);
    if (permission === 'transient') {
      return summariseScheduling({
        granted: false,
        scheduled: 0,
        skippedPast: 0,
        permissionStatus: 'transient',
      });
    }
    granted = permission === 'granted';
    if (!granted) {
      return summariseScheduling({ granted: false, scheduled: 0, skippedPast: 0 });
    }
    channelFailed = !(await ensureAlarmChannel(native));
    let scheduled = 0;
    let partialFailed = false;
    // R5-A7: set when the dirty-check finds nothing to do — the pass
    // returns the existing outcome without the cancel/schedule loops.
    let skippedClean = false;
    // R5-A3: set when a chunk's catch-path write-back returns false —
    // then only the ids recorded by earlier chunks count (see below).
    let catchMapWriteFailed = false;
    // R5-A2: a failed OS read-back aborts the pass before any cancel —
    // nothing is cancelled on unknown state — and the outcome says so.
    let readBackFailed = false;
    let osPendingCount: number | undefined;
    // In-flight event tracking for the chunk catch below: `event` and
    // `ids` are const inside the loop body and out of scope in the
    // catch, so these hoisted variables carry the partial ids at
    // throw time.
    let inFlightEventId: string | null = null;
    let inFlightIds: string[] = [];
    // R9-W11: chunked-pass state — the setup entry fixes the plan and
    // the stale map, the fresh map accumulates one chunk at a time,
    // and `recordedCount` is the ids actually recorded by a
    // successful write-back (only recorded ids are ever reported).
    let plannedEvents: ScheduleEvent[] = [];
    let staleMap: EventNotificationIds = {};
    let goneKeys: string[] = [];
    const freshMap: EventNotificationIds = {};
    let recordedCount = 0;
    let stopChunks = false;
    await runExclusive(async () => {
      // R7-W2: the events are read HERE, inside the entry — never
      // captured at call time — and the plan is built from them, so
      // the dirty-check and the schedule loop below both see the
      // latest events even when a toggle/save landed during the
      // pre-queue awaits above.
      const events = getEvents();
      const plan = planReconciliation(events);
      skippedPast = plan.skippedPast;
      pastEvents = plan.pastEvents;
      plannedScheduled = plan.scheduled;
      plannedEvents = events;
      const read = await readIdMap();
      // R5-A5: an unreadable map is `{}` here — every OS id is then an
      // orphan the heal below cancels, and the fresh schedule rebuilds
      // all events, so no live alarm is stranded. (Permission was
      // already checked above: denied returns before the queue, so
      // healing never runs while denied — the denied outcome notes it.)
      staleMap = read.status === 'ok' ? read.map : {};
      // Read the OS list FIRST, before cancelling anything: the
      // orphan-heal and the stale cancel both depend on knowing what
      // the OS actually holds.
      let osIds: string[];
      try {
        osIds = await getOsScheduledNotificationIds(injected);
      } catch {
        readBackFailed = true;
        return;
      }
      osPendingCount = osIds.length;
      // R5-A7: dirty-check — when the OS list, the map, and the plan
      // already agree, release the queue without the cancel/schedule
      // loops. The read-back above is the pass's only bridge call.
      if (!reconcileIsDirty(osIds, staleMap, events)) {
        skippedClean = true;
        return;
      }
      // Cancel the stale ids of map entries for events no longer
      // listed, and heal orphans: cancel any OS id with no map record,
      // best-effort per id. The read ran before scheduling fresh, so
      // fresh ids are never in the read set; an id in the map is known,
      // never an orphan, whether or not its stale cancel below already
      // ran. Each chunk cancels its own events' stale ids itself.
      const eventIds = new Set(events.map((event) => event.id));
      goneKeys = Object.keys(staleMap).filter((key) => !eventIds.has(key));
      await cancelNotificationIds(native, goneKeys.flatMap((key) => staleMap[key] ?? []));
      await cancelNotificationIds(native, findOrphanIds(osIds, staleMap));
    });
    if (readBackFailed) {
      return summariseScheduling({
        granted,
        scheduled: 0,
        skippedPast,
        pastEvents,
        readBackFailed: true,
        channelFailed: channelFailed ? true : undefined,
      });
    }
    if (skippedClean) {
      // R5-A7: nothing changed — the plan's counts ARE the live counts.
      return summariseScheduling({
        granted,
        scheduled: plannedScheduled,
        skippedPast,
        pastEvents,
        osPendingCount,
        channelFailed: channelFailed ? true : undefined,
      });
    }
    // One queue entry per chunk. An empty list still runs one entry,
    // so its write-back can drop the gone keys and clear the map
    // instead of leaving stale entries behind forever.
    const chunks: ScheduleEvent[][] = [];
    for (let start = 0; start < plannedEvents.length; start += RECONCILE_CHUNK_EVENTS) {
      chunks.push(plannedEvents.slice(start, start + RECONCILE_CHUNK_EVENTS));
    }
    if (chunks.length === 0) chunks.push([]);
    for (const chunk of chunks) {
      if (stopChunks) break;
      await runExclusive(async () => {
        try {
          for (const event of chunk) {
            // R5-A10 (S7): a second row with an already-seen id is a
            // duplicate — skip it outright (never schedule it, never
            // overwrite the first copy's entry), or the event would ring
            // twice and the map would collapse to the second copy's ids.
            if (Object.prototype.hasOwnProperty.call(freshMap, event.id)) {
              continue;
            }
            // This chunk's cancel: the event's stale ids go before its
            // fresh schedule, inside the same entry.
            await cancelNotificationIds(native, staleMap[event.id] ?? []);
            const ids: string[] = [];
            inFlightEventId = event.id;
            inFlightIds = ids;
            // R7-W15: one event's alarms schedule in parallel (each keeps
            // its 3 s bound, T7); the loop stays sequential per event, so
            // peak concurrency stays bounded to one event's alarms.
            // R9-W11: the per-event calls run in groups of at most
            // RECONCILE_BRIDGE_CONCURRENCY in flight, so a many-alarm
            // event cannot burst the bridge either.
            // allSettled, never Promise.all: a single rejection must not
            // cancel the others, and the ids that did land are collected
            // first so the catch below can record them as partial ids.
            const times = computeAlarmTimes(event);
            let firstRejection: unknown = null;
            let sawRejection = false;
            for (let i = 0; i < times.length; i += RECONCILE_BRIDGE_CONCURRENCY) {
              const group = times.slice(i, i + RECONCILE_BRIDGE_CONCURRENCY);
              const results = await Promise.allSettled(
                group.map(({ alarm, at }) => scheduleOneAlarm(native, event, alarm, at)),
              );
              for (const result of results) {
                if (result.status === 'fulfilled') ids.push(result.value);
                else if (!sawRejection) {
                  sawRejection = true;
                  firstRejection = result.reason;
                }
              }
            }
            if (sawRejection) throw firstRejection;
            freshMap[event.id] = ids;
            inFlightEventId = null;
            inFlightIds = [];
          }
          const mapOk = await writeChunkMap(freshMap, goneKeys);
          if (!mapOk) {
            throw new Error('Failed to record scheduled notification ids');
          }
          recordedCount = countMapIds(freshMap);
        } catch {
          // A throw mid-chunk leaves OS notifications with no record
          // unless the partial map is written back now: events
          // completed before the throw keep their ids, and the
          // in-flight event's partial ids are included too, so a later
          // cancel or reconcile can remove them instead of leaving
          // orphaned alarms ringing. Best-effort, inside the same
          // queue entry — never rethrows, and never a nested
          // runExclusive. This preserves the old catch-path behaviour
          // per chunk: a failed chunk stops the pass, and only the
          // ids a write-back actually recorded are reported.
          const mergedMap =
            inFlightEventId !== null
              ? withPartialEventIds(freshMap, inFlightEventId, inFlightIds)
              : freshMap;
          const catchMapOk = await writeChunkMap(mergedMap, goneKeys);
          if (catchMapOk) {
            recordedCount = countMapIds(mergedMap);
          } else {
            // R5-A3 (S6): the write-back failed, so this chunk's ids
            // were never recorded — they count as 0. Ids recorded by
            // earlier chunks keep counting: they are on disk.
            catchMapWriteFailed = true;
          }
          partialFailed = true;
          stopChunks = true;
        }
      });
    }
    scheduled = recordedCount;
    if (partialFailed) {
      return summarisePartialFailure({
        granted,
        scheduled,
        skippedPast,
        mapWriteFailed: catchMapWriteFailed ? true : undefined,
        channelFailed: channelFailed ? true : undefined,
      });
    }
    return summariseScheduling({
      granted,
      scheduled,
      skippedPast,
      pastEvents,
      osPendingCount,
      channelFailed: channelFailed ? true : undefined,
    });
  } catch (error) {
    // R5-A9 (S28): a throwing plan (or any other throw) is a failed
    // outcome with the counts known so far — the foreground listener
    // sets lastOutcome from outcome.status, so the shown status
    // becomes 'failed' instead of staying stale.
    return summariseScheduling({ granted, scheduled: 0, skippedPast, pastEvents, error });
  }
}

/**
 * Reconciles the OS schedule with the stored events (see
 * `reconcileAlarmsInner`). The outcome is persisted as the last
 * outcome (R5-E2/S10) and a failure is logged (S39) — recording never
 * throws, so it cannot break the outcome the caller sees.
 *
 * R7-W2: the events come from `getEvents`, invoked INSIDE the queue
 * entry by `reconcileAlarmsInner` — callers pass a thunk over the
 * latest list (e.g. `() => eventsRef.current`), never a snapshot
 * captured at call time.
 */
export async function reconcileAlarmsFresh(
  getEvents: () => ScheduleEvent[],
  injected?: NativeModules,
): Promise<ScheduleOutcome> {
  const outcome = await reconcileAlarmsInner(getEvents, injected);
  await recordSchedulingOutcome(outcome);
  return outcome;
}

/**
 * Reconciles the OS schedule with the given events. Kept for existing
 * callers/tests — delegates to the fresh entry with a thunk returning
 * the passed list, so behaviour is unchanged.
 */
export async function reconcileAlarms(events: ScheduleEvent[]): Promise<ScheduleOutcome> {
  return reconcileAlarmsFresh(() => events);
}

/** Stored snooze ids, one per event (R5-E4/S41): the id of the latest
 * snoozed notification, so it can be cancelled later (the W60 wiring
 * reads this). Kept apart from the alarm id-map — a snooze id in that
 * map would corrupt reconcile's dirty-check counts. */
export const SNOOZE_IDS_KEY = '@schedule-alarm/snooze-ids/v1';

/** Reads the stored snooze map, sanitised to string values only.
 * Never throws — a corrupt or unreadable store reads as empty. */
async function readSnoozeMap(): Promise<Record<string, string>> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(SNOOZE_IDS_KEY);
  } catch {
    return {};
  }
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value !== '') clean[key] = value;
    }
    return clean;
  } catch {
    return {};
  }
}

/**
 * Records the notification id of an event's latest snooze (latest
 * wins — only the newest snoozed ring is live). Returns whether the
 * record was stored. Never throws.
 */
export async function recordSnoozeId(eventId: string, notificationId: string): Promise<boolean> {
  return runExclusive(async () => {
    const map = await readSnoozeMap();
    map[eventId] = notificationId;
    try {
      await AsyncStorage.setItem(SNOOZE_IDS_KEY, JSON.stringify(map));
      return true;
    } catch {
      return false;
    }
  });
}

/** The stored snooze id for an event, or null when it has none.
 * Never throws. */
export async function getSnoozeId(eventId: string): Promise<string | null> {
  const map = await readSnoozeMap();
  return map[eventId] ?? null;
}

/**
 * Schedules a single snoozed re-ring `minutes` from now (R5-E4/S41).
 * Returns the OS notification id so it can be cancelled, or null when
 * the minutes are invalid, the platform is web, permission is denied,
 * or scheduling failed. The id is also stored per event (latest wins).
 * Minutes are validated FIRST, before any native call: a negative, 0,
 * NaN, non-finite, or over-long snooze never reaches the OS trigger.
 * It has 0 callers today — this makes it safe, it does not wire it up;
 * wiring it up is the W60 decision.
 */
export async function scheduleSnooze(
  event: ScheduleEvent,
  alarm: AlarmSetting,
  minutes: number,
): Promise<string | null> {
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > MAX_SNOOZE_MINUTES) {
    return null;
  }
  try {
    const native = await getNativeModules();
    if (native.Platform.OS === 'web') return null;
    if (!(await hasPermission(native))) return null;
    await ensureAlarmChannel(native);
    const id = await withTimeout(
      native.Notifications.scheduleNotificationAsync({
        content: {
          title: event.title,
          body: `Alarm — ${formatTime12h(event.startTime)} · snoozed ${minutes} min`,
          sound: 'default',
        },
        trigger: {
          type: native.Notifications.SchedulableTriggerInputTypes.DATE,
          date: new Date(Date.now() + minutes * MS_PER_MINUTE),
        },
      }),
      BRIDGE_TIMEOUT_MS,
      'scheduleNotificationAsync',
    );
    // Best-effort: a failed record must not turn a scheduled snooze
    // into a null — the returned id is still the live one.
    await recordSnoozeId(event.id, id);
    return id;
  } catch {
    // Never throw to the UI.
    return null;
  }
}
