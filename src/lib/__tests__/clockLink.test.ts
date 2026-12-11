// F7 (W58): the Clock link carries the event date, reports failure when
// no Clock app can handle it, and never sends the same alarm twice.
// All dates are computed relative to the `now` the test passes in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDaysIso, toLocalIsoDate } from '../dates';
import { formatDateLong } from '../parseSchedule';
import { newAlarm } from '../types';
import type { ScheduleEvent } from '../types';
import {
  clockIntentExtras,
  clockLinkLabel,
  createClockLinkGuard,
  sendClockIntent,
  type ClockLinkSender,
} from '../clockIntent';

function makeEvent(overrides: Partial<ScheduleEvent> = {}): ScheduleEvent {
  return {
    id: 'test-event',
    title: 'IAS 301 Lab',
    date: '2026-12-11',
    startTime: '08:00',
    endTime: '10:00',
    location: 'Room 204',
    repeatWeekdays: [],
    alarms: [newAlarm(120)],
    createdAt: '2026-12-11T00:00:00.000Z',
    ...overrides,
  };
}

function futureEvent(now: Date, daysAhead: number, overrides: Partial<ScheduleEvent> = {}): ScheduleEvent {
  return makeEvent({ date: addDaysIso(toLocalIsoDate(now), daysAhead), ...overrides });
}

function pastEvent(now: Date, daysAgo: number, overrides: Partial<ScheduleEvent> = {}): ScheduleEvent {
  return makeEvent({ date: addDaysIso(toLocalIsoDate(now), -daysAgo), ...overrides });
}

function makeSender(opts: { canOpen?: boolean; failSends?: number } = {}): {
  sender: ClockLinkSender;
  sendCalls: () => number;
  lastExtras: () => Array<{ key: string; value: string | number | boolean }> | undefined;
} {
  let sendCalls = 0;
  let failuresLeft = opts.failSends ?? 0;
  let last: Array<{ key: string; value: string | number | boolean }> | undefined;
  return {
    sender: {
      canOpenURL: async () => opts.canOpen ?? true,
      sendIntent: async (_action, extras) => {
        sendCalls++;
        last = extras;
        if (failuresLeft > 0) {
          failuresLeft--;
          throw new Error('no activity to handle the intent');
        }
      },
    },
    sendCalls: () => sendCalls,
    lastExtras: () => last,
  };
}

test('F7: intent carries the event date — the SET_ALARM intent includes the date for a future event', () => {
  const now = new Date();
  const event = futureEvent(now, 2);
  const extras = clockIntentExtras(event, event.alarms[0], now);
  assert.ok(extras, 'a future event produces intent extras');
  // The ring is 2h before the 08:00 start: 06:00 on the event date.
  const hour = extras.find((e) => e.key === 'android.intent.extra.alarm.HOUR');
  const minutes = extras.find((e) => e.key === 'android.intent.extra.alarm.MINUTES');
  assert.deepEqual(hour, { key: 'android.intent.extra.alarm.HOUR', value: 6 });
  assert.deepEqual(minutes, { key: 'android.intent.extra.alarm.MINUTES', value: 0 });
  // AOSP defines no date extra for SET_ALARM, so the date rides in the
  // message the Clock app shows — the alarm must not silently ring on
  // the wrong day for a future event.
  const message = extras.find((e) => e.key === 'android.intent.extra.alarm.MESSAGE');
  assert.ok(message, 'the intent carries a message');
  assert.ok(
    String(message.value).includes(formatDateLong(event.date)),
    `message carries the event date, got: ${message.value}`,
  );
});

test('F7: a past event has no future occurrence — the link is unavailable, not a wrong-day alarm', () => {
  const now = new Date();
  const event = pastEvent(now, 2);
  assert.equal(clockIntentExtras(event, event.alarms[0], now), null);
  assert.deepEqual(clockLinkLabel(event, event.alarms[0], now), {
    available: false,
    label: 'No future alarm time to add',
  });
});

test('F7: a disabled alarm still links from its derived time when that time is future', () => {
  const now = new Date();
  const disabled = { ...newAlarm(120), enabled: false };
  const event = futureEvent(now, 2, { alarms: [disabled] });
  const extras = clockIntentExtras(event, disabled, now);
  assert.ok(extras, 'disabled alarm with a future derived time still produces extras');
  assert.deepEqual(extras.find((e) => e.key === 'android.intent.extra.alarm.HOUR'), {
    key: 'android.intent.extra.alarm.HOUR',
    value: 6,
  });
});

test('F7: no Clock app reports failure, not success', async () => {
  const now = new Date();
  const event = futureEvent(now, 2);
  const { sender, sendCalls } = makeSender({ canOpen: false });
  const ok = await sendClockIntent(event, event.alarms[0], now, sender, createClockLinkGuard());
  assert.equal(ok, false);
  assert.equal(sendCalls(), 0, 'nothing is sent when no app can handle the intent');
});

test('F7: a failed send reports failure and stays retryable', async () => {
  const now = new Date();
  const event = futureEvent(now, 2);
  const { sender, sendCalls } = makeSender({ failSends: 1 });
  const guard = createClockLinkGuard();
  assert.equal(await sendClockIntent(event, event.alarms[0], now, sender, guard), false);
  assert.equal(sendCalls(), 1);
  // The failed send was not recorded as sent — the retry goes through.
  assert.equal(await sendClockIntent(event, event.alarms[0], now, sender, guard), true);
  assert.equal(sendCalls(), 2);
});

test('F7: double-tap does not create two alarms', async () => {
  const now = new Date();
  const event = futureEvent(now, 2);
  const { sender, sendCalls } = makeSender();
  const guard = createClockLinkGuard();
  assert.equal(await sendClockIntent(event, event.alarms[0], now, sender, guard), true);
  assert.equal(await sendClockIntent(event, event.alarms[0], now, sender, guard), true);
  assert.equal(sendCalls(), 1, 'the second tap for the same event+time is a no-op');
});

test('F7: a different alarm on the same event is not deduped away', async () => {
  const now = new Date();
  const event = futureEvent(now, 2, { alarms: [newAlarm(120), newAlarm(30)] });
  const { sender, sendCalls } = makeSender();
  const guard = createClockLinkGuard();
  assert.equal(await sendClockIntent(event, event.alarms[0], now, sender, guard), true);
  assert.equal(await sendClockIntent(event, event.alarms[1], now, sender, guard), true);
  assert.equal(sendCalls(), 2);
});

test('F7: the label shows the alarm time for a future event', () => {
  const now = new Date();
  const event = futureEvent(now, 2);
  const label = clockLinkLabel(event, event.alarms[0], now);
  assert.equal(label.available, true);
  assert.match(label.label, /Add to Clock · 6:00 AM/);
});
