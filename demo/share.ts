// Share links: every setting that makes the picture, in one URL parameter.
// Only what differs from the defaults goes in, as JSON, compressed
// (deflate) and in URL-safe base64, so a link stays a few hundred
// characters. The scene, its level of detail and the camera have their own
// readable parameters beside it.

/** The `look` parameter's version: a link made by an older page still opens. */
const VERSION = 1;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** What of `value` differs from `base`: objects key by key (deeper too), anything else whole; undefined if nothing. */
export function diff(value: unknown, base: unknown): Json | undefined {
  if (isObject(value) && isObject(base)) {
    const out: Record<string, Json> = {};
    for (const k of Object.keys(value)) {
      const d = diff(value[k], base[k]);
      if (d !== undefined) out[k] = d;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return JSON.stringify(value) === JSON.stringify(base) ? undefined : (JSON.parse(JSON.stringify(value ?? null)) as Json);
}

/** `base` with `d` (from diff) laid over it: a new value, `base` untouched. */
export function merge<T>(base: T, d: unknown): T {
  if (d === undefined) return structuredClone(base);
  if (isObject(base) && isObject(d)) {
    const out = structuredClone(base) as Record<string, unknown>;
    for (const k of Object.keys(d)) out[k] = merge(out[k], d[k]);
    return out as T;
  }
  return structuredClone(d) as T;
}

const toBase64Url = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromBase64Url = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/** Settings to a `look` parameter: 'z' and deflated JSON, or 'j' and plain JSON where the browser can't compress. */
export async function encodeLook(state: Record<string, Json | undefined>): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify({ v: VERSION, ...state }));
  if (typeof CompressionStream === 'undefined') return 'j' + toBase64Url(json);
  return 'z' + toBase64Url(await pipe(json, new CompressionStream('deflate-raw')));
}

// A sampled tip can make a look much larger than a web server accepts in
// the request URL. Keep those settings in the client-only URL fragment.
export async function writeLook(url: URL, state: Record<string, Json | undefined>) {
  const encoded = await encodeLook(state);
  url.searchParams.delete('look');
  if (url.hash.startsWith('#look=')) url.hash = '';
  if (encoded.length > 4096) url.hash = 'look=' + encoded;
  else url.searchParams.set('look', encoded);
}

export function readLook(url: URL) {
  return url.hash.startsWith('#look=') ? url.hash.slice(6) : url.searchParams.get('look');
}

/** A `look` parameter back to settings; null if it doesn't read. */
export async function decodeLook(param: string): Promise<Record<string, unknown> | null> {
  try {
    let bytes = fromBase64Url(param.slice(1));
    if (param[0] === 'z') bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
    else if (param[0] !== 'j') return null;
    const v = JSON.parse(new TextDecoder().decode(bytes));
    return isObject(v) && typeof v.v === 'number' && v.v <= VERSION ? v : null;
  } catch {
    return null;
  }
}

// Settings files: the same settings a link carries, as readable JSON to keep
// or pass on (the panel's Export and Import, see visual-panel.ts). Not the
// scene or the view: they load onto whatever scene is open.

/** Settings (shareState's) as a settings file's text. */
export function settingsJson(state: Record<string, unknown>): string {
  return JSON.stringify({ sploot: 'settings', v: VERSION, ...state }, null, 2) + '\n';
}

/** A settings file's text (settingsJson's) back to settings; null if it isn't one, or is from a newer page. */
export function readSettings(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text);
    return isObject(v) && v.sploot === 'settings' && typeof v.v === 'number' && v.v <= VERSION ? v : null;
  } catch {
    return null;
  }
}
