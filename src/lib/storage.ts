// Offline event storage via AsyncStorage. Loads are truthful: a read
// failure or corrupt payload is reported as 'error' / 'corrupt', never
// silently returned as an empty list (an empty list means "first run"
// and the app seeds over it — see B5). Writes resolve false on failure.

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ScheduleEvent } from './types';
import { logSchedulingFailure, persistFailureLog } from './outcomeLog';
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
 * runs. A hung step is rejected for its caller by the watchdog below
 * (S46) and marks the queue stalled (R7 W3, D3): the NEXT write
 * resets to a fresh chain instead of waiting forever. This explicitly
 * reverses the R6 W3 order-over-liveness trade-off for a step that
 * never settles — it has no order left to protect. Honest guarantee
 * (R8 W1, D1): a physical `setItem` already in flight when the
 * watchdog fires CANNOT be recalled, so a late landing can still
 * transiently overwrite disk with an older list; the stale step is
 * detected the moment it settles (generation stamp) and the newest
 * intended state is re-written immediately, bounding the wrong-disk
 * window to the repair write.
 */
let writeQueue: Promise<unknown> = Promise.resolve();

/** Generation counter for queued writes (R8 W1, D1): incremented on
 * every `runExclusive` entry. Each step captures the generation at
 * issue; a step that settles after a newer write was issued is stale
 * — its payload is older than the newest intended state. */
let writeGeneration = 0;

/** The newest intended event list (R8 W1, D1): updated to the payload
 * on every `writeEvents` call — i.e. by `saveEvents`, `addEvent`,
 * `updateEvent`, and `deleteEvent`. A stale step's repair re-writes
 * this, never an older payload. */
let latestEvents: ScheduleEvent[] | null = null;

/** The payload of the last `writeEvents` whose `setItem` actually
 * landed on disk (R8 W1, D1). A step is only stale when the last
 * landing is NOT the newest intended state — healthy FIFO order also
 * leaves an earlier step's generation behind the newest issued one,
 * but its payload lands before the newer write, so it never clobbers
 * and must not trigger a repair. */
let lastLandedEvents: ScheduleEvent[] | null = null;

/** Set by the watchdog when a queued step never settles (R7 W3, D3).
 * While set, the next `runExclusive` call resets the chain first. */
let writeQueueStalled = false;

/** True once the current stall episode has been recorded in the
 * failure log, so the watchdog and the reset cannot log the same
 * stall twice. */
let stallRecorded = false;

/** How long a queued storage step may run before the watchdog rejects
 * it (S46). Local AsyncStorage writes are fast; 5s means something is
 * genuinely stuck, not slow. */
export const WRITE_QUEUE_TIMEOUT_MS = 5_000;

/** True when the watchdog has fired on a step that never settled and
 * no write has reset the queue since (R7 W3). */
export function isWriteQueueStalled(): boolean {
  return writeQueueStalled;
}

/**
 * Drops the hung chain and starts a fresh one (R7 W3, D3). Honest
 * guarantee (R8 W1, D1): a late-settling hung step can still
 * transiently overwrite disk — its physical `setItem` was already in
 * flight and cannot be recalled. The stale step is detected the moment
 * it settles (generation stamp) and the newest intended state is
 * re-written immediately. Logs the stall via `logSchedulingFailure`
 * unless the watchdog already recorded this stall episode. A no-op
 * when the queue is not stalled, so a stray call can never break the
 * serialization of a healthy queue.
 */
export function resetStalledWriteQueue(reason: string): void {
  if (!writeQueueStalled) return;
  writeQueue = Promise.resolve();
  writeQueueStalled = false;
  if (!stallRecorded) {
    logSchedulingFailure(reason);
    // R8 W2 (D2): persist the stall in the failure ring — the
    // in-memory log alone dies with the process, so the stall would
    // never reach Home "Alarm history" after a restart. Best-effort:
    // `persistFailureLog` writes AsyncStorage directly, never through
    // `runExclusive`, so it cannot nest or break the queue.
    void persistFailureLog();
  }
  stallRecorded = false;
}

export function runExclusive<T>(fn: () => Promise<T>, timeoutMs: number = WRITE_QUEUE_TIMEOUT_MS): Promise<T> {
  // R8 W1 (D1): stamp the generation at issue — a step that settles
  // after a newer write was issued is stale and gets repaired on
  // settle (see the step-settled handler below).
  writeGeneration += 1;
  const generationAtIssue = writeGeneration;
  // One stale landing issues at most one repair (R8 W1): the handler
  // below runs once per step, and this flag is its guard.
  let repairIssued = false;
  // R7 W3 (D3): a stalled queue recovers on the next write — reset
  // to a fresh chain first, then run. The hung step is dropped; its
  // late landing can still transiently overwrite disk with an older
  // list (its physical `setItem` cannot be recalled) — the stale step
  // is detected on settle and the newest state is re-written
  // immediately (R8 W1, D1).
  if (writeQueueStalled) {
    resetStalledWriteQueue('Storage write queue stalled — starting fresh');
  }
  const step = writeQueue.then(() => fn());
  const timed = new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      // S46 + S39 + R7 W3: a hung step is recorded in the failure log
      // (console only in dev, inside `logSchedulingFailure`) and
      // rejected for the caller; the queue is marked stalled so the
      // next write starts fresh instead of waiting on it forever.
      writeQueueStalled = true;
      if (!stallRecorded) {
        logSchedulingFailure(
          `Storage write queue stalled after ${timeoutMs}ms`,
        );
        stallRecorded = true;
        // R8 W2 (D2): persist the stall in the failure ring, so it
        // survives a restart and appears in Home "Alarm history".
        // Best-effort — a failed ring write never breaks the queue.
        void persistFailureLog();
      }
      reject(new Error(`Storage write timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    step.then(
      (value) => {
        clearTimeout(timer);
        // R8 W1 (D1): the step settled — but if a newer write was
        // issued since AND the last thing to land on disk is not the
        // newest intended state, this step is stale: its older payload
        // just overwrote the newer one. Re-write the newest intended
        // state immediately as a fresh chain step (never nested
        // `runExclusive` — this handler runs outside the step body,
        // so it cannot deadlock). Both conjuncts matter: the
        // generation check alone also fires for healthy FIFO order,
        // where an earlier step settles before the newer write runs —
        // and the repair itself is generation-stamped, so without the
        // landed check each repair would spawn the next one forever.
        // The repair write is itself generation-stamped, so a second
        // stale landing re-triggers repair instead of silently
        // winning.
        const newest = latestEvents;
        if (
          generationAtIssue < writeGeneration &&
          newest !== null &&
          lastLandedEvents !== newest &&
          !repairIssued
        ) {
          repairIssued = true;
          void runExclusive(() => writeEvents(newest)).catch(() => {
            // The repair hung; the watchdog already recorded the
            // stall (surfaced by T2's stall path). Never let a
            // background repair raise an unhandled rejection.
          });
        }
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
  // The chain advances ONLY when the step settles — unless the
  // watchdog marked the queue stalled, in which case the next
  // `runExclusive` call drops this chain via `resetStalledWriteQueue`
  // (R7 W3, D3). A step that settles late while the queue is healthy
  // still lands before any later write, so it can never clobber a
  // newer write; a step that never settles stalls later writes only
  // until the next write resets the queue.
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
  // R8 W1 (D1): this is the newest intended state — every write path
  // (`saveEvents`, `addEvent`, `updateEvent`, `deleteEvent`) funnels
  // through here, so a stale step's repair re-writes this payload.
  // Recorded before the write lands: the intent is newest from the
  // moment the step runs, even if this `setItem` itself then hangs.
  latestEvents = events;
  try {
    await AsyncStorage.setItem(EVENTS_KEY, JSON.stringify(events));
    // R8 W1 (D1): this payload is now the last one on disk — the
    // settled handler compares it against `latestEvents` to tell a
    // stale landing (older payload on disk) from healthy FIFO order.
    // Updated only on success: a failed write lands nothing.
    lastLandedEvents = events;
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
