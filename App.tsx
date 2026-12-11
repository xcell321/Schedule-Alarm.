import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Pressable, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Notifications from 'expo-notifications';
import type { AlarmSetting, ScheduleEvent } from './src/lib/types';
import { withAlarmToggled } from './src/lib/types';
import { addEvent, deleteEvent, loadEvents, saveEvents, updateEvent } from './src/lib/storage';
import {
  cancelEventAlarms,
  reconcileAlarms,
  requestAlarmPermissions,
  scheduleEventAlarms,
  type ScheduleOutcome,
} from './src/lib/notifications';
import { isPastEvent } from './src/lib/alarmTimes';
import { seedEvents } from './src/data/seedEvents';
import { colors } from './src/theme';
import SplashScreen from './src/screens/SplashScreen';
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

/** Latest scheduling outcome, shown on Home (Task 9); 'unknown' until
 * the first schedule attempt. */
type AlarmStatus = 'ok' | 'denied' | 'failed' | 'unknown';

export default function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'splash' });
  const [events, setEvents] = useState<ScheduleEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [alarmStatus, setAlarmStatus] = useState<AlarmStatus>('unknown');
  /** Rows dropped as corrupt by the last load (Task 13); 0 means none. */
  const [droppedCount, setDroppedCount] = useState(0);

  // Latest events for the foreground listener, which is subscribed once.
  const eventsRef = useRef<ScheduleEvent[]>([]);
  useEffect(() => {
    eventsRef.current = events;
  }, [events]);

  /** Serializes toggle invocations only (R3-W1): a fast double-tap must
   * persist + reschedule in tap order, or two concurrent reschedules
   * interleave into orphan ids. NOT `runExclusive` — nesting it inside
   * `updateEvent` would deadlock (see storage.ts); this chain only
   * orders toggle invocations, while `updateEvent`/cancel/schedule keep
   * using their own queues internally. Each link absorbs the previous
   * link's rejection so one failure never poisons later toggles. */
  const toggleChainRef = useRef<Promise<void>>(Promise.resolve());

  // True while the last load failed, so a foreground re-sync never
  // reconciles with the empty list of a failed load and wipes the OS
  // schedule. Mirrors `loadError` for the once-subscribed listener.
  const loadErrorRef = useRef(false);

  /** Startup: load stored events, seed only when truly empty, then
   * reconcile the OS schedule once before clearing loading. On a failed
   * or corrupt load, show the error state and change nothing (B5). */
  const bootstrap = async () => {
    setLoading(true);
    setLoadError(false);
    loadErrorRef.current = false;
    try {
      await requestAlarmPermissions();
    } catch {
      // Permissions can be re-requested from Home > More.
    }
    let loaded: ScheduleEvent[];
    try {
      const result = await loadEvents();
      setDroppedCount(result.droppedCount);
      if (result.status === 'error' || result.status === 'corrupt') {
        setLoadError(true);
        loadErrorRef.current = true;
        setLoading(false);
        return;
      }
      if (result.status === 'empty') {
        const seeds = await seedEvents();
        await saveEvents(seeds);
        loaded = seeds;
      } else {
        loaded = result.events;
      }
    } catch {
      // A failed load must never seed over the user's data (B5).
      setLoadError(true);
      loadErrorRef.current = true;
      setLoading(false);
      return;
    }
    setEvents(loaded);
    try {
      const outcome = await reconcileAlarms(loaded);
      setAlarmStatus(outcome.status);
    } catch {
      // reconcileAlarms reports failures as an outcome, never throws;
      // this only guards the spinner against an unexpected throw.
    }
    setLoading(false);
  };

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
      if (nextState === 'active' && !loadErrorRef.current) {
        void (async () => {
          try {
            const outcome = await reconcileAlarms(eventsRef.current);
            setAlarmStatus(outcome.status);
          } catch {
            // reconcileAlarms reports failures as an outcome, never throws;
            // this only guards against an unexpected throw.
          }
        })();
      }
    });
    return () => subscription.remove();
  }, []);

  /** Records the latest scheduling outcome and tells the user when the
   * alarm is not actually set (B3). One place owns the message. */
  const reportSchedulingOutcome = (outcome: ScheduleOutcome) => {
    setAlarmStatus(outcome.status);
    if (outcome.status === 'denied') {
      Alert.alert(
        'Alarm not set',
        'Alarm not set — notifications are denied. Turn them on in Settings, then try again.',
      );
    } else if (outcome.status === 'failed') {
      Alert.alert('Alarm not set', 'Alarm could not be scheduled — try again.');
    }
  };

  /** After any change: cancel the event's old alarms, then schedule the new ones.
   * Returns the scheduling outcome so callers can tell the user when the
   * alarm is not actually set (B3). */
  const reschedule = async (event: ScheduleEvent): Promise<ScheduleOutcome> => {
    try {
      await cancelEventAlarms(event);
    } catch {
      // No alarms scheduled yet — safe to ignore.
    }
    try {
      return await scheduleEventAlarms(event);
    } catch {
      // scheduleEventAlarms reports failures as an outcome, never throws;
      // this only guards against an unexpected throw.
      return { status: 'failed', scheduled: 0, skippedPast: 0 };
    }
  };

  /** Saves a new event. Returns false when the save fails or the event
   * already passed (nothing saved, the draft stays on Upload); true
   * once saved — then always navigates to Detail, even when the alarm
   * is not set, so Detail (toggle + reconcile) is the retry path
   * (R3-W16). */
  const handleSaveNew = async (event: ScheduleEvent): Promise<boolean> => {
    if (isPastEvent(event)) {
      Alert.alert('This event already passed — pick a future date or time.');
      return false;
    }
    const saved = await addEvent(event);
    if (!saved) {
      Alert.alert("Couldn't save", "Couldn't save — try again.");
      return false;
    }
    setEvents((prev) => [...prev, event]);
    const outcome = await reschedule(event);
    reportSchedulingOutcome(outcome);
    setScreen({ name: 'detail', eventId: event.id });
    return true;
  };

  /** Returns true when the event was saved; false leaves the UI unchanged.
   * A past event is refused (nothing saved) — move its date/time to the
   * future first, or delete it. */
  const handleUpdate = async (event: ScheduleEvent): Promise<boolean> => {
    if (isPastEvent(event)) {
      Alert.alert('This event already passed — pick a future date or time.');
      return false;
    }
    const saved = await updateEvent(event.id, event);
    if (!saved) {
      Alert.alert("Couldn't save", "Couldn't save — try again.");
      return false;
    }
    setEvents((prev) => prev.map((e) => (e.id === event.id ? event : e)));
    reportSchedulingOutcome(await reschedule(event));
    return true;
  };

  const handleDelete = async (event: ScheduleEvent) => {
    try {
      await cancelEventAlarms(event);
    } catch {
      // Nothing scheduled — safe to ignore.
    }
    const deleted = await deleteEvent(event.id);
    if (!deleted) {
      Alert.alert("Couldn't save", "Couldn't save — try again.");
      return;
    }
    setEvents((prev) => prev.filter((e) => e.id !== event.id));
    setScreen({ name: 'home' });
  };

  /** Toggles one alarm to exactly the `next` value the Toggle computed
   * from its rendered state — never a re-derived flip from a possibly
   * stale closure, so ON→OFF→ON ends ON. The UI updates optimistically
   * (synchronously, before the first await) so a second tap reads fresh
   * rendered state; persist + reschedule then run in tap order on the
   * toggle chain. On persist failure the event rolls back to its
   * pre-toggle snapshot. */
  const handleToggleAlarm = async (event: ScheduleEvent, alarm: AlarmSetting, next: boolean) => {
    const updated = withAlarmToggled(event, alarm.id, next);
    if (next === true && isPastEvent(updated)) {
      Alert.alert('This event already passed — pick a future date or time.');
      return;
    }
    setEvents((prev) => prev.map((e) => (e.id === event.id ? updated : e)));
    toggleChainRef.current = toggleChainRef.current.catch(() => undefined).then(async () => {
      const saved = await updateEvent(updated.id, updated);
      if (!saved) {
        setEvents((prev) => prev.map((e) => (e.id === event.id ? event : e)));
        Alert.alert("Couldn't save", "Couldn't save — try again.");
        return;
      }
      reportSchedulingOutcome(await reschedule(updated));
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
      {loading && screen.name !== 'splash' ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="large" color={colors.navy} />
          <Text style={{ marginTop: 12, color: colors.muted }}>Loading your schedules…</Text>
        </View>
      ) : loadError ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink, textAlign: 'center' }}>
            {"Couldn't load your schedules — nothing was changed"}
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
        </View>
      ) : screen.name === 'splash' ? (
        <SplashScreen onDone={() => setScreen({ name: 'home' })} />
      ) : screen.name === 'home' ? (
        <HomeScreen
          events={events}
          alarmStatus={alarmStatus}
          droppedCount={droppedCount}
          onOpenEvent={(event) => setScreen({ name: 'detail', eventId: event.id })}
          onAdd={() => setScreen({ name: 'upload' })}
          onToggleAlarm={handleToggleAlarm}
          onRequestPermissions={() => requestAlarmPermissions().catch(() => undefined)}
        />
      ) : screen.name === 'upload' ? (
        <UploadScreen onBack={() => setScreen({ name: 'home' })} onSave={handleSaveNew} />
      ) : screen.name === 'detail' && currentEvent ? (
        <EventDetailScreen
          event={currentEvent}
          onBack={() => setScreen({ name: 'home' })}
          onUpdate={handleUpdate}
          onDelete={handleDelete}
          onOpenSettings={(event) => setScreen({ name: 'settings', eventId: event.id })}
          onToggleAlarm={handleToggleAlarm}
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
        />
      ) : (
        <HomeScreen
          events={events}
          alarmStatus={alarmStatus}
          droppedCount={droppedCount}
          onOpenEvent={(event) => setScreen({ name: 'detail', eventId: event.id })}
          onAdd={() => setScreen({ name: 'upload' })}
          onToggleAlarm={handleToggleAlarm}
          onRequestPermissions={() => requestAlarmPermissions().catch(() => undefined)}
        />
      )}
    </View>
  );
}
