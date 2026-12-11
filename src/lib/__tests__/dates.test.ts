import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysIso,
  monthGridFor,
  nextWeekdayIso,
  toLocalIsoDate,
  weekDates,
} from '../dates';

test('toLocalIsoDate uses local components, never UTC', () => {
  // 00:30 local on Dec 11 is still Dec 10 in UTC (Asia/Manila is UTC+8,
  // and this VM runs UTC) — a UTC-based format would return '2026-12-10'.
  assert.equal(toLocalIsoDate(new Date(2026, 11, 11, 0, 30)), '2026-12-11');
  assert.equal(toLocalIsoDate(new Date(2026, 0, 1, 23, 59)), '2026-01-01');
});

test('addDaysIso adds and subtracts days across month boundaries', () => {
  assert.equal(addDaysIso('2026-12-11', 1), '2026-12-12');
  assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysIso('2026-12-11', -11), '2026-11-30');
  assert.equal(addDaysIso('2026-12-11', 0), '2026-12-11');
});

test('nextWeekdayIso is strictly after fromIso', () => {
  // Friday Dec 11 2026 -> next Monday is Dec 14.
  assert.equal(nextWeekdayIso('2026-12-11', 1), '2026-12-14');
  // Same weekday as the anchor is next week, not the anchor itself.
  assert.equal(nextWeekdayIso('2026-12-11', 5), '2026-12-18');
  // Sunday=0 numbering: next Sunday after Friday Dec 11 is Dec 13.
  assert.equal(nextWeekdayIso('2026-12-11', 0), '2026-12-13');
});

test('weekDates returns the Monday-first week containing the anchor', () => {
  assert.deepEqual(weekDates('2026-12-11'), [
    '2026-12-07',
    '2026-12-08',
    '2026-12-09',
    '2026-12-10',
    '2026-12-11',
    '2026-12-12',
    '2026-12-13',
  ]);
  // Anchor on a Monday returns the week starting that day.
  assert.deepEqual(weekDates('2026-12-07')[0], '2026-12-07');
  // Anchor on a Sunday returns the week ending that day.
  assert.deepEqual(weekDates('2026-12-13')[6], '2026-12-13');
});

test('monthGridFor returns a Sunday-first grid for the month', () => {
  // Dec 1 2026 is a Tuesday, so the first row is [null, null, 1, 2, 3, 4, 5].
  const grid = monthGridFor(2026, 11);
  assert.deepEqual(grid[0], [null, null, 1, 2, 3, 4, 5]);
  assert.deepEqual(grid[1], [6, 7, 8, 9, 10, 11, 12]);
  // December has 31 days and ends on a Thursday: last row is [27..31, null, null].
  assert.deepEqual(grid[grid.length - 1], [27, 28, 29, 30, 31, null, null]);
  assert.equal(grid.length, 5);
  for (const row of grid) assert.equal(row.length, 7);
});
