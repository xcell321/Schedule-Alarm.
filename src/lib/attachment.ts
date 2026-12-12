/** Display name for an attached file URI (S38). The UI shows the file's
 * name, never its raw `file://…` URI — a path is PII-adjacent clutter
 * on screen. Returns the last path segment, URL-decoded, or a plain
 * fallback when the URI carries no name (e.g. a bare `file:///`). */
export function fileNameFromUri(uri: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    decoded = uri;
  }
  const last = decoded
    // Drop the URI scheme first — `file:///` alone must not leave `file:` as the "name".
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
    .split('/')
    .filter(Boolean)
    .pop() ?? '';
  const name = last.split('?')[0].split('#')[0];
  return name || 'Attached file';
}
