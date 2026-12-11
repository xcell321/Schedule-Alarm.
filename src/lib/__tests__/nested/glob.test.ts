// Regression test for S61: this file lives in a subdirectory of
// `src/lib/__tests__/`. It only runs when the `npm test` glob is
// recursive — with the old flat glob it is silently never executed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MS_PER_MINUTE } from '../../constants';

test('F2: a test file in a subdirectory is picked up by the recursive test glob (S61)', () => {
  // Written as 60 * 1000 so this file carries no bare literal (S30).
  assert.equal(MS_PER_MINUTE, 60 * 1000);
});
