import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, AppState, BackHandler, Pressable, SafeAreaView, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Notifications from 'expo-notifications';
import type { AlarmSetting, ScheduleEvent } from './src/lib/types';
import { withAllAlarmsDisabled } from './src/lib/types';
import { addEvent, deleteEvent, isWriteQueueStalled, loadEvents, loadErrorCopy, saveEvents, updateEvent } from './src/lib/storage';
import { createToggleGuard, nextRepeatState, nextToggleState, rollbackToggle, shouldCancelPartialIds, shouldRollbackToggle, toggleOutcomeNeedsAlert } from './src/lib/toggleChain';
import {
  cancelEventAlarms,
  cancelNotificationsByIds,
  reconcileAlarmsFresh,
  requestAlarmPermissions,
  requestAlarmPermissionsDetailed,
  rescheduleEventAlarms,
  schedulingOutcomeCopy,
  type CancelOutcome,
  type ScheduleOutcome,
} from './src/lib/notifications';
import { deleteEventThenCancel, resolveSeedSave, shouldRollbackSave } from './src/lib/eventActions';
import { loadLastOutcome } from './src/lib/outcomeLog';
import { isDateTimeUnchanged } from './src/lib/validateEvent';
import { isAlarmTimePast, isEventStartFuture, isPastEvent } from './src/lib/alarmTimes';
import { seedEvents } from './src/data/seedEvents';
import { colors } from './src/theme';
import SplashScreen from './src/screens/SplashScreen';
import ScreenTransition from './src/components/ScreenTransition';
import HomeScreen from './src/screens/HomeScreen';
import UploadScreen from './src/screens/UploadScreen';
import EventDetailScreen from './src/screens/EventDetailScreen';
import AlarmSettingsScreen from './src/screens/AlarmSettingsScreen';

type Screen =
  | { name: 'splash' }
  | { name: 'home' }
  | { name: 'upload' }
  | { name: 'detail'; eventId: string }
  | { name: 'settings'; eventId: string };

/** Latest scheduling outcome, shown on every screen (C5/S25) via the
 * status banner; null until the first schedule attempt. */
type LastOutcome = ScheduleOutcome | null;

/** How long the loading spinner may run before offering a retry (S60). */
const LOADING_TIMEOUT_MS = 15_000;

/** How long the save confirmation toast stays visible (S53). */
const SAVE_NOTICE_MS = 3_000;

export default function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'splash' });
  const [events, setEvents] = useState<ScheduleEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  /** Which load failure the error screen explains (S56): corrupt data
   * vs a transient read failure. Null when there is no load error. */
  const [loadStatus, setLoadStatus] = useState<'corrupt' | 'error' | null>(null);
  /** Underlying error detail for the load-error screen
   * (fix/async-storage-sdk58): the message of the error that failed
   * the load/seed, so a phone failure is diagnosable from the screen
   * instead of a bare generic message. Null when there is no load
   * error, or when the failure carried no error object. */
  const [loadErrorDetail, setLoadErrorDetail] = useState<string | null>(null);
  const [lastOutcome, setLastOutcome] = useState<LastOutcome>(null);
  /** True once the loading spinner has run past its timeout (S60). */
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  /** Last successful save, shown as a confirmation toast (S53). */
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  /** Rows dropped as corrupt by the last load (Task 13); 0 means none. */
  const [droppedCount, setDroppedCount] = useState(0);
  /** R9 W8: true only when the write queue actually stalled — a plain
   * failed save shows the "Couldn't save" Alert, not the banner.
   * Home shows the stall banner until a fresh save succeeds. */
  const [writeStalled, setWriteStalled] = useState(false);
  /** R8 W5: timestamp of the last successful re-plan, fresh from this
   * session — Home reads the horizon warning from this, not from the
   * persisted outcome. A failed/denied outcome is not a re-plan and
   * never moves it. */
  const [lastReconciledAt, setLastReconciledAt] = useState<string | null>(null);
  /** S40: permission is asked once, lazily, at the first alarm creation. */
  const permissionRequestedRef = useRef(false);
  const saveNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** S53: shows the save confirmation for a few seconds, then clears it. */
  const showSaveNotice = (message: string) => {
    setSaveNotice(message);
    if (saveNoticeTimerRef.current) clearTimeout(saveNoticeTimerRef.current);
    saveNoticeTimerRef.current = setTimeout(() => setSaveNotice(null), SAVE_NOTICE_MS);
  };

  /** S40: asks for notification permission once, lazily — at the first
   * alarm creation, never on cold start. R9-W9: the ref is set only
   * after a definitive answer (`granted` or `denied`); a transient
   * read failure leaves it unset, so the next save asks again instead
   * of reporting "denied" for a permission never asked.
   * `requestAlarmPermissionsDetailed` never throws, so there is no
   * try/catch around the call. */
  const ensureAlarmPermission = async () => {
    if (permissionRequestedRef.current) return;
    const status = await requestAlarmPermissionsDetailed();
    if (status === 'granted' || status === 'denied') {
      permissionRequestedRef.current = true;
    }
  };

  // S60: while loading, a timer offers a retry path once the spinner
  // has run past its timeout. Cleared automatically when loading ends.
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setLoadTimedOut(true), LOADING_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [loading]);

  /** D8/W39: announce screen changes so a screen reader follows navigation. */
  useEffect(() => {
    const names: Record<Screen['name'], string> = {
      splash: 'Splash screen',
      home: 'Home screen',
      upload: 'Add schedule screen',
      detail: 'Event detail screen',
      settings: 'Alarm settings screen',
    };
    AccessibilityInfo.announceForAccessibility(names[screen.name]);
  }, [screen]);

  // D6/W36: Android Back navigates Detail/Upload/Settings back instead
  // of exiting the app. Screen-level handlers (Upload drafts, Detail
  // edits, Settings alarm edits) are registered after this one and run
  // first — when one of them prompts "Discard changes?" and returns
  // true, this one never runs. R7-W9: that is what guards the settings
  // → detail navigation below — the Settings screen's own handler shows
  // the shared discard prompt when its alarms are dirty, so this
  // branch only runs once the back press is clean.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen.name === 'detail' || screen.name === 'upload') {
        setScreen({ name: 'home' });
        return true;
      }
      if (screen.name === 'settings') {
        setScreen({ name: 'detail', eventId: screen.eventId });
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [screen]);

  // Latest events for the foreground listener, which is subscribed once.
  const eventsRef = useRef<ScheduleEvent[]>([]);
  useEffect(() => {
    eventsRef.current = events;
  }, [events]);

  /** Sets the events state and the `eventsRef` mirror together, so the
   * toggle chain (which reads the ref inside its link) always sees the
   * latest state — a functional update here is what makes two fast taps
   * on different alarms compose instead of overwriting each other (W17).
   * The effect above stays as a safety net and converges to the same value. */
  const setEventsLatest = (next: ScheduleEvent[] | ((prev: ScheduleEvent[]) => ScheduleEvent[])) => {
    const resolved = typeof next === 'function' ? next(eventsRef.current) : next;
    eventsRef.current = resolved;
    setEvents(resolved);
  };

  /** Serializes toggle invocations only (R3-W1): a fast double-tap must
   * persist + reschedule in tap order, or two concurrent reschedules
   * interleave into orphan ids. NOT `runExclusive` — nesting it inside
   * `updateEvent` would deadlock (see storage.ts); this chain only
   * orders toggle invocations, while `updateEvent`/cancel/schedule keep
   * using their own queues internally. Each link absorbs the previous
   * link's rejection so one failure never poisons later toggles. */
  const toggleChainRef = useRef<Promise<void>>(Promise.resolve());
  /** Same-frame double-tap guard (S23): one in-flight toggle per alarm. */
  const toggleGuardRef = useRef(createToggleGuard());
  /** D3/S63: repeat days remembered when Repeats is turned off, so
   * turning it back on restores the event's own days instead of
   * inventing Mon & Wed. */
  const repeatMemoryRef = useRef(new Map<string, number[]>());

  // True while the last load failed, so a foreground re-sync never
  // reconciles with the empty list of a failed load and wipes the OS
  // schedule. Mirrors `loadError` for the once-subscribed listener.
  const loadErrorRef = useRef(false);
  /** R7-W2: false until bootstrap has finished loading — the
   * foreground listener ignores `active` events while it is false,
   * so an empty-snapshot reconcile can never run during `loadEvents`
   * (before bootstrap, `eventsRef.current` is still `[]`). */
  const bootstrapDoneRef = useRef(false);

  /** Startup: load stored events, seed only when truly empty, then
   * reconcile the OS schedule once before clearing loading. On a failed
   * or corrupt load, show the error state and change nothing (B5).
   * R7-W16 (D2): wrapped in `useCallback` with an empty dep array —
   * it uses only refs and stable setters, so its identity is stable
   * and the mount effect below still runs once. */
  const bootstrap = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    setLoadStatus(null);
    setLoadErrorDetail(null);
    setLoadTimedOut(false);
    loadErrorRef.current = false;
    // R5-E2 (S10): restore the last scheduling outcome first, so a
    // dismissed 'failed' still leaves a record on screen — the fresh
    // reconcile below overwrites it once it runs.
    const restoredOutcome = await loadLastOutcome();
    if (restoredOutcome !== null) {
      setLastOutcome(restoredOutcome);
    }
    let loaded: ScheduleEvent[];
    try {
      const result = await loadEvents();
      setDroppedCount(result.droppedCount);
      if (result.status === 'error' || result.status === 'corrupt') {
        setLoadError(true);
        setLoadStatus(result.status);
        loadErrorRef.current = true;
        bootstrapDoneRef.current = true;
        setLoading(false);
        return;
      }
      if (result.status === 'empty') {
        const seeds = await seedEvents();
        // W29: the seeds count as loaded only when the seed write
        // actually succeeded — otherwise show the load-error state
        // instead of presenting unsaved seeds as the user's schedule.
        const loadedSeeds = resolveSeedSave(seeds, await saveEvents(seeds));
        if (loadedSeeds === null) {
          setLoadError(true);
          setLoadStatus('error');
          loadErrorRef.current = true;
          bootstrapDoneRef.current = true;
          setLoading(false);
          return;
        }
        loaded = loadedSeeds;
      } else {
        loaded = result.events;
      }
    } catch (err) {
      // A failed load must never seed over the user's data (B5).
      // fix/async-storage-sdk58: keep the underlying error — the
      // generic message alone cannot tell a null native module from
      // a slow disk, so the detail is shown on the error screen and
      // logged for the Metro log.
      const detail = err instanceof Error ? err.message : String(err);
      setLoadErrorDetail(detail);
      console.error('[ScheduleAlarm] bootstrap load failed:', err);
      setLoadError(true);
      setLoadStatus('error');
      loadErrorRef.current = true;
      bootstrapDoneRef.current = true;
      setLoading(false);
      return;
    }
    setEventsLatest(loaded);
    try {
      // R7-W2: the fresh entry reads the list inside the queue entry
      // from this thunk — never a snapshot captured at call time — so
      // a toggle/save landing during the pre-queue awaits is rebuilt
      // from, not wiped by, the reconcile.
      const outcome = await reconcileAlarmsFresh(() => eventsRef.current);
      setLastOutcome(outcome);
      // R9 W7 (D2): a successful FULL reconcile moves the horizon —
      // any 'ok' outcome, even with zero scheduled (a far-future-only
      // or all-alarms-off schedule re-plans too). A failed outcome is
      // not a re-plan and leaves it where it was.
      if (outcome.status === 'ok') setLastReconciledAt(new Date().toISOString());
    } catch {
      // reconcileAlarmsFresh reports failures as an outcome, never throws;
      // this only guards the spinner against an unexpected throw.
    }
    bootstrapDoneRef.current = true;
    setLoading(false);
  }, []);

  // First run: set the foreground notification handler, bootstrap, and
  // re-sync with the OS every time the app comes to the foreground
  // (covers OS-cleared notifications and permission granted after the
  // first run).
  useEffect(() => {
    // Alarms must also show while the app is in the foreground.
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
    void bootstrap();
    const subscription = AppState.addEventListener('change', (nextState) => {
      // R7-W2: no reconcile until bootstrap has finished loading —
      // during loadEvents `eventsRef.current` is still `[]`, and a
      // reconcile from that empty snapshot would wipe the OS schedule.
      if (nextState === 'active' && bootstrapDoneRef.current && !loadErrorRef.current) {
        // R8 W2 (D2): a stall that fired while the app was backgrounded
        // surfaces as the banner on return, even with no new save.
        if (isWriteQueueStalled()) setWriteStalled(true);
        void (async () => {
          try {
            // R7-W2: the fresh entry reads the list inside the queue
            // entry from this thunk, never a snapshot at call time.
            const outcome = await reconcileAlarmsFresh(() => eventsRef.current);
            setLastOutcome(outcome);
            // R9 W7 (D2): a successful FULL reconcile moves the horizon —
            // any 'ok' outcome, even with zero scheduled (a far-future-only
            // or all-alarms-off schedule re-plans too). A failed outcome is
            // not a re-plan and leaves it where it was.
            if (outcome.status === 'ok') setLastReconciledAt(new Date().toISOString());
          } catch {
            // reconcileAlarmsFresh reports failures as an outcome, never throws;
            // this only guards against an unexpected throw.
          }
        })();
      }
    });
    return () => {
      subscription.remove();
      if (saveNoticeTimerRef.current) clearTimeout(saveNoticeTimerRef.current);
    };
  }, [bootstrap]);

  /** Records the latest scheduling outcome and tells the user when the
   * alarm is not actually set (B3). One place owns the message
   * (`schedulingOutcomeCopy`) — the Alert and the status banner say
   * the same true thing. `silent` skips the Alert (a toggle-OFF never
   * alerts, S65); the banner still updates. */
  const reportSchedulingOutcome = (outcome: ScheduleOutcome, opts?: { silent?: boolean }) => {
    setLastOutcome(outcome);
    // R9 W7 (D2): a single-event reschedule never moves the horizon —
    // only a successful FULL reconcile does — so a toggle/save cannot
    // clear a warning the other events' alarms still deserve.
    if (opts?.silent) return;
    const copy = schedulingOutcomeCopy(outcome);
    if (copy) Alert.alert(copy.title, copy.message);
  };

  /** After any change: cancel the event's old alarms, then schedule the new ones.
   * Atomic (R5-A6/W22): one queue entry covers cancel + schedule, so no
   * second reschedule can interleave between them and orphan ids.
   * Returns the scheduling outcome so callers can tell the user when the
   * alarm is not actually set (B3). */
  const reschedule = async (event: ScheduleEvent): Promise<ScheduleOutcome> => {
    try {
      return await rescheduleEventAlarms(event);
    } catch {
      // rescheduleEventAlarms reports failures as an outcome, never throws;
      // this only guards against an unexpected throw.
      return { status: 'failed', scheduled: 0, skippedPast: 0 };
    }
  };

  /** Saves a new event. Returns false when the save fails or the event
   * already passed (nothing saved, the draft stays on Upload); true
   * once saved — then always navigates to Detail, even when the alarm
   * is not set, so Detail (toggle + reconcile) is the retry path
   * (R3-W16). S27: an event whose start is still ahead but whose ring
   * times have all passed saves as a record — alarms off, no refusal,
   * no reschedule (there is nothing left to ring). R7-W4 (D1): the
   * strip is now surfaced — a record-only save shows a "Saved without
   * alarms" Alert instead of only the "Saved" toast, so the user is
   * told the alarms are off; the behaviour itself is unchanged.
   * W8: the body runs on the toggle chain, like `handleUpdate` — a
   * toggle and a save in the same moment serialise instead of
   * interleaving two cancel+schedule pairs and orphaning ids. */
  const handleSaveNew = async (event: ScheduleEvent): Promise<boolean> => {
    let result = false;
    toggleChainRef.current = toggleChainRef.current.catch(() => undefined).then(async () => {
      const recordOnly = isPastEvent(event) && isEventStartFuture(event);
      if (isPastEvent(event) && !recordOnly) {
        Alert.alert('This event already passed — pick a future date or time.');
        return;
      }
      const toSave = recordOnly ? withAllAlarmsDisabled(event) : event;
      const saved = await addEvent(toSave);
      if (!saved) {
        // R9 W8: the stall banner raises only when the write queue actually stalled —
        if (isWriteQueueStalled()) setWriteStalled(true);
        Alert.alert("Couldn't save", "Couldn't save — try again.");
        return;
      }
      // R8 W2 (D2, Review Focus 2): a fresh success clears the banner.
      setWriteStalled(false);
      setEventsLatest((prev) => [...prev, toSave]);
      if (!recordOnly) {
        // S40: the first alarm creation is when permission is asked —
        // lazily, once per session, never on cold start.
        if (toSave.alarms.some((a) => a.enabled)) await ensureAlarmPermission();
        const outcome = await reschedule(toSave);
        if (shouldRollbackSave(outcome)) {
          // W7: the alarm is not actually set — persist alarms OFF and
          // cancel any partial ids, show the failure Alert via the
          // outcome report, and show no "Saved" toast. The event is
          // saved with alarms OFF; Detail stays the retry path (R3-W16).
          const rolledBack = withAllAlarmsDisabled(toSave);
          await updateEvent(rolledBack.id, rolledBack);
          setEventsLatest((prev) => prev.map((e) => (e.id === rolledBack.id ? rolledBack : e)));
          // R7-W6: the cancel reports its result — a failed cancel (e.g.
          // unreadable id-map) must Alert instead of reporting success
          // while the event's OS alarms keep ringing.
          const cancelResult = await cancelEventAlarms(rolledBack);
          if (cancelResult.status === 'failed') {
            Alert.alert("Couldn't cancel alarms", 'Some alarms could not be cancelled and may still ring.');
          }
          // R7-W7: ids the failed schedule left unrecorded are invisible
          // to the map-based cancel above — cancel them directly by id.
          if ((outcome.unrecordedIds?.length ?? 0) > 0) {
            await cancelNotificationsByIds(outcome.unrecordedIds ?? []);
          }
          reportSchedulingOutcome(outcome);
        } else {
          reportSchedulingOutcome(outcome);
          showSaveNotice(`Saved “${toSave.title}”`);
        }
      } else {
        // R7-W4 (D1): the strip is surfaced, not silent — the save
        // still succeeds as a record with alarms off, but the user is
        // told so instead of only seeing the "Saved" toast.
        Alert.alert(
          'Saved without alarms',
          'All ring times for this event had already passed, so it was saved as a record with alarms off.',
        );
      }
      setScreen({ name: 'detail', eventId: toSave.id });
      result = true;
    });
    await toggleChainRef.current.catch(() => undefined);
    return result;
  };

  /** Returns true when the event was saved; false leaves the UI unchanged.
   * A past event is refused (nothing saved) — move its date/time to the
   * future first, or delete it. Two exceptions (S26/S27): a title-only
   * edit of a past event saves without rescheduling, and a future-start
   * event whose ring times all passed saves as a record, alarms off.
   * W9: the body runs on the toggle chain, like the toggles — a toggle
   * and a save in the same moment serialise instead of interleaving
   * two cancel+schedule pairs and orphaning ids. */
  const handleUpdate = async (event: ScheduleEvent): Promise<boolean> => {
    let result = false;
    toggleChainRef.current = toggleChainRef.current.catch(() => undefined).then(async () => {
      const original = eventsRef.current.find((e) => e.id === event.id);
      const dateTimeUnchanged = original !== undefined && isDateTimeUnchanged(original, event);
      let toSave = event;
      let skipReschedule = false;
      // R7-W4: true only on the record-only path below (future start,
      // ring times all passed) — a title-only edit of a past event
      // also skips the reschedule but is NOT a strip, so it shows no
      // Alert.
      let recordOnly = false;
      if (isPastEvent(event)) {
        if (dateTimeUnchanged) {
          // Title-only edit of a past event: save it, do not reschedule —
          // there is nothing left to ring, and the edit must not be refused.
          skipReschedule = true;
        } else if (isEventStartFuture(event)) {
          toSave = withAllAlarmsDisabled(event);
          skipReschedule = true;
          recordOnly = true;
        } else {
          Alert.alert('This event already passed — pick a future date or time.');
          return;
        }
      }
      const saved = await updateEvent(toSave.id, toSave);
      if (!saved) {
        // R9 W8: the stall banner raises only when the write queue actually stalled —
        if (isWriteQueueStalled()) setWriteStalled(true);
        Alert.alert("Couldn't save", "Couldn't save — try again.");
        return;
      }
      // R8 W2 (D2, Review Focus 2): a fresh success clears the banner.
      setWriteStalled(false);
      setEventsLatest((prev) => prev.map((e) => (e.id === toSave.id ? toSave : e)));
      if (!skipReschedule) {
        const outcome = await reschedule(toSave);
        if (shouldRollbackSave(outcome)) {
          // W7: same rollback as a new save — alarms OFF, partial ids
          // cancelled, failure Alert shown via the outcome report. The
          // event itself saved, so this still returns true.
          const rolledBack = withAllAlarmsDisabled(toSave);
          await updateEvent(rolledBack.id, rolledBack);
          setEventsLatest((prev) => prev.map((e) => (e.id === rolledBack.id ? rolledBack : e)));
          // R7-W6: the cancel reports its result — a failed cancel must
          // Alert instead of reporting success while OS alarms ring on.
          const cancelResult = await cancelEventAlarms(rolledBack);
          if (cancelResult.status === 'failed') {
            Alert.alert("Couldn't cancel alarms", 'Some alarms could not be cancelled and may still ring.');
          }
          // R7-W7: ids the failed schedule left unrecorded are invisible
          // to the map-based cancel above — cancel them directly by id.
          if ((outcome.unrecordedIds?.length ?? 0) > 0) {
            await cancelNotificationsByIds(outcome.unrecordedIds ?? []);
          }
        }
        reportSchedulingOutcome(outcome);
      }
      if (recordOnly) {
        // R7-W4 (D1): same surface as a new record-only save — the
        // save still succeeds with alarms off, but the user is told so.
        Alert.alert(
          'Saved without alarms',
          'All ring times for this event had already passed, so it was saved as a record with alarms off.',
        );
      }
      result = true;
    });
    await toggleChainRef.current.catch(() => undefined);
    return result;
  };

  /** W30: the event is deleted from storage first; its alarms are
   * cancelled only after the delete returns true — a failed delete
   * leaves the alarms intact.
   * W8: the body runs on the toggle chain, like `handleUpdate` — a
   * toggle ON whose reschedule yields in the pre-queue awaits, then a
   * delete, must not re-schedule fresh ids for the deleted event. */
  const handleDelete = async (event: ScheduleEvent) => {
    toggleChainRef.current = toggleChainRef.current.catch(() => undefined).then(async () => {
      // R7-W6: deleteEventThenCancel reports only the delete, so the
      // cancel result is captured here — a failed cancel must Alert
      // instead of reporting success while the deleted event's OS alarms
      // keep ringing. (DeleteDeps still types the cancel as
      // Promise<void>; the result travels via this holder — a plain
      // `let` reassigned in the closure is narrowed away by tsc.)
      const cancelResult: { current: CancelOutcome | null } = { current: null };
      const deleted = await deleteEventThenCancel(event, {
        deleteEvent,
        cancelEventAlarms: async (target) => {
          cancelResult.current = await cancelEventAlarms(target);
        },
      });
      if (!deleted) {
        Alert.alert("Couldn't delete", "Couldn't delete — try again.");
        return;
      }
      if (cancelResult.current?.status === 'failed') {
        Alert.alert(
          "Couldn't cancel alarms",
          'The event was deleted, but its alarms could not be cancelled and may still ring.',
        );
      }
      setEventsLatest((prev) => prev.filter((e) => e.id !== event.id));
      setScreen({ name: 'home' });
    });
    await toggleChainRef.current.catch(() => undefined);
  };

  /** Toggles one alarm to exactly the `next` value the Toggle computed
   * from its rendered state — never a re-derived flip from a possibly
   * stale closure, so ON→OFF→ON ends ON. The optimistic update is
   * functional from the latest state (W17), so two fast taps on
   * different alarms both land; a same-frame double-tap of one alarm
   * is dropped by the guard (S23); persist + reschedule then run in
   * tap order on the toggle chain. On persist failure only this alarm
   * rolls back to its pre-toggle value (S24) — a second toggle that
   * already landed survives. An unknown alarmId is a no-op (S31). */
  const handleToggleAlarm = async (event: ScheduleEvent, alarm: AlarmSetting, next: boolean) => {
    const { known } = nextToggleState(event, alarm.id, next);
    if (!known) return;
    if (!toggleGuardRef.current.claim(alarm.id, next)) return;
    // S5: the gate is alarm-level — this alarm's own ring time decides.
    // S14: the refusal carries a fix action that opens the event for editing.
    if (next === true && isAlarmTimePast(event, alarm)) {
      toggleGuardRef.current.release(alarm.id);
      Alert.alert('This alarm time already passed', 'The alarm would ring in the past — move the event to a future date or time.', [
        { text: 'Edit event', onPress: () => setScreen({ name: 'detail', eventId: event.id }) },
        { text: 'OK', style: 'cancel' },
      ]);
      return;
    }
    setEventsLatest((prev) => prev.map((e) => (e.id === event.id ? nextToggleState(e, alarm.id, next).event : e)));
    toggleChainRef.current = toggleChainRef.current.catch(() => undefined).then(async () => {
      try {
        const latest = eventsRef.current.find((e) => e.id === event.id) ?? event;
        const target = nextToggleState(latest, alarm.id, next).event;
        const saved = await updateEvent(target.id, target);
        if (!saved) {
          // R9 W8: the stall banner raises only when the write queue actually stalled —
          if (isWriteQueueStalled()) setWriteStalled(true);
          setEventsLatest((prev) =>
            prev.map((e) => (e.id === event.id ? rollbackToggle(e, alarm.id, alarm.enabled) : e)),
          );
          Alert.alert("Couldn't save", "Couldn't save — try again.");
          return;
        }
        // R8 W2 (D2, Review Focus 2): a fresh success clears the banner.
        setWriteStalled(false);
        const outcome = await reschedule(target);
        // W33: a denied or failed schedule rolls the toggle back too —
        // not only a persist failure — and the rollback is persisted,
        // so the UI, storage, and chip agree the alarm is OFF.
        if (shouldRollbackToggle(outcome, next)) {
          const rolledBack = rollbackToggle(target, alarm.id, alarm.enabled);
          setEventsLatest((prev) =>
            prev.map((e) => (e.id === event.id ? rollbackToggle(e, alarm.id, alarm.enabled) : e)),
          );
          await updateEvent(event.id, rolledBack);
          // W6: a failed schedule that got some ids in leaves them
          // ringing — cancel them now, so the OFF state in storage and
          // the OS agree. The next-foreground reconcile stays as the
          // backstop only.
          if (shouldCancelPartialIds(outcome, next)) {
            // R7-W6: the cancel reports its result — a failed cancel
            // must Alert instead of silently leaving OS alarms ringing.
            const cancelResult = await cancelEventAlarms(rolledBack);
            if (cancelResult.status === 'failed') {
              Alert.alert("Couldn't cancel alarms", 'Some alarms could not be cancelled and may still ring.');
            }
            // R7-W7: ids the failed schedule left unrecorded are
            // invisible to the map-based cancel above — cancel them
            // directly by id.
            if ((outcome.unrecordedIds?.length ?? 0) > 0) {
              await cancelNotificationsByIds(outcome.unrecordedIds ?? []);
            }
          }
        }
        // S65: turning an alarm OFF never raises an alert.
        reportSchedulingOutcome(outcome, { silent: !toggleOutcomeNeedsAlert(next, outcome) });
      } finally {
        toggleGuardRef.current.release(alarm.id);
      }
    });
    await toggleChainRef.current.catch(() => undefined);
  };

  /** Detail Repeats toggle (W9): routed through the same serialisation
   * chain as `handleToggleAlarm` — never a direct `handleUpdate` call,
   * so a fast double-tap cannot interleave two cancel+schedule pairs
   * and orphan ids. The guard drops a same-frame duplicate tap; on
   * persist failure the repeat days roll back to their previous value. */
  const handleToggleRepeat = async (event: ScheduleEvent, next: boolean) => {
    const key = `repeat:${event.id}`;
    if (!toggleGuardRef.current.claim(key, next)) return;
    // D3/S63: turning off remembers the days; turning on restores them.
    const current = eventsRef.current.find((e) => e.id === event.id) ?? event;
    if (!next && current.repeatWeekdays.length > 0) {
      repeatMemoryRef.current.set(event.id, current.repeatWeekdays);
    }
    const preserved = next ? (repeatMemoryRef.current.get(event.id) ?? []) : [];
    setEventsLatest((prev) =>
      prev.map((e) => (e.id === event.id ? nextRepeatState(e, next, preserved).event : e)),
    );
    toggleChainRef.current = toggleChainRef.current.catch(() => undefined).then(async () => {
      try {
        const latest = eventsRef.current.find((e) => e.id === event.id) ?? event;
        const target = nextRepeatState(latest, next, preserved).event;
        const saved = await updateEvent(target.id, target);
        if (!saved) {
          // R9 W8: the stall banner raises only when the write queue actually stalled —
          if (isWriteQueueStalled()) setWriteStalled(true);
          setEventsLatest((prev) =>
            prev.map((e) =>
              e.id === event.id ? { ...e, repeatWeekdays: event.repeatWeekdays } : e,
            ),
          );
          Alert.alert("Couldn't save", "Couldn't save — try again.");
          return;
        }
        // R8 W2 (D2, Review Focus 2): a fresh success clears the banner.
        setWriteStalled(false);
        const outcome = await reschedule(target);
        // W33: a denied or failed schedule rolls the repeat toggle
        // back too — turning Repeats ON must not claim success the OS
        // did not grant. Turning it OFF never rolls back (S65).
        if (shouldRollbackToggle(outcome, next)) {
          const rolledBack = { ...target, repeatWeekdays: event.repeatWeekdays };
          setEventsLatest((prev) =>
            prev.map((e) => (e.id === event.id ? { ...e, repeatWeekdays: event.repeatWeekdays } : e)),
          );
          await updateEvent(event.id, rolledBack);
          // W6: same as the alarm toggle — cancel any partial ids the
          // failed schedule left ringing.
          if (shouldCancelPartialIds(outcome, next)) {
            // R7-W6: the cancel reports its result — a failed cancel
            // must Alert instead of silently leaving OS alarms ringing.
            const cancelResult = await cancelEventAlarms(rolledBack);
            if (cancelResult.status === 'failed') {
              Alert.alert("Couldn't cancel alarms", 'Some alarms could not be cancelled and may still ring.');
            }
            // R7-W7: ids the failed schedule left unrecorded are
            // invisible to the map-based cancel above — cancel them
            // directly by id.
            if ((outcome.unrecordedIds?.length ?? 0) > 0) {
              await cancelNotificationsByIds(outcome.unrecordedIds ?? []);
            }
          }
        }
        reportSchedulingOutcome(outcome, { silent: !toggleOutcomeNeedsAlert(next, outcome) });
      } finally {
        toggleGuardRef.current.release(key);
      }
    });
    await toggleChainRef.current.catch(() => undefined);
  };

  const currentEvent =
    (screen.name === 'detail' || screen.name === 'settings'
      ? events.find((e) => e.id === screen.eventId)
      : undefined) ?? null;

  return (
    <View style={{ flex: 1, backgroundColor: screen.name === 'splash' ? colors.navy : colors.bg }}>
      <StatusBar style={screen.name === 'splash' ? 'light' : 'dark'} />
      {/* S53: save confirmation toast, shown before navigating to Detail. */}
      {saveNotice && (
        <View
          style={{
            position: 'absolute',
            top: 48,
            left: 24,
            right: 24,
            zIndex: 10,
            backgroundColor: colors.navy,
            borderRadius: 24,
            paddingVertical: 12,
            paddingHorizontal: 16,
            alignItems: 'center',
          }}
        >
          <Text style={{ color: colors.white, fontSize: 14, fontWeight: '600' }}>✓ {saveNotice}</Text>
        </View>
      )}
      {loading && screen.name !== 'splash' ? (
        <SafeAreaView style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="large" color={colors.navy} />
          <Text style={{ marginTop: 12, color: colors.muted }}>Loading your schedules…</Text>
          {/* S60: after the timeout the spinner offers a retry instead of spinning forever. */}
          {loadTimedOut && (
            <>
              <Text style={{ marginTop: 12, color: colors.muted, textAlign: 'center', paddingHorizontal: 24 }}>
                Still loading — this is taking longer than usual.
              </Text>
              <Pressable
                onPress={() => void bootstrap()}
                style={{
                  marginTop: 24,
                  height: 48,
                  paddingHorizontal: 32,
                  borderRadius: 24,
                  backgroundColor: colors.navy,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ fontSize: 16, fontWeight: '700', color: colors.white }}>Retry</Text>
              </Pressable>
            </>
          )}
        </SafeAreaView>
      ) : loadError ? (
        <SafeAreaView style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink, textAlign: 'center' }}>
            {loadErrorCopy(loadStatus ?? 'error').title}
          </Text>
          {/* S56: corrupt data and a transient read failure say different things. */}
          <Text style={{ fontSize: 14, color: colors.muted, textAlign: 'center', marginTop: 8 }}>
            {loadErrorCopy(loadStatus ?? 'error').message}
          </Text>
          {/* fix/async-storage-sdk58: the underlying error, when the
           * failure carried one — small muted detail under the generic
           * message, so a phone failure names its cause. */}
          {loadErrorDetail !== null && (
            <Text style={{ fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 8 }}>
              {loadErrorDetail}
            </Text>
          )}
          <Pressable
            onPress={() => void bootstrap()}
            style={{
              marginTop: 24,
              height: 48,
              paddingHorizontal: 32,
              borderRadius: 24,
              backgroundColor: colors.navy,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ fontSize: 16, fontWeight: '700', color: colors.white }}>Retry</Text>
          </Pressable>
        </SafeAreaView>
      ) : (
        // R7-W18 (D8): every screen render enters through one fade +
        // small slide, keyed by screen name so a navigation re-runs it.
        <ScreenTransition screenKey={screen.name}>
          {screen.name === 'splash' ? (
            <SplashScreen onDone={() => setScreen({ name: 'home' })} />
          ) : screen.name === 'home' ? (
        <HomeScreen
          events={events}
          scheduleOutcome={lastOutcome}
          droppedCount={droppedCount}
          writeStalled={writeStalled}
          lastReconciledAt={lastReconciledAt}
          onOpenEvent={(event) => setScreen({ name: 'detail', eventId: event.id })}
          onAdd={() => setScreen({ name: 'upload' })}
          onToggleAlarm={handleToggleAlarm}
          onRequestPermissions={() => requestAlarmPermissions().catch(() => undefined)}
        />
      ) : screen.name === 'upload' ? (
        <UploadScreen
          onBack={() => setScreen({ name: 'home' })}
          onSave={handleSaveNew}
          scheduleOutcome={lastOutcome}
        />
      ) : screen.name === 'detail' && currentEvent ? (
        <EventDetailScreen
          event={currentEvent}
          onBack={() => setScreen({ name: 'home' })}
          onUpdate={handleUpdate}
          onDelete={handleDelete}
          onOpenSettings={(event) => setScreen({ name: 'settings', eventId: event.id })}
          onToggleAlarm={handleToggleAlarm}
          onToggleRepeat={handleToggleRepeat}
          scheduleOutcome={lastOutcome}
        />
      ) : screen.name === 'settings' && currentEvent ? (
        <AlarmSettingsScreen
          event={currentEvent}
          onBack={() => setScreen({ name: 'detail', eventId: currentEvent.id })}
          onSave={async (event) => {
            if (await handleUpdate(event)) {
              setScreen({ name: 'detail', eventId: event.id });
            }
          }}
          scheduleOutcome={lastOutcome}
        />
      ) : (
        <HomeScreen
          events={events}
          scheduleOutcome={lastOutcome}
          droppedCount={droppedCount}
          writeStalled={writeStalled}
          lastReconciledAt={lastReconciledAt}
          onOpenEvent={(event) => setScreen({ name: 'detail', eventId: event.id })}
          onAdd={() => setScreen({ name: 'upload' })}
          onToggleAlarm={handleToggleAlarm}
          onRequestPermissions={() => requestAlarmPermissions().catch(() => undefined)}
        />
          )}
        </ScreenTransition>
      )}
    </View>
  );
}
