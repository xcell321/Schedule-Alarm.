// Offline event storage via AsyncStorage. Loads are truthful: a read
// failure or corrupt payload is reported as 'error' / 'corrupt', never
// silently returned as an empty list (an empty list means "first run"
// and the app seeds over it — see B5). Writes resolve false on failure.

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ScheduleEvent } from './types';
import { logSchedulingFailure, persistFailureLog } from './outcomeLog';
import { validateStoredEvent } from './validateEvent';

export const EVENTS_KEY = '@schedule-alarm/events/v1';

/** Repair-pending sidecar key (R9 W4, D1): holds the newest intended
 * event list when a stale landing is detected, so a kill before the
 * repair lands can still heal on the next launch. The main events key
 * stays a plain JSON array — no migration, old payloads still parse. */
export const REPAIR_PENDING_KEY = '@schedule-alarm/repair-pending/v1';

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
  // R9 W4 (D1): a repair-pending sidecar means a previous launch died
  // after a stale landing but before the repair landed — the sidecar
  // holds the newest intended list, so it is the truth: re-write it
  // to EVENTS_KEY and serve it. A corrupt sidecar payload parses as
  // absent (same rule as `parseStoredEvents`: corrupt means absent,
  // never a crash), and a failed sidecar read is treated the same way
  // — the normal disk read below still runs.
  let pendingRaw: string | null = null;
  try {
    pendingRaw = await AsyncStorage.getItem(REPAIR_PENDING_KEY);
  } catch {
    // A failed sidecar read is treated like an absent sidecar —
    // `pendingRaw` stays null and the normal disk read below runs.
  }
  if (pendingRaw !== null) {
    const pending = parseStoredEvents(pendingRaw);
    if (pending.status === 'ok' || pending.status === 'empty') {
      // The re-write goes through `writeEvents`, so `latestEvents` /
      // `lastLandedEvents` match disk afterwards and the sidecar is
      // cleared once the healed list lands. If the re-write fails,
      // the sidecar list is still served for this load and the
      // sidecar stays, so the next load retries the heal.
      const healed = await writeEvents(pending.events);
      if (healed) {
        cachedEvents = pending.events;
        cachedStatus = pending.status;
        cachedDroppedCount = pending.droppedCount;
      }
      return { status: pending.status, events: [...pending.events], droppedCount: pending.droppedCount };
    }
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

/** True while a stall persist is still owed (R9 W10): set when the
 * watchdog's `persistFailureLog()` attempt fails, cleared when a
 * later `persistFailureLog()` call returns `true`. The reset path
 * retries while it is pending — one retry per reset, best-effort,
 * never blocking the queue. */
let stallPersistPending = false;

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
 * Test-only restart seam (R9 W4): drops all in-memory write-queue
 * state — `latestEvents`, `lastLandedEvents`, the queue chain, the
 * generation counter, and the stall flags — the way a killed process
 * restarts with none of it. The events cache is dropped separately
 * via `clearEventsCache()`. Never called in production.
 */
export function resetWriteQueueStateForTests(): void {
  writeQueue = Promise.resolve();
  writeGeneration = 0;
  latestEvents = null;
  lastLandedEvents = null;
  writeQueueStalled = false;
  stallRecorded = false;
  stallPersistPending = false;
}

/**
 * Persists the newest intended list under the repair-pending sidecar
 * (R9 W4, D1). Best-effort, direct `setItem`, never through
 * `runExclusive` — the sidecar must land even while the queue is
 * stalled or a hung step owns it. A failed sidecar write leaves the
 * in-memory repair to fix disk; it never breaks the queue.
 * Honest limit: the window is narrowed, not closed — this write is
 * itself a `setItem` that can be interrupted, so a kill between the
 * stale landing and this write landing still loses the newer state.
 * What T4 guarantees: a kill *after* the sidecar lands heals on the
 * next launch (see `loadStoredEvents`).
 */
function persistRepairPending(events: ScheduleEvent[]): void {
  try {
    void AsyncStorage.setItem(REPAIR_PENDING_KEY, JSON.stringify(events)).catch(() => {
      // Best-effort: never let a background sidecar write raise an
      // unhandled rejection or break the repair.
    });
  } catch {
    // Best-effort: the in-memory repair still runs; the sidecar
    // simply never existed for this stale landing.
  }
}

/**
 * Clears the repair-pending sidecar (R9 W4, D1). Best-effort, direct
 * `removeItem`, never through `runExclusive`. Called when disk holds
 * the newest intended state (`lastLandedEvents === latestEvents`),
 * so a later load never heals an older list over a newer disk.
 * Residual window, stated plainly: this remove is itself a bridge
 * call that can be interrupted — a kill after the newest write lands
 * but before this remove lands leaves a stale sidecar behind while
 * disk already holds the newest list, and the next load would heal
 * the older sidecar list over it. The window is one bridge call
 * wide (the remove is issued synchronously right after the landing
 * write, with no await between them), not the whole repair flight —
 * that is the narrowing T4 buys, not a closed window.
 */
function clearRepairPending(): void {
  try {
    void AsyncStorage.removeItem(REPAIR_PENDING_KEY).catch(() => {
      // Best-effort: a stale sidecar is harmless while disk holds
      // the newest list; the next stale landing overwrites it.
    });
  } catch {
    // Best-effort: same as a failed remove above.
  }
}

/**
 * Drops the hung chain and starts a fresh one (R7 W3, D3). Honest
 * guarantee (R8 W1, D1): a late-settling hung step can still
 * transiently overwrite disk — its physical `setItem` was already in
 * flight and cannot be recalled. The stale step is detected the moment
 * it settles (generation stamp) and the newest intended state is
 * re-written immediately. The watchdog already recorded the stall
 * once, so this path never re-logs it. A no-op when the queue is
 * not stalled, so a stray call can never break the serialization
 * of a healthy queue.
 */
export function resetStalledWriteQueue(): void {
  if (!writeQueueStalled) return;
  writeQueue = Promise.resolve();
  writeQueueStalled = false;
  // R9 W10: the old branch, guarded on `stallRecorded` being false,
  // was dead — the guard could never be true, because the watchdog
  // always sets `stallRecorded = true` in the same block that sets
  // `writeQueueStalled = true`, and `writeQueueStalled` is the only
  // way this reset path is entered. The branch is removed, not
  // "fixed in place". Instead, retry a stall persist that failed
  // while the queue was hung: the watchdog already logged the stall
  // once, so nothing is re-logged here. One retry per reset; if it
  // still fails, the flag stays pending for the next reset —
  // best-effort, never blocking the queue. `persistFailureLog`
  // writes AsyncStorage directly, never through `runExclusive`, so
  // it cannot nest or break the queue.
  if (stallPersistPending) {
    stallPersistPending = false;
    void persistFailureLog().then((ok) => {
      stallPersistPending = !ok;
    });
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
    resetStalledWriteQueue();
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
        // R9 W10: capture the result — a persist that fails while
        // storage is hung stays pending and is retried by the next
        // queue reset (`resetStalledWriteQueue`), instead of the
        // stall record silently never reaching the ring.
        void persistFailureLog().then((ok) => {
          stallPersistPending = !ok;
        });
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
        // state immediately as a direct write (R9 W3, D4 — never
        // queued, so a hung step ahead of it cannot starve it).
        // Both conjuncts matter: the generation check alone also
        // fires for healthy FIFO order, where an earlier step settles
        // before the newer write runs — but its payload lands before
        // the newer write, so disk already holds the newest list and
        // the landed check holds the repair back. A second stale
        // landing re-triggers repair through its own step's settled
        // handler instead of silently winning.
        const newest = latestEvents;
        if (
          value === true &&
          generationAtIssue < writeGeneration &&
          newest !== null &&
          lastLandedEvents !== newest &&
          !repairIssued
        ) {
          repairIssued = true;
          // R9 W4 (D1): persist the newest intended list under the
          // repair-pending sidecar BEFORE issuing the direct repair,
          // so a kill after this write lands can still heal on the
          // next launch. Best-effort, direct `setItem`, never
          // through `runExclusive`. Honest limit: the window is
          // narrowed, not closed — a kill between the stale landing
          // and this sidecar write landing still loses the newer
          // state (see `persistRepairPending`).
          persistRepairPending(latestEvents ?? newest);
          // R9 W3 (D4): the repair bypasses the queue — it calls the
          // raw `writeEvents` directly, never queued behind a hung
          // step, so a hung newer write can no longer starve it.
          // The re-read from R9 W2 stays: `latestEvents` is read at
          // call time, `newest` is only the fallback for a cleared
          // `latestEvents`.
          // Honest limit: the direct write can still race a hung
          // step that lands *after* it; that landing is itself a
          // stale landing, so the hung step's own settled handler
          // fires a repair for it. The wrong-disk window is bounded
          // by the next repair, not eliminated.
          void writeEvents(latestEvents ?? newest).then(() => {
            // Post-write re-check: if the newest intended state
            // moved on (or this write failed) while the direct write
            // was in flight, re-issue once so the newest list still
            // lands. One re-issue only — never a loop.
            const current = latestEvents;
            if (current !== null && lastLandedEvents !== current) {
              void writeEvents(current).catch(() => {
                // Best-effort repair: a failed re-issue leaves the
                // next repair (or the next write) to fix disk.
                // Never let a background repair raise an unhandled
                // rejection.
              });
            }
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

/**
 * R9 W5: a watchdog timeout must flow through the existing failure
 * paths — every App handler only tests the boolean (`!saved` →
 * Alert + rollback), so a `runExclusive` rejection bypassed ALL of
 * them. The four helpers convert a rejection to `false` (one shape,
 * used identically in all four). `runExclusive` itself is unchanged:
 * the reconcile path in `notifications.ts` keeps its rejection
 * behaviour.
 */
export async function saveEvents(events: ScheduleEvent[]): Promise<boolean> {
  return runExclusive(() => writeEvents(events)).catch(() => false);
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
    // R9 W4 (D1): disk now holds the newest intended state, so no
    // repair is pending — clear the sidecar. Only when the landed
    // payload is still the newest intent: a stale landing (an older
    // payload landing after newer intent was set) must NOT clear it.
    // Best-effort, direct `removeItem`, never through `runExclusive`.
    if (lastLandedEvents === latestEvents) {
      clearRepairPending();
    }
    return true;
  } catch {
    return false;
  }
}

export async function addEvent(event: ScheduleEvent): Promise<boolean> {
  // R9 W5: a watchdog timeout resolves `false`, never rejects — see
  // `saveEvents`.
  return runExclusive(async () => {
    const result = await loadStoredEvents();
    if (result.status !== 'ok' && result.status !== 'empty') return false;
    const events = result.events;
    events.push(event);
    return writeEvents(events);
  }).catch(() => false);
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
  // R9 W5: a watchdog timeout resolves `false`, never rejects — see
  // `saveEvents`.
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
  }).catch(() => false);
}

export async function deleteEvent(id: string): Promise<boolean> {
  // R9 W5: a watchdog timeout resolves `false`, never rejects — see
  // `saveEvents`.
  return runExclusive(async () => {
    const result = await loadStoredEvents();
    if (result.status !== 'ok' && result.status !== 'empty') return false;
    return writeEvents(result.events.filter((e) => e.id !== id));
  }).catch(() => false);
}
