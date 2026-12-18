import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { snapshot } from './adapter';
import { Renderer } from './renderer';
import { brush, fromFile, studio, terrace, type Study } from './studies';
import type { Style } from './scene';

const canvas = document.querySelector('canvas')!;
const control = (id: string) => document.getElementById(id) as HTMLInputElement;
const status = document.getElementById('status')!;
const stats = document.getElementById('stats')!;
const scene = document.querySelector<HTMLSelectElement>('#scene')!;
const camera = new T.PerspectiveCamera(45, 1, 0.05, 420);
camera.coordinateSystem = T.WebGPUCoordinateSystem;
const orbit = new OrbitControls(camera, canvas);
orbit.minDistance = 0.2;
orbit.maxDistance = 110;
const style: Style = {
  cloudShadow: [0.52, 0.48, 0.98],
  cloudHalfTone: [1.0, 0.52, 0.67],
  cloudLight: [1.0, 0.74, 0.39],
  paint: 0.85,
  bounce: true,
  haze: 0,
  exposure: 0.84,
  view: 'beauty',
};

let request = 0,
  loop = 0;
let renderer: Renderer, study: Study;
function resize() {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  const ratio = Math.min(devicePixelRatio, Math.sqrt(1_600_000 / Math.max(1, w * h)));
  canvas.width = Math.max(1, Math.round(w * ratio));
  canvas.height = Math.max(1, Math.round(h * ratio));
  camera.aspect = canvas.width / canvas.height;
  camera.updateProjectionMatrix();
  redraw();
}
new ResizeObserver(resize).observe(canvas);

function reset() {
  if (!study) return;
  const overlook = scene.value === 'terrace' && control('overlook').checked;
  if (overlook) camera.position.set(13, 11, -8);
  else camera.position.set(...study.camera.eye);
  camera.fov = study.camera.fov;
  camera.updateProjectionMatrix();
  if (overlook) orbit.target.set(-5, 1, -27);
  else orbit.target.set(...study.camera.aim);
  orbit.update();
  redraw();
}
function frame() {
  const az = T.MathUtils.degToRad(+control('sun').value);
  const el = T.MathUtils.degToRad(+control('elevation').value);
  study.light.direction = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  style.paint = +control('paint').value / 100;
  style.bounce = control('bounce').checked;
  style.view = control('view').value as Style['view'];
  renderer.render(snapshot(camera), study.light, style, +control('budget').value);
}
function redraw() {
  if (!renderer || loop || status.textContent) return;
  loop = requestAnimationFrame(() => {
    loop = 0;
    if (status.textContent) return;
    const before = renderer.stats.samples;
    frame();
    const { triangles, converged, samples } = renderer.stats;
    stats.textContent =
      triangles.toLocaleString() +
      ' triangles  ·  ' +
      (style.bounce ? samples + ' rays per vertex' : 'Sky and sun only');
    if (!converged || before !== samples) redraw();
  });
}
function showError(e: unknown) {
  status.textContent = e instanceof Error ? e.message : String(e);
  console.error(e);
}

async function show(file?: File) {
  const id = ++request;
  status.textContent = 'Preparing light study…';
  stats.textContent = '';
  scene.disabled = control('open').disabled = true;
  try {
    const next = file
      ? await fromFile(file)
      : scene.value === 'terrace'
        ? await terrace()
        : studio(scene.value === 'white' ? 0xd4d0c7 : undefined, control('cover').checked);
    if (id !== request) return;
    renderer?.dispose();
    const ready = await Renderer.create(canvas, next.world, brush);
    if (id !== request) {
      ready.dispose();
      return;
    }
    renderer = ready;
    renderer.device.addEventListener('uncapturederror', (event) => showError(event.error.message));
    renderer.device.lost.then((info) => {
      if (id === request && info.reason !== 'destroyed') showError('GPU device lost. Reload this study.');
    });
    study = next;
    style.haze = study.haze;
    control('sun').value = String(study.sunAngle);
    control('elevation').value = study.haze === 0 ? '41' : '24';
    scene.options[3]?.remove();
    if (file) scene.add(new Option(file.name, 'file', true, true));
    control('overlook').checked = false;
    control('overlook').parentElement!.hidden = scene.value !== 'terrace';
    control('cover').parentElement!.hidden = !['studio', 'white'].includes(scene.value);
    status.textContent = '';
    resize();
    reset();
    if (import.meta.env.DEV)
      Object.assign(window, { lightStudy: { renderer, study, frame, camera, orbit, style } });
  } catch (e) {
    if (id === request) showError(e);
  } finally {
    if (id === request) scene.disabled = control('open').disabled = false;
  }
}

orbit.addEventListener('change', redraw);
for (const id of ['sun', 'elevation', 'paint', 'bounce', 'view', 'budget']) control(id).oninput = redraw;
control('overlook').onchange = reset;
control('cover').onchange = () => void show();
control('reset').onclick = reset;
control('open').onclick = () => control('file').click();
control('file').onchange = (e) => {
  const input = e.target as HTMLInputElement;
  if (input.files?.[0]) void show(input.files[0]);
  input.value = '';
};
scene.onchange = () => void show();
if (location.search === '?room') scene.value = 'studio';
void show();
