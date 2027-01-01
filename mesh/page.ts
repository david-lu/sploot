import type { LoadOptions, SplootViewer } from '../src';
import { runJob } from '../src/job';
import Sampler from './sample-worker?worker';
import type { SceneInfo } from '../demo/scene-picker';
import type { Look } from '../demo/presets';
import { simplifyOptions } from '../demo/simplify-ui';
import { el, type Section } from '../demo/visual-panel';
import { percent, scrubNumber } from '../demo/scrub-number';
import { defaults, loadModel, MeshSurface, type MeshOptions, type Model, type meshToSplats } from './index';
import { stride } from './model';
import './style.css';

const remote = [
  { name: 'Avocado', credit: 'Microsoft', size: '8 MB', yaw: .4, pitch: .65 },
  { name: 'Lantern', credit: 'Microsoft', size: '9 MB', yaw: .7, pitch: .18 },
  { name: 'AntiqueCamera', credit: 'Maximillan Kamps', size: '17 MB', yaw: -.45, pitch: .12 },
  { name: 'BarramundiFish', credit: 'Microsoft', size: '12 MB', yaw: -1.2, pitch: .09 },
];
const scenes: SceneInfo[] = [
  { id: 'car', title: 'Toy car', credit: 'Guido Odendahl', size: '1.4 MB', url: new URL('./models/Car.glb', import.meta.url).href,
    camera: { yaw: -.92, pitch: .32 }, fov: 30 },
  { id: 'truck', title: 'Milk truck', credit: 'Cesium', size: '361 KB', url: new URL('./models/CesiumMilkTruck.glb', import.meta.url).href,
    camera: { yaw: 0.83, pitch: 0.35 }, fov: 34 },
  { id: 'fox', title: 'Fox', credit: 'PixelMannen & contributors', size: '159 KB', url: new URL('./models/Fox.glb', import.meta.url).href,
    camera: { yaw: -1, pitch: 0.16 }, fov: 34 },
  ...remote.map(({ name, credit, size, yaw, pitch }) => ({
    id: name.toLowerCase(), title: name.replace(/([a-z])([A-Z])/g, '$1 $2'),
    credit, size,
    url: 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/' + name + '/glTF-Binary/' + name + '.glb',
    camera: { yaw, pitch }, fov: 34,
  })),
];
for (const scene of scenes) scene.thumb = new URL(`./thumbs/${scene.id}.webp`, import.meta.url).href;

function credits() {
  const source = (name: string, textContent: string) => el('a', {
    href: 'https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/' + name,
    textContent, target: '_blank', rel: 'noopener',
  });
  return el('details', {}, el('summary', { textContent: 'Model credits' }),
    el('p', {}, source('ToyCar', 'Toy car'), ' by Guido Odendahl and Eric Chadwick, CC0. Cropped, recoloured and compressed for this demo.'),
    el('p', {}, source('CesiumMilkTruck', 'Milk truck'), ' © 2017 Cesium. ',
      source('Fox', 'Fox'), ' by PixelMannen (CC0), rig and animation © 2014 tomkranis, conversion © 2017 AsoboStudio and scurest. Truck, rig and conversion under ',
      el('a', { href: 'https://creativecommons.org/licenses/by/4.0/', textContent: 'CC BY 4.0', target: '_blank', rel: 'noopener' }), '.'),
    el('p', {}, 'Other CC0 models from the ', el('a', {
      href: 'https://github.com/KhronosGroup/glTF-Sample-Assets', textContent: 'Khronos sample collection', target: '_blank', rel: 'noopener',
    }), '.'));
}

export function meshPage(viewer: SplootViewer, look: () => Look, changed: () => void, error: (msg: string) => void) {
  const options: MeshOptions = { ...defaults };
  const c = viewer.controls;
  const orbit = el('input', { type: 'checkbox', checked: true });
  function setOrbit(enabled: boolean) {
    orbit.checked = c.orbit = enabled;
    c.zoom = enabled ? by => c.set({ distance: Math.max(.05, Math.min(100, c.distance * Math.exp(-by))) }) : null;
  }
  setOrbit(true);
  orbit.onchange = () => setOrbit(orbit.checked);
  document.querySelector('.title-text')!.textContent = 'sploot mesh';
  const summary = el('p', { className: 'tip' });
  const refresh: (() => void)[] = [];
  let model: Model | undefined, loading = false;
  let edit: AbortController | undefined;
  let sequence = 0;

  function describe(m: Model) {
    summary.textContent = m.triangles.toLocaleString() + ' triangles · ' + m.parts.toLocaleString() + (m.parts === 1 ? ' part' : ' parts');
  }
  const samplingKey = () => [options.samples, options.sampling, options.size, options.stretch].join('/');
  async function install(m: Model, opts: LoadOptions) {
    // Normal and metallic-roughness maps are only sampled by the GPU.
    // Avoid cloning these full-resolution textures for every brush edit.
    const primitives = m.primitives.map(({ vertices, indices, welded, map, wrap, cutoff }) =>
      ({ vertices, indices, welded, map, wrap, cutoff }));
    // The initial scene can still be loading when a slider changes.
    for (;;) {
      const key = samplingKey();
      const { data, spacing } = await runJob<ReturnType<typeof meshToSplats>>(
        () => new Sampler(), { model: { primitives }, options }, opts.signal);
      opts.signal?.throwIfAborted();
      if (key !== samplingKey()) continue;
      const surface = new MeshSurface(m, options, spacing);
      await viewer.setSplats(data, { ...opts, simplify: simplifyOptions(look().simplify), fit: false, surface });
      model = m;
      if (key === samplingKey()) break;
    }
    describe(m);
  }
  async function load(src: File | string, opts: LoadOptions) {
    const n = ++sequence;
    loading = true;
    edit?.abort();
    try {
      const m = await loadModel(src, opts.signal!);
      await install(m, opts);
    } finally {
      if (sequence === n) loading = false;
    }
  }
  async function resample() {
    if (!model || loading) return;
    edit?.abort();
    const { signal } = edit = new AbortController();
    summary.textContent = 'Sampling the mesh…';
    try {
      await install(model, { signal });
      changed();
    } catch (e) {
      if (!signal.aborted) { describe(model); error(String(e)); }
    }
  }

  // Fit actual projected vertices, including thin parts that got no samples.
  function frame(camera?: SceneInfo['camera']) {
    if (!model) return;
    c.set({ target: [0, 0, 0], yaw: .55, pitch: .22, roll: 0, ...camera });
    const v = c.view();
    const aspect = viewer.canvas.clientWidth / Math.max(1, viewer.canvas.clientHeight);
    const k = 1 / (Math.tan(c.fov / 2) * (aspect < 1 ? .69 : .78));
    let distance = .1;
    for (const { vertices: p } of model.primitives) {
      for (let i = 0; i < p.length; i += stride) {
        const x = p[i], y = p[i + 1], z = p[i + 2];
        const u = v[0] * x + v[4] * y + v[8] * z;
        const w = v[1] * x + v[5] * y + v[9] * z;
        const d = v[2] * x + v[6] * y + v[10] * z;
        distance = Math.max(distance, d + k * Math.max(Math.abs(u) / aspect, Math.abs(w)));
      }
    }
    c.set({ distance });
  }

  const limits = {
    samples: [1000, 500000, 1000], size: [.2, 4, .05], stretch: [1, 6, .1], light: [0, 1, .01],
    azimuth: [-180, 180, 1], elevation: [0, 89, 1], shadows: [0, 1, .01], gloss: [0, 1, .01],
    fill: [0, 1, .01], occlusion: [0, 1, .01], softness: [0, 1, .01], ground: [0, 1, .01],
    exposure: [-2, 2, .05], relief: [0, 1, .01],
    base: [0, 1, .01], width: [.25, 6, .05], strength: [0, 1, .01], crease: [0, 1, .01],
    pressure: [0, 1, .01], wobble: [0, 1, .01], grain: [0, 1, .01],
  };
  function build(section: Section) {
    const mesh = section('Mesh', true, false);
    const lighting = section('Lighting', true, false);
    const lines = section('Outlines', true, false);
    const controls = document.getElementById('controls')!;
    controls.insertBefore(mesh.parentElement!, controls.children[1]);
    controls.insertBefore(lighting.parentElement!, controls.children[2]);
    controls.insertBefore(lines.parentElement!, controls.children[3]);
    function choice<K extends 'view' | 'clip' | 'sampling'>(key: K, label: string, values: [MeshOptions[K], string][]) {
      const group = el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: label });
      for (const [value, text] of values) {
        const button = el('button', { type: 'button', role: 'radio', textContent: text });
        refresh.push(() => button.setAttribute('aria-checked', String(options[key] === value)));
        button.onclick = () => {
          if (options[key] === value) return;
          options[key] = value;
          sync();
          if (key === 'sampling') void resample();
        };
        group.append(button);
      }
      return group;
    }
    function number(key: keyof typeof limits, label: string, rebuild = false) {
      const [min, max, step] = limits[key];
      const scrub = scrubNumber({
        label, min, max, step, value: options[key], reset: defaults[key], live: !rebuild, slider: true,
        ...(max === 1 ? percent : {}),
        onChange(value) {
          options[key] = value;
          if (rebuild) void resample();
          else viewer.invalidate();
        },
      });
      refresh.push(() => scrub.set(options[key]));
      return el('div', { className: 'row wide' }, el('label', { textContent: label }), scrub.el);
    }
    const fit = el('button', { type: 'button', className: 'small-button', textContent: 'Fit view' });
    fit.onclick = () => frame({ yaw: c.yaw, pitch: c.pitch, roll: c.roll });
    mesh.append(
      choice('view', 'Mesh preview', [['paint', 'Paint'], ['mesh', 'Mesh'], ['lines', 'Lines']]),
      el('div', { className: 'row wide' }, el('label', { textContent: 'Clip to' }),
        choice('clip', 'Clip to', [['parts', 'Parts'], ['silhouette', 'Shape'], ['off', 'Off']])),
      el('div', { className: 'row wide', title: 'Adaptive follows contours, normals and colour. Even spaces samples apart. Area scatters them by triangle area.' },
        el('label', { textContent: 'Sampling' }),
        choice('sampling', 'Sampling', [['adaptive', 'Adaptive'], ['even', 'Even'], ['area', 'Area']])),
      number('samples', 'Samples', true), number('size', 'Splat size', true), number('stretch', 'Stretch', true),
      number('base', 'Underpaint'),
      el('div', { className: 'inline spread' }, el('label', { className: 'check' }, orbit, 'Orbit on drag'), fit),
      summary,
    );
    lighting.append(number('light', 'Intensity'), number('exposure', 'Exposure EV'),
      number('azimuth', 'Sun angle °'), number('elevation', 'Elevation °'),
      number('fill', 'Sky fill'), number('gloss', 'Highlights'), number('relief', 'Normal maps'),
      number('shadows', 'Shadows'), number('softness', 'Softness'), number('occlusion', 'Occlusion'),
      number('ground', 'Ground shadow'));
    const on = el('input', { type: 'checkbox' });
    on.onchange = () => { options.outlines = on.checked; sync(); };
    const ink = el('input', { type: 'color', ariaLabel: 'Outline colour' });
    ink.oninput = () => { options.ink = ink.value; viewer.invalidate(); };
    refresh.push(() => { on.checked = options.outlines; ink.value = options.ink; });
    lines.append(
      el('div', { className: 'inline spread mesh-ink' }, el('label', { className: 'check' }, on, 'Show outlines'), ink),
      number('width', 'Line width'), number('strength', 'Opacity'),
      number('pressure', 'Pressure'), number('wobble', 'Wobble'), number('grain', 'Pencil grain'),
      number('crease', 'Creases'),
    );
    sync();
  }
  function sync() {
    for (const fn of refresh) fn();
    viewer.invalidate();
  }
  function apply(raw: unknown) {
    if (!raw || typeof raw !== 'object') return;
    const values = raw as Record<string, unknown>;
    for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
      const [min, max] = limits[key], v = values[key];
      if (typeof v === 'number' && Number.isFinite(v)) options[key] = Math.max(min, Math.min(v, max));
    }
    if (values.view === 'paint' || values.view === 'mesh' || values.view === 'lines') options.view = values.view;
    if (values.sampling === 'area' || values.sampling === 'even' || values.sampling === 'adaptive') options.sampling = values.sampling;
    if (values.clip === 'parts' || values.clip === 'silhouette' || values.clip === 'off') options.clip = values.clip;
    if (typeof values.outlines === 'boolean') options.outlines = values.outlines;
    if (typeof values.orbit === 'boolean') setOrbit(values.orbit);
    if (typeof values.ink === 'string' && /^#[0-9a-f]{6}$/i.test(values.ink)) options.ink = values.ink;
    sync();
    void resample();
  }
  const requested = new URLSearchParams(location.search).get('samples');
  if (requested) apply({ samples: Math.round(Number(requested)) });
  return { scenes, get options() { return { ...options, orbit: c.orbit }; }, credits, load, frame, build, apply };
}
