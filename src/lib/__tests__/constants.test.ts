import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MS_PER_MINUTE } from '../constants';

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Built from parts so this test file itself never contains the literal
// it scans for — otherwise the scan would flag its own source.
const BARE_LITERAL = '60' + '_000';

/** Every .ts/.tsx file under src/ plus App.tsx. */
function sourceFiles(): string[] {
  const files: string[] = [join(appRoot, 'App.tsx')];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(entry)) files.push(path);
    }
  };
  walk(join(appRoot, 'src'));
  return files;
}

test('MS_PER_MINUTE is 60,000 milliseconds (S30)', () => {
  assert.equal(MS_PER_MINUTE, 60 * 1000);
});

test('alarmTimes, clockIntent, and notifications import MS_PER_MINUTE from one place (S30)', () => {
  for (const rel of [
    'src/lib/alarmTimes.ts',
    // F7: the offset arithmetic moved from clockLink.ts (now a thin
    // native seam) into clockIntent.ts — the rule follows the use.
    'src/lib/clockIntent.ts',
    'src/lib/notifications.ts',
  ]) {
    const source = readFileSync(join(appRoot, rel), 'utf8');
    assert.match(
      source,
      /import \{[^}]*MS_PER_MINUTE[^}]*\} from '\.\/constants'/,
      `${rel} must import MS_PER_MINUTE from ./constants`,
    );
  }
});

test('no bare milliseconds-per-minute literal remains anywhere except the one definition in constants.ts (S30)', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const source = readFileSync(file, 'utf8');
    const occurrences = source.split(BARE_LITERAL).length - 1;
    if (file.endsWith('src/lib/constants.ts')) {
      assert.equal(occurrences, 1, 'constants.ts must define MS_PER_MINUTE exactly once');
    } else if (occurrences > 0) {
      offenders.push(`${file} (${occurrences})`);
    }
  }
  assert.deepEqual(offenders, []);
});
