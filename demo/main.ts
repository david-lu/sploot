import { SplootViewer, type Vec3 } from '../src';
import { scenePicker, type SceneInfo } from './scene-picker';
import { sampleScenes } from './scenes';
import { applyViewParam, buildCameraUI, viewParam } from './camera-ui';
import { decodeLook, readLook, writeLook } from './share';
import { USER, presetLook } from './presets';
import { cleanupSettings } from './cleanup-ui';
import { fullscreenButton, screenshotButton, statusLine } from './stage-buttons';
import { togglePopup } from './popup';
import { defaultLevel, levelCounts, openSource, sourceName, type Source } from './open-scene';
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
// Cleanup and simplify as scenes load (see cleanup-ui.ts); after they change
// the splats, the panel (its rule shares) follows.
const settings = cleanupSettings(viewer, params, () => panel.refresh());

// The status line under the panel: a message, or the strokes drawn of the scene's splats (see stage-buttons.ts).
const statusLineEl = statusLine(viewer, statusEl);
const status = (s: string) => statusLineEl.message(s);
const sceneStatus = () => statusLineEl.count();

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

const scenes = sampleScenes('thumbs/');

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
      cleanup: settings.cleanup(),
      simplify: settings.simplify(),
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
    sceneStatus();
    settings.showStats();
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

let lodParam = params.has('lod') ? Number(params.get('lod')) : null;

/** A streamed scene's levels as chips (the finest with at most 1.5M splats by default), then load it. */
async function loadWithLevels(url: string, title: string, camera?: SceneInfo['camera'], isCurrent = () => true) {
  const counts = await levelCounts(url);
  if (!isCurrent()) return;  // switched away meanwhile
  if (!counts) {
    picker.setLevels(null, 0, () => {});
    load(url, camera, title);
    return;
  }
  // The finest of at most 1.5M splats, else the coarsest; one the GPU can't draw isn't offered.
  const max = viewer.gpuMaxSplats;
  const auto = defaultLevel(counts, max);
  const lod = lodParam !== null && lodParam >= 0 && lodParam < counts.length && counts[lodParam] <= max ? lodParam : auto;
  lodParam = null;  // only for the first scene
  // Another level keeps the current view.
  picker.setLevels(counts.map((count, i) => ({ count, auto: i === auto, tooMany: count > max })), lod,
    (i) => load(url, undefined, title, { lod: i, fit: false }));
  load(url, camera, title, { lod });
}

/** A file or URL of the user's own (or a link to a scene on SuperSplat, Polycam, Hugging Face or GitHub: see open-scene.ts). */
async function openOwn(src: string | File) {
  panel.sceneLoading();
  sceneSrc = typeof src === 'string' ? { url: src } : null;
  sceneBackground = null;
  const token = ++ownToken;
  const name = sourceName(src);
  picker.own(name);
  picker.setLevels(null, 0, () => {});
  status('');
  if (typeof src === 'string') loading.show(`Finding ${name}…`);
  let found: Source;
  try {
    found = await openSource(src, viewer.canvas.clientWidth / Math.max(viewer.canvas.clientHeight, 1));
  } catch (e) {
    if (token !== ownToken) return;
    status(`Couldn't open ${typeof src === 'string' ? src : src.name}: ${(e as Error).message}`);
    loading.error(`Couldn't open ${typeof src === 'string' ? src : src.name}: ${(e as Error).message}`);
    return;
  }
  if (token !== ownToken) return;
  // A site that says which way is up sets it for its scene only.
  if (found.up) {
    flip.checked = found.up === '-y';
    flipBySite = true;
  } else if (flipBySite) {
    flip.checked = true;
    flipBySite = false;
  }
  if (found.fov) viewer.controls.fov = found.fov;
  sceneBackground = found.background;
  picker.own(found.name);
  if (typeof found.src === 'string') await loadWithLevels(found.src, found.name, found.camera, () => token === ownToken);
  else load(found.src, undefined, found.name);
}
let ownToken = 0;
let flipBySite = false;  // the Y-down box was set by a site (SuperSplat, Polycam), not by you

/** Show a sample scene, in the look it comes with (if it has one) unless `ownLook` (a link's look wins). */
async function showScene(id: string, ownLook = false) {
  panel.sceneLoading();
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

buildAbout();
// The panel's visual sections (see visual-panel.ts), with Cleanup &
// simplify between Background and Rendering, and Stats at the end.
let cleanup!: ReturnType<typeof settings.build>;
const panel = buildVisualPanel({
  viewer,
  controls: controlsEl,
  modeButtons: [...document.querySelectorAll<HTMLButtonElement>('#mode button')],
  fps,
  preset: start.value,
  params,
  afterBackground: (section) => { cleanup = settings.build(section('Cleanup & simplify', false, false)); },
  look: { get: () => cleanup.get(), set: (l) => cleanup.set(l) },
  onSplatsChanged: settings.drawStats,
  // A settings file carries the Camera menu's settings too (see camera-ui.ts).
  settings: { get: () => ({ camera: cameraUI.getSettings() }), apply: (st) => cameraUI.applySettings(st.camera) },
});
const cameraUI = buildCameraUI(viewer, document.getElementById('camera-panel')!, el, resetView, openSections.Camera ?? false, (on) => rememberOpen('Camera', on));
panel.section('Stats', false, false).append(settings.stats);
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
  const files = [...e.dataTransfer?.files ?? []];
  const f = files[0];
  if (f && /\.abr$/i.test(f.name)) panel.importAbr(files.filter(file => /\.abr$/i.test(file.name)));
  else if (f && /\.json$/i.test(f.name)) void panel.importSettings(f);  // a settings file (Export settings)
  else if (f && isSkyFile(f)) panel.setSkyFrom(f);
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
  await writeLook(u, panel.shareState());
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
  const look = readLook(new URL(location.href));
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


// ---------- Full screen and screenshot (see stage-buttons.ts) ----------

fullscreenButton(document.getElementById('fullscreen') as HTMLButtonElement);
screenshotButton(document.getElementById('screenshot') as HTMLButtonElement, viewer, () => sceneName);
