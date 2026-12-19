// Opening a scene of your own, in the demo and in monet: a file, a file's
// URL, or a link to a scene's page on SuperSplat, Polycam, Hugging Face or
// GitHub (see links.ts), turned into what to load and how it starts.
import type { Vec3 } from '../src';
import type { SceneInfo } from './scene-picker';
import { fileName, resolveLink } from './links';

// Level of detail, for streamed scenes (lod-meta.json): each level has
// half the splats of the one before. The viewer picks the finest with at most
// 1.5M splats unless told otherwise.
export const DEFAULT_MAX_SPLATS = 1.5e6;

/**
 * A streamed scene's level of detail to start on, from its levels' splat
 * counts (finest first): the finest with at most DEFAULT_MAX_SPLATS (and
 * `gpuMax`, what the GPU can draw), else the coarsest.
 */
export function defaultLevel(counts: number[], gpuMax = Infinity) {
  const i = counts.findIndex((n) => n <= Math.min(DEFAULT_MAX_SPLATS, gpuMax));
  return i >= 0 ? i : counts.length - 1;
}
/** A failed or cancelled metadata lookup must not poison future requests. */
export async function levelCounts(url: string, signal: AbortSignal): Promise<number[] | null> {
  if (!/lod-meta\.json(\?|#|$)/i.test(url)) return null;
  try {
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const { counts } = await res.json();
    return Array.isArray(counts) && counts.every(Number.isSafeInteger) ? counts : null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

// SuperSplat links (superspl.at/scene/<id>, /view?id=<id>, /s?id=<id>).
// The site's pages can't be read from here (no CORS), but its CDN can, and
// every scene is one of three files in its folder there: a streamed lod-meta.json, a
// single meta.json, or (uploaded before SOG) a scene.compressed.ply. They're tried in that order.
const SUPERSPLAT_CDN = 'https://d28zzqy0iyovbz.cloudfront.net';
export function superSplatId(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (!/(^|\.)superspl\.at$/i.test(u.hostname)) return null;
  const id = u.pathname.match(/\/scene\/([0-9a-z]+)/i)?.[1] ?? u.searchParams.get('id');
  return id && /^[0-9a-z]+$/i.test(id) ? id : null;
}
/**
 * A scene's files sit in a folder per upload (v1, then v2 once it's re-uploaded, ...),
 * and only the current one can be read. Nothing public says which that is, so
 * the first few are tried at once and the newest found wins.
 */
const SUPERSPLAT_VERSIONS = 8;
async function superSplatContent(id: string, signal: AbortSignal): Promise<{ url: string; base: string }> {
  const exists = (url: string) => fetch(url, { method: 'HEAD', signal }).then(r => r.ok, () => {
    signal.throwIfAborted();
    return false;
  });
  const found = await Promise.all(Array.from({ length: SUPERSPLAT_VERSIONS }, async (_, i) => {
    const base = `${SUPERSPLAT_CDN}/${id}/v${i + 1}/`;
    for (const file of ['lod-meta.json', 'meta.json', 'scene.compressed.ply']) if (await exists(base + file)) return { url: base + file, base };
    return null;
  }));
  const hit = found.filter((f) => f !== null).pop();
  if (!hit) throw new Error(`couldn't find SuperSplat scene ${id}'s files`);
  return hit;
}

/**
 * From the settings.json beside a SuperSplat scene's files: where its viewer
 * starts (see superSplatCamera) and the colour it shows behind the scene
 * ('#rrggbb'; a scene with no sky splats has only that for a sky).
 */
async function superSplatSettings(base: string, aspect: number, signal: AbortSignal): Promise<{ start: { camera: SceneInfo['camera']; fov: number } | null; background: string | null }> {
  try {
    const res = await fetch(`${base}settings.json`, { signal });
    if (!res.ok) return { start: null, background: null };
    const json = await res.json();
    return { start: superSplatCamera(json, aspect), background: superSplatBackground(json) };
  } catch {
    return { start: null, background: null };
  }
}

/** SuperSplat's background colour: three numbers 0-1 (sRGB, as its colour picker shows them). */
function superSplatBackground(json: any): string | null {
  const c = json?.background?.color;
  if (!Array.isArray(c) || c.length < 3 || !c.slice(0, 3).every(Number.isFinite)) return null;
  return '#' + c.slice(0, 3).map((v: number) => Math.round(Math.min(Math.max(v, 0), 1) * 255).toString(16).padStart(2, '0')).join('');
}

/**
 * Where SuperSplat's own viewer starts on a scene (its settings.json), as
 * our camera (target, distance, yaw, pitch) and vertical field of view. SuperSplat
 * shows the data turned 180° about z (x and y negated) with y up; we show it
 * with -y up, so its points map to ours by negating x and y. Its fov spans the
 * longer side of the view (horizontal on a landscape window).
 */
function superSplatCamera(json: any, aspect: number): { camera: SceneInfo['camera']; fov: number } | null {
  try {
    // Older scenes have one camera, not a list of them.
    const cam = json?.cameras?.[0]?.initial ?? json?.camera;
    const ok = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
    if (!cam || !ok(cam.position) || !ok(cam.target)) return null;
    const flip = (v: number[]): Vec3 => [-v[0], -v[1], v[2]];
    const eye = flip(cam.position), target = flip(cam.target);
    const d: Vec3 = [eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]];
    const distance = Math.hypot(...d);
    if (!(distance > 0)) return null;
    // The camera frame for up = -y (as OrbitControls builds it): x = -x̂, z = ẑ.
    const back = d.map((c) => c / distance);
    const pitch = Math.asin(Math.max(-1, Math.min(1, -back[1])));
    const yaw = Math.atan2(-back[0], back[2]);
    const f = ((Number.isFinite(cam.fov) ? cam.fov : 60) * Math.PI) / 180;
    const fov = aspect > 1 ? 2 * Math.atan(Math.tan(f / 2) / aspect) : f;
    return { camera: { target, distance, yaw, pitch }, fov };
  } catch {
    return null;
  }
}

/** What a scene of your own opens as (see openSource). */
export interface Source {
  /** What to load: a file's URL, or the file. */
  src: string | File;
  name: string;
  /** Which way is up, where its site says (`'-y'`: y down); null leaves it to you (the Y-down box). */
  up: 'y' | '-y' | null;
  /** Where its own viewer starts (SuperSplat's), and its vertical field of view (radians). */
  camera?: SceneInfo['camera'];
  fov?: number;
  /** The colour its own viewer shows behind it (SuperSplat's): its sky where it has no sky splats. */
  background: string | null;
}

/** What to call `src` while it's being found (a SuperSplat scene's files take a moment). */
export function sourceName(src: string | File) {
  if (typeof src !== 'string') return src.name;
  const id = superSplatId(src);
  return id ? `SuperSplat ${id}` : fileName(src);
}

/**
 * What `src` opens: a file as it is; a SuperSplat link, its scene's file
 * (y down), where SuperSplat's viewer starts on it and the colour behind
 * it (`aspect`: the picture's width over its height, for the field of
 * view); a link to a scene's page on Polycam, Hugging Face or GitHub, its
 * file; any other URL as it is. Throws if it can't be found.
 */
export async function openSource(src: string | File, aspect: number, signal: AbortSignal): Promise<Source> {
  if (typeof src !== 'string') return { src, name: src.name, up: null, background: null };
  const ssId = superSplatId(src);
  if (ssId) {
    const found = await superSplatContent(ssId, signal);
    const { start, background } = await superSplatSettings(found.base, aspect, signal);
    return { src: found.url, name: `SuperSplat ${ssId}`, up: '-y', camera: start?.camera, fov: start?.fov, background };
  }
  const link = await resolveLink(src, signal);
  if (link) return { src: link.url, name: link.name, up: link.up ?? null, background: null };
  return { src, name: fileName(src), up: null, background: null };
}
