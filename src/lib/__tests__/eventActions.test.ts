import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteEventThenCancel, resolveSeedSave } from '../eventActions';
import { newAlarm } from '../types';
import type { ScheduleEvent } from '../types';

function makeEvent(): ScheduleEvent {
  const now = new Date();
  return {
    id: 'test-event',
    title: 'Test Event',
    date: '2026-12-14',
    startTime: '08:00',
    endTime: '10:00',
    location: '',
    repeatWeekdays: [],
    alarms: [newAlarm(120)],
    createdAt: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(),
  };
}

// W30: a failing delete must NOT cancel the alarms — the event is still
// there, so its alarms must keep ringing.
test('delete persists before cancelling', async () => {
  let cancelCalls = 0;
  const deleted = await deleteEventThenCancel(makeEvent(), {
    deleteEvent: async () => false,
    cancelEventAlarms: async () => {
      cancelCalls += 1;
    },
  });
  assert.equal(deleted, false);
  assert.equal(cancelCalls, 0);
});

test('delete cancels alarms only after it returns true', async () => {
  const event = makeEvent();
  const cancelled: ScheduleEvent[] = [];
  const deleted = await deleteEventThenCancel(event, {
    deleteEvent: async (id) => {
      assert.equal(id, event.id);
      return true;
    },
    cancelEventAlarms: async (e) => {
      cancelled.push(e);
    },
  });
  assert.equal(deleted, true);
  assert.deepEqual(cancelled, [event]);
});

// W29: a failing first-run seed save must be reported, not presented
// as a saved schedule.
test('seed save failure is reported', () => {
  const seeds = [makeEvent()];
  assert.equal(resolveSeedSave(seeds, false), null);
  assert.deepEqual(resolveSeedSave(seeds, true), seeds);
});
