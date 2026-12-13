// Cloud OCR (OCR.space) — photo reading for the Upload screen.
//
// One plain `fetch` POST, no native module, no new dependency, so it
// works in Expo Go today. The photo leaves the phone and is sent to
// OCR.space servers; photo reading needs internet. Every failure maps
// to a plain user-facing message — nothing throws into the UI.
//
// API facts verified from https://ocr.space/ocrapi (2026-12-12):
// POST https://api.ocr.space/parse/image, `apikey` in the header,
// `file` multipart upload, `isTable=true` (line-by-line text, for
// tables), `OCREngine=2` (default). Free plan: 25,000 requests/month,
// 1 MB file limit, 500 requests/day per IP. Response:
// `{ ParsedResults: [{ FileParseExitCode, ParsedText, ErrorMessage,
// ErrorDetails }], OCRExitCode, IsErroredOnProcessing, ErrorMessage,
// ErrorDetails }` — FileParseExitCode 1 = success, -10 parse error,
// -20 timeout, -30 validation error, -99 unknown error.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { MS_PER_MINUTE } from './constants';
import { withTimeout } from './withTimeout';
import { fileNameFromUri } from './attachment';

export const OCR_API_URL = 'https://api.ocr.space/parse/image';
/** Public shared demo key — rate-limited, try-it-once fallback only. */
export const OCR_DEMO_API_KEY = 'helloworld';
export const OCR_API_KEY_STORAGE_KEY = '@schedule-alarm/ocr-api-key/v1';
/** OCR.space can be slow on the free tier; 60 s bounds the wait. */
export const OCR_REQUEST_TIMEOUT_MS = 60 * MS_PER_MINUTE;

export type OcrFailureKind =
  | 'network'
  | 'rate-limited'
  | 'too-large'
  | 'bad-key'
  | 'empty'
  | 'server'
  | 'timeout';

export type OcrResult =
  | { ok: true; text: string; usedDemoKey: boolean }
  | { ok: false; kind: OcrFailureKind; message: string; usedDemoKey: boolean };

/** Minimal fetch surface the client needs — the global fetch satisfies it. */
export type OcrFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: FormData },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

const defaultFetch: OcrFetch = (url, init) => fetch(url, init);

function failureMessage(kind: OcrFailureKind): string {
  switch (kind) {
    case 'network':
      return 'No internet connection right now — photo reading needs internet. Check your connection and try again, or paste the schedule as text.';
    case 'rate-limited':
      return 'Too many photo reads right now — the shared demo key is rate-limited. Add your own free OCR key below and try again.';
    case 'too-large':
      return 'The photo was refused — it may be over the 1 MB free limit. Try a smaller photo or a screenshot.';
    case 'bad-key':
      return 'The OCR key was rejected. Check the key below, or clear it to try the demo key.';
    case 'empty':
      return 'No text was found in the photo. Try a clearer photo, or paste the schedule as text.';
    case 'timeout':
      return 'Photo reading took too long — try again, or paste the schedule as text.';
    case 'server':
      return 'Photo reading failed — try again, or paste the schedule as text.';
  }
}

interface OcrSpaceResultEntry {
  FileParseExitCode?: number | string;
  ParsedText?: string | null;
  ErrorMessage?: string | null;
  ErrorDetails?: string | null;
}

interface OcrSpaceResponse {
  ParsedResults: OcrSpaceResultEntry[];
  OCRExitCode?: number | string;
  IsErroredOnProcessing?: boolean;
  ErrorMessage?: string | null;
  ErrorDetails?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function textField(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function codeField(value: unknown): number | string | undefined {
  return typeof value === 'number' || typeof value === 'string' ? value : undefined;
}

/** The wire is never trusted: only known fields, only known shapes. */
function parseResponseBody(value: unknown): OcrSpaceResponse | null {
  if (!isRecord(value)) return null;
  const results: OcrSpaceResultEntry[] = [];
  const rawResults = value['ParsedResults'];
  if (Array.isArray(rawResults)) {
    for (const entry of rawResults) {
      if (!isRecord(entry)) continue;
      results.push({
        FileParseExitCode: codeField(entry['FileParseExitCode']),
        ParsedText: textField(entry['ParsedText']),
        ErrorMessage: textField(entry['ErrorMessage']),
        ErrorDetails: textField(entry['ErrorDetails']),
      });
    }
  }
  return {
    ParsedResults: results,
    OCRExitCode: codeField(value['OCRExitCode']),
    IsErroredOnProcessing:
      typeof value['IsErroredOnProcessing'] === 'boolean' ? value['IsErroredOnProcessing'] : undefined,
    ErrorMessage: textField(value['ErrorMessage']),
    ErrorDetails: textField(value['ErrorDetails']),
  };
}

/**
 * Read the text out of a schedule photo via OCR.space.
 * `apiKey` null/blank means the shared demo key — the caller says so on
 * screen. Returns raw OCR text (or a typed failure), never throws.
 */
export async function readPhotoText(
  uri: string,
  apiKey: string | null,
  deps: { fetchImpl?: OcrFetch; timeoutMs?: number } = {},
): Promise<OcrResult> {
  const usedDemoKey = !apiKey || apiKey.trim() === '';
  const key = usedDemoKey ? OCR_DEMO_API_KEY : apiKey.trim();
  const fetchImpl = deps.fetchImpl ?? defaultFetch;
  const timeoutMs = deps.timeoutMs ?? OCR_REQUEST_TIMEOUT_MS;
  const fail = (kind: OcrFailureKind): OcrResult => ({
    ok: false,
    kind,
    message: failureMessage(kind),
    usedDemoKey,
  });

  const name = fileNameFromUri(uri);
  const type = name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  const form = new FormData();
  // React Native FormData takes the picked asset object; the cast is
  // the documented RN pattern (a Blob in the browser, an asset object
  // on device).
  form.append('file', { uri, name, type } as unknown as Blob);
  form.append('isTable', 'true');
  form.append('OCREngine', '2');

  let response: { ok: boolean; status: number; json: () => Promise<unknown> };
  try {
    response = await withTimeout(
      fetchImpl(OCR_API_URL, { method: 'POST', headers: { apikey: key }, body: form }),
      timeoutMs,
      'OCR.space photo read',
    );
  } catch (error) {
    // withTimeout rejects with 'Timed out after ${ms}ms: ${label}' —
    // that wording is pinned by withTimeout.test.ts, so the prefix
    // match is stable, not a guess at an arbitrary message.
    if (error instanceof Error && error.message.startsWith('Timed out after')) return fail('timeout');
    return fail('network');
  }

  if (!response.ok) {
    if (response.status === 429) return fail('rate-limited');
    if (response.status === 401 || response.status === 403) return fail('bad-key');
    return fail('server');
  }

  let body: OcrSpaceResponse | null;
  try {
    body = parseResponseBody(await response.json());
  } catch {
    return fail('server');
  }
  if (!body) return fail('server');

  // The most specific, most actionable failures win: a bad key and an
  // over-size file both hide inside generic error fields, so they are
  // checked before the blanket server failure.
  const combinedError = [
    body.ErrorMessage,
    body.ErrorDetails,
    ...body.ParsedResults.map((entry) => entry.ErrorMessage),
    ...body.ParsedResults.map((entry) => entry.ErrorDetails),
  ]
    .filter((message): message is string => typeof message === 'string' && message.length > 0)
    .join(' ');
  if (/api ?key/i.test(combinedError)) return fail('bad-key');
  if (/too large|file size|exceeds/i.test(combinedError)) return fail('too-large');
  for (const entry of body.ParsedResults) {
    if (entry.FileParseExitCode === -30 || entry.FileParseExitCode === '-30') return fail('too-large');
  }
  if (
    body.IsErroredOnProcessing ||
    body.OCRExitCode === '3' ||
    body.OCRExitCode === '4' ||
    body.OCRExitCode === 3 ||
    body.OCRExitCode === 4
  ) {
    return fail('server');
  }
  for (const entry of body.ParsedResults) {
    const code = entry.FileParseExitCode;
    if (code !== undefined && code !== 1 && code !== '1') return fail('server');
  }

  const text = body.ParsedResults.map((entry) => entry.ParsedText ?? '').join('\n').trim();
  if (!text) return fail('empty');
  return { ok: true, text, usedDemoKey };
}

// --- API key storage (T2) ---

/** Saved key, trimmed — null when none is saved or the read fails. */
export async function loadOcrApiKey(): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(OCR_API_KEY_STORAGE_KEY);
    const key = raw?.trim() ?? '';
    return key === '' ? null : key;
  } catch {
    return null;
  }
}

/** Save a key (blank clears it). False only when the store itself fails. */
export async function saveOcrApiKey(key: string): Promise<boolean> {
  try {
    const value = key.trim();
    if (value === '') await AsyncStorage.removeItem(OCR_API_KEY_STORAGE_KEY);
    else await AsyncStorage.setItem(OCR_API_KEY_STORAGE_KEY, value);
    return true;
  } catch {
    return false;
  }
}

/** Remove the saved key (demo-key mode). False only when the store fails. */
export async function clearOcrApiKey(): Promise<boolean> {
  try {
    await AsyncStorage.removeItem(OCR_API_KEY_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
