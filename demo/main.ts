import {
  SplootViewer,
  brushPresets,
  defaultBrush,
  defaultAnimation,
  defaultAmbientOcclusion,
  defaultCleanup,
  defaultFill,
  defaultVolumetric,
  type AmbientOcclusion,
  type BrushSettings,
  type FillOptions,
  type FloaterMethod,
  type SortMode,
  type Vec3,
} from '../src';
import { renderPreviews } from './brush-picker';
import { percent, scrubNumber, type ScrubNumber } from './scrub-number';
import { ruleEditor } from './rule-editor';
import { buildEffectsUI } from './effects-ui';
import { buildVolumetricUI } from './volumetric-ui';
import { scenePicker, type SceneInfo } from './scene-picker';
import { applyViewParam, buildCameraUI, viewParam } from './camera-ui';
import { decodeLook, diff, encodeLook, merge } from './share';
import { USER, defaultLook, deleteUserPreset, presetLook, resolvePreset, saveUserPreset, userPresets, type Look } from './presets';
import { presetPicker } from './preset-picker';
import { closePopup, helpButton, searchMenu, togglePopup, withHelpButton } from './popup';
import { fileName, resolveLink, type Link } from './links';

const stage = document.getElementById('stage')!;
const statusEl = document.getElementById('status')!;
const controlsEl = document.getElementById('controls')!;
const params = new URLSearchParams(location.search);

const startPreset = (() => {
  const v = params.get('preset') ?? 'impressionist';
  const b = resolvePreset(v);
  return b && (typeof b !== 'string' || b in brushPresets) ? { value: v, brush: b } : { value: 'impressionist', brush: 'impressionist' };
})();

const viewer = new SplootViewer({
  container: stage,
  brush: startPreset.brush,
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

/** Frame rate, top right: frames drawn over the last second (the picture only redraws when something changes). */
const fps = (() => {
  const box = el('div', { id: 'fps', hidden: true, title: 'Frames drawn per second, the average time between them and the longest gap in the last second (leaving out the gaps after the frames timed for the GPU figures below, which the timing itself holds up by tens of ms). Paced: frames take longer than the screen\'s refresh, so they are drawn on an even fraction of it (every frame on screen equally long).\n\nBelow: the GPU\'s time for each render pass, ms in a frame it runs in. Every tenth of a second one pass is timed, the passes taking turns, with the GPU made to finish what came before it first (which holds that frame up a little); each pass\'s last three seconds of samples are averaged. The total is their sum, as if one frame ran them all; all at their slowest: the sum of each pass\'s slowest sample.\n\ngaussians: the scene drawn small as plain Gaussians, for what\'s in brackets (colour sampling, occlusion…). stroke setup: each splat made into its stroke. paper: the background. strokes: all of them (front to back, in batches, with the pixels already covered marked between them). gaps (…): gap filling\'s steps. grade: scaled up to the screen, colour graded and cross-faded with the last frame. to canvas: copied to the screen. sort (GPU): the splats put in depth order on the GPU, when the view has turned enough (scenes up to about 500k splats); order upload: bigger scenes are sorted on the CPU instead, and this is the new order sent to the GPU. Both only on some frames. Below, CPU sort: that sort\'s own time, in a worker on another core, so it holds up no frame, only how soon the order catches up with the view.' });
  stage.append(box);
  const times: number[] = [];
  // Which frames the GPU timer timed: they wait on the GPU before every pass
  // (tens of ms), so the gap after one isn't the renderer's own hitch.
  const timed: boolean[] = [];
  let timer = 0;
  // A fixed layout, so nothing jumps while it's read: every line padded to
  // one width, numbers in fixed columns, and every pass seen since it was
  // turned on keeps its row (a dash when it didn't run lately, like the sort).
  const NAME = 30, NUM = 7;
  const WIDTH = 2 + NAME + NUM + 3;
  const rows: string[] = [];
  const line = (text: string) => (text.length > WIDTH ? text.slice(0, WIDTH - 1) + '…' : text.padEnd(WIDTH));
  const row = (name: string, ms: number | null) => {
    const n = name.length > NAME ? name.slice(0, NAME - 1) + '…' : name.padEnd(NAME);
    return line(`  ${n}${(ms === null ? '–' : ms.toFixed(2)).padStart(NUM)} ms`);
  };
  const update = () => {
    const now = performance.now();
    while (times.length && times[0] < now - 1000) { times.shift(); timed.shift(); }
    const lines: string[] = [];
    if (times.length < 2 || now - times[times.length - 1] > 300) {
      lines.push(line('idle'), line(''));
    } else {
      const rate = ((times.length - 1) * 1000) / (times[times.length - 1] - times[0]);
      // The longest gap between frames: a hitch the average hides (not
      // counting the frames the GPU timer held up).
      let worst = 0;
      for (let i = 1; i < times.length; i++) if (!timed[i - 1]) worst = Math.max(worst, times[i] - times[i - 1]);
      const pace = viewer.framePace;
      lines.push(line(`${String(Math.round(rate)).padStart(3)} fps ${(1000 / rate).toFixed(1).padStart(6)} ms   worst ${String(Math.round(worst)).padStart(4)} ms`));
      lines.push(line(pace.every > 1 ? `paced to ${Math.round(pace.refreshRate / pace.every)} fps` : 'not paced'));
    }
    lines.push(...gpuLines());
    box.textContent = lines.join('\n');
  };
  // GPU time per pass (from the last frames drawn, so they stay up while idle).
  const gpuLines = (): string[] => {
    if (!viewer.gpuTimingSupported) return [line(''), line('GPU timing: not in this browser')];
    const g = viewer.gpuTimes;
    if (!g) return [line(''), line('GPU: measuring…')];
    // New passes go in after the one before them in draw order.
    let after = -1;
    for (const p of g.passes) {
      const i = rows.indexOf(p.pass);
      if (i >= 0) after = i;
      else rows.splice(++after, 0, p.pass);
    }
    const ms = new Map(g.passes.map((p) => [p.pass, p.ms]));
    const cpu = viewer.cpuSortMs;
    return [
      line(''),
      line(`${'GPU, per frame'.padEnd(2 + NAME)}${g.total.toFixed(2).padStart(NUM)} ms`),
      row('all at their slowest', g.worst),
      ...rows.map((r) => row(r, ms.get(r) ?? null)),
      line(''),
      line('CPU, in a worker (off the frame)'),
      row(viewer.sortsOnGPU ? 'sort (sorted on the GPU)' : 'sort', viewer.sortsOnGPU ? null : cpu),
    ];
  };
  viewer.onDraw = (now) => { if (!box.hidden) { times.push(now); timed.push(viewer.gpuTimedLastFrame); } };
  return {
    show(on: boolean) {
      box.hidden = !on;
      viewer.gpuTiming = on;
      times.length = 0;
      timed.length = 0;
      rows.length = 0;
      clearInterval(timer);
      if (on) timer = window.setInterval(update, 250);
      update();
    },
  };
})();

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

// Public captures. The train yard is from the antimatter15/splat sample set; all are Y-down.
const HF = 'https://huggingface.co/cakewalk/splat-data/resolve/main/';
const scenes: SceneInfo[] = [
  // "[SeoulForest] Ginkgo Tree" by Hyungbok Lee, on SuperSplat (superspl.at/scene/3c4333c9).
  // Streamed SOG, in 4 levels of detail (0.6M-5M splats); 1.25M by default.
  // The default scene; it starts on the path between the trees.
  {
    id: 'ginkgo',
    title: 'Ginkgo tree',
    credit: 'Hyungbok Lee · SuperSplat',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/3c4333c9/v1/lod-meta.json',
    camera: { target: [5.6717, -2.2739, -7.9189], distance: 8.1215, yaw: 0.224, pitch: -0.01552 },
  },
  { id: 'train', title: 'Train yard', credit: 'antimatter15', size: '33 MB', url: HF + 'train.splat', camera: { target: [0, 0, 0], distance: 5, yaw: 0.7, pitch: 0.05 } },
  // "Calico Tanks Trail, Red Rock Canyon, Las Vegas NV" on SuperSplat (superspl.at/scene/19312f07),
  // captured with an XGRIDS PortalCam. Streamed SOG, in 7 levels of detail (0.3M-19M splats);
  // 1.2M by default. It starts up the trail, among the boulders.
  {
    id: 'calico',
    title: 'Calico Tanks, Red Rock Canyon',
    credit: 'SuperSplat',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/19312f07/v1/lod-meta.json',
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
    // Move speed to suit the scene, from its start view (not for another level of detail).
    if (more.fit !== false) viewer.controls.speed = viewer.suggestedSpeed();
    // A view from a link (?cam=), for the first scene only.
    if (camParam && applyViewParam(viewer, camParam)) camParam = null;
    loading.hide();
    sceneStatus(name ?? 'sploot');
    showStats();
    // The sky goes with the scene: the one it had last time, or its own.
    applySceneSky(picker.current() ?? (typeof src === 'string' ? src : `file:${src.name}`));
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
function showStats() {
  rules?.refreshShares();
  refreshSceneSky();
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
// every scene is one of two files in its folder there: a streamed lod-meta.json or a
// single meta.json. Both are tried, in that order.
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
    for (const file of ['lod-meta.json', 'meta.json']) if (await exists(base + file)) return { url: base + file, base };
    return null;
  }));
  const hit = found.filter((f) => f !== null).pop();
  if (!hit) throw new Error(`couldn't find SuperSplat scene ${id}'s files`);
  return hit;
}

/**
 * Where SuperSplat's own viewer starts on a scene, from the settings.json
 * beside its files, as our camera (target, distance, yaw, pitch) and vertical field of view. SuperSplat
 * shows the data turned 180° about z (x and y negated) with y up; we show it
 * with -y up, so its points map to ours by negating x and y. Its fov spans the
 * longer side of the view (horizontal on a landscape window).
 */
async function superSplatCamera(base: string): Promise<{ camera: SceneInfo['camera']; fov: number } | null> {
  try {
    const res = await fetch(`${base}settings.json`);
    if (!res.ok) return null;
    const cam = (await res.json())?.cameras?.[0]?.initial;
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
    let view: ReturnType<typeof superSplatCamera>;
    try {
      const found = await superSplatContent(ssId);
      url = found.url;
      view = superSplatCamera(found.base);
    } catch (e) {
      if (token !== ownToken) return;
      status(`Couldn't open ${src}: ${(e as Error).message}`);
      loading.error(`Couldn't open ${src}: ${(e as Error).message}`);
      return;
    }
    const start = await view;
    if (token !== ownToken) return;
    if (start) viewer.controls.fov = start.fov;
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

async function showScene(id: string) {
  const sc = scenes.find((x) => x.id === id) ?? scenes[0];
  sceneSrc = { scene: sc.id };
  picker.select(sc.id);
  flip.checked = true;
  viewer.controls.fov = ((sc.fov ?? 50) * Math.PI) / 180;
  ownToken++;
  await loadWithLevels(sc.url, sc.title, sc.camera, () => picker.current() === sc.id);
}

// ---------- Controls ----------

type NumKey = { [K in keyof BrushSettings]-?: NonNullable<BrushSettings[K]> extends number ? K : never }[keyof BrushSettings];
interface Slider { key: NumKey; label: string; min: number; max: number; step: number; help?: string }

const groups: { title: string; sliders: Slider[] }[] = [
  {
    // Each brush's size, angle, jitter, colour and paint are in its own
    // settings (Brush section); these hold for every stroke.
    title: 'Stroke limits',
    sliders: [
      { key: 'minWidth', label: 'Min width px', min: 0.5, max: 20, step: 0.5, help: 'No stroke is thinner than this, however small its splat: tiny and far-off splats all become strokes this wide.' },
      { key: 'maxWidth', label: 'Max width px', min: 2, max: 300, step: 1, help: 'No stroke is wider than this, however big its splat looks up close.' },
      { key: 'maxLength', label: 'Max length px', min: 10, max: 1000, step: 5, help: 'No stroke is longer than this: long, thin splats close to the camera are cut down to it.' },
      { key: 'minAspect', label: 'Min aspect', min: 1, max: 12, step: 0.1, help: 'Every stroke is at least this many times longer than it is wide, so round splats still become strokes rather than dots. 1 lets them stay round.' },
      { key: 'thinning', label: 'Thin tiny strokes', min: 0, max: 1, step: 0.05, help: 'Splats smaller than the thinnest stroke still each become a stroke of Min width, which paints far more than the splat did; big scenes are mostly these. This keeps only some of them, at random, so together they paint about 1 / this times the splats\' own area (0.5: twice). Faster, with little visible change. 0 keeps them all.' },
    ],
  },
];

const inputs = new Map<string, ScrubNumber>();

let presets!: ReturnType<typeof presetPicker>;
let rules!: ReturnType<typeof ruleEditor>;
let sizesInput!: HTMLInputElement;
let syncEffects!: (fold?: boolean) => void;
let syncVolumetric!: () => void;
let getLook!: () => Look;
let setLook!: (l: Look) => void;
/** The settings a share link carries beyond the brush and look (see shareState). */
interface ShareRender { fill: FillOptions; ao: AmbientOcclusion; occlusion: boolean; colorSampling: boolean; background: { color: string; grain: number } }
let getShareRender!: () => ShareRender;
let setShareRender!: (r: ShareRender) => void;
/** Refreshes the gap filling controls from `viewer.fill`, if it changed. */
let syncFill!: () => void;
let setPresetMenu!: (value: string) => void;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...kids: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

// A row with a ? button that shows what it does in a popup (the text, or
// what the function returns when it's opened).
function withHelp(row: HTMLElement, text: string | (() => string)): HTMLElement[] {
  return [withHelpButton(row, text)];
}
// The same, its note from the row's (or checkbox's) tooltip.
const help = (node: HTMLElement) => withHelpButton(node);

// Collapsible panel section; which ones are open is remembered across visits.
const OPEN_KEY = 'sploot.open';
const openSections: Record<string, boolean> = (() => {
  try { return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}'); } catch { return {}; }
})();
const brushSections: HTMLDetailsElement[] = [];

function section(title: string, openByDefault: boolean, brush: boolean) {
  const body = el('div', { className: 'body' });
  const summary = el('summary', {}, title);
  if (brush) summary.append(el('span', { className: 'hint', textContent: 'sploot only' }));
  const d = el('details', { className: 'group', open: openSections[title] ?? openByDefault }, summary, body);
  // A section that starts open fires 'toggle' too, after build: only one you opened scrolls into view.
  let clicked = false;
  summary.addEventListener('click', () => (clicked = true));
  d.addEventListener('toggle', () => {
    if (d.open && clicked) requestAnimationFrame(() => d.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    clicked = false;
    openSections[title] = d.open;
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(openSections)); } catch { /* private mode */ }
  });
  if (brush) brushSections.push(d);
  controlsEl.append(d);
  return body;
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
    p('A ', el('b', { textContent: 'sploot' }), ' is a Gaussian splat drawn as a brush stroke. A splat scene is a 3D capture made of millions of splats, soft coloured blobs; sploot paints each one as a stroke, which takes the splat\'s place, size, angle and colour, and the brush\'s shape and texture. They\'re laid down back to front like a painting, live as you move.'),
    p('Pick a scene at the top left, or drag a .ply, .splat, .spz or SOG file onto the page (or paste a link to one, or to a scene on SuperSplat, Polycam, Hugging Face or GitHub). A preset sets the look; the Brush and Effects sections change it, and Gaussian splat shows the capture as it is.'),
    p('Drag to look around (or press Tab or double-click, and the mouse looks around without dragging), W A S D to move, Space to jump, scroll to move forward. The Camera menu at the bottom left switches between walking and flying, and opens for the rest.'),
    el('div', { className: 'about-links' }, github, link('https://david-lu.com', 'david-lu.com')));
  const button = document.getElementById('about') as HTMLButtonElement;
  button.onclick = () => togglePopup(button, el('div', { className: 'help-pop', role: 'dialog', ariaLabel: 'sploot' }, about), { width: 300 });
}

function build() {
  buildAbout();
  // Presets first, on their own: a preset is every section below but
  // Background and Rendering (so not Fill gaps or Crease shading, under Rendering).
  const presetSection = section('Preset', true, false);
  const style = section('Brush', true, true);
  const animSection = section('Animate', true, true);
  const savePreset = el('button', { type: 'button', className: 'small-button', textContent: 'Save', title: 'Save everything in the panel but the Background and Rendering sections as it is now into this preset of yours. Built-in presets stay as they are: make a new one from the menu instead' });
  const deletePreset = el('button', { type: 'button', className: 'small-button', textContent: 'Delete', title: 'Delete this preset of yours' });
  // The menu: the built-in presets, then yours.
  const fillPresets = (value: string) => {
    presets.set(value);
    savePreset.disabled = deletePreset.disabled = !value.startsWith(USER);
  };
  const keep = (name: string) => saveUserPreset(name, { ...viewer.brush, effects: viewer.effects, volumetric: viewer.volumetric, look: getLook() });
  presets = presetPicker((value) => {
    const b = resolvePreset(value);
    if (!b) return fillPresets('');
    viewer.setBrush(b);
    fillPresets(value);
    sync();
    syncEffects(true);
    syncVolumetric();
    setLook(presetLook(value));
  }, (name) => {
    if (name in userPresets()) return `You already have a preset named “${name}”`;
    if (!keep(name)) return 'Couldn\'t save: this browser isn\'t keeping data for the page';
    fillPresets(USER + name);
    return null;
  });
  // Save: into the preset of yours that's picked, as it is now.
  savePreset.onclick = () => {
    if (!presets.value.startsWith(USER)) return;
    if (!keep(presets.value.slice(USER.length))) return void alert('Couldn\'t save: this browser isn\'t keeping data for the page.');
    savePreset.textContent = 'Saved';
    setTimeout(() => (savePreset.textContent = 'Save'), 1200);
  };
  deletePreset.onclick = () => {
    const v = presets.value;
    if (!v.startsWith(USER) || !confirm(`Delete your preset "${v.slice(USER.length)}"? The brush stays as it is.`)) return;
    deletePreset.disabled = true;
    deleteUserPreset(v.slice(USER.length));
    fillPresets('');
  };
  fillPresets(startPreset.value);
  setPresetMenu = fillPresets;
  rules = ruleEditor(viewer);
  sizesInput = el('input', { type: 'text', placeholder: 'continuous, e.g. 2, 6, 18' });
  sizesInput.onchange = () => {
    const sizes = sizesInput.value.split(/[\s,]+/).map(Number).filter((n) => n > 0).slice(0, 8);
    viewer.setBrush({ brushSizes: sizes });
  };
  presetSection.append(el('div', { className: 'preset-line' }, presets.el, savePreset, deletePreset));
  style.append(
    rules.el,
    withHelpButton(el('div', { className: 'row wide' }, el('label', { textContent: 'Brush set px' }), sizesInput),
      'Snap every stroke to the nearest of these widths, in px (up to 8, separated by commas), like painting with a set of brushes instead of a continuum. Empty: any width.'),
  );

  for (const g of groups) {
    const div = section(g.title, false, true);
    for (const s of g.sliders) {
      const scrub = scrubNumber({
        value: viewer.brush[s.key] ?? 0, min: s.min, max: s.max, step: s.step, reset: defaultBrush[s.key], label: s.label, format: fmt,
        onChange: (v) => viewer.setBrush({ [s.key]: v }),
      });
      inputs.set(s.key, scrub);
      const row = el('div', { className: 'row' }, el('label', { textContent: s.label }), scrub.el);
      div.append(s.help ? withHelpButton(row, s.help) : row);
    }
  }

  syncEffects = buildEffectsUI(viewer, section, el);
  syncVolumetric = buildVolumetricUI(viewer, section('Volumetric', false, false), el);
  buildCameraUI(viewer, document.getElementById('camera-panel')!, el, resetView, openSections.Camera ?? false, (on) => {
    openSections.Camera = on;
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(openSections)); } catch { /* private mode */ }
  });

  const paper = section('Background', false, false);
  const scene = section('Cleanup & simplify', false, false);
  const bg = el('input', { type: 'color', value: '#f3ede2' });
  bg.oninput = () => {
    viewer.setBackground(bg.value);
    document.body.style.background = bg.value;
  };
  const grain = scrubNumber({ value: viewer.grain, min: 0, max: 1, step: 0.01, label: 'Grain', ...percent, onChange: (v) => viewer.setBackground(bg.value, v) });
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
    methodRow.hidden = off;
    if (off) closePopup();
    const shown: Knob[] = floaterMethod === 'combined' ? ['floaterSize', 'floaterDensity']
      : [({ components: 'floaterSize', local: 'floaterDensity', support: 'floaterSupport', statistical: 'floaterStd', radius: 'floaterRadius' } as const)[floaterMethod]];
    for (const [k, row] of knobRows) row.hidden = off || !shown.includes(k);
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
  const motion = el('input', { type: 'checkbox', checked: viewer.motionPixelRatio !== null });
  motion.onchange = () => (viewer.motionPixelRatio = motion.checked ? 1 : null);
  // Paper the strokes leave bare in small gaps can be filled with the colours
  // around it. Off by default and apart from presets; turned on, gaps up to
  // this many px are filled.
  const FILL_PX = 24;
  type FillKey = Exclude<keyof FillOptions, 'backfill' | 'enclosedOnly'>;
  const fillRows: HTMLElement[] = [];
  const fillInputs = new Map<FillKey, ScrubNumber>();
  const fillSlider = (key: FillKey, label: string, min: number, max: number, step: number, title: string) => {
    const scrub = scrubNumber({
      value: viewer.fill[key], min, max, step, reset: key === 'gaps' ? FILL_PX : defaultFill[key], label, format: fmt,
      onChange: (v) => {
        if (key === 'gaps' && !fillOn.checked) { fillPx = v; return; }  // kept for when it's on
        viewer.setFill({ [key]: v });
        fillState();
      },
    });
    fillInputs.set(key, scrub);
    const row = el('div', { className: 'row', title }, el('label', { textContent: label }), scrub.el);
    fillRows.push(row);
    return row;
  };
  // On or off by a checkbox: off is a gap size of 0, and the size you had
  // comes back when it's turned on again.
  const fillOn = el('input', { type: 'checkbox' });
  let fillPx = viewer.fill.gaps || FILL_PX;
  const fillState = () => {
    const px = viewer.fill.gaps;
    if (px > 0) fillPx = px;
    fillInputs.get('gaps')?.set(px > 0 ? px : fillPx);  // off: the size it will have, greyed
    fillOn.checked = px > 0;
    fillRows.forEach((r) => r.classList.toggle('inactive', !(px > 0)));
  };
  fillOn.onchange = () => { viewer.setFill({ gaps: fillOn.checked ? fillPx : 0 }); fillState(); };
  // Underpaint: the plain Gaussian render under the bare paper that isn't a gap.
  const backfillBox = el('input', { type: 'checkbox', checked: viewer.fill.backfill });
  backfillBox.onchange = () => viewer.setFill({ backfill: backfillBox.checked });
  const backfillRow = el('label', { className: 'check', title: 'Paint the plain Gaussian render under bare paper too big to be a gap, where the scan is thin. It also leaves a solid rim round a subject\'s outline, from the Gaussians\' soft edges' }, backfillBox, 'Underpaint from Gaussians');
  fillRows.push(backfillRow);
  // Only gaps the paint closes all the way round.
  const enclosedBox = el('input', { type: 'checkbox', checked: viewer.fill.enclosedOnly });
  enclosedBox.onchange = () => viewer.setFill({ enclosedOnly: enclosedBox.checked });
  const enclosedRow = el('label', { className: 'check', title: 'Fill only gaps the strokes close all the way round. Off, notches and bays along an outline fill too; on, paper with a way out to the open paper beyond stays paper' }, enclosedBox, 'Only enclosed gaps');
  fillRows.push(enclosedRow);
  const fillGroup = el('div', { className: 'fill-group' },
    help(el('label', { className: 'check', title: 'Fill bare paper between strokes with the colours around it. Sploot mode only; presets don\'t change it.' }, fillOn, 'Fill gaps')),
    help(fillSlider('gaps', 'Max gap px', 1, 160, 1, 'Gaps up to this many px across are filled with the average of the colours around them; larger empty areas stay paper')),
    fillSlider('opacity', 'Opacity', 0, 1, 0.01, 'How much the fill covers: below 1 the paper shows through, like a thin wash'),
    help(fillSlider('spread', 'Colour spread', 0.25, 3, 0.05, 'How far around a gap its colours are averaged, × the gap size: less keeps more local colour, more blends smoother')),
    fillSlider('softness', 'Soft edge', 0, 1, 0.01, 'Feather where the fill meets bare paper'),
    fillSlider('texture', 'Texture', 0, 1, 0.01, 'Break the fill up with a grainy, scumbled texture'),
    help(fillSlider('backgroundBlend', 'Background px', 0, 400, 1, 'Background interpolation: the paper still empty past the gaps fades from the colour of the paint beside it into the background (the paper colour or the sky) over this many px out from the paint, so the painting\'s edges melt into what\'s behind. 0 is off')),
    help(enclosedRow),
    help(backfillRow));
  // The panel shows the viewer's fill however it was set (here, a share
  // link, or code calling setFill): checked each frame, refreshed on a change.
  let shownFill = '';
  syncFill = () => {
    const key = JSON.stringify(viewer.fill);
    if (key === shownFill) return;
    shownFill = key;
    for (const [k, scrub] of fillInputs) if (k !== 'gaps') scrub.set(viewer.fill[k]);
    backfillBox.checked = viewer.fill.backfill;
    enclosedBox.checked = viewer.fill.enclosedOnly;
    fillState();
  };
  const followFill = () => { requestAnimationFrame(followFill); syncFill(); };
  followFill();
  buildBackgroundUI(paper, el('div', { className: 'row wide' }, el('label', { textContent: 'Colour' }), bg));
  paper.append(
    help(el('div', { className: 'row wide', title: 'Paper texture and a vignette, over the colour or the sky' }, el('label', { textContent: 'Grain' }), grain.el)),
  );

  // Animation: the strokes redrawn a little differently, a few times a second.
  const anim = { ...defaultAnimation };
  const animOn = el('input', { type: 'checkbox', checked: false });
  const animRows: HTMLElement[] = [];
  const animInputs: [AnimKey, ScrubNumber, number][] = [];
  const animate = () => {
    viewer.setAnimation(animOn.checked ? anim : null);
    animRows.forEach((r) => r.classList.toggle('inactive', !animOn.checked));
  };
  animOn.onchange = animate;
  type AnimKey = 'fps' | 'turn' | 'move' | 'movePx' | 'size' | 'curve' | 'hue' | 'saturation' | 'brightness';
  const animRow = (key: AnimKey, label: string, min: number, max: number, step: number, format: (v: number) => string, title: string, scale = 1) => {
    const scrub = scrubNumber({
      value: anim[key] * scale, min, max, step, reset: defaultAnimation[key] * scale, label, format,
      parse: (t) => { const v = parseFloat(t.replace(/^[\s±+]+/, '')); return Number.isFinite(v) ? v : undefined; },
      onChange: (v) => { anim[key] = v / scale; animate(); },
    });
    animInputs.push([key, scrub, scale]);
    const row = el('div', { className: 'row', title }, el('label', { textContent: label }), scrub.el);
    animRows.push(row);
    return row;
  };
  animRow('fps', 'Speed', 1, 24, 1, (v) => `${v} fps`, 'Steps per second: each step, every stroke gets new random changes. Low is a slow, hand-drawn boil, high a fast shimmer');
  animRow('turn', 'Turn', 0, 30, 0.5, (v) => `±${v}°`, 'Each step a stroke is turned by a random angle up to this, either way');
  // Move by: a share of each stroke's width (big strokes move more) or screen pixels (all alike).
  const moveByButtons = (['width', 'screen'] as const).map((by) => {
    const b = el('button', { type: 'button', role: 'radio', textContent: by === 'width' ? 'Stroke width' : 'Screen px',
      title: by === 'width' ? 'Move each stroke by a share of its own width: big strokes move more, small ones less' : 'Move every stroke by the same number of pixels on screen, whatever its size' });
    b.onclick = () => { anim.moveBy = by; moveBy(); animate(); };
    return b;
  });
  const moveByRow = withHelpButton(el('div', { className: 'row wide' },
    el('label', { textContent: 'Move by' }), el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Move by' }, ...moveByButtons)),
    'What Move is measured in. Stroke width: each stroke moves by a share of its own width, so big strokes move more and small ones barely. Screen px: every stroke moves by the same number of pixels, whatever its size.');
  animRows.push(moveByRow);
  const moveRow = animRow('move', 'Move', 0, 100, 1, (v) => `±${v}% width`, 'Each step a stroke is moved by up to this share of its own width, along it and across it', 100);
  const movePxRow = animRow('movePx', 'Move', 0, 40, 0.1, (v) => `±${+v.toFixed(1)} px`, 'Each step a stroke is moved by up to this many pixels on screen, along it and across it, whatever its size');
  const moveBy = () => {
    moveByButtons.forEach((b, i) => b.setAttribute('aria-checked', String((i === 0 ? 'width' : 'screen') === anim.moveBy)));
    moveRow.hidden = anim.moveBy === 'screen';
    movePxRow.hidden = anim.moveBy !== 'screen';
  };
  moveBy();
  animRow('size', 'Size', 0, 50, 1, (v) => `±${v}%`, 'Each step a stroke is drawn up to this much bigger or smaller', 100);
  animRow('curve', 'Curve', 0, 100, 1, (v) => `±${v}% width`, 'Each step a stroke bends more or less, by up to this share of its width at its middle (brushes that bend only)', 100);
  animRow('hue', 'Hue', 0, 60, 1, (v) => `±${v}°`, 'Each step a stroke\'s colour is turned round the colour wheel by up to this, either way');
  animRow('saturation', 'Saturation', 0, 50, 1, (v) => `±${v}%`, 'Each step a stroke\'s colour gets up to this much more or less saturated', 100);
  animRow('brightness', 'Brightness', 0, 50, 1, (v) => `±${v}%`, 'Each step a stroke gets up to this much lighter or darker', 100);
  animSection.append(
    help(el('label', { className: 'check', title: 'Redraw every stroke slightly differently a few times a second, like the frames of a hand-drawn animation. Every change is random, new each step, and from the stroke\'s own place, so strokes shake in place and never drift.' }, animOn, 'Animate strokes')),
    ...animRows,
  );
  animate();
  // Resolution: the share of the canvas's pixels across that's rendered, then scaled up.
  const SCALES: [number, string][] = [[1, 'Full'], [0.75, '¾'], [0.5, '½'], [0.33, '⅓'], [0.25, '¼']];
  const SCALE_KEY = 'sploot-render-scale';
  const scaleNote = el('div', { className: 'hint-line' });
  const scaleButtons = SCALES.map(([v, label]) => {
    const b = el('button', { type: 'button', role: 'radio', textContent: label, title: v === 1 ? 'Every pixel of the screen' : `${Math.round(v * 100)}% across: ${Math.round(v * v * 100)}% of the pixels, scaled up` });
    b.onclick = () => setScale(v, true);
    return b;
  });
  // Only a resolution you picked other than Full is kept.
  const setScale = (v: number, save = false) => {
    viewer.setRenderScale(v);
    scaleButtons.forEach((b, i) => b.setAttribute('aria-checked', String(SCALES[i][0] === v)));
    const c = viewer.canvas;
    scaleNote.textContent = `${Math.round(c.width * v)} × ${Math.round(c.height * v)} px`;
    if (save) {
      try {
        if (v === 1) localStorage.removeItem(SCALE_KEY);
        else localStorage.setItem(SCALE_KEY, String(v));
      } catch { /* private mode */ }
    }
  };
  new ResizeObserver(() => setScale(viewer.renderScale)).observe(viewer.canvas);
  const saved = Number(params.get('scale') ?? (() => { try { return localStorage.getItem(SCALE_KEY); } catch { return null; } })() ?? 1);
  setScale(SCALES.find(([v]) => v === saved)?.[0] ?? 1);
  if (saved === 1) { try { localStorage.removeItem(SCALE_KEY); } catch { /* private mode */ } }  // kept by older versions
  // Where the splats are sorted back to front (kept only when not Auto; ?sort=gpu / cpu).
  const SORTS: [SortMode, string, string][] = [
    ['auto', 'Auto', 'The GPU for scenes up to about half a million splats, the worker above'],
    ['gpu', 'GPU', 'Sort on the GPU, in the frame: a few ms for a million splats, and the order is always up to date. It takes that time from drawing, though'],
    ['cpu', 'Worker', 'Sort on another CPU thread, in the background: frames don\'t wait for it, and the new order arrives a frame or two later'],
  ];
  const SORT_KEY = 'sploot-sort';
  const sortButtons = SORTS.map(([m, label, title]) => {
    const b = el('button', { type: 'button', role: 'radio', textContent: label, title });
    b.onclick = () => setSort(m, true);
    return b;
  });
  const setSort = (m: SortMode, save = false) => {
    viewer.sortMode = m;
    sortButtons.forEach((b, i) => b.setAttribute('aria-checked', String(SORTS[i][0] === m)));
    if (save) {
      try {
        if (m === 'auto') localStorage.removeItem(SORT_KEY);
        else localStorage.setItem(SORT_KEY, m);
      } catch { /* private mode */ }
    }
  };
  const savedSort = params.get('sort') ?? (() => { try { return localStorage.getItem(SORT_KEY); } catch { return null; } })();
  setSort(SORTS.find(([m]) => m === savedSort)?.[0] ?? 'auto');
  // On/off switches kept between visits (or set by ?name=0 / 1), only while
  // they differ from their default.
  const savedCheck = (key: string, param: string, def: boolean, apply: (on: boolean) => void) => {
    const box = el('input', { type: 'checkbox' });
    const v = params.get(param) ?? (() => { try { return localStorage.getItem(key); } catch { return null; } })();
    box.checked = v === null ? def : v !== '0';
    // Older versions kept defaults too.
    if (!params.has(param) && v !== null && box.checked === def) { try { localStorage.removeItem(key); } catch { /* private mode */ } }
    box.onchange = () => {
      apply(box.checked);
      try {
        if (box.checked === def) localStorage.removeItem(key);
        else localStorage.setItem(key, box.checked ? '1' : '0');
      } catch { /* private mode */ }
    };
    apply(box.checked);
    return box;
  };
  // Ambient occlusion: creases and corners darken the strokes there. On or
  // off by a checkbox; the strength you had comes back when it's turned on again.
  const AO_STRENGTH = 0.6;
  let aoAmount = viewer.ambientOcclusion.strength || AO_STRENGTH;
  const aoOn = el('input', { type: 'checkbox', checked: viewer.ambientOcclusion.strength > 0 });
  const aoStrength = scrubNumber({ value: aoAmount, min: 0.05, max: 1, step: 0.05, reset: AO_STRENGTH, label: 'Crease shading strength', ...percent,
    onChange: (v) => { aoAmount = v; if (aoOn.checked) viewer.setAmbientOcclusion({ strength: v }); } });
  const aoRadius = scrubNumber({ value: viewer.ambientOcclusion.radius, min: 0.02, max: 0.5, step: 0.01, reset: defaultAmbientOcclusion.radius, label: 'Crease shading radius', format: (v) => v.toFixed(2),
    onChange: (v) => viewer.setAmbientOcclusion({ radius: v }) });
  const aoSubRows = [
    el('div', { className: 'row', title: 'How much creases and corners darken' }, el('label', { textContent: 'Strength' }), aoStrength.el),
    help(el('div', { className: 'row', title: 'How far round each point it looks for surfaces that close it in, as a share of the camera\'s distance to what it orbits' }, el('label', { textContent: 'Radius' }), aoRadius.el)),
  ];
  const aoState = () => aoSubRows.forEach((r) => r.classList.toggle('inactive', !aoOn.checked));
  aoOn.onchange = () => { viewer.setAmbientOcclusion({ strength: aoOn.checked ? aoAmount : 0 }); aoState(); };
  aoState();
  const aoRows = [
    help(el('label', { className: 'check', title: 'Ambient occlusion: creases, corners and the ground under things darken the strokes there, worked out from the scene\'s depth. Each stroke darkens its own colour, so it stays in the painting\'s style. Photographed scenes already have their real shadows in their colours, so this deepens them rather than adding light that wasn\'t there.' }, aoOn, 'Crease shading')),
    ...aoSubRows,
  ];
  const occ = savedCheck('sploot-occlusion', 'occlusion', false, (on) => viewer.setOcclusion(on));
  const colourSampling = savedCheck('sploot-color-sampling', 'colorsampling', true, (on) => viewer.setColorSampling(on));
  const fpsOn = savedCheck('sploot-fps', 'fps', false, (on) => fps.show(on));
  const pacing = savedCheck('sploot-pacing', 'pacing', true, (on) => (viewer.framePacing = on));
  const frontToBack = savedCheck('sploot-front-to-back', 'fronttoback', true, (on) => (viewer.frontToBack = on));
  const gaussiansFrontToBack = savedCheck('sploot-gaussians-front-to-back', 'gaussiansfronttoback', true, (on) => (viewer.gaussiansFrontToBack = on));
  const nearViewSort = savedCheck('sploot-near-view-sort', 'nearviewsort', false, (on) => (viewer.sortNearViewOnly = on));
  const slimVaryings = savedCheck('sploot-slim-varyings', 'slimvaryings', false, (on) => (viewer.slimVaryings = on));
  const textureDerivatives = savedCheck('sploot-texture-derivatives', 'texturederivatives', true, (on) => (viewer.textureDerivatives = on));
  section('Rendering', false, false).append(
    help(el('div', { className: 'row wide', title: 'Render fewer pixels and scale the picture up: much faster on big or high-DPI screens, a little softer. Brush sizes follow, so the painting keeps its look.' },
      el('label', { textContent: 'Resolution' }), el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Resolution' }, ...scaleButtons))),
    scaleNote,
    help(el('div', { className: 'row wide', title: 'Where the splats are put in order, back to front, each time the view turns' },
      el('label', { textContent: 'Sorting' }), el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Sorting' }, ...sortButtons))),
    help(el('label', { className: 'check', title: 'On high-DPI screens, render at 1× while the camera moves and sharpen when it stops. Faster on big scenes.' },
      motion, 'Lower resolution while moving')),
    help(el('label', { className: 'check', title: 'Big scenes (sorted on the CPU): sort only the splats on screen or near it, and leave out the rest (behind the camera or well off to the side) until the view comes round to them. Less to sort, to send to the GPU and to draw. But a fast flick can show a gap at the edge for a frame or so, and moving re-sorts too. Compare the sort time and frame rate (Show frame rate) with it on and off.' },
      nearViewSort, 'Sort only near the view')),
    help(el('label', { className: 'check', title: 'Strokes the surfaces in front of them hide fade out, by how much of their splat the plain Gaussian render shows. Off, they paint through wherever the strokes in front leave a gap.' },
      occ, 'Occlusion')),
    help(el('label', { className: 'check', title: 'Strokes take the plain Gaussian render\'s colour where their splat lies (by each brush\'s From Gaussians), which evens out blotchy splat colours. Off, every stroke keeps its splat\'s own colour.\n\nThis or Occlusion renders the scene once more as Gaussians, at low resolution (which also lets strokes follow edges); with both off that is skipped, about 1 ms a frame faster.' },
      colourSampling, 'Colour sampling')),
    ...aoRows,
    help(el('label', { className: 'check', title: 'When frames take longer than the screen\'s refresh, draw them on an even fraction of it (60, 40 or 30 fps on a 120 Hz screen) so each stays on screen equally long. Motion is even, at a somewhat lower frame rate; off, it draws each frame as soon as it can, faster on average but uneven (70 fps on a 120 Hz screen shows frames for one refresh or two at random).' },
      pacing, 'Even frame pacing')),
    help(el('label', { className: 'check', title: 'Draw the strokes nearest first, and skip the pixels they already cover. On big scenes most pixels are painted over many times and only the front few strokes show, so this shades far fewer of them, for a few small passes more. The picture looks the same either way; off, every stroke is drawn in full, back to front. Compare the frame rate with it on and off.' },
      frontToBack, 'Front-to-back strokes')),
    help(el('label', { className: 'check', title: 'The same for the small Gaussian render behind colour sampling, occlusion and crease shading: nearest splats first, skipping the pixels they already cover. The result is the same either way. Compare its GPU time (Show frame rate) with it on and off.' },
      gaussiansFrontToBack, 'Front-to-back Gaussians')),
    help(el('label', { className: 'check', title: 'Hand each pixel of a stroke only which stroke it is, and have it look up the stroke\'s colour, size and the rest itself, instead of handing every pixel a dozen values. The picture looks the same either way. Compare the strokes\' GPU time with it on and off (Show frame rate).' },
      slimVaryings, 'Slim stroke varyings')),
    help(el('label', { className: 'check', title: 'Textured brushes work out how their texture is scaled and turned once per stroke, instead of at every pixel. The picture looks the same either way. Compare the strokes\' GPU time with it on and off (Show frame rate).' },
      textureDerivatives, 'Per-stroke texture scale')),
    el('label', { className: 'check', title: 'Frames drawn per second, top right, and the GPU\'s time for each render pass (where the browser can measure it). The picture is only redrawn when something changes, so it reads "idle" while nothing moves.' },
      fpsOn, 'Show frame rate'),
    fillGroup,
  );
  scene.append(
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

  // A preset's look beyond the brush (see Look): what these sections are set to.
  getLook = () => ({
    animation: animOn.checked ? { ...anim } : null,
    cleanup: { on: cleanupOn, bleed, floaters, floaterMethod, ...floaterKnobs },
    simplify: { merge: mergeOn, amount: simplifyAmount, colorTolerance, smooth: smoothOn, smoothColor, smoothTolerance },
  });
  // Set them (and the panel); the scene is cleaned up or simplified again only if that changed.
  setLook = (l) => {
    Object.assign(anim, defaultAnimation, l.animation);
    animOn.checked = !!l.animation;
    for (const [k, scrub, scale] of animInputs) scrub.set((anim[k] as number) * scale);
    moveBy();
    animate();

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

  // For share links: what the Rendering section's look settings (not its
  // speed ones, which suit this device) and the background colour are.
  getShareRender = () => ({
    fill: { ...viewer.fill },
    ao: { ...viewer.ambientOcclusion },
    occlusion: occ.checked,
    colorSampling: colourSampling.checked,
    background: { color: bg.value, grain: viewer.grain },
  });
  // Set them and the panel (the checkboxes without keeping them as yours).
  setShareRender = (r) => {
    viewer.setFill(r.fill);
    syncFill();
    aoOn.checked = r.ao.strength > 0;
    if (r.ao.strength > 0) aoAmount = r.ao.strength;
    aoStrength.set(aoAmount);
    aoRadius.set(r.ao.radius);
    viewer.setAmbientOcclusion(r.ao);
    aoState();
    occ.checked = r.occlusion;
    viewer.setOcclusion(r.occlusion);
    colourSampling.checked = r.colorSampling;
    viewer.setColorSampling(r.colorSampling);
    bg.value = r.background.color;
    viewer.setBackground(bg.value, r.background.grain);
    document.body.style.background = bg.value;
    grain.set(r.background.grain);
  };

  statsEl = el('dl', { className: 'stats' });
  section('Stats', false, false).append(statsEl);
}


// ---------- Sky ----------

// CC0 HDRIs from Poly Haven (polyhaven.com), loaded from their CDN.
const PH = 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/';
// CC0 skies from Poly Haven (mostly their "pure sky" ones, with no ground), by time of day.
const sky = (group: string, id: string, title: string, file: string) => ({ group, id, title, url: `${PH}${file}_2k.hdr` });
const skies = [
  sky('Day', 'kloofendal', 'Partly cloudy (Kloofendal)', 'kloofendal_48d_partly_cloudy_puresky'),
  sky('Day', 'clear', 'Clear (Kloofendal)', 'kloofendal_43d_clear_puresky'),
  sky('Day', 'noon', 'Clear noon (Qwantani)', 'qwantani_noon_puresky'),
  sky('Day', 'summer', 'Summer clouds (Sunflowers)', 'sunflowers_puresky'),
  sky('Day', 'autumn', 'Autumn afternoon', 'autumn_field_puresky'),
  sky('Grey', 'overcast', 'Overcast', 'overcast_soil_puresky'),
  sky('Grey', 'misty', 'Misty morning', 'kloofendal_misty_morning_puresky'),
  sky('Grey', 'snow', 'Snowy', 'snow_field_puresky'),
  sky('Sunrise & sunset', 'kiara', 'Dawn (Kiara)', 'kiara_1_dawn'),
  sky('Sunrise & sunset', 'sunrise', 'Sunrise (Kloppenheim)', 'kloppenheim_06_puresky'),
  sky('Sunrise & sunset', 'wasteland', 'Sunrise clouds (Wasteland)', 'wasteland_clouds_puresky'),
  sky('Sunrise & sunset', 'venice', 'Venice sunset', 'venice_sunset'),
  sky('Sunrise & sunset', 'belfast', 'Sunset (Belfast)', 'belfast_sunset_puresky'),
  sky('Sunrise & sunset', 'sunset', 'Sunset (Qwantani)', 'qwantani_sunset_puresky'),
  sky('Sunrise & sunset', 'industrial', 'Hazy sunset (Industrial)', 'industrial_sunset_puresky'),
  sky('Sunrise & sunset', 'evening', 'Evening', 'evening_road_01_puresky'),
  sky('Sunrise & sunset', 'qwantani', 'Dusk (Qwantani)', 'qwantani_dusk_2_puresky'),
  sky('Night', 'moonrise', 'Moonrise', 'qwantani_moonrise_puresky'),
  sky('Night', 'stars', 'Starry night', 'kloppenheim_02_puresky'),
  sky('Night', 'cloudynight', 'Cloudy night', 'kloppenheim_07_puresky'),
];
const skyFile = el('input', { type: 'file', accept: '.hdr,image/*', hidden: true });
let setSkyFrom: (src: string | File | null, label?: string) => void = () => {};
/** A background as a share link carries it (an imported sky file can't be). */
type ShareSky = { kind: 'colour' } | { kind: 'scene' } | { kind: 'hdri'; id: string; exposure: number; rotation: number };
/** The background a share link gives the first scene, over the one it would have. */
let sharedSky: ShareSky | undefined;
/** The background now, for a share link; null for an imported sky file. */
let shareSky: () => ShareSky | null = () => null;
/** Offers the scene's own sky (for scenes that have one) and shows which background is on. */
let refreshSceneSky = () => {};
/** Gives a newly loaded scene (by its key) the background it had, or its default. */
let applySceneSky: (key: string) => void = () => {};
const isSkyFile = (f: File) => /\.hdr$/i.test(f.name) || f.type.startsWith('image/');

/**
 * Paper colour or sky, then what each needs. A sky is the scene's own (its
 * environment splats, for scenes that have one) or an HDRI.
 */
function buildBackgroundUI(div: HTMLElement, colourRow: HTMLElement) {
  // The sky menu: a button that opens a searchable list (the scene's own
  // sky, the Poly Haven skies by time of day, and one you imported).
  const pickLabel = el('span');
  const pick = el('button', { type: 'button', className: 'menu-button', title: 'The sky behind the scene: its own, or an equirectangular panorama', ariaHasPopup: 'listbox' },
    pickLabel, el('span', { className: 'scene-chevron', ariaHidden: 'true' }));
  let pickValue = '';
  let ownName = '';
  const setPick = (v: string) => {
    pickValue = v;
    pickLabel.textContent = v === 'scene' ? "Scene's own" : v === 'own' ? ownName : skies.find((k) => k.id === v)?.title ?? '';
  };
  pick.onclick = () => searchMenu(pick, [
    ...(hasOwn() ? [{ value: 'scene', label: "Scene's own", note: `The sky and far surroundings this scene comes with: ${viewer.environmentCount.toLocaleString()} splats`, group: 'This scene' }] : []),
    ...skies.map((k) => ({ value: k.id, label: k.title, group: k.group })),
    ...(ownName ? [{ value: 'own', label: ownName, group: 'Imported' }] : []),
  ], (v) => {
    if (v === 'own') return chosenFile && setSkyFrom(chosenFile);
    if (v === 'scene') return pickSceneSky();
    const k = skies.find((x) => x.id === v)!;
    setSkyFrom(k.url, k.title);
  }, { placeholder: 'Search skies…', current: pickValue, width: 280 });
  const importBtn = el('button', { className: 'small-button', textContent: 'Import…', title: 'Load an equirectangular sky: a Radiance .hdr, or a JPEG / PNG / WebP panorama. You can also drop one on the picture.' });
  importBtn.onclick = () => skyFile.click();
  skyFile.onchange = () => {
    const f = skyFile.files?.[0];
    if (f) setSkyFrom(f);
    skyFile.value = '';
  };
  const note = el('div', { className: 'hint sky-note' });
  const exposureIn = scrubNumber({
    value: viewer.skyOptions.exposure, min: -8, max: 8, step: 0.1, reset: 0, label: 'Exposure',
    format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} EV`,
    onChange: (v) => { viewer.setSkyOptions({ exposure: v }); remember(); },
  });
  const rotationIn = scrubNumber({
    value: viewer.skyOptions.rotation, min: -180, max: 180, step: 1, reset: 0, label: 'Rotation', format: (v) => `${v}°`,
    onChange: (v) => { viewer.setSkyOptions({ rotation: v }); remember(); },
  });
  const hdriRows = el('div', { className: 'sky-rows' },
    note,
    el('div', { className: 'row', title: 'Brightness of the sky, in stops' }, el('label', { textContent: 'Exposure' }), exposureIn.el),
    el('div', { className: 'row', title: 'Turn the sky around the up axis' }, el('label', { textContent: 'Rotation' }), rotationIn.el),
  );
  const skyRows = el('div', { className: 'sky-rows' },
    el('div', { className: 'row wide sky-pick' }, el('label', { textContent: 'Sky' }), pick, importBtn),
    hdriRows,
  );

  // What's picked. 'scene' (the scene's own sky) stands for the colour in a
  // scene without one, and comes back in the next scene that has one.
  // Going back to the colour keeps the sky that was picked, for coming back to it.
  type Choice = 'colour' | 'scene' | 'hdri';
  let choice: Choice = viewer.environmentShown ? 'scene' : 'colour';
  let lastSky: 'scene' | 'hdri' = 'scene';
  let chosen: { src: string | File; label?: string } = { src: skies[0].url, label: skies[0].title };
  let chosenFile: File | null = null;

  // Each scene keeps its own background, colour or sky (which, and its
  // exposure and rotation), in this browser; an imported sky file only for
  // this visit. A scene seen for the first time gets its own sky if it has
  // one, else the paper colour; only a background other than that is kept.
  type SceneSky = { kind: 'colour' } | { kind: 'scene' } | { kind: 'hdri'; id: string; exposure: number; rotation: number };
  const SKY_KEY = 'sploot.scene-skies';
  const stored = (): Record<string, SceneSky> => { try { return JSON.parse(localStorage.getItem(SKY_KEY) ?? '{}'); } catch { return {}; } };
  const fileSkies = new Map<string, { file: File; exposure: number; rotation: number }>();
  let sceneKey = '';
  let applying = false;
  const remember = () => {
    if (!sceneKey || applying) return;
    const { exposure, rotation } = viewer.skyOptions;
    const all = stored();
    fileSkies.delete(sceneKey);
    if (choice === 'hdri' && chosen.src instanceof File) {
      fileSkies.set(sceneKey, { file: chosen.src, exposure, rotation });
      delete all[sceneKey];
    } else if (choice === 'hdri') {
      const id = skies.find((k) => k.url === chosen.src)?.id;
      if (id) all[sceneKey] = { kind: 'hdri', id, exposure, rotation };
    } else if (choice === (hasOwn() ? 'scene' : 'colour')) delete all[sceneKey];  // its default
    else all[sceneKey] = { kind: choice };
    try {
      if (Object.keys(all).length) localStorage.setItem(SKY_KEY, JSON.stringify(all));
      else localStorage.removeItem(SKY_KEY);
    } catch { /* full or private mode */ }
  };
  const hasOwn = () => viewer.environmentCount > 0;
  const shown = (): Choice => (choice === 'scene' && !hasOwn() ? 'colour' : choice);
  const kinds: ['colour' | 'sky', string][] = [['colour', 'Colour'], ['sky', 'Sky']];
  const kindButtons = kinds.map(([k, label]) => {
    const b = el('button', { type: 'button', textContent: label });
    b.setAttribute('role', 'radio');
    b.onclick = () => setKind(k);
    return b;
  });
  const showChoice = () => {
    const s = shown();
    const kind = s === 'colour' ? 'colour' : 'sky';
    kindButtons.forEach((b, i) => b.setAttribute('aria-checked', String(kinds[i][0] === kind)));
    colourRow.hidden = kind !== 'colour';
    skyRows.hidden = kind !== 'sky';
    hdriRows.hidden = s !== 'hdri';
    if (s === 'scene') setPick('scene');
  };
  // The scene's own sky is drawn only when it's the background.
  const useSceneSky = async (on: boolean) => {
    if (viewer.environmentShown === on) return;
    await viewer.showEnvironment(on);
    showStats();
  };
  const setKind = (k: 'colour' | 'sky') => {
    if ((shown() === 'colour') === (k === 'colour')) return;
    if (k === 'sky') {
      if (lastSky === 'scene' && hasOwn()) pickSceneSky();
      else setSkyFrom(chosen.src, chosen.label);
      return;
    }
    choice = 'colour';
    ++loading;
    note.textContent = '';
    showChoice();
    viewer.setSky(null);
    useSceneSky(false);
    remember();
  };
  const pickSceneSky = () => {
    choice = lastSky = 'scene';
    ++loading;
    note.textContent = '';
    showChoice();
    viewer.setSky(null);
    useSceneSky(true);
    remember();
  };

  let loading = 0;
  setSkyFrom = async (src, label) => {
    if (!src) return setKind('colour');
    const id = ++loading;
    chosen = { src, label };
    choice = lastSky = 'hdri';
    if (src instanceof File) {
      chosenFile = src;
      ownName = src.name;
      setPick('own');
    } else {
      setPick(skies.find((k) => k.url === src)?.id ?? pickValue);
    }
    showChoice();
    useSceneSky(false);
    remember();
    note.textContent = 'Loading…';
    try {
      await viewer.setSky(src);
      if (id !== loading) return;
      note.textContent = src instanceof File ? '' : 'CC0, from Poly Haven';
    } catch (e) {
      if (id !== loading) return;
      note.textContent = String((e as Error).message ?? e).replace(/^sploot: /, '');
      await viewer.setSky(null);
    }
  };
  refreshSceneSky = () => showChoice();
  refreshSceneSky();
  // ?sky= picks the first scene's sky (without keeping it for that scene).
  let startSky = skies.find((k) => k.id === params.get('sky'));
  applySceneSky = (key) => {
    if (key === sceneKey) return;  // the same scene again (another level of detail)
    sceneKey = key;
    applying = true;
    try {
      const file = fileSkies.get(key);
      let saved: SceneSky | undefined = stored()[key];
      // Older versions kept a scene's default background too.
      if (saved && saved.kind === (hasOwn() ? 'scene' : 'colour')) {
        const all = stored();
        delete all[key];
        try {
          if (Object.keys(all).length) localStorage.setItem(SKY_KEY, JSON.stringify(all));
          else localStorage.removeItem(SKY_KEY);
        } catch { /* private mode */ }
        saved = undefined;
      }
      const sky = sharedSky ?? (startSky ? { kind: 'hdri' as const, id: startSky.id, exposure: viewer.skyOptions.exposure, rotation: viewer.skyOptions.rotation } : saved);
      sharedSky = undefined;
      startSky = undefined;
      const at = (exposure: number, rotation: number) => {
        viewer.setSkyOptions({ exposure, rotation });
        exposureIn.set(exposure);
        rotationIn.set(rotation);
      };
      if (file) {
        at(file.exposure, file.rotation);
        setSkyFrom(file.file);
      } else if (sky?.kind === 'hdri' && skies.some((k) => k.id === sky.id)) {
        const k = skies.find((x) => x.id === sky.id)!;
        at(sky.exposure, sky.rotation);
        setSkyFrom(k.url, k.title);
      } else if (sky?.kind === 'colour' || !hasOwn()) {
        // (Not through setKind, which does nothing when the colour already shows.)
        choice = 'colour';
        ++loading;
        note.textContent = '';
        showChoice();
        viewer.setSky(null);
        useSceneSky(false);
      } else {
        pickSceneSky();
      }
    } finally {
      applying = false;
    }
  };
  div.append(
    el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Background' }, ...kindButtons),
    colourRow,
    skyRows,
    skyFile,
  );
  shareSky = () => {
    const s = shown();
    if (s !== 'hdri') return { kind: s };
    const id = chosen.src instanceof File ? undefined : skies.find((k) => k.url === chosen.src)?.id;
    return id ? { kind: 'hdri', id, ...viewer.skyOptions } : null;
  };
}

const fmt = (n: number) => (Number.isInteger(n) || Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2));

const syncHooks: (() => void)[] = [];
function sync() {
  const b = viewer.brush;
  for (const [k, scrub] of inputs) scrub.set(b[k as NumKey] ?? 0);
  rules.render();
  sizesInput.value = b.brushSizes.join(', ');
  syncHooks.forEach((f) => f());
}

build();
renderPreviews();
sync();
// Opened with a preset of yours: its look too (but ?simplify= and ?smooth= win).
if (startPreset.value.startsWith(USER)) {
  const look = presetLook(startPreset.value);
  if (params.has('simplify') || params.has('smooth')) look.simplify = getLook().simplify;
  setLook(look);
}

// ---------- Render mode & panel ----------

const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('#mode button')];
function setMode(mode: 'splat' | 'sploot') {
  viewer.setMode(mode);
  for (const b of modeButtons) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  for (const d of brushSections) d.classList.toggle('inactive', mode === 'splat');
}
for (const b of modeButtons) b.onclick = () => setMode(b.dataset.mode as 'splat' | 'sploot');
setMode(viewer.mode);

// The panel is docked at the side: drag its edge to resize it, and the
// button folds it to a rail. Both are remembered across visits.
const PANEL_KEY = 'sploot.panel';
const PANEL_W = 320, PANEL_MIN = 260;
const panelMax = () => Math.max(PANEL_MIN, Math.min(760, window.innerWidth * 0.7));
const panelState: { width: number; collapsed: boolean } = (() => {
  try { return { width: PANEL_W, collapsed: false, ...JSON.parse(localStorage.getItem(PANEL_KEY) ?? '{}') }; } catch { return { width: PANEL_W, collapsed: false }; }
})();
const savePanel = () => { try { localStorage.setItem(PANEL_KEY, JSON.stringify(panelState)); } catch { /* private mode */ } };
const root = document.documentElement;
const collapse = document.getElementById('collapse')!;
const resizer = document.getElementById('panel-resize')!;
function applyPanel() {
  const w = Math.round(Math.min(Math.max(panelState.width, PANEL_MIN), panelMax()));
  root.style.setProperty('--panel-open-w', `${w}px`);
  resizer.setAttribute('aria-valuenow', String(w));
  root.classList.toggle('panel-collapsed', panelState.collapsed);
  collapse.setAttribute('aria-expanded', String(!panelState.collapsed));
  collapse.title = panelState.collapsed ? 'Show the panel' : 'Hide the panel';
  collapse.setAttribute('aria-label', collapse.title);
}
applyPanel();
window.addEventListener('resize', applyPanel);
collapse.onclick = () => {
  panelState.collapsed = !panelState.collapsed;
  applyPanel();
  savePanel();
};
resizer.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  resizer.setPointerCapture(e.pointerId);
  resizer.classList.add('dragging');
  root.classList.add('panel-resizing');
  const move = (m: PointerEvent) => {
    panelState.width = Math.min(Math.max(window.innerWidth - m.clientX, PANEL_MIN), panelMax());
    applyPanel();
  };
  const up = () => {
    resizer.removeEventListener('pointermove', move);
    resizer.classList.remove('dragging');
    root.classList.remove('panel-resizing');
    savePanel();
  };
  resizer.addEventListener('pointermove', move);
  resizer.addEventListener('pointerup', up, { once: true });
  resizer.addEventListener('pointercancel', up, { once: true });
});
resizer.ondblclick = () => { panelState.width = PANEL_W; applyPanel(); savePanel(); };
resizer.onkeydown = (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  panelState.width = Math.min(Math.max(panelState.width + (e.key === 'ArrowLeft' ? 24 : -24), PANEL_MIN), panelMax());
  applyPanel();
  savePanel();
};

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
  if (f && isSkyFile(f)) setSkyFrom(f);
  else if (f) openOwn(f);
});


// ---------- Share links ----------

// Everything that makes the picture, as differences from the defaults (see
// share.ts): the brush and its rules, effects, volumetric, animation,
// cleanup and simplify, Rendering's look settings and the background. Not
// Rendering's speed settings, which suit the device.
const defaultRender: ShareRender = {
  fill: defaultFill, ao: defaultAmbientOcclusion, occlusion: false, colorSampling: true,
  background: { color: '#f3ede2', grain: 0.6 },
};
function shareState() {
  return {
    preset: presets.value || undefined,
    brush: diff(viewer.brush, defaultBrush),
    effects: diff(viewer.effects, []),
    volumetric: diff(viewer.volumetric, defaultVolumetric),
    look: diff(getLook(), defaultLook),
    render: diff(getShareRender(), defaultRender),
    sky: shareSky() ?? undefined,
  };
}
function applyShareState(st: Record<string, unknown>) {
  viewer.setBrush(merge(defaultBrush, st.brush));
  viewer.setEffects(Array.isArray(st.effects) ? st.effects : null);
  viewer.setVolumetric(merge(defaultVolumetric, st.volumetric));
  // The preset it was made from, by name (one of yours only if you have one of that name).
  const p = typeof st.preset === 'string' ? st.preset : '';
  setPresetMenu(p.startsWith(USER) ? (p.slice(USER.length) in userPresets() ? p : '') : p in brushPresets ? p : '');
  sync();
  syncEffects(true);
  syncVolumetric();
  setLook(merge(defaultLook, st.look));
  setShareRender(merge(defaultRender, st.render));
  const sky = st.sky as ShareSky | undefined;
  if (sky && (sky.kind === 'colour' || sky.kind === 'scene' || (sky.kind === 'hdri' && typeof sky.id === 'string'))) sharedSky = sky;
}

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
  q.set('look', await encodeLook(shareState()));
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
  if (st) applyShareState(st);
  else if (look) console.warn('sploot: couldn\'t read the look in this link');
  const url = params.get('url');
  if (url) {
    flip.checked = params.get('up') !== 'y';
    openOwn(url);
  } else {
    showScene(params.get('scene') ?? 'ginkgo');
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
