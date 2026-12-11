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
