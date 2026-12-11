// Offline event storage via AsyncStorage. Loads are truthful: a read
// failure or corrupt payload is reported as 'error' / 'corrupt', never
// silently returned as an empty list (an empty list means "first run"
// and the app seeds over it — see B5). Writes resolve false on failure.

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ScheduleEvent } from './types';
import { validateStoredEvent } from './validateEvent';

export const EVENTS_KEY = '@schedule-alarm/events/v1';

/** Outcome of a storage load: 'ok' (valid array), 'empty' (nothing
 * stored yet), 'corrupt' (stored payload is not a JSON array),
 * 'error' (the read itself threw). */
export type LoadStatus = 'ok' | 'empty' | 'corrupt' | 'error';

export interface LoadResult {
  status: LoadStatus;
  events: ScheduleEvent[];
  /** Rows dropped by row validation (Task 12). */
  droppedCount: number;
}

/**
 * Pure classification of a stored payload. The tested seam for load
 * truthfulness: never confuses a failure with an empty store.
 * - raw === null or '[]' → 'empty'
 * - valid JSON array → 'ok' (each row must pass `validateStoredEvent`;
 *   invalid rows are dropped and counted in `droppedCount` — dropping
 *   is the recovery, so a corrupt row can never crash the Home render
 *   path; the dropped rows are rewritten out of storage only on the
 *   next successful save, never eagerly, so a failed load can never
 *   trigger a write)
 * - valid JSON but not an array, or unparseable JSON → 'corrupt'
 *   (events [], nothing written back)
 */
export function parseStoredEvents(raw: string | null): LoadResult {
  if (raw === null || raw === '[]') {
    return { status: 'empty', events: [], droppedCount: 0 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'corrupt', events: [], droppedCount: 0 };
  }
  if (!Array.isArray(parsed)) {
    return { status: 'corrupt', events: [], droppedCount: 0 };
  }
  const events: ScheduleEvent[] = [];
  let droppedCount = 0;
  for (const row of parsed) {
    const event = validateStoredEvent(row);
    if (event === null) {
      droppedCount += 1;
    } else {
      events.push(event);
    }
  }
  return { status: 'ok', events, droppedCount };
}

export async function loadEvents(): Promise<LoadResult> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(EVENTS_KEY);
  } catch {
    return { status: 'error', events: [], droppedCount: 0 };
  }
  return parseStoredEvents(raw);
}

/**
 * Module-level FIFO queue for storage writes (B6). Every write runs
 * inside `runExclusive`, so two concurrent read-modify-write calls
 * cannot interleave and lose one another's data. One promise chain,
 * FIFO, no timeout: AsyncStorage writes are local and fast, and a
 * timeout would reintroduce the race this queue exists to prevent.
 * A failed step never poisons the chain — the next write still runs.
 */
let writeQueue: Promise<unknown> = Promise.resolve();

export function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function saveEvents(events: ScheduleEvent[]): Promise<boolean> {
  return runExclusive(() => writeEvents(events));
}

/** Raw write, no queue: called by `saveEvents` and by the
 * read-modify-write helpers from inside their own `runExclusive`
 * (nesting `runExclusive` would deadlock — the inner step waits on a
 * chain the outer step has not finished yet). */
async function writeEvents(events: ScheduleEvent[]): Promise<boolean> {
  try {
    await AsyncStorage.setItem(EVENTS_KEY, JSON.stringify(events));
    return true;
  } catch {
    return false;
  }
}

export async function addEvent(event: ScheduleEvent): Promise<boolean> {
  return runExclusive(async () => {
    const result = await loadEvents();
    if (result.status !== 'ok' && result.status !== 'empty') return false;
    const events = result.events;
    events.push(event);
    return writeEvents(events);
  });
}

export async function updateEvent(
  id: string,
  patch: Partial<ScheduleEvent>,
): Promise<boolean> {
  return runExclusive(async () => {
    const events = (await loadEvents()).events;
    const index = events.findIndex((e) => e.id === id);
    if (index === -1) return false;
    const { id: _ignored, ...rest } = patch;
    events[index] = { ...events[index], ...rest };
    return writeEvents(events);
  });
}

export async function deleteEvent(id: string): Promise<boolean> {
  return runExclusive(async () => {
    const result = await loadEvents();
    if (result.status !== 'ok' && result.status !== 'empty') return false;
    return writeEvents(result.events.filter((e) => e.id !== id));
  });
}
