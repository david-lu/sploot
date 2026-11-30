import {
  SplootViewer,
  brushPresets,
  type BrushSettings,
  type Vec3,
} from '../src';
import { renderPreviews } from './brush-picker';
import { ruleEditor } from './rule-editor';
import { buildEffectsUI } from './effects-ui';
import { scenePicker, type SceneInfo } from './scene-picker';
import { applyViewParam, buildCameraUI } from './camera-ui';
import { USER, deleteUserPreset, resolvePreset, saveUserPreset, userPresets } from './presets';

const stage = document.getElementById('stage')!;
const statusEl = document.getElementById('status')!;
const controlsEl = document.getElementById('controls')!;
const params = new URLSearchParams(location.search);

const startPreset = (() => {
  const v = params.get('preset') ?? 'mixed';
  const b = resolvePreset(v);
  return b && (typeof b !== 'string' || b in brushPresets) ? { value: v, brush: b } : { value: 'mixed', brush: 'mixed' };
})();

const viewer = new SplootViewer({
  container: stage,
  brush: startPreset.brush,
  mode: params.get('mode') === 'splat' ? 'splat' : 'sploot',
});
(window as unknown as { viewer: SplootViewer }).viewer = viewer;

function status(s: string) {
  statusEl.textContent = s;
}

// Public captures. The train yard is from the antimatter15/splat sample set; all are Y-down.
const HF = 'https://huggingface.co/cakewalk/splat-data/resolve/main/';
const scenes: SceneInfo[] = [
  { id: 'train', title: 'Train yard', credit: 'antimatter15', size: '33 MB', url: HF + 'train.splat', camera: { target: [0, 0, 0], distance: 5, yaw: 0.7, pitch: 0.05 } },
  // "[SeoulForest] Ginkgo Tree" by Hyungbok Lee, on SuperSplat (superspl.at/scene/3c4333c9).
  // Streamed SOG, in 4 levels of detail (0.6M-5M splats); 1.25M by default.
  { id: 'ginkgo', title: 'Ginkgo tree', credit: 'Hyungbok Lee · SuperSplat', url: 'https://d28zzqy0iyovbz.cloudfront.net/3c4333c9/v1/lod-meta.json' },
  // "Vals 4/5, Graubünden, Switzerland" on SuperSplat (superspl.at/scene/99235139).
  // Streamed SOG, in 5 levels of detail (0.75M-12M splats); 1.5M by default. The camera is
  // where SuperSplat's own viewer starts (its camera animation's first key;
  // SuperSplat shows the data turned 180° about z, so x and y flip here).
  {
    id: 'vals',
    title: 'Vals, Switzerland',
    credit: 'SuperSplat',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/99235139/v1/lod-meta.json',
    camera: { target: [-6.131, -3.756, -14.344], distance: 9, yaw: 1.1792, pitch: -0.0498 },
    fov: 75,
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
  loadAbort?.abort();
  const abort = (loadAbort = new AbortController());
  status(`Loading ${name}…`);
  try {
    const data = await viewer.load(src, {
      up,
      cleanup: cleanupOpts(),
      simplify: simplifyOpts(),
      signal: abort.signal,
      ...more,
      onProgress: (l, t) => status(`Loading ${name}… ${t ? Math.round((l / t) * 100) + '%' : (l / 1e6).toFixed(1) + ' MB'}`),
    });
    home = { camera, fov: viewer.controls.fov };
    if (camera) viewer.controls.set({ ...camera, roll: 0 });
    else viewer.controls.set({ roll: 0 });
    // A view from a link (?cam=), for the first scene only.
    if (camParam && applyViewParam(viewer, camParam)) camParam = null;
    status(`${name} · ${data.count.toLocaleString()} splats`);
    showStats();
    // A picture of a sample scene for the scene list, once it has settled.
    const id = picker.current();
    if (id && typeof src === 'string') {
      setTimeout(async () => {
        if (abort.signal.aborted || picker.current() !== id) return;
        picker.saveThumb(id, await viewer.snapshot('image/jpeg'));
      }, 1500);
    }
  } catch (e) {
    if (!abort.signal.aborted) status(String((e as Error).message ?? e));
  }
}

let cleanupOn = true;
let bleed = 0.5;
let floaters: 'keep' | 'background' | 'remove' = 'remove';
const cleanupOpts = () => (cleanupOn ? { bleed, floaters } : false);
let simplifyAmount = Number(params.get('simplify') ?? 0);
let colorTolerance = 0.15;
const simplifyOpts = () => ({ amount: simplifyAmount, colorTolerance });

// What cleanup and simplify did, in the collapsible Stats section.
let statsEl: HTMLElement | null = null;
function showStats() {
  rules?.refreshShares();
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
  if (m) rows.push(['Merged', `${n(m.input)} → ${n(m.output)}`], ['Merge time', `${m.ms} ms`]);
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

/** A file or URL of the user's own: no levels to pick (the viewer's default). */
function openOwn(src: string | File) {
  const name = typeof src === 'string' ? decodeURIComponent(src.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? src) : src.name;
  picker.own(name);
  picker.setLevels(null, 0, () => {});
  load(src, undefined, name);
}

async function showScene(id: string) {
  const sc = scenes.find((x) => x.id === id) ?? scenes[0];
  picker.select(sc.id);
  flip.checked = true;
  viewer.controls.fov = ((sc.fov ?? 50) * Math.PI) / 180;
  const counts = await levelCounts(sc.url);
  if (picker.current() !== sc.id) return;  // switched away meanwhile
  if (!counts) {
    picker.setLevels(null, 0, () => {});
    load(sc.url, sc.camera, sc.title);
    return;
  }
  const auto = Math.max(counts.findIndex((n) => n <= DEFAULT_MAX_SPLATS), 0);
  const lod = lodParam !== null && lodParam >= 0 && lodParam < counts.length ? lodParam : auto;
  lodParam = null;  // only for the first scene
  // Another level keeps the current view.
  picker.setLevels(counts.map((count, i) => ({ count, auto: i === auto })), lod,
    (i) => load(sc.url, undefined, sc.title, { lod: i, fit: false }));
  load(sc.url, sc.camera, sc.title, { lod });
}

// ---------- Controls ----------

type NumKey = { [K in keyof BrushSettings]-?: NonNullable<BrushSettings[K]> extends number ? K : never }[keyof BrushSettings];
interface Slider { key: NumKey; label: string; min: number; max: number; step: number }

const groups: { title: string; sliders: Slider[] }[] = [
  {
    // Each brush's size, angle, jitter, colour and paint are in its own
    // settings (Brush section); these hold for every stroke.
    title: 'Stroke limits',
    sliders: [
      { key: 'minWidth', label: 'Min width px', min: 0.5, max: 20, step: 0.5 },
      { key: 'maxWidth', label: 'Max width px', min: 2, max: 300, step: 1 },
      { key: 'maxLength', label: 'Max length px', min: 10, max: 1000, step: 5 },
      { key: 'minAspect', label: 'Min aspect', min: 1, max: 12, step: 0.1 },
      { key: 'thinning', label: 'Thin tiny strokes', min: 0, max: 1, step: 0.05 },
    ],
  },
];

const inputs = new Map<string, { input: HTMLInputElement; out?: HTMLOutputElement }>();

let presetSelect!: HTMLSelectElement;
let rules!: ReturnType<typeof ruleEditor>;
let sizesInput!: HTMLInputElement;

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
  d.addEventListener('toggle', () => {
    if (d.open) requestAnimationFrame(() => d.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    openSections[title] = d.open;
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(openSections)); } catch { /* private mode */ }
  });
  if (brush) brushSections.push(d);
  controlsEl.append(d);
  return body;
}

function build() {
  const style = section('Brush', true, true);
  presetSelect = el('select');
  const savePreset = el('button', { type: 'button', className: 'small-button', textContent: 'Save', title: 'Save the brush as it is now as one of your presets (kept in this browser)' });
  const deletePreset = el('button', { type: 'button', className: 'small-button', textContent: 'Delete', title: 'Delete this preset of yours' });
  // The menu: the built-in presets, then yours.
  const fillPresets = (value: string) => {
    const built = el('optgroup', { label: 'Built-in' });
    for (const name of Object.keys(brushPresets)) built.append(el('option', { value: name, textContent: name }));
    const yours = el('optgroup', { label: 'Yours' });
    for (const name of Object.keys(userPresets()).sort()) yours.append(el('option', { value: USER + name, textContent: name }));
    presetSelect.replaceChildren(el('option', { value: '', textContent: '(unsaved)', hidden: true }), built, ...(yours.children.length ? [yours] : []));
    presetSelect.value = value;
    deletePreset.disabled = !presetSelect.value.startsWith(USER);
  };
  presetSelect.onchange = () => {
    const b = resolvePreset(presetSelect.value);
    if (!b) return fillPresets('');
    viewer.setBrush(b);
    deletePreset.disabled = !presetSelect.value.startsWith(USER);
    sync();
  };
  savePreset.onclick = () => {
    const current = presetSelect.value.startsWith(USER) ? presetSelect.value.slice(USER.length) : '';
    const name = prompt('Save this brush as a preset named:', current)?.trim();
    if (!name) return;
    if (name !== current && name in userPresets() && !confirm(`Replace your preset "${name}"?`)) return;
    if (!saveUserPreset(name, viewer.brush)) return void alert('Couldn\'t save: this browser isn\'t keeping data for the page.');
    fillPresets(USER + name);
  };
  deletePreset.onclick = () => {
    const v = presetSelect.value;
    if (!v.startsWith(USER) || !confirm(`Delete your preset "${v.slice(USER.length)}"? The brush stays as it is.`)) return;
    deletePreset.disabled = true;
    deleteUserPreset(v.slice(USER.length));
    fillPresets('');
  };
  fillPresets(startPreset.value);
  rules = ruleEditor(viewer);
  sizesInput = el('input', { type: 'text', placeholder: 'continuous, e.g. 2, 6, 18' });
  sizesInput.onchange = () => {
    const sizes = sizesInput.value.split(/[\s,]+/).map(Number).filter((n) => n > 0).slice(0, 8);
    viewer.setBrush({ brushSizes: sizes });
  };
  style.append(
    el('div', { className: 'row wide' }, el('label', { textContent: 'Preset' }), el('div', { className: 'preset-line' }, presetSelect, savePreset, deletePreset)),
    rules.el,
    el('div', { className: 'row wide' }, el('label', { textContent: 'Brush set px', title: 'Snap every stroke to one of these widths' }), sizesInput),
  );

  for (const g of groups) {
    const div = section(g.title, false, true);
    for (const s of g.sliders) {
      const input = el('input', { type: 'range', min: String(s.min), max: String(s.max), step: String(s.step) });
      const out = el('output');
      input.oninput = () => {
        viewer.setBrush({ [s.key]: Number(input.value) });
        out.textContent = fmt(Number(input.value));
      };
      inputs.set(s.key, { input, out });
      div.append(el('div', { className: 'row' }, el('label', { textContent: s.label }), input, out));
    }
  }

  buildEffectsUI(viewer, section, el);
  buildCameraUI(viewer, section('Camera', false, false), el, resetView);

  const paper = section('Paper', false, false);
  const scene = section('Cleanup & simplify', false, false);
  const bg = el('input', { type: 'color', value: '#f3ede2' });
  bg.oninput = () => {
    viewer.setBackground(bg.value);
    document.body.style.background = bg.value;
  };
  const grain = el('input', { type: 'range', min: '0', max: '1', step: '0.01', value: String(viewer.grain) });
  grain.oninput = () => viewer.setBackground(bg.value, Number(grain.value));
  const clean = el('input', { type: 'checkbox', checked: true });
  clean.onchange = () => { cleanupOn = clean.checked; recleanup(); };
  const bleedIn = el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(bleed) });
  bleedIn.onchange = () => { bleed = Number(bleedIn.value); recleanup(); };
  const floatSel = el('select');
  for (const f of ['remove', 'background', 'keep']) floatSel.append(el('option', { value: f, textContent: f === 'background' ? 'push behind' : f }));
  floatSel.onchange = () => { floaters = floatSel.value as typeof floaters; recleanup(); };
  const simp = el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(simplifyAmount) });
  const simpOut = el('output', { textContent: simplifyAmount.toFixed(2) });
  simp.oninput = () => (simpOut.textContent = Number(simp.value).toFixed(2));
  simp.onchange = () => { simplifyAmount = Number(simp.value); resimplify(); };
  const tol = el('input', { type: 'range', min: '0.02', max: '0.6', step: '0.01', value: String(colorTolerance) });
  const tolOut = el('output', { textContent: colorTolerance.toFixed(2) });
  tol.oninput = () => (tolOut.textContent = Number(tol.value).toFixed(2));
  tol.onchange = () => { colorTolerance = Number(tol.value); resimplify(); };
  const motion = el('input', { type: 'checkbox', checked: viewer.motionPixelRatio !== null });
  motion.onchange = () => (viewer.motionPixelRatio = motion.checked ? 1 : null);
  // Paper the strokes leave bare in small gaps can be filled with the colours around it.
  type FillKey = 'fillGaps' | 'fillOpacity' | 'fillSpread' | 'fillSoftness' | 'fillTexture';
  const fillRows: HTMLElement[] = [];
  const fillSlider = (key: FillKey, label: string, min: number, max: number, step: number, title: string) => {
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(viewer.brush[key] ?? 0) });
    const out = el('output', { textContent: fmt(viewer.brush[key] ?? 0) });
    input.oninput = () => {
      viewer.setBrush({ [key]: Number(input.value) });
      out.textContent = fmt(Number(input.value));
      fillState();
    };
    inputs.set(key, { input, out });
    const row = el('div', { className: 'row', title }, el('label', { textContent: label }), input, out);
    if (key !== 'fillGaps') fillRows.push(row);
    return row;
  };
  const fillState = () => fillRows.forEach((r) => r.classList.toggle('inactive', !(viewer.brush.fillGaps ?? 0)));
  const fillGroup = el('div', { className: 'fill-group' },
    fillSlider('fillGaps', 'Fill gaps px', 0, 160, 1, 'Fill bare paper between strokes, in gaps up to this many px across, with the average of the colours around it. Larger empty areas stay paper. Sploot mode only.'),
    fillSlider('fillOpacity', 'Opacity', 0, 1, 0.01, 'How much the fill covers: below 1 the paper shows through, like a thin wash'),
    fillSlider('fillSpread', 'Colour spread', 0.25, 3, 0.05, 'How far around a gap its colours are averaged, × the gap size: less keeps more local colour, more blends smoother'),
    fillSlider('fillSoftness', 'Soft edge', 0, 1, 0.01, 'Feather where the fill meets bare paper'),
    fillSlider('fillTexture', 'Texture', 0, 1, 0.01, 'Break the fill up with a grainy, scumbled texture'));
  fillState();
  syncHooks.push(fillState);
  paper.append(
    el('div', { className: 'row wide' }, el('label', { textContent: 'Colour' }), bg),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Grain' }), grain),
    fillGroup,
  );
  section('Rendering', false, false).append(
    el('label', { className: 'check', title: 'On high-DPI screens, render at 1× while the camera moves and sharpen when it stops. Faster on big scenes.' },
      motion, 'Lower resolution while moving'),
  );
  scene.append(
    el('div', { className: 'row', title: 'Merge nearby, similar splats into fewer, bigger ones' }, el('label', { textContent: 'Simplify' }), simp, simpOut),
    el('div', { className: 'row', title: 'How different in colour splats may be and still merge' }, el('label', { textContent: 'Merge colour tol.' }), tol, tolOut),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Cleanup', title: 'Draw sky/background, bleed and floaters behind the foreground' }), clean),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Sky bleed' }), bleedIn),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Floaters' }), floatSel),
  );

  statsEl = el('dl', { className: 'stats' });
  section('Stats', false, false).append(statsEl);
}


const fmt = (n: number) => (Number.isInteger(n) || Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2));

const syncHooks: (() => void)[] = [];
function sync() {
  const b = viewer.brush;
  for (const [k, { input, out }] of inputs) {
    const v = b[k as NumKey] ?? 0;
    input.value = String(v);
    if (out) out.textContent = fmt(v);
  }
  rules.render();
  sizesInput.value = b.brushSizes.join(', ');
  syncHooks.forEach((f) => f());
}

build();
renderPreviews();
sync();

// ---------- Render mode & panel ----------

const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('#mode button')];
function setMode(mode: 'splat' | 'sploot') {
  viewer.setMode(mode);
  for (const b of modeButtons) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  for (const d of brushSections) d.classList.toggle('inactive', mode === 'splat');
}
for (const b of modeButtons) b.onclick = () => setMode(b.dataset.mode as 'splat' | 'sploot');
setMode(viewer.mode);
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  // (Flying or walking, S moves the camera back.)
  if (e.key.toLowerCase() !== 's' || viewer.controls.mode !== 'orbit' || e.metaKey || e.ctrlKey || e.altKey || t.matches('input[type=text], input:not([type]), select, textarea')) return;
  setMode(viewer.mode === 'splat' ? 'sploot' : 'splat');
});

const panel = document.getElementById('panel')!;
const collapse = document.getElementById('collapse')!;
collapse.onclick = () => {
  const c = panel.classList.toggle('collapsed');
  collapse.setAttribute('aria-expanded', String(!c));
  collapse.title = c ? 'Show the panel' : 'Hide the panel';
};

// ---------- Loading ----------

flip.onchange = () => {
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
  if (f) openOwn(f);
});


const url = params.get('url');
if (url) {
  flip.checked = params.get('up') !== 'y';
  openOwn(url);
} else {
  showScene(params.get('scene') ?? 'train');
}

