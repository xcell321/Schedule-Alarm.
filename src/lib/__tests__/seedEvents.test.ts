import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedEvents } from '../../data/seedEvents';
import { toLocalIsoDate } from '../dates';

function localDayOfWeek(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day).getDay();
}

test('seed dates are strictly after today', () => {
  const today = toLocalIsoDate(new Date());
  const [lab, meeting] = seedEvents();
  // ISO date strings sort lexicographically, so '>' is a date comparison.
  assert.ok(lab.date > today, `lab date ${lab.date} is not after today ${today}`);
  assert.ok(
    meeting.date > today,
    `meeting date ${meeting.date} is not after today ${today}`,
  );
});

test('lab seed falls on a Monday and repeats Mon & Wed', () => {
  const [lab] = seedEvents();
  assert.equal(localDayOfWeek(lab.date), 1, `lab date ${lab.date} is not a Monday`);
  assert.deepEqual(lab.repeatWeekdays, [1, 3]);
});

test('meeting seed falls on a Wednesday with no repeat', () => {
  const [, meeting] = seedEvents();
  assert.equal(
    localDayOfWeek(meeting.date),
    3,
    `meeting date ${meeting.date} is not a Wednesday`,
  );
  assert.deepEqual(meeting.repeatWeekdays, []);
});

test('seed createdAt is stamped at call time, not a fixed date', () => {
  const before = Date.now();
  const [lab, meeting] = seedEvents();
  const after = Date.now();
  for (const event of [lab, meeting]) {
    const created = Date.parse(event.createdAt);
    assert.ok(!Number.isNaN(created), `createdAt ${event.createdAt} is not a date`);
    assert.ok(created >= before && created <= after, 'createdAt is not now');
  }
});
