import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAlarmTimes, eventAlarmChip, firstFutureAlarmTime, isAlarmTimePast, isPastEvent, occursOn } from '../alarmTimes';
import { addDaysIso, toLocalIsoDate } from '../dates';
import { alarmLabel, newAlarm } from '../types';
import type { ScheduleEvent } from '../types';

function makeEvent(overrides: Partial<ScheduleEvent> = {}): ScheduleEvent {
  return {
    id: 'test-event',
    title: 'Test Event',
    date: '2026-12-11',
    startTime: '08:00',
    endTime: '10:00',
    location: '',
    repeatWeekdays: [],
    alarms: [newAlarm(120)],
    createdAt: '2026-12-11T00:00:00.000Z',
    ...overrides,
  };
}

// Pinned "now" for the pre-existing single-occurrence tests: before the
// event, so the future-only filter keeps the occurrence. The default
// `now` is the real current time, which would make these date-dependent.
const nowBeforeEvent = new Date(2026, 11, 10, 0, 0);

test('2h before 8:00 AM is 6:00 AM the same day', () => {
  const times = computeAlarmTimes(makeEvent(), nowBeforeEvent);
  assert.equal(times.length, 1);
  assert.equal(times[0].at.getFullYear(), 2026);
  assert.equal(times[0].at.getMonth(), 11);
  assert.equal(times[0].at.getDate(), 11);
  assert.equal(times[0].at.getHours(), 6);
  assert.equal(times[0].at.getMinutes(), 0);
});

test('2h before 1:00 AM is 11:00 PM the previous day', () => {
  const times = computeAlarmTimes(makeEvent({ startTime: '01:00', endTime: '02:00' }), nowBeforeEvent);
  assert.equal(times.length, 1);
  assert.equal(times[0].at.getFullYear(), 2026);
  assert.equal(times[0].at.getMonth(), 11);
  assert.equal(times[0].at.getDate(), 10);
  assert.equal(times[0].at.getHours(), 23);
  assert.equal(times[0].at.getMinutes(), 0);
});

test('disabled alarms are skipped and results are earliest-first', () => {
  const alarm30 = newAlarm(30);
  const alarm120 = newAlarm(120);
  const disabled = newAlarm(60);
  disabled.enabled = false;
  const times = computeAlarmTimes(makeEvent({ alarms: [alarm30, alarm120, disabled] }), nowBeforeEvent);
  assert.equal(times.length, 2);
  assert.equal(times[0].alarm.offsetMinutes, 120); // 6:00 AM first
  assert.equal(times[1].alarm.offsetMinutes, 30); // 7:30 AM second
});

test('alarmLabel', () => {
  assert.equal(alarmLabel(30), '30 minutes before');
  assert.equal(alarmLabel(60), '1 hour before');
  assert.equal(alarmLabel(90), '1.5 hours before');
  assert.equal(alarmLabel(120), '2 hours before');
  assert.equal(alarmLabel(180), '3 hours before');
});

// --- B1: recurring events expand into future occurrences ---

function makeRepeatingEvent(): ScheduleEvent {
  // IAS 301 Lab seed shape: date is a Friday, repeats Mon + Wed.
  return makeEvent({ date: '2026-12-11', repeatWeekdays: [1, 3] });
}

test('repeating event: first occurrence is the next matching weekday, never the start date', () => {
  const now = new Date(2026, 11, 11, 0, 0); // Fri 2026-12-11 00:00
  const times = computeAlarmTimes(makeRepeatingEvent(), now);
  assert.ok(times.length >= 2);
  assert.equal(times[0].at.getFullYear(), 2026);
  assert.equal(times[0].at.getMonth(), 11);
  assert.equal(times[0].at.getDate(), 14); // Mon 2026-12-14
  assert.equal(times[0].at.getHours(), 6);
  assert.equal(times[0].at.getMinutes(), 0);
  assert.equal(times[1].at.getDate(), 16); // Wed 2026-12-16
  assert.equal(times[1].at.getHours(), 6);
  assert.ok(times.every((t) => t.at.getDate() !== 11), 'no occurrence on Fri Dec 11');
});

test('occursOn: repeat weekday on/after the start date, never the start date itself when it is not a repeat weekday', () => {
  const event = makeRepeatingEvent();
  assert.equal(occursOn(event, '2026-12-14'), true); // Mon, repeat weekday
  assert.equal(occursOn(event, '2026-12-21'), true); // Mon a week later
  assert.equal(occursOn(event, '2026-12-11'), false); // Fri, not a repeat weekday
  assert.equal(occursOn(event, '2026-12-09'), false); // Wed, but before the start date
  assert.equal(occursOn(makeEvent(), '2026-12-11'), true); // non-repeating: its own date
  assert.equal(occursOn(makeEvent(), '2026-12-12'), false);
});

test('non-repeating event returns exactly its single occurrence', () => {
  const times = computeAlarmTimes(makeEvent(), nowBeforeEvent);
  assert.equal(times.length, 1);
  assert.equal(times[0].at.getDate(), 11);
  assert.equal(times[0].at.getHours(), 6);
});

test('all returned occurrences are in the future when now is after the event start', () => {
  const now = new Date(2026, 11, 11, 9, 0); // Fri 2026-12-11 09:00, after the 08:00 start
  const repeating = computeAlarmTimes(makeRepeatingEvent(), now);
  assert.ok(repeating.length >= 1);
  assert.ok(repeating.every((t) => t.at.getTime() > now.getTime()));
  assert.equal(repeating[0].at.getDate(), 14); // first is still Mon Dec 14
  const single = computeAlarmTimes(makeEvent(), now);
  assert.equal(single.length, 0); // non-repeating event already started: nothing left
});

test('default horizon is 28 days; an explicit horizon bounds the expansion', () => {
  const now = new Date(2026, 11, 11, 0, 0);
  const full = computeAlarmTimes(makeRepeatingEvent(), now);
  // Mon/Wed from Dec 14 through Jan 8: Dec 14, 16, 21, 23, 28, 30, Jan 4, 6.
  assert.equal(full.length, 8);
  const week = computeAlarmTimes(makeRepeatingEvent(), now, 7);
  assert.equal(week.length, 2); // Dec 14 and Dec 16 only
});

// --- R3-W15: isPastEvent ---

// Pinned "now" for the isPastEvent tests: noon, so a morning start time
// today is already past and an afternoon start time is still ahead.
// Every event date below is computed from this `now`, never a fixed date.
const pastNow = new Date(2026, 11, 11, 12, 0);
const pastTodayIso = toLocalIsoDate(pastNow);

test('isPastEvent: one-off event yesterday is past', () => {
  const event = makeEvent({ date: addDaysIso(pastTodayIso, -1) });
  assert.equal(isPastEvent(event, pastNow), true);
});

test('isPastEvent: one-off event today with a start time already passed is past', () => {
  const event = makeEvent({ date: pastTodayIso, startTime: '08:00', endTime: '09:00' });
  assert.equal(isPastEvent(event, pastNow), true);
});

test('isPastEvent: one-off event tomorrow is not past', () => {
  const event = makeEvent({ date: addDaysIso(pastTodayIso, 1) });
  assert.equal(isPastEvent(event, pastNow), false);
});

test('isPastEvent: one-off event today with a future start time is not past', () => {
  const event = makeEvent({ date: pastTodayIso, startTime: '15:00', endTime: '16:00' });
  assert.equal(isPastEvent(event, pastNow), false);
});

test('isPastEvent: repeating event dated in the past whose next repeat weekday is in the future is not past', () => {
  const tomorrow = new Date(pastNow.getFullYear(), pastNow.getMonth(), pastNow.getDate() + 1);
  const event = makeEvent({
    date: addDaysIso(pastTodayIso, -10),
    repeatWeekdays: [tomorrow.getDay()],
  });
  assert.equal(isPastEvent(event, pastNow), false);
});

test('isPastEvent: event with all alarms disabled is not past (off, not late)', () => {
  const disabled = newAlarm(120);
  disabled.enabled = false;
  const event = makeEvent({ date: addDaysIso(pastTodayIso, -1), alarms: [disabled] });
  assert.equal(isPastEvent(event, pastNow), false);
});

// S5 (C5): the toggle gate is alarm-level, not event-level — with one
// past and one future alarm time on the same event, the past one is
// refused while the future one is allowed.
test('alarm-level gate blocks a past ring-time alarm but allows a future one', () => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 7, 0);
  const todayIso = toLocalIsoDate(today);
  const pastAlarm = newAlarm(120); // rings 06:00 — past at 07:00
  const futureAlarm = newAlarm(0); // rings 08:00 — still ahead at 07:00
  const event = makeEvent({
    date: todayIso,
    startTime: '08:00',
    endTime: '09:00',
    alarms: [pastAlarm, futureAlarm],
  });
  assert.equal(isAlarmTimePast(event, pastAlarm, today), true);
  assert.equal(isAlarmTimePast(event, futureAlarm, today), false);
});

// --- R8 W6: far-future recurring is not past ---

// Coordinator repro base: Fri Dec 11 2026 09:30. The far-future start
// date is computed 40 days out from that `now`, never a fixed date.
const w6Now = new Date(2026, 11, 11, 9, 30);
const w6TodayIso = toLocalIsoDate(w6Now);
const w6FarFutureIso = addDaysIso(w6TodayIso, 40);

/** MWF event starting 40+ days out — the coordinator's live repro. */
function makeFarFutureMwfEvent(): ScheduleEvent {
  return makeEvent({ date: w6FarFutureIso, repeatWeekdays: [1, 3, 5] });
}

test('far-future recurring is not past (R8 W6)', () => {
  const event = makeFarFutureMwfEvent();
  assert.equal(isPastEvent(event, w6Now), false);
  assert.equal(isAlarmTimePast(event, event.alarms[0], w6Now), false);
  const first = firstFutureAlarmTime(event, w6Now);
  assert.notEqual(first, null);
  assert.equal(first!.at.getFullYear(), 2027);
  assert.equal(first!.at.getMonth(), 0); // January 2027
  assert.ok(first!.at.getTime() > w6Now.getTime());
  assert.equal(eventAlarmChip(event, w6Now).kind, 'future');
});

test('genuinely past one-off is still past (R8 W6)', () => {
  const event = makeEvent({ date: addDaysIso(w6TodayIso, -1) });
  assert.equal(isPastEvent(event, w6Now), true);
  assert.equal(eventAlarmChip(event, w6Now).kind, 'passed');
});

test('one-off far-future is not past', () => {
  const event = makeEvent({ date: w6FarFutureIso });
  assert.equal(isPastEvent(event, w6Now), false);
});

test('all alarms disabled is not past', () => {
  const disabled = newAlarm(120);
  disabled.enabled = false;
  const event = makeFarFutureMwfEvent();
  event.alarms = [disabled];
  assert.equal(isPastEvent(event, w6Now), false);
});
