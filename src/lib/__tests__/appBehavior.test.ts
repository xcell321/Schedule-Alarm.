// App-level behaviour that cannot run under node (App.tsx imports
// react-native/expo) is pinned here two ways: pure helpers are tested
// directly, and App wiring is tested by inspection — the source must
// contain the wiring the finding requires. A device check in T1
// covers the runtime half.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadErrorCopy } from '../storage';

const appPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'App.tsx');
const appSource = readFileSync(appPath, 'utf8');

/** Returns the `{ ... }` body of the function starting at `marker`,
 * by brace-matching from its opening brace. */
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

// S56: the load-error screen distinguishes a corrupt payload from a
// transient read failure — different problems, different messages.
test('load error distinguishes corrupt from transient', () => {
  const corrupt = loadErrorCopy('corrupt');
  const transient = loadErrorCopy('error');
  assert.notEqual(corrupt.message, transient.message);
  assert.match(corrupt.message, /damaged/i);
  assert.match(transient.message, /try again/i);
});

// S40: permission is requested lazily — bootstrap never asks, the
// first alarm creation does (once per session).
test('permission is requested lazily', () => {
  const bootstrap = extractFunctionBody(appSource, 'const bootstrap = useCallback(async () => {');
  assert.doesNotMatch(bootstrap, /requestAlarmPermissions/);

  const saveNew = extractFunctionBody(appSource, 'const handleSaveNew = async (event: ScheduleEvent)');
  assert.match(saveNew, /ensureAlarmPermission/);
  assert.ok(
    saveNew.indexOf('ensureAlarmPermission') < saveNew.indexOf('reschedule('),
    'permission is requested before the first schedule attempt',
  );
  assert.match(appSource, /permissionRequestedRef/);
});

// S53: a successful save shows a confirmation before navigating to Detail.
test('save shows a success confirmation before navigating to Detail', () => {
  const saveNew = extractFunctionBody(appSource, 'const handleSaveNew = async (event: ScheduleEvent)');
  assert.match(saveNew, /showSaveNotice/);
  assert.ok(
    saveNew.indexOf('showSaveNotice') < saveNew.indexOf("setScreen({ name: 'detail'"),
    'confirmation is shown before navigating to Detail',
  );
  assert.match(appSource, /saveNotice/);
});

// S60: the loading spinner has a timeout with a retry path.
test('loading spinner has a timeout with a retry path', () => {
  assert.match(appSource, /LOADING_TIMEOUT_MS/);
  assert.match(appSource, /loadTimedOut/);
  assert.match(appSource, /Still loading/);
});

// W9 (R6): handleUpdate runs on the toggle chain, like the toggles —
// a toggle and a save in the same moment serialise instead of
// interleaving two cancel+schedule pairs and orphaning ids.
test('handleUpdate runs on the toggle chain', () => {
  const update = extractFunctionBody(appSource, 'const handleUpdate = async (event: ScheduleEvent)');
  assert.match(
    update,
    /toggleChainRef\.current = toggleChainRef\.current\.catch\(\(\) => undefined\)\.then\(async \(\) => \{/,
  );
  assert.match(update, /await toggleChainRef\.current\.catch\(\(\) => undefined\)/);
  // No direct persist/reschedule outside the chain link.
  const chainIdx = update.indexOf('toggleChainRef.current = toggleChainRef.current');
  assert.notEqual(chainIdx, -1, 'handleUpdate must append to the toggle chain');
  assert.ok(
    update.indexOf('await updateEvent(') > chainIdx,
    'persist runs inside the chain link',
  );
  assert.ok(
    update.indexOf('reschedule(toSave)') > chainIdx,
    'reschedule runs inside the chain link',
  );
  assert.ok(
    update.indexOf('await toggleChainRef.current.catch(() => undefined)') > chainIdx,
    'the chain is awaited before returning',
  );
});

// W7 (R6): a save whose scheduling failed must roll back to alarms
// OFF instead of claiming success — the "Saved" toast is shown only
// on the non-rollback path, and the failure Alert is shown via the
// existing outcome report. Both save paths cancel the partial ids.
test('save path rolls back on failed scheduling instead of claiming success', () => {
  const saveNew = extractFunctionBody(appSource, 'const handleSaveNew = async (event: ScheduleEvent)');
  assert.match(saveNew, /shouldRollbackSave\(outcome\)/);
  assert.match(saveNew, /withAllAlarmsDisabled\(toSave\)/);
  assert.match(saveNew, /await cancelEventAlarms\(rolledBack\)/);
  assert.match(saveNew, /reportSchedulingOutcome\(outcome\)/);
  // The "Saved" toast lives in the else branch — a rolled-back save
  // never shows it.
  const elseIdx = saveNew.indexOf('} else {', saveNew.indexOf('shouldRollbackSave(outcome)'));
  assert.notEqual(elseIdx, -1, 'rollback branch must have an else for the success path');
  assert.ok(
    saveNew.indexOf('showSaveNotice') > elseIdx,
    'the Saved toast is shown only on the non-rollback path',
  );

  const update = extractFunctionBody(appSource, 'const handleUpdate = async (event: ScheduleEvent)');
  assert.match(update, /shouldRollbackSave\(outcome\)/);
  assert.match(update, /withAllAlarmsDisabled\(toSave\)/);
  assert.match(update, /await cancelEventAlarms\(rolledBack\)/);
  assert.match(update, /reportSchedulingOutcome\(outcome\)/);
  // Rollback only applies when a reschedule actually ran — a
  // title-only edit / record-only past event never rolls back.
  assert.ok(
    update.indexOf('shouldRollbackSave(outcome)') > update.indexOf('if (!skipReschedule)'),
    'rollback is inside the reschedule branch, never the skip path',
  );
});
// they leave behind, guarded by the helper — never persist OFF while
// leaving scheduled ids ringing.
test('toggle rollback branches cancel partial ids when the helper says so', () => {
  const toggleAlarm = extractFunctionBody(appSource, 'const handleToggleAlarm = async (event: ScheduleEvent, alarm: AlarmSetting, next: boolean) => {');
  assert.match(toggleAlarm, /shouldCancelPartialIds\(outcome, next\)/);
  assert.match(toggleAlarm, /await cancelEventAlarms\(rolledBack\)/);
  assert.ok(
    toggleAlarm.indexOf('await updateEvent(event.id, rolledBack)') <
      toggleAlarm.indexOf('await cancelEventAlarms(rolledBack)'),
    'partial ids are cancelled after the rollback persist',
  );

  const toggleRepeat = extractFunctionBody(appSource, 'const handleToggleRepeat = async (event: ScheduleEvent, next: boolean) => {');
  assert.match(toggleRepeat, /shouldCancelPartialIds\(outcome, next\)/);
  assert.match(toggleRepeat, /await cancelEventAlarms\(rolledBack\)/);
  assert.ok(
    toggleRepeat.indexOf('await updateEvent(event.id, rolledBack)') <
      toggleRepeat.indexOf('await cancelEventAlarms(rolledBack)'),
    'partial ids are cancelled after the rollback persist',
  );
});

// W8 (R7): handleSaveNew runs on the toggle chain, like handleUpdate —
// a toggle and a save in the same moment serialise instead of
// interleaving: a toggle ON whose reschedule yields in the pre-queue
// awaits, then a save, must not orphan ids.
test('handleSaveNew runs on the toggle chain', () => {
  const saveNew = extractFunctionBody(appSource, 'const handleSaveNew = async (event: ScheduleEvent)');
  assert.match(
    saveNew,
    /toggleChainRef\.current = toggleChainRef\.current\.catch\(\(\) => undefined\)\.then\(async \(\) => \{/,
  );
  assert.match(saveNew, /await toggleChainRef\.current\.catch\(\(\) => undefined\)/);
  // No direct persist/reschedule outside the chain link.
  const chainIdx = saveNew.indexOf('toggleChainRef.current = toggleChainRef.current');
  assert.notEqual(chainIdx, -1, 'handleSaveNew must append to the toggle chain');
  assert.ok(
    saveNew.indexOf('await addEvent(') > chainIdx,
    'persist runs inside the chain link',
  );
  assert.ok(
    saveNew.indexOf('reschedule(toSave)') > chainIdx,
    'reschedule runs inside the chain link',
  );
  assert.ok(
    saveNew.indexOf('await toggleChainRef.current.catch(() => undefined)') > chainIdx,
    'the chain is awaited before returning',
  );
});

// W8 (R7): handleDelete runs on the toggle chain, like handleUpdate —
// a toggle ON whose reschedule yields in the pre-queue awaits, then a
// delete, must not re-schedule fresh ids for the deleted event (ghost
// map entry, orphan rings until the next foreground reconcile).
test('handleDelete runs on the toggle chain', () => {
  const del = extractFunctionBody(appSource, 'const handleDelete = async (event: ScheduleEvent)');
  assert.match(
    del,
    /toggleChainRef\.current = toggleChainRef\.current\.catch\(\(\) => undefined\)\.then\(async \(\) => \{/,
  );
  assert.match(del, /await toggleChainRef\.current\.catch\(\(\) => undefined\)/);
  // No direct delete outside the chain link.
  const chainIdx = del.indexOf('toggleChainRef.current = toggleChainRef.current');
  assert.notEqual(chainIdx, -1, 'handleDelete must append to the toggle chain');
  assert.ok(
    del.indexOf('await deleteEventThenCancel(') > chainIdx,
    'the delete runs inside the chain link',
  );
  assert.ok(
    del.indexOf('await toggleChainRef.current.catch(() => undefined)') > chainIdx,
    'the chain is awaited before returning',
  );
});

// W4 (R7, D1): a record-only save surfaces the alarm strip — the save
// still succeeds with alarms off, but the user is told so with an
// Alert instead of only the "Saved" toast. Same for the matching
// record-only path in handleUpdate.
test('record-only save surfaces the alarm strip instead of only a toast', () => {
  const saveNew = extractFunctionBody(appSource, 'const handleSaveNew = async (event: ScheduleEvent)');
  // The record-only `} else {` is the LAST else before the Detail
  // navigation — the rollback `} else {` sits inside the `if
  // (!recordOnly)` block above it.
  const detailIdx = saveNew.indexOf("setScreen({ name: 'detail'");
  const recordOnlyElse = saveNew.lastIndexOf('} else {', detailIdx);
  assert.notEqual(recordOnlyElse, -1, 'record-only branch must exist');
  const recordOnlyBranch = saveNew.slice(recordOnlyElse, detailIdx);
  assert.match(
    recordOnlyBranch,
    /Alert\.alert\(\s*'Saved without alarms',\s*'All ring times for this event had already passed, so it was saved as a record with alarms off\.',\s*\)/,
  );
  assert.doesNotMatch(recordOnlyBranch, /showSaveNotice/);

  const update = extractFunctionBody(appSource, 'const handleUpdate = async (event: ScheduleEvent)');
  assert.match(
    update,
    /Alert\.alert\(\s*'Saved without alarms',\s*'All ring times for this event had already passed, so it was saved as a record with alarms off\.',\s*\)/,
  );
  // The Alert is gated on the record-only path, not on a title-only
  // edit of a past event (which also skips the reschedule).
  assert.match(update, /recordOnly = true/);
  const alertIdx = update.indexOf("'Saved without alarms'");
  assert.ok(
    update.indexOf('if (recordOnly)') !== -1 && update.indexOf('if (recordOnly)') < alertIdx,
    'the strip Alert is shown only on the record-only path',
  );
});

// W13 (R7): a failed delete names the delete — the old copy said
// "Couldn't save" on the delete path.
test('delete failure names the delete, not the save', () => {
  const del = extractFunctionBody(appSource, 'const handleDelete = async (event: ScheduleEvent)');
  assert.match(del, /Alert\.alert\("Couldn't delete", "Couldn't delete — try again\."\)/);
  assert.doesNotMatch(del, /Alert\.alert\("Couldn't save"/);
});

// W5 (R9): a watchdog timeout must flow through the existing failure
// branches — the four App persist awaits test the boolean, so the
// conversion is pinned at the storage helpers, the single point that
// guarantees a timed-out persist resolves `false` instead of
// rejecting past the `!saved` branches.
test('timed-out persist helpers resolve false so the App failure branches run (R9 W5)', () => {
  const storagePath = join(dirname(fileURLToPath(import.meta.url)), '..', 'storage.ts');
  const storageSrc = readFileSync(storagePath, 'utf8');
  for (const helper of ['saveEvents', 'addEvent', 'updateEvent', 'deleteEvent']) {
    const body = extractFunctionBody(storageSrc, `export async function ${helper}(`);
    assert.match(
      body,
      /return runExclusive\(/,
      `${helper} must run through runExclusive`,
    );
    assert.match(
      body,
      /\.catch\(\(\) => false\)/,
      `${helper} must convert a runExclusive rejection (watchdog timeout) to false`,
    );
  }
  // Each App persist await feeds a `!saved` branch — the branch the
  // conversion lets a timeout reach.
  for (const handler of [
    'const handleSaveNew = async (event: ScheduleEvent)',
    'const handleUpdate = async (event: ScheduleEvent)',
    'const handleToggleAlarm = async (event: ScheduleEvent, alarm: AlarmSetting, next: boolean) => {',
    'const handleToggleRepeat = async (event: ScheduleEvent, next: boolean) => {',
  ]) {
    const body = extractFunctionBody(appSource, handler);
    assert.match(body, /const saved = await (addEvent|updateEvent)\(/);
    assert.match(body, /if \(!saved\)/);
  }
});

// fix/async-storage-sdk58: a load/seed failure captures the underlying
// error — the error screen shows it as muted detail text and the
// catch logs it, so the next phone failure is diagnosable from the
// screen and the Metro log instead of a bare generic message.
test('load failure captures the underlying error detail and shows it', () => {
  const bootstrap = extractFunctionBody(appSource, 'const bootstrap = useCallback(async () => {');
  // The catch binds the thrown value and extracts a message from it.
  assert.match(bootstrap, /catch \(err\)/);
  assert.match(bootstrap, /err instanceof Error \? err\.message : String\(err\)/);
  assert.match(bootstrap, /setLoadErrorDetail\(detail\)/);
  // The catch logs the failure instead of only setting state.
  assert.match(bootstrap, /console\.error/);
  // The detail is cleared on a fresh bootstrap attempt, like the status.
  assert.match(bootstrap, /setLoadErrorDetail\(null\)/);
  // The error screen renders the detail under the generic message.
  const errorBranch = appSource.slice(
    appSource.indexOf(') : loadError ? ('),
    appSource.indexOf('ScreenTransition screenKey'),
  );
  assert.ok(errorBranch.includes('loadErrorDetail'), 'error screen must render the detail');
  assert.match(errorBranch, /\{loadErrorDetail !== null && \(/);
  // Small (13px — the D9 minimum, smaller than the 14px generic
  // message) and muted.
  assert.match(errorBranch, /fontSize: 13/);
});

// R9-W9 (T9): a transient permission read must not consume the
// one-time prompt — `ensureAlarmPermission` sets the ref only after a
// definitive answer (granted or denied), never before the await and
// never on a transient result, so the next save asks again.
test('R9 W9: transient permission read does not consume the one-time prompt', () => {
  const fn = extractFunctionBody(appSource, 'const ensureAlarmPermission = async () => {');
  assert.match(fn, /requestAlarmPermissionsDetailed/);
  const awaitIdx = fn.indexOf('await requestAlarmPermissionsDetailed()');
  const setIdx = fn.indexOf('permissionRequestedRef.current = true');
  assert.notEqual(awaitIdx, -1, 'the detailed call must be awaited');
  assert.notEqual(setIdx, -1, 'the ref must still be set on a definitive answer');
  assert.ok(
    setIdx > awaitIdx,
    'the ref is set only after the detailed call resolves, not before the await',
  );
  // Guarded on a definitive answer: granted or denied only — a
  // transient result leaves the ref unset.
  assert.match(fn, /status === 'granted' \|\| status === 'denied'/);
});
