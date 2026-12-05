/**
 * The monet game: walk (and run, and jump) a character through a painted
 * scene, from behind it or through its eyes.
 */
import { brushPresets } from 'sploot';
import { MonetViewer, type CameraView } from './viewer';

interface Scene {
  id: string;
  title: string;
  url: string;
  camera: { target: [number, number, number]; distance: number; yaw: number; pitch: number };
  fov?: number;
}

// The sploot demo's sample scenes that are good to walk in (all Y-down).
const scenes: Scene[] = [
  {
    id: 'ginkgo', title: 'Ginkgo grove',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/3c4333c9/v1/lod-meta.json',
    camera: { target: [5.6717, -2.2739, -7.9189], distance: 8.1215, yaw: 0.224, pitch: -0.01552 },
  },
  {
    id: 'calico', title: 'Calico Tanks trail',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/19312f07/v1/lod-meta.json',
    camera: { target: [39.386, -0.797, 0.554], distance: 9, yaw: 1.5359, pitch: -0.0243 }, fov: 60,
  },
  {
    id: 'beach', title: 'Ko Yao Yai beach',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/106d9869/v1/lod-meta.json',
    camera: { target: [-2.552, -2.8171, -5.4628], distance: 4.8711, yaw: 2.7523, pitch: 0.0185 }, fov: 55,
  },
  {
    id: 'jerash', title: 'Jerash forum',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/8e2a4194/v1/lod-meta.json',
    camera: { target: [-41.3916, -4.5502, -65.8402], distance: 3.4641, yaw: 0.2083, pitch: -0.3517 }, fov: 70,
  },
];

const params = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const viewer = new MonetViewer({
  container: $('stage'),
  brush: params.get('style') ?? 'impressionist',
  view: params.get('view') === 'first' ? 'first' : 'third',
});
(window as unknown as { viewer: MonetViewer }).viewer = viewer;
viewer.setPhysics(true);
// A rigged glTF character instead of the hiker: ?model=/path/to/model.glb
const modelUrl = params.get('model');
if (modelUrl) viewer.loadCharacter(modelUrl).catch((e) => console.error(`monet: couldn't load ${modelUrl}:`, e));

// --- Status: the collision building, or no floor to stand on.
const toast = $('toast');
let toastTimer = 0;
const showToast = (text: string | null, ms = 0) => {
  clearTimeout(toastTimer);
  toast.hidden = !text;
  toast.textContent = text ?? '';
  if (text && ms) toastTimer = window.setTimeout(() => (toast.hidden = true), ms);
};
viewer.onCollision = (g) => {
  if (!g) return showToast('Building the collision…');
  if (viewer.physics.enabled && !viewer.physics.eyeHeight) showToast('No floor under the camera: move over one, then turn Physics off and on', 6000);
  else showToast(`Collision ready in ${(g.stats.ms / 1000).toFixed(1)} s`, 2000);
};

// --- Scenes and styles.
const loading = $('loading');
const scenePick = $<HTMLSelectElement>('scene');
for (const s of scenes) scenePick.append(new Option(s.title, s.id));
let loadId = 0;
async function showScene(id: string) {
  const s = scenes.find((x) => x.id === id) ?? scenes[0];
  scenePick.value = s.id;
  const my = ++loadId;
  viewer.controls.fov = ((s.fov ?? 50) * Math.PI) / 180;
  loading.hidden = false;
  loading.textContent = `Loading ${s.title}…`;
  try {
    await viewer.load(s.url, {
      up: [0, -1, 0],
      onProgress: (l, t) => {
        if (my === loadId) loading.textContent = t ? `Loading ${s.title}… ${Math.round((l / t) * 100)}%` : `Loading ${s.title}…`;
      },
    });
    if (my !== loadId) return;
    viewer.controls.set({ ...s.camera, roll: 0 });
    viewer.controls.speed = viewer.suggestedSpeed();
    loading.hidden = true;
  } catch (e) {
    if (my !== loadId) return;
    loading.textContent = `Couldn't load ${s.title}: ${(e as Error).message}`;
  }
}
scenePick.onchange = () => {
  const url = new URL(location.href);
  url.searchParams.set('scene', scenePick.value);
  history.replaceState(null, '', url);
  void showScene(scenePick.value);
};

const stylePick = $<HTMLSelectElement>('style');
for (const name of Object.keys(brushPresets)) stylePick.append(new Option(name.replace(/([A-Z])/g, ' $1').toLowerCase(), name));
stylePick.value = params.get('style') ?? 'impressionist';
stylePick.onchange = () => viewer.setBrush(stylePick.value);

// --- Camera and physics.
const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
const setView = (v: CameraView) => {
  viewer.view = v;
  viewButtons.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.view === v)));
};
viewButtons.forEach((b) => (b.onclick = () => setView(b.dataset.view as CameraView)));
setView(viewer.view);
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement | null;
  if (e.code !== 'KeyV' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || t?.closest?.('input, select, textarea')) return;
  setView(viewer.view === 'third' ? 'first' : 'third');
});

const physicsOn = $<HTMLInputElement>('physics');
physicsOn.onchange = () => {
  viewer.setPhysics(physicsOn.checked);
  if (!physicsOn.checked) showToast(null);
  else if (viewer.collision && !viewer.physics.eyeHeight) showToast('No floor under the camera: move over one, then turn Physics off and on', 6000);
};
const showCollision = $<HTMLInputElement>('show-collision');
showCollision.onchange = () => (viewer.showCollision = showCollision.checked);
const size = $<HTMLInputElement>('size'), sizeOut = $<HTMLOutputElement>('size-out');
size.oninput = () => {
  viewer.bodySize = Math.exp(Number(size.value));
  sizeOut.textContent = `${viewer.bodySize.toFixed(viewer.bodySize < 10 ? 1 : 0)}×`;
};
// (Keys go to the picture, not to whichever control was last clicked.)
for (const el of document.querySelectorAll<HTMLElement>('#hud-controls button, #hud-controls input, #hud-top select')) {
  el.addEventListener('change', () => el.blur());
  el.addEventListener('click', () => { if (el.tagName === 'BUTTON') el.blur(); });
}

// --- The pose blend, for watching the mechanics.
const blendEl = $('blend');
const bar = (w: number) => '█'.repeat(Math.round(w * 10)).padEnd(10, '·');
setInterval(() => {
  const s = viewer.character.state, h = viewer.physics.eyeHeight;
  blendEl.textContent = [
    `stand ${bar(s.idle)} ${s.idle.toFixed(2)}`,
    `walk  ${bar(s.walk)} ${s.walk.toFixed(2)}`,
    `run   ${bar(s.run)} ${s.run.toFixed(2)}`,
    `air   ${bar(s.air)} ${s.air.toFixed(2)}`,
    `land  ${bar(s.land)} ${s.land.toFixed(2)}`,
    `speed ${h ? (s.speed / h).toFixed(2) + ' eye heights/s' : '–'}`,
  ].join('\n');
}, 100);

void showScene(params.get('scene') ?? 'ginkgo');
