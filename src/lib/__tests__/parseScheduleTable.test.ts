// T3 (Cloud OCR): the table parser for Edsiel's class schedule photo.
// Fixtures are his real seven rows (Third Year – Section A), typed from
// the photo: pipe-separated as OCR.space isTable returns them, and
// space-separated as a plain-text fallback. Every row must parse with
// the right days, times, and rooms; every OCR failure mode must land in
// `dropped`, never as a wrong event — preview-before-save is the only
// thing standing between a misread and a missed class.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScheduleTableText } from '../parseSchedule';

const BASE = new Date(2026, 11, 11); // Fri, Dec 11, 2026
const BASE_ISO = '2026-12-11';

// His seven rows, pipe-separated (table columns as OCR returns them).
const SEVEN_ROWS_PIPES = [
  'IS 3 | Gender & Society | 3 | TTh | 5:30-7:00 PM | 404 - NB | Salveron, Mark Andrew',
  'IT ELEC 2 | IT Elective 2 | 3 | TTh | 9:30-12:00 NN | CL 3 | Balabat, Leonard',
  'IAS 1 | Information Assurance and Security | 3 | MW | 1:00-3:00 PM | CL 3 | Torres, Syther',
  'SIA 1 | System Integration and Architecture | 3 | MW | 3:00-6:00 PM | CL 2 | Raganas, Hilarion',
  'RESEARCH 1 | Methods of Research in Computing | 3 | TTh | 4:00-5:30 PM | CL 2 | Reso, Marjorie',
  'IM 3 | Fundamentals of Data Warehousing and Data Mining | 3 | MW | 9:30-12:00 NN | CL 4 | Abao, Niño',
  'GE 14 | World Literature | 3 | TTh | 2:30-4:00 PM | 204 - NB | Lequin, Jonna Mae',
].join('\n');

test('all seven schedule rows parse, pipes and all', () => {
  const result = parseScheduleTableText(SEVEN_ROWS_PIPES, BASE);
  assert.equal(result.events.length, 7);
  assert.deepEqual(result.dropped, []);
  const byTitle = new Map(result.events.map((event) => [event.title, event]));

  const is3 = byTitle.get('IS 3 — Gender & Society');
  assert.ok(is3);
  assert.deepEqual(is3.repeatWeekdays, [2, 4]);
  assert.equal(is3.startTime, '17:30');
  assert.equal(is3.endTime, '19:00');
  assert.equal(is3.location, '404 - NB');
  assert.equal(is3.date, BASE_ISO);

  const itElec = byTitle.get('IT ELEC 2 — IT Elective 2');
  assert.ok(itElec);
  assert.deepEqual(itElec.repeatWeekdays, [2, 4]);
  assert.equal(itElec.startTime, '09:30');
  assert.equal(itElec.endTime, '12:00');
  assert.equal(itElec.location, 'CL 3');

  const ias = byTitle.get('IAS 1 — Information Assurance and Security');
  assert.ok(ias);
  assert.deepEqual(ias.repeatWeekdays, [1, 3]);
  assert.equal(ias.startTime, '13:00');
  assert.equal(ias.endTime, '15:00');
  assert.equal(ias.location, 'CL 3');

  const sia = byTitle.get('SIA 1 — System Integration and Architecture');
  assert.ok(sia);
  assert.deepEqual(sia.repeatWeekdays, [1, 3]);
  assert.equal(sia.startTime, '15:00');
  assert.equal(sia.endTime, '18:00');
  assert.equal(sia.location, 'CL 2');

  const research = byTitle.get('RESEARCH 1 — Methods of Research in Computing');
  assert.ok(research);
  assert.deepEqual(research.repeatWeekdays, [2, 4]);
  assert.equal(research.startTime, '16:00');
  assert.equal(research.endTime, '17:30');
  assert.equal(research.location, 'CL 2');

  const im3 = byTitle.get('IM 3 — Fundamentals of Data Warehousing and Data Mining');
  assert.ok(im3);
  assert.deepEqual(im3.repeatWeekdays, [1, 3]);
  assert.equal(im3.startTime, '09:30');
  assert.equal(im3.endTime, '12:00');
  assert.equal(im3.location, 'CL 4');

  const ge14 = byTitle.get('GE 14 — World Literature');
  assert.ok(ge14);
  assert.deepEqual(ge14.repeatWeekdays, [2, 4]);
  assert.equal(ge14.startTime, '14:30');
  assert.equal(ge14.endTime, '16:00');
  assert.equal(ge14.location, '204 - NB');
});

test('space-separated rows parse the same way (no pipes)', () => {
  const result = parseScheduleTableText(
    'IS 3 Gender & Society 3 TTh 5:30-7:00 PM 404 - NB Salveron, Mark Andrew',
    BASE,
  );
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].title, 'IS 3 — Gender & Society');
  assert.deepEqual(result.events[0].repeatWeekdays, [2, 4]);
  assert.equal(result.events[0].startTime, '17:30');
  assert.equal(result.events[0].endTime, '19:00');
  assert.equal(result.events[0].location, '404 - NB');
});

test('header rows land in dropped, never as events', () => {
  const result = parseScheduleTableText(
    ['Third Year – Section A', 'Subject No. Descriptive Title Units Days Time Room Instructor', 'Total Units 21'].join('\n'),
    BASE,
  );
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 3);
});

test('a row whose PM was misread as FM is dropped, never guessed', () => {
  const result = parseScheduleTableText(
    'IS 3 Gender & Society 3 TTh 5:30-7:00 FM 404 - NB Salveron, Mark Andrew',
    BASE,
  );
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 1);
});

test('a row whose AM/PM marker was lost entirely is dropped, never guessed', () => {
  const result = parseScheduleTableText(
    'IS 3 Gender & Society 3 TTh 5:30-7:00 404 - NB Salveron, Mark Andrew',
    BASE,
  );
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 1);
});

test('a row with an unknown day code is dropped, never a wrong one-off', () => {
  const result = parseScheduleTableText(
    'IS 3 Gender & Society 3 NW 5:30-7:00 PM 404 - NB Salveron, Mark Andrew',
    BASE,
  );
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 1);
});

test('a spaced day code (T Th) still reads as TTh', () => {
  const result = parseScheduleTableText(
    'IS 3 Gender & Society 3 T Th 5:30-7:00 PM 404 - NB Salveron, Mark Andrew',
    BASE,
  );
  assert.equal(result.events.length, 1);
  assert.deepEqual(result.events[0].repeatWeekdays, [2, 4]);
});

test('an all-caps day code (TTH) still reads as TTh', () => {
  const result = parseScheduleTableText(
    'IS 3 Gender & Society 3 TTH 5:30-7:00 PM 404 - NB Salveron, Mark Andrew',
    BASE,
  );
  assert.equal(result.events.length, 1);
  assert.deepEqual(result.events[0].repeatWeekdays, [2, 4]);
});

test('a row with O read for 0 in the time is dropped', () => {
  const result = parseScheduleTableText(
    'IS 3 Gender & Society 3 TTh 5:3O-7:OO PM 404 - NB Salveron, Mark Andrew',
    BASE,
  );
  assert.deepEqual(result.events, []);
  assert.equal(result.droppedCount, 1);
});

test('NN (noon) rows read as AM–PM, not PM–PM', () => {
  const result = parseScheduleTableText(
    'IT ELEC 2 IT Elective 2 3 TTh 9:30-12:00 NN CL 3 Balabat, Leonard',
    BASE,
  );
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].startTime, '09:30');
  assert.equal(result.events[0].endTime, '12:00');
});
