// Phase D (round 5) behaviour tests. Pure helpers are tested directly;
// RN screen wiring (no component-test harness exists in this repo) is
// pinned by inspection — the source must contain the wiring the finding
// requires. Device check in T1 covers the runtime half.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createSaveGuard, detailFormIsDirty, formFieldsFromEvent } from '../detailForm';
import { alarmTimeDisplay, computeUpcoming, eventAlarmChip, firstFutureAlarmTime, ringTimeDisplay } from '../alarmTimes';
import { nextRepeatState } from '../toggleChain';
import { contrastRatio } from '../contrast';
import { greetingForHour, greetingForNow } from '../greeting';
import { cycleSnoozeMinutes, disableSnooze, enableSnooze } from '../snooze';
import { fieldErrors } from '../validateEvent';
import { colors, WEEKDAYS_FULL } from '../../theme';
import { addDaysIso, toLocalIsoDate } from '../dates';
import { newAlarm } from '../types';
import type { ScheduleEvent } from '../types';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

function makeEvent(overrides: Partial<ScheduleEvent> = {}): ScheduleEvent {
  return {
    id: 'test-event',
    title: 'Original Title',
    date: '2026-12-11',
    startTime: '08:00',
    endTime: '10:00',
    location: 'Room 204',
    repeatWeekdays: [1, 3],
    alarms: [newAlarm(120)],
    createdAt: '2026-12-11T00:00:00.000Z',
    ...overrides,
  };
}

// --- D1 (W5, S15): Detail Cancel discards; Save cannot double-fire ---

test('D1: Cancel discards typed edits — the form resets to the event props', () => {
  const event = makeEvent();
  const edited = { ...formFieldsFromEvent(event), title: 'Typed Something Else' };
  assert.equal(edited.title, 'Typed Something Else');
  // Cancel = re-derive the form from the current event props.
  assert.deepEqual(formFieldsFromEvent(event), {
    title: 'Original Title',
    date: '2026-12-11',
    startTime: '08:00',
    endTime: '10:00',
    location: 'Room 204',
    repeatDays: [1, 3],
  });
});

test('D1: double-tap Save fires once — a second start while in flight is ignored', () => {
  const guard = createSaveGuard();
  assert.equal(guard.tryStart(), true, 'first save starts');
  assert.equal(guard.tryStart(), false, 'second save while in flight is ignored');
  guard.finish();
  assert.equal(guard.tryStart(), true, 'save works again after the first settles');
});

test('D1: Detail screen wires Cancel-discard and the saving guard', () => {
  const src = read('src/screens/EventDetailScreen.tsx');
  assert.match(src, /cancelEdit/, 'a cancelEdit handler exists');
  assert.match(src, /formFieldsFromEvent\(event\)/, 'Cancel re-derives fields from the event props');
  assert.match(src, /const \[saving, setSaving\]/, 'a saving flag exists');
  assert.match(src, /if \(saving\) return/, 'saveEdit bails while a save is in flight');
  assert.match(src, /disabled=\{saving\}/, '"Save changes" is disabled while saving');
});

// --- D2 (W6, S19): past-event chip honesty and alarm-time dates ---

// All D2 dates are computed relative to the `now` the test passes in.
const d2Now = new Date();
const d2TodayIso = toLocalIsoDate(d2Now);
const d2TomorrowIso = addDaysIso(d2TodayIso, 1);
const d2YesterdayIso = addDaysIso(d2TodayIso, -1);

test('D2: past event with alarms ON does not say "No alarm set"', () => {
  const past = makeEvent({ date: d2YesterdayIso, startTime: '08:00', endTime: '09:00', repeatWeekdays: [] });
  assert.equal(eventAlarmChip(past, d2Now).kind, 'passed');
  const future = makeEvent({ date: d2TomorrowIso, startTime: '08:00', endTime: '09:00', repeatWeekdays: [] });
  const chip = eventAlarmChip(future, d2Now);
  assert.equal(chip.kind, 'future');
  assert.ok(chip.at instanceof Date);
  const off = makeEvent({
    date: d2TomorrowIso,
    repeatWeekdays: [],
    alarms: [Object.assign(newAlarm(120), { enabled: false })],
  });
  assert.equal(eventAlarmChip(off, d2Now).kind, 'none');
});

test('D2: alarm time crossing midnight shows its date, same-day shows time only', () => {
  // 10h before an 8:00 AM event rings 10:00 PM the previous evening.
  const event = makeEvent({ date: d2TomorrowIso, startTime: '08:00', endTime: '09:00' });
  const first = firstFutureAlarmTime({ ...event, alarms: [newAlarm(600)] }, d2Now);
  assert.ok(first, 'a future ring time exists');
  const display = ringTimeDisplay(first.at, first.alarm.offsetMinutes);
  assert.match(display, /10:00 PM/, 'the clock time is shown');
  assert.match(display, /,/ , 'the previous evening’s date is shown alongside it');
  // 30 min before the same event rings the same morning: time only.
  const sameDay = firstFutureAlarmTime({ ...event, alarms: [newAlarm(30)] }, d2Now);
  assert.ok(sameDay);
  assert.equal(ringTimeDisplay(sameDay.at, sameDay.alarm.offsetMinutes), '7:30 AM');
});

test('D2: alarmTimeDisplay shows the date only when the ring day differs', () => {
  const ring = new Date(d2Now.getFullYear(), d2Now.getMonth(), d2Now.getDate() - 1, 22, 0);
  assert.match(alarmTimeDisplay(ring, d2TodayIso), /10:00 PM.*,/);
  assert.equal(alarmTimeDisplay(new Date(d2Now.getFullYear(), d2Now.getMonth(), d2Now.getDate(), 7, 30), d2TodayIso), '7:30 AM');
});

test('D2: EventCard, Detail, and Home show the expired chip and ring dates', () => {
  const card = read('src/components/EventCard.tsx');
  assert.match(card, /eventAlarmChip/, 'the chip is derived from scheduled state');
  assert.match(card, /Alarm passed/, 'a past ON event reads as expired, not "No alarm set"');
  assert.match(card, /ringTimeDisplay|alarmTimeDisplay/, 'the chip shows the ring date when it crosses midnight');
  const detail = read('src/screens/EventDetailScreen.tsx');
  assert.match(detail, /alarmTimeDisplay|ringTimeDisplay/, 'Detail alarm rows show the ring date when it crosses midnight');
  const home = read('src/screens/HomeScreen.tsx');
  assert.match(home, /ringTimeDisplay|alarmTimeDisplay/, 'Upcoming rows show the ring date when it crosses midnight');
});

// --- D3 (W7, S63): Detail form syncs with props; Repeat toggle preserves days ---

test('D3: Repeat toggle off then on restores the original days, never invents Mon & Wed', () => {
  const event = makeEvent({ repeatWeekdays: [0, 5] });
  const off = nextRepeatState(event, false);
  assert.deepEqual(off.days, []);
  // Turning back on with the remembered days restores them.
  const on = nextRepeatState(off.event, true, [0, 5]);
  assert.deepEqual(on.days, [0, 5]);
  assert.deepEqual(on.event.repeatWeekdays, [0, 5]);
  // With nothing remembered, the old Mon & Wed fallback still applies.
  const fresh = nextRepeatState(makeEvent({ repeatWeekdays: [] }), true);
  assert.deepEqual(fresh.days, [1, 3]);
});

test('D3: edit form follows the event after a Repeat toggle', () => {
  const before = makeEvent({ repeatWeekdays: [] });
  const afterToggle = nextRepeatState(before, true, [2, 4]).event;
  // The form re-derived from the new props shows the new repeat state…
  assert.deepEqual(formFieldsFromEvent(afterToggle).repeatDays, [2, 4]);
  // …and saving keeps it (the saved event carries the toggled days).
  assert.deepEqual(afterToggle.repeatWeekdays, [2, 4]);
});

test('D3: Detail syncs its form when the event prop changes, and App remembers repeat days', () => {
  const detail = read('src/screens/EventDetailScreen.tsx');
  assert.match(detail, /useEffect/, 'Detail uses an effect to sync with props');
  assert.match(detail, /formFieldsFromEvent\(event\)/, 'the effect re-derives fields from the event');
  const app = read('App.tsx');
  assert.match(app, /repeatMemoryRef|rememberedRepeatDays/, 'App remembers repeat days across an off/on cycle');
  assert.match(app, /nextRepeatState\(.*preserved/, 'the toggle passes the remembered days through');
});

// --- D4 (W8, W57, S43): Upcoming stays fresh, keys unique, lookup cheap ---

test('D4: upcoming recomputes as time passes — a row leaves once its time is past', () => {
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  // One-off event today at 08:00 with a 0-minute alarm: rings 08:00.
  const event = makeEvent({ date: todayIso, startTime: '08:00', endTime: '09:00', repeatWeekdays: [], alarms: [newAlarm(0)] });
  const before = computeUpcoming([event], new Date(now.getFullYear(), now.getMonth(), now.getDate(), 7, 0));
  assert.equal(before.length, 1, 'the 08:00 ring is upcoming at 07:00');
  const after = computeUpcoming([event], new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 30));
  assert.equal(after.length, 0, 'the 08:00 ring has left Upcoming by 08:30');
});

test('D4: upcoming keys are unique per occurrence — alarm id + occurrence date, never bare id', () => {
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const repeatDay = (now.getDay() + 1) % 7;
  const event = makeEvent({
    date: todayIso,
    startTime: '08:00',
    endTime: '09:00',
    repeatWeekdays: [repeatDay],
    alarms: [newAlarm(0)],
  });
  const rows = computeUpcoming([event], now, 10);
  assert.ok(rows.length >= 2, 'at least two occurrences in the window');
  const keys = rows.map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length, 'no duplicate keys');
  assert.ok(keys.every((k) => k.includes(':')), 'each key combines the alarm id with its occurrence date');
  assert.ok(keys.every((k) => k !== rows[0].alarm.id), 'no key is the bare alarm id');
});

test('D4: firstFutureAlarmTime reads only the first future alarm', () => {
  const event = makeEvent({ date: d2TomorrowIso, startTime: '08:00', endTime: '09:00', repeatWeekdays: [] });
  const first = firstFutureAlarmTime(event, d2Now);
  assert.ok(first);
  assert.equal(first.at.getHours(), 6, '2h before 08:00 is 06:00');
  const past = makeEvent({ date: d2YesterdayIso, repeatWeekdays: [] });
  assert.equal(firstFutureAlarmTime(past, d2Now), null);
});

test('D4: Home recomputes Upcoming on a clock tick and keys rows per occurrence', () => {
  const home = read('src/screens/HomeScreen.tsx');
  assert.match(home, /computeUpcoming/, 'Upcoming is computed by the shared helper');
  assert.match(home, /setInterval|AppState/, 'a clock tick / foreground refresh recomputes it');
  assert.match(home, /key=\{key\}/, 'rows are keyed by the occurrence key');
  assert.doesNotMatch(home, /key=\{alarm\.id\}/, 'no row is keyed by the bare alarm id');
  const card = read('src/components/EventCard.tsx');
  assert.match(card, /eventAlarmChip/, 'EventCard reads only the first future alarm (via the chip helper)');
  assert.doesNotMatch(card, /computeAlarmTimes\(event\)\[0\]/, 'EventCard no longer expands the full window for [0]');
});

// --- D5 (W21, W34, W43, S50): contrast and button honesty ---

test('D5: disabled "Saving…" text, "No alarm set" text, and the month dot meet contrast minimums', () => {
  // Recomputed in the test from the theme values — no asserted magic numbers.
  assert.equal(contrastRatio('#FFFFFF', '#000000'), 21);
  assert.equal(contrastRatio('#0F172A', '#0F172A'), 1);
  // Disabled primary: dark ink text on the grey pill (was white-on-grey, 1.24:1).
  assert.ok(contrastRatio(colors.ink, colors.line) >= 4.5, `disabled text ${contrastRatio(colors.ink, colors.line)}:1`);
  // "No alarm set" chip text on the chip background (was 4.21:1).
  assert.ok(contrastRatio(colors.mutedDark, colors.chipBg) >= 4.5, `"No alarm set" ${contrastRatio(colors.mutedDark, colors.chipBg)}:1`);
  // Month-grid event dot as a non-text indicator on the white card (was 2.16:1).
  assert.ok(contrastRatio(colors.amberDark, colors.card) >= 3, `dot ${contrastRatio(colors.amberDark, colors.card)}:1`);
});

test('D5: buttons and theme wire the honest colours and drop the dead ternaries', () => {
  const btn = read('src/components/PrimaryButton.tsx');
  assert.match(btn, /disabled\s*\?\s*colors\.ink/, 'disabled primary uses dark text, not white');
  assert.doesNotMatch(btn, /opacity: disabled \? 0\.6/, 'disabled text is not dimmed below its contrast');
  assert.match(btn, /dangerOutline.*colors\.danger|colors\.danger.*dangerOutline/s, 'dangerOutline gets a red border');
  const card = read('src/components/EventCard.tsx');
  assert.match(card, /colors\.mutedDark/, '"No alarm set" uses the darker muted tone');
  const home = read('src/screens/HomeScreen.tsx');
  assert.match(home, /colors\.amberDark/, 'the month-grid dot uses the darker amber');
  assert.doesNotMatch(home, /\{hasEvent && selected && <View style=\{\{ height: 8 \}\} \/>/, 'the selected-day dot is not replaced by a spacer');
  const theme = read('src/theme.ts');
  assert.doesNotMatch(theme, /Number\.isInteger\(hours\) \? String\(hours\) : String\(hours\)/, 'the dead offsetLabel ternary is gone');
  assert.doesNotMatch(theme, /\? `\$\{hours\}h` : `\$\{hours\}h`/, 'the dead offsetShort ternary is gone');
});

// --- D6 (W35, W36, W38): SafeArea, Android Back, overlapping + button ---

test('D6: a Detail form with typed edits is dirty; an untouched form is not', () => {
  const event = makeEvent();
  const clean = formFieldsFromEvent(event);
  assert.equal(detailFormIsDirty(clean, event), false);
  assert.equal(detailFormIsDirty({ ...clean, title: 'Changed' }, event), true);
  assert.equal(detailFormIsDirty({ ...clean, repeatDays: [2] }, event), true);
});

test('D6: App and screens respect safe areas, handle Android Back, and the + button no longer overlaps', () => {
  const app = read('App.tsx');
  assert.match(app, /SafeAreaView/, 'App wraps the UI in a SafeAreaView');
  assert.match(app, /BackHandler/, 'App registers an Android Back handler');
  assert.match(app, /hardwareBackPress/, 'the Back handler answers hardwareBackPress');
  for (const screen of ['HomeScreen', 'UploadScreen', 'EventDetailScreen', 'AlarmSettingsScreen', 'SplashScreen']) {
    const src = read(`src/screens/${screen}.tsx`);
    assert.match(src, /SafeAreaView|useSafeAreaInsets/, `${screen} respects safe-area insets`);
  }
  const upload = read('src/screens/UploadScreen.tsx');
  assert.match(upload, /BackHandler/, 'Upload registers a Back handler');
  assert.match(
    upload,
    /requestDiscardConfirmation\(isDirty, onBack\)/,
    'Upload routes Back through the shared discard prompt',
  );
  const detail = read('src/screens/EventDetailScreen.tsx');
  assert.match(detail, /BackHandler/, 'Detail registers a Back handler');
  assert.match(
    detail,
    /requestDiscardConfirmation\(dirty, onBack\)/,
    'Detail routes Back through the shared discard prompt',
  );
  // R7-W9: the prompt copy itself lives in the one shared helper, not
  // in each screen — the screens only pass their dirty flag.
  const helper = read('src/lib/discardPrompt.ts');
  assert.match(helper, /Discard changes\?/, 'the shared helper shows the discard prompt');
  assert.match(helper, /Your unsaved changes will be lost\./, 'the shared prompt names the loss');
  const nav = read('src/components/BottomNav.tsx');
  assert.doesNotMatch(nav, /marginTop: -28/, 'the centre + button no longer uses a negative marginTop');
  const home = read('src/screens/HomeScreen.tsx');
  assert.match(home, /paddingBottom: 120/, 'the Home ScrollView reserves room below the bottom nav');
});

// --- D7 (W37): local default draft date ---

test('D7: the default draft date is the local date, not the UTC date', () => {
  // 03:00 local is still the previous day in UTC for UTC+8 (Manila);
  // the local helper keeps the local date either way.
  const earlyMorning = new Date(2026, 11, 11, 3, 0);
  assert.equal(toLocalIsoDate(earlyMorning), '2026-12-11');
  const upload = read('src/screens/UploadScreen.tsx');
  assert.match(upload, /const todayIso = \(\) => toLocalIsoDate\(new Date\(\)\)/, 'the default draft date uses toLocalIsoDate');
  assert.doesNotMatch(upload, /toISOString\(\)\.slice\(0, 10\)/, 'no UTC-based default date remains');
});

// --- D8 (W39, S58): accessibility labels and focus ---

function countOccurrences(source: string, pattern: RegExp): number {
  return (source.match(pattern) ?? []).length;
}

test('D8: every TextInput carries an accessibilityLabel, and back buttons are labelled', () => {
  for (const file of ['src/screens/UploadScreen.tsx', 'src/screens/EventDetailScreen.tsx', 'src/screens/AlarmSettingsScreen.tsx']) {
    const src = read(file);
    const inputs = countOccurrences(src, /<TextInput\s/g);
    const labels = countOccurrences(src, /accessibilityLabel=/g);
    assert.ok(inputs > 0, `${file} has TextInputs to label`);
    assert.ok(labels >= inputs, `${file}: ${labels} labels for ${inputs} inputs`);
    assert.match(src, /accessibilityLabel="Back"/, `${file} back button is labelled "Back"`);
  }
});

test('D8: calendar cells carry date labels, navigation is announced, Splash is labelled', () => {
  const home = read('src/screens/HomeScreen.tsx');
  assert.match(home, /accessibilityLabel=\{formatDateLong\(date\)\}/, 'week-strip cells are labelled with their date');
  assert.match(home, /accessibilityLabel=\{date \? formatDateLong\(date\)/, 'month-grid cells are labelled with their date');
  const app = read('App.tsx');
  assert.match(app, /AccessibilityInfo\.announceForAccessibility/, 'screen changes are announced');
  const splash = read('src/screens/SplashScreen.tsx');
  assert.match(splash, /accessibilityLabel="Continue to Home"/, 'Splash root is labelled');
  assert.match(splash, /accessibilityRole="button"/, 'Splash root has the button role');
});

// --- D9 (W40, W41, S51, S52, S55, S57, S21): readable text, icons, Dynamic Type ---

test('D9: the greeting follows the time of day', () => {
  assert.equal(greetingForHour(8), 'Good morning');
  assert.equal(greetingForHour(11), 'Good morning');
  assert.equal(greetingForHour(14), 'Good afternoon');
  assert.equal(greetingForHour(20), 'Good evening');
  assert.equal(greetingForNow(new Date(2026, 11, 11, 9, 0)), 'Good morning');
});

test('D9: no text under 13px remains in src or App.tsx', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
  const files = [...walk(join(root, 'src')), join(root, 'App.tsx')].filter(
    (f) => (f.endsWith('.tsx') || f.endsWith('.ts')) && !f.includes('__tests__'),
  );
  assert.ok(files.length > 10, 'scanned the source tree');
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /fontSize: (11|12)(?![0-9])/, `${file} still has sub-13px text`);
  }
});

test('D9: icon nav with selected state and 44pt targets, truncated titles, honest greeting', () => {
  const nav = read('src/components/BottomNav.tsx');
  assert.match(nav, /accessibilityState=\{\{ selected/, 'nav items expose their selected state');
  assert.match(nav, /minHeight: 44/, 'nav targets meet the 44pt minimum');
  assert.doesNotMatch(nav, /item\('upload'/, 'the duplicate Upload action is gone — the centre + is the one entry');
  assert.match(nav, /⌂|▦|•••/, 'nav items have icons, not text alone');
  const card = read('src/components/EventCard.tsx');
  assert.match(card, /numberOfLines=\{1\}/, 'long event titles truncate');
  assert.match(card, /maxFontSizeMultiplier/, 'EventCard caps Dynamic Type scaling where it must not overflow');
  const home = read('src/screens/HomeScreen.tsx');
  assert.match(home, /numberOfLines=\{1\}/, 'Upcoming titles truncate');
  assert.match(home, /greetingForHour|greetingForNow/, 'the greeting is time-aware, not hardcoded');
  assert.doesNotMatch(home, /Good morning,/, 'no hardcoded "Good morning" remains');
  assert.match(home, /Platform\.OS === 'android'/, 'the "Add to Clock" note shows on Android only');
  assert.match(home, /minHeight: 58/, 'week-strip cells use flexible heights for large Dynamic Type');
});

// --- D10 (W42, S54, S59, S66, S69): Alarm Settings coherence ---

test('D10: snooze cycle and toggle agree — a cycled value survives off/on', () => {
  assert.equal(cycleSnoozeMinutes(10), 15);
  assert.equal(cycleSnoozeMinutes(15), 20);
  assert.equal(cycleSnoozeMinutes(20), 5);
  // Set 15 via the cycle control, toggle off, toggle on: still 15.
  const cycled = cycleSnoozeMinutes(10);
  const off = disableSnooze(cycled);
  assert.equal(off.value, 0);
  assert.equal(enableSnooze(off.stored), 15);
  // Nothing stored yet: re-enable falls back to the default, not 0.
  assert.equal(enableSnooze(null), 10);
});

test('D10: Settings wires the snooze memory, save guard, un-nested Toggle, Custom below its input, and a tappable empty state', () => {
  const src = read('src/screens/AlarmSettingsScreen.tsx');
  assert.match(src, /cycleSnoozeMinutes/, 'the cycle control uses the shared snooze helper');
  assert.match(src, /prevSnooze/, 'toggling off remembers the snooze value');
  assert.match(src, /enableSnooze\(prevSnooze\)/, 'toggling on restores the remembered value');
  assert.match(src, /saveGuardRef/, 'Save alarms has an in-flight guard');
  assert.match(src, /disabled=\{saving\}/, 'Save alarms is disabled while saving');
  assert.match(src, /alarms\.map\(\(alarm, i\) => \([\s\S]{0,300}?<View/, 'alarm cards are Views, not Pressables wrapping the Toggle');
  // S59: inside one alarm card, the Toggle comes after the select
  // Pressable closes — it is a sibling, never nested inside it.
  const cardBlock = src.slice(src.indexOf('{alarms.map((alarm, i)'), src.indexOf('<Pressable', src.indexOf('Add another alarm')));
  assert.ok(cardBlock.indexOf('<Toggle') > cardBlock.indexOf('</Pressable>'), 'no Toggle sits inside a card Pressable');
  assert.ok(
    src.indexOf('Custom minutes:') < src.indexOf('>Custom<'),
    'the Custom button sits below the input it acts on',
  );
  assert.match(src, /No alarms yet — tap to add one/, 'the empty state is tappable');
  assert.match(src, /onPress=\{addAlarm\}/, 'tapping the empty state adds an alarm');
});

// --- D11 (W44, S18, S22, S48): motion ---

test('D11: Splash respects reduced motion and stays inside the motion tokens', () => {
  const src = read('src/screens/SplashScreen.tsx');
  assert.match(src, /isReduceMotionEnabled/, 'Splash reads the reduced-motion setting');
  assert.match(src, /reduceMotion/, 'reduced motion changes Splash behaviour');
  assert.doesNotMatch(src, /duration: 600/, 'no 600ms entrance remains');
  assert.match(src, /const ENTRANCE_MS = 300/, 'entrance is inside the 250–350ms token');
  assert.match(src, /duration: ENTRANCE_MS/, 'the entrance uses the token duration');
  assert.match(src, /Easing/, 'the entrance uses an explicit easing');
  assert.match(src, /const EXIT_MS = 200/, 'an exit transition replaces the hard cut');
  assert.match(src, /duration: EXIT_MS/, 'the exit uses the token duration');
});

test('D11: the Toggle animates its knob instead of snapping', () => {
  const src = read('src/components/Toggle.tsx');
  assert.match(src, /Animated\.Value/, 'the knob position is an Animated value');
  assert.match(src, /Animated\.timing/, 'the knob moves with a timed animation');
  assert.doesNotMatch(src, /alignSelf: value \? 'flex-end' : 'flex-start'/, 'no instant alignSelf jump remains');
});

test('D11: every Pressable gives pressed-state feedback', () => {
  for (const file of [
    'src/components/PrimaryButton.tsx',
    'src/components/EventCard.tsx',
    'src/components/BottomNav.tsx',
    'src/components/Toggle.tsx',
    'src/screens/UploadScreen.tsx',
    'src/screens/AlarmSettingsScreen.tsx',
  ]) {
    const src = read(file);
    assert.match(src, /\(\{\s*pressed\s*\}\)\s*=>/, `${file} uses the ({ pressed }) => … Pressable form`);
  }
});

// --- D12 (W45, S16, S17, S20, S64): empty states, banners, draft management ---

test('D12: empty Upcoming hides its header, banners sit above the day list, and the day-empty state has an action', () => {
  const home = read('src/screens/HomeScreen.tsx');
  assert.match(home, /upcoming\.length > 0 &&/, 'the "Upcoming alarms" header renders only when the list is non-empty');
  assert.ok(
    home.indexOf('damaged event') < home.indexOf('dayEvents.length === 0'),
    'the dropped-row banner sits above the day list, not below the fold',
  );
  assert.match(home, /Add event/, 'the day-empty state offers an Add event action');
  assert.match(home, /onPress=\{onAdd\}/, 'the Add event action uses the onAdd already in scope');
});

test('D12: drafts have stable keys, a per-draft discard, and a ref-based save guard', () => {
  const src = read('src/screens/UploadScreen.tsx');
  assert.match(src, /id: string;\n {2}title: string;/, 'Draft carries a stable id');
  assert.match(src, /key=\{d\.id\}/, 'draft rows are keyed by the stable draft id, not index');
  assert.match(src, /Discard this draft/, 'each draft has its own discard action');
  assert.match(src, /savingRef = useRef\(false\)/, 'the in-flight guard is ref-based');
  assert.match(src, /if \(savingRef\.current\) return/, 'a same-frame double-tap cannot pass the guard');
});

// --- D13 (W46, W47): inline validation and keyboard handling ---

test('D13: a draft with two bad fields reports both errors inline, not one Alert', () => {
  const now = new Date();
  const errors = fieldErrors({
    title: '',
    date: 'not-a-date',
    startTime: '08:00',
    endTime: '09:00',
  });
  assert.equal(errors.title, 'Title must not be blank.');
  assert.equal(errors.date, 'Date must be a valid YYYY-MM-DD date.');
  assert.equal(errors.startTime, undefined);
  assert.equal(errors.endTime, undefined);
  // A bad end time alongside a bad title also surfaces both.
  const twoMore = fieldErrors({ title: '', date: toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)), startTime: '09:00', endTime: '08:00' });
  assert.equal(twoMore.title, 'Title must not be blank.');
  assert.equal(twoMore.endTime, 'End time must be after start time.');
});

test('D13: Upload, Detail, and Settings show errors inline and chain the keyboard', () => {
  for (const file of ['src/screens/UploadScreen.tsx', 'src/screens/EventDetailScreen.tsx', 'src/screens/AlarmSettingsScreen.tsx']) {
    const src = read(file);
    assert.match(src, /KeyboardAvoidingView/, `${file} wraps its form for the keyboard`);
    assert.match(src, /returnKeyType/, `${file} chains inputs with returnKeyType`);
  }
  const upload = read('src/screens/UploadScreen.tsx');
  assert.match(upload, /fieldErrors/, 'Upload groups errors by field');
  assert.match(upload, /draftErrors/, 'Upload keeps per-draft inline errors');
  assert.match(upload, /keyboardShouldPersistTaps/, 'Upload draft ScrollView keeps taps while the keyboard is up');
  const detail = read('src/screens/EventDetailScreen.tsx');
  assert.match(detail, /fieldErrors/, 'Detail groups errors by field');
  assert.match(detail, /formErrors/, 'Detail keeps inline errors');
  assert.match(detail, /keyboardShouldPersistTaps/, 'Detail ScrollView keeps taps while the keyboard is up');
  const settings = read('src/screens/AlarmSettingsScreen.tsx');
  assert.match(settings, /customError/, 'Settings shows the custom-minutes error inline');
});

// --- R6 W12: repeat day chips get labels and a non-colour selected state ---

test('R6 W12: repeat day chips are labelled checkboxes with a checkmark when selected', () => {
  assert.deepEqual(WEEKDAYS_FULL, [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ]);
  const detail = read('src/screens/EventDetailScreen.tsx');
  const chips = detail.slice(detail.indexOf('WEEKDAYS_SHORT.map'));
  assert.ok(
    chips.includes('accessibilityLabel={`Repeat on ${WEEKDAYS_FULL[day]}`}'),
    'each chip is labelled with its full weekday name',
  );
  assert.ok(chips.includes('accessibilityRole="checkbox"'), 'each chip is a checkbox');
  assert.ok(chips.includes('accessibilityState={{checked: on}}'), 'each chip reports its checked state');
  assert.ok(chips.includes('✓ '), 'a selected chip shows a checkmark, not colour alone');
});

// --- R6 W11: Alarm Settings Back warns before discarding edits ---

test('R6 W11: Settings Back prompts only when the alarms are dirty', () => {
  const src = read('src/screens/AlarmSettingsScreen.tsx');
  assert.ok(
    src.includes('const isDirty = JSON.stringify(alarms) !== JSON.stringify(event.alarms)'),
    'dirtiness compares the current alarms to the event alarms',
  );
  assert.ok(
    src.includes('requestDiscardConfirmation(isDirty, onBack)'),
    'Back routes through the shared discard prompt with the dirty flag',
  );
  assert.ok(
    src.includes('onPress={handleBack}'),
    'the Back button uses the dirty-aware handler',
  );
  assert.doesNotMatch(
    src,
    /<Pressable onPress=\{onBack\} hitSlop=\{12\}/,
    'Back no longer calls onBack unconditionally',
  );
  // R7-W9: the prompt itself — copy, buttons, and the clean-back
  // shortcut — lives in the one shared helper, not in the screen.
  const helper = read('src/lib/discardPrompt.ts');
  assert.ok(
    helper.includes("Alert.alert('Discard changes?', 'Your unsaved changes will be lost.',"),
    'a dirty Back shows the shared discard prompt',
  );
  assert.ok(
    helper.includes("{ text: 'Keep editing', style: 'cancel' }"),
    'Keep editing keeps the edit',
  );
  assert.ok(
    helper.includes("{ text: 'Discard', style: 'destructive', onPress: onDiscard }"),
    'Discard calls onDiscard',
  );
  assert.ok(
    helper.includes('if (!shouldPromptDiscard(dirty))'),
    'a clean Back calls onDiscard directly instead of prompting',
  );
});

// --- R8 W2: write-queue stall surfaces in a Home banner ---

test('R8 W2: App tracks the stall flag and Home renders the stall banner', () => {
  const appSrc = read('App.tsx');
  assert.match(appSrc, /writeStalled/, 'App tracks the stall flag');
  const homeSrc = read('src/screens/HomeScreen.tsx');
  assert.match(homeSrc, /writeStalled/, 'Home renders the stall banner');
});

// --- R8 W5: horizon warning reads the fresh re-plan time ---

test('R8 W5: App passes the fresh re-plan time to Home and Home uses it for the horizon', () => {
  const appSrc = read('App.tsx');
  assert.match(appSrc, /lastReconciledAt/, 'App passes the fresh re-plan time to Home');
  const homeSrc = read('src/screens/HomeScreen.tsx');
  assert.match(homeSrc, /isHorizonExpiring\(/, 'Home horizon uses the fresh prop');
});

// --- R8 W8: transitions, stagger, and toggle respect reduced motion ---

test('R8 W8: ScreenTransition, StaggeredItem, and Toggle respect reduced motion', () => {
  const screenTransitionSrc = read('src/components/ScreenTransition.tsx');
  assert.match(screenTransitionSrc, /useReduceMotion/, 'ScreenTransition respects reduced motion');
  const homeSrc = read('src/screens/HomeScreen.tsx');
  assert.match(homeSrc, /useReduceMotion/, 'StaggeredItem respects reduced motion');
  const toggleSrc = read('src/components/Toggle.tsx');
  assert.match(toggleSrc, /useReduceMotion/, 'Toggle respects reduced motion');
  const reducedMotionSrc = read('src/lib/reducedMotion.ts');
  assert.match(reducedMotionSrc, /isReduceMotionEnabled/, 'shared hook queries the setting');
});

// --- R8 W7: bottom-nav tab switches animate ---

test('R8 W7: tab switches run the screen transition', () => {
  const homeSrc = read('src/screens/HomeScreen.tsx');
  assert.match(homeSrc, /<ScreenTransition screenKey=\{tab\}>/, 'tab switches run the screen transition');
});

// --- R9 W7: a single-event success never moves the horizon ---

test('R9 W7: reportSchedulingOutcome never moves the horizon — a single-event reschedule is not a full re-plan', () => {
  const appSrc = read('App.tsx');
  const start = appSrc.indexOf('const reportSchedulingOutcome');
  assert.ok(start >= 0, 'reportSchedulingOutcome exists');
  const end = appSrc.indexOf('const reschedule =', start);
  assert.ok(end > start, 'reportSchedulingOutcome body ends before reschedule');
  const body = appSrc.slice(start, end);
  assert.doesNotMatch(
    body,
    /setLastReconciledAt/,
    'a single-event toggle/save must not clear a warning the other events still deserve',
  );
  assert.match(body, /setLastOutcome\(outcome\)/, 'the outcome is still recorded');
});

// --- R9 W8: the stall banner raises only on a real stall ---

test('R9 W8: the stall banner raises only when the write queue actually stalled', () => {
  const appSrc = read('App.tsx');
  // Every setWriteStalled(true) must be gated on isWriteQueueStalled():
  // the four !saved branches (save-new, update, toggle-alarm,
  // toggle-repeat) plus the already-gated foreground check.
  const gated = appSrc.match(/if \(isWriteQueueStalled\(\)\) setWriteStalled\(true\);/g) ?? [];
  assert.equal(gated.length, 5, 'all five stall-raise sites are gated on a real stall');
  for (const line of appSrc.split('\n')) {
    if (line.includes('setWriteStalled(true)')) {
      assert.ok(
        line.includes('if (isWriteQueueStalled())'),
        `no bare setWriteStalled(true) may remain: ${line.trim()}`,
      );
    }
  }
});
