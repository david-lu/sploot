/**
 * soar: the page. Input, the loop (the flight stepped at a fixed 120 Hz), the
 * chase camera and the HUD.
 */

import * as THREE from 'three';
import emmaUrl from '../../monet/public/characters/emma.glb?url';
import animationsUrl from '../../monet/public/animations/iglesias.glb?url';
import { Character } from './character';
import { type Controls, Flyer, LANDING_TIME, REACH } from './flight';
import { HAZE, SKY, SKY_FILL, SUN, WorldView } from './scene';
import { Gunners, HIT_RADIUS } from './npcs';
import { GunnersView } from './npcsView';
import { GunnerBodies } from './gunnerBody';
import { Sky } from './sky';
import { SunGlare } from './glare';
import { Panel, type GradientStop } from './panel';
import { City, SATURATION as BUILDING_SATURATION } from './city';
import { CitySolid } from './solid';
import { CloudRenderer } from './clouds';
import { Sound } from './sound';
import { UPDRAFT_NAMES, floorBelow, makeWorld, type Vec3 } from './world';

const world = makeWorld();
const flyer = new Flyer(world);
// The sound (sound.ts): started on the first key or click, as browsers ask.
const sound = new Sound(import.meta.env.BASE_URL);
for (const type of ['pointerdown', 'keydown'] as const) window.addEventListener(type, () => sound.unlock(), { capture: true });

// --- Rendering ---
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.shadowMap.enabled = true;
/** The sharpest it's drawn (device pixels to a page pixel): the display's own, up to 2, or less if the options say. */
const FULL_RATIO = Math.min(devicePixelRatio, 2);
let MAX_RATIO = FULL_RATIO;
renderer.setPixelRatio(MAX_RATIO);
/**
 * The resolution it's drawn at, turned down when frames run late and back up
 * when there's room: sharp on a machine that keeps up, smooth on one that
 * doesn't. Judged every half second by how long frames took against the
 * quickest the display has shown it can go. A step back up that doesn't
 * hold isn't tried again for half a minute.
 */
const pace = { ratio: MAX_RATIO, best: 1 / 30, sum: 0, n: 0, clock: 0, raisedAt: -1e9, holdUntil: 0, now: 0 };
function keepPace(real: number) {
  if (real <= 0 || real > 0.25) return;
  pace.now += real; pace.sum += real; pace.n++; pace.clock += real;
  if (pace.clock < 0.5) return;
  const mean = pace.sum / pace.n;
  // (The display's own interval: the quickest half second seen, never taken as slower than 30 a second.)
  pace.best = Math.min(pace.best, mean);
  pace.sum = pace.n = pace.clock = 0;
  const late = mean > pace.best * 1.3, set = (r: number) => { pace.ratio = r; renderer.setPixelRatio(r); };
  if (late && pace.ratio > 1) {
    if (pace.now - pace.raisedAt < 4) pace.holdUntil = pace.now + 30;
    set(Math.max(1, pace.ratio - 0.25));
  } else if (!late && mean < pace.best * 1.08 && pace.ratio < MAX_RATIO && pace.now > pace.holdUntil && pace.now - pace.raisedAt > 3) {
    pace.raisedAt = pace.now;
    set(Math.min(MAX_RATIO, pace.ratio + 0.25));
  }
}
document.getElementById('app')!.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(HAZE);
scene.fog = new THREE.Fog(HAZE, 1500, 7000);
const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 16000);
const skyLight = new THREE.HemisphereLight(SKY_FILL, 0x5d7048, 1.1);
scene.add(skyLight);
const sun = new THREE.DirectionalLight(SUN, 2.4);
sun.position.set(0.5, 1, 0.3);
// The sun's shadows: the buildings' only (towers, rocks, platforms), falling on each other, on her and the gunners,
// and on the clouds. Its shadow box follows the camera about (followShadows), the light in a rig moved with it, so
// sun.position stays the sun's direction, as the sky and the clouds read it.
const sunRig = new THREE.Group();
sunRig.add(sun, sun.target);
scene.add(sunRig);
/** How far (m) from the camera, either way, the shadows reach. */
let SHADOW_REACH = 1000;
const SHADOW_MAP = 4096;
sun.castShadow = true;
sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
{ const c = sun.shadow.camera; c.left = c.bottom = -SHADOW_REACH; c.right = c.top = SHADOW_REACH; c.near = -4000; c.far = 4000; c.updateProjectionMatrix(); }
sun.shadow.bias = -0.0001;
sun.shadow.normalBias = 0.4;
// (The sky's a photograph when there is one: public/sky.jpg.)
const sky = new Sky(SKY, HAZE);
sky.sun.colour.value.set(SUN);
scene.add(sky.mesh);
// (And what looking at the sun does: its glare over the picture. glare.ts.)
const glare = new SunGlare(document.getElementById('app')!, world);
void sky.load(`${import.meta.env.BASE_URL}sky.jpg`, renderer, scene, sun);
// The clouds: raymarched volumes, laid in with the rest of the picture (clouds.ts).
const cloudRenderer = new CloudRenderer(renderer, world.clouds, sun.position);
cloudRenderer.shadowsFrom(sun);

const view = new WorldView(world);
scene.add(view.group);
// The buildings, in place of the plain boxes, when their file's there (city.ts).
const city = new City();
scene.add(city.group);
/** What's solid, once the buildings are in: their own walls, in the physics (solid.ts). Till then, the boxes. */
let solid: CitySolid | null = null;
let focused: Vec3 = [0, 0, 0];
void city.load(`${import.meta.env.BASE_URL}city/buildings.glb`, world).then(async (there) => {
  if (!there) return;
  view.blocks.visible = false;
  await CitySolid.ready;
  solid = new CitySolid(city.solids());
  // Where she starts: on the tower still, but on the building that's there now, somewhere she can stand and run:
  // the walls round the tower's top first, then the spot on it with the most level floor round it (and clear air
  // over it), facing the nearest edge she can run straight off.
  const s = world.spawn.pos, on = solid;
  on.focus([s[0], s[1], s[2]], true);
  const tower = world.blocks.find((b) => b.kind === 'tower')!;
  const floors = new Map<string, number | null>();
  const floor = (x: number, z: number) => {
    const k = `${x},${z}`;
    if (!floors.has(k)) { const y = on.floorBelow(x, tower.max[1] + 60, z); floors.set(k, y !== null && y > tower.max[1] - 40 ? y : null); }
    return floors.get(k)!;
  };
  let best: Vec3 | null = null, most = 0;
  for (let x = Math.ceil(tower.min[0]) + 1; x <= tower.max[0] - 1; x++) for (let z = Math.ceil(tower.min[2]) + 1; z <= tower.max[2] - 1; z++) {
    const y = floor(x, z);
    if (y === null || on.touches(x, y + 1.3, z, 0.9)) continue;
    let room = 0;
    for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) { const f = floor(x + i, z + j); if (f !== null && Math.abs(f - y) < 0.4) room++; }
    if (room > most) { most = room; best = [x, y, z]; }
  }
  let yaw = world.spawn.yaw;
  if (best) {
    // (Each way in turn: level floor all the way to the tower's edge, and the shortest of those.)
    let run = Infinity;
    for (const [i, j, way] of [[0, 1, 0], [1, 0, Math.PI / 2], [0, -1, Math.PI], [-1, 0, -Math.PI / 2]] as const) {
      let n = 0, x = best[0], z = best[2], level = true;
      for (; level && x > tower.min[0] && x < tower.max[0] && z > tower.min[2] && z < tower.max[2]; x += i, z += j, n++) { const f = floor(Math.round(x), Math.round(z)); level = f !== null && Math.abs(f - best[1]) < 0.6; }
      if (level && n < run) { run = n; yaw = way; }
    }
  }
  const moved = flyer.mode === 'ground' && Math.hypot(flyer.pos[0] - s[0], flyer.pos[2] - s[2]) < 30 && Math.abs(flyer.pos[1] - flyer.hip - s[1]) < 5;
  world.solid = solid;
  if (best) world.spawn = { pos: best, yaw };
  // (She's put there if she's still where she started; and that's where she starts again.)
  if (moved || !best) flyer.toTower(); else flyer.checkpoint = world.spawn;
});
const gunners = new Gunners(world);
const gunnersView = new GunnersView(gunners);
scene.add(gunnersView.group);
const gunnerBodies = new GunnerBodies();
scene.add(gunnerBodies.group);

const emma = new Character();
scene.add(emma.root, emma.wings);
// (Her own shadow: in place of the dark spot she had under her.)
cloudRenderer.playerShadow([emma.root, emma.wings]);
emma.load(emmaUrl, animationsUrl, `${import.meta.env.BASE_URL}animations/ual2.glb`, `${import.meta.env.BASE_URL}animations/leap.glb`, `${import.meta.env.BASE_URL}animations/ual1.glb`, `${import.meta.env.BASE_URL}animations/moves.glb`).then(() => {
  // Her real hip height, and the paces her walk and run were keyed at (so the feet don't skate).
  const was = flyer.hip;
  flyer.hip = emma.hipHeight;
  if (flyer.mode === 'ground') flyer.pos[1] += flyer.hip - was;
  flyer.walkSpeed = emma.pace.walk;
  flyer.runSpeed = emma.pace.run;
  flyer.sprintSpeed = emma.pace.sprint;
  // Everything that first shows mid-game (her wings as the suit opens, the speed streaks) has its shader built now:
  // built on the frame it first appears, the picture stops for that frame.
  const hidden = [emma.wings, streaks].filter((o) => !o.visible);
  for (const o of hidden) o.visible = true;
  renderer.compile(scene, camera);
  for (const o of hidden) o.visible = false;
}).catch((e) => { console.error(e); banner('Couldn\'t load Emma'); });
// The gunners' bodies (the plain figures stand in until they're loaded, and if they don't).
gunnerBodies.load(`${import.meta.env.BASE_URL}characters/gunner.glb`, `${import.meta.env.BASE_URL}animations/soldier.glb`).then(() => {
  gunnerBodies.reveal(true);
  renderer.compile(scene, camera);
  gunnerBodies.reveal(false);
}).catch((e) => console.error(e));

// Wind streaks: thin ribbons hanging in the air round the camera, drawn
// along her airflow and turned to face the camera, bright at the head and
// fading to nothing at the tail. They come in from about 70 km/h, and the
// faster she goes the more of them there are, the longer, wider and brighter
// they are, and the closer they pass, until in a full dive they're tearing
// past the picture. (Ribbons, not lines: a line is a pixel wide, however
// fast she's going.)
const STREAKS = 1400;
const streakGeo = new THREE.BufferGeometry();
streakGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(STREAKS * 4 * 3), 3));
streakGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(STREAKS * 4 * 3), 3));
{
  const index = new Uint32Array(STREAKS * 6);
  for (let i = 0; i < STREAKS; i++) index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
  streakGeo.setIndex(new THREE.BufferAttribute(index, 1));
}
const streaks = new THREE.Mesh(streakGeo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false }));
streaks.frustumCulled = false;
scene.add(streaks);
const streakAt: THREE.Vector3[] = [];
/** Each streak's own length and width (shares of the longest and widest), so they're not all alike. */
const streakLen = Array.from({ length: STREAKS }, () => 0.3 + Math.random() * 0.7);
const streakWide = Array.from({ length: STREAKS }, () => 0.5 + Math.random() * 0.5);
const STREAK_TMP = { side: new THREE.Vector3(), mid: new THREE.Vector3(), tail: new THREE.Vector3() };
function updateStreaks() {
  const v = new THREE.Vector3(flyer.vel[0], flyer.vel[1], flyer.vel[2]);
  const speed = v.length();
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const airborne = flyer.mode === 'flying' || flyer.mode === 'air';
  // (show: whether they're there at all, from 20 m/s; fast: how far into the full effect, from 40 to 120 m/s.)
  const show = airborne ? clamp((speed - 20) / 20) : 0, fast = clamp((speed - 40) / 80);
  streaks.visible = show > 0.01;
  if (!streaks.visible) { streakAt.length = 0; return; }
  const count = Math.round(STREAKS * (0.25 + 0.75 * fast));
  streakGeo.setDrawRange(0, count * 6);
  // (Closer round the camera the faster she goes, so they sweep across the picture rather than hang in the distance.)
  const around = 36 - 20 * fast, c = camera.position;
  const dir = v.clone().normalize();
  const longest = Math.min(45, speed * (0.08 + 0.22 * fast));
  const widest = 0.02 + 0.07 * fast;
  const bright = show * (0.55 + 0.75 * fast);
  const pos = streakGeo.getAttribute('position') as THREE.BufferAttribute, col = streakGeo.getAttribute('color') as THREE.BufferAttribute;
  const { side, mid, tail } = STREAK_TMP;
  for (let i = 0; i < count; i++) {
    let p = streakAt[i];
    // (Spread through a box round the camera, put back ahead of it once it's passed or strayed.)
    if (!p || p.distanceTo(c) > around || p.clone().sub(c).dot(dir) < -around * 0.3) {
      p = streakAt[i] = c.clone().add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(around * 1.6)).addScaledVector(dir, around * (0.2 + Math.random() * 0.6));
    }
    const len = longest * streakLen[i];
    tail.copy(p).addScaledVector(dir, -len);
    // (Its width across the line from the camera to it, so it faces the camera.)
    mid.copy(p).add(tail).multiplyScalar(0.5).sub(c);
    side.crossVectors(dir, mid);
    const sl = side.length();
    if (sl < 1e-6) side.set(0, 0, 0); else side.multiplyScalar((widest * streakWide[i]) / sl);
    // (Fainter the further from the camera; the head bright, the tail dark: added on, dark is nothing.)
    const k = bright * (1 - 0.6 * p.distanceTo(c) / around) * (0.6 + 0.4 * streakLen[i]);
    pos.setXYZ(i * 4, p.x + side.x, p.y + side.y, p.z + side.z);
    pos.setXYZ(i * 4 + 1, p.x - side.x, p.y - side.y, p.z - side.z);
    pos.setXYZ(i * 4 + 2, tail.x + side.x * 0.3, tail.y + side.y * 0.3, tail.z + side.z * 0.3);
    pos.setXYZ(i * 4 + 3, tail.x - side.x * 0.3, tail.y - side.y * 0.3, tail.z - side.z * 0.3);
    col.setXYZ(i * 4, k, k, k); col.setXYZ(i * 4 + 1, k, k, k);
    col.setXYZ(i * 4 + 2, 0, 0, 0); col.setXYZ(i * 4 + 3, 0, 0, 0);
  }
  pos.needsUpdate = true;
  col.needsUpdate = true;
}

/**
 * The picture shaking at speed: from about 220 km/h, harder up to about 500,
 * a small, quick, uneven jitter in where the camera looks (several sines at
 * odd rates, so it never repeats). It's put on for drawing only and taken off
 * again after, so nothing that reads the camera feels it. Off in the options,
 * and never in motion sickness mode.
 */
const shake = { t: 0, saved: new THREE.Quaternion() };
function shakeOn(dt: number): boolean {
  const speed = Math.hypot(flyer.vel[0], flyer.vel[1], flyer.vel[2]);
  const amount = options.shake && !options.sick && (flyer.mode === 'flying' || flyer.mode === 'air') ? Math.pow(Math.max(0, Math.min(1, (speed - 28) / 100)), 1.5) : 0;
  if (amount < 0.002) return false;
  const t = (shake.t += dt), a = 0.007 * amount;
  shake.saved.copy(camera.quaternion);
  camera.rotateX(a * (0.55 * Math.sin(t * 41) + 0.3 * Math.sin(t * 67 + 1.3) + 0.15 * Math.sin(t * 113 + 2.9)));
  camera.rotateY(a * (0.55 * Math.sin(t * 47 + 2.1) + 0.3 * Math.sin(t * 73 + 0.4) + 0.15 * Math.sin(t * 109 + 1.7)));
  camera.rotateZ(a * 0.6 * (0.6 * Math.sin(t * 29 + 0.7) + 0.4 * Math.sin(t * 59 + 2.2)));
  return true;
}


function resize() {
  // (The picture has the page but for the options' panel at the right.)
  const app = document.getElementById('app')!, w = Math.max(1, app.clientWidth), h = Math.max(1, app.clientHeight);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// --- Input ---
const keys = new Set<string>();
/** Esc pauses: nothing moves (the picture still draws) until it's pressed again. */
let paused = false;
let jumpPressed = false, meleePressed = false;
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.code === 'Tab') { e.preventDefault(); if (!paused) mouseMode(!cam.free); return; }
  if (e.code === 'Escape') { paused = !paused; sound.pause(paused); if (paused) mouseMode(false); document.getElementById('paused')!.classList.toggle('show', paused); keys.clear(); return; }
  if (paused) return;
  keys.add(e.code);
  if (e.code === 'Space') { jumpPressed = true; e.preventDefault(); }
  if (e.code === 'KeyF' && !e.repeat) meleePressed = true;
  if (e.code === 'KeyR') flyer.respawn();
  if (e.code === 'KeyT') flyer.toTower();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

// The camera: orbited by dragging, zoomed by the wheel.
const cam = { /** Flying: 'path' follows the way she's going and stays level where it can; 'body' is motion sickness mode: locked to her, roll and all. (A switch in the options' panel.) */ mode: 'path' as 'path' | 'body', yaw: world.spawn.yaw, pitch: 0.25, offYaw: 0, offPitch: 0, zoom: 1, dragging: false, /** Mouse mode: the mouse looks round without a button held. */ free: false, lastDrag: -10 };
const canvas = renderer.domElement;

/** The flight camera's own right and up, in the world (its frame before any look-round or tilt is put on it). */
function steerAxes(): [Vec3, Vec3] {
  const r = new THREE.Vector3(1, 0, 0).applyQuaternion(eased.q), u = new THREE.Vector3(0, 1, 0).applyQuaternion(eased.q);
  return [[r.x, r.y, r.z], [u.x, u.y, u.z]];
}

// The options, in the panel at the right (panel.ts). Kept between visits where the browser lets it.
const options = (() => {
  const o = { sick: false, help: true, anim: true, hud: true, glare: true, glareBloom: 1, glareWash: 1, glareGhosts: 1, skyStops: [{ at: 0, colour: '#d6e0e8' }, { at: 0.3, colour: '#7fb0e8' }, { at: 1, colour: '#668dba' }] as GradientStop[], sunColour: '#fff0dc', sunSize: 3.2, sunGlow: 1, follow: true, hazeColour: '#d6e0e8', hazeAmount: 1, hazeStart: 1500, cloudLit: 1, cloudDim: 1, buildingLight: 1.7, buildingTint: '#ffffff', gradeContrast: 1, gradeSat: 1, gradeBright: 1, gradeTint: '#ffb070', gradeTintAmount: 0, sunHaze: 1, sunHazeReach: 1200, shadeSun: '#b9a6d6', hazeSun: '#f3ead8', detail: 1, buildingSat: 0.35, draw: 7000, fov: 62, sharp: FULL_RATIO, sky: 1, cloudSun: '#fff0dc', cloudShade: '#9cb6e2', cloudRich: 1.15, cloudRes: 0.5, cloudSteps: 1, cloudSmooth: 0.94, cloudDensity: 1, cloudBillow: 430, cloudWisps: 0.55, cloudLining: 0.6, cloudWind: 1, sunHeight: 60, sunTurn: 31, sunStrength: 2.4, skyStrength: 1.1, bounce: 1, hazeShade: 2500, hazeLit: 8000, shadows: true, shadowReach: 1000, sound: true, volume: 0.8, shake: true, arrows: false, wispDraw: 2500, outlines: false, edges: true, edgeReach: 300 };
  try {
    if (localStorage.getItem('soar.camera') === 'body') o.sick = true;
    Object.assign(o, JSON.parse(localStorage.getItem('soar.options') ?? '{}'));
    // (The haze's first, too-close distances, kept and never changed: the new ones.)
    if (o.hazeShade === 1200 && o.hazeLit === 3500) { o.hazeShade = 2500; o.hazeLit = 8000; }
    // (Kept from before the sun was turned up against the sky, and never changed: the new ones, so shadows show.)
    if (o.sunStrength === 1.9 && o.skyStrength === 1.6) { o.sunStrength = 2.4; o.skyStrength = 1.1; }
    // (Kept from before the palette, and never changed: the new ones, so the sun and the clouds' light agree.)
    if (o.sky === 1.35) o.sky = 1;
    if (o.cloudSun === '#fff6e4') o.cloudSun = '#fff0dc';
    if (o.cloudShade === '#6aa6f0') o.cloudShade = '#9cb6e2';
    if (o.cloudRich === 1.4) o.cloudRich = 1.15;
  } catch { /* (no storage: as they come) */ }
  return o;
})();
/** The switches for what's laid over the picture, and one of them set. */
const shown: Partial<Record<'help' | 'anim' | 'hud', HTMLInputElement>> = {};
function show(what: 'help' | 'anim' | 'hud', on: boolean) {
  options[what] = on;
  if (shown[what]) shown[what]!.checked = on;
  applyOptions();
}
/** The options as they stand, put to work (and kept). */
const BOUNCE_WHITE = new THREE.Color(0xffffff);
/**
 * Skies to pick from, each a whole look: the sky's colours from the horizon up; the sun in it (colour, size, glow,
 * height) and how bright it and the sky's light are; and the clouds to go with it (how rich, dense, big-billowed
 * and wispy, how much light carries through their edges, the light they throw back up) and how near the haze
 * closes in, in shade and in light. Not all of them are skies there are.
 */
const look = (colours: [number, string][], sunColour: string, sunSize: number, sunGlow: number, sunHeight: number, sunStrength: number, skyStrength: number, cloudRich: number, cloudDensity: number, cloudBillow: number, cloudWisps: number, cloudLining: number, bounce: number, hazeShade: number, hazeLit: number,
  more: { hazeColour: string; hazeAmount: number; hazeStart: number; cloudShade: string; cloudLit: number; cloudDim: number; buildingLight: number; buildingTint: string; gradeContrast: number; gradeSat: number; gradeBright: number; gradeTint: string; gradeTintAmount: number; sunHaze?: number; shadeSun: string; hazeSun: string }) =>
  ({ skyStops: colours.map(([at, colour]) => ({ at, colour })) as GradientStop[], sunColour, sunSize, sunGlow, sunHeight, sunStrength, skyStrength, cloudRich, cloudDensity, cloudBillow, cloudWisps, cloudLining, bounce, hazeShade, hazeLit, sunHaze: 1, ...more });
const SKIES: Record<string, ReturnType<typeof look>> = {
  'Clear day': look([[0, '#d6e0e8'], [0.3, '#7fb0e8'], [1, '#668dba']], '#fff0dc', 3.2, 1, 60, 2.4, 1.1, 1.15, 1, 430, 0.55, 0.6, 1, 5000, 12800,
    { hazeSun: '#f3ead8', hazeColour: '#d6e0e8', hazeAmount: 1, hazeStart: 1500, shadeSun: '#aab4dc', cloudShade: '#9cb6e2', cloudLit: 1, cloudDim: 1, buildingLight: 1.7, buildingTint: '#ffffff', gradeContrast: 1.05, gradeSat: 1.05, gradeBright: 1, gradeTint: '#ffffff', gradeTintAmount: 0 }),
  'Morning mist': look([[0, '#f6e6d2'], [0.12, '#e9dcd6'], [0.4, '#9cc0e6'], [1, '#6f9bd6']], '#ffe2b8', 3.6, 1.4, 22, 2.3, 1, 1.2, 0.9, 520, 0.7, 0.75, 1.1, 3500, 9000,
    { hazeSun: '#ffe9c9', hazeColour: '#dfe3ea', hazeAmount: 1.6, hazeStart: 600, shadeSun: '#c9bcd6', cloudShade: '#aebfe0', cloudLit: 1, cloudDim: 1.05, buildingLight: 1.6, buildingTint: '#fff3e6', gradeContrast: 1, gradeSat: 0.95, gradeBright: 1.03, gradeTint: '#ffe9cf', gradeTintAmount: 0.15 }),
  'Golden hour': look([[0, '#ffcf96'], [0.14, '#f7c9a6'], [0.42, '#8fa9d6'], [1, '#5f7fc0']], '#ffc27a', 4, 1.8, 12, 2.6, 0.85, 1.45, 1.15, 480, 0.6, 0.85, 0.9, 3600, 9600,
    { hazeSun: '#ffd49a', hazeColour: '#c9c0d6', hazeAmount: 1.1, hazeStart: 1200, shadeSun: '#b98fc0', cloudShade: '#8f8fc8', cloudLit: 1.05, cloudDim: 0.9, buildingLight: 1.5, buildingTint: '#ffe2c2', gradeContrast: 1.1, gradeSat: 1.15, gradeBright: 1, gradeTint: '#ffb86b', gradeTintAmount: 0.18 }),
  'Sunset fire': look([[0, '#ffb057'], [0.08, '#ff7f4f'], [0.22, '#e0567a'], [0.48, '#6f4fa8'], [1, '#2b2f73']], '#ff7a3d', 5, 2.4, 5, 2.4, 0.7, 1.7, 1.3, 560, 0.5, 0.9, 0.8, 3500, 9000,
    { hazeSun: '#ff9a5f', hazeColour: '#8f6aa8', hazeAmount: 1, hazeStart: 1400, shadeSun: '#a8558f', cloudShade: '#6a5aa6', cloudLit: 1.1, cloudDim: 0.75, buildingLight: 1, buildingTint: '#ffc9a8', gradeContrast: 1.18, gradeSat: 1.2, gradeBright: 0.97, gradeTint: '#ff7a45', gradeTintAmount: 0.2 }),
  'Violet dusk': look([[0, '#ff9aa8'], [0.1, '#e07aa8'], [0.3, '#8a5ab0'], [0.6, '#3a3582'], [1, '#17184a']], '#ff8fb0', 5, 1.8, 3, 1.5, 0.7, 1.6, 1.2, 600, 0.65, 0.85, 0.9, 3500, 9000,
    { hazeSun: '#f08ab0', hazeColour: '#6a4f9a', hazeAmount: 1, hazeStart: 1200, shadeSun: '#7a3f9a', cloudShade: '#4a3f8f', cloudLit: 0.85, cloudDim: 0.6, buildingLight: 0.75, buildingTint: '#e9c4ff', gradeContrast: 1.15, gradeSat: 1.15, gradeBright: 0.95, gradeTint: '#a05ad0', gradeTintAmount: 0.22 }),
  'Moonlit': look([[0, '#34467a'], [0.25, '#1b2752'], [1, '#070b22']], '#cfdcff', 2.6, 0.8, 42, 0.9, 0.4, 1.1, 1.1, 520, 0.6, 0.8, 0.6, 3600, 9000,
    { hazeSun: '#4a5f9a', hazeColour: '#1d2a52', hazeAmount: 1.2, hazeStart: 900, shadeSun: '#2a3a72', cloudShade: '#1f2c5c', cloudLit: 0.38, cloudDim: 0.3, buildingLight: 0.45, buildingTint: '#aabfff', gradeContrast: 1.15, gradeSat: 0.8, gradeBright: 0.9, gradeTint: '#3a5ad0', gradeTintAmount: 0.3 }),
  'Storm light': look([[0, '#d6cba6'], [0.1, '#b9b6a6'], [0.4, '#6f7b8a'], [1, '#48525f']], '#fff1c4', 3.2, 0.6, 30, 2.2, 0.8, 0.9, 2, 700, 0.35, 0.5, 0.7, 3500, 9000,
    { hazeSun: '#d6cba6', hazeColour: '#7f8a8f', hazeAmount: 1.6, hazeStart: 500, shadeSun: '#5a5a5c', cloudShade: '#3f4854', cloudLit: 0.95, cloudDim: 0.45, buildingLight: 1.1, buildingTint: '#e9e4d2', gradeContrast: 1.25, gradeSat: 0.8, gradeBright: 0.95, gradeTint: '#c9b98a', gradeTintAmount: 0.12 }),
  'Dreamscape': look([[0, '#fff0b8'], [0.1, '#ffc4e8'], [0.35, '#b9a6f5'], [0.65, '#6fd3e0'], [1, '#3f9fd0']], '#fff2b0', 5.5, 2.2, 18, 2.3, 1, 1.8, 1, 640, 0.75, 0.9, 1.2, 3500, 9000,
    { hazeSun: '#ffe0c0', hazeColour: '#c9b8f0', hazeAmount: 1, hazeStart: 1300, shadeSun: '#c98fe0', cloudShade: '#8f7fe0', cloudLit: 1.05, cloudDim: 0.95, buildingLight: 1.6, buildingTint: '#ffe6f7', gradeContrast: 1.05, gradeSat: 1.25, gradeBright: 1.02, gradeTint: '#ff9ad8', gradeTintAmount: 0.15 }),
  'Emerald world': look([[0, '#e6ff9a'], [0.1, '#9dff8a'], [0.35, '#2fae8a'], [0.7, '#0f4f52'], [1, '#062a33']], '#d9ff7a', 7, 2.5, 16, 2, 0.8, 1.7, 1.2, 600, 0.6, 0.9, 1, 3500, 9000,
    { hazeSun: '#d0ff8a', hazeColour: '#3fae8a', hazeAmount: 1.1, hazeStart: 1000, shadeSun: '#2f8f5a', cloudShade: '#0f5f5a', cloudLit: 1, cloudDim: 0.7, buildingLight: 1, buildingTint: '#d6ffd0', gradeContrast: 1.15, gradeSat: 1.1, gradeBright: 0.97, gradeTint: '#3fd08a', gradeTintAmount: 0.2 }),
};
/** What each of a look's settings is called in the panel (to show a picked one's values in their knobs). */
const SKY_KNOBS: Record<keyof ReturnType<typeof look>, string> = { skyStops: 'Sky colours', sunColour: 'Sun colour', sunSize: 'Sun size', sunGlow: 'Sun glow', sunHeight: 'Sun height', sunStrength: 'Sun strength', skyStrength: 'Sky light', cloudRich: 'Saturation', cloudDensity: 'Density', cloudBillow: 'Billow size', cloudWisps: 'Wisps', cloudLining: 'Silver lining', bounce: 'Cloud bounce', hazeShade: 'Haze in shade', hazeLit: 'Haze in light', hazeColour: 'Haze colour', hazeAmount: 'Haze amount', hazeStart: 'Haze start', cloudShade: 'Shadows, away from sun', shadeSun: 'Shadows, toward sun', cloudLit: 'Lit brightness', cloudDim: 'Shade brightness', buildingLight: 'Building brightness', buildingTint: 'Building tint', gradeContrast: 'Contrast', gradeSat: 'Colour', gradeBright: 'Brightness', gradeTint: 'Tint', gradeTintAmount: 'Tint amount', sunHaze: 'Sun in the haze', hazeSun: 'Haze toward sun' };
const SKY_KEYS = Object.keys(SKY_KNOBS) as (keyof typeof SKY_KNOBS)[];
/** The look that's set, if it's one of those as it stands ('': none of them). */
const skyNow = () => Object.keys(SKIES).find((n) => SKY_KEYS.every((k) => JSON.stringify(options[k]) === JSON.stringify(SKIES[n][k]))) ?? '';
let skyPanel: Panel | null = null;
/** The colour knobs that are set for you while the rest follows the sky (the clouds' own two). */
const followers: HTMLInputElement[] = [];
/**
 * The shadows' colour, the clouds' and the buildings' alike: one colour looking toward the sun, another looking away
 * from it, and between the two by how far round the camera is turned. It's the clouds' shaded sides and the shadows
 * on them, the light on the buildings' shaded sides (from the sky and thrown up off the clouds), and what their darks
 * are drawn towards.
 */
const litCloud = new THREE.Color(), shadeNow = new THREE.Color(), shadeAway = new THREE.Color(), lookWay = new THREE.Vector3();
function shadows() {
  camera.getWorldDirection(lookWay);
  const flat = Math.hypot(lookWay.x, lookWay.z) * Math.hypot(sun.position.x, sun.position.z) || 1;
  const toward = THREE.MathUtils.smoothstep((lookWay.x * sun.position.x + lookWay.z * sun.position.z) / flat, -0.8, 0.8);
  shadeNow.set(options.shadeSun).lerp(shadeAway.set(options.cloudShade), 1 - toward);
  skyLight.color.copy(options.follow ? shadeNow : shadeAway.set(SKY_FILL));
  shadeNow.multiplyScalar(options.cloudDim);
  cloudRenderer.setColours(litCloud, shadeNow, options.cloudRich);
  skyLight.groundColor.copy(shadeNow).lerp(BOUNCE_WHITE, 0.15).multiplyScalar(options.bounce);
}
/** The grade's tint: a wash of colour over the picture (soft light: it colours the mid-tones, leaving black black and white white). */
const gradeTint = document.createElement('div');
Object.assign(gradeTint.style, { position: 'absolute', inset: '0', pointerEvents: 'none', mixBlendMode: 'soft-light', opacity: '0' });
document.getElementById('app')!.append(gradeTint);
function applyOptions() {
  cam.mode = options.sick ? 'body' : 'path';
  for (const id of ['help', 'anim', 'hud'] as const) document.getElementById(id)!.classList.toggle('hidden', !options[id]);
  // Draw distance: where the haze has swallowed everything, with nothing drawn past it.
  const fog = scene.fog as THREE.Fog;
  // (The haze: from where it starts to where it's swallowed everything, which is the draw distance at 100%; more
  // brings that nearer, less leaves the furthest things showing through it.)
  fog.near = Math.min(options.hazeStart, options.draw * 0.9); fog.far = fog.near + (options.draw - fog.near) / Math.max(options.hazeAmount, 0.05);
  camera.far = options.draw * 1.1;
  camera.updateProjectionMatrix();
  sky.saturation.value = options.sky;
  glare.on = options.glare;
  glare.strength = { bloom: options.glareBloom, wash: options.glareWash, ghosts: options.glareGhosts };
  // The sky: its colours from the horizon up to overhead, and the sun in it. And whether the rest follows the sky: with
  // that on, the haze is the horizon's colour, the sun's light is the sun's, the light in the shade and the clouds'
  // lit sides are the sun's, and the light in the shade is the clouds' shade colour; off, those keep their own.
  sky.setGradient(options.skyStops);
  sky.sun.colour.value.set(options.sunColour); sky.sun.size.value = options.sunSize; sky.glow.value = options.sunGlow;
  // The clouds' two colours, each as bright as its knob says: the lit side the sun's colour while the rest follows
  // the sky (its own knob's otherwise), the shaded side always its own. The haze has its own colour too.
  const cloudSun = new THREE.Color(options.follow ? options.sunColour : options.cloudSun).multiplyScalar(options.cloudLit);
  (scene.fog as THREE.Fog).color.set(options.hazeColour);
  sun.color.set(options.follow ? options.sunColour : SUN);
  for (const pick of followers) pick.disabled = options.follow;
  // The buildings' concrete, and the finished picture's grade (laid on the canvas: contrast, saturation and
  // brightness as a filter on it, the tint as a wash of colour over it).
  city.setTone(options.buildingLight, options.buildingTint);
  city.setEdges(options.edges, options.edgeReach);
  cloudRenderer.setSunHaze(options.hazeSun, options.sunHaze);
  const graded = options.gradeContrast !== 1 || options.gradeSat !== 1 || options.gradeBright !== 1;
  renderer.domElement.style.filter = graded ? `brightness(${options.gradeBright}) contrast(${options.gradeContrast}) saturate(${options.gradeSat})` : '';
  gradeTint.style.background = options.gradeTint;
  gradeTint.style.opacity = String(options.gradeTintAmount);
  skyPanel?.show('Look', skyNow());
  litCloud.copy(cloudSun);
  cloudRenderer.setVolume({ resolution: options.cloudRes, steps: options.cloudSteps, smoothing: options.cloudSmooth, density: options.cloudDensity, billow: options.cloudBillow, wisps: options.cloudWisps, forward: options.cloudLining, wind: options.cloudWind }); // (clouds)
  // The updrafts' lines: wisps of cloud (in the clouds' colours), or the orange lines and arrows.
  view.setWispColours(cloudSun, new THREE.Color(options.cloudShade).multiplyScalar(options.cloudDim));
  view.setArrows(options.arrows);
  view.setWispRange(options.wispDraw);
  view.setOutlines(options.outlines);
  // Lighting: where the sun is (its height over the horizon, and round from +x towards +z), how bright it and the sky
  // are, and the buildings' shadows (on or off, and how far from the camera they reach: further, softer-edged).
  const up = THREE.MathUtils.degToRad(options.sunHeight), round = THREE.MathUtils.degToRad(options.sunTurn);
  sun.position.set(Math.cos(up) * Math.cos(round), Math.sin(up), Math.cos(up) * Math.sin(round));
  view.setWispSun(sun.position);
  sun.intensity = options.sunStrength;
  skyLight.intensity = options.skyStrength;
  // (Her shadow takes off the sun's share of the light, and a little less: it's softened by the light round about.)
  cloudRenderer.playerShadowStrength = 0.85 * options.sunStrength / Math.max(options.sunStrength + options.skyStrength, 1e-3);
  cloudRenderer.setHaze(options.hazeShade, options.hazeLit);
  // Light thrown back up off the clouds below (faked: the sky light's colour from beneath): the clouds' blue, lifted
  // a little towards white, onto the undersides and shaded sides of things.
  shadows();
  sun.castShadow = options.shadows;
  SHADOW_REACH = options.shadowReach;
  { const c = sun.shadow.camera; c.left = c.bottom = -SHADOW_REACH; c.right = c.top = SHADOW_REACH; c.updateProjectionMatrix(); }
  sound.set(options.sound, options.volume);
  MAX_RATIO = Math.min(FULL_RATIO, options.sharp);
  if (pace.ratio > MAX_RATIO) { pace.ratio = MAX_RATIO; renderer.setPixelRatio(MAX_RATIO); }
  try { localStorage.setItem('soar.options', JSON.stringify(options)); } catch { /* (not kept, then) */ }
}
{
  const panel = new Panel();
  // (First of all, as sploot's panel has its presets: a whole look to pick.)
  const preset = panel.section('Preset');
  skyPanel = panel;
  panel.choice(preset, { label: 'Look', tip: 'A whole look to start from: the sky\'s colours, its sun, the light, the clouds and the haze, all at once. Change any of them after and it\'s your own.', value: skyNow(), choices: Object.keys(SKIES), set: (name) => {
    // (A look is made with everything following the sky: its clouds and haze in its own colours.)
    Object.assign(options, SKIES[name], { skyStops: SKIES[name].skyStops.map((k) => ({ ...k })), follow: true });
    for (const k of SKY_KEYS) panel.show(SKY_KNOBS[k], k === 'skyStops' ? options.skyStops : SKIES[name][k]);
    panel.show('Everything follows', true);
    applyOptions();
  } });
  const picture = panel.section('Picture');
  panel.number(picture, { label: 'Draw distance', tip: 'How far you can see (m): past it everything is lost in the haze, and isn\'t drawn. Lower is quicker.', value: options.draw, min: 1500, max: 16000, step: 250, reset: 7000, format: (v) => `${Math.round(v)} m`, set: (v) => { options.draw = v; applyOptions(); } });
  panel.number(picture, { label: 'Building detail', tip: 'How far off buildings are drawn in full (900 m at 100%) and at a third (2,600 m); past that they\'re drawn roughly. Lower is quicker.', value: options.detail, min: 0.25, max: 4, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.detail = v; applyOptions(); } });
  panel.number(picture, { label: 'Building brightness', tip: 'How bright the buildings\' concrete is drawn (100%: as the textures are, which is dark)', value: options.buildingLight, min: 0.1, max: 3, step: 0.05, reset: 1.7, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.buildingLight = v; applyOptions(); } });
  panel.colour(picture, { label: 'Building tint', tip: 'A colour over the buildings\' concrete (white: none)', value: options.buildingTint, set: (v) => { options.buildingTint = v; applyOptions(); } });
  panel.number(picture, { label: 'Building saturation', tip: 'How rich the buildings\' colours are drawn (100%: as their textures are, moss and rust at full strength)', value: options.buildingSat, min: 0, max: 1.5, step: 0.05, reset: 0.35, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.buildingSat = v; applyOptions(); } });
  panel.toggle(picture, { label: 'Building edges', tip: 'The buildings\' hard edges picked out with a red line (a stand-in for bevels), on the ones near the camera', value: options.edges, set: (v) => { options.edges = v; applyOptions(); } });
  panel.number(picture, { label: 'Edge distance', tip: 'How far from the camera (m) the buildings\' edges are drawn: they fade out over the last third of it. Never past where buildings are drawn in full.', value: options.edgeReach, min: 50, max: 900, step: 10, reset: 300, format: (v) => `${Math.round(v)} m`, set: (v) => { options.edgeReach = v; applyOptions(); } });
  panel.toggle(picture, { label: 'Sun glare', tip: 'Looking toward the sun: a bloom round it, the picture washed out as you look straight into it, and faint ghosts of it across the picture', value: options.glare, set: (v) => { options.glare = v; applyOptions(); } });
  panel.number(picture, { label: 'Sharpness', tip: 'The most device pixels drawn to a page pixel. It\'s turned down by itself when frames run late; this is as high as it goes.', value: options.sharp, min: 0.5, max: FULL_RATIO, step: 0.25, reset: FULL_RATIO, format: (v) => `${v.toFixed(2)}×`, set: (v) => { options.sharp = v; applyOptions(); } });
  panel.number(picture, { label: 'Sky saturation', tip: 'How rich the sky photograph\'s colours are drawn (100%: as photographed)', value: options.sky, min: 0, max: 2.5, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.sky = v; applyOptions(); } });
  const grade = panel.section('Grade');
  panel.number(grade, { label: 'Contrast', tip: 'The finished picture\'s contrast', value: options.gradeContrast, min: 0.5, max: 2, step: 0.01, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeContrast = v; applyOptions(); } });
  panel.number(grade, { label: 'Colour', tip: 'The finished picture\'s saturation: how rich all its colours are', value: options.gradeSat, min: 0, max: 2.5, step: 0.01, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeSat = v; applyOptions(); } });
  panel.number(grade, { label: 'Brightness', tip: 'The finished picture, lighter or darker', value: options.gradeBright, min: 0.3, max: 2, step: 0.01, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeBright = v; applyOptions(); } });
  panel.colour(grade, { label: 'Tint', tip: 'A colour washed over the finished picture (its mid-tones; black stays black and white white)', value: options.gradeTint, set: (v) => { options.gradeTint = v; applyOptions(); } });
  panel.number(grade, { label: 'Tint amount', tip: 'How strong the tint is', value: options.gradeTintAmount, min: 0, max: 1, step: 0.01, reset: 0, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeTintAmount = v; applyOptions(); } });
  const heavens = panel.section('Sky');
  panel.gradient(heavens, { label: 'Sky colours', tip: 'The plain sky, from the horizon (left) up to overhead (right). Click the bar to add a colour, drag one to move it, drag it down off the bar to remove it. (A photograph of a sky keeps its own colours.)', value: options.skyStops, ends: ['horizon', 'overhead'], set: (v) => { options.skyStops = v; applyOptions(); } });
  panel.colour(heavens, { label: 'Sun colour', tip: 'The sun\'s disc and glow in the sky', value: options.sunColour, set: (v) => { options.sunColour = v; applyOptions(); } });
  panel.number(heavens, { label: 'Sun size', tip: 'How big the sun\'s disc is across (degrees; the real one is half a degree)', value: options.sunSize, min: 0.5, max: 15, step: 0.1, reset: 3.2, format: (v) => `${v.toFixed(1)}°`, set: (v) => { options.sunSize = v; applyOptions(); } });
  panel.number(heavens, { label: 'Sun glow', tip: 'How strong the glow in the sky round the sun is', value: options.sunGlow, min: 0, max: 4, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.sunGlow = v; applyOptions(); } });
  panel.toggle(heavens, { label: 'Everything follows', tip: 'The light takes its colours from the sky: the sunlight and the clouds\' lit sides are the sun colour, and the light in the shade is the clouds\' shade colour. Off: those keep their own (the clouds\' lit side from its own knob).', value: options.follow, set: (v) => { options.follow = v; applyOptions(); } });
  panel.colour(heavens, { label: 'Shadows, away from sun', tip: 'The colour of shadows and shaded sides, the clouds\' and the buildings\' alike, looking away from the sun', value: options.cloudShade, set: (v) => { options.cloudShade = v; applyOptions(); } });
  panel.colour(heavens, { label: 'Shadows, toward sun', tip: 'The colour of shadows and shaded sides, the clouds\' and the buildings\' alike, looking toward the sun', value: options.shadeSun, set: (v) => { options.shadeSun = v; applyOptions(); } });
  panel.colour(heavens, { label: 'Haze toward sun', tip: 'What the distance fades to looking toward the sun: the sun\'s light scattered in the air. Far-off shade goes pale and this colour', value: options.hazeSun, set: (v) => { options.hazeSun = v; applyOptions(); } });
  panel.number(heavens, { label: 'Sun in the haze', tip: 'How much of the haze round the sun takes its toward-sun colour (0%: the haze is one colour all round)', value: options.sunHaze, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.sunHaze = v; applyOptions(); } });
  panel.colour(heavens, { label: 'Haze colour', tip: 'What the distance fades to looking away from the sun: far-off shade goes pale and this colour', value: options.hazeColour, set: (v) => { options.hazeColour = v; applyOptions(); } });
  panel.number(heavens, { label: 'Haze amount', tip: 'How thick the haze is: at 100% it has swallowed everything at the draw distance; more, nearer than that; less, the furthest things still show', value: options.hazeAmount, min: 0.2, max: 4, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.hazeAmount = v; applyOptions(); } });
  panel.number(heavens, { label: 'Haze start', tip: 'How far off (m) the haze begins', value: options.hazeStart, min: 0, max: 6000, step: 50, reset: 1500, format: (v) => `${Math.round(v)} m`, set: (v) => { options.hazeStart = v; applyOptions(); } });
  panel.number(heavens, { label: 'Glare bloom', tip: 'Looking toward the sun: how strong the bloom round it over the picture is', value: options.glareBloom, min: 0, max: 3, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.glareBloom = v; applyOptions(); } });
  panel.number(heavens, { label: 'Glare wash-out', tip: 'Looking straight into the sun: how much the whole picture is washed out', value: options.glareWash, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.glareWash = v; applyOptions(); } });
  panel.number(heavens, { label: 'Lens ghosts', tip: 'How strong the faint rings strung across the picture from the sun are', value: options.glareGhosts, min: 0, max: 4, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.glareGhosts = v; applyOptions(); } });
  const clouds = panel.section('Clouds'); // (clouds)
  followers.push(panel.colour(clouds, { label: 'Sunlit', tip: 'The colour of the sun\'s light on the clouds', value: options.cloudSun, set: (v) => { options.cloudSun = v; applyOptions(); } })); // (clouds)
  panel.number(clouds, { label: 'Lit brightness', tip: 'How bright the clouds\' sunlit sides are', value: options.cloudLit, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudLit = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Shade brightness', tip: 'How bright the clouds\' shaded sides and bases are', value: options.cloudDim, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudDim = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Saturation', tip: 'How rich the clouds\' colours are drawn (100%: as the light alone makes them)', value: options.cloudRich, min: 0, max: 2.5, step: 0.05, reset: 1.15, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudRich = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Density', tip: 'How thick the clouds are: denser, more solid and darker in their shade', value: options.cloudDensity, min: 0.2, max: 3, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudDensity = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Billow size', tip: 'How big the billows the clouds are heaped from are (m): smaller, lumpier clouds', value: options.cloudBillow, min: 150, max: 1500, step: 10, reset: 430, format: (v) => `${Math.round(v)} m`, set: (v) => { options.cloudBillow = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Wisps', tip: 'How much the clouds\' edges are frayed into wisps', value: options.cloudWisps, min: 0, max: 1, step: 0.05, reset: 0.55, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudWisps = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Silver lining', tip: 'How strongly light carries on through them forwards: their edges glow when you look towards the sun', value: options.cloudLining, min: 0, max: 0.9, step: 0.05, reset: 0.6, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudLining = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Wind', tip: 'How fast the clouds\' billows drift', value: options.cloudWind, min: 0, max: 10, step: 0.1, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudWind = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Resolution', tip: 'How many cloud pixels to a page pixel, each way. Higher: sharper and steadier, but slower.', value: options.cloudRes, min: 0.25, max: 1, step: 0.05, reset: 0.5, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudRes = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Step quality', tip: 'How finely each ray looks through the clouds (more: smaller steps, less grain, slower)', value: options.cloudSteps, min: 0.5, max: 3, step: 0.1, reset: 1, format: (v) => `${v.toFixed(1)}×`, set: (v) => { options.cloudSteps = v; applyOptions(); } }); // (clouds)
  panel.number(clouds, { label: 'Smoothing', tip: 'How much each frame is averaged with the ones before: more, steadier but slower to catch up with fast turns', value: options.cloudSmooth, min: 0, max: 0.98, step: 0.01, reset: 0.94, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudSmooth = v; applyOptions(); } }); // (clouds)
  const light = panel.section('Lighting');
  const deg = (v: number) => `${Math.round(v)}°`;
  panel.number(light, { label: 'Sun height', tip: 'How high the sun stands over the horizon (degrees): lower, longer shadows and more side-lit clouds', value: options.sunHeight, min: 3, max: 90, step: 1, reset: 60, format: deg, set: (v) => { options.sunHeight = v; applyOptions(); } });
  panel.number(light, { label: 'Sun direction', tip: 'Which way the sun is, round the horizon (degrees)', value: options.sunTurn, min: 0, max: 360, step: 1, reset: 31, format: deg, set: (v) => { options.sunTurn = v; applyOptions(); } });
  panel.number(light, { label: 'Sun strength', tip: 'How bright the sun\'s light on the world is (the lit sides of things)', value: options.sunStrength, min: 0, max: 5, step: 0.05, reset: 2.4, format: (v) => v.toFixed(2), set: (v) => { options.sunStrength = v; applyOptions(); } });
  panel.number(light, { label: 'Sky light', tip: 'How bright the sky\'s light on the world is: what fills the shade (lower, darker shadows)', value: options.skyStrength, min: 0, max: 5, step: 0.05, reset: 1.1, format: (v) => v.toFixed(2), set: (v) => { options.skyStrength = v; applyOptions(); } });
  panel.number(light, { label: 'Cloud bounce', tip: 'Light thrown back up off the clouds below, onto the shaded sides and undersides of things (its colour: the clouds\' shade)', value: options.bounce, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.bounce = v; applyOptions(); } });
  panel.number(light, { label: 'Haze in shade', tip: 'How far off (m) the shaded sides of things have gone half to the sky\'s colour. Lower: the air shows sooner.', value: options.hazeShade, min: 200, max: 8000, step: 50, reset: 2500, format: (v) => `${Math.round(v)} m`, set: (v) => { options.hazeShade = v; applyOptions(); } });
  panel.number(light, { label: 'Haze in light', tip: 'How far off (m) the sunlit sides of things have gone half to the sky\'s colour: further than the shade, so the lit sides hold their value.', value: options.hazeLit, min: 200, max: 12000, step: 50, reset: 8000, format: (v) => `${Math.round(v)} m`, set: (v) => { options.hazeLit = v; applyOptions(); } });
  panel.toggle(light, { label: 'Shadows', tip: 'The buildings\' shadows from the sun, on each other, on her and the gunners, and on the clouds', value: options.shadows, set: (v) => { options.shadows = v; applyOptions(); } });
  panel.number(light, { label: 'Shadow reach', tip: 'How far from the camera shadows are drawn (m). Further reaches more, with softer, blockier edges.', value: options.shadowReach, min: 300, max: 4000, step: 100, reset: 1000, format: (v) => `${Math.round(v)} m`, set: (v) => { options.shadowReach = v; applyOptions(); } });
  const view = panel.section('Camera');
  panel.number(view, { label: 'Field of view', tip: 'How wide the camera sees, top to bottom (degrees). It widens with speed in flight, from this.', value: options.fov, min: 45, max: 90, step: 1, reset: 62, format: (v) => `${Math.round(v)}°`, set: (v) => { options.fov = v; applyOptions(); } });
  panel.toggle(view, { label: 'Screen shake', tip: 'The picture shakes a little with speed (from about 100 km/h, building to its strongest by 460). Never in motion sickness mode.', value: options.shake, set: (v) => { options.shake = v; applyOptions(); } });
  panel.toggle(view, { label: 'Motion sickness mode', tip: 'The flight camera locked to her, roll and all (off: it follows her path and stays level where it can)', value: options.sick, set: (v) => { options.sick = v; applyOptions(); } });
  const display = panel.section('Display');
  shown.help = panel.toggle(display, { label: 'Instructions', tip: 'The keys, at the bottom left', value: options.help, set: (v) => show('help', v) });
  panel.number(display, { label: 'Wisp distance', tip: 'How far off the updrafts\' wisps of cloud are drawn (m): they fade out over the last third of it. Lower is quicker and less busy.', value: options.wispDraw, min: 300, max: 8000, step: 50, reset: 2500, format: (v) => `${Math.round(v)} m`, set: (v) => { options.wispDraw = v; applyOptions(); } });
  panel.toggle(display, { label: 'Updraft outline', tip: 'A faint hatched tube round each updraft (and a ring on the ground where it starts): where its lines are, with no force of its own', value: options.outlines, set: (v) => { options.outlines = v; applyOptions(); } });
  panel.toggle(display, { label: 'Flow arrows', tip: 'The updrafts\' lines drawn as orange tubes (redder where they lift harder) with arrows riding up them, in place of the wisps of cloud', value: options.arrows, set: (v) => { options.arrows = v; applyOptions(); } });
  shown.hud = panel.toggle(display, { label: 'Flight readout', tip: 'Altitude, airspeed, climb, glide and health, at the top left', value: options.hud, set: (v) => show('hud', v) });
  const audio = panel.section('Sound');
  panel.toggle(audio, { label: 'Sound', tip: 'The wind and the sound effects, on or off', value: options.sound, set: (v) => { options.sound = v; applyOptions(); } });
  panel.number(audio, { label: 'Volume', tip: 'How loud everything is', value: options.volume, min: 0, max: 1, step: 0.05, reset: 0.8, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.volume = v; applyOptions(); } });
  shown.anim = panel.toggle(display, { label: 'Animation state', tip: 'How her animation is blended at the moment, at the top right', value: options.anim, set: (v) => show('anim', v) });
  applyOptions();
  resize();
}
canvas.addEventListener('pointerdown', (e) => { cam.dragging = true; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointerup', () => { cam.dragging = false; });
// Mouse mode (Tab, or a double-click, in and out; as sploot's own viewer has it): the pointer is locked to the
// picture and hidden, and the mouse looks round without a button held. Escape leaves it too. (Where the browser
// won't lock the pointer, the mouse still looks round unheld, the pointer left showing.)
function mouseMode(on: boolean) {
  if (on === cam.free) return;
  cam.free = on;
  if (on) {
    try { const r = (canvas.requestPointerLock as () => Promise<void> | void)(); if (r instanceof Promise) r.catch(() => {}); } catch { /* (no pointer lock: unlocked, then) */ }
  } else if (document.pointerLockElement === canvas) document.exitPointerLock();
  document.body.classList.toggle('mouse', on);
}
// (Left by the browser: Escape, or the window losing focus.)
document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement !== canvas && cam.free) mouseMode(false); });
canvas.addEventListener('dblclick', (e) => { e.preventDefault(); if (!paused) mouseMode(!cam.free); });
canvas.addEventListener('pointermove', (e) => {
  if (!cam.dragging && !cam.free) return;
  const k = 0.005;
  if (flyer.mode === 'flying') { cam.offYaw -= e.movementX * k; cam.offPitch += e.movementY * k; }
  else { cam.yaw -= e.movementX * k; cam.pitch += e.movementY * k; }
  cam.lastDrag = clock;
});
canvas.addEventListener('wheel', (e) => { cam.zoom = Math.min(4, Math.max(0.4, cam.zoom * Math.exp(e.deltaY * 0.001))); e.preventDefault(); }, { passive: false });

const controls = (): Controls => ({
  forward: keys.has('KeyW') || keys.has('ArrowUp'),
  back: keys.has('KeyS') || keys.has('ArrowDown'),
  left: keys.has('KeyA') || keys.has('ArrowLeft'),
  right: keys.has('KeyD') || keys.has('ArrowRight'),
  shift: keys.has('ShiftLeft') || keys.has('ShiftRight'),
  walk: keys.has('KeyC'),
  brake: keys.has('Space'),
  jump: false,
  cameraYaw: cam.yaw,
  // (Following her path, the keys steer by the picture: its right and its up.)
  steer: flyer.mode === 'flying' && cam.mode === 'path' && eased.hers ? steerAxes() : undefined,
});

// --- The chase camera ---
/** Flying: how fast (1/s) the camera turns to stay behind her, and how far above her line it sits (radians). */
const CAMERA_TURNS = 5, CAMERA_ABOVE = 0.2;
/** … and, following her path, how fast (1/s) it levels to the horizon when she's flying level. */
const CAMERA_LEVELS = 2.5;
/** How long (s) after she takes off the flight camera takes to come up to its full turning rate. */
const CAMERA_SETTLES = 1.2;
const eased = { pos: new THREE.Vector3(), q: new THREE.Quaternion(), hers: false, since: 0, settle: 0, roll: 0, dist: 5, lift: 0.55, follow: 20, init: false };
function placeCamera(dt: number) {
  const flying = flyer.mode === 'flying';
  // Coming round from a tumble, it follows her gently at first and catches up
  // as she does: no swinging round to her new heading, or jumping to where
  // she's been set down, the instant she wakes.
  const coming = flying ? flyer.recover : flyer.mode === 'ground' && flyer.landing === 'getup' && flyer.busy ? 1 - flyer.modeTime / LANDING_TIME.getup : 0;
  const gentle = 1 - 0.92 * coming * coming * (3 - 2 * coming);
  const k = (rate: number) => 1 - Math.exp(-rate * gentle * dt);
  const at = flyer.renderPos ?? flyer.pos;
  // (What changes between on foot and flying is eased across, not switched: where it looks on her, and how closely it follows.)
  eased.lift += ((flying ? 0.6 : 0.55) - eased.lift) * k(3);
  eased.follow += ((flying ? 12 : 20) - eased.follow) * k(3);
  eased.dist += ((flying ? 4.2 : 4.5) * cam.zoom - eased.dist) * k(2);
  let target: THREE.Vector3, look: THREE.Vector3;
  if (flying) {
    // Flying, the camera has a frame of its own (a turn in space, not a compass heading and a pitch about the
    // upright), so there's no pole for it to flip at when she points straight up or goes over the top.
    // (Picked up from wherever it's looking as she takes off.)
    // (Exactly: its frame is set so that, with the tilt it's about to have put on it, the view is the one it has now.
    // And it starts turning from rest, coming up to its full rate over a second: no lurch as she takes off.)
    if (!eased.hers) {
      cam.offYaw = 0; cam.offPitch = 0;
      eased.q.copy(camera.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), CAMERA_ABOVE));
      eased.hers = true; eased.since = 0;
    }
    eased.since += dt;
    const into = Math.min(1, eased.since / CAMERA_SETTLES), turns = CAMERA_TURNS * into * into * (3 - 2 * into);
    if (cam.mode === 'body') {
      // Hers: behind and above her by her own nose and back, turning as she turns, roll and all. The world
      // spins when she does.
      const f = new THREE.Vector3(...flyer.bodyForward), u = new THREE.Vector3(...flyer.bodyUp);
      const hers = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(f, u), u, f.clone().negate()));
      eased.q.slerp(hers, k(turns));
    } else {
      // Her path's: it looks the way she's going, and nothing else of hers turns it. Each frame it's swung the
      // shortest way from where it looks to where she's heading, which carries its own up along with it (no
      // roll comes in from the turn, and none from her rolling or spinning about her own length: that shows
      // on her, not on the world). Then it's levelled toward the horizon, gently, and only as far as there is
      // a horizon to level to: looking straight up or down it keeps whatever up it has.
      const v = new THREE.Vector3(...flyer.vel);
      // (The way she's going; slow, where that's hardly a direction, the way she's pointing, one easing into the other.)
      const speed = v.length(), sure = Math.max(0, Math.min(1, (speed - 3) / 9));
      const way = new THREE.Vector3(...flyer.bodyForward).multiplyScalar(1 - sure).addScaledVector(v, sure / Math.max(speed, 1e-3)).normalize();
      const looks = new THREE.Vector3(0, 0, -1).applyQuaternion(eased.q);
      const swung = new THREE.Quaternion().setFromUnitVectors(looks, way).multiply(eased.q);
      eased.q.slerp(swung, k(turns));
      const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(eased.q), up = new THREE.Vector3(0, 1, 0).applyQuaternion(eased.q);
      const flat = 1 - ahead.y * ahead.y;
      if (flat > 1e-4) {
        const level = new THREE.Vector3(0, 1, 0).addScaledVector(ahead, -ahead.y).normalize(), side = new THREE.Vector3().crossVectors(ahead, level);
        const tilt = Math.atan2(up.dot(side), up.dot(level));
        eased.q.premultiply(new THREE.Quaternion().setFromAxisAngle(ahead, -tilt * k(CAMERA_LEVELS * into) * flat * flat));
      }
      eased.q.normalize();
    }
    // (In mouse mode the view stays where the mouse put it.)
    if (!cam.dragging && !cam.free && clock - cam.lastDrag > 1) { cam.offYaw *= 1 - k(2); cam.offPitch *= 1 - k(2); }
    const q = eased.q.clone()
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), cam.offYaw))
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -(CAMERA_ABOVE + cam.offPitch)));
    look = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    camera.up.set(0, 1, 0).applyQuaternion(q);
    target = new THREE.Vector3(at[0], at[1], at[2]).addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(eased.q), eased.lift);
    // (A little of her bank in the picture, on top: not part of the frame she's flown by.)
    eased.roll += ((cam.mode === 'path' ? flyer.bank * 0.3 : 0) - eased.roll) * k(3);
  } else {
    if (eased.hers) {
      // Back on her feet (or falling without the suit): the camera goes back to turning about the upright, from where it's looking now.
      const now = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      cam.yaw = Math.atan2(now.x, now.z); cam.pitch = Math.asin(Math.max(-1, Math.min(1, -now.y)));
      cam.offYaw = 0; cam.offPitch = 0; eased.settle = 2;
    }
    cam.offYaw *= 1 - k(4); cam.offPitch *= 1 - k(4);
    const yaw = cam.yaw + cam.offYaw;
    const pitch = Math.max(-1.2, Math.min(1.4, cam.pitch + cam.offPitch));
    cam.pitch = Math.max(-1.2, Math.min(1.4, cam.pitch));
    // (For a couple of seconds after a flight it comes back to looking a little down on her, from however the flight left it.)
    eased.settle = Math.max(0, eased.settle - dt);
    if (eased.settle > 0 && !cam.dragging) cam.pitch += (0.25 - cam.pitch) * k(3);
    look = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    target = new THREE.Vector3(at[0], at[1] + eased.lift, at[2]);
  }
  const want = target.clone().addScaledVector(look, -eased.dist);
  const floor = floorBelow(world, want.x, want.y + 2, want.z);
  want.y = Math.max(want.y, floor + 0.4);
  if (!eased.init) { eased.pos.copy(want); eased.init = true; }
  // Close behind, tracked tightly; the follow lags only a little at speed.
  // (In the air it keeps up with her all the same: only where it looks from eases. On the ground she isn't going anywhere.)
  eased.pos.lerp(want, flying ? 1 - Math.exp(-eased.follow * dt) : k(eased.follow));
  camera.position.copy(eased.pos);
  if (flying) {
    camera.lookAt(target);
    camera.rotateZ(-eased.roll);
  } else {
    // (Whatever tilt the flight left it with is levelled off over a moment, not dropped.)
    const tilted = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    camera.up.set(0, 1, 0);
    camera.lookAt(target);
    if (eased.hers) {
      const level = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion), right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
      eased.roll = Math.atan2(tilted.dot(right), tilted.dot(level));
      eased.hers = false;
    }
    eased.roll += (0 - eased.roll) * k(3);
    camera.rotateZ(-eased.roll);
  }
  camera.fov += ((flying ? options.fov + Math.min(22, flyer.airspeed * 0.25) : options.fov) - camera.fov) * k(2);
  camera.updateProjectionMatrix();
}

// --- HUD ---
const $ = (id: string) => document.getElementById(id)!;
// (Her health, and the red at the edges of the picture when a bolt finds her.)
const healthBar = document.querySelector('#health u') as HTMLElement, hurtEl = $('hurt');
let hurtFlash = 0;
const hud = { alt: $('alt'), spd: $('spd'), vs: $('vs'), glide: $('glide'), plat: $('plat'), state: $('state') };
const bannerEl = $('banner');
let bannerTimer = 0;
let lostBefore = 0;
function banner(text: string, seconds = 2) { bannerEl.textContent = text; bannerEl.classList.add('show'); bannerTimer = seconds; }
const platformCount = world.blocks.filter((b) => b.kind === 'platform').length;
// (A world with none has no count of them to show.)
if (!platformCount) document.getElementById('plat')!.parentElement!.style.display = 'none';
const STATE: Record<string, string> = { ground: 'On foot', air: 'In the air — Space for the wingsuit', flying: 'Wingsuit', crashed: 'Out cold…' };
let lastMode = flyer.mode;

function updateHud(dt: number) {
  const v = flyer.vel;
  const hs = Math.hypot(v[0], v[2]);
  // (The numbers ten times a second: writing them every frame is the page laid out again every frame.)
  if ((hudClock += dt / Math.max(timeScale.value, 1e-3)) >= 0.1 || flyer.mode !== lastMode) { hudClock = 0; hudNumbers(v, hs); }
  hudEvents(dt);
}
let hudClock = 1;
function hudNumbers(v: readonly number[], hs: number) {
  hud.alt.textContent = Math.max(0, flyer.pos[1] - 1).toFixed(0);
  hud.spd.textContent = (Math.hypot(v[0], v[1], v[2]) * 3.6).toFixed(0);
  hud.vs.textContent = (v[1] >= 0 ? '+' : '') + v[1].toFixed(1);
  hud.glide.textContent = flyer.mode === 'flying' && v[1] < -0.5 ? `${(hs / -v[1]).toFixed(1)} : 1` : flyer.mode === 'flying' ? 'climbing' : '–';
  hud.plat.textContent = `${flyer.landed.size} / ${platformCount}`;
  healthBar.style.width = `${Math.round(flyer.health * 100)}%`;
  healthBar.parentElement!.parentElement!.classList.toggle('low', flyer.health < 0.4);
  hud.state.textContent = flyer.mode === 'flying' && flyer.airBrake > 0.3 ? 'Air brake' : flyer.mode === 'flying' && flyer.updraft && flyer.lift > 2 ? `${UPDRAFT_NAMES[flyer.updraft.kind]}  +${flyer.lift.toFixed(0)} m/s` : flyer.mode === 'flying' && flyer.updraft ? `Drawn into a ${UPDRAFT_NAMES[flyer.updraft.kind].toLowerCase()}…` : STATE[flyer.mode];
}
function hudEvents(dt: number) {
  // (Lost below the clouds and put back: said, and not as a landing or a getting-up.)
  if (flyer.lost !== lostBefore) { lostBefore = flyer.lost; lastMode = flyer.mode; banner('Lost in the clouds', 2); }
  if (flyer.mode !== lastMode) {
    if (flyer.mode === 'crashed') banner(flyer.message);
    if (lastMode === 'crashed' && flyer.mode === 'flying') banner('Came round — flying again', 1.5);
    if (lastMode === 'crashed' && flyer.mode === 'ground') banner('Back on her feet', 1.5);
    if (flyer.mode === 'ground' && (lastMode === 'flying' || (lastMode === 'air' && flyer.landing === 'plf'))) banner({ roll: 'Landed — shoulder roll', plf: 'Landed — parachute landing fall', run: 'Landed — ran it out', soft: 'Landed', getup: 'Back on her feet' }[flyer.landing]);
    if (flyer.justLanded) {
      banner(`Platform ${flyer.landed.size} of ${platformCount} — checkpoint`, 2.5);
      flyer.justLanded = null;
    }
    lastMode = flyer.mode;
  }
  if (bannerTimer > 0 && (bannerTimer -= dt) <= 0) bannerEl.classList.remove('show');
}

// --- Sound: the wind as she goes, and what happens, heard as it happens ---
const heard = { mode: flyer.mode, updraft: false, move: -1, dive: false, diveAt: -10, foot: '' as '' | 'L' | 'R' };
function listen() {
  const v = flyer.vel, speed = Math.hypot(v[0], v[1], v[2]);
  sound.update({ mode: flyer.mode, speed, altitude: flyer.altitude, brake: flyer.airBrake });
  const mode = flyer.mode;
  if (mode !== heard.mode) {
    if (mode === 'flying' && heard.mode === 'air') sound.play('suit');
    // (Knocked out: her body slamming into whatever it was, and the concrete under it.)
    if (mode === 'crashed') { sound.play('slam', 1); sound.play('concrete', 0.8, { delay: 0.01 }); }
    // A jump: the push off the roof (harder off a run), and a breath of air.
    if (mode === 'air' && heard.mode === 'ground' && v[1] > 1) {
      const running = Math.min(1, Math.hypot(v[0], v[2]) / 7);
      sound.play('push', 0.75 + 0.25 * running);
      sound.play('jump', 0.6 + 0.6 * running, { delay: 0.03 });
    }
    // Landing: her footsteps, both feet (harder the harder she comes in), and a roll or a fall across the roof where she takes one.
    if (mode === 'ground' && (heard.mode === 'flying' || heard.mode === 'air')) {
      const hard = Math.min(1, 0.4 + (flyer.landSpeed + flyer.landDrop) / 35);
      // (Her footstep, both feet just apart, louder and lower the harder she comes in.)
      sound.play('step', 1.2 + 0.8 * hard, { rate: 0.92 - 0.1 * hard });
      sound.play('step', 1 + 0.7 * hard, { rate: 0.9 - 0.1 * hard, delay: 0.022 + Math.random() * 0.015 });
      if (flyer.landing === 'roll') sound.play('roll', 1, { delay: 0.12 });
      if (flyer.landing === 'plf') sound.play('roll', 0.7, { delay: 0.1, rate: 0.85 });
    }
    heard.mode = mode;
  }
  // (Caught by an updraft; put into a dive, not more than once a second and a half.)
  const inUpdraft = mode === 'flying' && !!flyer.updraft;
  if (inUpdraft && !heard.updraft) sound.play('updraft');
  heard.updraft = inUpdraft;
  const diving = mode === 'flying' && (keys.has('KeyW') || keys.has('ArrowUp'));
  if (diving && !heard.dive && clock - heard.diveAt > 1.5) { sound.play('dive'); heard.diveAt = clock; }
  heard.dive = diving;
  // Footsteps: as each foot comes down (the lower foot changes over), on her feet and going somewhere. Harder at a run.
  const st = emma.state, feet = emma.feet;
  if (mode === 'ground' && !flyer.busy && st.speed > 0.4 && st.jump + st.fall < 0.3) {
    const lower = feet < -0.008 ? 'L' : feet > 0.008 ? 'R' : heard.foot;
    if (heard.foot && lower !== heard.foot) sound.play('step', 0.45 + 0.55 * Math.min(1, st.speed / 7), { rate: 0.95 + Math.min(0.12, st.speed * 0.015) });
    heard.foot = lower;
  } else heard.foot = '';
  // (Each strike of her combo as it starts.)
  const move = flyer.attack ? flyer.attack.move : -1;
  if (move >= 0 && move !== heard.move) sound.play('swing');
  heard.move = move;
}

/**
 * The bolts that go past her: each heard once, as it passes the closest it
 * comes, within NEAR_MISS metres (closer, louder), and only if it went by on
 * the screen (one behind the camera, or off the edge of the picture, is silent). It sweeps across from the
 * side it came from to the side it goes, dropping in pitch as it goes by.
 */
const NEAR_MISS = 8;
const whizzed = new WeakSet<object>();
const onScreen = new THREE.Frustum(), viewMatrix = new THREE.Matrix4();
function nearMisses() {
  const p = flyer.pos, right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  camera.updateMatrixWorld();
  onScreen.setFromProjectionMatrix(viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  for (const b of gunners.bolts) {
    if (whizzed.has(b)) continue;
    const rel = new THREE.Vector3(b.pos[0] - p[0], b.pos[1] - p[1], b.pos[2] - p[2]);
    const dir = new THREE.Vector3(...b.vel).normalize();
    const along = rel.dot(dir);
    // (Not yet past her, or long gone.)
    if (along < 0 || along > 20) continue;
    whizzed.add(b);
    const miss = rel.clone().addScaledVector(dir, -along).length();
    if (miss < HIT_RADIUS || miss > NEAR_MISS) continue;
    // (On the screen: somewhere along the 20 m of its path around where it passed her closest, inside the picture.)
    const at = new THREE.Vector3(...b.pos), seen = [0, 0.25, 0.5, 0.75, 1].some((k) => onScreen.containsPoint(at.clone().addScaledVector(dir, -(along + 20 * (k - 0.5)))));
    if (!seen) continue;
    const side = rel.clone().addScaledVector(dir, -along).dot(right) / Math.max(miss, 1e-3), across = dir.dot(right);
    const clamp = (x: number) => Math.max(-1, Math.min(1, x));
    sound.play('whiz', 0.35 + 0.65 * (1 - miss / NEAR_MISS), { pan: clamp(-across * 0.8 + side * 0.3), panTo: clamp(across * 0.8 + side * 0.3), glide: 0.8 });
  }
}

/**
 * Her body against things, tumbling as a ragdoll: each part that hits
 * something hard enough (ragdoll.ts's impacts) is heard, the two hardest of
 * each frame: a soft knock for a light one, a body slamming down with the
 * concrete under it for a hard one, louder the harder.
 */
const heardHits: number[] = [];
function collisions() {
  if (!heardHits.length) return;
  heardHits.sort((a, b) => b - a);
  heardHits.slice(0, 2).forEach((loss, k) => {
    const delay = k * 0.03;
    if (loss > 7) {
      sound.play('slam', Math.min(1, 0.5 + (loss - 7) / 12), { delay });
      sound.play('concrete', Math.min(1, 0.3 + (loss - 7) / 15), { delay: delay + 0.005 });
    } else sound.play('bump', Math.min(1, 0.25 + loss / 7), { delay });
  });
  heardHits.length = 0;
}

// --- The loop ---
const STEP = 1 / 120;
const timeScale = { value: 1 };
let clock = 0, acc = 0, last = performance.now();
function frame(now: number) {
  // (soar.timeScale slows everything down, to watch an animation: soar.timeScale = 0.1 in the console.)
  keepPace((now - last) / 1000);
  const dt = paused ? 0 : Math.min(0.1, (now - last) / 1000) * timeScale.value;
  last = now;
  clock += dt;
  // (The buildings' walls round where she is, into the physics: one a frame as she goes, all of them at once
  // where she's been put somewhere new.)
  if (solid) {
    const jumped = Math.hypot(flyer.pos[0] - focused[0], flyer.pos[1] - focused[1], flyer.pos[2] - focused[2]) > 150;
    solid.focus(flyer.pos, jumped);
    focused = [flyer.pos[0], flyer.pos[1], flyer.pos[2]];
  }
  acc += dt;
  while (acc >= STEP) {
    const c = controls();
    c.jump = jumpPressed;
    jumpPressed = false;
    c.melee = meleePressed;
    meleePressed = false;
    flyer.step(c, STEP);
    // (What her ragdoll hit in that step, heard after the steps: see collisions.)
    if (flyer.ragdoll) for (const hit of flyer.ragdoll.impacts) heardHits.push(hit.loss);
    // (The gunners on the rooftops: aiming, firing, and a bolt finding her.)
    // (Down, or getting up, she's left alone.)
    const firedBefore = gunners.fired;
    const struck = gunners.step({ pos: flyer.pos, vel: flyer.vel, mode: flyer.mode === 'ground' && flyer.busy ? 'crashed' : flyer.mode }, STEP);
    if (struck) { flyer.shot(struck); hurtFlash = 1; sound.play('hurt'); }
    // (A bolt fired: heard by how near it is.)
    if (gunners.fired > firedBefore) {
      const b = gunners.bolts[gunners.bolts.length - 1];
      const far = b ? camera.position.distanceTo(new THREE.Vector3(...b.pos)) : Infinity;
      if (far < 500) sound.play('shot', Math.min(1, 60 / Math.max(1, far)), { far: far / 400 });
    }
    // (Her own blows, on any gunner in reach.)
    if (flyer.strike && gunners.hit(flyer.strike.at, flyer.strike.dir, REACH)) sound.play('hit');
    // (A bolt that's gone past her close without finding her: the whiz of it going by.)
    if (flyer.mode !== 'crashed') nearMisses();
    // And they're solid: on her feet she's stopped by one (walked round, not through); flying into one knocks her down.
    if (flyer.mode !== 'crashed') {
      const inWay = gunners.touching(flyer.pos, 0.35, flyer.pos[1] - flyer.hip, 1.7);
      if (inWay && flyer.mode === 'flying') flyer.knock('Flew into a gunner');
      else if (inWay) { flyer.pos[0] += inWay.push[0]; flyer.pos[2] += inWay.push[1]; }
    }
    acc -= STEP;
  }
  // Drawn between the last two steps, by how far the clock is into the next: smooth at any frame rate.
  const a = acc / STEP, pp = flyer.prevPos, p = flyer.pos;
  flyer.renderAlpha = a;
  flyer.renderPos = [pp[0] + (p[0] - pp[0]) * a, pp[1] + (p[1] - pp[1]) * a, pp[2] + (p[2] - pp[2]) * a];
  emma.update(flyer, dt);
  view.update(dt, camera.position);
  if (hurtFlash > 0) { hurtFlash = Math.max(0, hurtFlash - dt * 2.2); hurtEl.style.opacity = String(hurtFlash * hurtFlash); }
  gunnersView.update(gunnerBodies.update(gunners, camera.position, dt));
  view.markLanded(flyer.landed);
  updateStreaks();
  const rp = flyer.renderPos;
  // Her shadow, from the sun (clouds.ts draws it: sharp, close about her), with the rest of the shadows.
  cloudRenderer.playerAt(rp[0], rp[1], rp[2], options.shadows);
  // (The camera keeps real time, so it still follows in slow motion.)
  placeCamera(dt / Math.max(timeScale.value, 1e-3));
  updateHud(dt);
  listen();
  collisions();
  BUILDING_SATURATION.value = options.buildingSat;
  if (city.update(camera.position, options.draw, dt || 1 / 60, options.detail, camera, sun.castShadow ? SHADOW_REACH : 0)) cloudRenderer.shadowsStale = true;
  sky.follow(camera, sun.position);
  shadows();
  glare.update(camera, sun.position, dt || 1 / 60);
  followShadows();
  const shaking = shakeOn(dt);
  cloudRenderer.render(scene, camera, dt);
  if (shaking) camera.quaternion.copy(shake.saved);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// For poking at in the console.
Object.assign(window, { soar: { flyer, world, camera, cam, emma, view, gunners, gunnerBodies, renderer, get timeScale() { return timeScale.value; }, set timeScale(v: number) { timeScale.value = v; } } });

// --- The animation's state, as monet shows its pose blend, for watching the mechanics.
const animEl = $('anim');
const bar = (w: number) => '█'.repeat(Math.round(Math.max(0, Math.min(1, w)) * 10)).padEnd(10, '·');
const signed = (w: number) => {
  const n = Math.round(Math.max(-1, Math.min(1, w)) * 5);
  return '·····'.slice(0, 5 + Math.min(n, 0)) + '█'.repeat(-Math.min(n, 0)) + '|' + '█'.repeat(Math.max(n, 0)) + '·····'.slice(Math.max(n, 0));
};
setInterval(() => {
  const s = emma.state;
  const lines = [
    `stand ${bar(s.idle * (1 - s.jump - s.fall) * (1 - s.suit))} ${s.idle.toFixed(2)}`,
    `walk  ${bar(s.walk * (1 - s.jump - s.fall) * (1 - s.suit))} ${s.walk.toFixed(2)}`,
    `run   ${bar(s.run * (1 - s.jump - s.fall) * (1 - s.suit))} ${s.run.toFixed(2)}`,
    `sprint${bar(s.sprint * (1 - s.jump - s.fall) * (1 - s.suit))} ${s.sprint.toFixed(2)}`,
    `jump  ${bar(s.jump * (1 - s.suit))} ${s.jump.toFixed(2)}`,
    `leap  ${bar(s.leap * (1 - s.suit))} ${s.leap.toFixed(2)}`,
    `fall  ${bar(s.fall * (1 - s.suit))} ${s.fall.toFixed(2)}`,
    `land  ${bar(s.land)} ${s.land.toFixed(2)}  ${flyer.landing}${flyer.landSpeed ? ' ' + Math.round(flyer.landSpeed * 3.6) + ' km/h' : ''}`,
    `roll  ${bar(s.roll)} ${s.roll.toFixed(2)}`,
    `brake ${bar(s.brake)} ${s.brake.toFixed(2)}`,
    `suit  ${bar(s.suit)} ${s.suit.toFixed(2)}`,
    `gait  ${s.speed.toFixed(1)} m/s · phase ${s.phase.toFixed(2)}`,
  ];
  if (s.suit > 0.05) lines.push(
    '',
    `dive/flare ${signed(s.sweep)}`,
    `bank       ${signed(s.bank)}`,
    `tuck  ${bar(s.tuck)} ${s.tuck.toFixed(2)}`,
    `brake ${bar(flyer.airBrake)} ${flyer.airBrake.toFixed(2)}`,
    `buffet${bar(s.buffet)} ${s.buffet.toFixed(2)}`,
    `updraft ${bar(s.gust)} ${(flyer.lift).toFixed(0)} m/s`,
  );
  animEl.textContent = lines.join('\n');
}, 100);

/**
 * The sun's shadow box, moved to the camera: put at it in the light's own frame, to a whole shadow-map texel
 * (so the shadows' edges don't crawl as it moves). And her and the gunners take the buildings' shadows (theirs
 * made as they load and come and go, so set each time).
 */
function followShadows() {
  const dir = SHADOW_TMP.dir.copy(sun.position).normalize();
  const rot = SHADOW_TMP.rot.lookAt(dir, SHADOW_TMP.zero, Math.abs(dir.y) > 0.99 ? SHADOW_TMP.north : SHADOW_TMP.up);
  const p = SHADOW_TMP.p.copy(camera.position).applyMatrix4(SHADOW_TMP.inv.copy(rot).transpose());
  // (In steps of an eighth of its reach, a whole number of texels: what casts the shadows stands still, so between
  // steps the map made last time is still right and isn't made again. clouds.ts: shadowsKept.)
  const step = ((2 * SHADOW_REACH) / SHADOW_MAP) * (SHADOW_MAP / 16);
  p.set(Math.round(p.x / step) * step, Math.round(p.y / step) * step, Math.round(p.z / step) * step).applyMatrix4(rot);
  const key = `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)},${dir.x.toFixed(4)},${dir.y.toFixed(4)},${dir.z.toFixed(4)},${SHADOW_REACH},${sun.castShadow}`;
  if (key !== shadowKey) { shadowKey = key; cloudRenderer.shadowsStale = true; }
  cloudRenderer.shadowsKept = true;
  sunRig.position.copy(p);
  // (Her and the gunners' meshes come and go as they load: looked over now and then, not every frame.)
  if (shadowLook++ % 30 === 0) for (const root of [emma.root, emma.wings, gunnerBodies.group, gunnersView.group]) root.traverse((o) => { o.receiveShadow = true; });
}
let shadowKey = '', shadowLook = 0;
const SHADOW_TMP = { dir: new THREE.Vector3(), zero: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0), north: new THREE.Vector3(0, 0, 1), rot: new THREE.Matrix4(), inv: new THREE.Matrix4(), p: new THREE.Vector3() };
