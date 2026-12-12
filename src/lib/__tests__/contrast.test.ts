// R6 W13: the OFF Toggle track meets the 3:1 non-text minimum.
// The ratio is the requirement — the hex is only the means.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contrastRatio } from '../contrast';
import { colors } from '../../theme';

test('R6 W13: OFF toggle track meets the 3:1 non-text minimum on white', () => {
  const ratio = contrastRatio(colors.toggleOff, colors.white);
  assert.ok(ratio >= 3, `toggleOff on white is ${ratio}:1, below the 3:1 non-text minimum`);
});
