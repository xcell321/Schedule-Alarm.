import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isHorizonExpiring } from '../horizon';
import { planOneEvent } from '../notifications';
import { addDaysIso, toLocalIsoDate } from '../dates';
import { newAlarm } from '../types';
import type { ScheduleEvent } from '../types';

/** Repo root, for the App.tsx gate pin (same pattern as phaseD.test.ts). */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readApp = () => readFileSync(join(root, 'App.tsx'), 'utf8');

/** Milliseconds in one day — test-local arithmetic, no hardcoded dates. */
const DAY_MS = 24 * 60 * 60 * 1000;

describe('isHorizonExpiring (R8 W5)', () => {
  test('fresh re-plan does not warn', () => {
    const now = new Date();
    assert.equal(isHorizonExpiring(new Date(now.getTime()).toISOString(), now), false);
  });

  test('re-plan 26 days ago warns', () => {
    const now = new Date();
    const reconciledAt = new Date(now.getTime() - 26 * DAY_MS).toISOString();
    assert.equal(isHorizonExpiring(reconciledAt, now), true);
  });

  test('re-plan 25 days ago warns at the 3-day boundary', () => {
    const now = new Date();
    const reconciledAt = new Date(now.getTime() - 25 * DAY_MS).toISOString();
    assert.equal(isHorizonExpiring(reconciledAt, now), true);
  });

  test('re-plan 24 days ago does not warn', () => {
    const now = new Date();
    const reconciledAt = new Date(now.getTime() - 24 * DAY_MS).toISOString();
    assert.equal(isHorizonExpiring(reconciledAt, now), false);
  });

  test('null or garbage timestamp does not warn', () => {
    const now = new Date();
    assert.equal(isHorizonExpiring(null, now), false);
    assert.equal(isHorizonExpiring('not-a-date', now), false);
  });
});

// --- R9 W7: the horizon moves on any successful FULL reconcile ---

test('an ok full reconcile with zero scheduled still moves the horizon', () => {
  const now = new Date();
  // Far-future-only MWF schedule — the audit's live-probe shape (base
  // Fri Dec 11 2026 09:30, first occurrence 2027-01-20): the first
  // occurrence sits 40 days out, beyond the 28-day horizon, so the
  // reconcile wants and schedules nothing yet the event is not past.
  // All dates are computed relative to the `now` passed in, never fixed.
  const event: ScheduleEvent = {
    id: 'test-far-future-mwf',
    title: 'Far Future MWF',
    date: addDaysIso(toLocalIsoDate(now), 40),
    startTime: '09:30',
    endTime: '10:30',
    location: '',
    repeatWeekdays: [1, 3, 5],
    alarms: [newAlarm(120)],
    createdAt: now.toISOString(),
  };
  assert.deepEqual(planOneEvent(event, now), { wanted: 0, scheduled: 0, pastEvent: false });
  // A successful full reconcile of this schedule returns status 'ok'
  // with scheduled 0 — and it IS a re-plan, so the horizon must move:
  // the full-reconcile gates in App.tsx move it on any 'ok' outcome,
  // never requiring `scheduled > 0`.
  const appSrc = readApp();
  assert.doesNotMatch(
    appSrc,
    /outcome\.status === 'ok' && outcome\.scheduled > 0/,
    'no full-reconcile gate still requires scheduled > 0',
  );
  // Exactly two sites move the horizon — bootstrap and foreground —
  // both full reconciles.
  assert.equal(
    appSrc.match(/setLastReconciledAt\(new Date\(\)\.toISOString\(\)\)/g)?.length,
    2,
    'only the two full-reconcile sites move the horizon',
  );
  // The fresh timestamp a moved horizon yields does not warn — while
  // the 26-day-old prop the audit measured does.
  assert.equal(isHorizonExpiring(now.toISOString(), now), false);
  assert.equal(
    isHorizonExpiring(new Date(now.getTime() - 26 * DAY_MS).toISOString(), now),
    true,
  );
});
