import {
  SplootViewer,
  defaultCleanup,
  type FloaterMethod,
  type Vec3,
} from '../src';
import { scrubNumber, type ScrubNumber } from './scrub-number';
import { scenePicker, type SceneInfo } from './scene-picker';
import { applyViewParam, buildCameraUI, viewParam } from './camera-ui';
import { decodeLook, encodeLook } from './share';
import { USER, presetLook, type Look } from './presets';
import { closePopup, helpButton, togglePopup, withHelpButton } from './popup';
import { fileName, resolveLink, type Link } from './links';
import { buildVisualPanel, dockPanel, el, frameRate, isSkyFile, openSections, rememberOpen, startPreset } from './visual-panel';

const stage = document.getElementById('stage')!;
const statusEl = document.getElementById('status')!;
const controlsEl = document.getElementById('controls')!;
const params = new URLSearchParams(location.search);

const start = startPreset(params.get('preset'));

const viewer = new SplootViewer({
  container: stage,
  brush: start.brush,
  mode: params.get('mode') === 'splat' ? 'splat' : 'sploot',
});
(window as unknown as { viewer: SplootViewer }).viewer = viewer;

function status(s: string) {
  statusScene = null;
  statusEl.textContent = s;
}

// How many strokes the frame draws of all the loaded scene's splats (once
// counted), kept up to date. (The scene's name is in the picker above.)
let statusScene: string | null = null;
viewer.countStrokes = true;
function sceneStatus(name: string) {
  status('');
  statusScene = name;
  showSceneStatus();
}
const statusText = document.createElement('span');
const statusHelp = helpButton('the count', () => viewer.mode === 'splat'
  ? 'Splats drawn this frame, of all the scene\'s splats.\n\nA Gaussian splat is one soft, coloured blob; a scene is made of hundreds of thousands of them. The rest are off screen or too faint to draw.'
  : 'Sploots drawn this frame, of all the scene\'s splats.\n\nA sploot is a Gaussian splat drawn as a brush stroke: the splat gives the stroke its place, size, angle and colour, and the brush gives its shape and texture.\n\nThe rest are off screen, faded out, thinned, hidden by a rule or merged away.');
function showSceneStatus() {
  if (statusScene === null) return;
  const total = viewer.splatCount;
  const drawn = viewer.strokesDrawn;
  const kind = viewer.mode === 'splat' ? 'splats' : 'sploots';
  statusText.textContent = drawn === null
    ? `${total.toLocaleString()} splats`
    : `${Math.min(drawn, total).toLocaleString()} / ${total.toLocaleString()} ${kind} `;
  if (statusText.parentNode !== statusEl) statusEl.replaceChildren(statusText);
  if (drawn === null) statusHelp.remove(); else if (!statusHelp.isConnected) statusEl.append(statusHelp);
}
setInterval(showSceneStatus, 250);

/** Frame rate, top right (see frameRate). */
const fps = frameRate(viewer, stage);

/** The loading card over the scene: a label and a bar (`frac` null for one that just runs), or hidden. */
const loading = (() => {
  const label = el('div', { className: 'loading-label' });
  const detail = el('div', { className: 'loading-detail' });
  const fill = el('div', { className: 'loading-fill' });
  const bar = el('div', { className: 'loading-bar', role: 'progressbar', ariaLabel: 'Loading' }, fill);
  const card = el('div', { id: 'loading', hidden: true, ariaLive: 'polite' }, label, bar, detail);
  stage.append(card);
  card.onclick = () => { if (card.classList.contains('error')) card.hidden = true; };
  return {
    show(text: string, frac: number | null = null, more = '') {
      card.hidden = false;
      card.classList.remove('error');
      card.title = '';
      label.textContent = text;
      detail.textContent = more;
      bar.classList.toggle('busy', frac === null);
      fill.style.width = frac === null ? '' : `${Math.round(Math.min(frac, 1) * 100)}%`;
      if (frac === null) bar.removeAttribute('aria-valuenow');
      else bar.ariaValueNow = String(Math.round(frac * 100));
    },
    error(text: string) {
      this.show(text);
      card.classList.add('error');
      card.title = 'Click to dismiss';
      bar.classList.remove('busy');
    },
    hide() { card.hidden = true; },
  };
})();

// Public captures, all Y-down. Each has a thumbnail painted by sploot, shipped
// with the demo (public/thumbs/: rendered at its start view, in Gaussian
// sploot, in the look it opens in, 384×240).
const painted = (id: string) => `thumbs/${id}.webp`;
const scenes: SceneInfo[] = [
  // "Utrecht Canal" by eggman, on SuperSplat (superspl.at/scene/dda0fc0c), made with Spirula
  // Studio. Streamed SOG, in 3 levels of detail (0.75M-3M splats); 1.5M by default. It
  // starts on the canal's wharf, looking along it, in its own look: Impressionist with
  // charcoal tips, warmed and lifted, a warm haze far off, gaps filled, grainy paper.
  // The default scene.
  {
    id: 'utrecht',
    title: 'Utrecht canal',
    credit: 'eggman · SuperSplat',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/dda0fc0c/v1/lod-meta.json',
    thumb: painted('utrecht'),
    camera: { target: [5.2354, -2.3483, -3.1951], distance: 1.48, yaw: 1.8019, pitch: -0.0171 },
    fov: 61,
    look: 'z3VQ9j9swDP0vrytrxI5zOXhst04FOhYZFJuxhciSoY_cuYb_e0E7uOCuLdC0202SyPeIR4rkhAuqnDB4DhxRQfdyDdpZHSIIR59Ch2pC6NTAqBAGo2JkD4JPhgOq7wdC7LS12raoNlmxI0Q9COlJN7ET2-OOYNi28sqzzY5wZNuIp9wTgv7BX_QStdoQamecf3ln2wdCUP1g-LM4FtOe4AZV6zhKvLIUoTrERc8m2-UkiagQnTz3hMjPMXnRX3fK104ZzDOBTyeuo-QwIY5Lfl3ibyomr6J2VpJUtpWoE3oVFkWTYBah4QYUUQSj2y5aDouKvJgJnpvwR8prwkwY2Rj3dAeh9cz2Dnw9qnvgR5P4DnivWrZR_TVjnun_6_6Lindc8o_SVW_arNj-U-UPhIszqefodS00tupouEEVfeJr_VHlj1lBOPO4Dsnggn6JeJtAGXgbUdlkjPzpDZb_DjatI44KH06nplANCKp3SXybLN-W83yYCca5s4CV1f01jwmnIaB6IMTk1_C9u0i-2aZc759G2VK1_BJWy9fnZdGse2aBFoQ6-SvvkdaSbd8O9LKm_KuySXfZZu3GkzZGzlaJpFKm_ajqc-tdktU2ofVKL4H2hTDDeRTrWYt3qUDymOef',
  },
  // "[SeoulForest] Ginkgo Tree" by Hyungbok Lee, on SuperSplat (superspl.at/scene/3c4333c9).
  // Streamed SOG, in 4 levels of detail (0.6M-5M splats); 1.25M by default.
  // It starts on the path between the trees.
  {
    id: 'ginkgo',
    title: 'Ginkgo tree',
    credit: 'Hyungbok Lee · SuperSplat',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/3c4333c9/v1/lod-meta.json',
    thumb: painted('ginkgo'),
    camera: { target: [5.6717, -2.2739, -7.9189], distance: 8.1215, yaw: 0.224, pitch: -0.01552 },
  },
  // "Calico Tanks Trail, Red Rock Canyon, Las Vegas NV" on SuperSplat (superspl.at/scene/19312f07),
  // captured with an XGRIDS PortalCam. Streamed SOG, in 7 levels of detail (0.3M-19M splats);
  // 1.2M by default. It starts up the trail, among the boulders.
  {
    id: 'calico',
    title: 'Calico Tanks, Red Rock Canyon',
    credit: 'SuperSplat',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/19312f07/v1/lod-meta.json',
    thumb: painted('calico'),
    camera: { target: [39.386, -0.797, 0.554], distance: 9, yaw: 1.5359, pitch: -0.0243 },
    fov: 60,
  },
  // "Ko Yao Yai beach" by truefields, on SuperSplat (superspl.at/scene/106d9869): shot
  // handheld at sunrise. Streamed SOG (v3), in 5 levels of detail (0.6M-10M splats);
  // 1.2M by default. The camera is where SuperSplat's own viewer starts (its 76°
  // across, about 55° high on a landscape window).
  {
    id: 'beach',
    title: 'Ko Yao Yai beach',
    credit: 'truefields · SuperSplat',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/106d9869/v1/lod-meta.json',
    thumb: painted('beach'),
    camera: { target: [-2.552, -2.8171, -5.4628], distance: 4.8711, yaw: 2.7523, pitch: 0.0185 },
    fov: 55,
  },
  // "Jerash (Jordan)" by nagao-t, on SuperSplat (superspl.at/scene/8e2a4194): the Roman
  // city's Forum and colonnaded street, from 1576 Osmo 360 fisheye photos. Streamed SOG,
  // in 5 levels of detail (0.6M-10M splats); 1.25M by default. The camera is where
  // SuperSplat's own viewer starts (its 93° across, about 70° high on a landscape window).
  {
    id: 'jerash',
    title: 'Jerash, Jordan',
    credit: 'nagao-t · SuperSplat',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/8e2a4194/v1/lod-meta.json',
    thumb: painted('jerash'),
    camera: { target: [-41.3916, -4.5502, -65.8402], distance: 3.4641, yaw: 0.2083, pitch: -0.3517 },
    fov: 70,
  },
  // "Cyborg girl" by splatmania, on SuperSplat (superspl.at/scene/570a4ade): a figure made
  // with Spirula Studio, about 0.27 units tall. One SOG file (meta.json), 200k splats. The
  // camera is where SuperSplat's own viewer starts, full length from the front.
  {
    id: 'cyborg',
    title: 'Cyborg girl',
    credit: 'splatmania · SuperSplat',
    size: '4.8 MB',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/570a4ade/v1/meta.json',
    thumb: painted('cyborg'),
    camera: { target: [-0.01391, -0.17542, 0.11347], distance: 0.35267, yaw: -0.05031, pitch: 0.16281 },
    fov: 45,
  },
  // "Van Gogh Sunflowers Display" by eggman, on SuperSplat (superspl.at/scene/c50ffa62), CC BY
  // 4.0: at The Grounds, Sydney, April 2026, made with Spirula Studio. Streamed SOG, in 3
  // levels of detail (0.75M-3M splats); 1.5M by default. The camera is where SuperSplat's
  // own viewer starts (its 85° across, about 63° high on a landscape window).
  {
    id: 'sunflowers',
    title: 'Van Gogh sunflowers',
    credit: 'eggman · SuperSplat',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/c50ffa62/v1/lod-meta.json',
    thumb: painted('sunflowers'),
    camera: { target: [2.2807, -2.4627, -5.4674], distance: 1.4802, yaw: -1.9844, pitch: 0.075 },
    fov: 63,
  },
];

const picker = scenePicker({
  scenes,
  onScene: (id) => showScene(id),
  onOpen: (src) => openOwn(src),
});
document.getElementById('scene-slot')!.replaceWith(picker.el);
const flip = picker.flip;

let loadAbort: AbortController | null = null;
/** The scene's name, for saved pictures. */
let sceneName = 'sploot';
/** Where the open scene came from, for share links: a sample's id or a URL (null: a file of yours, which a link can't carry). */
let sceneSrc: { scene: string } | { url: string } | null = null;
/** The colour the scene's own viewer shows behind it (SuperSplat's settings), its sky where it has no sky splats. */
let sceneBackground: string | null = null;
/** The open scene's level of detail (streamed scenes), for share links. */
let sceneLod: number | null = null;
let camParam = params.get('cam');
// The current scene's starting view, for Reset view.
let home: { camera?: Parameters<SplootViewer['controls']['set']>[0]; fov: number } = { fov: viewer.controls.fov };
function resetView() {
  viewer.controls.set({ fov: home.fov, roll: 0 });
  if (home.camera) viewer.controls.set(home.camera);
  else viewer.fit();
}

async function load(
  src: string | File,
  camera?: Parameters<SplootViewer['controls']['set']>[0],
  label?: string,
  more: { lod?: number; fit?: boolean } = {},
) {
  const name = label ?? (typeof src === 'string' ? src.split('/').pop() : src.name);
  const up: Vec3 = flip.checked ? [0, -1, 0] : [0, 1, 0];
  sceneLod = more.lod ?? null;
  loadAbort?.abort();
  const abort = (loadAbort = new AbortController());
  status('');
  loading.show(`Loading ${name}…`);
  try {
    await viewer.load(src, {
      up,
      cleanup: cleanupOpts(),
      simplify: simplifyOpts(),
      signal: abort.signal,
      ...more,
      onProgress: (l, t) => {
        if (t && l >= t) loading.show(`Preparing ${name}…`);
        else if (t) loading.show(`Loading ${name}…`, l / t, `${Math.round((l / t) * 100)}% · ${(l / 1e6).toFixed(1)} of ${(t / 1e6).toFixed(1)} MB`);
        else loading.show(`Loading ${name}…`, null, `${(l / 1e6).toFixed(1)} MB`);
      },
    });
    home = { camera, fov: viewer.controls.fov };
    sceneName = name ?? 'sploot';
    if (camera) viewer.controls.set({ ...camera, roll: 0 });
    else viewer.controls.set({ roll: 0 });
    // Move speed to suit the scene, from its start view (not for another level of
    // detail): the target out on the scene first, if it's just in front of the eye.
    if (more.fit !== false) {
      viewer.targetScene();
      viewer.controls.speed = viewer.suggestedSpeed();
    }
    // A view from a link (?cam=), for the first scene only.
    if (camParam && applyViewParam(viewer, camParam)) camParam = null;
    loading.hide();
    sceneStatus(name ?? 'sploot');
    showStats();
    // The sky goes with the scene: the one it had last time, or its own.
    panel.applySceneSky(picker.current() ?? (typeof src === 'string' ? src : `file:${src.name}`), sceneBackground);
    // A picture of a sample scene for the scene list, once it has settled.
    const id = picker.current();
    if (id && typeof src === 'string') {
      setTimeout(async () => {
        if (abort.signal.aborted || picker.current() !== id) return;
        picker.saveThumb(id, await viewer.snapshot('image/jpeg'));
      }, 1500);
    }
  } catch (e) {
    if (abort.signal.aborted) return;
    status(String((e as Error).message ?? e));
    loading.error(`Couldn't load ${name}: ${(e as Error).message ?? e}`);
  }
}

let cleanupOn = true;
let bleed = 0.5;
let floaters: 'keep' | 'background' | 'remove' = 'remove';
// How floaters are found, and each method's own strictness.
let floaterMethod: FloaterMethod = defaultCleanup.floaterMethod;
const floaterKnobs = {
  floaterSize: defaultCleanup.floaterSize,
  floaterSupport: defaultCleanup.floaterSupport,
  floaterStd: defaultCleanup.floaterStd,
  floaterRadius: defaultCleanup.floaterRadius,
  floaterDensity: defaultCleanup.floaterDensity,
};
const cleanupOpts = () => (cleanupOn ? { bleed, floaters, floaterMethod, ...floaterKnobs } : false);
// Merge splats and Smooth colour are each on or off by a checkbox; their
// amounts are kept while off (?simplify= and ?smooth= turn them on).
let simplifyAmount = Number(params.get('simplify') ?? 0);
let mergeOn = simplifyAmount > 0;
if (!mergeOn) simplifyAmount = 0.5;
let colorTolerance = 0.15;
let smoothTolerance = 0.15;
let smoothColor = Number(params.get('smooth') ?? 0);
let smoothOn = smoothColor > 0;
if (!smoothOn) smoothColor = 0.5;
const simplifyOpts = () => ({ amount: mergeOn ? simplifyAmount : 0, colorTolerance, smoothColor: smoothOn ? smoothColor : 0, smoothTolerance });

// What cleanup and simplify did, in the collapsible Stats section.
let statsEl: HTMLElement | null = null;
/** After the scene's splats change: the panel (see refresh), and the Stats. */
function showStats() {
  panel.refresh();
  drawStats();
}
function drawStats() {
  if (!statsEl) return;
  const n = (x: number) => x.toLocaleString();
  const rows: [string, string][] = [];
  const s = viewer.cleanupStats;
  const m = viewer.simplifyStats;
  if (s) {
    const floatersDropped = floaters === 'remove' ? s.floaters : 0;
    rows.push(
      ['Loaded', n(s.input)],
      ['Faint, dropped', n(s.removed - floatersDropped)],
      ['Floaters', `${n(s.floaters)} ${floaters === 'remove' ? 'dropped' : floaters === 'keep' ? 'kept' : 'behind'}`],
      ['Sky bleed', `${n(s.bleed)} behind`],
      ['Background', `${n(s.background)} behind`],
      ['Cleanup time', `${s.ms} ms`],
    );
  } else {
    rows.push(['Cleanup', 'off']);
  }
  if (m) rows.push(['Merged', `${n(m.input)} → ${n(m.output)}`], ['Simplify time', `${m.ms} ms`]);
  rows.push(['Drawn', n(viewer.splatCount)]);
  statsEl.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
}

async function resimplify() {
  await viewer.setSimplify(simplifyOpts());
  showStats();
}

async function recleanup() {
  await viewer.setCleanup(cleanupOpts());
  showStats();
}

// Level of detail, for streamed scenes (lod-meta.json): each level has
// half the splats of the one before. The viewer picks the finest with at most
// 1.5M splats unless told otherwise.
const DEFAULT_MAX_SPLATS = 1.5e6;
const lodCounts = new Map<string, Promise<number[] | null>>();
let lodParam = params.has('lod') ? Number(params.get('lod')) : null;

function levelCounts(url: string) {
  if (!/lod-meta\.json(\?|#|$)/i.test(url)) return Promise.resolve(null);
  let p = lodCounts.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => r.json())
      .then((j: { counts?: number[] }) => j.counts ?? null)
      .catch(() => null);
    lodCounts.set(url, p);
  }
  return p;
}

// SuperSplat links (superspl.at/scene/<id>, /view?id=<id>, /s?id=<id>).
// The site's pages can't be read from here (no CORS), but its CDN can, and
// every scene is one of three files in its folder there: a streamed lod-meta.json, a
// single meta.json, or (uploaded before SOG) a scene.compressed.ply. They're tried in that order.
const SUPERSPLAT_CDN = 'https://d28zzqy0iyovbz.cloudfront.net';
function superSplatId(url: string): string | null {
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
async function superSplatContent(id: string): Promise<{ url: string; base: string }> {
  const exists = (url: string) => fetch(url, { method: 'HEAD' }).then((r) => r.ok, () => false);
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
async function superSplatSettings(base: string): Promise<{ start: { camera: SceneInfo['camera']; fov: number } | null; background: string | null }> {
  try {
    const res = await fetch(`${base}settings.json`);
    if (!res.ok) return { start: null, background: null };
    const json = await res.json();
    return { start: superSplatCamera(json), background: superSplatBackground(json) };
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
function superSplatCamera(json: any): { camera: SceneInfo['camera']; fov: number } | null {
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
    const canvas = viewer.canvas;
    const aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1);
    const f = ((Number.isFinite(cam.fov) ? cam.fov : 60) * Math.PI) / 180;
    const fov = aspect > 1 ? 2 * Math.atan(Math.tan(f / 2) / aspect) : f;
    return { camera: { target, distance, yaw, pitch }, fov };
  } catch {
    return null;
  }
}

/** A streamed scene's levels as chips (the finest with at most 1.5M splats by default), then load it. */
async function loadWithLevels(url: string, title: string, camera?: SceneInfo['camera'], isCurrent = () => true) {
  const counts = await levelCounts(url);
  if (!isCurrent()) return;  // switched away meanwhile
  if (!counts) {
    picker.setLevels(null, 0, () => {});
    load(url, camera, title);
    return;
  }
  const auto = Math.max(counts.findIndex((n) => n <= DEFAULT_MAX_SPLATS), 0);
  const lod = lodParam !== null && lodParam >= 0 && lodParam < counts.length ? lodParam : auto;
  lodParam = null;  // only for the first scene
  // Another level keeps the current view.
  picker.setLevels(counts.map((count, i) => ({ count, auto: i === auto })), lod,
    (i) => load(url, undefined, title, { lod: i, fit: false }));
  load(url, camera, title, { lod });
}

/** A file or URL of the user's own (or a link to a scene on SuperSplat, Polycam, Hugging Face or GitHub). */
async function openOwn(src: string | File) {
  sceneSrc = typeof src === 'string' ? { url: src } : null;
  sceneBackground = null;
  const ssId = typeof src === 'string' ? superSplatId(src) : null;
  if (ssId) {
    const name = `SuperSplat ${ssId}`;
    picker.own(name);
    picker.setLevels(null, 0, () => {});
    flip.checked = true;  // SuperSplat scenes are Y-down, like the samples
    status('');
    loading.show(`Finding SuperSplat scene ${ssId}…`);
    const token = ++ownToken;
    let url: string;
    let settings: ReturnType<typeof superSplatSettings>;
    try {
      const found = await superSplatContent(ssId);
      url = found.url;
      settings = superSplatSettings(found.base);
    } catch (e) {
      if (token !== ownToken) return;
      status(`Couldn't open ${src}: ${(e as Error).message}`);
      loading.error(`Couldn't open ${src}: ${(e as Error).message}`);
      return;
    }
    const { start, background } = await settings;
    if (token !== ownToken) return;
    if (start) viewer.controls.fov = start.fov;
    sceneBackground = background;
    await loadWithLevels(url, name, start?.camera, () => token === ownToken);
    return;
  }
  const token = ++ownToken;
  // A site that says which way is up sets it for its scene only.
  if (flipBySite) flip.checked = true;
  flipBySite = false;
  if (typeof src === 'string') {
    // A link to a scene's page on Polycam, Hugging Face or GitHub: its file.
    let link: Link | null;
    try {
      link = await resolveLink(src);
    } catch (e) {
      picker.own(fileName(src));
      status(`Couldn't open ${src}: ${(e as Error).message}`);
      loading.error(`Couldn't open ${src}: ${(e as Error).message}`);
      return;
    }
    if (token !== ownToken) return;
    if (link) {
      if (link.up) {
        flip.checked = link.up === '-y';
        flipBySite = true;
      }
      picker.own(link.name);
      picker.setLevels(null, 0, () => {});
      load(link.url, undefined, link.name);
      return;
    }
  }
  const name = typeof src === 'string' ? fileName(src) : src.name;
  picker.own(name);
  picker.setLevels(null, 0, () => {});
  load(src, undefined, name);
}
let ownToken = 0;
let flipBySite = false;  // the Y-down box was set by a site (Polycam), not by you

/** Show a sample scene, in the look it comes with (if it has one) unless `ownLook` (a link's look wins). */
async function showScene(id: string, ownLook = false) {
  const sc = scenes.find((x) => x.id === id) ?? scenes[0];
  sceneSrc = { scene: sc.id };
  if (sc.look && !ownLook) {
    const st = await decodeLook(sc.look);
    if (st) panel.applyShareState(st);
  }
  picker.select(sc.id);
  flip.checked = true;
  viewer.controls.fov = ((sc.fov ?? 50) * Math.PI) / 180;
  ownToken++;
  sceneBackground = null;
  await loadWithLevels(sc.url, sc.title, sc.camera, () => picker.current() === sc.id);
}

// ---------- Controls ----------

// A row with a ? button that shows what it does in a popup (the text, or
// what the function returns when it's opened).
function withHelp(row: HTMLElement, text: string | (() => string)): HTMLElement[] {
  return [withHelpButton(row, text)];
}

// The name (the logo, the word and its ?) opens what sploot is, in a popup,
// with the links to the source and the author's site at the bottom.
const GITHUB_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>';
function buildAbout() {
  const p = (...kids: (Node | string)[]) => el('p', {}, ...kids);
  const link = (href: string, ...kids: (Node | string)[]) => el('a', { href, target: '_blank', rel: 'noopener' }, ...kids);
  const github = link('https://github.com/david-lu/sploot');
  github.innerHTML = GITHUB_ICON;
  github.append('sploot on GitHub');
  const about = el('div', { className: 'about' },
    p('A ', el('b', { textContent: 'sploot' }), ' is a Gaussian splat painted as a brush stroke, with the splat\'s place, size, angle and colour. Millions of them make a 3D scene a painting, live as you move.'),
    p('Pick a scene at the top left or drop in a .ply, .splat, .spz or SOG file. A preset sets the look; the sections below change it.'),
    p('Drag to look, W A S D to move, Space to jump. The Camera menu at the bottom left has the rest.'),
    p(el('a', { href: 'monet/', textContent: 'monet' }), ' walks you through the paintings: a game built on sploot, with physics and a third-person camera.'),
    el('div', { className: 'about-links' }, github, link('https://david-lu.com', 'david-lu.com')));
  const button = document.getElementById('about') as HTMLButtonElement;
  button.onclick = () => togglePopup(button, el('div', { className: 'help-pop', role: 'dialog', ariaLabel: 'sploot' }, about), { width: 300 });
}

/**
 * The Cleanup & simplify section, the demo's own (monet has neither), into
 * `body`. Returns its part of a preset's look (see Look), to read and set.
 */
function buildCleanupUI(body: HTMLElement) {
  const clean = el('input', { type: 'checkbox', checked: true });
  clean.onchange = () => { cleanupOn = clean.checked; recleanup(); };
  const bleedIn = scrubNumber({ value: bleed, min: 0, max: 1, step: 0.05, live: false, label: 'Sky bleed', format: (v) => v.toFixed(2), onChange: (v) => { bleed = v; recleanup(); } });
  const floatSel = el('select');
  for (const f of ['remove', 'background', 'keep']) floatSel.append(el('option', { value: f, textContent: f === 'background' ? 'push behind' : f }));
  // Floater method, and a strictness row per method (only the chosen one's show).
  const methods: [FloaterMethod, string, string][] = [
    ['components', 'Free pieces', 'Pieces of the scene that float free of the main body (a coarse grid of where the scene is solid, each splat counting over the space it covers, split into connected pieces). Fast. Catches clumps, faint or solid, but not haze that touches the scene.'],
    ['local', 'Local density', 'See-through splats in a neighbourhood far less dense than the splats around them, like the local outlier factor. Density counts each splat by its size and opacity, so a few big splats are as dense as many small ones. Finds haze hanging over the ground, and leaves far, naturally sparse parts of the scene alone. Misses dense clumps.'],
    ['combined', 'Free pieces + local density', 'Both: free-floating clumps and haze that touches the scene. Takes a second or two longer to load.'],
    ['support', 'Solid support', 'Splats that add next to nothing to any solid part of the scene (splat-transform\'s filter-floaters): the opacity of every splat is summed into a fine voxel grid, and a splat that doesn\'t add to a solid voxel goes. Only catches very faint ones.'],
    ['statistical', 'Statistical outliers', 'Splats much farther from their 20 nearest neighbours than the scene\'s average (statistical outlier removal, as in Open3D). One threshold for the whole scene, so it also takes far, sparse parts.'],
    ['radius', 'Radius outliers', 'Splats with fewer than 8 others within a radius (radius outlier removal, as in Open3D). One radius for the whole scene, so it also takes far, sparse parts.'],
  ];
  const methodSel = el('select');
  for (const [m, label] of methods) methodSel.append(el('option', { value: m, textContent: label }));
  methodSel.value = floaterMethod;
  type Knob = keyof typeof floaterKnobs;
  const knobRows: [Knob, HTMLElement][] = [];
  const knobInputs: [Knob, ScrubNumber, number][] = [];
  // (scale: shown as value x scale, e.g. a share as a percentage.)
  const knob = (key: Knob, label: string, min: number, max: number, step: number, format: (v: number) => string, title: string, scale = 1) => {
    const scrub = scrubNumber({ value: floaterKnobs[key] * scale, min, max, step, reset: defaultCleanup[key] * scale, live: false, label, format, onChange: (v) => { floaterKnobs[key] = v / scale; recleanup(); } });
    knobInputs.push([key, scrub, scale]);
    const row = el('div', { className: 'row wide', title }, el('label', { textContent: label }), scrub.el);
    knobRows.push([key, row]);
    return row;
  };
  const knobs = [
    knob('floaterSize', 'Smallest piece', 0.001, 0.2, 0.001, (v) => `${+(v * 100).toFixed(1)}%`, 'Pieces lighter than this share of the biggest piece are floaters. Higher removes more'),
    knob('floaterDensity', 'Density below', 0.1, 30, 0.1, (v) => `${+v.toFixed(1)}%`, 'A see-through splat whose neighbourhood is less dense than this share of the density around it is a floater. Higher removes more', 100),
    knob('floaterSupport', 'Solid at', 0.02, 0.95, 0.01, (v) => v.toFixed(2), 'Opacity a voxel needs to count as solid. Higher removes more'),
    knob('floaterStd', 'Std devs', 0.5, 5, 0.1, (v) => v.toFixed(1), 'Standard deviations past the average neighbour distance that make a floater. Lower removes more'),
    knob('floaterRadius', 'Radius', 1, 10, 0.1, (v) => `${v.toFixed(1)}× spacing`, 'The search radius, in multiples of the scene\'s typical spacing between splats. Lower removes more'),
  ];
  const methodRow = el('div', { className: 'row wide' }, el('label', { textContent: 'Find by' }), methodSel);
  const methodHelp = withHelp(methodRow, () => methods.find(([m]) => m === floaterMethod)![2]);
  const syncFloaters = () => {
    const off = floaters === 'keep';
    methodRow.classList.toggle('inactive', off);
    if (off) closePopup();
    const shown: Knob[] = floaterMethod === 'combined' ? ['floaterSize', 'floaterDensity']
      : [({ components: 'floaterSize', local: 'floaterDensity', support: 'floaterSupport', statistical: 'floaterStd', radius: 'floaterRadius' } as const)[floaterMethod]];
    for (const [k, row] of knobRows) row.classList.toggle('inactive', off || !shown.includes(k));
  };
  methodSel.onchange = () => { floaterMethod = methodSel.value as FloaterMethod; syncFloaters(); recleanup(); };
  floatSel.onchange = () => { floaters = floatSel.value as typeof floaters; syncFloaters(); recleanup(); };
  syncFloaters();
  // Merge splats and Smooth colour: a checkbox each, with its amount and
  // colour tolerance (greyed while off).
  const mergeBox = el('input', { type: 'checkbox', checked: mergeOn });
  const smoothBox = el('input', { type: 'checkbox', checked: smoothOn });
  const simp = scrubNumber({ value: simplifyAmount, min: 0.05, max: 1, step: 0.05, live: false, label: 'Merge amount', format: (v) => v.toFixed(2), onChange: (v) => { simplifyAmount = v; if (mergeOn) resimplify(); } });
  const smooth = scrubNumber({ value: smoothColor, min: 0.05, max: 1, step: 0.05, live: false, label: 'Smooth amount', format: (v) => v.toFixed(2), onChange: (v) => { smoothColor = v; if (smoothOn) resimplify(); } });
  const tol = scrubNumber({ value: colorTolerance, min: 0.02, max: 0.6, step: 0.01, live: false, label: 'Merge colour tolerance', format: (v) => v.toFixed(2), onChange: (v) => { colorTolerance = v; if (mergeOn) resimplify(); } });
  const smoothTol = scrubNumber({ value: smoothTolerance, min: 0.02, max: 0.6, step: 0.01, live: false, label: 'Smooth colour tolerance', format: (v) => v.toFixed(2), onChange: (v) => { smoothTolerance = v; if (smoothOn) resimplify(); } });
  const simpRow = el('div', { className: 'row' }, el('label', { textContent: 'Amount' }), simp.el);
  const smoothRow = el('div', { className: 'row' }, el('label', { textContent: 'Amount' }), smooth.el);
  const tolRow = el('div', { className: 'row' }, el('label', { textContent: 'Colour tolerance' }), tol.el);
  const smoothTolRow = el('div', { className: 'row' }, el('label', { textContent: 'Colour tolerance' }), smoothTol.el);
  const simpState = () => {
    for (const r of [simpRow, tolRow]) r.classList.toggle('inactive', !mergeOn);
    for (const r of [smoothRow, smoothTolRow]) r.classList.toggle('inactive', !smoothOn);
  };
  mergeBox.onchange = () => { mergeOn = mergeBox.checked; simpState(); resimplify(); };
  smoothBox.onchange = () => { smoothOn = smoothBox.checked; simpState(); resimplify(); };
  simpState();
  body.append(
    el('div', { className: 'sub-head', textContent: 'Simplify' }),
    el('label', { className: 'check', title: 'Merge nearby splats of similar colour into fewer, bigger ones' }, mergeBox, 'Merge splats'),
    ...withHelp(simpRow,
      'Merges nearby splats of similar colour (and the same brush) into fewer, bigger ones, so the painting has fewer, bolder strokes. Higher merges across bigger areas.'),
    ...withHelp(tolRow,
      'How different in colour splats may be and still merge. Low keeps colours apart (and detail); high lets quite different colours merge into one splat.'),
    el('label', { className: 'check', title: 'Even out colour without removing any splats' }, smoothBox, 'Smooth colour'),
    ...withHelp(smoothRow,
      'Evens out colour without removing any splats: each splat takes the average colour of the splats around it whose colour is close to its own, so similar areas flatten into one colour while edges between different colours stay. Higher reaches across bigger areas. With Merge splats on too, colours are smoothed first. While it\'s on, Colour jitter shifts each smoothed patch as one instead of every stroke on its own.'),
    ...withHelp(smoothTolRow,
      'How different in colour a neighbour may be and still count toward a splat\'s average. Low evens out only near-identical colours and keeps more edges; high blends quite different colours together.'),
    el('div', { className: 'sub-head', textContent: 'Cleanup' }),
    ...withHelp(el('div', { className: 'row wide' }, el('label', { textContent: 'Cleanup' }), clean),
      'Sorts the scene\'s splats when it loads: drops almost invisible ones, and finds the far surroundings (sky, distant trees), sky bleed and floaters (below), so the foreground always paints over them. Off draws every splat as it was trained.'),
    ...withHelp(el('div', { className: 'row wide' }, el('label', { textContent: 'Sky bleed' }), bleedIn.el),
      'Faint splats inside the scene that have the colour of the sky: training leaves them along edges seen against the sky, and as strokes they smear sky over the foreground. They are drawn behind it. Higher finds more of them; 0 is off.'),
    ...withHelp(el('div', { className: 'row wide' }, el('label', { textContent: 'Floaters' }), floatSel),
      'Training noise hanging in the air: clumps floating free of the scene, and haze. Remove drops them, push behind draws them behind the foreground, keep leaves them as they are.'),
    ...methodHelp,
    ...knobs,
  );

  // Its part of a preset's look: what it's set to.
  const get = (): Omit<Look, 'animation'> => ({
    cleanup: { on: cleanupOn, bleed, floaters, floaterMethod, ...floaterKnobs },
    simplify: { merge: mergeOn, amount: simplifyAmount, colorTolerance, smooth: smoothOn, smoothColor, smoothTolerance },
  });
  // Set them (and the panel); the scene is cleaned up or simplified again only if that changed.
  const set = (l: Look) => {
    const cleanBefore = JSON.stringify(cleanupOpts());
    ({ on: cleanupOn, bleed, floaters, floaterMethod } = l.cleanup);
    for (const k of Object.keys(floaterKnobs) as Knob[]) floaterKnobs[k] = l.cleanup[k];
    clean.checked = cleanupOn;
    bleedIn.set(bleed);
    floatSel.value = floaters;
    methodSel.value = floaterMethod;
    for (const [k, scrub, scale] of knobInputs) scrub.set(floaterKnobs[k] * scale);
    syncFloaters();
    if (JSON.stringify(cleanupOpts()) !== cleanBefore) recleanup();

    const simpBefore = JSON.stringify(simplifyOpts());
    ({ merge: mergeOn, amount: simplifyAmount, colorTolerance, smooth: smoothOn, smoothColor, smoothTolerance } = l.simplify);
    mergeBox.checked = mergeOn;
    smoothBox.checked = smoothOn;
    simp.set(simplifyAmount);
    smooth.set(smoothColor);
    tol.set(colorTolerance);
    smoothTol.set(smoothTolerance);
    simpState();
    if (JSON.stringify(simplifyOpts()) !== simpBefore) resimplify();
  };
  return { get, set };
}

buildAbout();
// The panel's visual sections (see visual-panel.ts), with Cleanup &
// simplify between Background and Rendering, and Stats at the end.
let cleanup!: ReturnType<typeof buildCleanupUI>;
const panel = buildVisualPanel({
  viewer,
  controls: controlsEl,
  modeButtons: [...document.querySelectorAll<HTMLButtonElement>('#mode button')],
  fps,
  preset: start.value,
  params,
  afterBackground: (section) => { cleanup = buildCleanupUI(section('Cleanup & simplify', false, false)); },
  look: { get: () => cleanup.get(), set: (l) => cleanup.set(l) },
  onSplatsChanged: drawStats,
});
buildCameraUI(viewer, document.getElementById('camera-panel')!, el, resetView, openSections.Camera ?? false, (on) => rememberOpen('Camera', on));
statsEl = el('dl', { className: 'stats' });
panel.section('Stats', false, false).append(statsEl);
// Opened with a preset of yours: its look too (but ?simplify= and ?smooth= win).
if (start.value.startsWith(USER)) {
  const look = presetLook(start.value);
  if (params.has('simplify') || params.has('smooth')) look.simplify = panel.getLook().simplify;
  panel.setLook(look);
}

// ---------- Panel ----------

// Docked at the side: drag its edge to resize it, and the button folds it
// to a rail; both are remembered across visits (see dockPanel).
dockPanel(document.getElementById('collapse')!, document.getElementById('panel-resize')!);

// ---------- Loading ----------

flip.onchange = () => {
  flipBySite = false;
  viewer.controls.up = flip.checked ? [0, -1, 0] : [0, 1, 0];
  viewer.fit();
};
stage.addEventListener('dragover', (e) => {
  e.preventDefault();
  stage.classList.add('drop');
});
stage.addEventListener('dragleave', () => stage.classList.remove('drop'));
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('drop');
  const f = e.dataTransfer?.files[0];
  if (f && isSkyFile(f)) panel.setSkyFrom(f);
  else if (f) openOwn(f);
});


// ---------- Share links ----------

// A link carries the scene, the view and everything that makes the picture
// (the panel's shareState, see visual-panel.ts).

/** A link to this scene, from this view, with every setting: false if the scene is a file of yours (the link has the rest). */
async function shareLink(): Promise<{ url: string; withScene: boolean }> {
  const u = new URL(location.pathname, location.origin);
  const q = u.searchParams;
  if (sceneSrc && 'scene' in sceneSrc) q.set('scene', sceneSrc.scene);
  else if (sceneSrc) {
    q.set('url', sceneSrc.url);
    if (!flip.checked) q.set('up', 'y');
  }
  if (sceneLod !== null) q.set('lod', String(sceneLod));
  if (viewer.mode === 'splat') q.set('mode', 'splat');
  q.set('cam', viewParam(viewer));
  q.set('look', await encodeLook(panel.shareState()));
  return { url: u.href, withScene: !!sceneSrc };
}

{
  const btn = document.getElementById('share') as HTMLButtonElement;
  const note = el('div', { className: 'corner-note', hidden: true });
  btn.before(note);
  let timer = 0;
  const say = (text: string) => {
    note.textContent = text;
    note.hidden = false;
    clearTimeout(timer);
    timer = window.setTimeout(() => (note.hidden = true), 2600);
  };
  btn.onclick = async () => {
    const { url, withScene } = await shareLink();
    history.replaceState(null, '', url);
    let copied = true;
    try { await navigator.clipboard.writeText(url); } catch { copied = false; }
    say((copied ? 'Link copied' : 'Link in the address bar') + (withScene ? '' : ' (without your file: it can\'t go in a link)'));
  };
}

// The first scene: a share link's settings first (they're compressed, so
// read in a moment), then the scene.
(async () => {
  const look = params.get('look');
  const st = look ? await decodeLook(look) : null;
  if (st) panel.applyShareState(st);
  else if (look) console.warn('sploot: couldn\'t read the look in this link');
  const url = params.get('url');
  if (url) {
    flip.checked = params.get('up') !== 'y';
    openOwn(url);
  } else {
    showScene(params.get('scene') ?? 'utrecht', !!st);
  }
})();


// ---------- Full screen ----------

{
  const btn = document.getElementById('fullscreen') as HTMLButtonElement;
  type WebkitDoc = Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
  type WebkitEl = HTMLElement & { webkitRequestFullscreen?: () => void };
  const doc = document as WebkitDoc;
  const root = document.documentElement as WebkitEl;
  const isFull = () => !!(doc.fullscreenElement ?? doc.webkitFullscreenElement);
  // Not every browser can (iPhone Safari can't): no button there.
  btn.hidden = !(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
  const toggle = () => {
    if (isFull()) (doc.exitFullscreen?.bind(doc) ?? doc.webkitExitFullscreen?.bind(doc))?.();
    else if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
    else root.webkitRequestFullscreen?.();
  };
  // In full screen only the picture shows: the panels and corner links hide (CSS, on
  // html.fullscreen), and the exit button and cursor show only while the mouse moves.
  let idle = 0;
  const wake = () => {
    document.documentElement.classList.remove('idle');
    clearTimeout(idle);
    if (isFull()) idle = window.setTimeout(() => document.documentElement.classList.add('idle'), 2000);
  };
  window.addEventListener('pointermove', wake);
  const show = () => {
    const on = isFull();
    document.documentElement.classList.toggle('fullscreen', on);
    wake();
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Exit full screen (F)' : 'Full screen (F)';
    btn.ariaLabel = on ? 'Exit full screen' : 'Full screen';
  };
  btn.onclick = toggle;
  document.addEventListener('fullscreenchange', show);
  document.addEventListener('webkitfullscreenchange', show);
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (e.code !== 'KeyF' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || btn.hidden) return;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault();
    toggle();
  });
}

// ---------- Screenshot ----------

{
  const btn = document.getElementById('screenshot') as HTMLButtonElement;
  // A picture of the view as it is, at the canvas's full resolution, saved as a PNG
  // named after the scene and the time.
  btn.onclick = async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const url = await viewer.snapshot('image/png');
      const base = sceneName.replace(/\.[a-z0-9]+$/i, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'sploot';
      const t = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}`;
      const a = document.createElement('a');
      a.href = url;
      a.download = `${base}-${stamp}.png`;
      a.click();
    } finally {
      btn.disabled = false;
    }
  };
}
