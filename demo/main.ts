import { requestWebGPU, SplootViewer } from '../src';
import stageHtml from './stage.html?raw';
import { sceneSession } from './scene-session';
import { sampleScenes } from './scenes';
import { buildCameraUI } from './camera-ui';
import { decodeLook, readLook, writeLook } from './share';
import { USER, presetLook } from './presets';
import { simplifySettings } from './simplify-ui';
import { viewerFullscreen, screenshotButton, statusLine } from './stage-buttons';
import { togglePopup } from './popup';
import { buildVisualPanel, dockPanel, el, frameRate, isSkyFile, openSections, rememberOpen, rendererChoice, startPreset } from './visual-panel';

document.body.insertAdjacentHTML('afterbegin', stageHtml);
document.querySelector<HTMLImageElement>('#about .logo')!.src = document.querySelector<HTMLLinkElement>('link[rel=icon]')!.href;
const stage = document.getElementById('stage')!;
const statusEl = document.getElementById('status')!;
const controlsEl = document.getElementById('controls')!;
const params = new URLSearchParams(location.search);

// Decode before registering drop and picker handlers so a delayed link
// cannot replace a user's subsequent selection.
const look = readLook(new URL(location.href));
const shared = look ? await decodeLook(look) : null;

const start = startPreset(params.get('preset'));
const renderer = rendererChoice(params, 'webgpu');

const viewer = new SplootViewer({
  container: stage,
  webgpu: renderer.requested === 'webgpu' ? await requestWebGPU() : null,
  brush: start.brush,
  mode: params.get('mode') === 'splat' ? 'splat' : 'sploot',
});
(window as unknown as { viewer: SplootViewer }).viewer = viewer;
const settings = simplifySettings(viewer, params, () => panel.refresh());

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

const mesh = document.body.hasAttribute('data-mesh')
  ? (await import('../mesh/page')).meshPage(viewer, () => panel.getLook(), settings.showStats, loading.error.bind(loading))
  : undefined;
const scenes = mesh?.scenes ?? sampleScenes('thumbs/');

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
    mesh ? p('Choose a model or drop a GLB, glTF or OBJ. Drag to orbit and scroll to zoom. Compare the paint, mesh and outlines in the Mesh section.')
      : p('Pick a scene at the top left or drop in a .ply, .splat, .spz or SOG file. A preset sets the look and the sections below change it.'),
    p((mesh ? '' : 'Drag to look around. ') + 'Use WASD or the arrows to move. Press Tab or F for fullscreen mouse look. The Camera menu at the bottom left has the rest.'),
    p(mesh ? link('../', 'Open the Gaussian splat viewer') : link('./mesh/', 'Paint a 3D mesh')),
    el('div', { className: 'about-links' }, github, link('https://david-lu.com', 'david-lu.com')));
  if (mesh) about.lastElementChild!.before(mesh.credits());
  const button = document.getElementById('about') as HTMLButtonElement;
  button.onclick = () => togglePopup(button, el('div', { className: 'help-pop', role: 'dialog', ariaLabel: 'sploot' }, about), { width: 300 });
}

buildAbout();
// The panel's visual sections (see visual-panel.ts), with Simplify between Background and Rendering, and Stats at the end.
let simplifyUI!: ReturnType<typeof settings.build>;
const panel = buildVisualPanel({
  viewer,
  renderer,
  shareLink,
  controls: controlsEl,
  modeButtons: [...document.querySelectorAll<HTMLButtonElement>('#mode button')],
  fps,
  preset: start.value,
  params,
  afterBackground: (section) => { simplifyUI = settings.build(section('Simplify', false, false)); },
  look: { get: () => simplifyUI.get(), set: (l, prepared) => simplifyUI.set(l, prepared) },
  onSplatsChanged: settings.drawStats,
  // A settings file carries the Camera menu's settings too (see camera-ui.ts).
  settings: {
    get: () => ({ camera: cameraUI.getSettings(), mesh: mesh?.options }),
    apply: (st) => { cameraUI.applySettings(st.camera); mesh?.apply(st.mesh); },
  },
});
mesh?.build(panel.section);
const session = sceneSession({
  viewer, panel, settings, scenes, mesh,
  start(name) {
    status('');
    loading.show(`Loading ${name}…`);
  },
  progress(name, l, t) {
    if (t && l >= t) loading.show(`Preparing ${name}…`);
    else if (t) loading.show(`Loading ${name}…`, l / t, `${Math.round((l / t) * 100)}% · ${(l / 1e6).toFixed(1)} of ${(t / 1e6).toFixed(1)} MB`);
    else loading.show(`Loading ${name}…`, null, `${(l / 1e6).toFixed(1)} MB`);
  },
  ready() { loading.hide(); sceneStatus(); },
  failed(name, message) {
    status(message);
    loading.error(`Couldn't load ${name}: ${message}`);
  },
});
document.getElementById('scene-slot')!.replaceWith(session.el);
session.el.querySelector('.scene-own')!.append(el('a', {
  href: mesh ? '../' : './mesh/', textContent: mesh ? 'Open Gaussian splats' : 'Paint a 3D mesh', className: 'tip',
}));
const cameraUI = buildCameraUI(viewer, document.getElementById('camera-panel')!, el, session, openSections.Camera ?? false, (on) => rememberOpen('Camera', on));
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
  else if (f) void session.open(f);
});


// ---------- Share links ----------

// A link carries the scene, the view and everything that makes the picture
// (the panel's shareState, see visual-panel.ts).

/** A link to this scene, from this view, with every setting: false if the scene is a file of yours (the link has the rest). */
async function shareLink(u = new URL(location.pathname, location.origin)): Promise<{ url: string; withScene: boolean }> {
  const withScene = session.writeView(u.searchParams);
  await writeLook(u, { ...panel.shareState(), mesh: mesh?.options });
  return { url: u.href, withScene };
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

if (shared) {
  panel.applyShareState(shared);
  mesh?.apply(shared.mesh);
}
else if (look) console.warn("sploot: couldn't read the look in this link");
void session.initial(params, mesh ? scenes[0].id : 'utrecht', !!shared || params.get('preset') === start.value);

// ---------- Full screen and screenshot (see stage-buttons.ts) ----------

viewerFullscreen(document.getElementById('fullscreen') as HTMLButtonElement, viewer);
screenshotButton(document.getElementById('screenshot') as HTMLButtonElement, viewer, () => session.name ?? 'sploot');
