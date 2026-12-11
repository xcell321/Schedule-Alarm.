import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Notifications from 'expo-notifications';
import type { AlarmSetting, ScheduleEvent } from './src/lib/types';
import { addEvent, deleteEvent, loadEvents, saveEvents, updateEvent } from './src/lib/storage';
import { cancelEventAlarms, requestAlarmPermissions, scheduleEventAlarms } from './src/lib/notifications';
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

export default function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'splash' });
  const [events, setEvents] = useState<ScheduleEvent[]>([]);
  const [loading, setLoading] = useState(true);

  // First run: load stored events, seed with the sample schedule when empty.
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
    (async () => {
      try {
        await requestAlarmPermissions();
      } catch {
        // Permissions can be re-requested from Home > More.
      }
      try {
        const stored = await loadEvents();
        if (!stored || stored.length === 0) {
          const seeds = await seedEvents();
          await saveEvents(seeds);
          setEvents(seeds);
        } else {
          setEvents(stored);
        }
      } catch {
        const seeds = await seedEvents();
        setEvents(seeds);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  /** After any change: cancel the event's old alarms, then schedule the new ones. */
  const reschedule = async (event: ScheduleEvent) => {
    try {
      await cancelEventAlarms(event);
    } catch {
      // No alarms scheduled yet — safe to ignore.
    }
    try {
      await scheduleEventAlarms(event);
    } catch {
      // Scheduling failed (e.g. permissions) — the event is still saved.
    }
  };

  const handleSaveNew = async (event: ScheduleEvent) => {
    try {
      await addEvent(event);
    } catch {
      await saveEvents([...events, event]);
    }
    setEvents((prev) => [...prev, event]);
    await reschedule(event);
    setScreen({ name: 'detail', eventId: event.id });
  };

  const handleUpdate = async (event: ScheduleEvent) => {
    try {
      await updateEvent(event.id, event);
    } catch {
      await saveEvents(events.map((e) => (e.id === event.id ? event : e)));
    }
    setEvents((prev) => prev.map((e) => (e.id === event.id ? event : e)));
    await reschedule(event);
  };

  const handleDelete = async (event: ScheduleEvent) => {
    try {
      await cancelEventAlarms(event);
    } catch {
      // Nothing scheduled — safe to ignore.
    }
    try {
      await deleteEvent(event.id);
    } catch {
      await saveEvents(events.filter((e) => e.id !== event.id));
    }
    setEvents((prev) => prev.filter((e) => e.id !== event.id));
    setScreen({ name: 'home' });
  };

  const handleToggleAlarm = async (event: ScheduleEvent, alarm: AlarmSetting) => {
    const updated: ScheduleEvent = {
      ...event,
      alarms: event.alarms.map((a) => (a.id === alarm.id ? { ...a, enabled: !a.enabled } : a)),
    };
    setEvents((prev) => prev.map((e) => (e.id === event.id ? updated : e)));
    try {
      await updateEvent(updated.id, updated);
    } catch {
      await saveEvents(events.map((e) => (e.id === event.id ? updated : e)));
    }
    await reschedule(updated);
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
      ) : screen.name === 'splash' ? (
        <SplashScreen onDone={() => setScreen({ name: 'home' })} />
      ) : screen.name === 'home' ? (
        <HomeScreen
          events={events}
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
            await handleUpdate(event);
            setScreen({ name: 'detail', eventId: event.id });
          }}
        />
      ) : (
        <HomeScreen
          events={events}
          onOpenEvent={(event) => setScreen({ name: 'detail', eventId: event.id })}
          onAdd={() => setScreen({ name: 'upload' })}
          onToggleAlarm={handleToggleAlarm}
          onRequestPermissions={() => requestAlarmPermissions().catch(() => undefined)}
        />
      )}
    </View>
  );
}
