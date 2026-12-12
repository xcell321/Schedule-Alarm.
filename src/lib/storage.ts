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
  /** Wholly-past one-off events pruned from this load (R5-E1/W32) —
   * present on `loadEvents` results, not on `parseStoredEvents`. */
  prunedCount?: number;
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
  if (raw === null || raw.trim() === '[]') {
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
  // R5-A10 (S7): ids are unique — a later row with an id already seen
  // is a duplicate, dropped and counted (the first copy wins), so two
  // rows with one id can never collapse the id-map or double-ring.
  const seenIds = new Set<string>();
  for (const row of parsed) {
    const event = validateStoredEvent(row);
    if (event === null) {
      droppedCount += 1;
    } else if (seenIds.has(event.id)) {
      droppedCount += 1;
    } else {
      seenIds.add(event.id);
      events.push(event);
    }
  }
  return { status: 'ok', events, droppedCount };
}

/**
 * True when a one-off event has no occurrence left: its (possibly
 * next-day) end is at or before `now`. Recurring events always have a
 * next occurrence — there is no end date in the model — so they are
 * never past. An event still running (start past, end future) is not
 * wholly past either.
 */
export function isWhollyPastOneOff(event: ScheduleEvent, now: Date = new Date()): boolean {
  if (event.repeatWeekdays.length > 0) return false;
  const [year, month, day] = event.date.split('-').map(Number);
  const [endHour, endMinute] = event.endTime.split(':').map(Number);
  const end = new Date(year, month - 1, day, endHour, endMinute, 0, 0);
  if (event.endTimeNextDay) end.setDate(end.getDate() + 1);
  return end.getTime() <= now.getTime();
}

/**
 * Pure prune (R5-E1/W32): drops wholly-past one-off events, keeps
 * recurring events and anything with a future (or ongoing) occurrence.
 * Pruning is in-memory only — nothing is written back eagerly, so a
 * load can never trigger a write (same rule as dropped corrupt rows).
 */
export function prunePastOneOffEvents(
  events: ScheduleEvent[],
  now: Date = new Date(),
): { kept: ScheduleEvent[]; prunedCount: number } {
  const kept = events.filter((event) => !isWhollyPastOneOff(event, now));
  return { kept, prunedCount: events.length - kept.length };
}

/**
 * In-memory cache of the last validated store read (R5-E1/W32): a
 * `loadEvents` that re-read + re-validated from disk on every call
 * paid a full parse per toggle. The cache holds the validated,
 * UNPRUNED list — pruning is time-dependent, so `loadEvents` re-prunes
 * it against the caller's `now` on every call (cheap, pure, no disk
 * I/O). Invalidated on every successful write; a failed write leaves
 * the cache alone (disk is unchanged). Corrupt/error loads are never
 * cached, so a retry can succeed.
 */
let cachedEvents: ScheduleEvent[] | null = null;
let cachedStatus: 'ok' | 'empty' = 'empty';
let cachedDroppedCount = 0;

/** Test seam: drops the in-memory cache so a test's patched
 * AsyncStorage is read fresh instead of serving a previous test's store. */
export function clearEventsCache(): void {
  cachedEvents = null;
  cachedStatus = 'empty';
  cachedDroppedCount = 0;
}

/**
 * The stored truth: validated rows as they sit on disk, unpruned.
 * Every return is a fresh array copy, so a caller's push / index
 * assignment can never mutate the cached list before its write lands.
 * Read-modify-write helpers use this, NOT `loadEvents` — a wholly-past
 * event must stay updatable (a title-only edit of a past event,
 * R5-C6/S26, saves without rescheduling), even though the display list
 * prunes it away.
 */
async function loadStoredEvents(): Promise<LoadResult> {
  if (cachedEvents !== null) {
    return { status: cachedStatus, events: [...cachedEvents], droppedCount: cachedDroppedCount };
  }
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(EVENTS_KEY);
  } catch {
    return { status: 'error', events: [], droppedCount: 0 };
  }
  const parsed = parseStoredEvents(raw);
  if (parsed.status === 'ok' || parsed.status === 'empty') {
    cachedEvents = parsed.events;
    cachedStatus = parsed.status;
    cachedDroppedCount = parsed.droppedCount;
  }
  return { ...parsed, events: [...parsed.events] };
}

export async function loadEvents(now: Date = new Date()): Promise<LoadResult> {
  const stored = await loadStoredEvents();
  if (stored.status !== 'ok') {
    return { ...stored, prunedCount: 0 };
  }
  const { kept, prunedCount } = prunePastOneOffEvents(stored.events, now);
  return { ...stored, events: kept, prunedCount };
}

/** User-facing copy for the load-error screen (R5-C7/S56): a corrupt
 * payload and a transient read failure are different problems and say
 * so — the user can tell damaged data from a read that is worth
 * retrying. */
export function loadErrorCopy(status: 'corrupt' | 'error'): { title: string; message: string } {
  if (status === 'corrupt') {
    return {
      title: "Couldn't load your schedules",
      message: 'The saved data looks damaged, so nothing was loaded — your alarms were left untouched.',
    };
  }
  return {
    title: "Couldn't load your schedules",
    message: 'Your schedules could not be read right now — nothing was changed. Try again.',
  };
}

/**
 * Module-level FIFO queue for storage writes (B6). Every write runs
 * inside `runExclusive`, so two concurrent read-modify-write calls
 * cannot interleave and lose one another's data. One promise chain,
 * FIFO. A failed step never poisons the chain — the next write still
 * runs — and a hung step is rejected for its caller by the watchdog
 * below (S46), but the chain itself waits for the step to settle
 * (R6 W3, order over liveness): a late-landing write can never
 * clobber a newer one, at the cost that a never-settling write stalls
 * later writes until it settles.
 */
let writeQueue: Promise<unknown> = Promise.resolve();

/** How long a queued storage step may run before the watchdog rejects
 * it (S46). Local AsyncStorage writes are fast; 5s means something is
 * genuinely stuck, not slow. */
export const WRITE_QUEUE_TIMEOUT_MS = 5_000;

export function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const step = writeQueue.then(() => fn());
  const timed = new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      // S46 + S39: a hung step is logged (dev only — never in a
      // release build) and rejected for the caller; the queue does
      // NOT move on — it waits for the step to settle (R6 W3).
      if (process.env.NODE_ENV !== 'production') {
        console.warn(
          `[storage] write queue step timed out after ${WRITE_QUEUE_TIMEOUT_MS}ms`,
        );
      }
      reject(new Error(`Storage write timed out after ${WRITE_QUEUE_TIMEOUT_MS}ms`));
    }, WRITE_QUEUE_TIMEOUT_MS);
    step.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
  // R6 W3 (locked trade-off: order over liveness): the chain advances
  // ONLY when the step settles — never when the watchdog fires. A step
  // that resolves late still lands before any later write, so it can
  // never clobber a newer write; a step that never settles stalls
  // later writes until it settles (or the app restarts).
  writeQueue = step.then(
    () => undefined,
    () => undefined,
  );
  return timed;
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
    // The disk changed: the cache is stale, drop it (a failed write
    // leaves the cache alone — disk is unchanged then).
    clearEventsCache();
    return true;
  } catch {
    return false;
  }
}

export async function addEvent(event: ScheduleEvent): Promise<boolean> {
  return runExclusive(async () => {
    const result = await loadStoredEvents();
    if (result.status !== 'ok' && result.status !== 'empty') return false;
    const events = result.events;
    events.push(event);
    return writeEvents(events);
  });
}

/**
 * Patchable fields (R5-E1/S35): everything a caller may change. `id`
 * never moves and `createdAt` is immutable — both are stripped, as is
 * any field that is not a `ScheduleEvent` field at all.
 */
const UPDATEABLE_FIELDS = [
  'title',
  'date',
  'startTime',
  'endTime',
  'endTimeNextDay',
  'location',
  'repeatWeekdays',
  'alarms',
  'sourceText',
] as const;

export async function updateEvent(
  id: string,
  patch: Partial<ScheduleEvent>,
): Promise<boolean> {
  return runExclusive(async () => {
    // S34: the explicit status gate addEvent/deleteEvent already had —
    // a failed or corrupt load is refused, never treated as empty.
    const result = await loadStoredEvents();
    if (result.status !== 'ok' && result.status !== 'empty') return false;
    const events = result.events;
    const index = events.findIndex((e) => e.id === id);
    if (index === -1) return false;
    const allowed: Partial<ScheduleEvent> = {};
    for (const key of UPDATEABLE_FIELDS) {
      if (key in patch) {
        (allowed as Record<string, unknown>)[key] = patch[key];
      }
    }
    // S35: the merged row is re-validated — a patch that breaks the
    // row (bad date, bad alarm range) is refused, never written.
    const merged = { ...events[index], ...allowed };
    if (validateStoredEvent(merged) === null) return false;
    events[index] = merged;
    return writeEvents(events);
  });
}

export async function deleteEvent(id: string): Promise<boolean> {
  return runExclusive(async () => {
    const result = await loadStoredEvents();
    if (result.status !== 'ok' && result.status !== 'empty') return false;
    return writeEvents(result.events.filter((e) => e.id !== id));
  });
}
