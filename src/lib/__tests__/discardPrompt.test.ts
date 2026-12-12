// R7-W9: every back path (Settings hardware Back, Detail/Upload header
// Back, and the guarded hardware-Back paths) funnels through one shared
// discard prompt. The Alert itself has no node seam — it is
// device-checked — so the node test pins only the pure decision helper:
// a back press prompts exactly when there are unsaved edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldPromptDiscard } from '../discardPrompt';

test('shouldPromptDiscard returns the dirty flag', () => {
  assert.equal(shouldPromptDiscard(true), true);
  assert.equal(shouldPromptDiscard(false), false);
});
