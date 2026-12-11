import { test } from 'node:test';
import assert from 'node:assert/strict';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { addEvent, deleteEvent, EVENTS_KEY, loadEvents, parseStoredEvents, updateEvent } from '../storage';
import type { ScheduleEvent } from '../types';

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

// B4: a stored row without an `alarms` array must be dropped, not
// crash the Home render path (`event.alarms.filter`).
test('parseStoredEvents drops a row missing alarms and counts it', () => {
  const valid = makeEvent('e1', 'First');
  const { alarms: _dropped, ...rowMissingAlarms } = makeEvent('e2', 'Second');
  const result = parseStoredEvents(JSON.stringify([valid, rowMissingAlarms]));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.events, [valid]);
  assert.equal(result.droppedCount, 1);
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

// R2-B1: updateEvent is safe by accident — findIndex on [] is -1, so it
// returns false without writing. This pins that behaviour; if it ever
// fails, the plan's "do not touch updateEvent" decision must be revisited.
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
