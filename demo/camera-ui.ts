import { helpButton, withHelpButton } from './popup';
import type { DragMode, SplootViewer, Vec3 } from '../src';
import { plainParse, scrubNumber, type ScrubNumber } from './scrub-number';

type El = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Record<string, unknown>,
  ...kids: (Node | string)[]
) => HTMLElementTagNameMap[K];

const DEG = 180 / Math.PI;
/** Full-frame equivalent: a 24 mm tall frame. */
const mmToFov = (mm: number) => 2 * Math.atan(12 / mm);
const fovToMm = (fov: number) => 12 / Math.tan(fov / 2);

/** A view as the `cam` URL parameter: eye x, y, z, yaw, pitch, roll (degrees), focal length (mm), distance to the target. */
export function viewParam(viewer: SplootViewer) {
  const c = viewer.controls;
  const r = (v: number, d = 3) => String(+v.toFixed(d));
  return [...c.eye().map((v) => r(v)), r(c.yaw * DEG, 2), r(c.pitch * DEG, 2), r(c.roll * DEG, 2), r(fovToMm(c.fov), 2), r(c.distance)].join(',');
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
 * The Camera menu, over the picture at the bottom left: a bar with Walk and
 * Fly that opens upward into the rest (how dragging and moving go, the lens,
 * and where the camera is and how it's turned, as numbers that follow it).
 */
export function buildCameraUI(viewer: SplootViewer, panel: HTMLElement, el: El,
  scene: { resetView(): void; writeView(q: URLSearchParams): boolean },
  open: boolean, onToggle: (open: boolean) => void) {
  const c = viewer.controls;
  const body = el('div', { className: 'cam-body', id: 'camera-body' });

  // --- Navigation.
  const modeTip = el('p', { className: 'tip' });
  const MODES = ['walk', 'fly'] as const;
  const modes = MODES.map((m) => {
    const b = el('button', { type: 'button', textContent: m[0].toUpperCase() + m.slice(1) });
    b.setAttribute('role', 'radio');
    b.onclick = () => setMode(m);
    return b;
  });
  const setMode = (m: (typeof MODES)[number]) => {
    c.mode = m;
    modes.forEach((b, i) => b.setAttribute('aria-checked', String(MODES[i] === m)));
    modeTip.textContent = m === 'walk'
      ? 'Drag to look · WASD or arrows to move · Tab or F for fullscreen mouse look'
      : 'Fly where you look · E up · Q down · Tab or F for fullscreen mouse look';
  };
  setMode(c.mode);

  // Drag, standing still and while keys move the camera: look (turn toward
  // it, the default) or grab (the picture follows the pointer). Each is kept
  // in this browser while it isn't the default.
  const DRAGS = [
    ['look', 'Look', 'Turn toward the drag, like a mouse in a game: the picture moves against the pointer'],
    ['grab', 'Grab', 'Drag the picture along with the pointer, like Street View'],
  ] as const;
  const dragRow = (label: string, key: string, prop: 'drag' | 'dragMoving', help: string) => {
    const fallback = c[prop];
    const buttons = DRAGS.map(([d, text, title]) => {
      const b = el('button', { type: 'button', textContent: text, title });
      b.setAttribute('role', 'radio');
      b.onclick = () => set(d, true);
      return b;
    });
    const set = (d: DragMode, save = false) => {
      c[prop] = d;
      buttons.forEach((b, i) => b.setAttribute('aria-checked', String(DRAGS[i][0] === d)));
      if (!save) return;
      try {
        if (d === fallback) localStorage.removeItem(key);
        else localStorage.setItem(key, d);
      } catch { /* private mode */ }
    };
    const saved = (() => { try { return localStorage.getItem(key); } catch { return null; } })();
    set(saved === 'look' || saved === 'grab' ? saved : fallback);
    const row = withHelpButton(el('div', { className: 'row wide' }, el('label', { textContent: label }),
      el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: label }, ...buttons)), help);
    return { row, set };
  };
  const both = '\n\nLook (the default): the camera turns toward the drag, as a mouse does in a game, so the picture moves the other way from the pointer.\n\nGrab: the picture moves with the pointer, as if you were dragging it, like Street View.\n\nRight-drag (or Ctrl- or Cmd-drag) pans either way. Kept in this browser.';
  const dragIdle = dragRow('Drag, idle', 'sploot-drag', 'drag', `What dragging does while the camera stands still.${both}`);
  const dragMoving = dragRow('Drag, moving', 'sploot-drag-moving', 'dragMoving',
    `What dragging does while the keys move the camera (WASD, the arrows, Q and E).${both}`);

  type Show = { format: (v: number) => string; parse?: (t: string) => number | undefined };
  const slider = (label: string, min: number, max: number, step: number, neutral: number, get: () => number, set: (v: number) => void, show: Show, title = '') => {
    const scrub = scrubNumber({ value: get(), min, max, step, reset: neutral, label, ...show, onChange: (v) => set(v) });
    const refresh = () => scrub.set(get());
    return { row: el('div', { className: 'row', title }, el('label', { textContent: label }), scrub.el), refresh };
  };
  const baseTurn = c.rotateSpeed;
  let rotateK = 1;
  const setTurn = (v: number) => { rotateK = v; c.rotateSpeed = baseTurn * v; };
  const rotate = slider('Turn speed', 0.2, 3, 0.05, 1, () => rotateK, setTurn, { format: (v) => `${v.toFixed(2)}×` });
  // Speed: a multiplier on every move (keys, scroll, pan), on a log scale since
  // scenes differ in scale by 100× and more.
  const fmtSpeed = (x: number) => `${x < 1 ? +x.toFixed(2) : x < 10 ? +x.toFixed(1) : Math.round(x)}×`;
  const move = slider('Move speed', Math.log(0.1), Math.log(100), 0.005, 0, () => Math.log(c.speed), (v) => (c.speed = Math.exp(v)),
    { format: (v) => fmtSpeed(Math.exp(v)), parse: (t) => { const x = plainParse(t.replace(/×|x/gi, '')); return x && x > 0 ? Math.log(x) : undefined; } },
    'How fast keys, scroll, right-drag and pinching move you. Each scene starts at a speed set from how far away it is from the start view');

  // --- Lens: focal length as a full-frame equivalent, kept as a log-scale slider.
  const lens = slider('Focal length', Math.log(10), Math.log(300), 0.005, Math.log(fovToMm((50 * Math.PI) / 180)),
    () => Math.log(fovToMm(c.fov)),
    (v) => c.set({ fov: mmToFov(Math.exp(v)) }),
    { format: (v) => `${Math.round(Math.exp(v))}mm`, parse: (t) => { const mm = plainParse(t); return mm && mm > 0 ? Math.log(mm) : undefined; } },
    'Full-frame equivalent, in mm: shorter is wider');
  const fovOut = el('span', { className: 'cam-note' });
  lens.row.append(fovOut);
  const roll = slider('Roll', -45, 45, 0.5, 0, () => c.roll * DEG, (v) => c.turn(c.yaw, c.pitch, v / DEG), { format: (v) => `${Math.round(v)}°` }, 'Tilt the horizon');

  // --- Numbers: position and rotation, and the target and distance.
  const fields: { scrubs: ScrubNumber[]; get: () => number[] }[] = [];
  const numbers = (label: string, names: string[], get: () => number[], set: (v: number[]) => void, digits: number, title: string) => {
    // Dragging moves a hundredth of a unit (or a degree) a pixel; typed numbers keep their digits.
    const scrubs = names.map((n, k) => scrubNumber({
      value: get()[k], step: digits > 1 ? 0.01 : 1, snap: false, label: `${label} ${n}`,
      format: (v) => String(+v.toFixed(digits)),
      onChange: (v) => set(get().map((x, j) => (j === k ? v : x))),
    }));
    fields.push({ scrubs, get });
    return el('div', { className: `vec-row n${names.length}`, title }, el('span', { className: 'vec-label', textContent: label }),
      ...scrubs.map((s, k) => el('label', { className: 'vec-field' }, el('span', { textContent: names[k] }), s.el)));
  };
  const position = numbers('Position', ['x', 'y', 'z'], () => c.eye(), (v) => c.setEye(v as Vec3), 3, 'Where the camera is');
  const wrapDeg = (d: number) => d - 360 * Math.ceil((d - 180) / 360);
  const rotation = numbers('Rotation', ['yaw', 'pitch', 'roll'], () => [wrapDeg(c.yaw * DEG), c.pitch * DEG, c.roll * DEG],
    ([y, p, r]) => c.turn(y / DEG, p / DEG, r / DEG), 1, 'Degrees: yaw around the up axis, pitch above the horizon, roll around the view');
  const target = numbers('Target', ['x', 'y', 'z'], () => c.target, (v) => c.set({ target: v as Vec3 }), 3, 'The point the camera looks at');
  const dist = numbers('Distance', ['d'], () => [c.distance], ([d]) => c.set({ distance: Math.max(d, 1e-3) }), 3, 'From the camera to the target; moves and Move speed are measured in it');

  // --- Actions.
  const reset = el('button', { type: 'button', className: 'small-button', textContent: 'Reset view', title: 'Back to the scene\'s starting view' });
  reset.onclick = () => scene.resetView();
  const copy = el('button', { type: 'button', className: 'small-button', textContent: 'Copy link to view', title: 'A link that opens this scene from exactly here' });
  let copyTimer = 0;
  copy.onclick = async () => {
    const url = new URL(location.href);
    const withScene = scene.writeView(url.searchParams);
    history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url.href);
      copy.textContent = withScene ? 'Copied' : 'Copied view only';
    } catch {
      copy.textContent = withScene ? 'In the address bar' : 'View only in address bar';
    }
    clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => (copy.textContent = 'Copy link to view'), 1500);
  };

  // Each part of the menu folds away; which are folded is kept in this browser.
  const GROUPS_KEY = 'sploot-camera-closed';
  const closed = new Set<string>((() => { try { return JSON.parse(localStorage.getItem(GROUPS_KEY) ?? '[]') as string[]; } catch { return []; } })());
  const group = (name: string, head: (Node | string)[], ...kids: Node[]) => {
    const d = el('details', { className: 'tip-group', open: !closed.has(name) }, el('summary', { className: 'tip-head head-help' }, ...head), ...kids);
    d.addEventListener('toggle', () => {
      if (d.open) closed.delete(name); else closed.add(name);
      try { localStorage.setItem(GROUPS_KEY, JSON.stringify([...closed])); } catch { /* private mode */ }
    });
    return d;
  };
  body.append(
    group('Navigation', ['Navigation', helpButton('navigation', () => {
      const zoom = c.zoom ? 'zoom' : 'move forward or back';
      return 'Drag to look around. Right-drag or Ctrl/Cmd-drag to pan. Scroll to ' + zoom + '.\n\n'
        + 'Press Tab or F, or click the fullscreen button, to look around without holding a mouse button. Press Tab or F again to exit. Esc releases the mouse.\n\n'
        + 'Move with WASD or the arrows. Hold Shift to go faster. Walk keeps you level. Fly follows your gaze. In free movement, E rises, Q descends and C slows you down.\n\n'
        + 'On touchscreens, drag to look, pinch to ' + zoom + ' or drag two fingers to pan.';
    })],
    modeTip,
    dragIdle.row, dragMoving.row,
    rotate.row, withHelpButton(move.row)),
    group('Lens', ['Lens'],
      lens.row,
      roll.row),
    group('Transform', ['Transform'],
      position, rotation, target, dist,
      el('div', { className: 'inline spread' }, reset, copy)),
  );

  // The bar: the button that opens the rest, and Walk and Fly.
  const toggle = el('button', { type: 'button', className: 'cam-toggle', title: 'More camera settings' },
    chevron(), el('span', { textContent: 'Camera' }));
  toggle.setAttribute('aria-controls', body.id);
  const setOpen = (on: boolean) => {
    body.hidden = !on;
    panel.classList.toggle('open', on);
    toggle.ariaExpanded = String(on);
    toggle.title = on ? 'Fewer camera settings' : 'More camera settings';
  };
  toggle.onclick = () => {
    const on = !panel.classList.contains('open');
    setOpen(on);
    onToggle(on);
  };
  setOpen(open);
  panel.append(body, el('div', { className: 'cam-bar' }, toggle,
    el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Navigation' }, ...modes)));

  // Follow the camera while the menu is open (fields being typed in stay put).
  let last = '';
  const follow = () => {
    requestAnimationFrame(follow);
    if (!body.isConnected || body.hidden) return;
    const key = `${viewParam(viewer)},${c.speed}`;
    if (key === last) return;
    last = key;
    for (const f of fields) {
      const v = f.get();
      f.scrubs.forEach((s, k) => s.set(v[k]));
    }
    lens.refresh();
    roll.refresh();
    move.refresh();
    fovOut.textContent = `${Math.round(c.fov * DEG)}° high`;
  };
  follow();

  // For settings files (see visual-panel.ts): how the camera's driven, not
  // where it is (that's the scene's, and a link's). Move speed and the lens
  // are left out too: each scene sets its own.
  return {
    getSettings: (): CameraSettings => ({ mode: c.mode, drag: c.drag, dragMoving: c.dragMoving, turnSpeed: rotateK }),
    applySettings: (s: unknown) => {
      if (!s || typeof s !== 'object') return;
      const o = s as Partial<CameraSettings>;
      if (o.mode === 'walk' || o.mode === 'fly') setMode(o.mode);
      if (o.drag === 'look' || o.drag === 'grab') dragIdle.set(o.drag, true);
      if (o.dragMoving === 'look' || o.dragMoving === 'grab') dragMoving.set(o.dragMoving, true);
      if (typeof o.turnSpeed === 'number' && Number.isFinite(o.turnSpeed)) {
        setTurn(Math.min(Math.max(o.turnSpeed, 0.2), 3));
        rotate.refresh();
      }
    },
  };
}

/** The Camera menu's own settings, as a settings file carries them. */
export interface CameraSettings { mode: 'walk' | 'fly'; drag: DragMode; dragMoving: DragMode; turnSpeed: number }

/** The open/close chevron: pointing up while closed (the menu opens upward), down while open. */
function chevron() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
  return svg;
}
