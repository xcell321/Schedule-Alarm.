// T1 (Cloud OCR): the OCR.space client — plain fetch, no new dependency.
// Every failure mode maps to a plain user-facing message; nothing throws
// into the UI. fetch is injected so tests never touch the network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  OCR_API_KEY_STORAGE_KEY,
  OCR_API_URL,
  OCR_DEMO_API_KEY,
  clearOcrApiKey,
  loadOcrApiKey,
  readPhotoText,
  saveOcrApiKey,
} from '../ocrSpace';
import type { OcrFetch } from '../ocrSpace';

interface CapturedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: FormData;
}

function fakeFetch(
  ok: boolean,
  status: number,
  body: unknown,
  onCall?: (call: CapturedCall) => void,
): OcrFetch {
  return async (url, init) => {
    onCall?.({ url, method: init.method, headers: init.headers, body: init.body });
    return { ok, status, json: async () => body };
  };
}

const SUCCESS_BODY = {
  ParsedResults: [
    {
      FileParseExitCode: 1,
      ParsedText: 'IS 3 Gender & Society 3 TTh 5:30-7:00 PM',
      ErrorMessage: null,
      ErrorDetails: null,
    },
  ],
  OCRExitCode: '1',
  IsErroredOnProcessing: false,
  ErrorMessage: null,
  ErrorDetails: null,
};

test('readPhotoText posts the photo with isTable and Engine 2 and returns the text', async () => {
  let captured: CapturedCall | undefined;
  const result = await readPhotoText('file:///photo.jpg', 'my-key', {
    fetchImpl: fakeFetch(true, 200, SUCCESS_BODY, (call) => {
      captured = call;
    }),
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.match(result.text, /IS 3/);
    assert.equal(result.usedDemoKey, false);
  }
  assert.ok(captured);
  assert.equal(captured.url, OCR_API_URL);
  assert.equal(captured.method, 'POST');
  assert.equal(captured.headers.apikey, 'my-key');
  assert.equal(captured.body.get('isTable'), 'true');
  assert.equal(captured.body.get('OCREngine'), '2');
  assert.ok(captured.body.has('file'), 'the photo is sent as the file field');
});

test('no saved key uses the helloworld demo key and says so', async () => {
  let captured: CapturedCall | undefined;
  const result = await readPhotoText('file:///photo.jpg', null, {
    fetchImpl: fakeFetch(true, 200, SUCCESS_BODY, (call) => {
      captured = call;
    }),
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.usedDemoKey, true);
  assert.equal(captured?.headers.apikey, OCR_DEMO_API_KEY);
});

test('HTTP 429 maps to rate-limited and tells the user to add their own key', async () => {
  const result = await readPhotoText('file:///photo.jpg', null, {
    fetchImpl: fakeFetch(false, 429, {}),
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.kind, 'rate-limited');
    assert.match(result.message, /own free.*key/i);
  }
});

test('a rejected fetch maps to network', async () => {
  const result = await readPhotoText('file:///photo.jpg', 'my-key', {
    fetchImpl: async () => {
      throw new Error('Network request failed');
    },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.kind, 'network');
    assert.match(result.message, /internet/i);
  }
});

test('empty ParsedText maps to empty', async () => {
  const result = await readPhotoText('file:///photo.jpg', 'my-key', {
    fetchImpl: fakeFetch(true, 200, {
      ...SUCCESS_BODY,
      ParsedResults: [{ FileParseExitCode: 1, ParsedText: '   ', ErrorMessage: null, ErrorDetails: null }],
    }),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.kind, 'empty');
});

test('HTTP 403 maps to bad-key', async () => {
  const result = await readPhotoText('file:///photo.jpg', 'bad-key', {
    fetchImpl: fakeFetch(false, 403, {}),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.kind, 'bad-key');
});

test('IsErroredOnProcessing maps to server', async () => {
  const result = await readPhotoText('file:///photo.jpg', 'my-key', {
    fetchImpl: fakeFetch(true, 200, {
      ParsedResults: [],
      OCRExitCode: '4',
      IsErroredOnProcessing: true,
      ErrorMessage: 'Unable to process the image',
      ErrorDetails: null,
    }),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.kind, 'server');
});

test('FileParseExitCode -30 maps to too-large and names the 1 MB limit', async () => {
  const result = await readPhotoText('file:///photo.jpg', 'my-key', {
    fetchImpl: fakeFetch(true, 200, {
      ParsedResults: [
        {
          FileParseExitCode: -30,
          ParsedText: null,
          ErrorMessage: 'File size is too large',
          ErrorDetails: null,
        },
      ],
      OCRExitCode: '3',
      IsErroredOnProcessing: true,
      ErrorMessage: null,
      ErrorDetails: null,
    }),
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.kind, 'too-large');
    assert.match(result.message, /1 MB/);
  }
});

test('a never-settling fetch times out instead of hanging', async () => {
  const result = await readPhotoText('file:///photo.jpg', 'my-key', {
    fetchImpl: () => new Promise(() => {}),
    timeoutMs: 50,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.kind, 'timeout');
});

// --- T2: API key storage — same in-memory patch pattern as storage.test.ts ---

function patchStore(t: { after: (fn: () => void) => void }) {
  const store = new Map<string, string>();
  const origGetItem = AsyncStorage.getItem;
  const origSetItem = AsyncStorage.setItem;
  const origRemoveItem = AsyncStorage.removeItem;
  AsyncStorage.getItem = async (key: string) => store.get(key) ?? null;
  AsyncStorage.setItem = async (key: string, value: string) => {
    store.set(key, value);
  };
  AsyncStorage.removeItem = async (key: string) => {
    store.delete(key);
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
    AsyncStorage.setItem = origSetItem;
    AsyncStorage.removeItem = origRemoveItem;
  });
  return store;
}

test('API key save/load/clear round trip, trimmed', async (t) => {
  const store = patchStore(t);
  assert.equal(await loadOcrApiKey(), null);
  assert.equal(await saveOcrApiKey('  my-key-123  '), true);
  assert.equal(store.get(OCR_API_KEY_STORAGE_KEY), 'my-key-123');
  assert.equal(await loadOcrApiKey(), 'my-key-123');
  assert.equal(await clearOcrApiKey(), true);
  assert.equal(store.has(OCR_API_KEY_STORAGE_KEY), false);
  assert.equal(await loadOcrApiKey(), null);
});

test('API key load returns null when the store throws', async (t) => {
  const origGetItem = AsyncStorage.getItem;
  AsyncStorage.getItem = async () => {
    throw new Error('read failed');
  };
  t.after(() => {
    AsyncStorage.getItem = origGetItem;
  });
  assert.equal(await loadOcrApiKey(), null);
});

test('API key save returns false when the store throws', async (t) => {
  const origSetItem = AsyncStorage.setItem;
  AsyncStorage.setItem = async () => {
    throw new Error('write failed');
  };
  t.after(() => {
    AsyncStorage.setItem = origSetItem;
  });
  assert.equal(await saveOcrApiKey('my-key'), false);
});
