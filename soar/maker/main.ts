/**
 * soar: the map maker. A map is blocks, cutters and a seed (src/ruinMap.ts); this page shows the blocks and the
 * cutters as wireframes over the buildings the ruin generator makes of them, and lets them be added, moved and
 * shaped, and the seed slid. A block is a box. Cutters are editable prisms or noisy ellipsoids placed on
 * the building surface. The editor renders the generator's output without the flight simulation.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { kindGeometry } from '../src/ruinMeshes';
import { bindRubble, plasterTexture } from '../src/plaster';
import { OUTPOST_MODELS, outpostMesh } from '../src/outpostMesh';
import type { PropKind } from '../src/outpost';
import { buildMap, districtMap, parseMap, sampleMap, type RuinMap } from '../src/ruinMap';
import { DEFAULT_DESTRUCTION, cornerBite, hullFaces, impactIndex, impactSides, type KindSpec, type RuinBox, type RuinPrism } from '../src/ruins';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const STORE = 'soar-map', SNAP = 2;
const COLOR = { blocks: 0x39d0ff, cuts: 0xff5a4d, landing: 0x7dea7d, pick: 0xffd84a, point: 0xffffff };

let map: RuinMap = parseMap(localStorage.getItem(STORE) ?? '') ?? sampleMap();
/** What's selected: a block or a cutter, and of a cutter, maybe one of its corners. */
type Pick = { list: 'blocks' | 'cuts'; index: number; point?: number };
let selected: Pick | undefined;

// --- The scene: a late sky like the game's, the cloud the towers stand up out of (y = 0), a low sun casting
// shadows (the forms read by their shadows: a setback, a bite out of a top, a canyon). ---
const canvas = $<HTMLCanvasElement>('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
const scene = new THREE.Scene();
// The sky lightens toward the same horizon as the ground fog, even
// while orbiting a selection. It stays centred on the camera.
const horizon = new THREE.Color(0xe3e5df), zenith = new THREE.Color(0x7895ac);
const dome = new THREE.SphereGeometry(7500, 48, 64), skyColors: number[] = [];
const positions = dome.getAttribute('position');
for (let i = 0; i < positions.count; i++) {
  const t = THREE.MathUtils.clamp(positions.getY(i) / 1300, 0, 1);
  skyColors.push(...horizon.clone().lerp(zenith, t).toArray());
}
dome.setAttribute('color', new THREE.Float32BufferAttribute(skyColors, 3));
const sky = new THREE.Mesh(dome, new THREE.MeshBasicMaterial({
  vertexColors: true, side: THREE.BackSide, fog: false, toneMapped: false, depthWrite: false,
}));
scene.add(sky);
const fog = new THREE.Fog(horizon, 420, 1550);
scene.fog = fog;
const camera = new THREE.PerspectiveCamera(34, 1, 0.7, 12000);
camera.position.set(-250, 400, -600);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 120, 20);
controls.maxPolarAngle = Math.PI * 0.495;
// (Sky from above, warm bounce from the cloud below.)
scene.add(new THREE.HemisphereLight(0xc0dbff, 0xd8c6b4, 1.36));
const sun = new THREE.DirectionalLight(0xffe8c9, 3.45);
sun.position.set(-560, 530, 320);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.camera.left = sun.shadow.camera.bottom = -700;
sun.shadow.camera.right = sun.shadow.camera.top = 700;
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 2400;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.6;
scene.add(sun, sun.target);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000), new THREE.MeshStandardMaterial({ color: 0xc9cbd1, roughness: 1 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const grid = new THREE.GridHelper(2000, 100, 0x9fa9ae, 0xbac1c4);
grid.position.y = 0.025;
scene.add(grid);

const buildings = new THREE.Group(), blockWires = new THREE.Group(), cutWires = new THREE.Group(), landingWires = new THREE.Group(), points = new THREE.Group();
scene.add(buildings, landingWires, blockWires, cutWires, points);

// --- The generated buildings: each section a mesh of its kind's geometry, kept between builds. ---
let concrete: THREE.Material | undefined;
const detail = $<HTMLInputElement>('show-debris');
const viewCut = $<HTMLButtonElement>('view-cut');
let nextCut = 0;
detail.addEventListener('change', () => { showOptions(); generate(); });
const geometries = new Map<string, THREE.BufferGeometry>();
const keyOf = (k: KindSpec) => [k.role, k.style, k.plan, k.system, k.family, k.crown, k.size, k.blocks && JSON.stringify(k.blocks), k.gap, k.seed, k.roofed, k.cuts ? JSON.stringify(k.cuts) : ''].join('|');
function geometryOf(k: KindSpec, used: Set<string>) {
  const key = keyOf(k) + (k.cuts && detail.checked ? '|' + JSON.stringify(k.destruction ?? DEFAULT_DESTRUCTION) : '');
  used.add(key);
  let g = geometries.get(key);
  if (!g) {
    g = kindGeometry(k, 0, detail.checked).building;
    geometries.set(key, g);
  }
  return g;
}

// --- Wireframes. ---
const boxPrism = (b: RuinBox): RuinPrism => ({ poly: [[b.min[0], b.min[2]], [b.max[0], b.min[2]], [b.max[0], b.max[2]], [b.min[0], b.max[2]]], y0: b.min[1], y1: b.max[1] });
/** A polygon between two heights as lines (seen through everything), with a faint solid to click on. */
function wire(shape: RuinPrism, color: number, pick?: Pick) {
  const g = new THREE.Group(), n = shape.poly.length, line: number[] = [], solid: number[] = [];
  const [dx, dz] = shape.offset ?? [0, 0];
  if (shape.impact) {
    const faces = hullFaces([{ n: [0, -1, 0], d: -shape.y0 }, { n: [0, 1, 0], d: shape.y1 }, ...impactSides(shape)]);
    for (const face of faces) {
      face.forEach((p, i) => line.push(...p, ...face[(i + 1) % face.length]));
      for (let i = 2; i < face.length; i++) solid.push(...face[0], ...face[i - 1], ...face[i]);
    }
  } else shape.poly.forEach(([x, z], i) => {
    const [nx, nz] = shape.poly[(i + 1) % n];
    line.push(x, shape.y0, z, nx, shape.y0, nz, x + dx, shape.y1, z + dz, nx + dx, shape.y1, nz + dz, x, shape.y0, z, x + dx, shape.y1, z + dz);
    solid.push(x, shape.y0, z, nx, shape.y0, nz, nx + dx, shape.y1, nz + dz, x, shape.y0, z, nx + dx, shape.y1, nz + dz, x + dx, shape.y1, z + dz);
  });
  const lines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(line, 3)), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));
  lines.renderOrder = 10;
  g.add(lines);
  if (pick) {
    // (Its sides, and its top and foot.)
    if (!shape.impact) for (const tri of THREE.ShapeUtils.triangulateShape(shape.poly.map(([x, z]) => new THREE.Vector2(x, z)), [])) for (const y of [shape.y0, shape.y1]) for (const i of tri) solid.push(shape.poly[i][0] + (y === shape.y1 ? dx : 0), y, shape.poly[i][1] + (y === shape.y1 ? dz : 0));
    const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(solid, 3)), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.05, depthWrite: false, side: THREE.DoubleSide }));
    mesh.userData.pick = pick;
    g.add(mesh);
  }
  return g;
}
function discard(group: THREE.Group) {
  group.traverse(o => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
  group.clear();
}
const same = (a?: Pick, b?: Pick) => !!a && !!b && a.list === b.list && a.index === b.index;
const colorOf = (p: Pick) => (same(selected, p) ? COLOR.pick : COLOR[p.list]);
const shapeOf = (p: Pick): RuinPrism => (p.list === 'blocks' ? boxPrism(map.blocks[p.index]) : map.cuts[p.index]);

const knob = new THREE.BoxGeometry(1, 1, 1);
/** The selected cutter's corners, to drag. */
function drawPoints() {
  for (const p of points.children) ((p as THREE.Mesh).material as THREE.Material).dispose();
  points.clear();
  if (selected?.list !== 'cuts' || !cutWires.visible) return;
  const c = map.cuts[selected.index], index = selected.index, chosen = selected.point;
  if (c.impact) return;
  c.poly.forEach(([x, z], point) => {
    const m = new THREE.Mesh(knob, new THREE.MeshBasicMaterial({ color: point === chosen ? COLOR.pick : COLOR.point, depthTest: false, transparent: true }));
    m.position.set(x + (c.offset?.[0] ?? 0), Math.max(c.y0, c.y1), z + (c.offset?.[1] ?? 0));
    m.renderOrder = 11;
    m.userData.pick = { list: 'cuts', index, point } satisfies Pick;
    points.add(m);
  });
}
/** The wireframes of the blocks and the cutters, as the map has them now. */
function drawWires() {
  discard(blockWires);
  discard(cutWires);
  map.blocks.forEach((_, index) => { const p: Pick = { list: 'blocks', index }; blockWires.add(wire(shapeOf(p), colorOf(p), p)); });
  map.cuts.forEach((_, index) => { const p: Pick = { list: 'cuts', index }; cutWires.add(wire(shapeOf(p), colorOf(p), p)); });
  drawPoints();
}
/** One box's or cutter's wireframe again, as it's dragged. */
function redraw(p: Pick) {
  const group = p.list === 'blocks' ? blockWires : cutWires, old = group.children[p.index] as THREE.Group;
  const next = wire(shapeOf(p), colorOf(p), { list: p.list, index: p.index });
  discard(old);
  group.children[p.index] = next;
  next.parent = group;
  drawPoints();
}

const propPaint = new THREE.MeshLambertMaterial({ vertexColors: true });
const propGeometries = new Map<PropKind, THREE.BufferGeometry>();
/** A roof prop's near model, made once. */
function propGeometry(kind: PropKind) {
  if (!(OUTPOST_MODELS as readonly string[]).includes(kind)) return undefined;
  let g = propGeometries.get(kind);
  if (!g) propGeometries.set(kind, g = outpostMesh(kind as typeof OUTPOST_MODELS[number], false));
  return g;
}

/** Builds the map's city again and draws it. */
function generate() {
  viewCut.disabled = !map.cuts.length;
  const t0 = performance.now();
  try {
    const { plan, blocks } = buildMap(map);
    buildings.clear();
    const used = new Set<string>();
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    for (const s of plan.sections) {
      const mesh = new THREE.Mesh(geometryOf(plan.kinds[s.kind], used), concrete);
      if (s.column) {
        const index = map.blocks.findIndex(b => Math.abs(b.min[0] + b.max[0] - 2 * s.pos[0]) < 0.01
          && Math.abs(b.min[2] + b.max[2] - 2 * s.pos[2]) < 0.01 && Math.abs(Math.max(0, b.min[1]) - s.pos[1]) < 1.51);
        if (index !== -1) mesh.userData.pick = { list: 'blocks', index };
      }
      mesh.castShadow = mesh.receiveShadow = true;
      q.setFromAxisAngle(up, (s.turn * Math.PI) / 2);
      mesh.matrix.compose(new THREE.Vector3(...s.pos), q, new THREE.Vector3(...s.scale));
      mesh.matrixAutoUpdate = false;
      buildings.add(mesh);
    }
    // Reuse untouched neighbours. Release old designs on every seed
    // change so scrubbing the slider never retains hundreds of meshes.
    for (const [key, g] of geometries) if (!used.has(key)) {
      g.dispose();
      geometries.delete(key);
    }
    // (The roofs' equipment, the enemy camps' own, painted as it's modelled.)
    for (const site of plan.roofSites ?? []) for (const p of site.props) {
      const geometry = propGeometry(p.kind);
      if (!geometry) continue;
      const mesh = new THREE.Mesh(geometry, propPaint);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.position.set(...p.foot);
      mesh.rotation.y = p.yaw;
      buildings.add(mesh);
    }
    discard(landingWires);
    for (const b of blocks) landingWires.add(wire(boxPrism({ min: [b.min[0], Math.max(b.min[1], 0), b.min[2]], max: b.max }), COLOR.landing));
    $('status').textContent = `${plan.buildings.length} buildings, ${plan.sections.length} sections, ${blocks.length} landing blocks. Built in ${Math.round(performance.now() - t0)} ms.`;
  } catch (e) {
    $('status').textContent = `Couldn't build this map: ${(e as Error).message}`;
  }
}
let pending = 0;
/** Saves the map and builds it again (soon: sliders and drags call this many times a second). */
function changed(redrawAll = true) {
  if (redrawAll) drawWires();
  const text = JSON.stringify(map);
  localStorage.setItem(STORE, text);
  $<HTMLTextAreaElement>('json').value = text;
  clearTimeout(pending);
  pending = window.setTimeout(generate, 40);
}

// --- What's selected: where it is and how big, as numbers. ---
type Bounds = { x: number; z: number; w: number; d: number; y0: number; y1: number };
const FIELDS = ['x', 'z', 'w', 'd', 'y0', 'y1'] as const;
function boundsOf(p: Pick): Bounds {
  const s = shapeOf(p), xs = s.poly.map(q => q[0]), zs = s.poly.map(q => q[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0, y0: Math.min(s.y0, s.y1), y1: Math.max(s.y0, s.y1) };
}
/** Moves and sizes it to these bounds: a cutter's polygon keeps its shape, stretched. */
function setBounds(p: Pick, v: Bounds, was = boundsOf(p), from = p.list === 'cuts' ? map.cuts[p.index].poly : undefined) {
  const w = Math.max(6, v.w), d = Math.max(6, v.d), y1 = Math.max(v.y0 + (p.list === 'blocks' ? 6 : 4), v.y1);
  if (p.list === 'blocks') {
    map.blocks[p.index] = { ...map.blocks[p.index], min: [v.x - w / 2, v.y0, v.z - d / 2], max: [v.x + w / 2, y1, v.z + d / 2] };
    return;
  }
  const c = map.cuts[p.index];
  c.poly = from!.map(([x, z]) => [v.x + ((x - was.x) * w) / Math.max(was.w, 1e-6), v.z + ((z - was.z) * d) / Math.max(was.d, 1e-6)]);
  c.y0 = v.y0;
  c.y1 = y1;
}
function showSelected() {
  const b = selected && boundsOf(selected);
  $('block-style').classList.toggle('inactive', selected?.list !== 'blocks');
  $<HTMLSelectElement>('f-style').value = selected?.list === 'blocks' ? map.blocks[selected.index].style ?? '' : '';
  $<HTMLButtonElement>('focus').disabled = !selected;
  $('selected').classList.toggle('inactive', !b);
  const cut = selected?.list === 'cuts' ? map.cuts[selected.index] : undefined;
  $('offset').hidden = !cut;
  $<HTMLInputElement>('offset-x').value = String(cut?.offset?.[0] ?? 0);
  $<HTMLInputElement>('offset-z').value = String(cut?.offset?.[1] ?? 0);
  $('points').classList.toggle('inactive', !cut || !!cut.impact);
  $('impact-options').hidden = !cut?.impact;
  if (cut?.impact) {
    $<HTMLInputElement>('impact-noise').value = String(cut.impact.noise);
    $('impact-value').textContent = Math.round(cut.impact.noise * 100) + '%';
  }
  $('selected-title').textContent = !selected ? 'Nothing selected' : selected.list === 'blocks' ? `Block ${selected.index + 1}`
    : cut?.impact ? `Impact ${selected.index + 1}` : `Destruction ${selected.index + 1}${selected.point === undefined ? '' : `, corner ${selected.point + 1}`}`;
  for (const f of FIELDS) $<HTMLInputElement>(`f-${f}`).value = b ? String(Math.round(b[f] * 10) / 10) : '';
}
function select(p?: Pick) {
  selected = p;
  drawWires();
  showSelected();
}
for (const f of FIELDS) $<HTMLInputElement>(`f-${f}`).addEventListener('change', () => {
  if (!selected) return;
  const v = Object.fromEntries(FIELDS.map(k => [k, +$<HTMLInputElement>(`f-${k}`).value])) as Bounds;
  if (FIELDS.every(k => Number.isFinite(v[k]))) { setBounds(selected, v); changed(); }
  showSelected();
});

for (const axis of ['x', 'z']) $(`offset-${axis}`).addEventListener('change', () => {
  if (selected?.list !== 'cuts') return;
  const cut = map.cuts[selected.index];
  cut.offset = [+$<HTMLInputElement>('offset-x').value, +$<HTMLInputElement>('offset-z').value];
  changed();
});

$('f-style').addEventListener('change', (e) => {
  if (selected?.list !== 'blocks') return;
  const v = (e.target as HTMLSelectElement).value, b = map.blocks[selected.index];
  if (v === 'brutalist' || v === 'scifi') b.style = v; else delete b.style;
  changed();
});

// --- Laying out a district: its seed and size; the map it replaces kept, to go back to. ---
const SIZES = { small: { blocks: 3, rows: 1 }, district: { blocks: 4, rows: 2 }, large: { blocks: 6, rows: 2 } } as const;
const planSeed = $<HTMLInputElement>('plan-seed');
let before: RuinMap | undefined;
planSeed.addEventListener('input', () => { $('plan-seed-value').textContent = planSeed.value; });
$('plan').addEventListener('click', () => {
  before = structuredClone(map);
  $('undo').classList.remove('inactive');
  const next = districtMap(+planSeed.value, SIZES[$<HTMLSelectElement>('plan-size').value as keyof typeof SIZES]);
  // (The generator's own options stay as they were.)
  replace({ ...next, seed: map.seed, bridges: map.bridges, style: map.style, destruction: map.destruction }, true);
});
$('undo').addEventListener('click', () => {
  if (!before) return;
  replace(before, true);
  before = undefined;
  $('undo').classList.add('inactive');
});
/** Fit every corner, including the closest one, in the visible area
 * alongside the inspector. Keep a selection centred while orbiting. */
function frame(pick?: Pick) {
  const items = pick ? [shapeOf(pick)] : map.blocks.map(boxPrism);
  if (!items.length) return;
  const pts = items.flatMap(c => c.poly.flatMap(([x, z]) => [
    new THREE.Vector3(x, c.y0, z),
    new THREE.Vector3(x + (c.offset?.[0] ?? 0), c.y1, z + (c.offset?.[1] ?? 0)),
  ]));
  const bounds = new THREE.Box3().setFromPoints(pts);
  bounds.getCenter(controls.target);
  const direction = new THREE.Vector3(-0.39, pick ? 0.34 : 0.235, 1).normalize();
  const right = new THREE.Vector3().crossVectors(camera.up, direction).normalize();
  const up = new THREE.Vector3().crossVectors(direction, right);
  const v = Math.tan(camera.fov * Math.PI / 360), h = v * viewWidth() / innerHeight;
  const distance = Math.max(...pts.map(pt => {
    const d = pt.sub(controls.target);
    return d.dot(direction) + 1.1 * Math.max(Math.abs(d.dot(right)) / h, Math.abs(d.dot(up)) / v);
  }));
  camera.position.copy(controls.target).addScaledVector(direction, distance);
  controls.update();
}
$('fit').addEventListener('click', () => frame());
$('focus').addEventListener('click', () => frame(selected));
viewCut.addEventListener('click', () => {
  if (map.cuts.length) frame({ list: 'cuts', index: nextCut++ % map.cuts.length });
});

// --- The generator's options. ---
const seed = $<HTMLInputElement>('seed'), damage = $<HTMLInputElement>('damage');
const breakSeed = $<HTMLInputElement>('break-seed');
const amounts = ['level', 'edges', 'rebar', 'debris'] as const;
function showOptions() {
  seed.value = String(map.seed);
  $('seed-value').textContent = String(map.seed);
  damage.value = String(map.damage);
  $('damage-value').textContent = `${Math.round(map.damage * 100)}%`;
  $<HTMLFieldSetElement>('finish').disabled = !detail.checked;
  const finish = { ...DEFAULT_DESTRUCTION, ...map.destruction };
  breakSeed.value = String(finish.seed);
  for (const key of amounts) {
    $<HTMLInputElement>(key).value = String(finish[key]);
    $(key + '-value').textContent = Math.round(100 * finish[key]) + '%';
  }
  $<HTMLInputElement>('bridges').checked = map.bridges;
  $<HTMLSelectElement>('style').value = map.style;
}
function setFinish(key: keyof typeof DEFAULT_DESTRUCTION, value: number) {
  map.destruction = { ...(map.destruction ?? DEFAULT_DESTRUCTION), [key]: value };
  showOptions();
  changed(false);
}
for (const key of amounts) {
  const control = $<HTMLInputElement>(key);
  control.addEventListener('input', () => setFinish(key, control.valueAsNumber));
}
breakSeed.addEventListener('change', () => setFinish('seed', Math.max(0, Math.min(999, Math.round(+breakSeed.value)))));
$('reroll').addEventListener('click', () => setFinish('seed', (+breakSeed.value + 1 + Math.floor(Math.random() * 999)) % 1000));
seed.addEventListener('input', () => { map.seed = +seed.value; showOptions(); changed(false); });
$('random').addEventListener('click', () => { map.seed = 1 + Math.floor(Math.random() * 999); showOptions(); changed(false); });
damage.addEventListener('input', () => { map.damage = +damage.value; showOptions(); changed(false); });
$('bridges').addEventListener('change', (e) => { map.bridges = (e.target as HTMLInputElement).checked; changed(false); });
$('style').addEventListener('change', (e) => { map.style = (e.target as HTMLSelectElement).value as RuinMap['style']; changed(false); });

const shown = (id: string, group: THREE.Object3D) => {
  const box = $<HTMLInputElement>(id), apply = () => { group.visible = box.checked; };
  box.addEventListener('change', () => {
    apply();
    // (What can't be seen can't stay selected.)
    if (selected && !(selected.list === 'blocks' ? blockWires : cutWires).visible) select(); else drawPoints();
  });
  apply();
};
shown('show-blocks', blockWires);
shown('show-cuts', cutWires);
shown('show-building', buildings);
shown('show-landing', landingWires);

// The impact tool picks the concrete itself, even through a selected
// wireframe. Stop after one placement so orbit and drag work as usual.
let placing = false;
function placeImpact(on: boolean) {
  placing = on;
  $('impact').setAttribute('aria-pressed', String(on));
  $('impact-hint').hidden = !on;
  canvas.style.cursor = on ? 'crosshair' : '';
  if (on) buildings.visible = $<HTMLInputElement>('show-building').checked = true;
}
$('impact').addEventListener('click', () => placeImpact(!placing));
window.addEventListener('keydown', e => { if (e.key === 'Escape') placeImpact(false); });
function editImpact(reshape: boolean) {
  const impact = selected?.list === 'cuts' && map.cuts[selected.index].impact;
  if (!impact) return;
  if (reshape) impact.seed = impactIndex(impact.seed + 1);
  else impact.noise = $<HTMLInputElement>('impact-noise').valueAsNumber;
  showSelected();
  changed();
}
$('impact-noise').addEventListener('input', () => editImpact(false));
$('reshape').addEventListener('click', () => editImpact(true));

// --- Adding and removing. ---
const snap = (v: number) => Math.round(v / SNAP) * SNAP;
/** Keep the points in angular order and cut back two uneven notches. */
function chunk(x: number, z: number, r: number): [number, number][] {
  const turn = Math.random() * Math.PI * 2;
  return Array.from({ length: 9 }, (_, i): [number, number] => {
    const a = turn + (i / 9) * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
    const l = r * (i === 0 || i === 4 ? 0.52 + 0.13 * Math.random() : 0.85 + 0.3 * Math.random());
    return [snap(x + Math.cos(a) * l), snap(z + Math.sin(a) * l)];
  });
}
function add(list: Pick['list']) {
  placeImpact(false);
  const x = snap(controls.target.x), z = snap(controls.target.z);
  const under = selected?.list === 'blocks' ? map.blocks[selected.index] : undefined;
  if (list === 'blocks' && under) {
    // On the selected block, narrower than it: how a tower that narrows as it climbs is drawn.
    const w = under.max[0] - under.min[0], d = under.max[2] - under.min[2], ix = snap(Math.max(2, w * 0.12)), iz = snap(Math.max(2, d * 0.12));
    if (w - 2 * ix >= 8 && d - 2 * iz >= 8) map.blocks.push({ min: [under.min[0] + ix, under.max[1], under.min[2] + iz], max: [under.max[0] - ix, under.max[1] + snap(Math.max(40, Math.min(100, (under.max[1] - under.min[1]) * 0.4))), under.max[2] - iz] });
    else map.blocks.push({ min: [x - 20, 0, z - 18], max: [x + 20, 200, z + 18] });
  } else if (list === 'blocks') map.blocks.push({ min: [x - 20, 0, z - 18], max: [x + 20, 200, z + 18] });
  else {
    const on = under;
    if (on) {
      // A bite out of the selected block: about one of its top corners, down a part of it and up past its top.
      const w = on.max[0] - on.min[0], d = on.max[2] - on.min[2], h = on.max[1] - on.min[1], sx = Math.random() < 0.5 ? -1 : 1, sz = Math.random() < 0.5 ? -1 : 1;
      const cx = sx < 0 ? on.min[0] : on.max[0], cz = sz < 0 ? on.min[2] : on.max[2];
      const poly = cornerBite(cx, cz, -sx * w * 0.55, -sz * d * 0.55, Math.random, snap);
      map.cuts.push({ poly, y0: snap(on.max[1] - Math.min(80, h * 0.3)), y1: snap(on.max[1] + 8) });
    } else map.cuts.push({ poly: chunk(x, z, 24), y0: 100, y1: 152 });
  }
  const box = $<HTMLInputElement>(list === 'blocks' ? 'show-blocks' : 'show-cuts');
  box.checked = true;
  (list === 'blocks' ? blockWires : cutWires).visible = true;
  select({ list, index: map[list].length - 1 });
  changed();
}
$('add-block').addEventListener('click', () => add('blocks'));
$('add-cut').addEventListener('click', () => add('cuts'));
function remove() {
  if (!selected) return;
  map[selected.list].splice(selected.index, 1);
  select();
  changed();
}
$('delete').addEventListener('click', remove);
$('duplicate').addEventListener('click', () => {
  if (!selected) return;
  const b = boundsOf(selected), list = selected.list;
  if (list === 'blocks') map.blocks.push(structuredClone(map.blocks[selected.index])); else map.cuts.push(structuredClone(map.cuts[selected.index]));
  const copy: Pick = { list, index: map[list].length - 1 };
  setBounds(copy, { ...b, x: b.x + b.w + 20 });
  select(copy);
  changed();
});
$('add-point').addEventListener('click', () => {
  if (selected?.list !== 'cuts') return;
  const poly = map.cuts[selected.index].poly, n = poly.length, len = (i: number) => Math.hypot(poly[(i + 1) % n][0] - poly[i][0], poly[(i + 1) % n][1] - poly[i][1]);
  // (After the selected corner; or, none selected, in the middle of the longest side.)
  const i = selected.point ?? poly.reduce((best, _, k) => (len(k) > len(best) ? k : best), 0), a = poly[i], b = poly[(i + 1) % n];
  poly.splice(i + 1, 0, [snap((a[0] + b[0]) / 2), snap((a[1] + b[1]) / 2)]);
  select({ list: 'cuts', index: selected.index, point: i + 1 });
  changed();
});
$('remove-point').addEventListener('click', () => {
  if (selected?.list !== 'cuts') return;
  const poly = map.cuts[selected.index].poly;
  if (poly.length <= 3) return;
  poly.splice(selected.point ?? poly.length - 1, 1);
  select({ list: 'cuts', index: selected.index });
  changed();
});
window.addEventListener('keydown', (e: KeyboardEvent) => {
  if ((e.key === 'Delete' || e.key === 'Backspace') && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) remove();
});
function replace(next: RuinMap, reframe = false) {
  placeImpact(false);
  map = next;
  nextCut = 0;
  selected = undefined;
  showOptions();
  showSelected();
  changed();
  if (reframe) frame();
}
$('copy').addEventListener('click', () => { void navigator.clipboard?.writeText($<HTMLTextAreaElement>('json').value); });
$('load').addEventListener('click', () => {
  const next = parseMap($<HTMLTextAreaElement>('json').value);
  if (next) replace(next, true); else $('status').textContent = 'That isn’t a map: it needs a seed, blocks and cuts.';
});
$('reset').addEventListener('click', () => replace(sampleMap(), true));

// --- Picking and dragging: across the ground, or (with Shift) the top up and down; a cutter's corner on its own. ---
const ray = new THREE.Raycaster(), pointer = new THREE.Vector2();
const aim = (e: PointerEvent) => {
  const r = canvas.getBoundingClientRect();
  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(pointer, camera);
};
let drag: { pick: Pick; plane: THREE.Plane; from: THREE.Vector3; was: Bounds; poly?: [number, number][]; lift: boolean; moved: boolean } | undefined;
let down: [number, number] | undefined;
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  down = [e.clientX, e.clientY];
  aim(e);
  if (placing) return;
  // A corner of the selected cutter first; then the one already selected, wherever it's seen; then the nearest.
  const corner = ray.intersectObjects(points.children, false)[0];
  const solids = [...(blockWires.visible ? blockWires.children : []), ...(cutWires.visible ? cutWires.children : [])].flatMap(g => g.children.filter(c => c.userData.pick));
  const hits = ray.intersectObjects(solids, false), hit = corner ?? hits.find(h => same(h.object.userData.pick, selected)) ?? hits[0];
  if (!hit) return;
  const pick = { ...(hit.object.userData.pick as Pick) }, lift = e.shiftKey && pick.point === undefined;
  const normal = lift ? camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize() : new THREE.Vector3(0, 1, 0);
  drag = {
    pick, plane: new THREE.Plane().setFromNormalAndCoplanarPoint(normal, hit.point), from: hit.point.clone(), was: boundsOf(pick), lift, moved: false,
    poly: pick.list === 'cuts' ? map.cuts[pick.index].poly.map(q => [q[0], q[1]]) : undefined,
  };
  controls.enabled = false;
  canvas.setPointerCapture(e.pointerId);
  if (!same(selected, pick) || selected?.point !== pick.point) select(pick);
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  aim(e);
  const at = ray.ray.intersectPlane(drag.plane, new THREE.Vector3());
  if (!at) return;
  const { pick, was, poly } = drag;
  if (pick.point !== undefined) map.cuts[pick.index].poly[pick.point] = [snap(poly![pick.point][0] + at.x - drag.from.x), snap(poly![pick.point][1] + at.z - drag.from.z)];
  else if (drag.lift) setBounds(pick, { ...was, y1: snap(was.y1 + at.y - drag.from.y) }, was, poly);
  else setBounds(pick, { ...was, x: was.x + snap(at.x - drag.from.x), z: was.z + snap(at.z - drag.from.z) }, was, poly);
  drag.moved = true;
  // (Only its wireframe follows the pointer: the buildings are built again when it's let go.)
  redraw(pick);
  showSelected();
});
canvas.addEventListener('pointerup', (e) => {
  const still = down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4;
  if (drag) { if (drag.moved) changed(); drag = undefined; controls.enabled = true; }
  else if (still && e.button === 0) {
    aim(e);
    const hit = buildings.visible && ray.intersectObjects(buildings.children, false).find(h => h.object.userData.pick);
    if (placing) {
      if (hit) {
        // Centre the bowl just behind the cladding, including on turned buildings.
        const r = 14;
        const normal = hit.face!.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld));
        const { x, y, z } = hit.point.clone().addScaledVector(normal, -0.14 * r);
        const cut = boxPrism({ min: [x - r, y - r, z - r], max: [x + r, y + r, z + r] });
        cut.impact = { noise: 0.85, seed: impactIndex(map.seed + map.cuts.length) };
        map.cuts.push(cut);
        placeImpact(false);
        cutWires.visible = $<HTMLInputElement>('show-cuts').checked = true;
        select({ list: 'cuts', index: map.cuts.length - 1 });
        changed(false);
      }
    } else if (hit) {
      blockWires.visible = $<HTMLInputElement>('show-blocks').checked = true;
      select(hit.object.userData.pick);
    } else select();
  }
  down = undefined;
});

// --- Go. ---
const viewWidth = () => Math.max(innerWidth * 0.5, innerWidth - $('panel').getBoundingClientRect().right);
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.setViewOffset(innerWidth, innerHeight, (viewWidth() - innerWidth) / 2, 0, innerWidth, innerHeight);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();
renderer.setAnimationLoop(() => {
  controls.update();
  sky.position.copy(camera.position);
  const distance = camera.position.distanceTo(controls.target);
  fog.near = distance * 1.1;
  fog.far = distance * 2.5;
  // (A cutter's corners, the same size on screen however far off.)
  for (const p of points.children) p.scale.setScalar(Math.max(2, camera.position.distanceTo(p.position) * 0.012));
  // (The sun's shadow follows what's being looked at.)
  sun.target.position.copy(controls.target);
  const radius = THREE.MathUtils.clamp(distance * 0.58, 75, 1200);
  const shadow = sun.shadow.camera;
  shadow.left = shadow.bottom = -radius;
  shadow.right = shadow.top = radius;
  shadow.updateProjectionMatrix();
  sun.shadow.normalBias = radius / 1300;
  sun.position.copy(sun.target.position).add(new THREE.Vector3(-560, 530, 320));
  renderer.render(scene, camera);
});

async function start() {
  // The game's tiled plaster holds value, warmth, wear and bristle
  // marks together. Damaged faces also use the game's aggregate tile.
  const plaster = plasterTexture();
  const grey = new THREE.MeshStandardMaterial({ vertexColors: true, map: plaster, color: new THREE.Color(0xdad8d4), roughness: 1, metalness: 0 });
  grey.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      vec4 wash = texture2D(map, vMapUv * vec2(0.115, 0.077)) - 0.5;
      // Keep the broad wash at street scale. Ease the small brush marks
      // out of the skyline before they start to read as speckles.
      float detail = 1.0 - 0.68 * smoothstep(65.0, 355.0, length(vViewPosition));
      vec4 coat = (texture2D(map, vMapUv * 0.325 + 0.045 * wash.rg) - 0.5) * detail;
      float dry = smoothstep(0.15, 0.36, coat.b + 0.24 * wash.r);
      diffuseColor.rgb *= 0.84 + 0.23 * wash.r + 0.31 * coat.r + 0.16 * wash.a + 0.16 * coat.a + 0.055 * dry
        + vec3(0.12, -0.015, -0.16) * (wash.g + 0.52 * coat.g);`);
    bindRubble(shader);
  };
  concrete = grey;
  showOptions();
  showSelected();
  changed();
  frame();
}
start().catch((e) => { $('status').textContent = `Couldn't load the kit: ${(e as Error).message}`; });
// (For checking from the console and from tests.)
Object.assign(window, { maker: { get map() { return map; }, get selected() { return selected; }, scene, camera, controls, generate } });
