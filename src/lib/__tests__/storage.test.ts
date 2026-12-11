import { test } from 'node:test';
import assert from 'node:assert/strict';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { addEvent, loadEvents, parseStoredEvents } from '../storage';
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
