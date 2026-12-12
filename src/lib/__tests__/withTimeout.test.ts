// R7-W14: every native bridge call is bounded by a timeout, so a
// never-settling bridge call rejects instead of stalling the queue
// until T6's 5 s watchdog fires. The helper is pure (no bridge), so
// it is unit-testable in node; the wrapped call sites are device-only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withTimeout } from '../withTimeout';

test('withTimeout resolves a fast promise', async () => {
  const result = await withTimeout(Promise.resolve('ok'), 1000, 'fast call');
  assert.equal(result, 'ok');
});

test('withTimeout rejects a never-settling promise', async () => {
  // Await only the wrapper's rejection — never the raw promise, so
  // the suite does not hang — and assert the error names the label.
  await assert.rejects(
    withTimeout(new Promise(() => {}), 50, 'getPermissionsAsync'),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'Timed out after 50ms: getPermissionsAsync');
      return true;
    },
  );
});
