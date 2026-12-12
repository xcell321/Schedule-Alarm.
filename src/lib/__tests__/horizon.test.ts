import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { isHorizonExpiring } from '../horizon';

/** Milliseconds in one day — test-local arithmetic, no hardcoded dates. */
const DAY_MS = 24 * 60 * 60 * 1000;

describe('isHorizonExpiring (R8 W5)', () => {
  test('fresh re-plan does not warn', () => {
    const now = new Date();
    assert.equal(isHorizonExpiring(new Date(now.getTime()).toISOString(), now), false);
  });

  test('re-plan 26 days ago warns', () => {
    const now = new Date();
    const reconciledAt = new Date(now.getTime() - 26 * DAY_MS).toISOString();
    assert.equal(isHorizonExpiring(reconciledAt, now), true);
  });

  test('re-plan 25 days ago warns at the 3-day boundary', () => {
    const now = new Date();
    const reconciledAt = new Date(now.getTime() - 25 * DAY_MS).toISOString();
    assert.equal(isHorizonExpiring(reconciledAt, now), true);
  });

  test('re-plan 24 days ago does not warn', () => {
    const now = new Date();
    const reconciledAt = new Date(now.getTime() - 24 * DAY_MS).toISOString();
    assert.equal(isHorizonExpiring(reconciledAt, now), false);
  });

  test('null or garbage timestamp does not warn', () => {
    const now = new Date();
    assert.equal(isHorizonExpiring(null, now), false);
    assert.equal(isHorizonExpiring('not-a-date', now), false);
  });
});
