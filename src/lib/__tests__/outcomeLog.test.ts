import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  clearFailureLog,
  failureReasonFor,
  getFailureLog,
  loadLastOutcome,
  logSchedulingFailure,
  OUTCOME_KEY,
  recordSchedulingOutcome,
  saveLastOutcome,
} from '../outcomeLog';
import type { ScheduleOutcome } from '../notifications';

beforeEach(() => {
  clearFailureLog();
});

/** Patches AsyncStorage with an in-memory Map and restores it after. */
function patchStore(t: { after: (fn: () => void) => void }) {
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
  return store;
}

test('last outcome survives restart (S10)', async (t) => {
  const store = patchStore(t);
  const outcome: ScheduleOutcome = {
    status: 'failed',
    scheduled: 0,
    skippedPast: 2,
    pastEvents: 1,
  };
  assert.equal(await recordSchedulingOutcome(outcome), true);

  // The record is on disk, not in module memory: a fresh read — the
  // restart — returns the same status, counts, and timestamp.
  const reloaded = await loadLastOutcome();
  assert.notEqual(reloaded, null);
  assert.equal(reloaded?.status, 'failed');
  assert.equal(reloaded?.scheduled, 0);
  assert.equal(reloaded?.skippedPast, 2);
  assert.equal(reloaded?.pastEvents, 1);
  assert.ok(typeof reloaded?.at === 'string' && (reloaded?.at.length ?? 0) > 0);
  assert.deepEqual(JSON.parse(store.get(OUTCOME_KEY) as string), reloaded);

  const again = await loadLastOutcome();
  assert.deepEqual(again, reloaded);
});

test('loadLastOutcome returns null when nothing is stored (S10)', async (t) => {
  patchStore(t);
  assert.equal(await loadLastOutcome(), null);
});

test('loadLastOutcome returns null for a corrupt stored outcome (S10)', async (t) => {
  const store = patchStore(t);
  store.set(OUTCOME_KEY, 'not json{');
  assert.equal(await loadLastOutcome(), null);

  store.set(OUTCOME_KEY, JSON.stringify({ status: 'nope', scheduled: 0 }));
  assert.equal(await loadLastOutcome(), null);
});

test('scheduling failures are logged (S39)', async (t) => {
  patchStore(t);
  assert.deepEqual(getFailureLog(), []);

  assert.equal(
    await recordSchedulingOutcome({
      status: 'failed',
      scheduled: 0,
      skippedPast: 0,
      readBackFailed: true,
    }),
    true,
  );
  const log = getFailureLog();
  assert.equal(log.length, 1);
  assert.match(log[0].reason, /read-back/i);
  assert.ok(typeof log[0].at === 'string' && log[0].at.length > 0);

  // An ok outcome is persisted but is not a failure — nothing logged.
  await recordSchedulingOutcome({ status: 'ok', scheduled: 3, skippedPast: 0 });
  assert.equal(getFailureLog().length, 1);
  assert.equal((await loadLastOutcome())?.status, 'ok');
});

test('failureReasonFor names the cause from the outcome flags (S39)', () => {
  assert.match(
    failureReasonFor({ status: 'failed', scheduled: 0, skippedPast: 0, mapWriteFailed: true }),
    /id-map/i,
  );
  assert.match(
    failureReasonFor({ status: 'failed', scheduled: 0, skippedPast: 0, permissionTransient: true }),
    /permission/i,
  );
  assert.match(
    failureReasonFor({ status: 'failed', scheduled: 0, skippedPast: 0, channelFailed: true }),
    /channel/i,
  );
  assert.match(
    failureReasonFor({ status: 'failed', scheduled: 0, skippedPast: 0 }),
    /scheduling failed/i,
  );
});

test('failure log is a capped ring — oldest entries drop (S39)', () => {
  for (let i = 0; i < 25; i += 1) {
    logSchedulingFailure(`failure ${i}`);
  }
  const log = getFailureLog();
  assert.equal(log.length, 20);
  assert.equal(log[0].reason, 'failure 5');
  assert.equal(log[19].reason, 'failure 24');
});

test('saveLastOutcome returns false instead of throwing when storage fails (S10)', async (t) => {
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.setItem = async () => {
    throw new Error('write failed');
  };
  t.after(() => {
    AsyncStorage.setItem = origSetItem;
  });
  assert.equal(
    await saveLastOutcome({ status: 'ok', scheduled: 1, skippedPast: 0 }),
    false,
  );
});
