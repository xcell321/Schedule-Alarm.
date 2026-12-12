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
  const bootstrap = extractFunctionBody(appSource, 'const bootstrap = async () => {');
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
