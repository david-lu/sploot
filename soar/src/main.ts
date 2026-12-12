/**
 * soar: the page. Input, the loop (the flight stepped at a fixed 120 Hz), the
 * chase camera and the HUD.
 */

import * as THREE from 'three';
import nessaUrl from '../../monet/public/characters/nessa-glider.glb?url';
import animationsUrl from '../../monet/public/animations/iglesias.glb?url';
import { Character } from './character';
import { type Controls, Flyer, LAND_FROM, LAND_LOOK, LANDING_TIME, REACH } from './flight';
import { HAZE, SKY, WorldView } from './scene';
import { CHAIN_RANGE, Gunners, HIT_RADIUS, type Gunner } from './npcs';
import { GunnersView } from './npcsView';
import { GunnerBodies } from './gunnerBody';
import { Effects } from './effects';
import { Sky } from './sky';
import { SunGlare } from './glare';
import { Panel } from './panel';
import { paintedCards } from './paintsky';
import { City, SATURATION as BUILDING_SATURATION } from './city';
import { CitySolid } from './solid';
import { SEE_THROUGH_LAYER, Picture } from './takram';
import { Sound } from './sound';
import { UPDRAFT_NAMES, floorBelow, makeWorld, type Vec3 } from './world';

const world = makeWorld();
const flyer = new Flyer(world);

// --- A link to here: where she is (flying or on her feet, and how fast) and the camera, as sploot's and monet's
// links carry their view. `at` is her x, y, z, heading (degrees), f(lying), g(round) or n(oclip), and her velocity; `cam`
// the camera's yaw and pitch (degrees) and zoom. Opened, she's put there and holds still till the buildings are
// in (what she'd stand on or fly past), then carries on.
const DEG = 180 / Math.PI;
const linked = (() => {
  const q = new URLSearchParams(location.search), at = q.get('at')?.split(',') ?? [], c = (q.get('cam') ?? '').split(',').map(Number);
  const n = at.map(Number);
  const place = n.length >= 5 && [0, 1, 2, 3].every((i) => Number.isFinite(n[i]))
    ? { pos: [n[0], n[1], n[2]] as Vec3, yaw: n[3] / DEG, flying: at[4] === 'f', noclip: at[4] === 'n', vel: (n.length >= 8 && n.slice(5, 8).every(Number.isFinite) ? n.slice(5, 8) : [0, 0, 0]) as Vec3 }
    : null;
  const view = c.length >= 3 && c.every(Number.isFinite) ? { yaw: c[0] / DEG, pitch: c[1] / DEG, zoom: c[2] } : null;
  return place || view ? { place, view } : null;
})();
/** Held still, opened from a link, till the buildings are in. */
let waitingForCity = !!linked?.place;
function placeLinked() {
  if (linked?.place) { flyer.placeAt(linked.place.pos, linked.place.yaw, linked.place.flying, linked.place.vel); flyer.setNoclip(linked.place.noclip); }
  if (linked?.view) { cam.yaw = linked.view.yaw; cam.pitch = Math.max(-1.2, Math.min(1.4, linked.view.pitch)); cam.zoom = Math.min(4, Math.max(0.4, linked.view.zoom)); }
}
/** This place and view as a link (the page's other parameters kept), in the address bar and copied. */
async function copyLink() {
  const r = (v: number, d = 2) => String(+v.toFixed(d));
  const url = new URL(location.href), p = flyer.pos, v = flyer.vel;
  url.searchParams.set('at', [r(p[0]), r(p[1]), r(p[2]), r(flyer.yaw * DEG, 1), flyer.noclip ? 'n' : flyer.mode === 'flying' ? 'f' : 'g', r(v[0], 1), r(v[1], 1), r(v[2], 1)].join(','));
  url.searchParams.set('cam', [r(cam.yaw * DEG, 1), r(cam.pitch * DEG, 1), r(cam.zoom)].join(','));
  history.replaceState(null, '', url);
  let copied = true;
  try { await navigator.clipboard.writeText(url.href); } catch { copied = false; }
  banner(copied ? 'Link copied: here, from this view' : 'The link\'s in the address bar');
}

// --- Where she is, in full (for saying exactly where something was seen, and going back to it): soar.where() in
// the console, the Position readout on the picture, and P, which copies it. Metres, metres a second and degrees, in
// the world's axes (y up). Headings and yaws are about y, 0 along +z and 90 along +x; pitch is up from level.
const round = (v: number, d = 3) => +v.toFixed(d);
const round3 = (v: { x: number; y: number; z: number } | readonly number[], d = 3): Vec3 => Array.isArray(v) ? [round(v[0], d), round(v[1], d), round(v[2], d)] : [round((v as THREE.Vector3).x, d), round((v as THREE.Vector3).y, d), round((v as THREE.Vector3).z, d)];
function where() {
  const look = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  // (The camera's roll: its up, off the level's, about the way it looks. None looking straight up or down.)
  const level = new THREE.Vector3(0, 1, 0).addScaledVector(look, -look.y), side = new THREE.Vector3().crossVectors(look, level);
  const roll = level.lengthSq() > 1e-8 ? Math.atan2(up.dot(side), up.dot(level)) : 0;
  return {
    /** Her hips. */
    pos: round3(flyer.pos),
    vel: round3(flyer.vel),
    /** m/s. */
    speed: round(Math.hypot(...flyer.vel), 2),
    heading: round(wrapDeg(flyer.yaw * DEG), 2),
    mode: flyer.mode,
    noclip: flyer.noclip,
    /** Her hips above what's under them. */
    altitude: round(flyer.altitude, 2),
    /** Her nose and her back (unit): her attitude flying. */
    forward: round3(flyer.bodyForward, 4),
    up: round3(flyer.bodyUp, 4),
    bank: round(flyer.bank * DEG, 2),
    camera: {
      pos: round3(camera.position),
      /** Where it looks: its heading, and up from level (down is negative). */
      yaw: round(wrapDeg(Math.atan2(look.x, look.z) * DEG), 2),
      pitch: round(Math.asin(Math.max(-1, Math.min(1, look.y))) * DEG, 2),
      roll: round(roll * DEG, 2),
      look: round3(look, 4),
      fov: round(camera.fov, 2),
      /** The camera as the player holds it (what a link carries): its turn and tilt about her (degrees; tilt is positive looking down on her), and its zoom. */
      orbit: [round(wrapDeg(cam.yaw * DEG), 2), round(cam.pitch * DEG, 2), round(cam.zoom, 3)] as [number, number, number],
    },
  };
}
const wrapDeg = (a: number) => ((a % 360) + 540) % 360 - 180;
type Where = ReturnType<typeof where>;
/** Put her (and the camera) where a `where()` said: all of it, or the parts given. */
function goTo(to: Partial<Omit<Where, 'camera'>> & { camera?: Partial<Where['camera']> }) {
  if (to.pos || to.vel || to.heading !== undefined || to.mode || to.noclip !== undefined) {
    const noclip = to.noclip ?? flyer.noclip, yaw = to.heading !== undefined ? to.heading / DEG : flyer.yaw;
    const flying = !noclip && (to.mode ?? flyer.mode) === 'flying', vel = (to.vel ?? flyer.vel).slice(0, 3) as Vec3;
    flyer.setNoclip(false);
    flyer.placeAt((to.pos ?? flyer.pos).slice(0, 3) as Vec3, yaw, flying, vel);
    flyer.setNoclip(noclip);
    // (On her feet or in noclip she's moving as she was, too. Flying, placeAt has seen to it.)
    if (!flying) flyer.vel = vel;
    flyer.renderPos = null;
    showNoclip();
  }
  const c = to.camera;
  if (c?.orbit) { cam.yaw = c.orbit[0] / DEG; cam.pitch = Math.max(-1.2, Math.min(1.4, c.orbit[1] / DEG)); cam.zoom = Math.min(4, Math.max(0.4, c.orbit[2])); }
  else if (c?.yaw !== undefined || c?.pitch !== undefined) { cam.yaw = (c.yaw ?? cam.yaw * DEG) / DEG; cam.pitch = Math.max(-1.2, Math.min(1.4, -(c.pitch ?? -cam.pitch * DEG) / DEG)); }
  // (And at its distance at once, not easing out to it.)
  if (c) { cam.offYaw = 0; cam.offPitch = 0; eased.dist = (flyer.mode === 'flying' ? 4.2 : 4.5) * cam.zoom; }
  // (The camera itself, where it was and looking as it did: the flight camera takes its frame up from that.)
  if (c?.pos && c.look) {
    camera.position.set(c.pos[0], c.pos[1], c.pos[2]);
    camera.up.set(0, 1, 0);
    camera.lookAt(c.pos[0] + c.look[0], c.pos[1] + c.look[1], c.pos[2] + c.look[2]);
    if (c.roll) camera.rotateZ(-c.roll / DEG);
    eased.pos.copy(camera.position); eased.init = true; eased.hers = false; eased.roll = 0; eased.settle = 0;
  } else if (to.pos) eased.init = false;
  return where();
}
/** P: where she is, copied (and in the console, where the clipboard's not to be had). */
async function copyWhere() {
  const text = JSON.stringify(where());
  let copied = true;
  try { await navigator.clipboard.writeText(text); } catch { copied = false; }
  console.log(`soar.where(): ${text}`);
  banner(copied ? 'Position copied' : 'Position: in the console');
}
/** Noclip on or off (N, or its switch): flight.ts's Flyer.noclip. */
function setNoclip(on: boolean) {
  if (on === flyer.noclip) return;
  flyer.setNoclip(on);
  showNoclip();
  banner(on ? 'Noclip on — WASD by the camera · E up · Q down · Shift fast · C slow' : 'Noclip off', on ? 3 : 1.2);
}
let noclipBox: HTMLInputElement | undefined;
function showNoclip() { if (noclipBox) noclipBox.checked = flyer.noclip; hudClock = 1; }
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
const pace = { ratio: MAX_RATIO, best: 1 / 30, sum: 0, n: 0, clock: 0, raisedAt: -1e9, holdUntil: 0, now: 0, lateRuns: 0, goodSince: 0 };
function keepPace(real: number) {
  if (real <= 0 || real > 0.25) return;
  pace.now += real; pace.sum += real; pace.n++; pace.clock += real;
  if (pace.clock < 0.5) return;
  const mean = pace.sum / pace.n;
  // (The display's own interval: the quickest half second seen, never taken as slower than 30 a second.)
  pace.best = Math.min(pace.best, mean);
  pace.sum = pace.n = pace.clock = 0;
  // (Every change of resolution rebuilds the picture's buffers, which starts the clouds' history over: a visible
  // pop. So it changes rarely: down after a whole second late, up only after eight good ones, and a step up that
  // doesn't hold isn't tried again for three minutes.)
  const late = mean > pace.best * 1.3, set = (r: number) => { pace.ratio = r; renderer.setPixelRatio(r); pace.lateRuns = 0; pace.goodSince = pace.now; };
  pace.lateRuns = late ? pace.lateRuns + 1 : 0;
  if (!(mean < pace.best * 1.08)) pace.goodSince = pace.now;
  if (pace.lateRuns >= 2 && pace.ratio > 1) {
    if (pace.now - pace.raisedAt < 8) pace.holdUntil = pace.now + 180;
    set(Math.max(1, pace.ratio - 0.25));
  } else if (pace.now - pace.goodSince > 8 && pace.ratio < MAX_RATIO && pace.now > pace.holdUntil) {
    pace.raisedAt = pace.now;
    set(Math.min(MAX_RATIO, pace.ratio + 0.25));
  }
}
document.getElementById('app')!.appendChild(renderer.domElement);
const scene = new THREE.Scene();
// (No background and no fog: the sky, the air and the haze are drawn over it all after, takram.ts.)
const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 16000);
// The sky's light on the world: its irradiance as spherical harmonics, worked out where the camera is from takram's
// precomputed tables (takram.ts: its SkyLightProbe), on three's light probe.
const skyLight = new THREE.LightProbe();
scene.add(skyLight);
const sun = new THREE.DirectionalLight(0xffffff, 1);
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
// The near shadows: a second sun, the same light, whose shadow map is close about the camera (NEAR_REACH m either
// way: a few centimetres to a texel, where the first's are half a metre), as cascaded shadow maps have it. Near the
// camera the world's lit by this one, further off by the first (takram.ts: the split, in every lit material), so
// the two are one sun. Its box moves in steps of whole texels, as the first's does, and each map's made again only
// when its own box steps, the sun moves, or what casts shadows changes.
const NEAR_REACH = 72, NEAR_MAP = 4096;
const sunNear = new THREE.DirectionalLight(0xffffff, 1);
const sunNearRig = new THREE.Group();
sunNearRig.add(sunNear, sunNear.target);
scene.add(sunNearRig);
sunNear.castShadow = true;
sunNear.shadow.mapSize.set(NEAR_MAP, NEAR_MAP);
{ const c = sunNear.shadow.camera; c.left = c.bottom = -NEAR_REACH; c.right = c.top = NEAR_REACH; c.near = -1500; c.far = 1500; c.updateProjectionMatrix(); }
sunNear.shadow.bias = -0.00002;
sunNear.shadow.normalBias = 0.05;
sunNear.shadow.radius = 2;
sun.shadow.autoUpdate = sunNear.shadow.autoUpdate = false;
sun.shadow.needsUpdate = sunNear.shadow.needsUpdate = true;
// (Soft-edged: a few texels' blur, so the long shadows of a low sun don't stair-step.)
sun.shadow.radius = 3;
// (The sky's a photograph when there is one: public/sky.jpg.)
// (The air's own sky is drawn in the last pass, clouds.ts: the old painted one isn't drawn.)
const sky = new Sky(SKY, HAZE);
sky.mesh.visible = false;
scene.add(sky.mesh);
// (And what looking at the sun does: its glare over the picture. glare.ts.)
const glare = new SunGlare(document.getElementById('app')!, world);
// The picture (takram.ts): takram's atmosphere and volumetric clouds (soar's own clouds, as its weather), the
// aerial perspective, bloom and AgX, through pmndrs' postprocessing.
const picture = new Picture(renderer, scene, camera, sun.position, import.meta.env.BASE_URL, world.clouds);

const view = new WorldView(world);
view.drawWispsAfterClouds(SEE_THROUGH_LAYER, picture.wisps.uniforms);
scene.add(view.group);
// The buildings, in place of the plain boxes, when their file's there (city.ts).
const city = new City();
city.loadStrokes(`${import.meta.env.BASE_URL}edges/pencil.png`);
const MID_GREY = new THREE.Color(0.5, 0.5, 0.5), midGreyScene = new THREE.Color();
const EDGE_RED = new THREE.Color(0.85, 0.01, 0.01), edgeScene = new THREE.Color(), bouncePick = new THREE.Color(), bounceScene = new THREE.Color();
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
  // (The gunners stand on the walls now, each put on top of its building once its walls are in: till then, not drawn.)
  gunners.onWalls = true;
  gunnersView.placeAll();
  if (best) world.spawn = { pos: best, yaw };
  // (She's put there if she's still where she started; and that's where she starts again. Opened from a link, she's
  // put back where the link says, now there's something there to stand on.)
  if (linked?.place) { placeLinked(); flyer.checkpoint = world.spawn; } else if (moved || !best) flyer.toTower(); else flyer.checkpoint = world.spawn;
}).finally(() => { waitingForCity = false; });
const gunners = new Gunners(world);
const gunnersView = new GunnersView(gunners);
scene.add(gunnersView.group);
gunnersView.drawBoltsAfterClouds(SEE_THROUGH_LAYER, picture.wisps.uniforms);
// (The buildings' edge strokes too: drawn whole wherever their edge is seen, not cut off by the faces they lie over.)
city.drawEdgesAfterWorld(SEE_THROUGH_LAYER, picture.wisps.uniforms);
// (Lit there as the walls are: three.js only lights a pass with the lights on its layers.)
sun.layers.enable(SEE_THROUGH_LAYER);
skyLight.layers.enable(SEE_THROUGH_LAYER);
const gunnerBodies = new GunnerBodies();
scene.add(gunnerBodies.group);
// (Sparks where a bolt finds her, missiles' flames and smoke, and their blasts.)
const effects = new Effects();
scene.add(effects.group);
effects.drawAfterClouds(SEE_THROUGH_LAYER, picture.wisps.uniforms);

const nessa = new Character();
scene.add(nessa.root, nessa.wings);
// (Her own shadow: in place of the dark spot she had under her.)
picture.playerShadow([nessa.root, nessa.wings]);
nessa.load(nessaUrl, animationsUrl, `${import.meta.env.BASE_URL}animations/ual2.glb`, `${import.meta.env.BASE_URL}animations/leap.glb`, `${import.meta.env.BASE_URL}animations/ual1.glb`, `${import.meta.env.BASE_URL}animations/moves.glb`).then(() => {
  // Her real hip height, and the paces her walk and run were keyed at (so the feet don't skate).
  const was = flyer.hip;
  flyer.hip = nessa.hipHeight;
  if (flyer.mode === 'ground') flyer.pos[1] += flyer.hip - was;
  flyer.walkSpeed = nessa.pace.walk;
  flyer.runSpeed = nessa.pace.run;
  flyer.sprintSpeed = nessa.pace.sprint;
  // Everything that first shows mid-game (her wings as the suit opens, the speed streaks) has its shader built now:
  // built on the frame it first appears, the picture stops for that frame.
  const hidden = [nessa.wings, streaks].filter((o) => !o.visible);
  for (const o of hidden) o.visible = true;
  renderer.compile(scene, camera);
  for (const o of hidden) o.visible = false;
}).catch((e) => { console.error(e); banner('Couldn\'t load Nessa'); });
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
// (Drawn after the clouds, takram.ts's SeeThroughPass, or the clouds would be laid over them: so hidden behind the
// world by the world's depth, read here.)
const streakMat = new THREE.ShaderMaterial({
  vertexColors: true, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  uniforms: { tSceneDepth: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() } },
  vertexShader: /* glsl */ `
    varying vec3 vCol;
    varying float vDepth;
    void main() {
      vCol = color;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vDepth = -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tSceneDepth;
    uniform vec2 uRes;
    uniform mat4 uProjInv;
    varying vec3 vCol;
    varying float vDepth;
    void main() {
      vec2 suv = gl_FragCoord.xy / uRes;
      float sd = texture2D(tSceneDepth, suv).r;
      if (sd < 1.0) {
        vec4 vp = uProjInv * vec4(suv * 2.0 - 1.0, sd * 2.0 - 1.0, 1.0);
        if (vDepth > -vp.z / vp.w) discard;
      }
      gl_FragColor = vec4(vCol, 1.0);
    }`,
});
const streaks = new THREE.Mesh(streakGeo, streakMat);
streaks.frustumCulled = false;
scene.add(streaks);
Object.assign(streakMat.uniforms, { tSceneDepth: picture.wisps.uniforms.tSceneDepth, uRes: picture.wisps.uniforms.uRes, uProjInv: picture.wisps.uniforms.uProjInv });
streaks.layers.set(SEE_THROUGH_LAYER);
const streakAt: THREE.Vector3[] = [];

// --- Where she'll come down ---
// Flying, a ring on the roof or ground her path meets next: faint while she's only heading for it, brighter and
// green once she's holding Space and the auto-lander has her (flight.ts), its centre where she's coming in.
const touchdownMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const touchdownRing = new THREE.Group();
touchdownRing.add(new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 48).rotateX(-Math.PI / 2), touchdownMat), new THREE.Mesh(new THREE.CircleGeometry(0.12, 16).rotateX(-Math.PI / 2), touchdownMat));
touchdownRing.renderOrder = 3;
touchdownRing.visible = false;
scene.add(touchdownRing);
const TOUCHDOWN_HEADED = new THREE.Color(0xffffff), TOUCHDOWN_LANDING = new THREE.Color(0x6ff0a0);
function placeTouchdown() {
  const t = flyer.touchdown, la = flyer.landAssist;
  const headed = !!t && flyer.mode === 'flying' && flyer.landIn < LAND_LOOK && flyer.landHeight < LAND_FROM;
  touchdownRing.visible = !!t && flyer.mode === 'flying' && (la > 0.02 || headed);
  if (!touchdownRing.visible) return;
  touchdownRing.position.set(t![0], t![1] + 0.05, t![2]);
  // (Bigger the higher she is over it, so it reads from up there.)
  touchdownRing.scale.setScalar(1.6 + 0.05 * Math.max(0, flyer.landHeight));
  touchdownMat.color.copy(TOUCHDOWN_HEADED).lerp(TOUCHDOWN_LANDING, la);
  touchdownMat.opacity = 0.35 + 0.5 * la;
}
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
  const count = Math.round(STREAKS * (0.2 + 0.5 * fast));
  streakGeo.setDrawRange(0, count * 6);
  // (Closer round the camera the faster she goes, so they sweep across the picture rather than hang in the distance.)
  const around = 36 - 20 * fast, c = camera.position;
  const dir = v.clone().normalize();
  const longest = Math.min(45, speed * (0.08 + 0.22 * fast));
  const widest = 0.014 + 0.034 * fast;
  const bright = show * (0.22 + 0.24 * fast);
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
const shake = { t: 0, saved: new THREE.Quaternion(), boom: 0 };
function shakeOn(dt: number): boolean {
  const speed = Math.hypot(flyer.vel[0], flyer.vel[1], flyer.vel[2]);
  const amount = options.shake && !options.sick && !flyer.noclip && (flyer.mode === 'flying' || flyer.mode === 'air') ? Math.pow(Math.max(0, Math.min(1, (speed - 28) / 100)), 1.5) : 0;
  // (And a blast near her: a jolt, dying away quickly, wherever she is.)
  shake.boom = Math.max(0, shake.boom - dt * 2.5);
  const boom = options.shake ? shake.boom * shake.boom * (options.sick ? 0.4 : 1) : 0;
  if (amount < 0.002 && boom < 0.002) return false;
  const t = (shake.t += dt), a = 0.007 * amount + 0.03 * boom;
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
  if (e.code === 'KeyL') void copyLink();
  if (e.code === 'KeyP') void copyWhere();
  if (e.code === 'KeyN') setNoclip(!flyer.noclip);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

// The camera: orbited by dragging, zoomed by the wheel.
const cam = { /** Flying: 'path' follows the way she's going and stays level where it can; 'body' is motion sickness mode: locked to her, roll and all. (A switch in the options' panel.) */ mode: 'path' as 'path' | 'body', yaw: world.spawn.yaw, pitch: 0.25, offYaw: 0, offPitch: 0, zoom: 1, dragging: false, /** Mouse mode: the mouse looks round without a button held. */ free: false, lastDrag: -10 };
placeLinked();
const canvas = renderer.domElement;

function cameraLook(): Vec3 {
  const l = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  return [l.x, l.y, l.z];
}
/** The flight camera's own right and up, in the world (its frame before any look-round or tilt is put on it). */
function steerAxes(): [Vec3, Vec3] {
  const r = new THREE.Vector3(1, 0, 0).applyQuaternion(eased.q), u = new THREE.Vector3(0, 1, 0).applyQuaternion(eased.q);
  return [[r.x, r.y, r.z], [u.x, u.y, u.z]];
}

// The options, in the panel at the right (panel.ts). Kept between visits where the browser lets it.
/** The settings that aren't the look: kept across the renderer's changes. */
const KEPT_ACROSS = new Set(['sick', 'help', 'anim', 'hud', 'fps', 'detail', 'draw', 'fov', 'sharp', 'shadows', 'shadowReach', 'sound', 'volume', 'shake', 'arrows', 'wispDraw', 'outlines']);
const options = (() => {
  const o = { sick: false, help: true, anim: true, hud: true, fps: true, where: false, glare: false, autoExposure: true, exposureComp: 0, manualExposure: 8, bloom: 0.05, punch: 1, skyFill: 3.2, skyRev: 2, ao: 1, aoRadius: 2, glareBloom: 1, glareWash: 1, glareGhosts: 1, cloudDensity: 1, haze: 8, buildingLight: 1.6, buildingTint: '#fff3e1', gradeContrast: 1, gradeSat: 1, gradeBright: 1, gradeTint: '#ffffff', gradeTintAmount: 0, detail: 1, buildingSat: 0.55, buildingRev: 2, draw: 7000, fov: 62, sharp: FULL_RATIO, sunHeight: 60, sunTurn: 0, shadows: true, shadowReach: 1000, sound: false, volume: 0.8, shake: true, arrows: false, wispDraw: 2500, outlines: false, air: 12, edges: true, edgeReach: 300, edgeDebug: false, edgeWidth: 2, edgeSketch: 1, edgeWobble: 0.3, cloudRough: false, cloudRoughAmount: 0.35, cloudBrush: true, cloudBrushAmount: 0.45, cloudAO: true, cloudAOAmount: 0.55, cloudBrushSoft: 1.55, cloudBounce: true, cloudBounceAmount: 0.5, cloudBounceColour: '#dedfde', cloudLine: true, cloudOutlineWidth: 2, cloudLineDark: 0, cloudOutlineGrain: 0.5, cloudOutlineByDist: 0.7, cloudEdgeSoft: 0.6, cloudSharp: false, bloomOn: false, cloudLitNoise: 0.15, cloudBlend: 0.85, hazeShadows: 1, paintedWalls: true, paintFilter: 2.5, paintFrom: 45, shadowColour: 1.5, shadowEven: 1, shadowTint: '#a6a8f0', shadowTintAmount: 1, cloudBillows: 1, cloudStrokes: 5, cloudStrokeSoft: 0.6, cloudColDeep: '#96a4cc', cloudColShade: '#b2c0e3', cloudColMid: '#d6def1', cloudColLit: '#fffbee', cloudBands: 0 };
  try {
    if (localStorage.getItem('soar.camera') === 'body') o.sick = true;
    const saved = JSON.parse(localStorage.getItem('soar.options') ?? '{}') as Record<string, unknown>;
    // (Kept from before the renderer was takram's: only the settings that aren't the look carry over.)
    if (saved.air !== 12) for (const k of Object.keys(saved)) if (!KEPT_ACROSS.has(k)) delete saved[k];
    Object.assign(o, saved);
    // (The shade lighter than it was kept: once, over what was saved before.)
    if (saved.skyRev !== 2) { if (saved.skyFill === undefined || saved.skyFill === 2.2) o.skyFill = 3.2; o.skyRev = 2; }
    // (The buildings paler and less coloured than they were kept: once, over what was saved before.)
    if (saved.buildingRev !== 2) { if (saved.buildingLight === undefined || saved.buildingLight === 1.35) o.buildingLight = 1.6; if (saved.buildingSat === undefined || saved.buildingSat === 0.85) o.buildingSat = 0.55; o.buildingRev = 2; }
  } catch { /* (no storage: as they come) */ }
  return o;
})();
/**
 * Looks to pick from, each a whole one: where the sun is (takram's sky, sun and light all follow it); the exposure
 * compensation; the clouds' density and the haze; the buildings; and the grade
 * (which is all there is for skies there aren't: the air itself is Earth's, takram's precomputed tables).
 */
type Look = { sunHeight: number; exposureComp: number; cloudDensity: number; haze: number; buildingLight: number; buildingTint: string; gradeContrast: number; gradeSat: number; gradeBright: number; gradeTint: string; gradeTintAmount: number; cloudColLit: string; cloudColMid: string; cloudColShade: string; cloudColDeep: string; cloudBounceColour: string };
/**
 * The clouds' colours for a sun this high (degrees), as a look has them: the painted palette's light and half-tone
 * (paintsky.ts), its two shadow tones lifted toward the half-tone (a cloud's shadow is light, the sky's colour a
 * little deepened, not a dark thing), and the light thrown back into the shadow, from the lit cloud's own colour.
 */
function cloudLook(sunHeight: number) {
  const hex = (v: number[]) => '#' + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');
  const r = paintedCards(Math.sin(sunHeight * Math.PI / 180)).ramp, mid = r[2], lift = (v: number[]) => v.map((x, i) => x + (mid[i] - x) * 0.4);
  return { cloudColLit: hex(r[3]), cloudColMid: hex(mid), cloudColShade: hex(lift(r[1])), cloudColDeep: hex(lift(r[0])), cloudBounceColour: hex(r[3].map((x, i) => (0.6 * x + 0.4 * mid[i]) * 0.93)) };
}
const CLOUD_KEYS = ['cloudColLit', 'cloudColMid', 'cloudColShade', 'cloudColDeep', 'cloudBounceColour'] as const;
const CLEAR: Look = { sunHeight: 60, exposureComp: 0, cloudDensity: 1, haze: 8, buildingLight: 1.6, buildingTint: '#fff3e1', gradeContrast: 1, gradeSat: 1, gradeBright: 1, gradeTint: '#ffffff', gradeTintAmount: 0, cloudColLit: '#fffbee', cloudColMid: '#d6def1', cloudColShade: '#b2c0e3', cloudColDeep: '#96a4cc', cloudBounceColour: '#dedfde' };
// (Each look's clouds in the colours of its own hour, unless it names others.)
const look = (o: Partial<Look>): Look => ({ ...CLEAR, ...cloudLook(o.sunHeight ?? CLEAR.sunHeight), ...o });
const SKIES: Record<string, Look> = {
  'Clear day': look({}),
  'Morning mist': look({ sunHeight: 12, haze: 20, cloudDensity: 0.9, exposureComp: 0.3, gradeContrast: 0.92, gradeSat: 0.9 }),
  'Golden hour': look({ sunHeight: 8, haze: 11 }),
  'Sunset fire': look({ sunHeight: 2, haze: 11, cloudDensity: 1.3, exposureComp: 0.3 }),
  // (Its buildings cooled and not lifted: lit only by the rose sky, warm concrete came out brick red against the violet.)
  'Violet dusk': look({ sunHeight: -3, exposureComp: 0.5, gradeTint: '#8a5cff', gradeTintAmount: 0.08, buildingTint: '#b9b4dc', buildingLight: 1 }),
  'Storm light': look({ sunHeight: 25, cloudDensity: 2, haze: 16, exposureComp: -0.55, gradeContrast: 1.15, gradeSat: 0.8, gradeTint: '#4f6f96', gradeTintAmount: 0.2 }),
  'Dreamscape': look({ sunHeight: 18, exposureComp: 0.2, gradeTint: '#ff9be0', gradeTintAmount: 0.42, gradeSat: 1.15, gradeContrast: 0.95 }),
  'Emerald world': look({ sunHeight: 16, gradeTint: '#40ff80', gradeTintAmount: 0.3, gradeSat: 1.1 }),
};
/** What each of a look's settings is called in the panel (to show a picked one's values in their knobs). */
const SKY_KNOBS: Record<keyof Look, string> = { sunHeight: 'Sun height', exposureComp: 'Exposure compensation', cloudDensity: 'Density', haze: 'Haze', buildingLight: 'Building brightness', buildingTint: 'Building tint', gradeContrast: 'Contrast', gradeSat: 'Colour', gradeBright: 'Brightness', gradeTint: 'Tint', gradeTintAmount: 'Tint amount', cloudColLit: 'Cloud light', cloudColMid: 'Cloud half-tone', cloudColShade: 'Cloud shadow', cloudColDeep: 'Cloud deep shadow', cloudBounceColour: 'Bounce colour' };
const SKY_KEYS = Object.keys(SKY_KNOBS) as (keyof Look)[];
/** The look that's set, if it's one of those as it stands ('': none of them). */
const skyNow = () => Object.keys(SKIES).find((n) => SKY_KEYS.every((k) => options[k] === SKIES[n][k])) ?? '';
let skyPanel: Panel | null = null;

/**
 * The light on the world each frame (takram.ts): the sun through the air to the camera and the sky's harmonics, onto
 * soar's sun and light probe, and the exposure metered off them; her shadow's share (the sun's of the light on level
 * ground), and the updrafts' wisps lit by the same light.
 */
const TMP_A = new THREE.Color(), TMP_B = new THREE.Color(), TMP_V = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0), DOWN = new THREE.Vector3(0, -1, 0);
const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
function lightWorld(dt = 0) {
  picture.light(sun, skyLight, dt);
  // (The sky's radiance from above and below: irradiance over pi.)
  skyLight.sh.getIrradianceAt(UP, TMP_V); TMP_A.setRGB(TMP_V.x, TMP_V.y, TMP_V.z, THREE.LinearSRGBColorSpace).multiplyScalar(1 / Math.PI);
  skyLight.sh.getIrradianceAt(DOWN, TMP_V); TMP_B.setRGB(Math.max(TMP_V.x, 0), Math.max(TMP_V.y, 0), Math.max(TMP_V.z, 0), THREE.LinearSRGBColorSpace).multiplyScalar(1 / Math.PI);
  const up = Math.max(sun.position.y / sun.position.length(), 0);
  const sunFlat = lum(sun.color) * sun.intensity * up, skyFlat = lum(TMP_A) * Math.PI;
  const sunShare = sunFlat / Math.max(sunFlat + skyFlat, 1e-6);
  // (And the clouds' shadows on the world: the sun's share of the light taken off where they're over it.)
  picture.sunShare = 0.9 * sunShare;
  // (The clouds' own colours for the hour: wisps of the same stuff, and not dark at dusk.)
  view.setWispColours(picture.clouds.toon.ramp[2], picture.clouds.toon.ramp[1]);
}
/** The switches for what's laid over the picture, and one of them set. */
const shown: Partial<Record<'help' | 'anim' | 'hud' | 'fps' | 'where', HTMLInputElement>> = {};
function show(what: 'help' | 'anim' | 'hud' | 'fps' | 'where', on: boolean) {
  options[what] = on;
  if (shown[what]) shown[what]!.checked = on;
  applyOptions();
}
/** The options as they stand, put to work (and kept). */
/** The grade's tint: a wash of colour over the picture (soft light: it colours the mid-tones, leaving black black and white white). */
function applyOptions() {
  cam.mode = options.sick ? 'body' : 'path';
  for (const id of ['help', 'anim', 'hud', 'fps', 'where'] as const) document.getElementById(id)!.classList.toggle('hidden', !options[id]);
  // Draw distance: nothing's drawn past it (the haze has nearly all of it by then).
  camera.far = options.draw * 1.1;
  camera.updateProjectionMatrix();
  glare.on = options.glare;
  glare.strength = { bloom: options.glareBloom, wash: options.glareWash, ghosts: options.glareGhosts };
  // The exposure (metered off the light where the camera is, or fixed) and bloom (the sun's, mostly).
  Object.assign(picture.exposureSettings, { auto: options.autoExposure, compensation: options.exposureComp, manual: options.manualExposure });
  picture.bloom.intensity = options.bloom;
  picture.setBloom(options.bloomOn);
  // AgX's look (0: its flat base, 1: Punchy) and the sky's light, stronger than takram's (open, blue shade).
  picture.tone.punch = options.punch;
  picture.skyLightScale = options.skyFill;
  picture.shadowColour = options.shadowColour;
  picture.shadowEven = options.shadowEven;
  picture.shadowTint.set(options.shadowTint);
  picture.shadowTintAmount = options.shadowTintAmount;
  // Ambient occlusion (takram.ts: from the depth, on the sky light): how strong, how far it reaches (m).
  picture.ao.intensity = options.ao;
  picture.ao.radius = options.aoRadius;
  // Where the sun is (its height over the horizon, and round from +x towards +z): takram's sky follows it.
  const up = THREE.MathUtils.degToRad(options.sunHeight), round = THREE.MathUtils.degToRad(options.sunTurn);
  sun.position.set(Math.cos(up) * Math.cos(round), Math.sin(up), Math.cos(up) * Math.sin(round));
  view.setWispSun(sun.position);
  // The buildings' concrete, and the finished picture's grade (laid on the canvas: contrast, saturation and
  // brightness as a filter on it, the tint as a wash of colour over it).
  city.setTone(options.buildingLight, options.buildingTint);
  city.setEdges(options.edges, options.edgeReach);
  city.setPainted(options.paintedWalls);
  picture.setPaint(options.paintFilter, options.paintFrom);
  city.setEdgeStyle(options.edgeDebug, options.edgeWidth, options.edgeSketch, options.edgeWobble);
  // (In the tone curve's pass, on the finished picture: not CSS filters on the canvas, which cost a pass of their own.)
  picture.tone.setGrade(options.gradeBright, options.gradeContrast, options.gradeSat, options.gradeTint, options.gradeTintAmount);
  skyPanel?.show('Look', skyNow());
  // The clouds (takram's: their quality preset first, as it sets much of the rest).
  // The clouds (cloudvol.ts) and the haze: at 100%, about half of what's 45 km off gone into it.
  picture.clouds.setLook({ density: options.cloudDensity });
  picture.clouds.setHaze(1.5e-5 * options.haze, options.draw);
  picture.clouds.shadowLight = sun;
  picture.clouds.setEdgeSoftness(options.cloudEdgeSoft);
  picture.clouds.strokes = options.cloudStrokes; picture.clouds.strokeSoft = options.cloudStrokeSoft; picture.clouds.bands = options.cloudBands;
  picture.clouds.customColours = true;
  [options.cloudColDeep, options.cloudColShade, options.cloudColMid, options.cloudColLit].forEach((c, n) => picture.clouds.custom[n].set(c));
  picture.clouds.setLitNoise(options.cloudLitNoise);
  picture.clouds.setPuffBlend(options.cloudBlend);
  picture.clouds.setBillows(options.cloudBillows);
  picture.clouds.setShadowHaze(options.hazeShadows);
  picture.clouds.sharp = options.cloudSharp;
  picture.clouds.paint(options.cloudRough ? options.cloudRoughAmount : 0, options.cloudBrush ? options.cloudBrushAmount : 0, options.cloudAO ? options.cloudAOAmount : 0, options.cloudBrushSoft, options.cloudBounce ? options.cloudBounceAmount : 0);
  // The updrafts' lines: wisps of cloud (in the clouds' colours: lightWorld), or the orange lines and arrows.
  view.setArrows(options.arrows);
  view.setWispRange(options.wispDraw);
  view.setOutlines(options.outlines);
  // The light on the world, from the air (and her shadow's and SSAO's shares).
  lightWorld();
  sun.castShadow = sunNear.castShadow = options.shadows;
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
    Object.assign(options, SKIES[name]);
    for (const k of SKY_KEYS) panel.show(SKY_KNOBS[k], SKIES[name][k]);
    applyOptions();
  } });
  const share = panel.section('Share');
  panel.button(share, { label: 'Copy link to here', tip: 'A link that opens soar with her exactly here (flying or on her feet, going as she is) and the camera as it is. L does it too.', click: () => void copyLink() });
  const picture = panel.section('Picture');
  panel.number(picture, { label: 'Draw distance', tip: 'How far you can see (m): past it everything is lost in the haze, and isn\'t drawn. Lower is quicker.', value: options.draw, min: 1500, max: 16000, step: 250, reset: 7000, format: (v) => `${Math.round(v)} m`, set: (v) => { options.draw = v; applyOptions(); } });
  panel.toggle(picture, { label: 'Painted buildings', tip: 'The buildings’ concrete repainted: flat touches of paint with their edges kept (scripts/paint_textures.py), rather than the pack’s photographs', value: options.paintedWalls, set: (v) => { options.paintedWalls = v; applyOptions(); } });
  panel.number(picture, { label: 'Paint filter', tip: 'The finished picture repainted in flat touches of colour with their edges kept (a Kuwahara filter): how broad the touches are, in pixels. Fine detail far off, a tower’s hundred windows, goes to brushwork (0: off, and it costs nothing)', value: options.paintFilter, min: 0, max: 8, step: 0.5, reset: 2.5, format: (v) => `${v.toFixed(1)} px`, set: (v) => { options.paintFilter = v; applyOptions(); } });
  panel.number(picture, { label: 'Paint from', tip: 'How far off the paint filter is at its full breadth: nearer, it falls away to nothing (at a fifth of this), so she and what’s right by her are drawn as they are', value: options.paintFrom, min: 5, max: 400, step: 5, reset: 45, format: (v) => `${Math.round(v)} m`, set: (v) => { options.paintFrom = v; applyOptions(); } });
  panel.number(picture, { label: 'Building detail', tip: 'How far off buildings are drawn in full (900 m at 100%) and at a third (2,600 m); past that they\'re drawn roughly. Lower is quicker.', value: options.detail, min: 0.25, max: 4, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.detail = v; applyOptions(); } });
  panel.number(picture, { label: 'Building brightness', tip: 'How bright the buildings\' concrete is drawn (100%: as the textures are, which is dark)', value: options.buildingLight, min: 0.1, max: 3, step: 0.05, reset: 1.6, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.buildingLight = v; applyOptions(); } });
  panel.colour(picture, { label: 'Building tint', tip: 'A colour over the buildings\' concrete (white: none)', value: options.buildingTint, set: (v) => { options.buildingTint = v; applyOptions(); } });
  panel.number(picture, { label: 'Building saturation', tip: 'How rich the buildings\' colours are drawn (100%: as their textures are, moss and rust at full strength)', value: options.buildingSat, min: 0, max: 1.5, step: 0.05, reset: 0.55, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.buildingSat = v; applyOptions(); } });
  panel.number(picture, { label: 'Exposure compensation', tip: 'Brighter or darker than the meter has it (EV: each step doubles or halves)', value: options.exposureComp, min: -6, max: 6, step: 0.1, reset: 0, format: (v) => `${v.toFixed(1)} EV`, set: (v) => { options.exposureComp = v; applyOptions(); } });
  panel.toggle(picture, { label: 'Auto exposure', tip: 'Metered off the light where the camera is (the sun\'s and the sky\'s on level ground), adapting over a second or so; dusk is left a little dark, as the eye has it. Off: the fixed exposure below', value: options.autoExposure, set: (v) => { options.autoExposure = v; applyOptions(); } });
  panel.number(picture, { label: 'Fixed exposure', tip: 'The exposure with auto exposure off (8 suits a clear day)', value: options.manualExposure, min: 0.1, max: 1000, step: 0.1, reset: 8, format: (v) => v.toFixed(1), set: (v) => { options.manualExposure = v; applyOptions(); } });
  panel.toggle(picture, { label: 'Bloom on', tip: 'The glow round what\'s far brighter than the rest (the sun, mostly). Off by default: it\'s a good share of the frame for a faint glow', value: options.bloomOn, set: (v) => { options.bloomOn = v; applyOptions(); } });
  panel.number(picture, { label: 'Bloom', tip: 'The glow round what\'s far brighter than the rest (the sun, mostly)', value: options.bloom, min: 0, max: 2, step: 0.01, reset: 0.05, format: (v) => v.toFixed(2), set: (v) => { options.bloom = v; applyOptions(); } });
  panel.number(picture, { label: 'Film look', tip: 'AgX\'s look: 0 is its deliberately flat base, 100% its Punchy look (more contrast and colour, as it\'s meant to be seen)', value: options.punch, min: 0, max: 1.5, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.punch = v; applyOptions(); } });
  panel.number(picture, { label: 'Sky light', tip: 'How strong the sky\'s blue light in the shade is, against takram\'s (100%: its physical sky alone, which leaves shade nearly black)', value: options.skyFill, min: 0.5, max: 5, step: 0.05, reset: 3.2, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.skyFill = v; applyOptions(); } });
  panel.number(picture, { label: 'Shadow colour', tip: 'How rich the sky’s light is drawn where the sun doesn’t reach: bluer, a little violet, as a painter’s shadows are the sky’s colour against the sun’s warm light (100%: as it measures, a neutral grey)', value: options.shadowColour, min: 0, max: 3, step: 0.05, reset: 1.5, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.shadowColour = v; applyOptions(); } });
  panel.colour(picture, { label: 'Shadow tint', tip: 'The colour of the light in the shade: shadows on the buildings and on her come out as this colour times the thing\'s own. How dark they are is still the sky light\'s strength and the hour; far off they fade into the haze like everything else', value: options.shadowTint, set: (v) => { options.shadowTint = v; applyOptions(); } });
  panel.number(picture, { label: 'Shadow tint amount', tip: 'How far the shade takes the shadow tint: 0 is the sky\'s own measured light (blue-green on the concrete), 100% wholly the tint', value: options.shadowTintAmount, min: 0, max: 1, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.shadowTintAmount = v; applyOptions(); } });
  panel.number(picture, { label: 'Even shadows', tip: 'How far the shade is one colour whichever way a face is turned: at 100% a wall turned from the sun and a shadow cast across a roof are the same colour; at 0 each takes the sky\'s light by the way it faces (walls warmer, from the cloud below; roofs bluer)', value: options.shadowEven, min: 0, max: 1, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.shadowEven = v; applyOptions(); } });
  panel.number(picture, { label: 'Ambient occlusion', tip: 'How dark the corners, the floors under the slabs and the gaps between buildings go, in the sky\'s light (100%); above it, in the sun\'s too. 0: off', value: options.ao, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.ao = v; applyOptions(); } });
  panel.number(picture, { label: 'Occlusion radius', tip: 'How far the occlusion reaches from what casts it (m)', value: options.aoRadius, min: 0.5, max: 20, step: 0.5, reset: 2, format: (v) => `${v.toFixed(1)} m`, set: (v) => { options.aoRadius = v; applyOptions(); } });
  panel.number(picture, { label: 'Sharpness', tip: 'The most device pixels drawn to a page pixel. It\'s turned down by itself when frames run late; this is as high as it goes.', value: options.sharp, min: 0.5, max: FULL_RATIO, step: 0.25, reset: FULL_RATIO, format: (v) => `${v.toFixed(2)}×`, set: (v) => { options.sharp = v; applyOptions(); } });
  const edgePanel = panel.section('Edges');
  panel.toggle(edgePanel, { label: 'Building edges', tip: 'The buildings\' hard edges drawn as pencil lines (a stand-in for bevels), on the ones near the camera: each the colour a rounded corner there would be, lit as the walls are', value: options.edges, set: (v) => { options.edges = v; applyOptions(); } });
  panel.toggle(edgePanel, { label: 'Red debug lines', tip: 'The pencil in bright red, sketchy as set but without the wobble, to see exactly where the edges are', value: options.edgeDebug, set: (v) => { options.edgeDebug = v; applyOptions(); } });
  panel.number(edgePanel, { label: 'Line width', tip: 'How wide the edge lines are drawn (page pixels)', value: options.edgeWidth, min: 0.5, max: 8, step: 0.1, reset: 2, format: (v) => `${v.toFixed(1)} px`, set: (v) => { options.edgeWidth = v; applyOptions(); } });
  panel.number(edgePanel, { label: 'Wobble', tip: 'How far the pencil wanders off the edge (m, in the world: so it\'s smaller the further off, and stays on the building as you move). 0: on the edge', value: options.edgeWobble, min: 0, max: 2, step: 0.01, reset: 0.3, format: (v) => `${v.toFixed(2)} m`, set: (v) => { options.edgeWobble = v; applyOptions(); } });
  panel.number(edgePanel, { label: 'Sketchiness', tip: 'How sketchy the pencil is: the extra passes, running on past the corners and lifting off the paper (0: one stroke, edge to edge)', value: options.edgeSketch, min: 0, max: 3, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.edgeSketch = v; applyOptions(); } });
  panel.number(edgePanel, { label: 'Edge distance', tip: 'How far from the camera (m) the buildings\' edges are drawn: they fade out over the last third of it. Never past where buildings are drawn in full.', value: options.edgeReach, min: 50, max: 900, step: 10, reset: 300, format: (v) => `${Math.round(v)} m`, set: (v) => { options.edgeReach = v; applyOptions(); } });
  const grade = panel.section('Grade');
  panel.number(grade, { label: 'Contrast', tip: 'The finished picture\'s contrast', value: options.gradeContrast, min: 0.5, max: 2, step: 0.01, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeContrast = v; applyOptions(); } });
  panel.number(grade, { label: 'Colour', tip: 'The finished picture\'s saturation: how rich all its colours are', value: options.gradeSat, min: 0, max: 2.5, step: 0.01, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeSat = v; applyOptions(); } });
  panel.number(grade, { label: 'Brightness', tip: 'The finished picture, lighter or darker', value: options.gradeBright, min: 0.3, max: 2, step: 0.01, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeBright = v; applyOptions(); } });
  panel.colour(grade, { label: 'Tint', tip: 'A colour washed over the finished picture (its mid-tones; black stays black and white white)', value: options.gradeTint, set: (v) => { options.gradeTint = v; applyOptions(); } });
  panel.number(grade, { label: 'Tint amount', tip: 'How strong the tint is', value: options.gradeTintAmount, min: 0, max: 1, step: 0.01, reset: 0, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeTintAmount = v; applyOptions(); } });
  const heavens = panel.section('Sky');
  // (takram's atmosphere: Earth's air, precomputed (Bruneton). The sun's place is under Lighting.)
  panel.number(heavens, { label: 'Haze', tip: 'How thick the haze is: what swallows the far buildings and the far clouds', value: options.haze, min: 0, max: 100, step: 0.5, reset: 3, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.haze = v; applyOptions(); } });
  panel.number(heavens, { label: 'Haze in shadows', tip: 'How much more the haze takes the shadows than the lights, as a painter’s atmospheric perspective: the darks lift toward the sky’s colour sooner, the lights hold (0: evenly)', value: options.hazeShadows, min: 0, max: 3, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.hazeShadows = v; applyOptions(); } });
  panel.toggle(heavens, { label: 'Sun glare', tip: 'soar\'s own glare overlay looking toward the sun (a bloom, a wash-out and lens ghosts)', value: options.glare, set: (v) => { options.glare = v; applyOptions(); } });
  panel.number(heavens, { label: 'Glare bloom', tip: 'Looking toward the sun: how strong the bloom round it over the picture is', value: options.glareBloom, min: 0, max: 3, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.glareBloom = v; applyOptions(); } });
  panel.number(heavens, { label: 'Glare wash-out', tip: 'Looking straight into the sun: how much the whole picture is washed out', value: options.glareWash, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.glareWash = v; applyOptions(); } });
  panel.number(heavens, { label: 'Lens ghosts', tip: 'How strong the faint rings strung across the picture from the sun are', value: options.glareGhosts, min: 0, max: 4, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.glareGhosts = v; applyOptions(); } });
  const clouds = panel.section('Clouds');
  // (takram's volumetric clouds, shaped by soar's own: the caps over the updrafts, the heaps, the sea below.)
  panel.toggle(clouds, { label: 'Screen resolution', tip: 'The clouds drawn at the screen\'s own resolution, not the page\'s: on a sharp (Retina) screen twice as fine each way, so their edges against the sky aren\'t blocky. Slower: up to four times the clouds\' work', value: options.cloudSharp, set: (v) => { options.cloudSharp = v; applyOptions(); } });
  panel.number(clouds, { label: 'Brush strokes', tip: 'The clouds painted in brush strokes: every puff big enough on the screen a stroke as big as it is there, up to a brush this wide (pixels), in one colour, running round the cloud\'s form, with a brush\'s ragged ends and the ridges its bristles leave. Far clouds, whose puffs are only a few pixels, are left as they are. 0: off', value: options.cloudStrokes, min: 0, max: 24, step: 0.5, reset: 5, format: (v) => (v < 0.5 ? 'off' : `${v.toFixed(1)} px`), parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v : (/off/i.test(t) ? 0 : undefined); }, set: (v) => { options.cloudStrokes = v; applyOptions(); } });
  panel.number(clouds, { label: 'Stroke softness', tip: 'How far the strokes\' edges melt into what\'s under them, as wet paint does. 0: each stroke cut out crisply', value: options.cloudStrokeSoft, min: 0, max: 2, step: 0.05, reset: 0.6, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudStrokeSoft = v; applyOptions(); } });
  panel.colour(clouds, { label: 'Cloud light', tip: 'The clouds\' sunlit colour, as it comes out on the screen (before the haze). A look sets it, and it follows the sun\'s height until you change it', value: options.cloudColLit, set: (v) => { options.cloudColLit = v; applyOptions(); } });
  panel.colour(clouds, { label: 'Cloud half-tone', tip: 'The clouds\' light where it turns toward the shadow, and the lightest of the shadow\'s upper sides', value: options.cloudColMid, set: (v) => { options.cloudColMid = v; applyOptions(); } });
  panel.colour(clouds, { label: 'Cloud shadow', tip: 'The clouds\' shadow, its lighter tone', value: options.cloudColShade, set: (v) => { options.cloudColShade = v; applyOptions(); } });
  panel.colour(clouds, { label: 'Cloud deep shadow', tip: 'The clouds\' deepest shadow: the undersides and the creases between billows', value: options.cloudColDeep, set: (v) => { options.cloudColDeep = v; applyOptions(); } });
  panel.number(clouds, { label: 'Shadow bands', tip: 'The clouds\' shadow in this many flat tones, stepped from its deepest to its lightest as a cel painter would, the steps broken up by the strokes. 0: smooth', value: options.cloudBands, min: 0, max: 6, step: 1, reset: 0, format: (v) => (v < 0.5 ? 'smooth' : `${Math.round(v)}`), parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v : (/smooth/i.test(t) ? 0 : undefined); }, set: (v) => { options.cloudBands = v; applyOptions(); } });
  panel.number(clouds, { label: 'Edge softness', tip: 'How soft each cloud\'s edge is: its rim fading out more gradually, and its outline blurred, about 10 pixels across at 100% (0: as crisp as the balls\' antialiasing makes it, which is a few hard steps)', value: options.cloudEdgeSoft, min: 0, max: 3, step: 0.05, reset: 0.6, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudEdgeSoft = v; applyOptions(); } });
  panel.number(clouds, { label: 'Blend overlaps', tip: 'Where puffs overlap or cut into each other: lit as one smooth surface (the puffs’ blended field) rather than each its own ball, so the seams between them melt away. 0: every ball shaded on its own', value: options.cloudBlend, min: 0, max: 1, step: 0.05, reset: 0.85, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBlend = v; applyOptions(); } });
  panel.number(clouds, { label: 'Billows', tip: 'Soft heaps rolled into a near cloud’s surface for the light to turn over, tens of metres across: without them the top of a cloud close below is one blank white (0: none). Forms in the light and half-tone, not a texture; far clouds are as they were', value: options.cloudBillows, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBillows = v; applyOptions(); } });
  panel.number(clouds, { label: 'Surface noise', tip: 'How much of the clouds’ shading noise shows across the light and across the shadow (0: smooth gradients). It always moves the edge between shadow and light, which is where it looks good', value: options.cloudLitNoise, min: 0, max: 1, step: 0.05, reset: 0.15, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudLitNoise = v; applyOptions(); } });
  panel.toggle(clouds, { label: 'Silhouette line', tip: 'A pencil line drawn along each cloud\'s silhouette, where a heap meets the sky or what\'s behind it, and along a nearer heap\'s edge over a farther: in the nearest cloud\'s own colour (darker, by Silhouette line darkness), its width wandering as a hand\'s does, broken by the paper\'s grain', value: options.cloudLine, set: (v) => { options.cloudLine = v; applyOptions(); } });
  panel.number(clouds, { label: 'Silhouette line width', tip: 'How thick the pencil line along the clouds\' silhouette is (page pixels)', value: options.cloudOutlineWidth, min: 0.5, max: 8, step: 0.1, reset: 2, format: (v) => `${v.toFixed(1)} px`, set: (v) => { options.cloudOutlineWidth = v; applyOptions(); } });
  panel.number(clouds, { label: 'Width by distance', tip: 'How much thinner the outline is on a cloud further off, and thicker on a near one (0: the same width everywhere; at 1,500 m it\'s the width set)', value: options.cloudOutlineByDist, min: 0, max: 1, step: 0.05, reset: 0.7, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudOutlineByDist = v; applyOptions(); } });
  panel.number(clouds, { label: 'Silhouette line darkness', tip: 'How much darker than the cloud its silhouette line is (0: the cloud\'s own colour)', value: options.cloudLineDark, min: 0, max: 1, step: 0.05, reset: 0, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudLineDark = v; applyOptions(); } });
  panel.number(clouds, { label: 'Silhouette line grain', tip: 'How much the paper\'s grain breaks the silhouette line (sploot\'s charcoal grain; 0: an even line)', value: options.cloudOutlineGrain, min: 0, max: 1, step: 0.05, reset: 0.5, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudOutlineGrain = v; applyOptions(); } });
  panel.toggle(clouds, { label: 'Rough edges', tip: 'Ghibli style: each cloud\'s outline as monet\'s character\'s is: cut hard instead of faded, broken by dry-brush gaps where it turns edge-on, and bitten into in notches a few pixels deep', value: options.cloudRough, set: (v) => { options.cloudRough = v; applyOptions(); } });
  panel.number(clouds, { label: 'Edge roughness', tip: 'How rough the clouds\' edges are cut (100%: as tuned)', value: options.cloudRoughAmount, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudRoughAmount = v; applyOptions(); } });
  panel.toggle(clouds, { label: 'Brushed shadows', tip: 'Ghibli style: the clouds\' dark into shadow, and shadow into light, dragged on in brush streaks along sploot\'s charcoal grain (as monet\'s rough changes are), soft-edged as Brush softness says, instead of a smooth gradient', value: options.cloudBrush, set: (v) => { options.cloudBrush = v; applyOptions(); } });
  panel.number(clouds, { label: 'Brush width', tip: 'How wide a band the brushed change between shadow and light is dragged across (100%: as tuned)', value: options.cloudBrushAmount, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBrushAmount = v; applyOptions(); } });
  panel.number(clouds, { label: 'Brush softness', tip: 'How soft each brushed streak\'s edge is: 0, hard (each pixel shadow or light, posterized); 100%, soft as a wet brush, the tones blended along the grain; 200%, the streaks melting into the plain blend', value: options.cloudBrushSoft, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBrushSoft = v; applyOptions(); } });
  panel.toggle(clouds, { label: 'Cloud occlusion', tip: 'Ghibli style: ambient occlusion between the clouds, darker where other cloud crowds close round, in the crevices between billows and under overhanging heaps', value: options.cloudAO, set: (v) => { options.cloudAO = v; applyOptions(); } });
  panel.number(clouds, { label: 'Occlusion strength', tip: 'How dark the occlusion between the clouds goes (100%: as tuned)', value: options.cloudAOAmount, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudAOAmount = v; applyOptions(); } });
  panel.toggle(clouds, { label: 'Bounce light', tip: 'Ghibli style: light thrown back into the darkest of the clouds\' shadow side, off the sunlit cloud below and the lit heaps round about, so the shadow isn\'t dead: most on the undersides and the sides turned away', value: options.cloudBounce, set: (v) => { options.cloudBounce = v; applyOptions(); } });
  panel.number(clouds, { label: 'Bounce strength', tip: 'How much light is thrown back into the darkest shadow (100%: as tuned)', value: options.cloudBounceAmount, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBounceAmount = v; applyOptions(); } });
  panel.colour(clouds, { label: 'Bounce colour', tip: 'The colour of the light thrown back into the clouds\' darkest shadow, as it comes out on the screen', value: options.cloudBounceColour, set: (v) => { options.cloudBounceColour = v; applyOptions(); } });
  panel.number(clouds, { label: 'Density', tip: 'How thick the clouds are: denser, more solid and darker in their shade', value: options.cloudDensity, min: 0.2, max: 3, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudDensity = v; applyOptions(); } });
  const light = panel.section('Lighting');
  const deg = (v: number) => `${Math.round(v)}°`;
  panel.number(light, { label: 'Sun height', tip: 'How high the sun stands over the horizon (degrees): lower, longer shadows and more side-lit clouds', value: options.sunHeight, min: -8, max: 90, step: 1, reset: 60, format: deg, set: (v) => {
    // (The clouds' colours go with the hour: each that's still as the old height had it becomes the new height's.)
    const was = cloudLook(options.sunHeight), now = cloudLook(v);
    for (const k of CLOUD_KEYS) if (options[k] === was[k]) { options[k] = now[k]; panel.show(SKY_KNOBS[k], now[k]); }
    options.sunHeight = v; applyOptions();
  } });
  panel.number(light, { label: 'Sun direction', tip: 'Which way the sun is, round the horizon (degrees)', value: options.sunTurn, min: 0, max: 360, step: 1, reset: 0, format: deg, set: (v) => { options.sunTurn = v; applyOptions(); } });
  panel.toggle(light, { label: 'Shadows', tip: 'The buildings\' shadows from the sun, on each other, on her and the gunners', value: options.shadows, set: (v) => { options.shadows = v; applyOptions(); } });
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
  shown.fps = panel.toggle(display, { label: 'Frame rate', tip: 'Frames a second and the time a frame takes, at the bottom right', value: options.fps, set: (v) => show('fps', v) });
  const debug = panel.section('Debug');
  noclipBox = panel.toggle(debug, { label: 'Noclip', tip: 'She goes anywhere, through anything: W A S D by the way the camera looks, E or Space up, Q down, Shift fast, C slow. Nothing is solid to her, pulls on her or hurts her, and the gunners leave her alone. Off, she\'s let go where she is. N does it too.', value: flyer.noclip, set: (v) => setNoclip(v) });
  shown.where = panel.toggle(debug, { label: 'Position readout', tip: 'Where she is and how she\'s moving, and where the camera is and looks, under the flight readout: metres, metres a second and degrees, in the world\'s axes (y up; headings about y, 0 along +z and 90 along +x; pitch up from level). soar.where() in the console gives the same.', value: options.where, set: (v) => { show('where', v); hudClock = 1; } });
  panel.button(debug, { label: 'Copy position', tip: 'All of the readout, and her attitude, copied as JSON (and written to the console). P does it too. soar.goTo(…) in the console, given it back, puts her and the camera there again.', click: () => void copyWhere() });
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
  // (Noclip: up and down, and along the way the camera really looks.)
  rise: keys.has('KeyE'),
  sink: keys.has('KeyQ'),
  look: flyer.noclip ? cameraLook() : undefined,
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
  // (Noclip, it goes where she goes: under floors and into walls too.)
  if (!flyer.noclip) want.y = Math.max(want.y, floor + 0.4);
  if (!eased.init) { eased.pos.copy(want); eased.init = true; }
  // Close behind, tracked tightly; the follow lags only a little at speed.
  // (In the air it keeps up with her all the same: only where it looks from eases. On the ground she isn't going anywhere.)
  // (Noclip, it's fixed to her: at those speeds any lag is her left behind or run into.)
  eased.pos.lerp(want, flyer.noclip ? 1 : flying ? 1 - Math.exp(-eased.follow * dt) : k(eased.follow));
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
const whereEl = $('where');
/** The Position readout's lines: soar.where(), set out. */
function whereText() {
  const w = where(), n = (v: number, d = 2, wide = 9) => v.toFixed(d).padStart(wide), xyz = (v: Vec3, d = 2) => `${n(v[0], d)} ${n(v[1], d)} ${n(v[2], d)}`;
  return [
    `            ${'x'.padStart(9)} ${'y'.padStart(9)} ${'z'.padStart(9)}`,
    `position    ${xyz(w.pos)}  m`,
    `velocity    ${xyz(w.vel)}  m/s`,
    `speed       ${n(w.speed)} m/s  ${(w.speed * 3.6).toFixed(0)} km/h`,
    `heading     ${n(w.heading, 1)}°   ${w.noclip ? 'noclip' : w.mode}`,
    `above floor ${Number.isFinite(w.altitude) ? n(w.altitude) + ' m' : '        –'}`,
    `camera      ${xyz(w.camera.pos)}  m`,
    `  looks     ${n(w.camera.yaw, 1)}° yaw ${n(w.camera.pitch, 1, 6)}° pitch ${n(w.camera.roll, 1, 6)}° roll`,
    `  fov       ${n(w.camera.fov, 1)}°   zoom ${w.camera.orbit[2].toFixed(2)}`,
    'P copies it all',
  ].join('\n');
}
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
  if (options.where) whereEl.textContent = whereText();
  hud.state.textContent = flyer.noclip ? 'Noclip — N to leave' : flyer.mode === 'flying' && flyer.landAssist > 0.05 ? landingText() : flyer.mode === 'flying' && flyer.airBrake > 0.3 ? 'Air brake' : flyer.mode === 'flying' && flyer.updraft && flyer.lift > 2 ? `${UPDRAFT_NAMES[flyer.updraft.kind]}  +${flyer.lift.toFixed(0)} m/s` : flyer.mode === 'flying' && flyer.updraft ? `Drawn into a ${UPDRAFT_NAMES[flyer.updraft.kind].toLowerCase()}…` : flyer.mode === 'flying' && flyer.touchdown && flyer.landIn < LAND_LOOK && flyer.landHeight < LAND_FROM ? 'Wingsuit — hold Space to land' : STATE[flyer.mode];
}
/** The auto-lander at work: how far she's still to come down, and close in, how she'll land. */
const LANDS_AS = { soft: 'step down', run: 'run it out', roll: 'roll', fourpoint: 'hands down', crash: 'crash landing!' } as const;
function landingText() {
  const h = flyer.landHeight;
  return h > 12 ? `Landing  ${Math.round(h)} m` : `Landing — ${LANDS_AS[flyer.landAs]}`;
}
function hudEvents(dt: number) {
  // (Lost below the clouds and put back: said, and not as a landing or a getting-up.)
  if (flyer.lost !== lostBefore) { lostBefore = flyer.lost; lastMode = flyer.mode; banner('Lost in the clouds', 2); }
  if (flyer.mode !== lastMode) {
    if (flyer.mode === 'crashed') banner(flyer.message);
    if (lastMode === 'crashed' && flyer.mode === 'flying') banner('Came round — flying again', 1.5);
    if (lastMode === 'crashed' && flyer.mode === 'ground') banner('Back on her feet', 1.5);
    if (flyer.mode === 'ground' && (lastMode === 'flying' || (lastMode === 'air' && flyer.landing === 'fourpoint'))) banner({ roll: 'Landed — shoulder roll', fourpoint: 'Landed — four-point', run: 'Landed — ran it out', soft: 'Landed', getup: 'Back on her feet' }[flyer.landing]);
    if (flyer.justLanded) {
      banner(`Platform ${flyer.landed.size} of ${platformCount} — checkpoint`, 2.5);
      flyer.justLanded = null;
    }
    lastMode = flyer.mode;
  }
  // (Opened from a link, held still till the buildings are in: saying so, so it doesn't look stuck.)
  if (waitingForCity && !bannerEl.classList.contains('show')) banner('Loading the city, to put her where the link says…', 0.6);
  if (bannerTimer > 0 && (bannerTimer -= dt) <= 0) bannerEl.classList.remove('show');
}

// --- Executions: flying near enough a gunner, a marker over it; F, and she swoops down and finishes it.
/** The gunner she could execute now (marked), and the one she's executing. */
let execTarget: Gunner | null = null, executing: Gunner | null = null;
/** Kills in the chain under way. */
let chainCount = 0;
/** The slow motion as an execution's blow lands: how long (s, real time) and how slow. */
const HIT_STOP = 0.35, HIT_STOP_PACE = 0.15;
let hitStop = 0;
const markerEl = document.createElement('div');
markerEl.id = 'execute';
markerEl.innerHTML = '<i></i><b>F</b>';
document.body.appendChild(markerEl);
const markAt = new THREE.Vector3();
function markExecutable() {
  // (Flying: one ahead of her. Just after a kill: the next, any way round, near enough to leap at.)
  execTarget = flyer.canChain ? gunners.executable(flyer.pos, flyer.vel, CHAIN_RANGE, -2) : flyer.mode === 'flying' && !flyer.execution ? gunners.executable(flyer.pos, flyer.vel) : null;
  const g = execTarget;
  if (g) {
    // (Over its chest, where it is on the screen; not when it's behind the camera.)
    markAt.set(g.pos[0], g.pos[1] + 1.2, g.pos[2]).project(camera);
    if (markAt.z < 1) {
      const r = renderer.domElement.getBoundingClientRect();
      markerEl.style.left = `${r.left + ((markAt.x + 1) / 2) * r.width}px`;
      markerEl.style.top = `${r.top + ((1 - markAt.y) / 2) * r.height}px`;
      markerEl.classList.add('show');
      return;
    }
  }
  markerEl.classList.remove('show');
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
    // Landing: her footsteps, both feet (harder the harder she comes in), and a roll across the roof where she takes one.
    if (mode === 'ground' && (heard.mode === 'flying' || heard.mode === 'air')) {
      const hard = Math.min(1, 0.4 + (flyer.landSpeed + flyer.landDrop) / 35);
      // (Her footstep, both feet just apart, louder and lower the harder she comes in.)
      sound.play('step', 1.2 + 0.8 * hard, { rate: 0.92 - 0.1 * hard });
      sound.play('step', 1 + 0.7 * hard, { rate: 0.9 - 0.1 * hard, delay: 0.022 + Math.random() * 0.015 });
      if (flyer.landing === 'roll') sound.play('roll', 1, { delay: 0.12 });
      // (The four-point landing, her hands slapping down.)
      if (flyer.landing === 'fourpoint') sound.play('step', 1.1, { delay: 0.12, rate: 1.15 });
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
  const st = nessa.state, feet = nessa.feet;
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
/** The frame rate readout: over each half second, the frames a second, their mean time and the slowest, and the pixel ratio. */
const fpsEl = document.getElementById('fps')!;
const rate = { since: performance.now(), frames: 0, worst: 0 };
function showPace(now: number, took: number) {
  rate.frames++;
  rate.worst = Math.max(rate.worst, took);
  const span = now - rate.since;
  if (span < 500) return;
  const ms = span / rate.frames;
  fpsEl.textContent = `${(1000 / ms).toFixed(0)} fps · ${ms.toFixed(1)} ms (${rate.worst.toFixed(0)}) · ${renderer.getPixelRatio().toFixed(2)}×`;
  rate.since = now; rate.frames = 0; rate.worst = 0;
}
function frame(now: number) {
  showPace(now, now - last);
  // (soar.timeScale slows everything down, to watch an animation: soar.timeScale = 0.1 in the console.)
  keepPace((now - last) / 1000);
  // (An execution's blow landing: a moment of slow motion, the hit felt. Counted in real time.)
  if (hitStop > 0) hitStop = Math.max(0, hitStop - Math.min(0.1, (now - last) / 1000));
  const dt = paused || waitingForCity ? 0 : Math.min(0.1, (now - last) / 1000) * timeScale.value * (hitStop > 0 ? HIT_STOP_PACE : 1);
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
    // Flying with a gunner marked: F swoops on it (the keys are hers again once it's done). Just after a kill, with
    // another marked: F leaps at that one too, a chain.
    if (c.melee && execTarget) {
      const chaining = flyer.canChain;
      if (flyer.execute(execTarget.pos)) {
        gunners.pin(execTarget); executing = execTarget; execTarget = null; c.melee = false;
        if (chaining) { sound.play('push', 1); sound.play('jump', 0.8, { delay: 0.03 }); } else sound.play('dive', 1);
      }
    }
    // (A chain's over once she's done and the moment for the next has gone.)
    if (!flyer.execution && !flyer.canChain) chainCount = 0;
    flyer.step(c, STEP);
    // (Cut short, knocked out of the sky on the way: the gunner's let go.)
    if (executing && !flyer.execution) { if (executing.down === 0) gunners.unpin(executing); executing = null; }
    // (What her ragdoll hit in that step, heard after the steps: see collisions.)
    if (flyer.ragdoll) for (const hit of flyer.ragdoll.impacts) heardHits.push(hit.loss);
    // (The gunners on the rooftops: aiming, firing, and a bolt finding her.)
    // (Down, or getting up, she's left alone.)
    const firedBefore = gunners.fired, launchedBefore = gunners.launched;
    // (While she executes one, they hold their fire: the moment's hers.)
    const struck = gunners.step({ pos: flyer.pos, vel: flyer.vel, mode: (flyer.mode === 'ground' && flyer.busy) || flyer.execution || flyer.noclip ? 'crashed' : flyer.mode }, STEP);
    if (struck) {
      // (Where it found her: her middle, on the side it came from.)
      const l = Math.hypot(...struck) || 1, dir: Vec3 = [struck[0] / l, struck[1] / l, struck[2] / l];
      effects.hit([flyer.pos[0] - dir[0] * 0.25, flyer.pos[1] + 0.2 - dir[1] * 0.25, flyer.pos[2] - dir[2] * 0.25], dir);
      flyer.shot(struck); hurtFlash = 1; sound.play('hurt');
    }
    // (A missile away: the launch heard by how near it is, and a warning if it's after her.)
    if (gunners.launched > launchedBefore) {
      const m = gunners.missiles[gunners.missiles.length - 1];
      const far = m ? camera.position.distanceTo(new THREE.Vector3(...m.pos)) : Infinity;
      if (far < 600) sound.play('launch', Math.min(1, 80 / Math.max(1, far)), { far: far / 500 });
      if (flyer.mode !== 'crashed') banner('Missile!', 1.2);
    }
    // (Missiles going off: the blast seen and heard, the picture jolted the nearer it is, and what it does to her.)
    for (const b of gunners.blasts) {
      effects.explosion(b.pos);
      const far = camera.position.distanceTo(new THREE.Vector3(...b.pos));
      if (far < 1500) sound.play('boom', Math.min(1, 120 / Math.max(1, far)), { far: far / 900 });
      shake.boom = Math.max(shake.boom, Math.min(1, 25 / Math.max(far, 1)));
      if (b.hurt > 0) {
        const push = Math.hypot(...b.push);
        if (flyer.shot(b.push, b.hurt, push, ['Blown off her feet', 'Blown out of the sky'])) sound.play('slam', 0.8);
        hurtFlash = 1; sound.play('hurt');
      }
    }
    // (A bolt fired: heard by how near it is.)
    if (gunners.fired > firedBefore) {
      const b = gunners.bolts[gunners.bolts.length - 1];
      const far = b ? camera.position.distanceTo(new THREE.Vector3(...b.pos)) : Infinity;
      if (far < 500) sound.play('shot', Math.min(1, 60 / Math.max(1, far)), { far: far / 400 });
    }
    // (Her own blows, on any gunner in reach.)
    // (An execution's finisher kills it outright: sparks off it, the blow heard hard, and a moment of slow motion.)
    if (flyer.strike && executing) {
      gunners.kill(executing, flyer.pos);
      if (++chainCount >= 2) banner(`Chain ×${chainCount}`, 1.2);
      const g = executing.pos, d = flyer.strike.dir;
      effects.hit([g[0] - d[0] * 0.3, g[1] + 1.3, g[2] - d[2] * 0.3], [d[0], 0.4, d[2]], 1.4);
      sound.play('hit', 1); sound.play('slam', 0.7, { delay: 0.05 });
      shake.boom = Math.max(shake.boom, 0.35);
      hitStop = HIT_STOP;
    } else if (flyer.strike && gunners.hit(flyer.strike.at, flyer.strike.dir, REACH)) sound.play('hit');
    // (A bolt that's gone past her close without finding her: the whiz of it going by.)
    if (flyer.mode !== 'crashed') nearMisses();
    // And they're solid: on her feet she's stopped by one (walked round, not through); flying into one knocks her down.
    if (flyer.mode !== 'crashed' && !flyer.execution) {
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
  nessa.update(flyer, dt);
  view.update(dt, camera.position);
  if (hurtFlash > 0) { hurtFlash = Math.max(0, hurtFlash - dt * 2.2); hurtEl.style.opacity = String(hurtFlash * hurtFlash); }
  gunnersView.update(gunnerBodies.update(gunners, camera.position, dt));
  // (The effects' colours as they're to come out on the screen, at the exposure there is: a mid grey solved back through the tone curve.)
  effects.setUnit(picture.screenColour(MID_GREY, midGreyScene).g / MID_GREY.g);
  if (dt > 0) for (const m of gunners.missiles) effects.missile(m, dt);
  effects.update(dt, camera.position);
  view.markLanded(flyer.landed);
  placeTouchdown();
  updateStreaks();
  const rp = flyer.renderPos;
  // Her shadow, from the sun (clouds.ts draws it: sharp, close about her), with the rest of the shadows.
  picture.playerAt(rp[0], rp[1], rp[2], options.shadows);
  // (The camera keeps real time, so it still follows in slow motion.)
  placeCamera(dt / Math.max(timeScale.value, 1e-3));
  updateHud(dt);
  markExecutable();
  listen();
  collisions();
  BUILDING_SATURATION.value = options.buildingSat;
  if (city.update(camera.position, options.draw, dt || 1 / 60, options.detail, camera, sun.castShadow ? SHADOW_REACH : 0)) { picture.shadowsStale = true; sun.shadow.needsUpdate = sunNear.shadow.needsUpdate = true; }
  sky.follow(camera, sun.position);
  lightWorld(dt || 1 / 60);
  glare.update(camera, sun.position, dt || 1 / 60);
  followShadows();
  const shaking = shakeOn(dt);
  // (The buildings' edge lines bright red on the screen, whatever the exposure: solved back through the tone curve.)
  city.setEdgeColour(picture.screenColour(EDGE_RED, edgeScene));
  // (The clouds' bounce light the colour picked, on the screen, whatever the exposure.)
  picture.clouds.setBounceColour(picture.screenColour(bouncePick.set(options.cloudBounceColour), bounceScene));
  picture.clouds.outline(options.cloudLine ? options.cloudOutlineWidth : 0, options.cloudLineDark, options.cloudOutlineGrain, renderer.getPixelRatio(), options.cloudOutlineByDist);
  city.setEdgeScreen(renderer.domElement.width, renderer.domElement.height, renderer.getPixelRatio());
  picture.render(dt || 1 / 60);
  if (shaking) camera.quaternion.copy(shake.saved);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// For poking at in the console.
Object.assign(window, { soar: { picture, flyer, world, camera, cam, nessa, view, gunners, gunnerBodies, effects, renderer, where, goTo, get noclip() { return flyer.noclip; }, set noclip(on: boolean) { setNoclip(on); }, get timeScale() { return timeScale.value; }, set timeScale(v: number) { timeScale.value = v; } } });

// --- The animation's state, as monet shows its pose blend, for watching the mechanics.
const animEl = $('anim');
const bar = (w: number) => '█'.repeat(Math.round(Math.max(0, Math.min(1, w)) * 10)).padEnd(10, '·');
const signed = (w: number) => {
  const n = Math.round(Math.max(-1, Math.min(1, w)) * 5);
  return '·····'.slice(0, 5 + Math.min(n, 0)) + '█'.repeat(-Math.min(n, 0)) + '|' + '█'.repeat(Math.max(n, 0)) + '·····'.slice(Math.max(n, 0));
};
setInterval(() => {
  const s = nessa.state;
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
  if (key !== shadowKey) { shadowKey = key; picture.shadowsStale = true; sun.shadow.needsUpdate = true; }
  picture.shadowsKept = true;
  sunRig.position.copy(p);
  // (The near sun: the same light from the same way, its box stepped as the first's is, a sixteenth of it at a time.)
  sunNear.position.copy(sun.position); sunNear.color.copy(sun.color); sunNear.intensity = sun.intensity;
  const nearStep = (2 * NEAR_REACH) / 16, q = SHADOW_TMP.p.copy(camera.position).applyMatrix4(SHADOW_TMP.inv);
  q.set(Math.round(q.x / nearStep) * nearStep, Math.round(q.y / nearStep) * nearStep, Math.round(q.z / nearStep) * nearStep).applyMatrix4(rot);
  const nearKey = `${q.x.toFixed(2)},${q.y.toFixed(2)},${q.z.toFixed(2)},${dir.x.toFixed(4)},${dir.y.toFixed(4)},${dir.z.toFixed(4)},${sun.castShadow}`;
  if (nearKey !== shadowNearKey) { shadowNearKey = nearKey; picture.shadowsStale = true; sunNear.shadow.needsUpdate = true; }
  sunNearRig.position.copy(q);
  // (Her and the gunners' meshes come and go as they load: looked over now and then, not every frame.)
  if (shadowLook++ % 30 === 0) for (const root of [nessa.root, nessa.wings, gunnerBodies.group, gunnersView.group]) root.traverse((o) => { o.receiveShadow = true; });
}
let shadowKey = '', shadowNearKey = '', shadowLook = 0;
const SHADOW_TMP = { dir: new THREE.Vector3(), zero: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0), north: new THREE.Vector3(0, 0, 1), rot: new THREE.Matrix4(), inv: new THREE.Matrix4(), p: new THREE.Vector3() };
