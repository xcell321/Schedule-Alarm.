// Offline event storage via AsyncStorage. Every function is guarded
// with try/catch and never throws to the UI — failures resolve to a
// safe fallback (empty list / false).

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ScheduleEvent } from './types';

export const EVENTS_KEY = '@schedule-alarm/events/v1';

export async function loadEvents(): Promise<ScheduleEvent[]> {
  try {
    const raw = await AsyncStorage.getItem(EVENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is ScheduleEvent =>
        typeof e === 'object' && e !== null && typeof (e as ScheduleEvent).id === 'string',
    );
  } catch {
    return [];
  }
}

export async function saveEvents(events: ScheduleEvent[]): Promise<boolean> {
  try {
    await AsyncStorage.setItem(EVENTS_KEY, JSON.stringify(events));
    return true;
  } catch {
    return false;
  }
}

export async function addEvent(event: ScheduleEvent): Promise<boolean> {
  const events = await loadEvents();
  events.push(event);
  return saveEvents(events);
}

export async function updateEvent(
  id: string,
  patch: Partial<ScheduleEvent>,
): Promise<boolean> {
  const events = await loadEvents();
  const index = events.findIndex((e) => e.id === id);
  if (index === -1) return false;
  const { id: _ignored, ...rest } = patch;
  events[index] = { ...events[index], ...rest };
  return saveEvents(events);
}

export async function deleteEvent(id: string): Promise<boolean> {
  const events = await loadEvents();
  return saveEvents(events.filter((e) => e.id !== id));
}
