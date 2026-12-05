import { helpButton, withHelpButton } from './popup';
import { defaultCollision, type CollisionSettings, type DragMode, type SplootViewer, type Vec3 } from '../src';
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
export function buildCameraUI(viewer: SplootViewer, panel: HTMLElement, el: El, resetView: () => void,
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
    modeTip.textContent = {
      walk: 'Drag to look · W A S D to move · Space to jump · Tab for first person',
      fly: 'As Walk, but you move the way you look, up and down too',
    }[m];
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
    return withHelpButton(el('div', { className: 'row wide' }, el('label', { textContent: label }),
      el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: label }, ...buttons)), help);
  };
  const both = '\n\nLook (the default): the camera turns toward the drag, as a mouse does in a game, so the picture moves the other way from the pointer.\n\nGrab: the picture moves with the pointer, as if you were dragging it, like Street View.\n\nRight-drag (or Ctrl- or Cmd-drag) pans either way. Kept in this browser.';
  const dragIdle = dragRow('Drag, idle', 'sploot-drag', 'drag', `What dragging does while the camera stands still.${both}`);
  const dragMoving = dragRow('Drag, moving', 'sploot-drag-moving', 'dragMoving',
    `What dragging does while the keys move or turn the camera (W A S D, the arrows, Q and E).${both}`);

  // --- Physics: walking on the scene's collision, built from its splats; and a debug view of it.
  const PHYSICS_KEY = 'sploot-physics';
  const physicsOn = el('input', { type: 'checkbox' });
  const showOn = el('input', { type: 'checkbox' });
  // What the collision is doing, in a toast over the menu.
  const toast = el('div', { className: 'cam-toast', role: 'status', hidden: true });
  panel.append(toast);
  let toastTimer = 0;
  const showToast = (text: string, ms = 0) => {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    if (ms) toastTimer = window.setTimeout(() => (toast.hidden = true), ms);
  };
  const NO_FLOOR = 'No floor under the camera: move over one, then turn Physics off and on';
  const notePhysics = (event?: 'built' | 'toggled') => {
    const g = viewer.collision;
    if (!physicsOn.checked && !showOn.checked) return void (toast.hidden = true);
    if (!g) return void (viewer.splatCount && showToast('Building the collision…'));
    if (viewer.collisionBuilding) return void showToast('Rebuilding the collision…');
    if (physicsOn.checked && !viewer.physics.eyeHeight) showToast(NO_FLOOR, 6000);
    else if (event === 'built') showToast(`Collision ready in ${(g.stats.ms / 1000).toFixed(1)} s`, 2500);
    else if (!toast.hidden && toast.textContent !== NO_FLOOR) toast.hidden = true;
  };
  viewer.onCollision = (g) => notePhysics(g ? 'built' : undefined);
  physicsOn.onchange = () => {
    viewer.setPhysics(physicsOn.checked);
    try {
      if (physicsOn.checked) localStorage.setItem(PHYSICS_KEY, '1'); else localStorage.removeItem(PHYSICS_KEY);
    } catch { /* private mode */ }
    notePhysics('toggled');
  };
  showOn.onchange = () => {
    viewer.showCollision = showOn.checked;
    notePhysics('toggled');
  };
  physicsOn.checked = (() => { try { return localStorage.getItem(PHYSICS_KEY) === '1'; } catch { return false; } })();
  if (physicsOn.checked) viewer.setPhysics(true);
  const physicsRow = withHelpButton(el('label', { className: 'check' }, physicsOn, 'Physics'),
    'Walk on the scene: walls and trees stop you (you slide along them), and you float over the floor at the height the camera was when physics came on, rising up steps and stairs and falling off edges. You walk at a pace for that height (Shift runs, Space jumps), speeding up and slowing down over a tenth of a second; Move speed is for moving without physics. Flying, walls still stop you, with no falling.\n\nThe collision is built from the splats the first time it\'s needed, in the background: a few seconds per million splats. Where the scene has no floor (past its edge, a hole in the capture) you stay level.\n\nKept in this browser.');
  const showRow = withHelpButton(el('label', { className: 'check' }, showOn, 'Show collision'),
    'Draw the collision over the picture, as the voxels it\'s made of: floors green, ceilings blue, walls grey. For seeing what physics walks on: gaps in a floor, or haze that came out solid.');

  type Show = { format: (v: number) => string; parse?: (t: string) => number | undefined };
  const slider = (label: string, min: number, max: number, step: number, neutral: number, get: () => number, set: (v: number) => void, show: Show, title = '') => {
    const scrub = scrubNumber({ value: get(), min, max, step, reset: neutral, label, ...show, onChange: (v) => set(v) });
    const refresh = () => scrub.set(get());
    return { row: el('div', { className: 'row', title }, el('label', { textContent: label }), scrub.el), refresh };
  };
  let rotateK = 1;
  const rotate = slider('Turn speed', 0.2, 3, 0.05, 1, () => rotateK, (v) => { rotateK = v; c.rotateSpeed = 0.006 * v; }, { format: (v) => `${v.toFixed(2)}×` });
  // Speed: a multiplier on every move (keys, scroll, pan), on a log scale since
  // scenes differ in scale by 100× and more.
  const fmtSpeed = (x: number) => `${x < 1 ? +x.toFixed(2) : x < 10 ? +x.toFixed(1) : Math.round(x)}×`;
  // Size: how big you are walking, on a log scale; kept in this browser.
  const SIZE_KEY = 'sploot-body-size';
  const storedSize = (() => { try { return Number(localStorage.getItem(SIZE_KEY)) || 1; } catch { return 1; } })();
  viewer.bodySize = storedSize;
  const size = slider('Size', Math.log(0.1), Math.log(10), 0.005, 0, () => Math.log(viewer.bodySize), (v) => {
    viewer.bodySize = Math.exp(v);
    try { localStorage.setItem(SIZE_KEY, String(viewer.bodySize)); } catch { /* private mode */ }
  }, { format: (v) => fmtSpeed(Math.exp(v)), parse: (t) => { const x = plainParse(t.replace(/×|x/gi, '')); return x && x > 0 ? Math.log(x) : undefined; } });
  // The collision: how solid a voxel needs to be, and how far out into the
  // far background it reaches. Each change rebuilds it (a moment after the
  // last, so dragging doesn't start a build per step); kept in this browser.
  const COLLISION_KEY = 'sploot-collision';
  try {
    const saved = JSON.parse(localStorage.getItem(COLLISION_KEY) ?? 'null');
    if (saved && typeof saved === 'object') viewer.setCollision(saved);
  } catch { /* private mode, or not JSON */ }
  let collisionTimer = 0;
  const setCollision = (s: Partial<CollisionSettings>) => {
    clearTimeout(collisionTimer);
    collisionTimer = window.setTimeout(() => {
      viewer.setCollision(s);
      try {
        const cs = viewer.collisionSettings;
        if (cs.threshold === defaultCollision.threshold && cs.reach === defaultCollision.reach) localStorage.removeItem(COLLISION_KEY);
        else localStorage.setItem(COLLISION_KEY, JSON.stringify(cs));
      } catch { /* private mode */ }
    }, 250);
  };
  const solidAt = slider('Solid at', 0.05, 0.95, 0.01, defaultCollision.threshold, () => viewer.collisionSettings.threshold,
    (v) => setCollision({ threshold: v }), { format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const x = plainParse(t.replace('%', '')); return x === undefined ? undefined : x / 100; } });
  const reach = slider('Reach', Math.log(1), Math.log(20), 0.005, Math.log(defaultCollision.reach), () => Math.log(viewer.collisionSettings.reach),
    (v) => setCollision({ reach: Math.exp(v) }),
    { format: (v) => `${+Math.exp(v).toFixed(Math.exp(v) < 10 ? 1 : 0)}×`, parse: (t) => { const x = plainParse(t.replace(/×|x/gi, '')); return x && x >= 1 ? Math.log(x) : undefined; } });
  const move = slider('Move speed', Math.log(0.1), Math.log(100), 0.005, 0, () => Math.log(c.speed), (v) => (c.speed = Math.exp(v)),
    { format: (v) => fmtSpeed(Math.exp(v)), parse: (t) => { const x = plainParse(t.replace(/×|x/gi, '')); return x && x > 0 ? Math.log(x) : undefined; } },
    'How fast keys, scroll, right-drag and pinching move you (walking with physics, the keys go at a walking pace instead). Each scene starts at a speed set from how far away it is from the start view');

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
    group('Navigation', ['Navigation', helpButton('navigation',
      'Mouse: drag to look around, right-drag (or Ctrl- or Cmd-drag) to pan, scroll to move forward.\n\n'
      + 'First person: Tab or double-click, and the mouse looks around without dragging. Again, or Esc, to leave.\n\n'
      + 'Keys: W A S D or ↑ ↓ to move, ← → to turn, Q down and E up, Shift for faster, Space to jump.\n\n'
      + 'Touch: drag to look around, spread or pinch two fingers to move forward or back, drag two fingers to slide.\n\n'
      + 'Walk keeps you level (looking up or down doesn\'t take you up or down); Fly moves you the way you look.')],
    modeTip,
    dragIdle, dragMoving,
    rotate.row, withHelpButton(move.row)),
    group('Physics', ['Physics'],
      physicsRow,
      withHelpButton(size.row, 'How big you are, walking with physics: 1× is the height the camera was at when Physics came on, 2× twice as tall. Your width, the steps you can climb, your pace and your jumps all grow or shrink with you, and the camera rises or sinks to the new height. Very small, the collision\'s voxels are coarse for you: you can\'t get narrower than about one and a half of them.\n\nKept in this browser.'),
      showRow,
      withHelpButton(solidAt.row, 'How opaque a voxel of the collision has to be to be solid (35% by default). Lower, fainter splats count: a floor with holes in it fills in, but haze and thin leaves turn solid too. Higher, only the most solid parts of the scene stop you.\n\nChanging it rebuilds the collision, in the background. Kept in this browser.'),
      withHelpButton(reach.row, 'How far out the collision reaches, as a multiple of the scene\'s core: the middle of the scene, where most of it is. Cleanup puts what\'s past the core in a far background (to draw behind everything); the collision takes that in up to this far from the scene\'s centre (2× by default), so you can walk out along a beach or a road to the hills, but the sky, farther out, doesn\'t turn into a wall. 1× leaves the far background out; farther takes longer to build (2× about twice as long as 1×, 3× four times).\n\nA scene that brings its own sky has no far background: all of it has collision, whatever this is. Changing it rebuilds the collision, in the background. Kept in this browser.')),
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
    const cs = viewer.collisionSettings;
    const key = `${viewParam(viewer)},${c.speed},${viewer.bodySize},${cs.threshold},${cs.reach}`;
    if (key === last) return;
    last = key;
    for (const f of fields) {
      const v = f.get();
      f.scrubs.forEach((s, k) => s.set(v[k]));
    }
    lens.refresh();
    roll.refresh();
    move.refresh();
    size.refresh();
    solidAt.refresh();
    reach.refresh();
    fovOut.textContent = `${Math.round(c.fov * DEG)}° high`;
  };
  follow();
}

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
