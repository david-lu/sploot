import type { SplootViewer, Vec3 } from '../src';

type El = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Record<string, unknown>,
  ...kids: (Node | string)[]
) => HTMLElementTagNameMap[K];

const DEG = 180 / Math.PI;
/** Full-frame equivalent: a 24 mm tall frame. */
const mmToFov = (mm: number) => 2 * Math.atan(12 / mm);
const fovToMm = (fov: number) => 12 / Math.tan(fov / 2);
const LENSES = [16, 24, 35, 50, 85, 135];

/** A view as the `cam` URL parameter: eye x, y, z, yaw, pitch, roll (degrees), focal length (mm), orbit distance. */
export function viewParam(viewer: SplootViewer) {
  const c = viewer.controls;
  const r = (v: number, d = 3) => String(+v.toFixed(d));
  return [...c.eye().map((v) => r(v)), r(c.yaw * DEG, 2), r(c.pitch * DEG, 2), r(c.roll * DEG, 2), r(fovToMm(c.fov), 1), r(c.distance)].join(',');
}

/** Apply a `cam` URL parameter (see viewParam); false if it doesn't parse. */
export function applyViewParam(viewer: SplootViewer, p: string) {
  const v = p.split(',').map(Number);
  if (v.length < 8 || v.some((x) => !Number.isFinite(x))) return false;
  const c = viewer.controls;
  c.set({ distance: Math.max(v[7], 1e-3), fov: mmToFov(Math.max(v[6], 1)) });
  c.turn(v[3] / DEG, v[4] / DEG, v[5] / DEG);
  c.setEye([v[0], v[1], v[2]]);
  return true;
}

/**
 * The Camera section: how you move (orbit or fly), the lens, and where the
 * camera is and how it's turned, as numbers that follow it as it moves.
 */
export function buildCameraUI(viewer: SplootViewer, body: HTMLElement, el: El, resetView: () => void) {
  const c = viewer.controls;

  // --- Navigation.
  const modeTip = el('p', { className: 'tip' });
  const MODES = ['orbit', 'fly', 'walk'] as const;
  const modes = MODES.map((m) => {
    const b = el('button', { type: 'button', textContent: m[0].toUpperCase() + m.slice(1) });
    b.setAttribute('role', 'radio');
    b.onclick = () => setMode(m);
    return b;
  });
  const setMode = (m: (typeof MODES)[number]) => {
    c.mode = m;
    modes.forEach((b, i) => b.setAttribute('aria-checked', String(MODES[i] === m)));
    modeTip.textContent = {
      orbit: 'Drag to turn around the target · right-drag or shift-drag to pan · scroll or pinch to zoom.',
      fly: 'Drag to look around · W A S D or arrows to move, ← → to turn · Q down, E up · shift for faster · scroll to move forward.',
      walk: 'Like fly, but you stay level: looking up or down doesn\'t take you up or down. W A S D or arrows to move, ← → to turn · Q down, E up · shift for faster.',
    }[m];
  };
  setMode(c.mode);

  const slider = (label: string, min: number, max: number, step: number, neutral: number, get: () => number, set: (v: number) => void, show: (v: number) => string, title = '') => {
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), title: 'Double-click to reset' });
    const out = el('output');
    const refresh = () => {
      if (document.activeElement !== input) input.value = String(get());
      out.textContent = show(get());
    };
    input.oninput = () => { set(Number(input.value)); refresh(); };
    input.ondblclick = () => { set(neutral); refresh(); };
    refresh();
    return { row: el('div', { className: 'row', title }, el('label', { textContent: label }), input, out), refresh };
  };
  let rotateK = 1;
  const rotate = slider('Turn speed', 0.2, 3, 0.05, 1, () => rotateK, (v) => { rotateK = v; c.rotateSpeed = 0.006 * v; }, (v) => `${v.toFixed(2)}×`);
  const move = slider('Move speed', 0.05, 3, 0.05, 0.6, () => c.moveSpeed, (v) => (c.moveSpeed = v), (v) => v.toFixed(2), 'Distances per second, of the orbit distance');

  // --- Lens: focal length as a full-frame equivalent, kept as a log-scale slider.
  const lens = slider('Focal length', Math.log(10), Math.log(300), 0.005, Math.log(fovToMm((50 * Math.PI) / 180)),
    () => Math.log(fovToMm(c.fov)),
    (v) => c.set({ fov: mmToFov(Math.exp(v)) }),
    (v) => `${Math.round(Math.exp(v))}mm`,
    'Full-frame equivalent, in mm: shorter is wider');
  const lensChips = el('div', { className: 'lens-chips' }, ...LENSES.map((mm) => {
    const b = el('button', { type: 'button', className: 'lod-chip', textContent: `${mm}`, title: `${mm} mm` });
    b.onclick = () => c.set({ fov: mmToFov(mm) });
    return b;
  }));
  const fovOut = el('span', { className: 'cam-note' });
  const roll = slider('Roll', -45, 45, 0.5, 0, () => c.roll * DEG, (v) => c.turn(c.yaw, c.pitch, v / DEG), (v) => `${Math.round(v)}°`, 'Tilt the horizon');

  // --- Numbers: position and rotation, and the orbit target and distance.
  const fields: { inputs: HTMLInputElement[]; get: () => number[]; digits: number }[] = [];
  const numbers = (label: string, names: string[], get: () => number[], set: (v: number[]) => void, digits: number, title: string) => {
    const ins = names.map((n) => el('input', { type: 'number', step: digits ? String(10 ** -digits) : '1', title: `${label}: ${n}` }));
    for (const i of ins) {
      i.onchange = () => {
        const v = ins.map((x) => Number(x.value));
        if (v.every(Number.isFinite)) set(v);
      };
      i.onkeydown = (e) => { if (e.key === 'Enter') i.blur(); };
    }
    fields.push({ inputs: ins, get, digits });
    return el('div', { className: `vec-row n${names.length}`, title }, el('span', { className: 'vec-label', textContent: label }),
      ...ins.map((i, k) => el('label', { className: 'vec-field' }, el('span', { textContent: names[k] }), i)));
  };
  const position = numbers('Position', ['x', 'y', 'z'], () => c.eye(), (v) => c.setEye(v as Vec3), 3, 'Where the camera is');
  const rotation = numbers('Rotation', ['yaw', 'pitch', 'roll'], () => [c.yaw * DEG, c.pitch * DEG, c.roll * DEG],
    ([y, p, r]) => c.turn(y / DEG, p / DEG, r / DEG), 1, 'Degrees: yaw around the up axis, pitch above the horizon, roll around the view');
  const target = numbers('Target', ['x', 'y', 'z'], () => c.target, (v) => c.set({ target: v as Vec3 }), 3, 'The point the camera orbits and looks at');
  const dist = numbers('Distance', ['d'], () => [c.distance], ([d]) => c.set({ distance: Math.max(d, 1e-3) }), 3, 'From the camera to the target');

  // --- Actions.
  const reset = el('button', { type: 'button', className: 'small-button', textContent: 'Reset view', title: 'Back to the scene\'s starting view' });
  reset.onclick = () => resetView();
  const copy = el('button', { type: 'button', className: 'small-button', textContent: 'Copy link to view', title: 'A link that opens this scene from exactly here' });
  copy.onclick = async () => {
    const url = new URL(location.href);
    url.searchParams.set('cam', viewParam(viewer));
    history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url.href);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'In the address bar';
    }
    setTimeout(() => (copy.textContent = 'Copy link to view'), 1500);
  };

  const sub = (text: string) => el('div', { className: 'tip-head', textContent: text });
  body.append(
    sub('Navigation'),
    el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Navigation' }, ...modes),
    modeTip,
    rotate.row, move.row,
    sub('Lens'),
    lens.row,
    el('div', { className: 'inline spread lens-line' }, lensChips, fovOut),
    roll.row,
    sub('Transform'),
    position, rotation, target, dist,
    el('div', { className: 'inline spread' }, reset, copy),
  );

  // Follow the camera while the section is open (fields being typed in stay put).
  const fmt = (v: number, d: number) => String(+v.toFixed(d));
  let last = '';
  const follow = () => {
    requestAnimationFrame(follow);
    if (!body.isConnected || !(body.parentElement as HTMLDetailsElement | null)?.open) return;
    const key = viewParam(viewer);
    if (key === last) return;
    last = key;
    for (const f of fields) {
      const v = f.get();
      f.inputs.forEach((i, k) => { if (document.activeElement !== i) i.value = fmt(v[k], f.digits); });
    }
    lens.refresh();
    roll.refresh();
    fovOut.textContent = `${Math.round(c.fov * DEG)}° high`;
    const mm = Math.round(fovToMm(c.fov));
    for (const b of lensChips.children) b.setAttribute('aria-checked', String(Number(b.textContent) === mm));
  };
  follow();
}
