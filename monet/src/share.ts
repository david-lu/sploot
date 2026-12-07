/**
 * Share links for monet: the scene, where she stands and which way she
 * looks (the sploot demo's `cam`), first or third person, and every
 * setting: the picture's (the Style panel's, as the demo's links carry
 * them) and hers and the physics' (each part below), in the same `look`
 * parameter, under `monet`. Only what differs from the defaults goes in.
 */
import { diff, merge } from '../../demo/share';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The opened link's monet part (empty without one). */
let fromLink: Record<string, unknown> = {};
/** Each part a link carries: its defaults, and how it is now. */
const parts = new Map<string, { base: unknown; get: () => unknown }>();

/** The opened link's settings (decodeLook's), before anything's built from them. */
export function openLink(st: Record<string, unknown> | null) {
  fromLink = isObject(st?.monet) ? st.monet : {};
}

/**
 * A part of the settings a link carries, `key`: `base` its defaults and
 * `get` how it is now (read when a link is made). Returns the opened link's
 * value of it (what it changed laid over `base`), or undefined if it has
 * none: then it starts as saved, or as it is.
 */
export function linked<T>(key: string, base: T, get: () => unknown): T | undefined {
  parts.set(key, { base: structuredClone(base), get });
  return key in fromLink ? merge(base, fromLink[key]) : undefined;
}

/** monet's part of a link: each part's changes from its defaults. */
export function shareState() {
  const out: Record<string, Exclude<ReturnType<typeof diff>, undefined>> = {};
  for (const [key, { base, get }] of parts) {
    const d = diff(get(), base);
    if (d !== undefined) out[key] = d;
  }
  return out;
}
