// Phase F (round 5) tests. Pure helpers are tested directly; RN screen
// wiring (no component-test harness exists in this repo) is pinned by
// inspection — the source must contain the wiring the finding requires.
// Device check in T1 covers the runtime half.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { fileNameFromUri } from '../attachment';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

// --- F1 (W25, W59, S38): camera permission, honest labels, file-URI hygiene ---

test('F1: fileNameFromUri returns the last path segment, decoded', () => {
  assert.equal(fileNameFromUri('file:///data/user/0/cache/my%20schedule.pdf'), 'my schedule.pdf');
  assert.equal(fileNameFromUri('file:///storage/emulated/0/Download/IMG_1234.jpg'), 'IMG_1234.jpg');
});

test('F1: fileNameFromUri never returns a raw URI or an empty string', () => {
  assert.equal(fileNameFromUri('file:///'), 'Attached file');
  assert.equal(fileNameFromUri(''), 'Attached file');
  assert.equal(fileNameFromUri('content://com.android.providers.media.documents/document/1234'), '1234');
});

test('F1: the camera path asks for the camera permission before launching the camera (W25)', () => {
  const src = read('src/screens/UploadScreen.tsx');
  const cameraPerm = src.indexOf('requestCameraPermissionsAsync');
  const launchCamera = src.indexOf('launchCameraAsync');
  assert.ok(cameraPerm !== -1, 'requestCameraPermissionsAsync is called');
  assert.ok(launchCamera !== -1, 'launchCameraAsync is called');
  assert.ok(cameraPerm < launchCamera, 'camera permission is requested before the camera launches');
});

test('F1: pickImage(false) opens the gallery while pickImage(true) opens the camera (W25)', () => {
  const src = read('src/screens/UploadScreen.tsx');
  assert.match(src, /fromCamera\s*\?\s*await ImagePicker\.launchCameraAsync/);
  assert.match(src, /:\s*await ImagePicker\.launchImageLibraryAsync/);
  assert.match(src, /onPress: \(\) => pickImage\(false\)/);
  assert.match(src, /onPress: \(\) => pickImage\(true\)/);
});

test('F1: the drop zone and the Photo card are labelled for what they actually open (W59)', () => {
  const src = read('src/screens/UploadScreen.tsx');
  // The drop zone opens the gallery only — it must not promise PDF or text.
  assert.ok(!src.includes('Photo, screenshot, PDF or text'), 'drop zone no longer promises PDF/text');
  assert.match(src, /Photo or screenshot from your gallery/);
  // The card that opens the camera says Camera, not Photo.
  assert.match(src, /label: 'Camera', sub: 'Take a photo'/);
  assert.ok(!src.includes("label: 'Photo'"), 'no card still labelled Photo for the camera');
});

test('F1: the attached file shows its name, never its raw URI (S38)', () => {
  const src = read('src/screens/UploadScreen.tsx');
  assert.ok(!src.includes('Attached: {attached}'), 'no raw URI is rendered');
  assert.match(src, /Attached: \{attachedName/);
});

test('F1: no PDF cache copy is created that would need cleanup (S38)', () => {
  const src = read('src/screens/UploadScreen.tsx');
  assert.match(src, /copyToCacheDirectory: false/);
  assert.ok(!src.includes('copyToCacheDirectory: true'), 'no cache copy is created');
});

// --- F2 (W51, W53, S47, S61): scripts, lint, typecheck, pins, gitignore, test glob ---

test('F2: package.json wires typecheck and lint scripts and a recursive test glob (W51, S61)', () => {
  const pkg = JSON.parse(read('package.json')) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.equal(pkg.scripts.typecheck, 'tsc --noEmit');
  assert.equal(pkg.scripts.lint, 'eslint .');
  assert.match(pkg.scripts.test, /\*\*\/\*\.test\.ts/, 'test glob is recursive');
  // S47: no ^-ranged dependency survives — every version is pinned to
  // the exact version already in package-lock.json.
  for (const [name, version] of [
    ...Object.entries(pkg.dependencies),
    ...Object.entries(pkg.devDependencies),
  ]) {
    assert.ok(!version.startsWith('^'), `${name} must be pinned, got ${version}`);
  }
  assert.equal(pkg.dependencies['expo-notifications'], '58.1.11');
  assert.equal(pkg.devDependencies.eslint, '10.16.0');
  assert.equal(pkg.devDependencies['@eslint/js'], '10.0.1');
  assert.equal(pkg.devDependencies['typescript-eslint'], '8.75.0');
  assert.equal(pkg.devDependencies['eslint-plugin-react-hooks'], '7.1.1');
});

test('F2: a minimal flat ESLint config wires the recommended set (W51) and lints TypeScript (R6 W10)', () => {
  const config = read('eslint.config.mjs');
  assert.match(config, /@eslint\/js/);
  assert.match(config, /configs\.recommended/);
  assert.match(config, /typescript-eslint/, 'the config wires typescript-eslint for .ts/.tsx');
  assert.match(config, /eslint-plugin-react-hooks/, 'the config wires react-hooks so exhaustive-deps is enforced');
  const out = execSync('npx eslint src/lib/constants.ts', { cwd: root, encoding: 'utf8' });
  assert.ok(
    !out.includes('File ignored because no matching configuration was supplied'),
    'constants.ts is linted, not ignored',
  );
});

test('F2: plain .env is gitignored (W53)', () => {
  const lines = read('.gitignore')
    .split('\n')
    .map((line) => line.trim());
  assert.ok(lines.includes('.env'), 'plain .env is ignored');
});

// --- F3 (W49): Settings deep-link on denied permission ---

test('F3: the denied banner is tappable and opens Settings (W49)', () => {
  const src = read('src/components/SchedulingStatusBanner.tsx');
  assert.match(src, /Linking\.openSettings\(\)/);
  assert.match(src, /Pressable/);
  assert.match(src, /Open Settings/);
  // Only the denied outcome offers the way back — an ok/failed banner
  // must not pretend Settings fixes it.
  assert.match(src, /outcome\?\.status === 'denied'/);
});

test('F3: the media-library denial Alert offers a Settings action (W49)', () => {
  const src = read('src/screens/UploadScreen.tsx');
  // The Settings action must belong to the gallery (media-library)
  // denial Alert itself — not merely exist somewhere in the file.
  assert.match(
    src,
    /Alert\.alert\('Permission needed', 'Allow photo access so you can pick your schedule\.', \[/,
  );
  assert.match(src, /text: 'Open Settings', onPress: \(\) => void Linking\.openSettings\(\)/);
});

test('F3: the permission-denied state on Home offers a Settings action (W49)', () => {
  const src = read('src/screens/HomeScreen.tsx');
  assert.match(src, /Linking\.openSettings\(\)/);
  assert.match(src, /permissionResult === false/);
});

// --- F5 (W28 copy part only): honest DND / exact-alarm copy ---

test('F5: README no longer claims exact-alarm or DND bypass we do not have (W28)', () => {
  const readme = read('README.md');
  assert.ok(!readme.includes('exact-alarm permission and DND bypass'), 'exact-alarm/DND claim is gone');
  assert.ok(!readme.includes('close to a real alarm'), 'close-to-a-real-alarm claim is gone');
  assert.match(readme, /does not request Do Not Disturb access/);
  assert.match(readme, /declares no exact-alarm permission/);
  assert.match(readme, /best-effort/);
  assert.match(readme, /Doze/);
});

test('F5: Alarm Settings no longer claims to ring on Do Not Disturb (W28)', () => {
  const src = read('src/screens/AlarmSettingsScreen.tsx');
  assert.ok(!src.includes('Rings on Silent &amp; Do Not Disturb'), 'DND ring claim is gone');
  assert.match(src, /Do Not Disturb not guaranteed/);
  assert.match(src, /best-effort/);
});

test('F5: Home no longer claims to ring on Do Not Disturb (W28)', () => {
  const src = read('src/screens/HomeScreen.tsx');
  assert.ok(!src.includes('ring on Silent &amp; Do Not Disturb'), 'DND ring claim is gone');
  assert.ok(!src.includes('All alarms ring on Silent'), 'blanket ring claim is gone');
  assert.match(src, /best-effort/);
});

// --- F6 (S62, S32): app config — splash reference, dead userInterfaceStyle ---

test('F6: app.json references the shipped splash icon and drops dead userInterfaceStyle (S62, S32)', () => {
  const config = JSON.parse(read('app.json')) as { expo: Record<string, unknown> };
  assert.deepEqual(config.expo.splash, { image: './assets/splash-icon.png' });
  assert.ok(!('userInterfaceStyle' in config.expo), 'dead userInterfaceStyle is gone');
  assert.ok(
    readFileSync(join(root, 'assets', 'splash-icon.png')).length > 0,
    'the referenced splash icon is actually shipped',
  );
});

// --- F7 (Cloud OCR, T4): photo reading is wired, key field exists ---

test('F7: picks are taken at 0.7 quality so the photo fits the 1 MB free OCR limit', () => {
  const src = read('src/screens/UploadScreen.tsx');
  assert.match(src, /launchCameraAsync\(\{ quality: 0\.7 \}\)/);
  assert.match(src, /launchImageLibraryAsync\(\{ quality: 0\.7 \}\)/);
  assert.ok(!src.includes('quality: 1'), 'no full-quality pick survives');
});

test('F7: the photo dead end is gone — a picked photo is read by OCR, not refused', () => {
  const src = read('src/screens/UploadScreen.tsx');
  assert.ok(!src.includes('Photo text reading (OCR) is not wired up'), 'no photo dead end');
  assert.match(src, /readPhotoText\(uri, ocrKey\)/);
  assert.match(src, /readOcrText\(result\.text\)/);
  // The OCR result goes through the same editable drafts as pasted
  // text — nothing saves straight from a photo.
  assert.match(src, /readOcrText = \(ocrText: string\) => \{\s*showParsed\(parseScheduleTableText\(ocrText\)\);/);
});

test('F7: the OCR API key field exists, masked, with save and clear', () => {
  const src = read('src/screens/UploadScreen.tsx');
  assert.match(src, /OCR API key/);
  assert.match(src, /loadOcrApiKey\(\)/);
  assert.match(src, /saveOcrApiKey\(keyInput\)/);
  assert.match(src, /clearOcrApiKey\(\)/);
  assert.match(src, /secureTextEntry/);
  assert.match(src, /shared demo key/);
});

test('F7: the offline line carries the OCR exception — photo reading needs internet', () => {
  const src = read('src/screens/UploadScreen.tsx');
  assert.match(src, /Works offline — photo reading needs internet/);
});
