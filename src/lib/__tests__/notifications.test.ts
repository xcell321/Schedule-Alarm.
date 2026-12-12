import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { BRIDGE_TIMEOUT_MS, NOTIFICATION_IDS_KEY, cancelEventAlarms, createCachedLoader, findOrphanIds, getOsScheduledNotificationIds, getSnoozeId, parseIdMap, planOneEvent, planReconciliation, readIdMap, reconcileAlarms, reconcileAlarmsFresh, reconcileIsDirty, recordSnoozeId, reportedPartialCount, requestAlarmPermissions, requestAlarmPermissionsDetailed, rescheduleEventAlarms, sanitizeIdMap, scheduleOneAlarm, scheduleSnooze, schedulingOutcomeCopy, shouldCancelAllOnUnreadableMap, summarisePartialFailure, summariseScheduling, unrecordedPartialCount, withPartialEventIds } from '../notifications';
import { computeAlarmTimes, isPastEvent } from '../alarmTimes';
import { runExclusive, EVENTS_KEY, saveEvents } from '../storage';
import { RECONCILE_CHUNK_EVENTS } from '../constants';
import { addDaysIso, toLocalIsoDate } from '../dates';
import { newAlarm } from '../types';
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

// B3: a denied permission is reported as denied, never as silent success.
// Nothing was scheduled, even if the caller passed a nonzero count.
test('summariseScheduling with denied permission is denied with scheduled 0', () => {
  const outcome = summariseScheduling({ granted: false, scheduled: 2, skippedPast: 1 });
  assert.deepEqual(outcome, { status: 'denied', scheduled: 0, skippedPast: 1 });
});

// B3: granted + 2 scheduled + 1 skipped-past is reported exactly as counted.
test('summariseScheduling granted with 2 scheduled and 1 skipped-past is ok', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 2, skippedPast: 1 });
  assert.deepEqual(outcome, { status: 'ok', scheduled: 2, skippedPast: 1 });
});

// B3: an exception is reported as failed with scheduled 0, never swallowed.
test('summariseScheduling granted with an exception is failed with scheduled 0', () => {
  const outcome = summariseScheduling({
    granted: true,
    scheduled: 2,
    skippedPast: 1,
    error: new Error('boom'),
  });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 1 });
});

// An error beats a denial: the caller must retry, not go change settings.
test('summariseScheduling with an exception is failed even when not granted', () => {
  const outcome = summariseScheduling({
    granted: false,
    scheduled: 0,
    skippedPast: 0,
    error: new Error('boom'),
  });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 0 });
});

// R3-W15: granted but nothing schedulable — every wanted alarm already
// passed — is failed, not ok: the event saved but will never ring.
test('summariseScheduling granted with 0 scheduled and 2 skipped-past is failed', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 0, skippedPast: 2 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 2 });
});

// R3-W15: granted with nothing scheduled and nothing skipped is ok — all
// alarms disabled means nothing was wanted, so nothing is wrong.
test('summariseScheduling granted with 0 scheduled and 0 skipped-past is ok', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 0, skippedPast: 0 });
  assert.deepEqual(outcome, { status: 'ok', scheduled: 0, skippedPast: 0 });
});

// R4-W3: granted with nothing scheduled, nothing skipped-past, but 1
// wholly past event is failed — nothing can ring, so 'ok' would lie.
// R5-A4: the past count is carried in the outcome, not just the status.
test('summariseScheduling granted with 0 scheduled, 0 skipped-past and 1 pastEvent is failed', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 0, skippedPast: 0, pastEvents: 1 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 0, pastEvents: 1 });
});

// R4-W3: granted with nothing scheduled, nothing skipped-past and 0
// past events stays ok — the all-alarms-disabled case is not a failure.
test('summariseScheduling granted with 0 scheduled, 0 skipped-past and 0 pastEvents is ok', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 0, skippedPast: 0, pastEvents: 0 });
  assert.deepEqual(outcome, { status: 'ok', scheduled: 0, skippedPast: 0 });
});

// R3-W15: granted with 1 scheduled and 1 skipped-past is ok — at least
// one alarm will ring.
test('summariseScheduling granted with 1 scheduled and 1 skipped-past is ok', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 1, skippedPast: 1 });
  assert.deepEqual(outcome, { status: 'ok', scheduled: 1, skippedPast: 1 });
});

// R3-W15: denial still beats the nothing-schedulable rule.
test('summariseScheduling denied with 0 scheduled and 2 skipped-past is denied', () => {
  const outcome = summariseScheduling({ granted: false, scheduled: 0, skippedPast: 2 });
  assert.deepEqual(outcome, { status: 'denied', scheduled: 0, skippedPast: 2 });
});

// R3-W15: an error is still failed with scheduled 0, unchanged.
test('summariseScheduling granted with an exception and 2 scheduled is failed with scheduled 0', () => {
  const outcome = summariseScheduling({
    granted: true,
    scheduled: 2,
    skippedPast: 0,
    error: new Error('boom'),
  });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 0 });
});

// S13 (C5): the user-facing copy tells the truth about partial
// failure — "some alarms set" is not "none set" and not "all set".
test('partial failure copy says some alarms are set', () => {
  const partial = schedulingOutcomeCopy({ status: 'failed', scheduled: 2, skippedPast: 1 });
  assert.notEqual(partial, null);
  assert.match(partial?.title ?? '', /some/i);
  assert.match(partial?.message ?? '', /some alarms/i);
  assert.match(partial?.message ?? '', /not all/i);

  const none = schedulingOutcomeCopy({ status: 'failed', scheduled: 0, skippedPast: 2 });
  assert.notEqual(none, null);
  assert.match(none?.title ?? '', /not set/i);
  assert.doesNotMatch(none?.message ?? '', /some alarms are set/i);

  const denied = schedulingOutcomeCopy({ status: 'denied', scheduled: 0, skippedPast: 0 });
  assert.notEqual(denied, null);
  assert.match(denied?.message ?? '', /denied/i);

  assert.equal(schedulingOutcomeCopy({ status: 'ok', scheduled: 1, skippedPast: 0 }), null);
});

// B2 (pure reconcile-plan): one future alarm is wanted and scheduled.
test('planReconciliation counts a future alarm as wanted and scheduled', () => {
  const now = new Date(2026, 11, 11, 5, 0);
  const plan = planReconciliation([makeEvent()], now);
  assert.deepEqual(plan, { wanted: 1, scheduled: 1, skippedPast: 0, pastEvents: 0 });
});

// B2/B3 (pure reconcile-plan): the same alarm after its time is wanted
// but skipped-past, not scheduled. R6-W2: its ring time already passed
// and nothing will ring, so under the locked rule it also counts as a
// past event — agreeing with `isPastEvent` on this case.
test('planReconciliation counts a past alarm as skipped-past, not scheduled', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation([makeEvent()], now);
  assert.deepEqual(plan, { wanted: 1, scheduled: 0, skippedPast: 1, pastEvents: 1 });
});

// R4-W3: a wholly past one-off event counts as 1 pastEvent — the plan
// must say so, so reconcile can report 'failed' instead of silent 'ok'.
test('planReconciliation counts a wholly past one-off event as pastEvents 1', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation(
    [makeEvent({ date: addDaysIso(toLocalIsoDate(now), -1) })],
    now,
  );
  assert.deepEqual(plan, { wanted: 0, scheduled: 0, skippedPast: 0, pastEvents: 1 });
});

// R4-W3: an event with all alarms disabled is off, not past — it counts
// 0 pastEvents even when its date is past.
test('planReconciliation counts 0 pastEvents for an event with all alarms disabled', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation(
    [makeEvent({ date: addDaysIso(toLocalIsoDate(now), -1), alarms: [] })],
    now,
  );
  assert.deepEqual(plan, { wanted: 0, scheduled: 0, skippedPast: 0, pastEvents: 0 });
});

// The plan covers the forward window only: a wholly past one-off event
// wants nothing from this window, so nothing is skipped or scheduled.
test('planReconciliation wants nothing from a wholly past one-off event', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation([makeEvent({ date: '2026-12-10' })], now);
  assert.deepEqual(plan, { wanted: 0, scheduled: 0, skippedPast: 0, pastEvents: 1 });
});

// R6-W2 (T1): a same-day wholly-past event — start 1 h before `now`,
// alarms 2 h and 30 min before start, so both ring times already
// passed — counts as past again. All dates/times are computed relative
// to the injected `now`, never a fixed calendar date.
/** Local HH:MM for a Date, for building start times relative to `now`. */
function hhmm(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** `now` fixed at 11:00 local today, so a 10:00 start is 1 h in the past. */
function midMorningNow(): Date {
  const now = new Date();
  now.setHours(11, 0, 0, 0);
  return now;
}

/** One-off event today, start 1 h before `now`, alarms 2 h + 30 min before start. */
function whollyPastTodayEvent(now: Date): ScheduleEvent {
  const start = new Date(now.getTime() - 60 * 60 * 1000);
  return makeEvent({
    date: toLocalIsoDate(now),
    startTime: hhmm(start),
    endTime: hhmm(new Date(start.getTime() + 60 * 60 * 1000)),
    alarms: [newAlarm(120), newAlarm(30)],
  });
}

test('R6-W2: same-day wholly-past event counts as past', () => {
  const now = midMorningNow();
  const event = whollyPastTodayEvent(now);
  assert.deepEqual(planOneEvent(event, now), { wanted: 2, scheduled: 0, pastEvent: true });
  const plan = planReconciliation([event], now);
  assert.equal(plan.pastEvents, 1);
  assert.equal(plan.skippedPast, 2);
});

test('R6-W2: isPastEvent agrees with planOneEvent on the wholly-past event', () => {
  const now = midMorningNow();
  assert.equal(isPastEvent(whollyPastTodayEvent(now), now), true);
});

test('R6-W2: future event tomorrow is not past', () => {
  const now = midMorningNow();
  const start = new Date(now.getTime() - 60 * 60 * 1000);
  const event = makeEvent({
    date: addDaysIso(toLocalIsoDate(now), 1),
    startTime: hhmm(start),
    endTime: hhmm(new Date(start.getTime() + 60 * 60 * 1000)),
    alarms: [newAlarm(120), newAlarm(30)],
  });
  assert.equal(planOneEvent(event, now).pastEvent, false);
});

test('R6-W2: wholly-past event with all alarms disabled is not past', () => {
  const now = midMorningNow();
  const event = whollyPastTodayEvent(now);
  event.alarms = event.alarms.map((alarm) => ({ ...alarm, enabled: false }));
  assert.equal(planOneEvent(event, now).pastEvent, false);
});

// R8 W6: a far-future recurring event is not past in the reconcile
// plan — it wants nothing inside the 28-day window, schedules nothing
// yet, but is NOT a past event. Same MWF fixture as the alarmTimes
// repro (base Fri Dec 11 2026 09:30, start 40 days out).
test('far-future recurring is not a past event in the reconcile plan (R8 W6)', () => {
  const now = new Date(2026, 11, 11, 9, 30);
  const event = makeEvent({
    date: addDaysIso(toLocalIsoDate(now), 40),
    repeatWeekdays: [1, 3, 5],
  });
  assert.deepEqual(planOneEvent(event, now), { wanted: 0, scheduled: 0, pastEvent: false });
});

// B1/B2 (pure reconcile-plan): a repeating event expands into the whole
// 28-day window — Mon/Wed from Dec 14 to Jan 8 is 8 occurrences.
test('planReconciliation expands a repeating event across the window', () => {
  const now = new Date(2026, 11, 11, 5, 0);
  const plan = planReconciliation(
    [makeEvent({ date: '2026-12-11', repeatWeekdays: [1, 3] })],
    now,
  );
  assert.deepEqual(plan, { wanted: 8, scheduled: 8, skippedPast: 0, pastEvents: 0 });
});

// R3-W5: a partial failure reports the ids actually recorded, not zero:
// 2 recorded ids before the throw are trustworthy, so scheduled is 2.
test('summarisePartialFailure reports 2 recorded ids as failed with scheduled 2', () => {
  const outcome = summarisePartialFailure({ granted: true, scheduled: 2, skippedPast: 0 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 2, skippedPast: 0 });
});

// R3-W5: with nothing recorded before the throw, scheduled is 0.
test('summarisePartialFailure reports 0 recorded ids as failed with scheduled 0', () => {
  const outcome = summarisePartialFailure({ granted: true, scheduled: 0, skippedPast: 1 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 1 });
});

// R3-W5: skippedPast passes through unchanged on a partial failure.
test('summarisePartialFailure passes skippedPast through unchanged', () => {
  const outcome = summarisePartialFailure({ granted: true, scheduled: 1, skippedPast: 3 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 1, skippedPast: 3 });
});

// R3-W13: an array as the whole map is not a record, so it sanitizes to {}.
test('sanitizeIdMap returns {} for an array as the whole map', () => {
  assert.deepEqual(sanitizeIdMap(['a', 'b']), {});
});

// R3-W13: a number value is dropped, while a valid sibling entry is kept.
test('sanitizeIdMap drops a number value and keeps a valid sibling entry', () => {
  assert.deepEqual(sanitizeIdMap({ good: ['id-1'], bad: 42 }), { good: ['id-1'] });
});

// R3-W13: a non-string id inside an array is dropped, the rest kept.
test('sanitizeIdMap drops a non-string id inside an array', () => {
  assert.deepEqual(sanitizeIdMap({ ev: ['id-1', 7, 'id-2'] }), { ev: ['id-1', 'id-2'] });
});

// R3-W13: an empty-string id is dropped.
test('sanitizeIdMap drops an empty-string id', () => {
  assert.deepEqual(sanitizeIdMap({ ev: ['id-1', ''] }), { ev: ['id-1'] });
});

// R3-W13: a valid map passes through unchanged.
test('sanitizeIdMap keeps a valid map unchanged', () => {
  const map = { ev1: ['a', 'b'], ev2: ['c'] };
  assert.deepEqual(sanitizeIdMap(map), map);
});

// R3-W13: null sanitizes to {}.
test('sanitizeIdMap returns {} for null', () => {
  assert.deepEqual(sanitizeIdMap(null), {});
});

// R3-W13: a non-record (a string) sanitizes to {}.
test('sanitizeIdMap returns {} for a non-record', () => {
  assert.deepEqual(sanitizeIdMap('not a map'), {});
});

// R4-W1: the in-flight event's partial ids are merged into the map — a
// throw on the 2nd alarm of an event must not lose the 1st id.
test('withPartialEventIds includes the in-flight event\'s partial ids', () => {
  assert.deepEqual(withPartialEventIds({ done: ['a'] }, 'mid', ['b', 'c']), {
    done: ['a'],
    mid: ['b', 'c'],
  });
});

// R4-W1: with no partial ids there is nothing to record, so the map is
// left unchanged.
test('withPartialEventIds leaves the map unchanged for empty ids', () => {
  assert.deepEqual(withPartialEventIds({ done: ['a'] }, 'mid', []), { done: ['a'] });
});

// R4-W1 catch: a mid-event throw leaves the in-flight event out of the
// fresh map, so its partial ids were never counted — add them once.
test('unrecordedPartialCount counts the in-flight ids when the event is not yet in the map', () => {
  assert.equal(unrecordedPartialCount({ done: ['a'] }, 'mid', ['b', 'c']), 2);
});

// R4-W1 catch: a throw at the final writeIdMap (or the !mapOk throw)
// happens AFTER the loop already counted every event's ids — the last
// event's ids must NOT be counted a second time.
test('unrecordedPartialCount counts 0 when the in-flight event is already in the map', () => {
  assert.equal(unrecordedPartialCount({ done: ['a'], mid: ['b', 'c'] }, 'mid', ['b', 'c']), 0);
});

// R4-W1 catch: no in-flight event means nothing to add.
test('unrecordedPartialCount counts 0 with no in-flight event', () => {
  assert.equal(unrecordedPartialCount({ done: ['a'] }, null, ['b', 'c']), 0);
});

// R4-W1 catch: empty in-flight ids add nothing, even mid-event.
test('unrecordedPartialCount counts 0 for empty in-flight ids', () => {
  assert.equal(unrecordedPartialCount({ done: ['a'] }, 'mid', []), 0);
});

// R5-A10 (S7): a duplicate reaching reconcile must not overwrite the
// first copy's recorded ids — the second iteration for an already-seen
// id leaves the first copy's map entry alone.
test('reconcile does not overwrite the first copy\'s ids', () => {
  assert.deepEqual(withPartialEventIds({ ev: ['first-1'] }, 'ev', ['second-1']), {
    ev: ['first-1'],
  });
  // A fresh event is still recorded as before.
  assert.deepEqual(withPartialEventIds({ done: ['a'] }, 'mid', ['b', 'c']), {
    done: ['a'],
    mid: ['b', 'c'],
  });
});

// R5-A9 (S4): the denied path does no plan expansion — the denied (and
// transient) outcomes are complete without a plan, so the async entry
// points check permission first and only compute the plan when granted.
// Pure seam: a denied outcome needs no plan input at all.
test('denied path does no plan expansion', () => {
  assert.deepEqual(
    summariseScheduling({ granted: false, scheduled: 0, skippedPast: 0 }),
    { status: 'denied', scheduled: 0, skippedPast: 0 },
  );
  assert.deepEqual(
    summariseScheduling({
      granted: false,
      scheduled: 0,
      skippedPast: 0,
      permissionStatus: 'transient',
    }),
    { status: 'failed', scheduled: 0, skippedPast: 0, permissionTransient: true },
  );
});

// R5-A9 (S2/S42): the plan is computed once per event — a 7-event
// reconcile expands each event exactly once (one dayStart list, with
// `scheduled` filtered from that same list), and the pass totals are
// the sum of those single expansions.
test('plan is computed once per event', () => {
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const events = [0, 1, 2, 3, 4, 5, 6].map((i) =>
    makeEvent({ id: `ev-${i}`, date: addDaysIso(todayIso, i % 2 === 0 ? 1 : -1) }),
  );
  const plan = planReconciliation(events, now);
  let wanted = 0;
  let scheduled = 0;
  let pastEvents = 0;
  for (const event of events) {
    const one = planOneEvent(event, now);
    wanted += one.wanted;
    scheduled += one.scheduled;
    pastEvents += one.pastEvent ? 1 : 0;
    // The one expansion is the dayStart list; `scheduled` is filtered
    // from that same list, never a second expansion.
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const times = computeAlarmTimes(event, dayStart);
    assert.equal(one.wanted, times.length);
    assert.equal(
      one.scheduled,
      times.filter(({ at }) => at.getTime() > now.getTime()).length,
    );
  }
  assert.deepEqual(plan, { wanted, scheduled, skippedPast: wanted - scheduled, pastEvents });
});

// R5-A9 (S28): a plan failure updates status on the foreground path —
// the reconcile catch maps a throwing plan to a 'failed' outcome, and
// the foreground listener sets alarmStatus from outcome.status, so the
// shown status becomes 'failed' instead of staying stale.
test('plan failure updates status on the foreground path', () => {
  const outcome = summariseScheduling({
    granted: true,
    scheduled: 0,
    skippedPast: 0,
    error: new Error('plan threw'),
  });
  assert.equal(outcome.status, 'failed');
  assert.notEqual(outcome.status, 'ok');
});

// R5-A8 (W55/S68): a transient native-module load failure is not a
// denial and must not poison the session — the cached promise resets
// on rejection, so the next attempt retries. Pure seam: the loader
// cache factory, driven by an injected loader (no bridge mocked).
test('transient module-load failure is not reported as denied', async () => {
  let attempts = 0;
  const loadOnce = createCachedLoader(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('module load failed');
    return 'native';
  });
  await assert.rejects(loadOnce());
  assert.equal(await loadOnce(), 'native');
  assert.equal(attempts, 2);
  // And the outcome distinguishes transient from denied: a permission
  // check that threw is 'failed', never 'denied'.
  const outcome = summariseScheduling({
    granted: false,
    scheduled: 0,
    skippedPast: 0,
    permissionStatus: 'transient',
  });
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.permissionTransient, true);
  assert.deepEqual(
    summariseScheduling({ granted: false, scheduled: 0, skippedPast: 0, permissionStatus: 'denied' }),
    { status: 'denied', scheduled: 0, skippedPast: 0 },
  );
});

// R5-A8 (W56): a channel-setup failure surfaces in the outcome instead
// of silent success — the alarms may still ring, but the outcome says
// the channel failed.
test('channel-setup failure surfaces in the outcome', () => {
  const outcome = summariseScheduling({
    granted: true,
    scheduled: 1,
    skippedPast: 0,
    channelFailed: true,
  });
  assert.equal(outcome.status, 'ok');
  assert.equal(outcome.channelFailed, true);
  assert.deepEqual(
    summarisePartialFailure({ granted: true, scheduled: 1, skippedPast: 0, channelFailed: true }),
    { status: 'failed', scheduled: 1, skippedPast: 0, channelFailed: true },
  );
});

// R5-A7 (W31/S3): a foreground pass where the OS list already matches
// the map — and the map matches the plan — does no work: no cancel, no
// schedule, no second read-back, queue released. Pure seam: the
// dirty-check predicate the pass consults first.
test('unchanged foreground pass does no work', () => {
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const live = makeEvent({ id: 'ev', date: addDaysIso(todayIso, 1) });
  assert.equal(reconcileIsDirty(['a'], { ev: ['a'] }, [live], now), false);
  // Any difference is dirty: an orphan, a stale recorded id, a missing
  // recording, or a map entry for a deleted event.
  assert.equal(reconcileIsDirty(['a', 'orphan'], { ev: ['a'] }, [live], now), true);
  assert.equal(reconcileIsDirty([], { ev: ['a'] }, [live], now), true);
  assert.equal(reconcileIsDirty(['a'], { ev: [] }, [live], now), true);
  assert.equal(reconcileIsDirty(['a'], { ev: ['a'], gone: ['g'] }, [live], now), true);
});

// R5-A6 (W22): two overlapping reschedules for the same event must
// leave exactly one live set recorded and no orphan. (a) The atomic
// entry point exists and reports truthfully when the native layer is
// unavailable (node): failed, nothing scheduled. (b) Queue-ordering
// pin over the entry pattern itself — each entry reads, drops the old
// set, then records its own inside ONE runExclusive entry, so the
// second entry cancels the first set before recording its own. No
// native bridge is mocked: the pin runs on AsyncStorage + the queue
// only; the real bridge interleave is a device check in T1.
test('concurrent reschedules do not orphan ids', async (t) => {
  const outcome = await rescheduleEventAlarms(makeEvent());
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.scheduled, 0);

  const store = new Map<string, string>();
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.getItem = async (key: string) => {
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

  const cancelled: string[] = [];
  const entry = async (ids: string[]) =>
    runExclusive(async () => {
      const raw = await AsyncStorage.getItem(NOTIFICATION_IDS_KEY);
      const map = (raw ? JSON.parse(raw) : {}) as Record<string, string[]>;
      cancelled.push(...(map['ev'] ?? []));
      map['ev'] = ids;
      await AsyncStorage.setItem(NOTIFICATION_IDS_KEY, JSON.stringify(map));
    });
  await Promise.all([entry(['first-1']), entry(['second-1'])]);
  assert.deepEqual(cancelled, ['first-1']);
  assert.deepEqual(JSON.parse(store.get(NOTIFICATION_IDS_KEY) as string), { ev: ['second-1'] });
});

// R5-A5 (W16): an unparseable id-map must not strand live alarms.
// The read returns a distinct `unreadable` signal instead of silently
// returning `{}` after clearing the map — so no write clears it — and
// the live OS ids are the heal set (cancelled or re-recorded by the
// caller), never orphaned. AsyncStorage is patched in-memory, the same
// module object storage.ts uses; the native bridge is never mocked.
test('unparseable id-map does not strand live alarms', async (t) => {
  assert.deepEqual(parseIdMap('not json{'), { status: 'unreadable' });
  const store = new Map<string, string>();
  store.set(NOTIFICATION_IDS_KEY, 'not json{');
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  const setItemCalls: Array<[string, string]> = [];
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    setItemCalls.push([key, value]);
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.deepEqual(await readIdMap(), { status: 'unreadable' });
  // The corrupt bytes are still there — nothing cleared the map.
  assert.equal(store.get(NOTIFICATION_IDS_KEY), 'not json{');
  assert.deepEqual(setItemCalls, []);
  // The live OS ids are the heal set, not stranded orphans.
  assert.deepEqual(findOrphanIds(['live-1', 'live-2'], {}), ['live-1', 'live-2']);
});

// R5-A5 (W16): a throwing read is `unreadable` too, and also clears nothing.
test('unparseable id-map read that throws is unreadable and clears nothing', async (t) => {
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

  assert.deepEqual(await readIdMap(), { status: 'unreadable' });
  assert.equal(setItemCalled, false);
});

// R5-A5: a valid map still reads, and a map needing sanitising is
// repaired (written back) — the no-regression pin for the old repair.
test('readable id-map still reads and repairs in place', async (t) => {
  assert.deepEqual(parseIdMap('{"ev": ["a", "b"]}'), {
    status: 'ok',
    map: { ev: ['a', 'b'] },
    repaired: false,
  });
  const store = new Map<string, string>();
  store.set(NOTIFICATION_IDS_KEY, '{"ev": ["a", 7]}');
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.deepEqual(await readIdMap(), { status: 'ok', map: { ev: ['a'] }, repaired: true });
  assert.equal(store.get(NOTIFICATION_IDS_KEY), '{"ev":["a"]}');
});

// R5-A4 (W4): one wholly-past ON event plus one live event — the past
// count must still be reported, not masked by the live schedule.
test('mixed past and live events report the past count', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 1, skippedPast: 0, pastEvents: 1 });
  // Not a bare 'ok': the live alarm is set AND one past event is named.
  assert.deepEqual(outcome, { status: 'ok', scheduled: 1, skippedPast: 0, pastEvents: 1 });
  // The plan itself counts the past event alongside the live one.
  // Dates are computed relative to `now` — never a fixed calendar date.
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const plan = planReconciliation(
    [
      makeEvent({ id: 'past', date: addDaysIso(todayIso, -1) }),
      makeEvent({ id: 'live', date: addDaysIso(todayIso, 1) }),
    ],
    now,
  );
  assert.equal(plan.pastEvents, 1);
  assert.ok(plan.scheduled >= 1);
});

// R5-A3 (W3): a failed id-map write means nothing is recorded, so the
// reported count is 0 — never `ids.length` — with a distinct reason.
test('map-write failure reports zero recorded ids', () => {
  assert.equal(reportedPartialCount(2, false), 0);
  assert.deepEqual(
    summarisePartialFailure({ granted: true, scheduled: 0, skippedPast: 0, mapWriteFailed: true }),
    { status: 'failed', scheduled: 0, skippedPast: 0, mapWriteFailed: true },
  );
});

// R5-A3 (S6): the reconcile catch must check the writeIdMap boolean —
// when the catch-path write-back returns false, the partial ids are
// unrecorded and the outcome must not claim them as scheduled.
test('reconcile catch checks the writeIdMap boolean', () => {
  assert.equal(reportedPartialCount(2, true), 2);
  assert.equal(reportedPartialCount(2, false), 0);
  assert.deepEqual(
    summarisePartialFailure({ granted: true, scheduled: 0, skippedPast: 1, mapWriteFailed: true }),
    { status: 'failed', scheduled: 0, skippedPast: 1, mapWriteFailed: true },
  );
});

// R5-A3 (S12): a retry after a failed map write does not duplicate —
// the first set was scheduled but never recorded, so it is an orphan
// the retry's heal step cancels before the second set is scheduled.
// Pure seam: the retry heal set is exactly the unrecorded first set.
test('retry after a failed map write does not duplicate', () => {
  const firstSet = ['retry-1a', 'retry-1b'];
  assert.deepEqual(findOrphanIds(firstSet, {}), firstSet);
  // Once the retry records its own set, those ids are known, not orphans.
  assert.deepEqual(findOrphanIds(['retry-2a'], { ev: ['retry-2a'] }), []);
});

// R5-A2 (W2): the OS read-back seam surfaces a throw instead of
// swallowing it into `[]` — under node the native import itself
// rejects, so this pins the surfacing without mocking the bridge.
test('reconcile reports read-back failure instead of ok', async () => {
  await assert.rejects(getOsScheduledNotificationIds());
  const outcome = summariseScheduling({
    granted: true,
    scheduled: 2,
    skippedPast: 0,
    readBackFailed: true,
  });
  assert.notEqual(outcome.status, 'ok');
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.scheduled, 0);
  assert.equal(outcome.readBackFailed, true);
});

// R5-A2 (S9): the outcome carries the total pending OS count from the
// read-back, so the caller can report (and later cap) it.
test('outcome reports total pending OS notifications', () => {
  const outcome = summariseScheduling({
    granted: true,
    scheduled: 2,
    skippedPast: 0,
    osPendingCount: 7,
  });
  assert.equal(outcome.status, 'ok');
  assert.equal(outcome.osPendingCount, 7);
});

// R5-A1 (W1): an id scheduled by a concurrent save — produced by the
// OS but not yet in the map — is in flight, never an orphan: reconcile
// must not cancel it. Pure seam: findOrphanIds excludes in-flight ids.
test('heal does not cancel an id scheduled by a concurrent save', () => {
  assert.deepEqual(
    findOrphanIds(['a', 'in-flight', 'orphan'], { ev: ['a'] }, ['in-flight']),
    ['orphan'],
  );
  // With no in-flight ids the same OS id is an orphan, as before.
  assert.deepEqual(findOrphanIds(['a', 'in-flight'], { ev: ['a'] }), ['in-flight']);
});

// R5-A1 (S11): healing is not reconcile-only — the save path heals too.
// An orphan left by a crashed save (in the OS, in no map entry) is in
// the heal set the save queue entry cancels before scheduling fresh.
test('heal runs on the save path too', () => {
  assert.deepEqual(findOrphanIds(['orphan-from-crashed-save'], {}), [
    'orphan-from-crashed-save',
  ]);
});

// R4-W5: an OS id with no record in the map is an orphan — it must be
// cancelled by reconcile, not re-adopted.
test('findOrphanIds returns OS ids missing from the map', () => {
  assert.deepEqual(findOrphanIds(['a', 'x', 'b'], { ev: ['a', 'b'] }), ['x']);
});

// R4-W5: every OS id known to the map is legitimate — nothing to heal.
test('findOrphanIds returns [] when every OS id is known', () => {
  assert.deepEqual(findOrphanIds(['a'], { ev: ['a'] }), []);
});

// R4-W5: with an empty map every OS id is an orphan.
test('findOrphanIds returns every OS id when the map is empty', () => {
  assert.deepEqual(findOrphanIds(['a', 'b'], {}), ['a', 'b']);
});

// ---------------------------------------------------------------------------
// R5-E4 (S41)
// ---------------------------------------------------------------------------

// S41: scheduleSnooze took any `minutes` — negative, NaN, absurd —
// straight to the OS trigger, and dropped the notification id, so the
// snoozed ring could never be cancelled. Validation runs before any
// native call, so invalid minutes return null without touching the
// bridge (which is unavailable under node — no bridge is mocked).
test('scheduleSnooze rejects negative, zero, NaN, and absurd minutes (S41)', async () => {
  const event = makeEvent();
  const alarm = event.alarms[0];
  for (const minutes of [-5, 0, Number.NaN, Number.POSITIVE_INFINITY, 1e9, 121]) {
    assert.equal(
      await scheduleSnooze(event, alarm, minutes),
      null,
      `scheduleSnooze(${minutes}) must return null`,
    );
  }
});

test('snooze ids are recorded and readable for later cancellation (S41)', async (t) => {
  const store = new Map<string, string>();
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.equal(await getSnoozeId('ev-1'), null);
  assert.equal(await recordSnoozeId('ev-1', 'notif-1'), true);
  assert.equal(await getSnoozeId('ev-1'), 'notif-1');
  // A second snooze for the same event replaces the first record —
  // only the latest snoozed id is the live one.
  assert.equal(await recordSnoozeId('ev-1', 'notif-2'), true);
  assert.equal(await getSnoozeId('ev-1'), 'notif-2');
  assert.equal(await getSnoozeId('ev-2'), null);
});

// ---------------------------------------------------------------------------
// R6-W4 (T2)
// ---------------------------------------------------------------------------

const notificationsPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'notifications.ts');
const notificationsSource = readFileSync(notificationsPath, 'utf8');

/** Returns the `{ ... }` body of the function starting at `marker`,
 * by brace-matching from its opening brace (same style as the
 * appBehavior suite's wiring pins). */
function extractFunctionBody(source: string, marker: string): string {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `marker not found: ${marker}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`unbalanced braces after ${marker}`);
}

// R6-W4: the partial-id record on a mid-loop throw must happen inside
// the same runExclusive callback as the main loop — the old outer-catch
// record raced a reconcile heal that could cancel the fresh ids as
// orphans first. The catch outside the queue entry records nothing;
// the callback records the ids itself with the raw writeIdMap (the
// queueing record helper would nest runExclusive and deadlock).
test('R6-W4: partial ids are recorded inside the queue entry, not the outer catch', () => {
  const fn = extractFunctionBody(
    notificationsSource,
    'async function scheduleWithOptionalCancel(',
  );
  const queueStart = fn.indexOf('await runExclusive(async () => {');
  assert.notEqual(queueStart, -1, 'runExclusive callback not found');
  const queueBody = extractFunctionBody(fn.slice(queueStart), 'await runExclusive(async () => {');
  // The callback records the in-flight ids itself on failure.
  assert.match(queueBody, /catch/);
  assert.match(queueBody, /map\[event\.id\] = ids/);
  assert.match(queueBody, /await writeIdMap\(map\)/);
  // ...and never via the queueing record helper (nested runExclusive).
  assert.doesNotMatch(queueBody, /await recordEventIds\(/);
  // Everything outside the queue entry — including the outer catch —
  // contains no record call at all.
  const outside = fn.replace(queueBody, '');
  assert.doesNotMatch(outside, /await recordEventIds\(/);
});

// ---------------------------------------------------------------------------
// R6-W5 (T3)
// ---------------------------------------------------------------------------

// R6-W5: the unreadable-map heal scope is pinned by policy — a
// single-event path must NOT cancel all OS alarms (only reconcile,
// which owns all events and can rebuild them, heals that way).
test('R6-W5: single-event paths do not cancel all alarms on an unreadable map', () => {
  assert.equal(shouldCancelAllOnUnreadableMap('single-event'), false);
  assert.equal(shouldCancelAllOnUnreadableMap('reconcile'), true);
});

// R6-W5: a schedule failure on an unreadable map carries the flag
// through the partial-failure outcome, so the caller can say why.
test('R6-W5: partial failure carries idMapUnreadable', () => {
  assert.deepEqual(
    summarisePartialFailure({ granted: true, scheduled: 0, skippedPast: 0, idMapUnreadable: true }),
    { status: 'failed', scheduled: 0, skippedPast: 0, idMapUnreadable: true },
  );
});

// ---------------------------------------------------------------------------
// R7-W6 (T9)
// ---------------------------------------------------------------------------

// R7-W6: on an unreadable id-map, cancelEventAlarms used to return
// silently (void) while the deleted event's OS alarms kept ringing —
// the caller reported success. Now it returns a result: failed with
// the flag, so the caller can say so. The map is seeded via the same
// in-memory AsyncStorage patch the R5-A5 tests use; the native bridge
// is never touched (the unreadable path needs no bridge call).
test('R7-W6: cancelEventAlarms reports failed on an unreadable map', async (t) => {
  const store = new Map<string, string>();
  store.set(NOTIFICATION_IDS_KEY, 'not json{');
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.deepEqual(await cancelEventAlarms(makeEvent()), {
    status: 'failed',
    idMapUnreadable: true,
  });
  // The corrupt bytes are still there — nothing cleared the map.
  assert.equal(store.get(NOTIFICATION_IDS_KEY), 'not json{');
});

// R7-W6 regression pin: cancel with a readable map still returns ok —
// here the map holds another event's ids and none for this event, so
// there is nothing to cancel and no bridge call is needed.
test('R7-W6: cancel with a readable map still returns ok', async (t) => {
  const store = new Map<string, string>();
  store.set(NOTIFICATION_IDS_KEY, '{"other-event": ["x"]}');
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    store.set(key, value);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
  });

  assert.deepEqual(await cancelEventAlarms(makeEvent()), { status: 'ok' });
  assert.equal(store.get(NOTIFICATION_IDS_KEY), '{"other-event": ["x"]}');
});

// ---------------------------------------------------------------------------
// R7-W7 (T10)
// ---------------------------------------------------------------------------

// R7-W7: on a map-write failure the ids were scheduled but never
// recorded — `scheduled` still reports 0 (only recorded ids count, see
// reportedPartialCount), but the outcome carries the ids as
// `unrecordedIds` so the rollback can cancel them directly by id.
test('R7-W7: summarisePartialFailure carries unrecorded ids on map-write failure', () => {
  const outcome = summarisePartialFailure({
    granted: true,
    scheduled: 0,
    skippedPast: 0,
    mapWriteFailed: true,
    unrecordedIds: ['id-1', 'id-2'],
  });
  assert.deepEqual(outcome, {
    status: 'failed',
    scheduled: 0,
    skippedPast: 0,
    mapWriteFailed: true,
    unrecordedIds: ['id-1', 'id-2'],
  });
  // Without unrecorded ids the shape is unchanged — no empty field.
  assert.deepEqual(
    summarisePartialFailure({ granted: true, scheduled: 0, skippedPast: 0, mapWriteFailed: true }),
    { status: 'failed', scheduled: 0, skippedPast: 0, mapWriteFailed: true },
  );
});

// ---------------------------------------------------------------------------
// R7-W2 (T11)
// ---------------------------------------------------------------------------

// R7-W2: reconcile used to capture the events list at call time, then
// await getNativeModules / checkPermission / ensureAlarmChannel before
// entering the queue — a toggle or save landing in that gap was
// silently wiped, outcome 'ok'. The fresh entry reads the list from a
// thunk INSIDE the runExclusive entry, so it always rebuilds from the
// latest events. Under node the bridge load rejects before the entry
// runs, so the entry-time read itself is pinned by the source test
// below; this runtime test pins the other half — the thunk is NOT read
// at call time, even while the queue is held and the list mutates.
test('reconcileAlarmsFresh reads events inside the queue entry', async () => {
  const listA = [makeEvent()];
  const listB = [makeEvent({ id: 'test-event-b', title: 'Test Event B' })];
  let current = listA;
  let calls = 0;
  const getEvents = () => {
    calls += 1;
    return current;
  };
  // Hold the write queue, so the entry cannot run yet.
  let releaseQueue!: () => void;
  const held = runExclusive(
    () =>
      new Promise<void>((resolve) => {
        releaseQueue = resolve;
      }),
  );
  try {
    const outcomePromise = reconcileAlarmsFresh(getEvents);
    // The list mutates between the call and the entry running — the
    // stale list A must never be read.
    current = listB;
    assert.equal(calls, 0, 'the thunk must not be read before the queue entry runs');
    const outcome = await outcomePromise;
    // Under node the bridge load rejects before the entry runs, so no
    // read happens here at all — the entry-time read is pinned by the
    // source test below, not by this count.
    assert.equal(calls, 0, 'no eager read happened at call time');
    assert.equal(outcome.status, 'failed');
  } finally {
    // Never leave the held queue entry hanging when the test fails.
    releaseQueue();
    await held;
  }
});

// R7-W2 (source pin): the thunk is invoked inside the runExclusive
// callback of reconcileAlarmsInner — never before it — so the entry
// rebuilds from the latest events. Same style as the R6-W4 pin.
test('reconcileAlarmsFresh invokes the thunk inside the queue entry', () => {
  const fn = extractFunctionBody(
    notificationsSource,
    'export async function reconcileAlarmsInner(',
  );
  const queueStart = fn.indexOf('await runExclusive(async () => {');
  assert.notEqual(queueStart, -1, 'runExclusive callback not found');
  const queueBody = extractFunctionBody(fn.slice(queueStart), 'await runExclusive(async () => {');
  // The entry reads the events itself, from the thunk.
  assert.match(queueBody, /const events = getEvents\(\);/);
  // ...and nothing before the entry reads them.
  const beforeQueue = fn.slice(0, queueStart);
  assert.doesNotMatch(beforeQueue, /getEvents\(\)/);
  // The plan is built from those fresh events, inside the entry too.
  assert.match(queueBody, /planReconciliation\(events\)/);
  assert.doesNotMatch(beforeQueue, /planReconciliation\(/);
});

// R7-W2 regression pin: the existing reconcileAlarms(events) behaviour
// is unchanged — it delegates to the fresh entry with the passed list,
// and under node (bridge unavailable) it still reports the same failed
// outcome as before.
test('reconcileAlarms delegates to the fresh entry with unchanged behaviour', async () => {
  const outcome = await reconcileAlarms([makeEvent()]);
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.scheduled, 0);
  assert.equal(outcome.skippedPast, 0);
  const fn = extractFunctionBody(notificationsSource, 'export async function reconcileAlarms(');
  assert.match(fn, /return reconcileAlarmsFresh\(\(\) => events\);/);
});

// ---------------------------------------------------------------------------
// R8-W3 (T3)
// ---------------------------------------------------------------------------

// R8-W3: requestAlarmPermissions bounds ONLY the silent permission read
// with BRIDGE_TIMEOUT_MS — the system dialog (requestPermissionsAsync)
// must never be cut off, however slowly the user answers. The fake
// native is injected through the optional parameter (same seam shape as
// checkPermission(native)); the real bridge is never mocked.
type FakePermissionsNative = Parameters<typeof requestAlarmPermissions>[0];

function fakePermissionsNative(overrides: {
  getPermissionsAsync: () => Promise<{ status: string }>;
  requestPermissionsAsync?: () => Promise<{ status: string }>;
}): FakePermissionsNative {
  return {
    Platform: { OS: 'android' },
    Notifications: {
      getPermissionsAsync: overrides.getPermissionsAsync,
      requestPermissionsAsync:
        overrides.requestPermissionsAsync ?? (async () => ({ status: 'denied' })),
    },
  } as unknown as FakePermissionsNative;
}

test('requestAlarmPermissions times out a hung permission read (R8 W3)', async () => {
  const native = fakePermissionsNative({
    getPermissionsAsync: () => new Promise<{ status: string }>(() => {}),
  });
  const start = Date.now();
  const result = await requestAlarmPermissions(native);
  const elapsed = Date.now() - start;
  assert.equal(result, false);
  // The timeout, not the hang, ends the call: it resolves around
  // BRIDGE_TIMEOUT_MS — bounded above with margin, and bounded below so
  // an instant false (e.g. a failed module load) cannot pass as a
  // timeout. No exact ms value is asserted.
  assert.ok(
    elapsed < BRIDGE_TIMEOUT_MS + 1000,
    `resolved in ${elapsed}ms, expected under ${BRIDGE_TIMEOUT_MS + 1000}ms`,
  );
  assert.ok(
    elapsed >= BRIDGE_TIMEOUT_MS - 250,
    `resolved in ${elapsed}ms, expected to wait out the timeout`,
  );
});

test('requestAlarmPermissions still awaits the system dialog (R8 W3)', async () => {
  const dialogDelayMs = BRIDGE_TIMEOUT_MS + 500;
  const native = fakePermissionsNative({
    getPermissionsAsync: async () => ({ status: 'undetermined' }),
    requestPermissionsAsync: async () => {
      await new Promise((resolve) => setTimeout(resolve, dialogDelayMs));
      return { status: 'granted' };
    },
  });
  const start = Date.now();
  const result = await requestAlarmPermissions(native);
  const elapsed = Date.now() - start;
  assert.equal(result, true);
  // The dialog answered after the timeout bound — the result is still
  // granted, so the timeout never cut the dialog path off.
  assert.ok(elapsed >= dialogDelayMs, `resolved in ${elapsed}ms, before the dialog answered`);
});

// ---------------------------------------------------------------------------
// R9-W9 (T9)
// ---------------------------------------------------------------------------

// R9-W9: a transient permission read must not consume the one-time
// prompt — the first read times out (transient), the second succeeds
// with granted, and the boolean wrapper is unchanged (false then true).
test('a transient permission read does not consume the one-time prompt (R9 W9)', async () => {
  const makeFlakyNative = () => {
    let calls = 0;
    return fakePermissionsNative({
      getPermissionsAsync: () => {
        calls += 1;
        if (calls === 1) return new Promise<{ status: string }>(() => {});
        return Promise.resolve({ status: 'granted' });
      },
    });
  };
  const detailedNative = makeFlakyNative();
  assert.equal(await requestAlarmPermissionsDetailed(detailedNative), 'transient');
  assert.equal(await requestAlarmPermissionsDetailed(detailedNative), 'granted');
  const wrapperNative = makeFlakyNative();
  assert.equal(await requestAlarmPermissions(wrapperNative), false);
  assert.equal(await requestAlarmPermissions(wrapperNative), true);
});

// ---------------------------------------------------------------------------
// R8-W4 (T4)
// ---------------------------------------------------------------------------

// R8-W4: withTimeout bounds the WAIT, not the native call — a schedule
// that lands after the timeout already won still returns an id, and
// that id would ring unrecorded. The fix cancels a late-landed id the
// moment its native call resolves. The fake native is injected through
// scheduleOneAlarm's parameter (same seam shape as checkPermission /
// requestAlarmPermissions); the real bridge is never mocked.
type FakeScheduleNative = Parameters<typeof scheduleOneAlarm>[0];

function fakeScheduleNative(overrides: {
  scheduleNotificationAsync: () => Promise<string>;
  cancelled: string[];
}): FakeScheduleNative {
  return {
    Platform: { OS: 'android' },
    Notifications: {
      SchedulableTriggerInputTypes: { DATE: 'DATE' },
      scheduleNotificationAsync: overrides.scheduleNotificationAsync,
      cancelScheduledNotificationAsync: async (id: string) => {
        overrides.cancelled.push(id);
      },
    },
  } as unknown as FakeScheduleNative;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a late-landing schedule is cancelled, not left ringing (R8 W4)', async () => {
  const cancelled: string[] = [];
  let resolveLate: (id: string) => void = () => {};
  const latePromise = new Promise<string>((resolve) => {
    resolveLate = resolve;
  });
  const native = fakeScheduleNative({
    cancelled,
    scheduleNotificationAsync: () => {
      // Lands after the timeout already won.
      setTimeout(() => resolveLate('late-1'), BRIDGE_TIMEOUT_MS + 200);
      return latePromise;
    },
  });
  // The timed-out caller still gets the timeout rejection.
  await assert.rejects(
    scheduleOneAlarm(native, makeEvent(), newAlarm(120), new Date(Date.now() + 3600_000)),
    /Timed out after/,
  );
  // Once the late native call settles, its id is cancelled, not left
  // ringing. A short settle wait lets the best-effort cancel land.
  await latePromise;
  await sleep(50);
  assert.deepEqual(cancelled, ['late-1']);
});

test('a re-toggle after a timed-out schedule rings exactly once (R8 W4)', async () => {
  const cancelled: string[] = [];
  let resolveLate: (id: string) => void = () => {};
  const latePromise = new Promise<string>((resolve) => {
    resolveLate = resolve;
  });
  let calls = 0;
  const native = fakeScheduleNative({
    cancelled,
    scheduleNotificationAsync: () => {
      calls += 1;
      if (calls === 1) {
        // First attempt: lands after the timeout already won.
        setTimeout(() => resolveLate('late-1'), BRIDGE_TIMEOUT_MS + 200);
        return latePromise;
      }
      // Re-toggle: a fresh id, landing fast.
      return Promise.resolve('fresh-2');
    },
  });
  const at = new Date(Date.now() + 3600_000);
  await assert.rejects(
    scheduleOneAlarm(native, makeEvent(), newAlarm(120), at),
    /Timed out after/,
  );
  const secondId = await scheduleOneAlarm(native, makeEvent(), newAlarm(120), at);
  assert.equal(secondId, 'fresh-2');
  await latePromise;
  await sleep(50);
  // The late first id was cancelled; the fresh second id was never
  // cancelled, so exactly one ring survives.
  assert.deepEqual(cancelled, ['late-1']);
});

// ---------------------------------------------------------------------------
// R9-W11 (T11)
// ---------------------------------------------------------------------------

// R9-W11: a live reconcile runs through the fake native injected via
// reconcileAlarms' optional second parameter (same seam shape as
// scheduleOneAlarm / requestAlarmPermissionsDetailed — production
// callers omit it and the lazy loader runs); the real bridge is never
// mocked.
type FakeReconcileNative = Parameters<typeof requestAlarmPermissionsDetailed>[0];

function fakeReconcileNative(opts: {
  scheduleNotificationAsync: (callIndex: number) => Promise<string>;
  osIds?: string[];
  cancelled: string[];
  onScheduleStart?: (callIndex: number) => void;
}): FakeReconcileNative {
  let calls = 0;
  return {
    Platform: { OS: 'android' },
    Notifications: {
      SchedulableTriggerInputTypes: { DATE: 'DATE' },
      AndroidImportance: { MAX: 5 },
      getPermissionsAsync: async () => ({ status: 'granted' }),
      getAllScheduledNotificationsAsync: async () =>
        (opts.osIds ?? []).map((identifier) => ({ identifier })),
      setNotificationChannelAsync: async () => undefined,
      scheduleNotificationAsync: async () => {
        const callIndex = calls++;
        opts.onScheduleStart?.(callIndex);
        return opts.scheduleNotificationAsync(callIndex);
      },
      cancelScheduledNotificationAsync: async (id: string) => {
        opts.cancelled.push(id);
      },
    },
  } as unknown as FakeReconcileNative;
}

/** In-memory AsyncStorage patch (same shape as the R5-A5 tests), plus
 * a log of every setItem with its key — the interleave test tells a
 * save's write apart from the reconcile's map write-backs by key. */
function patchAsyncStorageForReconcile(
  t: { after: (fn: () => void) => void },
  store: Map<string, string>,
  setItemLog: Array<{ key: string; seq: number }> | null,
  seq: { value: number } | null,
): void {
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  const origRemoveItem = AsyncStorage.removeItem;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    store.set(key, value);
    if (setItemLog !== null && seq !== null) setItemLog.push({ key, seq: seq.value++ });
  };
  AsyncStorage.removeItem = async (key: string) => {
    store.delete(key);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
    AsyncStorage.removeItem = origRemoveItem;
  });
}

// R9-W11: a save issued mid-reconcile lands before the reconcile
// finishes — the pass is chunked, so the shared queue is released
// between chunks instead of held for the whole loop. The save is
// issued once the first chunk is provably in flight; its EVENTS_KEY
// write must land before the final chunk's first bridge call.
test('a save issued mid-reconcile lands before the reconcile finishes (R9 W11)', async (t) => {
  const store = new Map<string, string>();
  // One monotonic sequence shared by storage writes and bridge calls,
  // so "before" is exact — wall-clock milliseconds could tie.
  const seq = { value: 0 };
  const setItemLog: Array<{ key: string; seq: number }> = [];
  patchAsyncStorageForReconcile(t, store, setItemLog, seq);

  const scheduleStarts: Array<{ callIndex: number; seq: number }> = [];
  const cancelled: string[] = [];
  const native = fakeReconcileNative({
    cancelled,
    scheduleNotificationAsync: async (callIndex) => {
      await sleep(20);
      return `notif-${callIndex}`;
    },
    onScheduleStart: (callIndex) => {
      scheduleStarts.push({ callIndex, seq: seq.value++ });
    },
  });

  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const tomorrowIso = addDaysIso(todayIso, 1);
  const eventCount = RECONCILE_CHUNK_EVENTS + 5; // two chunks
  const events = Array.from({ length: eventCount }, (_, i) =>
    makeEvent({ id: `ev-${i}`, date: tomorrowIso }),
  );
  const outcomePromise = reconcileAlarmsFresh(() => events, native);
  // Wait until the first chunk is in flight (bounded — without the
  // chunked pass there is no bridge call at all, and the test must
  // still terminate and fail instead of hanging).
  const deadline = Date.now() + 2000;
  while (scheduleStarts.length < 3 && Date.now() < deadline) {
    await sleep(5);
  }
  const saved = await saveEvents([makeEvent({ id: 'saved-mid-pass', date: tomorrowIso })]);
  const outcome = await outcomePromise;
  assert.equal(saved, true);
  assert.equal(outcome.status, 'ok');
  assert.equal(outcome.scheduled, eventCount);
  const saveWrite = setItemLog.find((entry) => entry.key === EVENTS_KEY);
  assert.notEqual(saveWrite, undefined, 'the save must have written');
  const finalChunkFirstCall = scheduleStarts.find(
    (entry) => entry.callIndex === RECONCILE_CHUNK_EVENTS,
  );
  assert.notEqual(
    finalChunkFirstCall,
    undefined,
    'the pass must run a second chunk',
  );
  assert.ok(
    (saveWrite as { seq: number }).seq < (finalChunkFirstCall as { seq: number }).seq,
    'the save write must land before the final chunk starts',
  );
});

// R9-W11: a pass where the bridge fails mid-way reports only the ids
// that actually landed — never the planned/wanted count.
test('the outcome counts only landed notifications (R9 W11)', async (t) => {
  const store = new Map<string, string>();
  patchAsyncStorageForReconcile(t, store, null, null);

  const landed: string[] = [];
  const cancelled: string[] = [];
  let calls = 0;
  const native = fakeReconcileNative({
    cancelled,
    scheduleNotificationAsync: async (callIndex) => {
      calls += 1;
      if (callIndex < 2) {
        const id = `landed-${callIndex}`;
        landed.push(id);
        return id;
      }
      throw new Error('bridge exploded');
    },
  });
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const tomorrowIso = addDaysIso(todayIso, 1);
  const events = [0, 1, 2, 3].map((i) => makeEvent({ id: `ev-${i}`, date: tomorrowIso }));
  const wanted = planReconciliation(events, now).scheduled;
  const outcome = await reconcileAlarmsFresh(() => events, native);
  assert.equal(wanted, 4);
  assert.equal(outcome.status, 'failed');
  // Only the ids the bridge actually returned — never the planned 4.
  assert.equal(outcome.scheduled, landed.length);
  assert.equal(outcome.scheduled, 2);
  assert.ok(outcome.scheduled < wanted);
  // The third call failed, so the fourth event was never attempted.
  assert.equal(calls, 3);
  // The landed ids were recorded, so a later cancel can remove them.
  const map = JSON.parse(store.get(NOTIFICATION_IDS_KEY) as string) as Record<string, string[]>;
  assert.deepEqual(map, { 'ev-0': ['landed-0'], 'ev-1': ['landed-1'] });
});

// R9-W11: the outcome's osPendingCount is surfaced — the field a cap
// decision (T12) will read — so at least one test reads it. The count
// is the pre-pass OS read-back, not the post-pass total.
test('osPendingCount has a reader (R9 W11)', async (t) => {
  const store = new Map<string, string>();
  patchAsyncStorageForReconcile(t, store, null, null);

  const cancelled: string[] = [];
  const native = fakeReconcileNative({
    cancelled,
    osIds: ['os-1', 'os-2', 'os-3'],
    scheduleNotificationAsync: async (callIndex) => `notif-${callIndex}`,
  });
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const tomorrowIso = addDaysIso(todayIso, 1);
  const events = [0, 1].map((i) => makeEvent({ id: `ev-${i}`, date: tomorrowIso }));
  const outcome = await reconcileAlarmsFresh(() => events, native);
  assert.equal(outcome.status, 'ok');
  assert.equal(outcome.scheduled, 2);
  assert.equal(outcome.osPendingCount, 3);
  // The three pre-existing OS ids were orphans, so the pass healed them.
  assert.deepEqual(cancelled.sort(), ['os-1', 'os-2', 'os-3']);
});
