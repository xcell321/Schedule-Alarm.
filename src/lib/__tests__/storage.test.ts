import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  addEvent,
  clearEventsCache,
  deleteEvent,
  EVENTS_KEY,
  isWriteQueueStalled,
  loadEvents,
  parseStoredEvents,
  prunePastOneOffEvents,
  runExclusive,
  saveEvents,
  updateEvent,
  WRITE_QUEUE_TIMEOUT_MS,
} from '../storage';
import { clearFailureLog, FAILURE_LOG_KEY, getFailureLog, loadPersistedFailureLog } from '../outcomeLog';
import { addDaysIso, toLocalIsoDate } from '../dates';
import type { ScheduleEvent } from '../types';

// R5-E1 (W32): the in-memory cache must never leak between tests — a
// stale cache would make a patched-AsyncStorage test read yesterday's
// store instead of the mock in front of it.
beforeEach(() => {
  clearEventsCache();
});

function makeEvent(id: string, title: string): ScheduleEvent {
  return {
    id,
    title,
    date: '2026-12-14',
    startTime: '08:00',
    endTime: '09:00',
    location: 'Room 1',
    repeatWeekdays: [],
    alarms: [],
    createdAt: '2026-12-11T00:00:00.000Z',
  };
}

test('parseStoredEvents(null) is empty, not an error', () => {
  const result = parseStoredEvents(null);
  assert.equal(result.status, 'empty');
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 0);
});

test("parseStoredEvents('[]') is empty", () => {
  const result = parseStoredEvents('[]');
  assert.equal(result.status, 'empty');
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 0);
});

test("parseStoredEvents('not json') is corrupt", () => {
  const result = parseStoredEvents('not json');
  assert.equal(result.status, 'corrupt');
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 0);
});

test("parseStoredEvents('{\"a\":1}') is corrupt (valid JSON, not an array)", () => {
  const result = parseStoredEvents('{"a":1}');
  assert.equal(result.status, 'corrupt');
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 0);
});

test('parseStoredEvents(valid JSON of two events) is ok with both events', () => {
  const events = [makeEvent('e1', 'First'), makeEvent('e2', 'Second')];
  const result = parseStoredEvents(JSON.stringify(events));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.events, events);
  assert.equal(result.droppedCount, 0);
});

// R5-A10 (S7): a stored list with the same id twice drops the
// duplicate, keeping the first, and reports it in droppedCount — two
// rows with one id must never collapse the id-map (or double-ring).
test('duplicate event ids are rejected on load', () => {
  const first = makeEvent('e1', 'First');
  const duplicate = makeEvent('e1', 'Second with the same id');
  const result = parseStoredEvents(JSON.stringify([first, duplicate]));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.events, [first]);
  assert.equal(result.droppedCount, 1);
});

// B4: a stored row without an `alarms` array must be dropped, not
// crash the Home render path (`event.alarms.filter`).
test('parseStoredEvents drops a row missing alarms and counts it', () => {
  const valid = makeEvent('e1', 'First');
  const { alarms: _dropped, ...rowMissingAlarms } = makeEvent('e2', 'Second');
  const result = parseStoredEvents(JSON.stringify([valid, rowMissingAlarms]));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.events, [valid]);
  assert.equal(result.droppedCount, 1);
  assert.ok(Array.isArray(_dropped), 'the stripped key was the alarms array');
});

// B4: a row with an impossible calendar date is dropped the same way.
test("parseStoredEvents drops a row with date '2026-13-40' and counts it", () => {
  const valid = makeEvent('e1', 'First');
  const badDate = { ...makeEvent('e2', 'Second'), date: '2026-13-40' };
  const result = parseStoredEvents(JSON.stringify([valid, badDate]));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.events, [valid]);
  assert.equal(result.droppedCount, 1);
});

// B6: two addEvent calls fired concurrently must both persist. The real
// AsyncStorage throws "window is not defined" under node/tsx, so the
// test patches its getItem/setItem surface (the same module object
// storage.ts uses) with an in-memory Map. The small delay in getItem
// simulates real AsyncStorage latency and makes the read-modify-write
// interleave deterministic: without serialization both loads see an
// empty store and the second save overwrites the first.
test('concurrent addEvent calls both persist (no lost write)', async (t) => {
  const store = new Map<string, string>();
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.getItem = async (key: string) => {
    // Snapshot the value at call time, then delay: this models a read
    // issued before a competing write lands — the interleave that
    // exposes the read-modify-write race.
    const value = store.get(key) ?? null;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return value;
  };
  AsyncStorage.setItem = async (key: string, value: string) => {
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  const [okA, okB] = await Promise.all([
    addEvent(makeEvent('a', 'First')),
    addEvent(makeEvent('b', 'Second')),
  ]);
  assert.equal(okA, true);
  assert.equal(okB, true);

  const loaded = await loadEvents();
  assert.equal(loaded.status, 'ok');
  assert.deepEqual(
    loaded.events.map((e) => e.id).sort(),
    ['a', 'b'],
  );
});

// R2-B1: a failing read must never be treated as an empty store — the
// mutator must refuse and write nothing, or a transient read failure
// overwrites the whole schedule with [newEvent] only.
test('addEvent returns false and never writes when the read throws (R2-B1)', async (t) => {
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let setItemCalled = false;
  AsyncStorage.getItem = async () => {
    throw new Error('read failed');
  };
  AsyncStorage.setItem = async () => {
    setItemCalled = true;
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.equal(await addEvent(makeEvent('e1', 'First')), false);
  assert.equal(setItemCalled, false);
});

test('deleteEvent returns false and never writes when the read throws (R2-B1)', async (t) => {
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let setItemCalled = false;
  AsyncStorage.getItem = async () => {
    throw new Error('read failed');
  };
  AsyncStorage.setItem = async () => {
    setItemCalled = true;
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.equal(await deleteEvent('e1'), false);
  assert.equal(setItemCalled, false);
});

test('addEvent returns false and never writes when the payload is corrupt (R2-B1)', async (t) => {
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let setItemCalled = false;
  AsyncStorage.getItem = async () => 'not json';
  AsyncStorage.setItem = async () => {
    setItemCalled = true;
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.equal(await addEvent(makeEvent('e1', 'First')), false);
  assert.equal(setItemCalled, false);
});

test('deleteEvent returns false and never writes when the payload is corrupt (R2-B1)', async (t) => {
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let setItemCalled = false;
  AsyncStorage.getItem = async () => 'not json';
  AsyncStorage.setItem = async () => {
    setItemCalled = true;
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.equal(await deleteEvent('e1'), false);
  assert.equal(setItemCalled, false);
});

// R2-B1, now an explicit gate (R5-E1/S34): a failing read must never
// be treated as an empty store — updateEvent refuses and writes
// nothing, the same gate addEvent/deleteEvent already had.
test('updateEvent returns false and never writes when the read throws (R2-B1)', async (t) => {
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let setItemCalled = false;
  AsyncStorage.getItem = async () => {
    throw new Error('read failed');
  };
  AsyncStorage.setItem = async () => {
    setItemCalled = true;
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.equal(await updateEvent('e1', { title: 'Changed' }), false);
  assert.equal(setItemCalled, false);
});

// R2-B1: a write failure after a good load must still report false and
// leave the stored bytes untouched (writeEvents already does this —
// this pins it so the gate cannot break it).
test('addEvent returns false and stored bytes are unchanged when the write throws', async (t) => {
  const store = new Map<string, string>();
  const seeded = JSON.stringify([makeEvent('e1', 'First'), makeEvent('e2', 'Second')]);
  store.set(EVENTS_KEY, seeded);
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async () => {
    throw new Error('write failed');
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.equal(await addEvent(makeEvent('e3', 'Third')), false);
  assert.equal(store.get(EVENTS_KEY), seeded);
});

// R2-B1: the gate must not refuse a genuinely empty store — getItem
// returning null (status 'empty') must still let the first save succeed.
test('addEvent succeeds on an empty store', async (t) => {
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let captured: string | undefined;
  AsyncStorage.getItem = async () => null;
  AsyncStorage.setItem = async (_key: string, value: string) => {
    captured = value;
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.equal(await addEvent(makeEvent('e1', 'First')), true);
  assert.deepEqual(JSON.parse(captured as string), [makeEvent('e1', 'First')]);
});

// ---------------------------------------------------------------------------
// R5-E1 (W32, S34, S35, S46, S67)
// ---------------------------------------------------------------------------

/** An event `daysAhead` from today, computed from the test's `now` —
// never a fixed calendar date. */
function relativeEvent(
  id: string,
  daysAhead: number,
  startTime = '08:00',
  endTime = '09:00',
  extra: Partial<ScheduleEvent> = {},
): ScheduleEvent {
  return {
    ...makeEvent(id, id),
    date: addDaysIso(toLocalIsoDate(new Date()), daysAhead),
    startTime,
    endTime,
    ...extra,
  };
}

/** Patches AsyncStorage with an in-memory Map seeded with `events`,
 * counts get/set calls, and restores the originals after the test. */
function patchStoreWith(
  t: { after: (fn: () => void) => void },
  events: ScheduleEvent[],
  raw?: string,
) {
  const store = new Map<string, string>();
  store.set(EVENTS_KEY, raw ?? JSON.stringify(events));
  let getCalls = 0;
  let setCalls = 0;
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.getItem = async (key: string) => {
    getCalls += 1;
    return store.get(key) ?? null;
  };
  AsyncStorage.setItem = async (key: string, value: string) => {
    setCalls += 1;
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });
  return { store, getCalls: () => getCalls, setCalls: () => setCalls };
}

test("parseStoredEvents('  []  ') is empty, not ok (S67)", () => {
  const result = parseStoredEvents('  []  ');
  assert.equal(result.status, 'empty');
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 0);
});

test("loadEvents treats whitespace-padded '[]' as empty, so the app seeds (S67)", async (t) => {
  patchStoreWith(t, [], '  []  ');
  const result = await loadEvents();
  assert.equal(result.status, 'empty');
  assert.deepEqual(result.events, []);
});

test('updateEvent returns false and never writes when the payload is corrupt (S34)', async (t) => {
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let setItemCalled = false;
  AsyncStorage.getItem = async () => 'not json';
  AsyncStorage.setItem = async () => {
    setItemCalled = true;
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.equal(await updateEvent('e1', { title: 'Changed' }), false);
  assert.equal(setItemCalled, false);
});

test('updateEvent strips non-allowlisted fields and re-validates the merged row (S35)', async (t) => {
  const patched = patchStoreWith(t, [makeEvent('e1', 'First')]);

  // `extraField` is not a ScheduleEvent field, `createdAt` is immutable,
  // and `id` must never move — none of them may land in storage.
  assert.equal(
    await updateEvent('e1', {
      title: 'Renamed',
      extraField: 'x',
      createdAt: '2000-01-01T00:00:00.000Z',
      id: 'other',
    } as unknown as Partial<ScheduleEvent>),
    true,
  );
  const loaded = await loadEvents();
  assert.equal(loaded.events[0].title, 'Renamed');
  assert.equal('extraField' in loaded.events[0], false);
  assert.equal(loaded.events[0].createdAt, '2026-12-11T00:00:00.000Z');
  assert.equal(loaded.events[0].id, 'e1');

  // Re-validation: a patch that breaks the row is refused and the stored
  // row is left untouched.
  assert.equal(await updateEvent('e1', { date: '2026-13-40' }), false);
  const reloaded = await loadEvents();
  assert.equal(reloaded.events[0].date, '2026-12-14');
  assert.equal(reloaded.events[0].title, 'Renamed');
  assert.equal(patched.setCalls(), 1);
});

test('loadEvents does not re-read from disk on every call (W32)', async (t) => {
  const patched = patchStoreWith(t, [relativeEvent('e1', 2)]);
  const first = await loadEvents();
  assert.equal(first.status, 'ok');
  assert.equal(first.events.length, 1);
  const second = await loadEvents();
  assert.deepEqual(second.events, first.events);
  assert.equal(patched.getCalls(), 1);
});

test('a load + update + load sequence uses fewer AsyncStorage reads than before (W32)', async (t) => {
  const patched = patchStoreWith(t, [relativeEvent('e1', 2)]);
  await loadEvents();
  assert.equal(await updateEvent('e1', { title: 'Renamed' }), true);
  await loadEvents();
  // Without the cache this sequence reads three times (one per load);
  // with it the update's internal load is a cache hit and only the
  // post-write load re-reads — 2 reads, 1 write.
  assert.equal(patched.getCalls(), 2);
  assert.equal(patched.setCalls(), 1);
});

test('loadEvents prunes wholly-past one-off events but keeps recurring and future ones (W32)', async (t) => {
  const now = new Date();
  const past = relativeEvent('past', -2);
  const future = relativeEvent('future', 2);
  const recurring = relativeEvent('recurring', -7, '08:00', '09:00', {
    repeatWeekdays: [0, 1, 2, 3, 4, 5, 6],
  });
  patchStoreWith(t, [past, future, recurring]);
  const loaded = await loadEvents(now);
  assert.equal(loaded.status, 'ok');
  assert.deepEqual(
    loaded.events.map((e) => e.id).sort(),
    ['future', 'recurring'],
  );
  assert.equal(loaded.prunedCount, 1);
});

test('prunePastOneOffEvents keeps an ongoing one-off event (W32)', () => {
  const now = new Date();
  const start = new Date(now.getTime() - 60 * 60 * 1000);
  const end = new Date(now.getTime() + 60 * 60 * 1000);
  const fmt = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const ongoing: ScheduleEvent = {
    ...makeEvent('ongoing', 'Ongoing'),
    date: toLocalIsoDate(now),
    startTime: fmt(start),
    endTime: fmt(end),
    endTimeNextDay: toLocalIsoDate(end) !== toLocalIsoDate(now),
  };
  const { kept, prunedCount } = prunePastOneOffEvents([ongoing], now);
  assert.equal(prunedCount, 0);
  assert.deepEqual(kept, [ongoing]);
});

test('updateEvent can still update a wholly-past event (title-only edit path)', async (t) => {
  // The public load prunes past one-offs, but the read-modify-write
  // path must still find them — a title-only edit of a past event
  // (R5-C6/S26) saves without rescheduling, and must not be refused
  // here because the event was pruned from the display list.
  patchStoreWith(t, [relativeEvent('past', -2)]);
  assert.equal(await updateEvent('past', { title: 'Renamed past event' }), true);
  const stored = await loadEvents();
  assert.equal(stored.events.length, 0); // still pruned from the display list
});

/** Polls `check()` until it returns true (or fails after `timeoutMs`):
 * a repair settles asynchronously after a hung step is released, so
 * the test must wait for the repair write instead of reading the store
 * synchronously — a synchronous read can observe the store before the
 * stale landing even happens (the hung `setItem` resumes on a
 * microtask, which runs after the awaiting test continuation). */
async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      assert.fail('timed out waiting for the expected store state');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// R8 W1 (D1): the R7 W3 test pinned liveness only — the late landing
// could still overwrite the store with the older list. The fix
// detects the stale landing the moment it settles and re-writes the
// newest intended state, so the final store contents must equal the
// newest list (event D present).
test('a late-landing hung write is repaired — final store contents equal the newest list (R8 W1)', async (t) => {
  clearFailureLog();
  const listA = [relativeEvent('a', 2), relativeEvent('b', 2), relativeEvent('c', 2)];
  const listB = [...listA, relativeEvent('d', 2)];
  // Only the first setItem hangs (until released, past the watchdog);
  // later ones are immediate — this models a hung bridge that
  // eventually lands.
  const store = new Map<string, string>();
  store.set(EVENTS_KEY, JSON.stringify([]));
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let releaseFirst!: () => void;
  const firstHung = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let setItemCalls = 0;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    // Only events writes are counted / hung: the watchdog's ring write
    // (R8 W2, a different key) passes through immediately and must not
    // shift the repair counts below.
    if (key === EVENTS_KEY) {
      setItemCalls += 1;
      if (setItemCalls === 1) {
        await firstHung;
      }
    }
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  // Step A hangs in setItem; the watchdog rejects its caller at ~5 s.
  const first = saveEvents(listA);
  await assert.rejects(first, /timed out/i);
  assert.equal(isWriteQueueStalled(), true);
  // Step B lands promptly with the newest list (event D present).
  assert.equal(await saveEvents(listB), true);
  assert.equal(store.get(EVENTS_KEY), JSON.stringify(listB));
  // Release the hung step: it lands with the older list, transiently
  // overwriting disk — then the repair re-writes the newest list.
  // Wait on the repair's `setItem` call (A, B, repair = 3): the
  // repair's write runs synchronously inside its `setItem` invocation,
  // so once the third call is observed the store already holds the
  // newest list.
  releaseFirst();
  await waitFor(() => setItemCalls === 3);
  assert.equal(store.get(EVENTS_KEY), JSON.stringify(listB));
  // A, B, plus exactly one repair write.
  assert.equal(setItemCalls, 3);
});

// R8 W1 (D1, Review Focus 1): a second stale landing must re-trigger
// repair instead of silently winning — the repair write is itself
// generation-stamped, so each stale landing issues its own repair.
test('a second stale landing re-triggers repair (R8 W1)', async (t) => {
  clearFailureLog();
  const listA1 = [relativeEvent('a', 2), relativeEvent('b', 2)];
  const listA2 = [...listA1, relativeEvent('c', 2)];
  const listB = [...listA2, relativeEvent('d', 2)];
  // The first two setItems hang (until released, each past its own
  // watchdog); later ones are immediate.
  const store = new Map<string, string>();
  store.set(EVENTS_KEY, JSON.stringify([]));
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const firstHung = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const secondHung = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  let setItemCalls = 0;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    // Only events writes are counted / hung: the watchdog's ring writes
    // (R8 W2, a different key) pass through immediately and must not
    // shift the repair counts below.
    if (key === EVENTS_KEY) {
      setItemCalls += 1;
      if (setItemCalls === 1) {
        await firstHung;
      } else if (setItemCalls === 2) {
        await secondHung;
      }
    }
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  // Step A1 hangs; the watchdog rejects it at ~5 s.
  const first = saveEvents(listA1);
  await assert.rejects(first, /timed out/i);
  assert.equal(isWriteQueueStalled(), true);
  // Step A2 hangs on the fresh chain; the watchdog rejects it at ~5 s.
  const second = saveEvents(listA2);
  await assert.rejects(second, /timed out/i);
  assert.equal(isWriteQueueStalled(), true);
  // Step B lands with the newest list (event D present).
  assert.equal(await saveEvents(listB), true);
  assert.equal(store.get(EVENTS_KEY), JSON.stringify(listB));
  // Release the first hung step: it lands stale, the repair rewrites
  // the newest list. Wait on the repair's `setItem` call (A1, A2, B,
  // repair = 4) before asserting.
  releaseFirst();
  await waitFor(() => setItemCalls === 4);
  assert.equal(store.get(EVENTS_KEY), JSON.stringify(listB));
  // Release the second hung step: it lands stale AFTER the first
  // repair — the repair must re-trigger, not let A2 win. Wait on the
  // second repair's `setItem` call (5 total) before asserting.
  releaseSecond();
  await waitFor(() => setItemCalls === 5);
  assert.equal(store.get(EVENTS_KEY), JSON.stringify(listB));
  // A1, A2, B, plus exactly one repair per stale landing.
  assert.equal(setItemCalls, 5);
});

// R8 W1 (D1): the false D3 guarantee must not survive anywhere in
// storage.ts — a late landing is detected and repaired, never ignored.
test('no false "ignored, never applied" guarantee remains in storage.ts (R8 W1)', () => {
  const storageSrc = readFileSync(new URL('../storage.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(storageSrc, /ignored, never applied/, 'no false D3 guarantee remains');
});

// R8 W2 (D2): the stall must survive a restart — the watchdog persists
// it to the failure ring, so Home "Alarm history" shows it after the
// app is relaunched (the R7 plan promised this; it never landed).
test('a watchdog stall is persisted to the failure ring (R8 W2)', async (t) => {
  clearFailureLog();
  const store = new Map<string, string>();
  store.set(EVENTS_KEY, JSON.stringify([]));
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let releaseFirst!: () => void;
  const firstHung = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let eventsSetCalls = 0;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    // Only the events write hangs — the ring write the watchdog issues
    // must land promptly, or the stall could never be persisted.
    if (key === EVENTS_KEY) {
      eventsSetCalls += 1;
      if (eventsSetCalls === 1) {
        await firstHung;
      }
    }
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
    releaseFirst();
  });

  // Drive a hung step past the watchdog (~5 s).
  const first = saveEvents([relativeEvent('a', 2)]);
  await assert.rejects(first, /timed out/i);
  assert.equal(isWriteQueueStalled(), true);
  // The stall record survived in the persisted ring, not just memory.
  await waitFor(() => store.has(FAILURE_LOG_KEY));
  const persisted = await loadPersistedFailureLog();
  assert.ok(
    persisted.some((record) => /stalled/i.test(record.reason)),
    'the stall was persisted to the failure ring',
  );
});

// R7 W3 (D3, supersedes R6 W3): the R6 order-over-liveness trade-off
// is explicitly reversed for a step that never settles in time. The
// watchdog rejects the first caller at ~5 s and marks the queue
// stalled; the second write does NOT wait for the slow step — it
// resets to a fresh chain and resolves promptly. The slow step's
// physical write was already issued to AsyncStorage before the
// watchdog fired, so the queue cannot recall it: this test pins the
// liveness (second write resolves fast, stall recorded) only — the
// final store contents are asserted by the R8 W1 repair test above,
// which proves the late landing is detected on settle and the newest
// list is re-written. A step that never settles has no order left to
// protect.
test('a slow write past the watchdog is dropped — the next write starts fresh (R7 W3)', async (t) => {
  clearFailureLog();
  const started = Date.now();
  // Only the first setItem is slow (~6 s, past the watchdog); later
  // ones are immediate — this models a hung bridge that eventually
  // lands. The store is seeded empty; the monkey-patch is the suite's
  // existing AsyncStorage patch, with the delay added.
  const slowMs = WRITE_QUEUE_TIMEOUT_MS + 1000;
  const store = new Map<string, string>();
  store.set(EVENTS_KEY, JSON.stringify([]));
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  let setItemCalls = 0;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    setItemCalls += 1;
    if (setItemCalls === 1) {
      await new Promise((resolve) => setTimeout(resolve, slowMs));
    }
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  const first = addEvent(relativeEvent('first', 2));
  // The first caller is rejected by the watchdog at ~5 s...
  await assert.rejects(first, /timed out/i);
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= WRITE_QUEUE_TIMEOUT_MS, `watchdog fired too early: ${elapsed}ms`);
  assert.ok(elapsed < WRITE_QUEUE_TIMEOUT_MS + 5000, `watchdog fired too late: ${elapsed}ms`);
  assert.equal(isWriteQueueStalled(), true);
  // ...and the second write starts fresh instead of waiting for the
  // slow step to land (~6 s): it resolves well before the slow step
  // could have settled.
  const secondStarted = Date.now();
  assert.equal(await addEvent(relativeEvent('second', 2)), true);
  const secondElapsed = Date.now() - secondStarted;
  assert.ok(
    secondElapsed < slowMs - WRITE_QUEUE_TIMEOUT_MS,
    `second write waited on the hung step: ${secondElapsed}ms`,
  );
  assert.equal(isWriteQueueStalled(), false);
  assert.ok(
    getFailureLog().some((record) => /stall/i.test(record.reason)),
    'the stall was recorded in the failure log',
  );
});

// R7 W3 (D3): a hung step must not stall later writes forever. The
// watchdog rejects the hung step's caller and marks the queue stalled;
// the NEXT runExclusive call resets to a fresh chain, so the later
// write resolves instead of waiting on a step that never settles.
// Only the timed wrapper's rejection is awaited — never the raw hung
// step — so the suite cannot hang on it.
test('a hung step does not stall later writes forever (R7 W3)', async () => {
  clearFailureLog();
  await assert.rejects(runExclusive(() => new Promise(() => {}), 50), /timed out/i);
  assert.equal(isWriteQueueStalled(), true);
  assert.equal(await runExclusive(() => Promise.resolve('ok')), 'ok');
  assert.equal(isWriteQueueStalled(), false);
  assert.ok(
    getFailureLog().some((record) => /stall/i.test(record.reason)),
    'the stall was recorded in the failure log',
  );
});
