/**
 * soar: the page. Input, the loop (the flight stepped at a fixed 120 Hz), the
 * chase camera and the HUD.
 */

import * as THREE from 'three';
import emmaUrl from '../../monet/public/characters/emma.glb?url';
import animationsUrl from '../../monet/public/animations/iglesias.glb?url';
import { Character } from './character';
import { type Controls, Flyer, LANDING_TIME, REACH } from './flight';
import { SKY, WorldView } from './scene';
import { Gunners } from './npcs';
import { GunnersView } from './npcsView';
import { GunnerBodies } from './gunnerBody';
import { Sky } from './sky';
import { Panel } from './panel';
import { City } from './city';
import { UPDRAFT_NAMES, floorBelow, makeWorld, type Vec3 } from './world';

const world = makeWorld();
const flyer = new Flyer(world);

// --- Rendering ---
const renderer = new THREE.WebGLRenderer({ antialias: true });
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
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 1500, 7000);
const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 16000);
scene.add(new THREE.HemisphereLight(0xdfefff, 0x5d7048, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.9);
sun.position.set(0.5, 1, 0.3);
scene.add(sun);
// (The sky's a photograph when there is one: public/sky.jpg.)
const sky = new Sky();
scene.add(sky.mesh);
void sky.load(`${import.meta.env.BASE_URL}sky.jpg`, renderer, scene, sun);

const view = new WorldView(world);
scene.add(view.group);
// The buildings, in place of the plain boxes, when their file's there (city.ts).
const city = new City();
scene.add(city.group);
void city.load(`${import.meta.env.BASE_URL}city/buildings.glb`, world).then((there) => { if (there) view.blocks.visible = false; });
const gunners = new Gunners(world);
const gunnersView = new GunnersView(gunners);
scene.add(gunnersView.group);
const gunnerBodies = new GunnerBodies();
scene.add(gunnerBodies.group);

const emma = new Character();
scene.add(emma.root, emma.wings);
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

// Wind streaks: short lines hanging in the air round the camera, drawn
// along her airflow, longer and plainer the faster she goes.
const STREAKS = 160;
const streakGeo = new THREE.BufferGeometry();
streakGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(STREAKS * 6), 3));
const streaks = new THREE.LineSegments(streakGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
streaks.frustumCulled = false;
scene.add(streaks);
const streakAt: THREE.Vector3[] = [];
function updateStreaks() {
  const v = new THREE.Vector3(flyer.vel[0], flyer.vel[1], flyer.vel[2]);
  const speed = v.length();
  const show = flyer.mode === 'flying' ? Math.min(1, Math.max(0, (speed - 25) / 40)) : 0;
  (streaks.material as THREE.LineBasicMaterial).opacity = 0.55 * show;
  streaks.visible = show > 0.01;
  if (!streaks.visible) { streakAt.length = 0; return; }
  const around = 40, c = camera.position;
  const dir = v.clone().normalize();
  const attr = streakGeo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < STREAKS; i++) {
    let p = streakAt[i];
    // (Spread through a box round the camera, put back ahead of it once it's passed or strayed.)
    if (!p || p.distanceTo(c) > around || p.clone().sub(c).dot(dir) < -around * 0.3) {
      p = streakAt[i] = c.clone().add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(around * 1.6)).addScaledVector(dir, around * (0.2 + Math.random() * 0.6));
    }
    const len = Math.min(6, speed * 0.05);
    attr.setXYZ(i * 2, p.x, p.y, p.z);
    attr.setXYZ(i * 2 + 1, p.x - dir.x * len, p.y - dir.y * len, p.z - dir.z * len);
  }
  attr.needsUpdate = true;
}

// A dark spot on whatever's under her, so the ground's distance reads.
const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.6, 24), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false }));
shadow.rotation.x = -Math.PI / 2;
scene.add(shadow);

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
  if (e.code === 'Escape') { paused = !paused; if (paused) mouseMode(false); document.getElementById('paused')!.classList.toggle('show', paused); keys.clear(); return; }
  if (paused) return;
  keys.add(e.code);
  if (e.code === 'Space') { jumpPressed = true; e.preventDefault(); }
  if (e.code === 'KeyF' && !e.repeat) meleePressed = true;
  if (e.code === 'KeyR') flyer.respawn();
  if (e.code === 'KeyT') flyer.toTower();
  // (G and H: the animation state and the instructions, shown or hidden, as their switches in the options' panel.)
  if (e.code === 'KeyG') show('anim', !options.anim);
  if (e.code === 'KeyH') show('help', !options.help);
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
  const o = { sick: false, help: true, anim: true, hud: true, draw: 7000, fov: 62, sharp: FULL_RATIO, sky: 1.35 };
  try {
    if (localStorage.getItem('soar.camera') === 'body') o.sick = true;
    Object.assign(o, JSON.parse(localStorage.getItem('soar.options') ?? '{}'));
  } catch { /* (no storage: as they come) */ }
  return o;
})();
/** The switches for what's laid over the picture, and one of them set (from its key: its switch follows). */
const shown: Partial<Record<'help' | 'anim' | 'hud', HTMLInputElement>> = {};
function show(what: 'help' | 'anim' | 'hud', on: boolean) {
  options[what] = on;
  if (shown[what]) shown[what]!.checked = on;
  applyOptions();
}
/** The options as they stand, put to work (and kept). */
function applyOptions() {
  cam.mode = options.sick ? 'body' : 'path';
  for (const id of ['help', 'anim', 'hud'] as const) document.getElementById(id)!.classList.toggle('hidden', !options[id]);
  // Draw distance: where the haze has swallowed everything, with nothing drawn past it.
  const fog = scene.fog as THREE.Fog;
  fog.far = options.draw; fog.near = options.draw * 0.21;
  camera.far = options.draw * 1.1;
  camera.updateProjectionMatrix();
  sky.saturation.value = options.sky;
  MAX_RATIO = Math.min(FULL_RATIO, options.sharp);
  if (pace.ratio > MAX_RATIO) { pace.ratio = MAX_RATIO; renderer.setPixelRatio(MAX_RATIO); }
  try { localStorage.setItem('soar.options', JSON.stringify(options)); } catch { /* (not kept, then) */ }
}
{
  const panel = new Panel();
  const picture = panel.section('Picture');
  panel.number(picture, { label: 'Draw distance', tip: 'How far you can see (m): past it everything is lost in the haze, and isn\'t drawn. Lower is quicker.', value: options.draw, min: 1500, max: 16000, step: 250, reset: 7000, format: (v) => `${Math.round(v)} m`, set: (v) => { options.draw = v; applyOptions(); } });
  panel.number(picture, { label: 'Sharpness', tip: 'The most device pixels drawn to a page pixel. It\'s turned down by itself when frames run late; this is as high as it goes.', value: options.sharp, min: 0.5, max: FULL_RATIO, step: 0.25, reset: FULL_RATIO, format: (v) => `${v.toFixed(2)}×`, set: (v) => { options.sharp = v; applyOptions(); } });
  panel.number(picture, { label: 'Sky saturation', tip: 'How rich the sky photograph\'s colours are drawn (100%: as photographed)', value: options.sky, min: 0, max: 2.5, step: 0.05, reset: 1.35, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.sky = v; applyOptions(); } });
  const view = panel.section('Camera');
  panel.number(view, { label: 'Field of view', tip: 'How wide the camera sees, top to bottom (degrees). It widens with speed in flight, from this.', value: options.fov, min: 45, max: 90, step: 1, reset: 62, format: (v) => `${Math.round(v)}°`, set: (v) => { options.fov = v; applyOptions(); } });
  panel.toggle(view, { label: 'Motion sickness mode', tip: 'The flight camera locked to her, roll and all (off: it follows her path and stays level where it can)', value: options.sick, set: (v) => { options.sick = v; applyOptions(); } });
  const display = panel.section('Display');
  shown.help = panel.toggle(display, { label: 'Instructions', tip: 'The keys, at the bottom left (H)', value: options.help, set: (v) => show('help', v) });
  shown.hud = panel.toggle(display, { label: 'Flight readout', tip: 'Altitude, airspeed, climb, glide and health, at the top left', value: options.hud, set: (v) => show('hud', v) });
  shown.anim = panel.toggle(display, { label: 'Animation state', tip: 'How her animation is blended at the moment, at the top right (G)', value: options.anim, set: (v) => show('anim', v) });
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
  acc += dt;
  while (acc >= STEP) {
    const c = controls();
    c.jump = jumpPressed;
    jumpPressed = false;
    c.melee = meleePressed;
    meleePressed = false;
    flyer.step(c, STEP);
    // (The gunners on the rooftops: aiming, firing, and a bolt finding her.)
    // (Down, or getting up, she's left alone.)
    const struck = gunners.step({ pos: flyer.pos, vel: flyer.vel, mode: flyer.mode === 'ground' && flyer.busy ? 'crashed' : flyer.mode }, STEP);
    if (struck) { flyer.shot(struck); hurtFlash = 1; }
    // (Her own blows, on any gunner in reach.)
    if (flyer.strike) gunners.hit(flyer.strike.at, flyer.strike.dir, REACH);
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
  const fl = floorBelow(world, rp[0], rp[1], rp[2]);
  const h = rp[1] - fl;
  shadow.position.set(rp[0], fl + 0.05, rp[2]);
  shadow.visible = h < 60;
  shadow.scale.setScalar(1 + h * 0.03);
  (shadow.material as THREE.MeshBasicMaterial).opacity = 0.3 * Math.max(0, 1 - h / 60);
  // (The camera keeps real time, so it still follows in slow motion.)
  placeCamera(dt / Math.max(timeScale.value, 1e-3));
  updateHud(dt);
  city.update(camera.position, options.draw, dt || 1 / 60);
  sky.follow(camera);
  renderer.render(scene, camera);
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
