import { loadCityPack } from './cityPack';
import { initialClouds } from './prepareClouds';
/**
 * soar: the page. Input, the loop (the flight stepped at a fixed 120 Hz), the
 * chase camera and the HUD.
 */

import { applyQuality, currentQuality, QUALITY_LABELS, QUALITY_PRESETS, readQuality, validNearCloudRange } from './quality';
import { buildingLabels, qualityPanel } from './qualityPanel';
import * as THREE from 'three';
import { uploadPrefix } from './uploads';
import { landscapeReady, layout, portrait, shadowSize } from './mobile';
import { touchControls } from './touch';
import { FrameResolution, resolveFrameSettings } from './frameSettings';
import { compactPCF, fitWideBias } from './pcf';
import { fullscreenButton } from '../../demo/fullscreen';
import { ChaseCamera, FlightLook } from './camera';
import { SCENE_DEPTH_GLSL } from './cloudDepth';
import feyUrl from '../../monet/public/characters/fey.glb?url';
import airUrl from '../../monet/public/animations/air.glb?url';
import leapUrl from '../../monet/public/animations/leap.glb?url';
import animationsUrl from '../../monet/public/animations/iglesias.glb?url';
import { Character } from './character';
import { Bow, canAim, type ArrowImpact } from './bow';
import { BowView } from './bowView';
import { charcoalMaterial, loadCharcoal } from './charcoal';
import { ATTACKS, type Controls, Flyer, LANDING_TIME, PHYSICS_STEP as STEP, REACH } from './flight';
import { connectedPads, Gamepads, hasShortcutModifier, heldControls, menuIndex } from './input';
import { controlHints, movementHints, movementState, playerHud, setReadout } from './hud';
import { ITEMS } from './inventory';
import { HAZE, SKY, WISP_FADE, WorldView } from './scene';
import { CHAIN_RANGE, EXECUTE_CHEST, EXECUTE_HIT_RADIUS, Gunners, HIT_RADIUS, facingYaw, type Gunner } from './npcs';
import { GunnersView, SoldierHealthBars } from './npcsView';
import { GunnerBodies } from './gunnerBody';
import { RoofProps, ROOF_REACH } from './roofProps';
import { CRATE_LOOT } from './rooftops';
import { SkyFish } from './fish';
import { SkyWhale } from './whale';
import { WalrusView } from './walrusView';
import { Effects } from './effects';
import { makeRain } from './rain';
import { ThreatRing } from './threat';
import { Sky } from './sky';
import { SunGlare } from './glare';
import { el, Panel } from './panel';
import { debugEnabled } from './panelLayout';
import { adjustSetting, playerSettings } from './playerSettings';
import { PERSONAL, PITCH_RANGE, validPitchStrength } from './share';
import { sharePanel } from './sharePanel';
import { GROUND_HAZE_FADE, UPPER_RISE, validHazeProfile, type HazeProfile } from './haze';
import { readAwayGradients, validCloudGradient, type CloudColourKey, type CloudGradient, type GradientSettings } from './cloudGradient';
import { CLOUD_HAZE_KNOBS, hazePanel } from './hazePanel';
import { configurePicture, luminousLighting, updateCloudPaint } from './pictureStyle';
import { applyLook, CLEAR, copyViewHaze, currentLook, validViewHaze, type Look, PALETTE_REV, presetViews, setSunHeight, SKIES, skyLook, upgradeLighting } from './looks';
import { SKY_COLOURS, type SkyPalette } from './paintsky';
import { SKY_SIDES, validSkyStops, type SkyStop } from './skyGradient';
import { skyGradientPanel } from './skyGradientPanel';
import { cloudGeneratorPanel } from './cloudGeneratorPanel';
import { CLOUD_LIGHT_KNOBS, cloudLightPanel } from './cloudLightPanel';
import {
  BUILDING_LIGHT_KNOBS, buildingLightPanel, ENVIRONMENT_KNOBS, environmentPanel, LIGHT_KNOBS, lightPanel, SHADOW_KNOBS,
} from './lightPanel';
import { WALL_KNOBS, wallPanel } from './wallPanel';
import { buildingLevels, validLodDistance, validReduction, type BuildingLevels } from './buildingLod';
import { City, NEAR_SHADOW_FILTER, SATURATION as BUILDING_SATURATION } from './city';
import { CitySolid } from './solid';
import { PhysicsDebug } from './physicsDebug';
import { NavDebug } from './navDebug';
import { Mechs } from './mech';
import { MechHealth, MechsView, partLabel } from './mechView';
import { Spiders } from './spider';
import { SpiderHealth, SpidersView, spiderPartLabel } from './spiderView';
import { fallback } from '../engine/device';
import { renderBackend, requestedRenderer } from './renderBackend';
import { OPTIMIZATIONS, OPTIMIZATION_KEYS, onOptimization, optimizationControls, optimized, setOptimized } from './optimizations';
import { EDGE_LAYER, SEE_THROUGH_LAYER, RasterScene } from './takram';
import { ActionSounds } from './actionSounds';
import { AMBIENT_SOUNDS, Sound, validAmbientSound } from './sound';
import { blockBelow, makeWorld, type Block, type Vec3 } from './world';
import { DECK, POSTS, galleryWorld, hub, mechSpots, slabMesh, slabs, spiderSpots, ROOM, SPAWNS, START, type Slab, type Spawn } from './gallery';

const query = new URLSearchParams(location.search);
// Settings → Debug mode switches it too (setDebug), keeping the URL in step.
let debug = debugEnabled(query);
document.documentElement.classList.toggle('debug', debug);
// (The rogues' gallery: the same game on a platform with one below it in front to put enemies on. See gallery.ts.)
const gallery = query.has('gallery');
// (The city's generated ruins (ruins.ts); ?ruins=0 for the mesas fitted with the baked pack of buildings, as before,
// and ?ruins=lineup for every family of the kit in a row by the launch tower.)
const ruins = query.get('ruins') === 'lineup' ? 'lineup' as const : query.get('ruins') !== '0';
const world = gallery ? galleryWorld(ruins) : makeWorld(undefined, { ruins });
const forwardCity = !gallery && ruins === true && requestedRenderer(query) === 'soar2';
let skyReady: ReturnType<typeof initialClouds> | undefined = initialClouds(world.clouds, forwardCity);
// Fetch the large models while the worker builds the volume and the GPU starts.
// These match the URLs and CORS mode used by the model loaders in prepare().
const assetBase = import.meta.env.BASE_URL;
for (const href of [feyUrl, animationsUrl, leapUrl, airUrl, assetBase + 'animations/moves.glb',
  ...(world.ruins ? [] : [assetBase + 'city/buildings.glb']), assetBase + 'city/rooftops.glb', assetBase + 'characters/gunner.glb',
  assetBase + 'characters/gunner-far.glb', assetBase + 'characters/mech.glb', assetBase + 'characters/spider.glb', assetBase + 'characters/walrus-lods.bin']) {
  document.head.append(Object.assign(document.createElement('link'), {
    rel: 'preload', as: 'fetch', crossOrigin: 'anonymous', href,
  }));
}
const whaleReady = SkyWhale.load(assetBase);
const cityReady = forwardCity && world.ruins && import.meta.env.SOAR2_CITY
  ? loadCityPack(assetBase + import.meta.env.SOAR2_CITY, world.ruins) : undefined;
const flyer = new Flyer(world);
const platformCount = world.blocks.filter((b) => b.kind === 'platform').length;
const hud = playerHud(flyer, document.getElementById('hud')!, document.getElementById('banner')!, platformCount);
const { banner } = hud;

// --- A link to here: where she is (flying or on her feet, and how fast) and the camera, as sploot's and monet's
// links carry their view. `at` is her x, y, z, heading (degrees), f(lying), g(round) or n(oclip), and her velocity; `cam`
// the camera's yaw and pitch (degrees) and zoom. Opened, she's put there and holds still till the buildings are
// in (what she'd stand on or fly past), then carries on.
const DEG = 180 / Math.PI;
const linked = (() => {
  const at = query.get('at')?.split(',') ?? [], c = (query.get('cam') ?? '').split(',').map(Number);
  const n = at.map(Number);
  const place = n.length >= 5 && [0, 1, 2, 3].every((i) => Number.isFinite(n[i]))
    ? { pos: [n[0], n[1], n[2]] as Vec3, yaw: n[3] / DEG, flying: at[4] === 'f', noclip: at[4] === 'n', vel: (n.length >= 8 && n.slice(5, 8).every(Number.isFinite) ? n.slice(5, 8) : [0, 0, 0]) as Vec3 }
    : null;
  const view = c.length >= 3 && c.every(Number.isFinite) ? { yaw: c[0] / DEG, pitch: c[1] / DEG, zoom: c[2] } : null;
  return place || view ? { place, view } : null;
})();
function placeLinked() {
  if (linked?.place) { flyer.placeAt(linked.place.pos, linked.place.yaw, linked.place.flying, linked.place.vel); flyer.setNoclip(linked.place.noclip); }
  if (linked?.view) { cam.yaw = linked.view.yaw; cam.pitch = Math.max(-1.2, Math.min(1.4, linked.view.pitch)); cam.zoom = Math.min(4, Math.max(0.4, linked.view.zoom)); }
}
/** This place and view as a link, keeping the page’s other parameters. */
function viewLink() {
  const r = (v: number, d = 2) => String(+v.toFixed(d));
  const url = new URL(location.href), p = flyer.pos, v = flyer.vel;
  url.searchParams.set('at', [r(p[0]), r(p[1]), r(p[2]), r(flyer.yaw * DEG, 1), flyer.noclip ? 'n' : flyer.mode === 'flying' ? 'f' : 'g', r(v[0], 1), r(v[1], 1), r(v[2], 1)].join(','));
  url.searchParams.set('cam', [r(cam.yaw * DEG, 1), r(cam.pitch * DEG, 1), r(cam.zoom)].join(','));
  return url;
}
async function copyLink() {
  const url = viewLink();
  history.replaceState(null, '', url);
  let copied = true;
  try { await navigator.clipboard.writeText(url.href); } catch { copied = false; }
  banner(copied ? 'Link copied: here, from this view' : 'The link\'s in the address bar');
}

// --- Where she is, in full (for saying exactly where something was seen, and going back to it): soar.where() in
// the console, the Position readout on the picture, and Copy position. Metres, metres a second and degrees, in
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
// A paused window may still be visible beside another game window. Let
// loading, camera moves and layout changes settle before keeping its last frame.
let pausedSince: number | undefined;
let lastCloudLayout = world.clouds;
/** Put her (and the camera) where a `where()` said: all of it, or the parts given. */
function goTo(to: Partial<Omit<Where, 'camera'>> & { camera?: Partial<Where['camera']> }) {
  pausedSince = undefined;
  flightLook.reset();
  if (to.pos || to.vel || to.heading !== undefined || to.mode || to.noclip !== undefined) {
    bow.reset();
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
  if (c) chase.distance = (flyer.mode === 'flying' ? 4.2 : 4.5) * cam.zoom;
  // (The camera itself, where it was and looking as it did: the flight camera takes its frame up from that.)
  if (c?.pos && c.look) {
    camera.position.set(c.pos[0], c.pos[1], c.pos[2]);
    camera.up.set(0, 1, 0);
    camera.lookAt(c.pos[0] + c.look[0], c.pos[1] + c.look[1], c.pos[2] + c.look[2]);
    if (c.roll) camera.rotateZ(-c.roll / DEG);
    chase.reset(camera.position); eased.init = true; eased.hers = false; eased.roll = 0; eased.settle = 0;
  } else if (to.pos) eased.init = false;
  return where();
}
/** Copy the position and log it for browsers without clipboard access. */
async function copyWhere() {
  const text = JSON.stringify(where());
  let copied = true;
  try { await navigator.clipboard.writeText(text); } catch { copied = false; }
  console.log(`soar.where(): ${text}`);
  banner(copied ? 'Position copied' : 'Position: in the console');
}
function setNoclip(on: boolean) {
  if (on === flyer.noclip) return;
  bow.reset();
  flyer.setNoclip(on);
  showNoclip();
}
function showNoclip() { panel.show('Noclip', flyer.noclip); hudClock = 1; }
// The sound (sound.ts): started on the first key or click, as browsers ask.
const sound = new Sound(import.meta.env.BASE_URL);
const actions = new ActionSounds(sound);
// --- Rendering ---
const { gpu, gpuFailure, renderer, rendererName, createPicture } = await renderBackend(query);
renderer.domElement.dataset.renderer = rendererName.toLowerCase();
document.getElementById('renderer-name')!.textContent = rendererName;
gpu?.device.pushErrorScope('validation');
const backend = gpu ? 'webgpu' : 'webgl';
// Soar2 also renders the cloud volume, surface guides and stroke history.
// Start near 1440 x 900, then let measured frame times pick the resolution.
const resolution = new FrameResolution(rendererName === 'Soar2' ? 1440 * 900 : undefined);
let frameSettings = resolveFrameSettings({ quality: QUALITY_PRESETS.Medium, sharp: CLEAR.sharp }, backend);
const maxDimension = renderer instanceof THREE.WebGLRenderer
  ? Math.min(renderer.capabilities.maxTextureSize, renderer.getContext().getParameter(renderer.getContext().MAX_RENDERBUFFER_SIZE))
  : renderer.device.limits.maxTextureDimension2D;
let pageWidth = 1, pageHeight = 1;
let pendingCanvasResize = false;

function configureResolution(resized = false) {
  const ratio = resolution.configure(frameSettings, {
    width: pageWidth, height: pageHeight, deviceRatio: devicePixelRatio, maxDimension, mobile: !!layout,
  });
  if (!resized && ratio === renderer.getPixelRatio()) return;
  // ResizeObserver can run after the frame is painted. Resizing a WebGL
  // canvas clears it immediately. Keep the last Soar2 picture on screen
  // until draw can replace it, coalescing events during a window drag.
  if (rendererName === 'Soar2') pendingCanvasResize = true;
  else renderer.setDrawingBufferSize(pageWidth, pageHeight, ratio);
}

function keepPace(real: number) {
  const before = resolution.ratio;
  const next = resolution.advance(real);
  if (next !== before && !pendingCanvasResize) renderer.setPixelRatio(next);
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
// The sky follows the real sun below the horizon. The shadow maps keep a low, positive angle.
const skySun = new THREE.Vector3(0.5, 1, 0.3);
// The sun's shadows: the buildings and rooftop props, falling on each other, on her and the gunners,
// and on the clouds. Its shadow box follows the camera about (followShadows), the light in a rig moved with it, so
// sun.position stays the local direction of the light.
const sunRig = new THREE.Group();
sunRig.add(sun, sun.target);
scene.add(sunRig);
/** How far (m) from the camera, either way, the shadows reach. */
let SHADOW_REACH = 1000;
sun.castShadow = true;
sun.shadow.mapSize.setScalar(shadowSize);
{ const c = sun.shadow.camera; c.left = c.bottom = -SHADOW_REACH; c.right = c.top = SHADOW_REACH; c.near = -4000; c.far = 4000; c.updateProjectionMatrix(); }
sun.shadow.bias = -0.0001;
sun.shadow.normalBias = 0.4;
// The near shadows: a second sun, the same light, whose shadow map is close about the camera (NEAR_REACH m either
// way: 7 cm to a texel, where the first's are half a metre), as cascaded shadow maps have it. Near the
// camera the world's lit by this one, further off by the first (takram.ts: the split, in every lit material), so
// the two are one sun. Its box moves in steps of whole texels, as the first's does, and each map's made again only
// when its own box steps, the sun moves, or what casts shadows changes.
const NEAR_REACH = 144;
const sunNear = new THREE.DirectionalLight(0xffffff, 1);
if (rendererName === 'Soar2') {
  compactPCF(sun.shadow);
  fitWideBias(sun.shadow);
  compactPCF(sunNear.shadow);
}
const sunNearRig = new THREE.Group();
sunNearRig.add(sunNear, sunNear.target);
scene.add(sunNearRig);
sunNear.castShadow = true;
sunNear.shadow.mapSize.setScalar(shadowSize);
{ const c = sunNear.shadow.camera; c.left = c.bottom = -NEAR_REACH; c.right = c.top = NEAR_REACH; c.near = -1500; c.far = 1500; c.updateProjectionMatrix(); }
Object.assign(sunNear.shadow, NEAR_SHADOW_FILTER);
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
// Every renderer draws the same scene with the same sky and palette.
const picture = createPicture(scene, camera, skySun, await skyReady);
const native = picture instanceof RasterScene ? undefined : picture;
skyReady = undefined; // Allow replaced cloud volumes to be reclaimed.
const luminous = document.querySelector<HTMLInputElement>('#setting-luminous')!;
if ('luminous' in picture) {
  luminous.checked = picture.luminous = luminousLighting();
  luminous.onchange = () => {
    picture.luminous = luminous.checked;
    try { localStorage.setItem('soar.luminous', String(luminous.checked)); } catch { /* Session only. */ }
  };
} else luminous.closest('label')!.remove();
const mapClouds = picture.clouds;
const rain = makeRain(world.blocks, picture.wisps.uniforms, picture.cloudShadows.u('shadowSky'));
rain.mesh.layers.set(SEE_THROUGH_LAYER);
if (native) native.rain = rain.mesh.material.uniforms;
scene.add(rain.mesh);

const view = new WorldView(world, 'wispSun' in picture ? picture.wispSun : undefined);
view.drawWispsAfterClouds(SEE_THROUGH_LAYER, {
  ...picture.wisps.uniforms,
  ...picture.clouds.haze.uniforms,
  ...Object.fromEntries([
    'hazeBeam', 'hazeShadowStrength', 'cloudShade', 'hazeBeta', 'hazeFar',
    'tCityWide', 'cityWideOn', 'cityWideMatrix', 'cityWideBias',
    'tCityBaked', 'cityBakedOn', 'cityBakedRange', 'cityBakedMatrix', 'cityBakedBias',
    'awayHazeLayer', 'awayHazeRange', 'tSea', 'seaOn', 'cloudHazeLayer', 'cloudHazePlayer', 'cloudHazeRange',
    'inCloud', 'fogInReach', 'tPuff', 'puffMin', 'puffMax', 'densityScale',
  ].map(name => [name, picture.clouds.uniforms.get(name)!])),
  hazeSun: picture.clouds.uniforms.get('sunWorld')!,
});
if (picture.naturalLight) {
  const setWisps = () => {
    view.setTightWisps(optimized('tightWisps'));
    view.setWispSunVolume(optimized('sunVolume'));
  };
  setWisps();
  onOptimization(setWisps);
}
scene.add(view.group);
const fish = new SkyFish(world, picture.cloudShadows);
picture.schoolLight = fish.lighting;
const whale = await whaleReady;
world.movingFloor = whale.floor;
const walrus = new WalrusView();
scene.add(fish, whale, walrus);
const city = new City([sun, sunNear], picture.cityShadow, 'concrete' in picture ? picture.concrete.bind : undefined);
if (native) native.buildings = city.paint;
if ('walls' in picture) picture.walls = city.nearWalls;
const MID_GREY = new THREE.Color(0.5, 0.5, 0.5), midGreyScene = new THREE.Color();
const EDGE_RED = new THREE.Color(0.85, 0.01, 0.01), edgeScene = new THREE.Color();
city.group.name = 'city';
scene.add(city.group);
let solid: CitySolid;
let focused: Vec3;
let wallPending = false;
function prepareWall(deadline: IdleDeadline) {
  wallPending = false;
  // A bounded slice usually takes under 3 ms. Leave room for the next frame.
  if (deadline.timeRemaining() >= 5) solid.prepareWall();
}

function setUpCity() {
  picture.clouds.setSkyline(city.skylineSource());
  const towers = city.solids();
  if ('skyField' in picture) picture.skyField.setWalls(towers);
  solid = new CitySolid([...towers, ...decks.map(d => ({ centre: d.centre, reach: Math.hypot(...d.size) / 2, roof: d.roof, mesh: () => slabMesh(d) }))], gunners.rooftops, ROOF_REACH + 200);
  solid.focus(world.spawn.pos, true);
  world.solid = solid;
  gunners.onWalls = true;
  world.spawn = gallery ? gallerySpawn() : towerSpawn();
  flyer.toTower();
  cam.yaw = world.spawn.yaw;
  // (In the gallery she looks down a little from the start, over her platform's edge at the one below it.)
  if (gallery) cam.pitch = 0.6;
  placeLinked();
  showNoclip();
  focused = [...flyer.pos];
  solid.focus(focused, 'startup');
}

// Resolve the starting roof before the physics mesh takes over from the blocks.
const launchRoof = blockBelow(world, ...world.spawn.pos);
const TOWER_VIEW = ruins === true && !gallery
  ? { x: world.spawn.pos[0], z: world.spawn.pos[2], yaw: world.spawn.yaw, pitch: 0.29 }
  : { x: 17, z: 4, yaw: 1.3, pitch: 0.29 };

/** The floor on top of a block, a metre grid of it, as the collision has it. */
function floorOn(block: Block) {
  const floors = new Map<string, number | null>();
  return (x: number, z: number) => {
    const k = `${x},${z}`;
    if (!floors.has(k)) { const y = solid.floorBelow(x, block.max[1] + 60, z); floors.set(k, y !== null && y > block.max[1] - 40 ? y : null); }
    return floors.get(k)!;
  };
}
/** Where on a block there's most level floor round her and nothing in her way: the first such, or the one nearest `by`. */
function clearSpot(block: Block, floor: ReturnType<typeof floorOn>, by?: Vec3): Vec3 | null {
  let best: Vec3 | null = null, most = 0, near = Infinity;
  for (let x = Math.ceil(block.min[0]) + 1; x <= block.max[0] - 1; x++) for (let z = Math.ceil(block.min[2]) + 1; z <= block.max[2] - 1; z++) {
    const y = floor(x, z);
    if (y === null || solid.touches(x, y + 1.3, z, 0.9)) continue;
    let room = 0;
    for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) { const f = floor(x + i, z + j); if (f !== null && Math.abs(f - y) < 0.4) room++; }
    const d = by ? Math.hypot(x - by[0], z - by[2]) : 0;
    if (room > most || (room === most && d < near)) { most = room; near = d; best = [x, y, z]; }
  }
  return best;
}

function towerSpawn(): typeof world.spawn {
  const tower = launchRoof ?? world.blocks.find((b) => b.kind === 'tower')!;
  const floor = floorOn(tower);
  const start = TOWER_VIEW;
  const height = floor(start.x, start.z);
  if (height !== null && !solid.touches(start.x, height + 1.3, start.z, 0.9)) {
    return { pos: [start.x, height, start.z], yaw: start.yaw };
  }

  // If a different tower mesh removes or obstructs the ledge, find a clear run to the nearest edge.
  const best = clearSpot(tower, floor, world.spawn.pos);
  if (!best) throw new Error('No clear starting position on the launch tower');
  if (ruins === true) return { pos: best, yaw: start.yaw };
  let yaw = world.spawn.yaw;
  // (Each way in turn: level floor all the way to the tower's edge, and the shortest of those.)
  let run = Infinity;
  for (const [i, j, way] of [[0, 1, 0], [1, 0, Math.PI / 2], [0, -1, Math.PI], [-1, 0, -Math.PI / 2]] as const) {
    let n = 0, x = best[0], z = best[2], level = true;
    for (; level && x > tower.min[0] && x < tower.max[0] && z > tower.min[2] && z < tower.max[2]; x += i, z += j, n++) { const f = floor(Math.round(x), Math.round(z)); level = f !== null && Math.abs(f - best[1]) < 0.6; }
    if (level && n < run) { run = n; yaw = way; }
  }
  return { pos: best, yaw };
}

/** Where she starts in the gallery: the clear floor nearest the middle of its middle platform. */
function gallerySpawn(): typeof world.spawn {
  const middle = hub();
  return { pos: clearSpot(middle, floorOn(middle), START.pos) ?? START.pos, yaw: START.yaw };
}

const gunners = gallery ? new Gunners(world, 0, 23, 60, POSTS) : new Gunners(world);
flyer.opponents = gunners;
let roofProps: RoofProps;
const gunnersView = new GunnersView(gunners, gallery ? ROOM.soldiers : 0);
const soldierHealth = new SoldierHealthBars(document.getElementById('app')!, world);
let warmProps = true;
scene.add(gunnersView.group);
gunnersView.drawBoltsAfterClouds(SEE_THROUGH_LAYER, picture.wisps.uniforms);
// Use both shadow cascades on the pencil, just as on the walls below it.
city.drawEdgesAfterWorld(EDGE_LAYER, picture.edges.uniforms);
// All the other passes of the scene too. Three looks up every lit material's
// program again after any pass that sees a different set of lights.
for (const light of [sun, sunNear, skyLight]) light.layers.enableAll();
const gunnerBodies = new GunnerBodies();
scene.add(gunnerBodies.group);
// The walkers that guard the broadest roofs alongside their crews.
const mechs = new Mechs(gunners, undefined, undefined, gallery ? [] : undefined), mechsView = new MechsView(mechs);
const mechHealth = new MechHealth(document.getElementById('app')!, world);
scene.add(mechsView.group);
// (Spider tanks: on the walls of roofs the mechs aren't on.)
const spiders = new Spiders(gunners, gallery ? [] : undefined, undefined, new Set(mechs.mechs.map(m => m.block))), spidersView = new SpidersView(spiders);
const spiderHealth = new SpiderHealth(document.getElementById('app')!, world);
scene.add(spidersView.group);
// The gallery: plain decks on columns, with the ramp and cover (see gallery.ts).
const decks: Slab[] = gallery ? slabs() : [];
if (decks.length) {
  const paint = (hex: number) => charcoalMaterial(new THREE.MeshLambertMaterial({ color: new THREE.Color(hex) }), 'prop');
  const paints = { deck: paint(0x9a958c), hub: paint(0x8fa39d), column: paint(0x6d6a66), body: paint(0x7d7a74), cover: paint(0xb86a3c), ramp: paint(0xc9a35a), post: paint(0xd9a02c) };
  for (const d of decks) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...d.size), paints[d.part]);
    mesh.position.fromArray(d.centre); mesh.rotation.set(d.pitch ?? 0, d.yaw, 0, 'YXZ');
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    scene.add(mesh);
  }
}
// (Sparks where a bolt hits, missiles' flames and smoke, and their blasts.)
const effects = new Effects();
scene.add(effects.group);
effects.drawAfterClouds(SEE_THROUGH_LAYER, picture.wisps.uniforms);

const fey = new Character();
const bow = new Bow(gunners, gunnerBodies, mechs, spiders), bowView = new BowView();
scene.add(fey.root, fey.wings, bowView.held, bowView.flying);
function prepareActors() {
  picture.prepareActors(whale, walrus, bowView.held, bowView.trail, gunnersView.group, gunnerBodies.group, mechsView.group, spidersView.group, effects.group, streaks);
}
// Session-only diagnostic. Nothing is added to the scene until enabled.
let showLanding = false;
let physicsDebug: PhysicsDebug | undefined;
function showPhysics(on: boolean) {
  if (on && !physicsDebug) {
    physicsDebug = new PhysicsDebug();
    scene.add(physicsDebug);
  }
  if (physicsDebug) physicsDebug.visible = on;
}
let navDebug: NavDebug | undefined;
function showNav(on: boolean) {
  if (on && !navDebug) {
    navDebug = new NavDebug();
    scene.add(navDebug);
  }
  if (navDebug) navDebug.visible = on;
}
let landingMarker: THREE.Group | undefined;
function markLanding() {
  const target = flyer.landingMarker;
  if (!showLanding || !target) {
    if (landingMarker) landingMarker.visible = false;
    return;
  }
  if (!landingMarker) {
    landingMarker = new THREE.Group();
    landingMarker.name = 'Landing marker';
    // Draw over the pilot too. From the chase camera her head often
    // obscures the exact spot we want to inspect.
    const ink = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.03, 3, 1.2),
      side: THREE.DoubleSide, transparent: true, depthTest: false, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 48), ink);
    ring.rotation.x = -Math.PI / 2;
    const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0, 0.95, 12), ink);
    pin.position.y = 0.51;
    landingMarker.add(ring, pin);
    scene.add(landingMarker);
  }
  landingMarker.visible = true;
  landingMarker.position.set(target[0], target[1] + 0.04, target[2]);
  landingMarker.scale.setScalar(Math.max(0.5, camera.position.distanceTo(landingMarker.position) * 0.032));
}
// (Her own shadow: in place of the dark spot she had under her.)
picture.playerShadow([fey.root, fey.wings, bowView.held]);
// Wind streaks: thin ribbons hanging in the air round the camera, drawn
// along her airflow and turned to face the camera, bright at the head and
// fading to nothing at the tail. They come in from about 70 km/h, and the
// faster she goes the more of them there are, the longer, wider and brighter
// they are, and the closer they pass, until in a full dive they're tearing
// past the picture. (Ribbons, not lines: a line is a pixel wide, however
// fast she's going.)
const STREAKS = 1400;
// All streaks share one tapered ribbon. Only the head positions change
// as the camera moves. The airflow and brightness apply to the whole draw.
const streakGeo = new THREE.InstancedBufferGeometry();
streakGeo.setAttribute('position', new THREE.Float32BufferAttribute([
  1, 1, 0, -1, 1, 0, 1, 0, 0, -1, 0, 0,
], 3));
streakGeo.setIndex([0, 1, 2, 2, 1, 3]);
streakGeo.instanceCount = 0;
const streakHeads = new THREE.InstancedBufferAttribute(new Float32Array(STREAKS * 3), 3).setUsage(THREE.DynamicDrawUsage);
streakGeo.setAttribute('aHead', streakHeads);
const streakMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  uniforms: {
    tSceneDepth: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() },
    uAir: { value: new THREE.Vector3() }, uEye: { value: new THREE.Vector3() }, uAround: { value: 1 },
    uLongest: { value: 0 }, uWidest: { value: 0 }, uBright: { value: 0 }, uSmooth: { value: false },
  },
  vertexShader: /* glsl */ `
    attribute vec3 aHead;
    attribute vec2 aShape;
    uniform vec3 uAir, uEye;
    uniform float uAround, uLongest, uWidest, uBright;
    uniform bool uSmooth;
    uniform vec2 uRes;
    varying float vBright, vDepth;
    varying vec2 vBand;
    void main() {
      vec3 ray = aHead - uEye;
      vec3 side = cross(uAir, ray);
      side /= max(length(side), 1e-6);
      vec3 centre = aHead - uAir * (uLongest * aShape.x * (1.0 - position.y));
      float width = uWidest * aShape.y * mix(0.3, 1.0, position.y);
      // Cover an extra half pixel on each side in the single-sample pass.
      float depth = -(modelViewMatrix * vec4(centre, 1.0)).z;
      float pad = uSmooth ? max(depth, 0.0) / (projectionMatrix[1][1] * uRes.y) : 0.0;
      vBand = vec2(position.x * (width + pad), width);
      vBright = position.y * uBright * (1.0 - 0.6 * length(ray) / uAround) * (0.6 + 0.4 * aShape.x);
      vec4 mv = modelViewMatrix * vec4(centre + side * vBand.x, 1.0);
      vDepth = -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    #include <logdepthbuf_pars_fragment>
    ${SCENE_DEPTH_GLSL}
    uniform vec2 uRes;
    uniform bool uSmooth;
    varying float vBright, vDepth;
    varying vec2 vBand;
    void main() {
      float coverage = 1.0;
      if (uSmooth) {
        // Fraction of the pixel spanned by the ribbon, including when
        // both edges fit inside a single pixel near the tail.
        float pixel = max(length(vec2(dFdx(vBand.x), dFdy(vBand.x))), 1e-6);
        coverage = clamp(0.5 + (vBand.y - abs(vBand.x)) / pixel, 0.0, min(1.0, 2.0 * vBand.y / pixel));
      }
      vec2 suv = gl_FragCoord.xy / uRes;
      if (vDepth > sceneViewDepth(suv)) discard;
      gl_FragColor = vec4(vec3(vBright * coverage), 1.0);
    }`,
});
const streaks = new THREE.Mesh(streakGeo, streakMat);
streaks.name = 'Wind streaks';
streaks.frustumCulled = false;
scene.add(streaks);
Object.assign(streakMat.uniforms, { tSceneDepth: picture.wisps.uniforms.tSceneDepth, uRes: picture.wisps.uniforms.uRes, uProjInv: picture.wisps.uniforms.uProjInv });
streaks.layers.set(SEE_THROUGH_LAYER);
const streakShape = new THREE.InstancedBufferAttribute(new Float32Array(STREAKS * 2), 2);
for (let i = 0; i < STREAKS; i++) streakShape.setX(i, 0.3 + Math.random() * 0.7);
for (let i = 0; i < STREAKS; i++) streakShape.setY(i, 0.5 + Math.random() * 0.5);
streakGeo.setAttribute('aShape', streakShape);
const streakPoint = new THREE.Vector3(), streakRay = new THREE.Vector3();
let placedStreaks = 0;
function updateStreaks() {
  const u = streakMat.uniforms;
  const dir: THREE.Vector3 = u.uAir.value;
  const speed = dir.fromArray(flyer.vel).length();
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const airborne = flyer.mode === 'flying' || flyer.mode === 'air';
  // (show: whether they're there at all, from 20 m/s; fast: how far into the full effect, from 40 to 120 m/s.)
  const show = airborne && !bow.aiming ? clamp((speed - 20) / 20) : 0, fast = clamp((speed - 40) / 80);
  streaks.visible = show > 0.01;
  if (!streaks.visible) { placedStreaks = 0; return; }
  const count = Math.round(STREAKS * (0.2 + 0.5 * fast));
  streakGeo.instanceCount = count;
  // (Closer round the camera the faster she goes, so they sweep across the picture rather than hang in the distance.)
  const around = 36 - 20 * fast, c = camera.position;
  dir.divideScalar(speed);
  u.uEye.value.copy(c);
  u.uAround.value = around;
  u.uLongest.value = Math.min(45, speed * (0.08 + 0.22 * fast));
  u.uWidest.value = 0.014 + 0.034 * fast;
  u.uBright.value = show * (0.22 + 0.24 * fast);
  u.uSmooth.value = !frameSettings.multisampleEffects || picture.naturalLight && optimized('singleSampleEffects');
  let changed = false;
  for (let i = 0; i < count; i++) {
    const p = streakPoint.fromBufferAttribute(streakHeads, i);
    // Put a streak back ahead of the camera once it has passed or strayed.
    if (i < placedStreaks && p.distanceToSquared(c) <= around * around && streakRay.subVectors(p, c).dot(dir) >= -around * 0.3) continue;
    p.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(around * 1.6).add(c).addScaledVector(dir, around * (0.2 + Math.random() * 0.6));
    streakHeads.setXYZ(i, p.x, p.y, p.z);
    changed = true;
  }
  placedStreaks = Math.max(placedStreaks, count);
  if (changed) uploadPrefix(streakHeads, count * 3);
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
  // A fast dismount already has flight speed. Bring the wind shake in
  // with the flight camera once she's clear of the walrus.
  const amount = options.shake && !options.sick && !flyer.noclip && (flyer.mode === 'flying' || flyer.mode === 'air')
    ? (1 - chase.rideBlend) * Math.pow(Math.max(0, Math.min(1, (speed - 28) / 100)), 1.5) : 0;
  // (And a blast near her: a jolt, dying away quickly, wherever she is.)
  shake.boom = Math.max(0, shake.boom - dt * 2.5);
  const boom = options.shake ? shake.boom * shake.boom * (options.sick ? 0.4 : 1) : 0;
  if (bow.aiming || (amount < 0.002 && boom < 0.002)) return false;
  const t = (shake.t += dt), a = 0.007 * amount + 0.03 * boom;
  shake.saved.copy(camera.quaternion);
  camera.rotateX(a * (0.55 * Math.sin(t * 41) + 0.3 * Math.sin(t * 67 + 1.3) + 0.15 * Math.sin(t * 113 + 2.9)));
  camera.rotateY(a * (0.55 * Math.sin(t * 47 + 2.1) + 0.3 * Math.sin(t * 73 + 0.4) + 0.15 * Math.sin(t * 109 + 1.7)));
  camera.rotateZ(a * 0.6 * (0.6 * Math.sin(t * 29 + 0.7) + 0.4 * Math.sin(t * 59 + 2.2)));
  return true;
}


let viewport: DOMRect;
function resize() {
  if (portrait?.matches) return;
  pausedSince = undefined;
  // (The picture has the page but for the options' panel at the right.)
  const app = document.getElementById('app')!, w = Math.max(1, app.clientWidth), h = Math.max(1, app.clientHeight);
  const resized = pageWidth !== w || pageHeight !== h;
  pageWidth = w;
  pageHeight = h;
  configureResolution(resized);
  viewport = renderer.domElement.getBoundingClientRect();
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
// Follow the game area even when fullscreen hides the panel without a window resize.
new ResizeObserver(resize).observe(document.getElementById('app')!);
// Moving between displays can change the pixel ratio without a CSS resize.
window.addEventListener('resize', resize);
resize();

// --- Input ---
const fullscreen = document.getElementById('fullscreen') as HTMLButtonElement;
// The lock can arrive several frames before fullscreenchange.
let enteringFullscreen = false;
fullscreenButton(fullscreen, 'Tab', () => {
  enteringFullscreen = true;
  syncPointerLock();
});
fullscreen.addEventListener('click', () => fullscreen.blur());
fullscreen.addEventListener('keydown', (e) => {
  if (e.code === 'Space') e.stopPropagation();
});
function fullscreenError() {
  enteringFullscreen = false;
  syncPointerLock();
  banner('Full screen unavailable');
}
document.addEventListener('fullscreenerror', fullscreenError);
document.addEventListener('webkitfullscreenerror', fullscreenError);

const keys = new Set<string>();
let walkToggled = false, capsLocked = false;
const gamepads = new Gamepads();
let padHints = false;
const pauseMenu = document.getElementById('paused')!;
const resumeButton = document.getElementById('resume')!;
const resetButton = document.getElementById('reset')!;
const pauseButtons = Array.from(pauseMenu.querySelectorAll('button'));
const inventory = document.querySelector<HTMLDialogElement>('#inventory')!;
const inventoryButton = document.getElementById('open-inventory')!;
const settings = document.querySelector<HTMLDialogElement>('#settings')!;
const settingsButton = document.getElementById('open-settings')!;
const closeSettings = document.getElementById('close-settings')!;
const settingControls = Array.from(settings.querySelectorAll<HTMLElement>('button, input, select'));
const closeInventory = document.getElementById('close-inventory')!;
const inventoryItems = document.getElementById('inventory-items')!;
const inventoryInfo = document.getElementById('inventory-info')!;
function fillInventoryGrid() {
  inventoryItems.replaceChildren();
  for (const [item, count] of flyer.inventory.entries()) {
    const { name, category } = ITEMS[item];
    const first = !inventoryItems.childElementCount;
    const choice = el('input', { type: 'radio', name: 'inventory-item', value: item, checked: first });
    choice.setAttribute('aria-label', `${name}, ${count}`);
    const describe = () => inventoryInfo.replaceChildren(el('strong', {}, name), category);
    choice.addEventListener('change', describe);
    if (first) describe();
    const slot = el('li', {}, choice, el('b', { ariaHidden: 'true' }, `×${count}`));
    slot.dataset.item = item;
    inventoryItems.append(slot);
  }
  if (!inventoryItems.childElementCount) {
    inventoryInfo.replaceChildren(el('strong', {}, 'Your inventory is empty.'), 'Look for orange crates on rooftops.');
  }
  // Fill out the grid without limiting how many stacks the player can carry.
  while (inventoryItems.childElementCount < 20) inventoryItems.append(el('li', { ariaHidden: 'true' }));
}
function toggleInventory() {
  if (inventory.open) {
    inventory.close();
    resumeFromMenu();
    if (playerPaused) inventoryButton.focus();
    return;
  }
  fillInventoryGrid();
  inventory.showModal();
  syncPause();
}
function toggleSettings() {
  if (settings.open) {
    settings.close();
    syncPause();
    settingsButton.focus();
  } else {
    syncPlayerSettings();
    settings.showModal();
    syncPause();
  }
}
resumeButton.addEventListener('click', togglePause);
inventoryButton.addEventListener('click', toggleInventory);
settingsButton.addEventListener('click', toggleSettings);
closeSettings.addEventListener('click', toggleSettings);
settings.addEventListener('cancel', e => { e.preventDefault(); toggleSettings(); });
resetButton.addEventListener('click', resetFromMenu);
// Leave app switching to the OS. Some browsers also advance focus when
// they deliver Alt+Tab to the page. Keep the current menu selection then.
document.addEventListener('keydown', e => {
  if (e.code !== 'Tab' || !e.altKey || !(e.target instanceof HTMLElement)) return;
  const selected = e.target;
  const menu = selected.closest('#paused, #inventory, #settings');
  if (!menu) return;
  requestAnimationFrame(() => {
    if (document.hasFocus() && menu.contains(document.activeElement) && document.activeElement !== selected) {
      selected.focus({ preventScroll: true });
    }
  });
});
function moveMenuFocus(step: number) {
  const controls = settings.open ? settingControls : pauseButtons;
  const index = controls.findIndex(control => control === document.activeElement);
  controls[menuIndex(index, step, controls.length)].focus();
}
// Tab navigates menus instead of toggling fullscreen, even after a click on the background.
document.addEventListener('keydown', e => {
  if (hasShortcutModifier(e)) return;
  const inPause = pauseMenu.classList.contains('show') && (e.target === document.body || pauseMenu.contains(e.target as Node));
  if (!inPause && !settings.open) return;
  if (e.code !== 'Tab' && !(inPause && (e.code === 'ArrowDown' || e.code === 'ArrowUp'))) return;
  e.preventDefault();
  moveMenuFocus(e.code === 'ArrowUp' || (e.code === 'Tab' && e.shiftKey) ? -1 : 1);
});
closeInventory.addEventListener('click', toggleInventory);
inventory.addEventListener('cancel', e => { e.preventDefault(); toggleInventory(); });
// Cycle between the selected stack and Close without toggling fullscreen.
inventory.addEventListener('keydown', e => {
  if (e.code !== 'Tab' || hasShortcutModifier(e)) return;
  e.preventDefault();
  const selected = inventoryItems.querySelector<HTMLInputElement>('input:checked');
  if (selected && document.activeElement === closeInventory) selected.focus();
  else closeInventory.focus();
});
const inFullscreen = () => document.documentElement.classList.contains('fullscreen');
function updatePauseHint() {
  resumeButton.querySelector('kbd')!.textContent = padHints ? 'Menu / Options' : inFullscreen() ? 'P' : 'Esc';
  resumeButton.setAttribute('aria-keyshortcuts', inFullscreen() ? 'P' : 'Escape P');
}
function usePadHints(on: boolean) {
  if (padHints === on) return;
  padHints = on;
  inventoryButton.querySelector('kbd')!.textContent = on ? 'View/Share' : 'I';
  settingsButton.querySelector('kbd')!.textContent = on ? 'Y/△' : 'S';
  resetButton.querySelector('kbd')!.textContent = on ? 'D-pad ←' : 'R';
  closeInventory.querySelector('kbd')!.textContent = on ? 'B/○' : 'I';
  updatePauseHint();
  hudClock = 1;
  if (on && options.sound) sound.unlock();
}

let paused = false, playerPaused = false;
let touch: ReturnType<typeof touchControls> | undefined;
let summonPressed = false, jumpPressed = false, meleePressed = false, interactPressed = false;
function pressJump() {
  // Aim can end before the next physics step. Don't queue a blocked press.
  if (flyer.acceptsJumpPress(bow.aiming)) jumpPressed = true;
}
function clearPresses() {
  summonPressed = jumpPressed = meleePressed = interactPressed = false;
}
function clearInput() {
  touch?.clear();
  keys.clear();
  clearPresses();
  if (flightLook.steering) flightLook.cancel();
}
function faceOutlook() {
  if (ruins !== true || gallery || flyer.checkpoint !== world.spawn) return;
  // Returning from flight skips the ordinary wingsuit-to-orbit blend.
  flightLook.reset();
  eased.init = eased.hers = false;
  eased.settle = eased.roll = 0;
  cam.yaw = world.spawn.yaw;
  cam.pitch = TOWER_VIEW.pitch;
}
function returnToStart() {
  bow.reset();
  sound.reset();
  flyer.toTower();
  faceOutlook();
}
function respawnAtCheckpoint() {
  clearPresses();
  bow.reset();
  flyer.respawn();
  faceOutlook();
  sound.reset();
  gunners.reset();
  mechs.reset();
  spiders.reset();
  gunnerBodies.reset();
  effects.reset();
  threat.reset();
  execTarget = executing = null;
  hitStop = hitFlash = hurtFlash = 0;
  hurtEl.style.opacity = '0';
  // Skip the landing banner and clear any old whistle countdown.
  hud.reset();
  hudClock = 1;
}
// --- The gallery: putting enemies on its platform, and taking them away. ---
/** The place among `spots` that nothing of `taken` is standing on or near. */
function freeSpot<S extends { pos?: Vec3 }>(spots: readonly S[], taken: readonly Vec3[]): S | undefined {
  return spots.find(s => taken.every(t => Math.hypot(t[0] - s.pos![0], t[1] - s.pos![1], t[2] - s.pos![2]) > SPAWN_CLEAR));
}
/** How clear (m) of every other of its kind a machine is set down. */
const SPAWN_CLEAR = 5.5;
/** Where one more of a kind would go in the gallery, if there's room for it: a call that puts it there. */
function spawnable(what: Spawn): (() => void) | null {
  if (!gallery) return null;
  if (what.mech) {
    // (Clear of the soldiers too: they're on the same deck.)
    const spot = mechs.mechs.length < ROOM.mechs && freeSpot(mechSpots(), [...mechs.mechs.map(m => m.pos), ...gunners.gunners.map(g => g.pos)]);
    return spot ? () => mechs.add(spot) : null;
  }
  if (what.spider) {
    const spot = spiders.spiders.length < ROOM.spiders && freeSpot(spiderSpots(), spiders.spiders.map(s => s.centre));
    return spot ? () => spiders.add(spot) : null;
  }
  return what.kind && gunners.gunners.length < ROOM.soldiers && gunners.room(DECK) ? () => gunners.post(DECK, what.kind!, what.jetpack) : null;
}
/** One more of a kind, on the platform. */
function spawnEnemy(what: Spawn) {
  spawnable(what)?.();
  showSpawnRoom();
}
/** Every enemy gone, with whatever they had in the air: the platform is left as it was. */
function clearEnemies() {
  gunners.clear();
  mechs.clear();
  spiders.clear();
  gunnerBodies.reset();
  threat.reset();
  bow.arrows.length = 0;
  execTarget = executing = null;
  showSpawnRoom();
}
const spawnButtons = new Map<Spawn, HTMLButtonElement>();
/** Gray the buttons there's no room to act on (a machine's spots all stood on, the deck full of soldiers, or as many of them as can be drawn). */
function showSpawnRoom() {
  for (const [what, button] of spawnButtons) {
    const full = !spawnable(what);
    button.classList.toggle('inactive', full);
    button.setAttribute('aria-disabled', String(full));
    button.title = full ? `No room for another ${what.name.toLowerCase()}: clear some first` : `Put one more ${what.name.toLowerCase()} on the platform`;
  }
}
// --- The gallery: along the top, a button for one more of each kind of enemy and one to take them all away, and
// the way back to the city. The number keys press them. ---
if (gallery) {
  document.title = 'Rogues’ gallery · Soar';
  document.getElementById('gallery')!.hidden = false;
  // (A button that keeps the focus would be pressed again by the next Space or Enter meant for her.)
  const press = (act: () => void) => (e: Event) => { act(); (e.currentTarget as HTMLElement).blur(); };
  const row = document.getElementById('spawn')!;
  row.append(el('span', {}, el('small', {}, 'Spawn')));
  SPAWNS.forEach((what, i) => {
    const button = el('button', { type: 'button', onclick: press(() => spawnEnemy(what)) }, el('small', {}, String(i + 1)), what.name);
    spawnButtons.set(what, button);
    row.append(button);
  });
  row.append(el('button', { type: 'button', className: 'clear', title: 'Take every enemy away', onclick: press(clearEnemies) }, el('small', {}, '0'), 'Clear'),
    el('a', { href: import.meta.env.BASE_URL, title: 'Back to the city' }, 'City'));
  showSpawnRoom();
  // (A machine walks off the spot it was set on, and then there's room there for another.)
  setInterval(showSpawnRoom, 500);
}
function resetFromMenu() {
  respawnAtCheckpoint();
  togglePause();
}
function togglePause() {
  if (inventory.open) { toggleInventory(); return; }
  if (settings.open) { toggleSettings(); return; }
  playerPaused = !playerPaused;
  if (playerPaused) {
    syncPause();
    resumeButton.focus();
  } else {
    // Release focus immediately so a Tab before the next paint goes to fullscreen.
    pauseMenu.querySelector<HTMLElement>(':focus')?.blur();
    resumeFromMenu();
  }
}
let resumeMouseLook = false;
function resumeFromMenu() {
  syncPause();
  // Only a deliberate resume may recapture the pointer. Alt-Tab back never does.
  if (!paused) mouseMode(resumeMouseLook);
}
function syncPause() {
  pausedSince = undefined;
  const sidebarOpen = debug && !!layout && !inFullscreen() && !document.documentElement.classList.contains('panel-collapsed');
  const on = playerPaused || sidebarOpen || inventory.open || !!portrait?.matches || document.hidden || !document.hasFocus();
  // Losing focus suspends play without opening the menu or changing its selection.
  pauseMenu.classList.toggle('show', playerPaused && !inventory.open && !settings.open && !sidebarOpen);
  touch?.setPaused(playerPaused);
  if (paused === on) return;
  paused = on;
  sound.pause(paused);
  if (paused) {
    resumeMouseLook = cam.free;
    endDrag();
    mouseMode(false);
  } else last = undefined; // Don't simulate time spent in another tab.
  mouseLook.disabled = paused;
  clearInput();
}
window.addEventListener('keydown', (e) => {
  if (e.repeat || hasShortcutModifier(e)) return;
  if (settings.open) {
    if (e.code === 'KeyP') toggleSettings();
    return;
  }
  if (e.code === 'KeyI') { usePadHints(false); toggleInventory(); return; }
  // The browser reserves Escape to leave fullscreen.
  if (e.code === 'KeyP' || (e.code === 'Escape' && !inFullscreen())) {
    usePadHints(false); togglePause(); return;
  }
  if (playerPaused && !inventory.open) {
    if (e.code === 'KeyR') { usePadHints(false); resetFromMenu(); return; }
    if (e.code === 'KeyS') { usePadHints(false); toggleSettings(); return; }
  }
  if (e.code === 'KeyM') {
    options.sound = !options.sound;
    panel.show('Sound', options.sound);
    applyOptions();
    return;
  }
  if (paused) return;
  switch (e.code) {
    case 'CapsLock':
      walkToggled = !walkToggled;
      capsLocked = e.getModifierState('CapsLock');
      usePadHints(false);
      return;
    case 'KeyV': summonPressed = true; break;
    case 'Space': pressJump(); e.preventDefault(); break;
    case 'KeyF': meleePressed = true; break;
    case 'KeyR': respawnAtCheckpoint(); break;
    case 'KeyT': returnToStart(); break;
    case 'KeyE': if (!flyer.noclip) interactPressed = true; break;
    case 'KeyQ': if (!flyer.noclip && flyer.mode !== 'mounted' && !flyer.wall) return; break;
    case 'KeyC': flyer.toggleCrouch(); break;
    case 'KeyW': case 'KeyA': case 'KeyS': case 'KeyD':
    case 'ArrowUp': case 'ArrowLeft': case 'ArrowDown': case 'ArrowRight':
    case 'ShiftLeft': case 'ShiftRight': break;
    default: {
      // (In the gallery, a number key presses the spawn button with that number on it, and 0 the one that clears.)
      const digit = gallery && /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
      if (digit === '0') clearEnemies();
      else if (digit && SPAWNS[+digit - 1]) spawnEnemy(SPAWNS[+digit - 1]);
      return;
    }
  }
  usePadHints(false);
  keys.add(e.code);
});
// A key held while tabbing into the panel must still be released.
window.addEventListener('keyup', (e) => {
  // Some keyboards report unlocking Caps Lock as a keyup alone.
  if (e.code === 'CapsLock' && capsLocked && !e.getModifierState('CapsLock')) {
    capsLocked = false;
    walkToggled = !walkToggled;
  }
  keys.delete(e.code);
}, { capture: true });
// Focus and visibility can change in either order. Neither changes the player's pause.
window.addEventListener('blur', syncPause);
document.addEventListener('visibilitychange', syncPause);
portrait?.addEventListener('change', () => { syncPause(); resize(); });
window.addEventListener('focus', () => {
  // A button pressed in another tab shouldn't trigger a jump or reset on return.
  gamepads.poll(connectedPads(), playerPaused);
  syncPause();
});

function readController(seconds: number) {
  if (!document.hasFocus()) return;
  const pad = gamepads.poll(connectedPads(), playerPaused);
  if (!pad) { usePadHints(false); return; }
  if (pad.active) usePadHints(true);
  if (playerPaused && !inventory.open && pad.menuStep) moveMenuFocus(pad.menuStep);
  if (settings.open) {
    if (pad.crouch || pad.pause || pad.interact) toggleSettings();
    else if (pad.menuAdjust) adjustSetting(document.activeElement, pad.menuAdjust);
    else if (pad.jump) {
      const current = document.activeElement;
      if (current === closeSettings) toggleSettings();
      else if (current instanceof HTMLInputElement && current.type === 'checkbox') current.click();
      else adjustSetting(current, 1);
    }
    return;
  }
  if (pad.inventory || (inventory.open && pad.crouch)) { toggleInventory(); return; }
  if (pad.pause) { togglePause(); return; }
  if (playerPaused && !inventory.open) {
    if (pad.respawn) { resetFromMenu(); return; }
    if (pad.interact) { toggleSettings(); return; }
    if (pad.jump) pauseButtons.find(button => button === document.activeElement)?.click();
    return;
  }
  if (paused) return;
  // A frame can run zero or many physics steps. Keep taps until the next step consumes them.
  summonPressed ||= pad.summon;
  if (pad.jump) pressJump();
  meleePressed ||= pad.melee;
  interactPressed ||= pad.interact;
  if (pad.crouch) flyer.toggleCrouch();
  if (pad.respawn) respawnAtCheckpoint();
  if (pad.tower) returnToStart();
  if (pad.lookX || pad.lookY) lookAround(pad.lookX * 3 * seconds, pad.lookY * 2 * seconds);
  if (pad.zoom) zoomBy(pad.zoom * 1.3 * seconds);
  return pad;
}

// Look or steer with the mouse or right stick. The wheel zooms.
let pointerHeld = false;
const cam = {
  /** 'path' follows her flight direction and 'body' follows her nose and roll. */
  mode: 'path' as 'path' | 'body', yaw: TOWER_VIEW.yaw, pitch: TOWER_VIEW.pitch, zoom: 1,
  get dragging() { return !paused && (pointerHeld || !!touch?.looking || document.pointerLockElement === canvas); },
  /** Windowed mouse look requested with a click or the Camera panel switch. */
  free: false,
};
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
/** Settings carried over from saves made before the current renderer. */
const KEPT_ACROSS = new Set(['sick', 'steerWithCamera', 'help', 'anim', 'hud', 'fps', 'detail', 'draw', 'fov', 'sharp', 'quality', 'adaptiveSharpness', 'shadows', 'shadowReach', 'sound', 'volume', 'shake', 'arrows', 'wispDraw']);
const DEFAULT_LOOK = 'Apricot sky';
const options = (() => {
  const o = {
    ...structuredClone(SKIES[DEFAULT_LOOK]), cloudPalette: DEFAULT_LOOK, cloudRev: PALETTE_REV, shadowRev: 1, edgeRev: 2, skyRev: 2, buildingRev: 5, qualityRev: 1, air: 12,
    customHaze: null as HazeProfile | null, awayHaze: copyViewHaze(SKIES[DEFAULT_LOOK]),
    skyToward: null as SkyStop[] | null, skyAway: null as SkyStop[] | null, skyFlat: null as string | null,
    awayGradients: {} as GradientSettings,
    cloudGradient: null as CloudGradient | null,
    cloudBounceGradient: null as CloudGradient | null,
    ...PERSONAL,
  };
  try {
    if (localStorage.getItem('soar.camera') === 'body') o.sick = true;
    const stored = localStorage.getItem('soar.options');
    if (stored === null) return Object.assign(o, presetViews(DEFAULT_LOOK));
    const saved = JSON.parse(stored) as Record<string, unknown>;
    if (!validReduction(saved.buildingReduction)) delete saved.buildingReduction;
    for (const key of ['simplifyAt', 'lowPolyAt'] as const) if (!validLodDistance(saved[key], key)) delete saved[key];
    if (!validNearCloudRange(saved.nearCloudRange)) delete saved.nearCloudRange;
    const quality = readQuality(saved.quality) ?? (typeof saved.performanceMode === 'boolean'
      ? saved.performanceMode ? QUALITY_PRESETS.Low : QUALITY_PRESETS.High
      : null);
    // Saves with a quality choice predating Nearby clouds had no distance override.
    if (quality) o.nearCloudRange = 0;
    saved.quality = quality ?? PERSONAL.quality;
    delete saved.performanceMode;
    if (!validAmbientSound(saved.ambientSound)) delete saved.ambientSound;
    for (const key of ['diveStrength', 'flareStrength']) if (!validPitchStrength(saved[key])) delete saved[key];
    // (Kept from before the renderer was takram's: only the settings that aren't the look carry over.)
    if (saved.air !== 12) {
      for (const k of Object.keys(saved)) if (!KEPT_ACROSS.has(k)) delete saved[k];
      return Object.assign(o, presetViews(DEFAULT_LOOK), saved);
    }
    delete saved.outlines;
    delete saved.cityTexture;
    upgradeLighting(saved);
    // Older palettes still use these fields to recognise an unedited save.
    delete saved.cloudRough;
    delete saved.cloudRoughAmount;
    delete saved.cloudRev; // Keep the current revision even when upgrading an existing palette.
    delete saved.edgeRev;
    const buildingRev = saved.buildingRev;
    delete saved.buildingRev;
    // Older custom mixes followed the unmodified hourly palette.
    if (saved.cloudPalette === undefined && saved.cloudColDeep !== undefined) {
      o.cloudPalette = '';
      if (typeof saved.sunHeight === 'number') Object.assign(o, skyLook(saved.sunHeight, ''));
    }
    Object.assign(o, saved);
    // Upgrade the previous Medium preset once. A later explicit choice
    // of Per pixel can have exactly the same values as the old default.
    if (saved.qualityRev === undefined && quality?.perPixelAir) {
      const cached = { ...quality, perPixelAir: false };
      if (currentQuality({ ...o, quality: cached }) === 'Medium') o.quality = cached;
    }
    if (!validHazeProfile(o.hazeProfile)) o.hazeProfile = null;
    if (!validHazeProfile(o.customHaze)) o.customHaze = null;
    if (!saved.awayHaze || !validViewHaze(o.awayHaze)) o.awayHaze = copyViewHaze(o);
    for (const side of SKY_SIDES) if (!validSkyStops(o[side])) o[side] = null;
    if (typeof o.skyFlat !== 'string' || !/^#[0-9a-f]{6}$/i.test(o.skyFlat)) o.skyFlat = null;
    if (!validCloudGradient(o.cloudGradient)) o.cloudGradient = null;
    if (!validCloudGradient(o.cloudBounceGradient)) o.cloudBounceGradient = null;
    o.awayGradients = readAwayGradients(saved.awayGradients ? o : { cloudGradient: o.cloudGradient, cloudBounceGradient: o.cloudBounceGradient });
    // (The shade lighter than it was kept: once, over what was saved before.)
    if (saved.skyRev !== 2) { if (saved.skyFill === undefined || saved.skyFill === 2.2) o.skyFill = 3.2; o.skyRev = 2; }
    // (The buildings paler and less coloured than they were kept: once, over what was saved before.)
    if (typeof buildingRev !== 'number' || buildingRev < 2) {
      if (saved.buildingLight === undefined || saved.buildingLight === 1.35) o.buildingLight = 1.6;
      if (saved.buildingSat === undefined || saved.buildingSat === 0.85) o.buildingSat = 0.55;
    }
  } catch { Object.assign(o, presetViews(DEFAULT_LOOK)); }
  return o;
})();
// A native-resolution run should not replace the player's saved preferences.
const performanceMode = query.get('performance');
const nativeRun = performanceMode === '1' || performanceMode === 'high';
if (nativeRun) {
  applyQuality(options, performanceMode === 'high' ? 'High' : 'Low');
  options.sharp = CLEAR.sharp;
  options.cloudSharp = true;
  options.fps = true;
  options.adaptiveSharpness = false;
}
const flightLook = new FlightLook(options.steerWithCamera);
/** Curves and cloud colours refresh through their editors instead of individual controls. */
const SKY_KNOBS: Record<Exclude<keyof Look, 'hazeProfile' | CloudColourKey>, string> = {
  ...LIGHT_KNOBS,
  ...ENVIRONMENT_KNOBS,
  ...SHADOW_KNOBS,
  ...BUILDING_LIGHT_KNOBS,
  ...CLOUD_LIGHT_KNOBS,
  ...WALL_KNOBS,
  ...CLOUD_HAZE_KNOBS,
  ...QUALITY_LABELS,
  paintedWalls: 'Painted buildings', brushwork: 'Brushwork', paintFilter: 'Paint filter',
  washWidth: 'Wash width', washStrength: 'Wash strength', gardens: 'Roof gardens', plantShadows: 'Plant shadows',
  paintFrom: 'Paint from', buildingLight: 'Building brightness',
  buildingTint: 'Building tint', buildingSat: 'Building saturation', exposureComp: 'Exposure compensation',
  autoExposure: 'Auto exposure', manualExposure: 'Fixed exposure', bloomOn: 'Bloom on',
  bloom: 'Bloom', punch: 'Film look', skyFill: 'Sky light',
  sunlightColour: 'Sunlight colour', sunlightMix: 'Sunlight mix',
  ambientBounceColour: 'Ambient bounce colour', ambientBounceMix: 'Ambient bounce mix',
  shadowEven: 'Even shadows', ao: 'Ambient occlusion', aoRadius: 'Occlusion radius',
  edges: 'Building edges', edgeDebug: 'Red debug lines', edgeWidth: 'Line width', edgeOpacity: 'Line opacity',
  edgeWobble: 'Wobble', edgeSketch: 'Sketchiness', edgeReach: 'Edge distance',
  gradeContrast: 'Contrast', gradeSat: 'Colour', gradeBright: 'Brightness',
  gradeTint: 'Tint', gradeTintAmount: 'Tint amount',
  rain: 'Rainfall', wetness: 'Surface wetness', specularity: 'Specularity',
  upperAtmosphere: 'Upper atmosphere', upperAltitude: 'Start altitude',
  groundHaze: 'Ground haze', groundHazeStart: 'Flight threshold', groundHazeCeiling: 'Ground haze ceiling',
  skySingle: 'Single colour', skyMid: 'Base middle sky', skyZenith: 'Base overhead', skyHorizon: 'Base horizon',
  directionalSky: 'Sun–shade contrast', directionalHaze: 'Directional haze',
  sunSpread: 'Sunward spread', horizonScale: 'Horizon band height',
  skySun: picture.painted.singlePalette.value ? 'Glare colour' : 'Sun disc colour', sunSize: 'Disc diameter', sunGlow: 'Halo strength', skyGlow: 'Sunward tint', skyAnti: 'Away tint',
  localShadowFade: 'Shadow fade end', localShadowOpacity: 'Local shadow opacity',
  matchShadowsToSky: 'Blend surfaces with sky', skyShadowDarkenFactor: 'Darken distant shade',
  lightSkyBlend: 'Sky tint in sunlight', shadowByHeight: 'Tint by world height',
  haze: 'Haze', hazeShadows: 'Haze in shadows', hazeHeightDropOff: 'Thin haze with height',
  hazeHalfHeight: 'Half-density height', glare: 'Sun glare',
  glareBloom: 'Glare bloom', glareWash: 'Glare wash-out', glareGhosts: 'Lens ghosts',
  cloudTextureStrength: 'Texture strength', cloudTextureSize: 'Texture size',
  cloudColourStrokes: 'Colour boundary strokes', cloudColourOpacity: 'Colour stroke opacity',
  cloudWatercolour: 'Contour strokes', cloudEdgeWash: 'Edge wash', cloudBleed: 'Bleed width', cloudFoldWash: 'Fold wash',
  cloudBleedJitter: 'Bleed width jitter', cloudWashVariation: 'Wash variation',
  cloudEdgeTextureSize: 'Edge texture size', cloudEdgeBlur: 'Edge blur',
  cloudEdgeSizeJitter: 'Edge size jitter', cloudEdgeBlurJitter: 'Edge blur jitter',
  cloudStrokes: 'Brush strokes', cloudStrokeSoft: 'Stroke softness',
  cloudBands: 'Shadow bands', cloudRoundness: 'Cloud roundness', cloudEdgeSoft: 'Edge softness',
  cloudBlend: 'Blend overlaps', cloudBillows: 'Billows', cloudLitNoise: 'Transition noise', cloudDryLight: 'Dry highlights',
  cloudSpecularOn: 'Cloud specular', cloudSpecular: 'Specular strength',
  cloudLine: 'Silhouette line', cloudOutlineWidth: 'Silhouette line width', cloudOutlineByDist: 'Width by distance',
  cloudLineDark: 'Silhouette line darkness', cloudOutlineGrain: 'Silhouette line grain',
  cloudBrush: 'Brushed shadows', cloudBrushAmount: 'Brush width',
  cloudBrushSoft: 'Brush softness', cloudAO: 'Cloud occlusion', cloudAOAmount: 'Occlusion strength',
  cloudBounce: 'Bounce light', cloudBounceAmount: 'Bounce strength', cloudBounceTexture: 'Bounce texture',
  cloudDensity: 'Density',
  sunHeight: 'Sun height', sunTurn: 'Sun direction', shadows: 'Shadows',
  shadowStrength: 'Shadow strength', lightSoftness: 'Light softness',
  distantWisps: 'Distant wisp opacity', arrows: 'Flow tubes',
};
const SKY_KEYS = Object.keys(SKY_KNOBS) as (keyof typeof SKY_KNOBS)[];
/** The look that's set, if it's one of those as it stands ('': none of them). */
const skyNow = () => currentLook(options);

function lightWorld(dt = 0) {
  picture.light(sun, skyLight, dt, sunNear);
  sun.position.copy(picture.shadowDir);
  // (The clouds' own colours for the hour: wisps of the same stuff, and not dark at dusk.)
  view.setWispColours(picture.clouds.toon.ramp[2], picture.clouds.toon.ramp[1]);
}
let syncSky: ReturnType<typeof skyGradientPanel>;
const skyBlendControls: HTMLInputElement[] = [];
const watercolourControls: HTMLInputElement[] = [];
let colourStrokeOpacity: HTMLInputElement;
let cloudSpecularSlider: HTMLInputElement;
let syncLightPanel: () => void;
let syncCloudGradient: () => void;
let syncWallPanel: () => void;
let syncQualityPanel: ReturnType<typeof qualityPanel>;
let syncPlayerSettings: () => void;
let buildingDetail: BuildingLevels;
const inspectWalls = { mask: false, gray: false };
/** The options as they stand, put to work (and kept). */
function applyOptions() {
  pausedSince = undefined;
  cam.mode = options.sick ? 'body' : 'path';
  flyer.diveStrength = options.diveStrength;
  flyer.flareStrength = options.flareStrength;
  for (const id of ['help', 'anim', 'hud', 'fps', 'where'] as const) {
    const visible = debug || id === 'fps' ? options[id] : id === 'hud';
    document.getElementById(id)!.classList.toggle('hidden', !visible);
  }
  // Draw distance: nothing's drawn past it (the haze has nearly all of it by then).
  camera.far = options.draw * 1.1;
  camera.updateProjectionMatrix();
  glare.on = !inspectWalls.mask && !inspectWalls.gray && options.glare && options.sunSize > 0;
  glare.colour = options.skySun;
  glare.strength = { bloom: options.glareBloom, wash: options.glareWash, ghosts: options.glareGhosts };
  syncLightPanel();
  syncSky(configurePicture(picture, options, sun, sunNear));
  colourStrokeOpacity.disabled = !options.cloudColourStrokes;
  rain.setAmount(options.rain);
  for (const control of skyBlendControls) control.disabled = !options.matchShadowsToSky;
  view.setWispSun(skySun);
  // The buildings' concrete, and the finished picture's grade (laid on the canvas: contrast, saturation and
  // brightness as a filter on it, the tint as a wash of colour over it).
  BUILDING_SATURATION.value = options.buildingSat;
  city.setTone(options.buildingLight, options.buildingTint);
  frameSettings = resolveFrameSettings(options, backend);
  configureResolution();
  const q = frameSettings.quality;
  city.setQuality(q);
  // On the lowest mesh setting group small wall recesses before
  // they fall below a pixel. The manual metre overrides and the
  // skyline draw distance are independent of these transitions.
  const meshScale = rendererName === 'Soar2' && q.longBuildings === QUALITY_PRESETS.Low.longBuildings ? 0.58 : 1;
  buildingDetail = buildingLevels(options.detail * meshScale, q.longBuildings, options);
  syncQualityPanel(buildingDetail);
  picture.setFrameSettings(frameSettings);
  fish.setQuality(q);
  walrus.fullDetail = q.walrusDetail;
  if (gunnerBodies.setDetail(q.npcDetail)) prepareActors();
  fey.wings.setPerformanceMode(!q.shawlDetail);
  city.setEdges(!picture.naturalLight && options.edges && options.edgeOpacity > 0, options.edgeReach * q.fullEdges / 100);
  city.setPainted(picture.naturalLight || options.paintedWalls);
  city.paint.gardens.value = options.gardens;
  city.paint.plantShadows.value = options.plantShadows;
  city.paint.washWidth.value = options.washWidth;
  city.paint.washStrength.value = options.washStrength;
  city.paint.occlusion.set(options);
  city.paint.occlusion.wallMask.value = inspectWalls.mask;
  city.paint.occlusion.wallGray.value = picture.tone.grayscale = inspectWalls.gray;
  syncWallPanel();
  city.setEdgeStyle(debug && options.edgeDebug, options.edgeWidth, options.edgeSketch, options.edgeWobble, options.edgeOpacity);
  panel.show('Style preset', skyNow());
  for (const control of watercolourControls) control.disabled = !options.cloudWatercolour;
  syncCloudGradient();
  cloudSpecularSlider.disabled = !options.cloudSpecularOn || options.sunHeight <= 0;
  // Keep the saved preference from the old arrow display.
  view.setFlowTubes(debug && options.arrows);
  view.setWispRange(options.wispDraw, q.longWisps);
  view.fullWisps = q.wispDetail;
  view.setDistantWisps(options.distantWisps);
  // The light on the world, from the air (and her shadow's and SSAO's shares).
  lightWorld();
  if (sun.castShadow !== options.shadows) { warmProps = true; prepareActors(); }
  sun.castShadow = sunNear.castShadow = options.shadows;
  SHADOW_REACH = options.shadowReach;
  { const c = sun.shadow.camera; c.left = c.bottom = -SHADOW_REACH; c.right = c.top = SHADOW_REACH; c.updateProjectionMatrix(); }
  if (rendererName === 'Soar2') fitWideBias(sun.shadow);
  sound.set(options.sound, options.volume);
  if (settings.open) syncPlayerSettings();
  if (sharing.previewing) return;
  try { if (!nativeRun) localStorage.setItem('soar.options', JSON.stringify(options)); } catch { /* (not kept, then) */ }
}
const panel = new Panel(debug, picture.painted.singlePalette.value);
/** Debug mode on or off while playing: the sidebar, readouts and debug drawing,
 * and ?debug in the address bar so a reload keeps it. */
function setDebug(on: boolean) {
  if (on === debug) return;
  debug = on;
  document.documentElement.classList.toggle('debug', on);
  if (on) panel.mount();
  const url = new URL(location.href);
  if (on) url.searchParams.set('debug', '1');
  else url.searchParams.delete('debug');
  history.replaceState(history.state, '', url);
  applyOptions();
  syncPause();
}
let sharing: ReturnType<typeof sharePanel>;
let mouseLook: HTMLInputElement;
{
  function refreshLook() {
    for (const k of SKY_KEYS) panel.show(SKY_KNOBS[k], options[k]);
    showHaze();
    applyOptions();
  }

  const stylePreset = panel.tabs();
  panel.choice(stylePreset, {
    label: 'Style preset', tip: 'Set the weather, colours, lighting and brushwork. Quality stays as you set it.',
    value: skyNow(), choices: Object.keys(SKIES),
    set: name => { applyLook(options, name); refreshLook(); },
  });
  syncQualityPanel = qualityPanel(panel, options, applyOptions, refreshLook, city.facades, rendererName === 'Soar2');
  const syncEnvironment = panel.singlePalette ? environmentPanel(panel, options, applyOptions) : undefined;

  const display = panel.section('Display', false);
  panel.percentSlider(display, {
    label: SKY_KNOBS.distantWisps, value: options.distantWisps,
    tip: `Wisps stay at full strength out to ${WISP_FADE.start} m, then fade to this opacity by ${WISP_FADE.end} m. Flow tubes are independent.`,
    set: v => { options.distantWisps = v; applyOptions(); },
  });

  const weather = panel.section('Weather', false);
  panel.percentSlider(weather, {
    label: SKY_KNOBS.rain, value: options.rain,
    tip: 'Change how much rain falls around you. Set it to zero to stop the rain and keep the wet surfaces.',
    set: v => { options.rain = v; applyOptions(); },
  });
  panel.percentSlider(weather, {
    label: SKY_KNOBS.wetness, value: options.wetness,
    tip: 'Add a reflective film to buildings, foliage and characters, with pools on exposed roofs.',
    set: v => { options.wetness = v; applyOptions(); },
  });
  panel.slider(weather, {
    label: SKY_KNOBS.specularity, value: options.specularity, min: 0, max: 200, step: 1, scale: 100, suffix: '%',
    tip: 'Scale highlights on buildings, wet surfaces and sunlit clouds. At 100% each material uses its own setting. Adjust the watercolour dabs with Picture → Brushwork.',
    set: v => { options.specularity = v; applyOptions(); },
  });
  panel.percentSlider(weather, {
    label: SKY_KNOBS.groundHaze, value: options.groundHaze,
    tip: 'Soften the city and low clouds when looking down from high up. Set to zero to clear this layer and keep the cloud-top mist.',
    set: v => { options.groundHaze = v; applyOptions(); },
  });
  panel.slider(weather, {
    label: SKY_KNOBS.groundHazeStart, value: options.groundHazeStart, min: 0, max: 4000, step: 10, suffix: ' m',
    tip: `Ground haze stays off until you fly above this altitude. It fades in over the next ${GROUND_HAZE_FADE} m.`,
    set: v => { options.groundHazeStart = v; applyOptions(); },
  });
  panel.slider(weather, {
    label: SKY_KNOBS.groundHazeCeiling, value: options.groundHazeCeiling, min: 100, max: 4000, step: 10, suffix: ' m',
    tip: 'Altitude where ground haze starts as you look down. Raise it to soften more of the tall towers.',
    set: v => { options.groundHazeCeiling = v; applyOptions(); },
  });
  panel.percentSlider(weather, {
    label: SKY_KNOBS.upperAtmosphere, value: options.upperAtmosphere,
    tip: 'Build haze overhead and around high towers. Set to zero to clear this layer without changing cloud-top mist.',
    set: v => { options.upperAtmosphere = v; applyOptions(); },
  });
  panel.slider(weather, {
    label: SKY_KNOBS.upperAltitude, value: options.upperAltitude, min: 0, max: 4000, step: 10, suffix: ' m',
    tip: `Altitude where the upper atmosphere starts. It thickens gradually over the next ${UPPER_RISE} m.`,
    set: v => { options.upperAltitude = v; applyOptions(); },
  });

  const flight = panel.section('Flight', false);
  const pitchLabels = { diveStrength: 'Dive strength', flareStrength: 'Flare strength' };
  for (const key of ['diveStrength', 'flareStrength'] as const) {
    const slider = panel.slider(flight, {
      label: pitchLabels[key], value: options[key],
      tip: key === 'diveStrength'
        ? 'How hard Fey pitches down with W, the stick or camera steering. Hold C for fine control.'
        : 'How hard Fey pulls up with S, the stick or camera steering. Hold C for fine control.',
      min: PITCH_RANGE.min * 100, max: PITCH_RANGE.max * 100, scale: 100, step: 1, suffix: '%',
      set: v => { options[key] = v; applyOptions(); },
    });
    // Give WASD back to the game after dragging. Keep keyboard adjustments focused.
    slider.addEventListener('pointerup', () => { if (!slider.hasAttribute('data-editing')) slider.blur(); });
  }

  const view = panel.section('Camera', false);
  mouseLook = panel.toggle(view, { label: 'Mouse look', tip: 'Look around without dragging. Esc releases the pointer.', value: cam.free, set: mouseMode });
  panel.toggle(view, { label: 'Steer with camera', tip: 'In the wingsuit, use the mouse or right stick to bank, dive or flare. Turn off to look around freely.', value: options.steerWithCamera, set: (on) => {
    options.steerWithCamera = flightLook.steering = on;
    flightLook.reset();
    hudClock = 1;
    applyOptions();
  } });
  panel.number(view, { label: 'Field of view', tip: 'How wide the camera sees, top to bottom (degrees). It widens with speed in flight, from this.', value: options.fov, min: 45, max: 90, step: 1, reset: 62, format: (v) => `${Math.round(v)}°`, set: (v) => { options.fov = v; applyOptions(); } });
  panel.toggle(view, { label: 'Screen shake', tip: 'The picture shakes a little with speed (from about 100 km/h, building to its strongest by 460). Never in motion sickness mode.', value: options.shake, set: (v) => { options.shake = v; applyOptions(); } });
  panel.toggle(view, { label: 'Motion sickness mode', tip: 'The flight camera locked to her, roll and all (off: it follows her path and stays level where it can)', value: options.sick, set: (v) => { options.sick = v; applyOptions(); } });

  const readouts = panel.debugSection('Readouts');
  const overlay = (key: 'help' | 'hud' | 'fps' | 'anim' | 'where', label: string, tip: string) =>
    panel.toggle(readouts, { label, tip, value: options[key], set: (on) => { options[key] = on; hudClock = 1; applyOptions(); } });
  overlay('help', 'Instructions', 'Show controls for the current movement mode.');
  overlay('hud', 'HUD', 'Show health and stamina in the top left.');
  overlay('fps', 'Frame rate', 'Show the renderer, frame rate, frame times and pixel ratio.');
  overlay('anim', 'Animation state', 'Show the current animation blend.');
  overlay('where', 'Position readout', 'Show flight data and movement state alongside player and camera coordinates.');
  panel.button(readouts, { label: 'Copy position', tip: 'Copy player and camera state as JSON for soar.goTo().', click: () => void copyWhere() });

  const movement = panel.debugSection('Movement');
  panel.toggle(movement, { label: 'Noclip', tip: 'Move through the world without gravity or collisions. Switch off to resume here.', value: flyer.noclip, set: setNoclip });
  panel.toggle(movement, { label: 'Physics objects', tip: 'Show the collision shapes currently loaded near Fey.', value: !!physicsDebug?.visible, set: showPhysics });
  panel.toggle(movement, { label: 'Robot navigation', tip: 'Show where the robots can walk near Fey (green), the leaps they can make (orange) and the routes they are following (magenta). Spider tanks: their walks along a face (blue), crossings between faces (yellow) and routes (red).', value: !!navDebug?.visible, set: showNav });
  panel.toggle(movement, { label: 'Landing marker', tip: 'While braking, show where Fey will touch down if you keep holding the brake.', value: showLanding, set: (on) => { showLanding = on; markLanding(); } });
  panel.toggle(movement, { label: SKY_KNOBS.arrows, tip: 'Trace updrafts with wireframes that fade with distance. Blue rings show width, cyan pulses follow the flow and the centreline shows wind speed.', value: options.arrows, set: (v) => { options.arrows = v; applyOptions(); } });

  const rendering = panel.debugSection('Rendering');
  panel.toggle(rendering, { label: SKY_KNOBS.edgeDebug, tip: 'The pencil in bright red, sketchy as set but without the wobble, to see exactly where the edges are', value: options.edgeDebug, set: (v) => { options.edgeDebug = v; applyOptions(); } });
  panel.toggle(rendering, {
    label: 'AO only', value: inspectWalls.mask, tip: 'Isolate the wall wash on white. Reload or reset Wall occlusion to clear it.',
    set: v => { inspectWalls.mask = v; applyOptions(); },
  });
  panel.toggle(rendering, {
    label: 'Grayscale', value: inspectWalls.gray, tip: 'Check values on the finished scene or the wall wash alone. Clears on reload.',
    set: v => { inspectWalls.gray = v; applyOptions(); },
  });

  // Each switch keeps the picture the same, save that the bounce-light
  // throttle can bring light from streamed props up to 250 ms late. Turn
  // one off to check whether a pop-in, flicker or change of look comes from
  // it (OPTIMIZATIONS.md).
  const optimizations = panel.debugSection('Optimizations');
  for (const key of OPTIMIZATION_KEYS) {
    const { label, tip } = OPTIMIZATIONS[key];
    panel.toggle(optimizations, { label, tip, value: optimized(key), set: (on) => { setOptimized(key, on); applyOptions(); } });
  }
  // The pause menu has one of these switches too.
  onOptimization(key => panel.show(OPTIMIZATIONS[key].label, optimized(key)));

  let beforeStudy: Where | undefined;
  cloudGeneratorPanel(panel, world, mapClouds, at => {
    if (at) {
      beforeStudy ??= where();
      goTo({ pos: at.pos, vel: [0, 0, 0], heading: 200, noclip: true, camera: { orbit: [200, at.pitch, 1.6] } });
    } else if (beforeStudy) {
      goTo(beforeStudy);
      beforeStudy = undefined;
    }
  });
  const picture = panel.section('Picture');
  if (!panel.singlePalette) panel.toggle(picture, { label: SKY_KNOBS.paintedWalls, tip: 'Paint broad washes on the walls, worn plaster up close and broken brush strokes across distant façades and rooflines.', value: options.paintedWalls, set: (v) => { options.paintedWalls = v; applyOptions(); } });
  panel.toggle(picture, { label: SKY_KNOBS.gardens, tip: 'Grow wildflowers on exposed roofs and let moss spread down walls and climb onto rooftop equipment.', value: options.gardens, set: (v) => { options.gardens = v; applyOptions(); } });
  panel.toggle(picture, { label: SKY_KNOBS.plantShadows, tip: 'Blend a soft shadow from the moss up each stem and along the bases of the leaves.', value: options.plantShadows, set: (v) => { options.plantShadows = v; applyOptions(); } });
  {
    const paint = panel.paired(picture);
    panel.number(paint, {
      label: SKY_KNOBS.washWidth, value: options.washWidth, min: 0.25, max: 2, step: 0.05, reset: CLEAR.washWidth,
      tip: 'Size of the broad colour patches. At 100% a wash spans the width of the building.',
      format: (v) => `${Math.round(v * 100)}%`, parse: (t) => parseFloat(t) / 100,
      set: (v) => { options.washWidth = v; applyOptions(); },
    });
    panel.percentSlider(paint, {
      label: SKY_KNOBS.washStrength, value: options.washStrength,
      tip: 'Contrast of the building-wide colour. The nearby plaster keeps its fine texture at 0%.',
      set: (v) => { options.washStrength = v; applyOptions(); },
    });
  }
  panel.percentSlider(picture, {
    label: SKY_KNOBS.brushwork, value: options.brushwork,
    tip: panel.singlePalette ? 'Control the texture of clouds, foliage, characters and props.' : 'Adjust the strokes in building reflections, dabs in other highlights and brush marks on Fey’s hair, moss, plaster, distant façades and silhouettes, rooftop equipment, updraft wisps, the whale, the walrus, shadow edges and cloud transitions. Bounce texture controls cloud bounce separately.',
    set: (v) => { options.brushwork = v; applyOptions(); },
  });
  panel.number(picture, { label: SKY_KNOBS.paintFilter, tip: 'Width of the paint filter in pixels. Choose the filter in Quality. Set to zero to skip the pass.', value: options.paintFilter, min: 0, max: 8, step: 0.5, reset: CLEAR.paintFilter, format: (v) => `${v.toFixed(1)} px`, set: (v) => { options.paintFilter = v; applyOptions(); } });
  panel.number(picture, { label: SKY_KNOBS.paintFrom, tip: 'How far off the paint filter is at its full breadth: nearer, it falls away to nothing (at a fifth of this), so she and what’s right by her are drawn as they are', value: options.paintFrom, min: 5, max: 400, step: 5, reset: 45, format: (v) => `${Math.round(v)} m`, set: (v) => { options.paintFrom = v; applyOptions(); } });
  panel.number(picture, { label: SKY_KNOBS.buildingLight, tip: 'How bright the buildings\' concrete is drawn (100%: as the textures are, which is dark)', value: options.buildingLight, min: 0.1, max: 3, step: 0.05, reset: CLEAR.buildingLight, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.buildingLight = v; applyOptions(); } });
  panel.colour(picture, { label: SKY_KNOBS.buildingTint, tip: 'A colour over the buildings\' concrete (white: none)', value: options.buildingTint, set: (v) => { options.buildingTint = v; applyOptions(); } });
  panel.number(picture, { label: SKY_KNOBS.buildingSat, tip: 'Colour intensity of the plaster and exposed metal. At 0% they appear in greyscale.', value: options.buildingSat, min: 0, max: 1.5, step: 0.05, reset: 0.55, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.buildingSat = v; applyOptions(); } });
  panel.number(picture, { label: SKY_KNOBS.exposureComp, tip: 'Brighter or darker than the meter has it (EV: each step doubles or halves)', value: options.exposureComp, min: -6, max: 6, step: 0.1, reset: 0, format: (v) => `${v.toFixed(1)} EV`, set: (v) => { options.exposureComp = v; applyOptions(); } });
  panel.toggle(picture, { label: SKY_KNOBS.autoExposure, tip: 'Metered off the light where the camera is (the sun\'s and the sky\'s on level ground), adapting over a second or so; dusk is left a little dark, as the eye has it. Off: the fixed exposure below', value: options.autoExposure, set: (v) => { options.autoExposure = v; applyOptions(); } });
  panel.number(picture, { label: SKY_KNOBS.manualExposure, tip: 'The exposure with auto exposure off (8 suits a clear day)', value: options.manualExposure, min: 0.1, max: 1000, step: 0.1, reset: 8, format: (v) => v.toFixed(1), set: (v) => { options.manualExposure = v; applyOptions(); } });
  panel.toggle(picture, { label: SKY_KNOBS.bloomOn, tip: 'The glow round what\'s far brighter than the rest (the sun, mostly). Off by default: it\'s a good share of the frame for a faint glow', value: options.bloomOn, set: (v) => { options.bloomOn = v; applyOptions(); } });
  panel.number(picture, { label: SKY_KNOBS.bloom, tip: 'The glow round what\'s far brighter than the rest (the sun, mostly)', value: options.bloom, min: 0, max: 2, step: 0.01, reset: 0.05, format: (v) => v.toFixed(2), set: (v) => { options.bloom = v; applyOptions(); } });
  panel.number(picture, { label: SKY_KNOBS.punch, tip: 'AgX\'s look: 0 is its deliberately flat base, 100% its Punchy look (more contrast and colour, as it\'s meant to be seen)', value: options.punch, min: 0, max: 1.5, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.punch = v; applyOptions(); } });
  panel.number(panel.paired(picture), { label: SKY_KNOBS.skyFill, tip: 'How strong the sky\'s blue light in the shade is, against takram\'s (100%: its physical sky alone, which leaves shade nearly black)', value: options.skyFill, min: 0.5, max: 5, step: 0.05, reset: CLEAR.skyFill, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.skyFill = v; applyOptions(); } });
  panel.number(panel.paired(picture), { label: SKY_KNOBS.shadowEven, tip: 'How evenly the sky lights different surfaces. At 100% a wall and a roof receive the same fill. At 0% each receives light according to the direction it faces.', value: options.shadowEven, min: 0, max: 1, step: 0.05, reset: CLEAR.shadowEven, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.shadowEven = v; applyOptions(); } });
  panel.number(picture, { label: SKY_KNOBS.ao, tip: 'How dark the corners, the floors under the slabs and the gaps between buildings go, in the sky\'s light (100%); above it, in the sun\'s too. 0: off', value: options.ao, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.ao = v; applyOptions(); } });
  panel.number(picture, { label: SKY_KNOBS.aoRadius, tip: 'How far the occlusion reaches from what casts it (m)', value: options.aoRadius, min: 0.5, max: 20, step: 0.5, reset: 2, format: (v) => `${v.toFixed(1)} m`, set: (v) => { options.aoRadius = v; applyOptions(); } });
  syncWallPanel = wallPanel(panel, options, inspectWalls, applyOptions);
  {
    const edgePanel = panel.singlePalette ? el('div') : panel.section('Edges');
    panel.toggle(edgePanel, { label: SKY_KNOBS.edges, tip: 'Trace open rims and outside corners in coloured pencil. The strokes follow the light and shadow on the building.', value: options.edges, set: (v) => { options.edges = v; applyOptions(); } });
    panel.number(edgePanel, { label: SKY_KNOBS.edgeWidth, tip: 'Width in page pixels up close. The pencil narrows as the building recedes.', value: options.edgeWidth, min: 0.5, max: 8, step: 0.1, reset: CLEAR.edgeWidth, format: (v) => `${v.toFixed(1)} px`, set: (v) => { options.edgeWidth = v; applyOptions(); } });
    panel.percentSlider(edgePanel, {
      label: SKY_KNOBS.edgeOpacity, value: options.edgeOpacity,
      tip: 'At 0% lines disappear. At 50% you get the original pencil texture. At 100% each stroke has a solid centre.',
      set: (v) => { options.edgeOpacity = v; applyOptions(); },
    });
    panel.number(edgePanel, { label: SKY_KNOBS.edgeWobble, tip: 'How far the pencil strays from the corner in metres. At zero the centre stays on the edge while the grain and pressure vary.', value: options.edgeWobble, min: 0, max: 2, step: 0.01, reset: CLEAR.edgeWobble, format: (v) => `${v.toFixed(2)} m`, set: (v) => { options.edgeWobble = v; applyOptions(); } });
    panel.number(edgePanel, { label: SKY_KNOBS.edgeSketch, tip: 'Adds extra pencil passes and breaks between the corners. At 0% the pencil draws one continuous stroke.', value: options.edgeSketch, min: 0, max: 3, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.edgeSketch = v; applyOptions(); } });
    panel.number(edgePanel, { label: SKY_KNOBS.edgeReach, tip: 'Pencil lines fade over the last third of this distance. Quality can shorten this distance to a quarter. Lines stop at the limit of full building detail.', value: options.edgeReach, min: 50, max: 900, step: 10, reset: 300, format: (v) => `${Math.round(v)} m`, set: (v) => { options.edgeReach = v; applyOptions(); } });
  }
  const grade = panel.section('Grade');
  panel.number(grade, { label: SKY_KNOBS.gradeContrast, tip: 'The finished picture\'s contrast', value: options.gradeContrast, min: 0.5, max: 2, step: 0.01, reset: CLEAR.gradeContrast, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeContrast = v; applyOptions(); } });
  panel.number(grade, { label: SKY_KNOBS.gradeSat, tip: 'The finished picture\'s saturation: how rich all its colours are', value: options.gradeSat, min: 0, max: 2.5, step: 0.01, reset: CLEAR.gradeSat, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeSat = v; applyOptions(); } });
  panel.number(grade, { label: SKY_KNOBS.gradeBright, tip: 'The finished picture, lighter or darker', value: options.gradeBright, min: 0.3, max: 2, step: 0.01, reset: CLEAR.gradeBright, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeBright = v; applyOptions(); } });
  panel.colour(grade, { label: SKY_KNOBS.gradeTint, tip: 'A colour washed over the finished picture (its mid-tones; black stays black and white white)', value: options.gradeTint, set: (v) => { options.gradeTint = v; applyOptions(); } });
  panel.number(grade, { label: SKY_KNOBS.gradeTintAmount, tip: 'How strong the tint is', value: options.gradeTintAmount, min: 0, max: 1, step: 0.01, reset: 0, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.gradeTintAmount = v; applyOptions(); } });
  const heavens = panel.section('Shared sky settings');
  const skyView = panel.viewSection('Sky', true);
  const towardSky = panel.only(skyView, 'toward'), awaySky = panel.only(skyView, 'away');
  const flatNote = el('p', { className: 'tip' }, 'Single colour is on. Switch it off in General → Shared sky settings to see the gradients.');
  panel.toggle(heavens, { label: SKY_KNOBS.skySingle, value: options.skySingle,
    tip: 'Fill the sky with one colour. Switching this off restores your gradient edits.',
    set: (v) => { options.skySingle = v; applyOptions(); } });
  const flat = el('div'), gradients = el('div', { className: 'sky-gradients' });
  heavens.append(flat);
  skyView.append(flatNote, gradients);
  const flatColour = panel.colour(flat, {
    label: 'Flat sky colour', value: options.skyFlat ?? options.skyMid,
    tip: 'Fill the sky and horizon. The sun disc keeps its own colour.',
    set: v => { options.skyFlat = v; applyOptions(); },
  });
  if (panel.singlePalette) panel.tip(gradients, 'The atmosphere follows the sun. Pin a colour here to override part of the sky. Reset removes the overrides.');
  panel.tip(gradients, 'Click to add a stop. Drag it or type its angle above the horizon.');
  const showGradients = skyGradientPanel(gradients, options, applyOptions, panel.singlePalette);
  syncSky = ramps => {
    flat.hidden = !options.skySingle;
    flatNote.hidden = !options.skySingle;
    gradients.hidden = options.skySingle;
    flatColour.value = options.skyFlat ?? options.skyMid;
    if (!options.skySingle) showGradients(ramps);
  };
  panel.tip(gradients, 'Follow sun adjusts this colour as the sun rises or sets. Picking a colour pins it.' + (panel.singlePalette ? '' : ' The two skies blend overhead.'));
  panel.slider(panel.paired(heavens), {
    label: SKY_KNOBS.sunSpread, value: options.sunSpread,
    min: 15, max: 80, step: 1, suffix: '°',
    tip: 'How far the sunward colours spread sideways across sky and haze. A smaller angle narrows the bright side.',
    set: v => { options.sunSpread = v; applyOptions(); },
  });
  const base = el('details', { className: 'sky-base' }, el('summary', {}, 'Shared colours for linked stops'));
  if (!panel.singlePalette) heavens.append(base);
  panel.tip(base, panel.singlePalette ? 'These colours shape the sky from the horizon to overhead.' : 'These colours shape linked stops in both directions. Use the Towards and Away tabs to edit one side.');
  const skyPicker = (into: HTMLElement, key: keyof SkyPalette, tip: string) => panel.colour(into, {
    label: SKY_KNOBS[key], value: options[key], tip, set: (v) => { options[key] = v; applyOptions(); },
  });
  skyPicker(base, 'skyHorizon', 'Base colour at eye level.');
  skyPicker(base, 'skyMid', 'Middle band between the horizon and overhead. Also supplies twilight fill on surfaces.');
  skyPicker(base, 'skyZenith', 'Colour directly above you.');
  panel.slider(base, {
    label: SKY_KNOBS.horizonScale, value: options.horizonScale,
    min: 40, max: 180, step: 1, scale: 100, suffix: '%',
    tip: 'How far the horizon tints reach above and below the horizon. Edited stop positions stay fixed.',
    set: v => { options.horizonScale = v; applyOptions(); },
  });
  panel.percentSlider(panel.paired(base), {
    label: SKY_KNOBS.directionalSky, value: options.directionalSky,
    tip: 'Brighten linked colours toward the sun and deepen them facing away. At zero the two horizon tints remain.',
    set: v => { options.directionalSky = v; applyOptions(); },
  });
  const disc = panel.viewSection('Sun disc and glare');
  if (!panel.singlePalette) disc.parentElement!.classList.add('toward-only');
  if (panel.singlePalette) {
    skyPicker(disc, 'skySun', 'Tint of the optional camera glare. The atmosphere determines the colour of the sun.');
  } else skyPicker(disc, 'skySun', 'Colour of the visible disc and camera glare. Sunlight colour under Lighting controls the light on surfaces.');
  if (!panel.singlePalette) skyPicker(towardSky, 'skyGlow', 'Tint of the halo, linked sky colours toward the sun, distance haze and cloud-top mist.');
  skyPicker(awaySky, 'skyAnti', 'Tint opposite the sun. Also colours the mist and reflected light on shaded clouds and walls.');
  panel.tip(awaySky, 'This tint colours linked sky stops, haze and reflected light on shaded clouds and walls.');
  if (!panel.singlePalette) panel.tip(towardSky, 'This tint colours linked sky stops, haze and the halo around the sun.');
  panel.slider(disc, {
    label: SKY_KNOBS.sunSize, value: options.sunSize, min: 0, max: 500, step: 5, scale: 100, suffix: '%',
    tip: panel.singlePalette ? 'At 100% the sun spans about 0.53°. At 0% the disc disappears while the world stays lit.'
      : 'Diameter of the sun. At 100% it spans 1.7°. At 0% it disappears while the world stays lit.',
    set: (v) => { options.sunSize = v; applyOptions(); },
  });
  panel.slider(panel.paired(disc), {
    label: SKY_KNOBS.sunGlow, value: options.sunGlow, min: 0, max: 300, step: 1, scale: 100, suffix: '%',
    tip: 'Strength of the soft halo around the sun. Set to 0% for the disc alone. Bloom and Sun glare are separate.',
    set: (v) => { options.sunGlow = v; applyOptions(); },
  });
  {
    const shadowSky = panel.paired(heavens);
    shadowSky.append(el('h3', { className: 'sky-subhead' }, 'Sky colour on surfaces'));
    panel.percentSlider(shadowSky, {
      label: SKY_KNOBS.localShadowOpacity, value: options.localShadowOpacity,
      tip: 'How strongly nearby shadows darken the surface’s own colour.',
      set: (v) => { options.localShadowOpacity = v; applyOptions(); },
    });
    panel.toggle(shadowSky, {
      label: SKY_KNOBS.matchShadowsToSky, value: options.matchShadowsToSky,
      tip: 'Fade from local shadows to sky shadows with distance. Turn off for local shadows everywhere and no added sky colour in the light.',
      set: (v) => { options.matchShadowsToSky = v; applyOptions(); },
    });
    skyBlendControls.push(
      panel.slider(shadowSky, {
        label: SKY_KNOBS.localShadowFade, value: options.localShadowFade, min: 100, max: 20000, step: 20, suffix: ' m',
        tip: 'Shadows reach the full sky colour here. Set Shadow fade start in Light and shade to control where the transition begins.',
        set: (v) => { options.localShadowFade = v; applyOptions(); },
      }),
      panel.percentSlider(shadowSky, {
        label: SKY_KNOBS.skyShadowDarkenFactor, value: options.skyShadowDarkenFactor,
        tip: 'Darken the sky colour mixed into shadows. At 0% it keeps its brightness. Sunlit surfaces and the sky stay unchanged.',
        set: (v) => { options.skyShadowDarkenFactor = v; applyOptions(); },
      }),
      panel.percentSlider(shadowSky, {
        label: SKY_KNOBS.lightSkyBlend, value: options.lightSkyBlend,
        tip: 'How much sky colour reaches bright, sunlit surfaces. At 0% highlights keep their usual colour.',
        set: (v) => { options.lightSkyBlend = v; applyOptions(); },
      }),
      panel.toggle(shadowSky, {
        label: SKY_KNOBS.shadowByHeight, value: options.shadowByHeight,
        tip: 'Use the horizon colour near the clouds and deeper sky colour higher up. Turn off to match the sky directly behind each surface.',
        set: (v) => { options.shadowByHeight = v; applyOptions(); },
      }),
    );
  }
  disc.append(el('h3', { className: 'sky-subhead' }, 'Camera glare'));
  panel.toggle(disc, { label: SKY_KNOBS.glare, tip: 'soar\'s own glare overlay looking toward the sun (a bloom, a wash-out and lens ghosts)', value: options.glare, set: (v) => { options.glare = v; applyOptions(); } });
  panel.number(disc, { label: SKY_KNOBS.glareBloom, tip: 'Looking toward the sun: how strong the bloom round it over the picture is', value: options.glareBloom, min: 0, max: 3, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.glareBloom = v; applyOptions(); } });
  panel.number(disc, { label: SKY_KNOBS.glareWash, tip: 'Looking straight into the sun: how much the whole picture is washed out', value: options.glareWash, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.glareWash = v; applyOptions(); } });
  panel.number(disc, { label: SKY_KNOBS.glareGhosts, tip: 'How strong the faint rings strung across the picture from the sun are', value: options.glareGhosts, min: 0, max: 4, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.glareGhosts = v; applyOptions(); } });
  const syncShadows = lightPanel(panel, options, applyOptions);
  syncLightPanel = () => { syncEnvironment?.(); syncShadows(); };
  const showHaze = hazePanel(panel, options, applyOptions);
  syncCloudGradient = cloudLightPanel(panel, options, applyOptions);
  buildingLightPanel(panel, options, applyOptions);
  const clouds = panel.section('Clouds');
  panel.percentSlider(clouds, {
    label: SKY_KNOBS.cloudRoundness, value: options.cloudRoundness,
    tip: 'Round the cloud outline. At 0% keep the original corners, at 50% round the tips and at 100% soften the larger bumps too.',
    set: (v) => { options.cloudRoundness = v; applyOptions(); },
  });
  panel.slider(clouds, {
    label: SKY_KNOBS.cloudTextureStrength, value: options.cloudTextureStrength,
    min: 0, max: 200, step: 1, scale: 100, suffix: '%',
    tip: 'Control cloud brushwork. Choose 0% for smooth shapes, 100% for the preset or up to 200% for bolder edges.',
    set: (v) => { options.cloudTextureStrength = v; applyOptions(); },
  });
  panel.slider(clouds, {
    label: SKY_KNOBS.cloudTextureSize, value: options.cloudTextureSize,
    min: 25, max: 400, step: 1, scale: 100, suffix: '%',
    tip: 'Make cloud brush marks finer or larger. At 100% they use the preset size.',
    set: (v) => { options.cloudTextureSize = v; applyOptions(); },
  });
  panel.toggle(clouds, {
    label: SKY_KNOBS.cloudColourStrokes, value: options.cloudColourStrokes,
    tip: 'Follow changes of colour across a puff with long bristles. Contour strokes follow the shape separately.',
    set: v => { options.cloudColourStrokes = v; applyOptions(); },
  });
  colourStrokeOpacity = panel.percentSlider(clouds, {
    label: SKY_KNOBS.cloudColourOpacity, value: options.cloudColourOpacity,
    tip: 'Blend the colour strokes into the painted cloud. At 40% most of the underlying dabs show through.',
    set: v => { options.cloudColourOpacity = v; applyOptions(); },
  });
  panel.toggle(clouds, {
    label: SKY_KNOBS.cloudWatercolour, value: options.cloudWatercolour,
    tip: 'Use Edge wash for strokes along cloud silhouettes and overlaps. Use Fold wash for the paint between light and shade.',
    set: (v) => { options.cloudWatercolour = v; applyOptions(); },
  });
  for (const [key, tip] of [
    ['cloudEdgeWash', 'Set the strength of strokes along silhouettes and overlapping cloud shapes.'],
    ['cloudBleed', 'Set the maximum thickness of the contour strokes and the reach of the fold wash.'],
    ['cloudBleedJitter', 'Vary the width of the whole wash from a thin trace to the full bleed width. At 0% the width stays constant.'],
    ['cloudFoldWash', 'Blend light, half-tone and shade with short brush dabs. Raise this for more texture along colour transitions.'],
    ['cloudEdgeTextureSize', 'Make the individual dapples smaller or larger. Bleed width sets how far the wash spreads.'],
    ['cloudEdgeSizeJitter', 'Vary the size of the dapples along the same edge.'],
    ['cloudEdgeBlur', 'Soften the rims of the individual pools of pigment.'],
    ['cloudEdgeBlurJitter', 'Vary how sharp the dapples are along the same edge.'],
    ['cloudWashVariation', 'Leave parts of the outline clean and alternate soft washes with distinct dapples. At 0% the edge stays equally wet.'],
  ] as const) {
    const size = key === 'cloudEdgeTextureSize';
    watercolourControls.push(panel.slider(clouds, {
      label: SKY_KNOBS[key], value: options[key], tip, step: 1, scale: 100, suffix: '%',
      min: size ? 25 : 0, max: size ? 400 : 100,
      set: (v) => { options[key] = v; applyOptions(); },
    }));
  }
  panel.toggle(clouds, {
    label: SKY_KNOBS.cloudSpecularOn, value: options.cloudSpecularOn,
    tip: 'Add a soft sheen that moves over sunlit folds as you fly. It follows the 100% cloud colour and fades at sunset.',
    set: (v) => { options.cloudSpecularOn = v; applyOptions(); },
  });
  cloudSpecularSlider = panel.percentSlider(clouds, {
    label: SKY_KNOBS.cloudSpecular, value: options.cloudSpecular,
    tip: 'How much light the clouds catch. Turning off Cloud specular keeps this setting.',
    set: (v) => { options.cloudSpecular = v; applyOptions(); },
  });
  panel.percentSlider(clouds, {
    label: SKY_KNOBS.cloudDryLight, value: options.cloudDryLight,
    tip: 'Catch the edges between cloud colours with a dry brush in sunlight.',
    set: (v) => { options.cloudDryLight = v; applyOptions(); },
  });
  // (takram's volumetric clouds, shaped by soar's own: the caps over the updrafts, the heaps, the sea below.)
  panel.number(clouds, { label: SKY_KNOBS.cloudStrokes, tip: 'Width of the bristle marks at 100% texture size. Zero turns them off.', value: options.cloudStrokes, min: 0, max: 24, step: 0.5, reset: CLEAR.cloudStrokes, format: (v) => (v < 0.5 ? 'off' : `${v.toFixed(1)} px`), parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v : (/off/i.test(t) ? 0 : undefined); }, set: (v) => { options.cloudStrokes = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudStrokeSoft, tip: 'How far the strokes\' edges melt into what\'s under them, as wet paint does. 0: each stroke cut out crisply', value: options.cloudStrokeSoft, min: 0, max: 2, step: 0.05, reset: 0.6, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudStrokeSoft = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudBands, tip: 'The clouds\' shadow in this many flat tones, stepped from its deepest to its lightest as a cel painter would, the steps broken up by the strokes. 0: smooth', value: options.cloudBands, min: 0, max: 6, step: 1, reset: 0, format: (v) => (v < 0.5 ? 'smooth' : `${Math.round(v)}`), parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v : (/smooth/i.test(t) ? 0 : undefined); }, set: (v) => { options.cloudBands = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudEdgeSoft, tip: 'How soft each cloud\'s edge is: its rim fading out more gradually, and its outline blurred, about 10 pixels across at 100% (0: as crisp as the balls\' antialiasing makes it, which is a few hard steps)', value: options.cloudEdgeSoft, min: 0, max: 3, step: 0.05, reset: 0.6, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudEdgeSoft = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudBlend, tip: 'Where puffs overlap or cut into each other: lit as one smooth surface (the puffs’ blended field) rather than each its own ball, so the seams between them melt away. 0: every ball shaded on its own', value: options.cloudBlend, min: 0, max: 1, step: 0.05, reset: 0.85, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBlend = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudBillows, tip: 'Curl the boundary between light and shade on nearby clouds. Broad patches of colour stay smooth.', value: options.cloudBillows, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBillows = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudLitNoise, tip: 'Break up the transitions from half-tone to light. Solid patches stay smooth.', value: options.cloudLitNoise, min: 0, max: 1, step: 0.05, reset: CLEAR.cloudLitNoise, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudLitNoise = v; applyOptions(); } });
  panel.toggle(clouds, { label: SKY_KNOBS.cloudLine, tip: 'Select Use style for Cloud outlines in Quality. A pencil line drawn along each cloud\'s silhouette, where a heap meets the sky or what\'s behind it, and along a nearer heap\'s edge over a farther: in the nearest cloud\'s own colour (darker, by Silhouette line darkness), its width wandering as a hand\'s does, broken by the paper\'s grain', value: options.cloudLine, set: (v) => { options.cloudLine = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudOutlineWidth, tip: 'How thick the pencil line along the clouds\' silhouette is (page pixels)', value: options.cloudOutlineWidth, min: 0.5, max: 8, step: 0.1, reset: 2, format: (v) => `${v.toFixed(1)} px`, set: (v) => { options.cloudOutlineWidth = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudOutlineByDist, tip: 'How much thinner the outline is on a cloud further off, and thicker on a near one (0: the same width everywhere; at 1,500 m it\'s the width set)', value: options.cloudOutlineByDist, min: 0, max: 1, step: 0.05, reset: 0.7, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudOutlineByDist = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudLineDark, tip: 'How much darker than the cloud its silhouette line is (0: the cloud\'s own colour)', value: options.cloudLineDark, min: 0, max: 1, step: 0.05, reset: 0, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudLineDark = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudOutlineGrain, tip: 'How much the paper\'s grain breaks the silhouette line (sploot\'s charcoal grain; 0: an even line)', value: options.cloudOutlineGrain, min: 0, max: 1, step: 0.05, reset: 0.5, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudOutlineGrain = v; applyOptions(); } });
  panel.toggle(clouds, { label: SKY_KNOBS.cloudBrush, tip: 'Pull neighbouring cloud colours across their boundary with a charcoal brush.', value: options.cloudBrush, set: (v) => { options.cloudBrush = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudBrushAmount, tip: 'How far the brush pulls colour across a transition. Even at full width the strokes stay near the boundary.', value: options.cloudBrushAmount, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBrushAmount = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudBrushSoft, tip: 'Blend the edges of the light and half-tone. Lower values give a crisper transition.', value: options.cloudBrushSoft, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBrushSoft = v; applyOptions(); } });
  panel.toggle(clouds, { label: SKY_KNOBS.cloudAO, tip: 'Ghibli style: ambient occlusion between the clouds, darker where other cloud crowds close round, in the crevices between billows and under overhanging heaps', value: options.cloudAO, set: (v) => { options.cloudAO = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudAOAmount, tip: 'How dark the occlusion between the clouds goes (100%: as tuned)', value: options.cloudAOAmount, min: 0, max: 2, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudAOAmount = v; applyOptions(); } });
  panel.toggle(clouds, { label: SKY_KNOBS.cloudBounce, tip: 'Lift shaded folds with sky colour and catch reflected light on the lower curves of the clouds.', value: options.cloudBounce, set: (v) => { options.cloudBounce = v; applyOptions(); } });
  panel.number(clouds, { label: SKY_KNOBS.cloudBounceAmount, tip: 'Strength of the sky fill and reflected light on the shaded side of each cloud.', value: options.cloudBounceAmount, min: 0, max: 2, step: 0.05, reset: CLEAR.cloudBounceAmount, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudBounceAmount = v; applyOptions(); } });
  panel.percentSlider(clouds, {
    label: SKY_KNOBS.cloudBounceTexture, value: options.cloudBounceTexture,
    tip: 'At 0% reflected light follows the cloud’s shape smoothly. Raise it to pick up the brush marks between cloud colours.',
    set: (v) => { options.cloudBounceTexture = v; applyOptions(); },
  });
  panel.number(clouds, { label: SKY_KNOBS.cloudDensity, tip: 'How thick the clouds are: denser, more solid and darker in their shade', value: options.cloudDensity, min: 0.2, max: 3, step: 0.05, reset: 1, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.cloudDensity = v; applyOptions(); } });
  const light = panel.section('Lighting');
  const deg = (v: number) => `${Math.round(v)}°`;
  panel.number(light, { label: SKY_KNOBS.sunHeight, tip: panel.singlePalette ? 'The sky, direct light and shadows follow the sun down to the horizon.' : 'Low sun reaches beneath clouds. High banks catch the last light after sunset. Building and character shadows lengthen down to 16°.', value: options.sunHeight, min: -8, max: 90, step: 1, reset: CLEAR.sunHeight, format: deg, set: (v) => {
    setSunHeight(options, v);
    for (const k of SKY_COLOURS) panel.show(SKY_KNOBS[k], options[k]);
    applyOptions();
  } });
  panel.number(light, { label: SKY_KNOBS.sunTurn, tip: 'Which way the sun is, round the horizon (degrees)', value: options.sunTurn, min: 0, max: 360, step: 1, reset: CLEAR.sunTurn, format: deg, set: (v) => { options.sunTurn = v; applyOptions(); } });
  function lightColour(colour: 'sunlightColour' | 'ambientBounceColour', mix: 'sunlightMix' | 'ambientBounceMix', tip: string) {
    const target = panel.paired(light);
    panel.colour(target, {
      label: SKY_KNOBS[colour], value: options[colour], tip,
      set: v => {
        options[colour] = v;
        if (options[mix] === 0) {
          options[mix] = 0.5;
          panel.show(SKY_KNOBS[mix], options[mix]);
        }
        applyOptions();
      },
    });
    panel.percentSlider(target, {
      label: SKY_KNOBS[mix], value: options[mix],
      tip: 'Blend from the natural light at this hour to the chosen colour, keeping the light level.',
      set: v => { options[mix] = v; applyOptions(); },
    });
  }
  lightColour('sunlightColour', 'sunlightMix', 'Colour of sunlight on buildings, characters and haze. The painted sky and cloud palette stay fixed.');
  lightColour('ambientBounceColour', 'ambientBounceMix', 'Colour of indirect light in local shade and mist. Even shadows controls the difference between sky light and light from below.');
  panel.toggle(light, { label: SKY_KNOBS.shadows, tip: 'Shadows cast by buildings, clouds and characters', value: options.shadows, set: (v) => { options.shadows = v; applyOptions(); } });
  const percent = {
    min: 0, max: 1, step: 0.01, format: (v: number) => `${Math.round(v * 100)}%`,
    parse: (t: string) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; },
  };
  panel.number(light, { ...percent, label: SKY_KNOBS.shadowStrength, tip: 'How dark the shadows cast by buildings, clouds and characters are. At 0% only the shading of the forms remains.',
    value: options.shadowStrength, reset: CLEAR.shadowStrength, set: (v) => { options.shadowStrength = v; applyOptions(); } });
  panel.number(light, { ...percent, label: SKY_KNOBS.lightSoftness, tip: 'Higher values spread more skylight onto shaded faces and soften the transition from sun to shade across clouds.',
    value: options.lightSoftness, reset: CLEAR.lightSoftness, set: (v) => { options.lightSoftness = v; applyOptions(); } });
  const audio = panel.section('Sound');
  panel.toggle(audio, { label: 'Sound', tip: 'Press M to mute or unmute all sound.', value: options.sound, set: (v) => { options.sound = v; applyOptions(); } });
  panel.choice(audio, {
    label: 'Ambient sound', value: options.ambientSound, choices: [...AMBIENT_SOUNDS], none: false,
    tip: 'Auto blends wind and rain with Rainfall. Pick a fixed background or turn it off. Flight sounds and effects stay on.',
    set: v => { if (validAmbientSound(v)) { options.ambientSound = v; applyOptions(); } },
  });
  panel.number(audio, { label: 'Volume', tip: 'How loud everything is', value: options.volume, min: 0, max: 1, step: 0.05, reset: 0.8, format: (v) => `${Math.round(v * 100)}%`, parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; }, set: (v) => { options.volume = v; applyOptions(); } });

  const personalLabels: Record<Exclude<keyof typeof PERSONAL, 'quality' | 'nearCloudRange'>, string> = {
    ...pitchLabels, ...buildingLabels,
    help: 'Instructions', hud: 'HUD', fps: 'Frame rate', anim: 'Animation state', where: 'Position readout',
    steerWithCamera: 'Steer with camera', fov: 'Field of view', shake: 'Screen shake', sick: 'Motion sickness mode',
    adaptiveSharpness: 'Adaptive resolution', sound: 'Sound', ambientSound: 'Ambient sound', volume: 'Volume',
  };
  const refreshSettings = () => {
    for (const key of Object.keys(personalLabels) as (keyof typeof personalLabels)[]) panel.show(personalLabels[key], options[key]);
    if (flightLook.steering !== options.steerWithCamera) {
      flightLook.steering = options.steerWithCamera;
      flightLook.reset();
    }
    hudClock = 1;
    refreshLook();
    resize();
  };
  syncPlayerSettings = playerSettings(settings, canvas, options, refreshSettings, { get: () => debug, set: setDebug });
  // Sharpness can come from a higher-density screen. applyOptions caps it for this device.
  sharing = sharePanel(panel, options, (key, value) =>
    key === 'sharp' ? value >= 0.25 && value <= 2 : panel.inRange(SKY_KNOBS[key], value),
    refreshSettings, viewLink, copyLink, banner);
  applyOptions();
  resize();
}
canvas.addEventListener('webglcontextrestored', () => { warmProps = true; prepareActors(); });

canvas.addEventListener('pointerdown', (e) => {
  usePadHints(false);
  if (touch && e.pointerType !== 'mouse') return;
  if (paused || document.pointerLockElement === canvas) return;
  // Capture first for drag fallback. A pending pointer lock blocks setPointerCapture.
  pointerHeld = true;
  canvas.setPointerCapture(e.pointerId);
  if (inFullscreen()) syncPointerLock();
  else if (!layout && e.pointerType === 'mouse' && e.button === 0) mouseMode(true);
});
// Pointer events only report the first button down and the last one up.
// Mouse events also report each left click while the right button is held.
canvas.addEventListener('contextmenu', e => e.preventDefault());
function raiseBow() {
  if (!canAim(flyer)) return;
  const [x, y, z] = cameraLook();
  cam.yaw = Math.atan2(x, z);
  cam.pitch = Math.asin(THREE.MathUtils.clamp(-y, -1, 1));
  flightLook.reset();
  eased.hers = false;
  eased.settle = 0;
  bow.aiming = true;
  syncPointerLock();
}
function shoot() {
  if (bow.fire(flyer, camera.position, orbitDirection().toArray())) sound.play('bow');
}
canvas.addEventListener('mousedown', e => {
  if (paused || !canAim(flyer)) return;
  if (e.button === 2) {
    e.preventDefault();
    raiseBow();
  } else if (e.button === 0 && bow.aiming) {
    // Include mouse motion since the last rendered frame.
    shoot();
  }
});
window.addEventListener('mouseup', e => {
  if (e.button === 2) bow.aiming = false;
});
function endDrag() { pointerHeld = false; bow.aiming = false; }
function endMouseDrag(e: PointerEvent) {
  if (!touch || e.pointerType === 'mouse') endDrag();
}
canvas.addEventListener('pointerup', endMouseDrag);
canvas.addEventListener('pointercancel', endMouseDrag);
canvas.addEventListener('lostpointercapture', e => {
  if (touch && e.pointerType !== 'mouse') return;
  // Entering pointer lock also releases ordinary drag capture.
  if (bow.aiming && document.pointerLockElement === canvas) return;
  // Chromium can release capture after a left click with RMB still down.
  if (bow.aiming && (e.buttons & 2)) {
    if (!document.pointerLockElement) canvas.setPointerCapture(e.pointerId);
  } else endDrag();
});

function wantsPointerLock() {
  return !layout && !paused && (cam.free || enteringFullscreen || inFullscreen() || bow.aiming);
}
function syncPointerLock() {
  const wanted = wantsPointerLock();
  if (wanted === (document.pointerLockElement === canvas)) return;
  if (!wanted) { document.exitPointerLock(); return; }
  try { canvas.requestPointerLock()?.catch(lockFailed); } catch { lockFailed(); }
}
function lockFailed() {
  // Leave ordinary dragging available when the browser denies capture.
  if (document.pointerLockElement !== canvas) setMouseLook(false);
}
document.addEventListener('pointerlockerror', lockFailed);
function fullscreenChanged() {
  enteringFullscreen = false;
  endDrag();
  if (!inFullscreen()) syncPointerLock();
  updatePauseHint();
  if (layout) syncPause();
  hudClock = 1;
}
document.addEventListener('fullscreenchange', fullscreenChanged);
document.addEventListener('webkitfullscreenchange', fullscreenChanged);
function mouseMode(on: boolean) {
  setMouseLook(on);
  syncPointerLock();
}
function setMouseLook(on: boolean) {
  if (on === cam.free) return;
  cam.free = on;
  hudClock = 1;
  mouseLook.checked = on;
}
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement !== canvas) {
    // Escape or focus loss can release the lock before the window blurs.
    endDrag();
    setMouseLook(false);
  } else if (!wantsPointerLock()) {
    // A pending request can finish after the player has paused.
    document.exitPointerLock();
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (paused || (touch && e.pointerType !== 'mouse')) return;
  if (!cam.dragging && !bow.aiming) return;
  usePadHints(false);
  lookAround(e.movementX * 0.005, e.movementY * 0.005);
});
canvas.addEventListener('wheel', (e) => { usePadHints(false); zoomBy(e.deltaY * 0.001); e.preventDefault(); }, { passive: false });
function lookAround(dx: number, dy: number) {
  if (bow.aiming) { cam.yaw -= dx * 0.45; cam.pitch = THREE.MathUtils.clamp(cam.pitch + dy * 0.45, -1.5, 1.55); }
  else if (flyer.mode === 'flying') flightLook.move(dx, dy);
  else {
    cam.yaw -= dx;
    cam.pitch += dy;
    if (flyer.mode === 'mounted' && dy) eased.settle = 0;
  }
}
function zoomBy(delta: number) {
  cam.zoom = Math.min(4, Math.max(0.4, cam.zoom * Math.exp(delta)));
}
function orbitDirection() {
  const { yaw, pitch } = cam;
  return new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
}

const controls = (held: ReturnType<typeof heldControls>): Controls => ({
  ...held,
  summon: summonPressed, jump: jumpPressed,
  aimingBow: bow.aiming,
  inView: walrusInView,
  melee: meleePressed,
  cameraYaw: cam.yaw,
  // (Noclip: up and down, and along the way the camera really looks.)
  look: flyer.noclip ? cameraLook() : undefined,
  // (Following her path, the keys steer by the picture: its right and its up.)
  steer: flyer.mode === 'flying' && cam.mode === 'path' && eased.hers ? steerAxes() : undefined,
});

// --- The chase camera ---
/** Flying: how fast (1/s) the camera turns to stay behind her, and how far above her line it sits (radians). */
const CAMERA_TURNS = 6, CAMERA_ABOVE = 0.2;
/** … and, following her path, how fast (1/s) it levels to the horizon when she's flying level. */
const CAMERA_LEVELS = 2.5;
/** How long (s) after she takes off the flight camera takes to come up to its full turning rate. */
const CAMERA_SETTLES = 1.2;
const chase = new ChaseCamera();
let lookoutLift = 0;
const eased = { q: new THREE.Quaternion(), hers: false, since: 0, settle: 0, roll: 0, kick: 0, kickSide: 0, follow: 20, init: false, window: 0 };
function placeCamera(dt: number) {
  const flying = flyer.mode === 'flying' && !bow.aiming;
  const shoulder = bow.weight;
  // Coming round from a tumble, it follows her gently at first and catches up
  // as she does: no swinging round to her new heading, or jumping to where
  // she's been set down, the instant she wakes.
  const coming = flying ? flyer.recover : flyer.mode === 'ground' && flyer.landing === 'getup' && flyer.busy ? 1 - flyer.modeTime / LANDING_TIME.getup : 0;
  const gentle = 1 - 0.92 * coming * coming * (3 - 2 * coming);
  const k = (rate: number) => 1 - Math.exp(-rate * gentle * dt);
  const at = flyer.renderPos ?? flyer.pos;
  // The usual high chase angle puts the camera's pivot in the lintel.
  // Bring the pivot and eye down through the opening with her, then ease
  // back to the ordinary view once she is inside.
  eased.window = Math.max(1 - THREE.MathUtils.smoothstep(flyer.windowIn, 0.15, 0.55), eased.window * Math.exp(-8 * dt));
  // (What changes between on foot and flying is eased across, not switched: where it looks on her, and how closely it follows.)
  const mounted = flyer.mode === 'mounted';
  chase.frame(flyer, flying, cam.zoom, gentle * dt);
  // Give the skyline more of the frame while standing at the lookout.
  // Ease into the normal chase on departure and leave aiming untouched.
  const [sx, sy, sz] = world.spawn.pos;
  const atLookout = ruins === true && !gallery && flyer.mode === 'ground' && !flyer.noclip
    && Math.hypot(at[0] - sx, at[1] - flyer.hip - sy, at[2] - sz) < 1.6;
  const lift = atLookout ? 0.55 * Math.min(cam.zoom, 1) * (1 - flyer.crouch) : 0;
  lookoutLift += (lift - lookoutLift) * (eased.init ? k(4) : 1);
  eased.follow += ((flying ? 12 : 20) - eased.follow) * k(3);
  // Frame the kick without changing the steering frame or the comfort camera.
  const kick = flyer.flyby ? THREE.MathUtils.smoothstep(flyer.flyby.t, -0.5, -0.14)
    * (1 - THREE.MathUtils.smoothstep(flyer.flyby.t, 0.06, 0.33)) : 0;
  if (flying && cam.mode === 'path') {
    eased.kick += (kick - eased.kick) * k(10);
    eased.kickSide += (kick * (flyer.flyby?.side ?? 0) - eased.kickSide) * k(10);
  } else eased.kick = eased.kickSide = 0;
  let target: THREE.Vector3, look: THREE.Vector3;
  if (flying) {
    // With camera steering, centre the resting view on her actual glide.
    // Free look and the nose-mounted view keep their usual downward tilt.
    const above = flightLook.steering && cam.mode === 'path' ? 0 : CAMERA_ABOVE;
    // Flying, the camera has a frame of its own (a turn in space, not a compass heading and a pitch about the
    // upright), so there's no pole for it to flip at when she points straight up or goes over the top.
    // (Picked up from wherever it's looking as she takes off.)
    // (Exactly: its frame is set so that, with the tilt it's about to have put on it, the view is the one it has now.
    // And it starts turning from rest, coming up to its full rate over a second: no lurch as she takes off.)
    if (!eased.hers) {
      flightLook.reset();
      eased.q.copy(camera.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), above));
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
      // Keep the view on her flight path through the sideways push.
      const v = new THREE.Vector3(...flyer.vel);
      // (The way she's going; slow, where that's hardly a direction, the way she's pointing, one easing into the other.)
      const speed = v.length(), sure = flyer.flyby && flyer.executing ? 0 : Math.max(0, Math.min(1, (speed - 3) / 9));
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
    flightLook.follow(eased.q, dt, cam.dragging);
    // Free look orbits her. When steering, leave the arm behind her and pan
    // the view from the eye once its position has been resolved.
    const q = eased.q.clone();
    if (!flightLook.steering) q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -flightLook.right));
    const pitch = above + (flightLook.steering ? 0 : flightLook.down) + 0.18 * eased.kick;
    q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -pitch));
    look = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    camera.up.set(0, 1, 0).applyQuaternion(q);
    target = new THREE.Vector3(at[0], at[1], at[2]).addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(eased.q), chase.lift - 0.4 * eased.kick - 0.52 * eased.window);
    if (eased.kickSide) target.addScaledVector(new THREE.Vector3(-1, 0, 0).applyQuaternion(eased.q), 0.4 * eased.kickSide);
    // (A little of her bank in the picture, on top: not part of the frame she's flown by.)
    eased.roll += ((cam.mode === 'path' ? flyer.bank * 0.3 : 0) - eased.roll) * k(3);
  } else {
    if (eased.hers) {
      // Keep the view direction as she leaves the wingsuit for the upright orbit camera.
      const now = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      cam.yaw = Math.atan2(now.x, now.z); cam.pitch = Math.asin(Math.max(-1, Math.min(1, -now.y)));
      if (mounted) cam.yaw = chase.rideHeading(camera.quaternion, cam.yaw);
      flightLook.reset(); eased.settle = 2;
    }
    if (!bow.aiming) cam.pitch = THREE.MathUtils.clamp(cam.pitch, -1.2, 1.4);
    // (For a couple of seconds after a flight it comes back to looking a little down on her, from however the flight left it.)
    eased.settle = Math.max(0, eased.settle - dt);
    if (eased.settle > 0 && (mounted || !cam.dragging)) {
      // Start the pull out of a dive gently. Pointer lock alone is
      // idle, while actual pitch input cancels the move in lookAround.
      const rate = mounted ? 3 * THREE.MathUtils.smoothstep(2 - eased.settle, 0, 0.36) : 3;
      cam.pitch += (0.25 - cam.pitch) * k(rate);
    }
    look = orbitDirection();
    target = new THREE.Vector3(at[0], at[1] + fey.stepOffset + chase.lift, at[2]);
  }
  target.y += lookoutLift * (1 - shoulder);
  // Slide the pivot over her shoulder before probing behind it. If a wall
  // pushes the eye in close, the bow stays clear of the reticle.
  if (shoulder) {
    // Show the tucked knee and the trailing foot as she rolls into aim.
    target.y += shoulder * (mounted ? 0.82 : -0.39 * bow.airborne);
    const side = mounted ? 1.1 : 0.81 + 0.1 * bow.airborne;
    const offset = new THREE.Vector3().crossVectors(look, camera.up).normalize().multiplyScalar(side * shoulder);
    const wall = world.solid?.sweep(target.toArray(), target.clone().add(offset).toArray(), 0.3);
    target.addScaledVector(offset, wall?.fraction ?? 1);
  }
  const distance = THREE.MathUtils.lerp(chase.distance * (1 - 0.25 * eased.kick), mounted ? 3.5 : 2.48 + 0.78 * bow.airborne, shoulder);
  const want = target.clone().addScaledVector(look, -distance);
  want.y = THREE.MathUtils.lerp(want.y, target.y + 0.1, eased.window);
  if (!eased.init) { chase.reset(want); eased.init = true; }
  // Close behind, tracked tightly; the follow lags only a little at speed.
  // (In the air it keeps up with her all the same: only where it looks from eases. On the ground she isn't going anywhere.)
  // (Noclip, it's fixed to her: at those speeds any lag is her left behind or run into.)
  const chaseRate = flying ? 1 - Math.exp(-eased.follow * dt) : k(eased.follow);
  const follow = THREE.MathUtils.lerp(chaseRate, 1, shoulder);
  if (flyer.noclip) {
    camera.position.copy(want);
    chase.reset(want);
  } else {
    target = chase.follow(world, target, want, camera.position, follow, dt,
      flyer.mode === 'ground' ? at[1] - flyer.hip : undefined, flyer);
  }
  if (bow.aiming) {
    camera.up.set(0, 1, 0);
    camera.quaternion.setFromEuler(new THREE.Euler(-cam.pitch, cam.yaw + Math.PI, 0, 'YXZ'));
    eased.roll = 0;
  } else if (flying) {
    camera.lookAt(target);
    camera.rotateZ(-eased.roll);
    flightLook.aim(camera, dt);
  } else if (mounted && chase.boardView(camera, target, eased.hers, dt)) {
    camera.up.set(0, 1, 0);
    eased.hers = false;
    eased.roll = 0;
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
  const wide = flyer.mode === 'flying' ? options.fov + Math.min(22, flyer.airspeed * 0.25) : options.fov;
  const fov = THREE.MathUtils.lerp(wide, options.fov * 0.72, shoulder);
  camera.fov += (fov - camera.fov) * k(bow.aiming ? 14 : shoulder ? 7 : 2);
  camera.updateProjectionMatrix();
}

// --- HUD ---
const $ = (id: string) => document.getElementById(id)!;
const hurtEl = $('hurt');
let hurtFlash = 0;
const help = $('help');
const reticle = $('reticle');
let hitFlash = 0;
function arrowImpact({ at, dir, robot, mech }: ArrowImpact) {
  effects.hit(at, dir, robot || (mech && !mech.deflected) ? 1 : 0.35);
  if (mech) {
    if (!mech.deflected) hitFlash = 0.18;
  } else if (robot) {
    hitFlash = 0.18;
    sound.play('hit', 0.85, { rate: 1.28 });
    if (robot.lastHit === 'headshot') {
      banner('Headshot', 0.7);
      sound.play('slam', 0.55);
    }
  } else {
    const distance = camera.position.distanceTo(new THREE.Vector3(...at));
    sound.play('concrete', 0.5 * Math.min(1, 12 / distance));
  }
}

function updateReticle(seconds: number) {
  // Release a temporary lock on mouse-up, exhaustion, or cancellation.
  if (document.pointerLockElement === canvas && !wantsPointerLock()) document.exitPointerLock();
  hitFlash = Math.max(0, hitFlash - seconds);
  reticle.hidden = !bow.aiming;
  reticle.classList.toggle('loading', !bow.ready);
  reticle.classList.toggle('hit', hitFlash > 0);
  canvas.classList.toggle('aiming', bow.aiming);
}

// Only show actions that apply now. The target marker already prompts for a swoop.
const aimHint = ['Hold RMB', 'Aim bow'] as const;
const onFoot = [['WASD', 'Move'], ['Caps Lock', 'Toggle walk'], ['Shift', 'Sprint'], ['C', 'Crouch / slide at speed'], ['Space', 'Jump / climb'], ['F', 'Strike'], ['V', 'Call walrus'], aimHint] as const;
const hints = {
  keys: {
    bow: [['Mouse', 'Aim'], ['LMB', 'Shoot'], ['Release RMB', 'Lower bow']],
    ground: [...onFoot, ['Click', 'Mouse look'], ['Esc', 'Pause']],
    mouse: [...onFoot, ['Esc', 'Release mouse'], ['P', 'Pause']],
    mounted: [['WASD', 'Move'], ['E/Q', 'Up / down'], ['Caps Lock', 'Toggle slow'], ['Shift', 'Fast'], ['Space', 'Jump off'], aimHint],
    air: [['Space', 'Open wingsuit'], ['V', 'Call walrus'], aimHint],
    jump: [['F', 'Jump kick'], aimHint],
    wall: movementHints.keys.wall,
    flying: [...movementHints.keys.flying, ['V', 'Call walrus'], aimHint],
    crashed: [['WASD', 'Recover'], ['R', 'Reset']],
    noclip: [['WASD', 'Move'], ['E/Q', 'Up / down'], ['Shift', 'Fast'], ['C', 'Slow']],
  },
  pad: {
    ground: [['LS', 'Move'], ['RT/R2', 'Sprint'], ['B/○', 'Crouch / slide at speed'], ['A/×', 'Jump / climb'], ['X/□', 'Strike'], ['L3', 'Call walrus'], ['RS', 'Look'], ['Menu', 'Pause']],
    mounted: [['LS', 'Move'], ['Y/△', 'Up'], ['B/○', 'Down'], ['LT/L2', 'Slow'], ['RT/R2', 'Fast'], ['A/×', 'Jump off']],
    air: [['A/×', 'Open wingsuit'], ['L3', 'Call walrus']],
    jump: [['X/□', 'Jump kick']],
    wall: movementHints.pad.wall,
    flying: [...movementHints.pad.flying, ['L3', 'Call walrus']],
    crashed: [['LS', 'Recover'], ['D-pad ←', 'Respawn']],
    noclip: [['LS', 'Move'], ['A/×', 'Up'], ['B/○', 'Down'], ['RT/R2', 'Fast'], ['LT/L2', 'Slow']],
  },
} as const;
let lastHints: readonly (readonly [string, string])[] | undefined;
let lastLookKey = '', lastSteering = false;
function updateHelp() {
  const mode = flyer.noclip ? 'noclip' : flyer.mode;
  const current = bow.aiming ? hints.keys.bow
    : flyer.wall ? (padHints ? hints.pad.wall : hints.keys.wall)
    : flyer.canJumpKick ? (padHints ? hints.pad.jump : hints.keys.jump)
    : mode === 'air' && !flyer.canOpenSuit ? undefined
    : padHints ? hints.pad[mode]
    : mode === 'ground' && cam.free ? hints.keys.mouse : hints.keys[mode];
  const lookKey = (mode === 'flying' || mode === 'mounted') && !bow.aiming
    ? (padHints ? 'RS' : cam.free ? 'Mouse' : 'Drag') : '';
  if (current === lastHints && lookKey === lastLookKey && flightLook.steering === lastSteering) return;
  lastHints = current;
  lastLookKey = lookKey;
  lastSteering = flightLook.steering;
  if (!current) { help.replaceChildren(); return; }
  const items = lookKey ? [[lookKey, mode === 'flying' && flightLook.steering ? 'Steer' : 'Look'] as const, ...current] : current;
  controlHints(help, items);
}
const lootEl = $('loot');
let lootUntil = 0, lootText = '';
function updateLoot() {
  const crate = !!roofProps.sites.nearbyChest(flyer);
  touch?.sync(flyer, bow.aiming, crate, flightLook.steering);
  const text = paused ? '' : clock < lootUntil ? lootText :
    crate && (!touch || padHints) ? `[${padHints ? 'Y/△' : 'E'}]  Open crate` : '';
  if (lootEl.textContent !== text) lootEl.textContent = text;
}
const whereEl = $('where');
/** Keep numerical flight data and movement details in the optional debug readout. */
function whereText() {
  const w = where(), n = (v: number, d = 2, wide = 9) => v.toFixed(d).padStart(wide), xyz = (v: Vec3, d = 2) => `${n(v[0], d)} ${n(v[1], d)} ${n(v[2], d)}`;
  const [x, y, z] = flyer.vel;
  const glide = y < -0.5 ? `${(Math.hypot(x, z) / -y).toFixed(1)} : 1` : 'climbing';
  return [
    `            ${'x'.padStart(9)} ${'y'.padStart(9)} ${'z'.padStart(9)}`,
    `position    ${xyz(w.pos)}  m`,
    `velocity    ${xyz(w.vel)}  m/s`,
    `speed       ${n(w.speed)} m/s  ${(w.speed * 3.6).toFixed(0)} km/h`,
    `altitude    ${n(Math.max(0, flyer.pos[1] - 1))} m    vertical ${n(y, 1)} m/s`,
    ...(flyer.mode === 'flying' ? [`glide       ${glide}`] : []),
    ...(platformCount ? [`platforms   ${flyer.landed.size} / ${platformCount}`] : []),
    `state       ${movementState(flyer, padHints ? 'pad' : touch ? 'touch' : 'keys',
      walkToggled && !keys.has('ShiftLeft') && !keys.has('ShiftRight'))}`,
    `heading     ${n(w.heading, 1)}°   ${w.noclip ? 'noclip' : w.mode}`,
    `above floor ${Number.isFinite(w.altitude) ? n(w.altitude) + ' m' : '        –'}`,
    `camera      ${xyz(w.camera.pos)}  m`,
    `  looks     ${n(w.camera.yaw, 1)}° yaw ${n(w.camera.pitch, 1, 6)}° pitch ${n(w.camera.roll, 1, 6)}° roll`,
    `  fov       ${n(w.camera.fov, 1)}°   zoom ${w.camera.orbit[2].toFixed(2)}`,
  ].join('\n');
}
let hudClock = 1;
function updateHud(dt: number, seconds: number) {
  if ((hudClock += seconds) >= 0.1 || hud.modeChanged) {
    hudClock = 0;
    hud.meters();
    if (debug && options.where) setReadout(whereEl, whereText());
    if (debug && options.help && !touch) updateHelp();
  }
  hud.update(dt);
}

// --- Executions. Only aerial moves pin a target. A sneak attack uses the ground strike's hitbox.
/** The gunner she could swoop on now, and the one she's executing. */
let execTarget: Gunner | null = null, executing: Gunner | null = null;
/** Brief impact slowdown, easing back up to speed as she leaves the robot. */
const HIT_STOP = 0.24, HIT_STOP_PACE = 0.2;
let hitStop = 0, hitStopLength = HIT_STOP;
const threat = new ThreatRing(viewport!);
document.body.appendChild(threat.el);
const companion = $('walrus-marker'), pointer = companion.querySelector('i')!, metres = companion.querySelector('span')!;
const pin = new THREE.Vector3();
function markWalrus() {
  const w = flyer.walrus;
  companion.hidden = (debug && !options.hud) || !w || flyer.mode === 'mounted' || flyer.mode === 'crashed';
  if (companion.hidden || !w) return;
  const halfW = viewport.width / 2, halfH = viewport.height / 2;
  pin.copy(walrus.position);
  const d = Math.hypot(pin.x - flyer.pos[0], pin.y - flyer.pos[1], pin.z - flyer.pos[2]);
  pin.y += 0.45;
  pin.applyMatrix4(camera.matrixWorldInverse);
  // Keep the direction in camera space. Dividing by a negative depth
  // would put a companion behind the right shoulder on the left edge.
  const lens = camera.projectionMatrix.elements;
  const dx = pin.x * lens[0] * halfW;
  const dy = pin.z > 0 && Math.abs(pin.x) < 0.01 ? Math.abs(pin.y) + 1 : -pin.y * lens[5] * halfH;
  const edge = Math.max(Math.abs(dx) / Math.max(1, halfW - 46), Math.abs(dy) / Math.max(1, halfH - 85));
  const scale = Math.max(edge, -pin.z, 0.001);
  companion.style.transform = `translate(${halfW + dx / scale}px, ${halfH + dy / scale}px)`;
  const offscreen = edge > -pin.z;
  companion.classList.toggle('above', offscreen && dy < -0.25 * Math.abs(dx));
  pointer.style.transform = offscreen ? `rotate(${Math.atan2(-dx, dy)}rad)` : '';
  setReadout(metres, d < 4.3 ? '' : d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(1) + ' km');
}

const markerKey = el('kbd'), markerAction = el('span');
const markerEl = el('div', { id: 'execute' }, markerKey, ' ', markerAction);
document.body.appendChild(markerEl);
const markAt = new THREE.Vector3();
function markExecutable(held: ReturnType<typeof heldControls>) {
  if (bow.aiming) { execTarget = null; markerEl.classList.remove('show'); return; }
  // (Flying: one ahead of her. Just after a kill: the next, any way round, near enough to leap at.)
  execTarget = !flyer.canExecute ? null : flyer.canChain
    ? gunners.executable(flyer.pos, flyer.vel, CHAIN_RANGE, -2)
    : gunners.executable(flyer.pos, flyer.vel);
  const g = execTarget ?? (flyer.crouch ? flyer.sneakTarget(controls(held)) : null);
  if (g) {
    // (Over its chest, where it is on the screen; not when it's behind the camera.)
    markAt.set(g.pos[0], g.pos[1] + EXECUTE_CHEST, g.pos[2]).project(camera);
    if (markAt.z < 1) {
      setReadout(markerKey, padHints ? 'X/□' : touch ? 'Strike' : 'F');
      setReadout(markerAction, execTarget ? '' : 'Sneak attack');
      const r = viewport;
      markerEl.style.left = `${r.left + ((markAt.x + 1) / 2) * r.width}px`;
      markerEl.style.top = `${r.top + ((1 - markAt.y) / 2) * r.height}px`;
      markerEl.classList.add('show');
      return;
    }
  }
  markerEl.classList.remove('show');
}

// Simultaneous shots share a voice. Use the nearest source even if its
// projectile already hit something and vanished in this step.
function nearestSound(origins: Vec3[]) {
  const p = camera.position;
  let distance = Infinity;
  for (const [x, y, z] of origins) distance = Math.min(distance, Math.hypot(x - p.x, y - p.y, z - p.z));
  return distance;
}

// Show every impact, and pan the nearest one to its side of the view.
function boltImpacts() {
  let nearest = Infinity, pan = 0;
  for (const { point, normal } of gunners.boltImpacts) {
    effects.boltImpact(point, normal);
    const local = camera.worldToLocal(new THREE.Vector3(...point));
    const distance = local.length();
    if (distance >= nearest) continue;
    nearest = distance;
    pan = local.x / Math.max(1, distance);
  }
  if (nearest < 300) sound.play('boltImpact', 18 / Math.max(18, nearest), { far: nearest / 300, pan });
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
const swimBounds = new THREE.Sphere(new THREE.Vector3(), 3.3);
function walrusInView(seat: Vec3) {
  swimBounds.center.fromArray(seat);
  swimBounds.center.y -= 0.8;
  onScreen.setFromProjectionMatrix(viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  return onScreen.intersectsSphere(swimBounds);
}
function nearMisses() {
  if (!gunners.bolts.length) return;
  const hitRadius = flyer.executing ? EXECUTE_HIT_RADIUS : HIT_RADIUS;
  const p = flyer.pos, right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const travel = new THREE.Vector3(...p).sub(new THREE.Vector3(...flyer.prevPos));
  camera.updateMatrixWorld();
  onScreen.setFromProjectionMatrix(viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  for (const b of gunners.bolts) {
    if (whizzed.has(b)) continue;
    // The closest point must fall inside this tick of relative motion.
    // A fast dive can carry her across the path of the bolt.
    const rel = new THREE.Vector3(b.pos[0] - p[0], b.pos[1] - p[1], b.pos[2] - p[2]);
    const path = new THREE.Vector3(...b.vel).multiplyScalar(STEP).sub(travel);
    const lengthSq = path.lengthSq(), past = rel.dot(path);
    if (!lengthSq || past < 0 || past > lengthSq) continue;
    whizzed.add(b);
    const fraction = past / lengthSq;
    rel.addScaledVector(path, -fraction);
    const miss = rel.length();
    if (miss < hitRadius || miss > NEAR_MISS) continue;
    const dir = new THREE.Vector3(...b.vel);
    const at = new THREE.Vector3(...b.pos).addScaledVector(dir, -fraction * STEP);
    dir.normalize();
    if (![-10, -5, 0, 5, 10].some(d => onScreen.containsPoint(at.clone().addScaledVector(dir, d)))) continue;
    const side = rel.dot(right) / miss, across = path.normalize().dot(right);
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
const timeScale = { value: 1 };
let clock = 0, acc = 0, last: number | undefined;
/** The frame rate readout: over each half second, the frames a second, their mean time and the slowest, and the pixel ratio. */
const fpsEl = document.getElementById('fps')!;
const rate = { since: performance.now(), frames: 0, worst: 0 };
function showPace(now: number, took: number) {
  rate.frames++;
  rate.worst = Math.max(rate.worst, took);
  const span = now - rate.since;
  if (span < 500) return;
  const ms = span / rate.frames;
  if (options.fps) {
    const timing = viewport.width >= 600 ? ` · ${ms.toFixed(1)} ms (${rate.worst.toFixed(0)})` : '';
    fpsEl.textContent = `${rendererName} · ${(1000 / ms).toFixed(0)} fps${timing} · ${renderer.getPixelRatio().toFixed(2)}×`;
  }
  rate.since = now; rate.frames = 0; rate.worst = 0;
}
let lookFrom: ((camera: THREE.PerspectiveCamera) => void) | undefined;
function frame(now: number) {
  if (portrait?.matches) {
    last = undefined;
    void landscapeReady().then(() => requestAnimationFrame(frame));
    return;
  }
  // Keep polling controllers in a focused menu. goTo, resize, applying settings
  // and pause transitions all restart settling, as does an async sky swap.
  if (world.clouds !== lastCloudLayout) {
    lastCloudLayout = world.clouds;
    pausedSince = undefined;
  }
  const background = document.hidden || !document.hasFocus();
  if (paused && (background || playerPaused || inventory.open) && !warmProps) {
    pausedSince ??= now;
    if (now - pausedSince > (background ? 1000 : 300)) {
      const elapsed = last === undefined ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!background) readController(elapsed);
      requestAnimationFrame(frame);
      return;
    }
  } else pausedSince = undefined;
  if (last === undefined) {
    rate.since = now; rate.frames = 0; rate.worst = 0;
    last = now;
  }
  showPace(now, now - last);
  // (soar.timeScale slows everything down, to watch an animation: soar.timeScale = 0.1 in the console.)
  if (!paused) keepPace((now - last) / 1000);
  // Hold a hit briefly, then ease back up to speed. Counted in real time.
  const seconds = Math.min(0.1, (now - last) / 1000);
  if (hitStop > 0) hitStop = Math.max(0, hitStop - seconds);
  const pad = readController(seconds);
  const held = heldControls(keys, pad, { walk: walkToggled, noclip: flyer.noclip });
  if (!paused) touch?.apply(held, seconds);
  const pace = 1 - (1 - HIT_STOP_PACE) * THREE.MathUtils.smoothstep(hitStop, 0, hitStopLength);
  const inputTime = paused ? 0 : seconds;
  if (meleePressed) bow.aiming = false;
  const dt = inputTime * timeScale.value * pace * bow.pace(flyer);
  last = now;
  clock += dt;
  // (The buildings' walls round where she is, into the physics: one a frame as she goes, all of them at once
  // where she's been put somewhere new.)
  const jumped = Math.hypot(flyer.pos[0] - focused[0], flyer.pos[1] - focused[1], flyer.pos[2] - focused[2]) > 150;
  solid.focus(flyer.pos, jumped);
  if (!wallPending && solid.canPrepareWall && typeof requestIdleCallback === 'function') {
    wallPending = true;
    requestIdleCallback(prepareWall);
  }
  focused = [...flyer.pos];
  acc += dt;
  while (acc >= STEP) {
    const c = controls(held), before = flyer.mode;
    if (flyer.mode === 'flying' && !flyer.executing && !bow.aiming) {
      // A fresh brake press cancels any unfinished camera gesture. Further
      // mouse movement still takes over steering from the landing guide.
      if (c.jump && c.brake && flightLook.steering) flightLook.cancel();
      flightLook.steer(c, flyer);
    }
    if (interactPressed) {
      const hp = flyer.health;
      if (roofProps.sites.open(flyer, clock)) {
        const { item, quantity } = CRATE_LOOT;
        const heal = Math.round(100 * (flyer.health - hp));
        lootText = `+${quantity} ${ITEMS[item].name} · ${flyer.inventory.count(item)} in inventory` + (heal ? ` · +${heal}% health` : '');
        lootUntil = clock + 2;
        sound.play('loot');
      }
    }
    clearPresses();
    // Flying with a gunner marked: F swoops on it (the keys are hers again once it's done). Just after a kill, with
    // another marked: F leaps at that one too, a chain.
    if (c.melee && execTarget) {
      if (flyer.execute(execTarget.pos, facingYaw(execTarget), !!execTarget.jet)) {
        gunners.pin(execTarget); executing = execTarget; execTarget = null; c.melee = false;
      }
    }
    const approach = flyer.attack?.aim;
    const travel = approach?.travel ?? 0;
    whale.floor.time = clock - acc + STEP;
    whale.collider.update(solid.rapier, flyer.pos);
    const called = c.summon && flyer.canSummon, waiting = flyer.walrus;
    const rideYaw = flyer.rideYaw;
    const wallYaw = flyer.climbHeading;
    flyer.step(c, STEP, gunnerBodies.ragdolls);
    chase.followClimb(cam, flyer, wallYaw);
    cam.yaw += flyer.rideYaw - rideYaw;
    actions.step(flyer, before, c.jump, STEP);
    if (c.summon && waiting === flyer.walrus) {
      if (called) banner('The walrus needs more room', 1.3);
      else if (flyer.walrusCooldown && flyer.mode !== 'mounted') banner(`Whistle again in ${Math.ceil(flyer.walrusCooldown)}s`, 1);
    }
    // Throw dust once as the rear boot pushes off, only if she really moved.
    if (approach && approach.gap >= 1 && travel < 0.16 && approach.travel >= 0.16) {
      const [x, y, z] = flyer.prevPos;
      effects.lungeDust([x, y - flyer.hip + 0.035, z], flyer.vel);
    }
    // (Cut short, knocked out of the sky on the way: the gunner's let go.)
    if (executing && !flyer.executing) { if (executing.down === 0) gunners.unpin(executing); executing = null; }
    // (What her ragdoll hit in that step, heard after the steps: see collisions.)
    if (flyer.ragdoll) for (const hit of flyer.ragdoll.impacts) heardHits.push(hit.loss);
    // (The gunners on the rooftops: aiming, firing, and a bolt finding her.)
    // (Down, or getting up, she's left alone.)
    const struck = gunners.step(flyer.gunnerTarget, STEP);
    mechs.step(flyer.gunnerTarget, STEP);
    spiders.step(flyer.gunnerTarget, STEP);
    if (gunners.boltImpacts.length) boltImpacts();
    bow.step(STEP, arrowImpact);
    // (A mech's foot coming down: felt through the roof, and by her if she's still beside it.)
    for (const stomp of mechs.stomps) {
      effects.lungeDust(stomp.at, [0, 0, 0]);
      sound.play('slam', 1, { rate: 0.6 });
      shake.boom = Math.max(shake.boom, 0.7);
      if (stomp.hurt > 0) { flyer.shot(stomp.push, stomp.hurt, 7, ['Stomped', 'Stomped']); hurtFlash = 1; sound.play('hurt'); }
    }
    // (A spider tank's cannon going off, and its foreleg driven down at her.)
    for (const shot of spiders.shots) {
      const far = camera.position.distanceTo(new THREE.Vector3(...shot.at));
      effects.explosion(shot.at, 0.22);
      sound.play('boom', Math.min(1, 70 / Math.max(1, far)), { rate: 1.5, far: far / 900 });
      shake.boom = Math.max(shake.boom, Math.min(0.5, 6 / Math.max(far, 1)));
    }
    // (A tank coming down, having fallen: a wreck that let go of its wall goes up as it lands.)
    for (const { at, wreck } of spiders.crashes) {
      const far = camera.position.distanceTo(new THREE.Vector3(...at));
      effects.lungeDust(at, [0, 0, 0]);
      if (wreck) effects.explosion(at, 0.5);
      sound.play('slam', Math.min(1, 40 / Math.max(1, far)), { rate: 0.5, far: far / 900 });
      shake.boom = Math.max(shake.boom, Math.min(0.8, 14 / Math.max(far, 1)));
    }
    // (Its claws on the concrete, heard from near by: three and three.)
    for (const at of spiders.footfalls) {
      const far = camera.position.distanceTo(new THREE.Vector3(...at));
      if (far < 50) sound.play('concrete', 0.3 * Math.min(1, 9 / far), { rate: 1.5 + 0.3 * Math.random() });
    }
    for (const stab of spiders.stabs) {
      effects.lungeDust(stab.at, [0, 0, 0]);
      sound.play('slam', 0.9, { rate: 0.85 });
      shake.boom = Math.max(shake.boom, 0.5);
      if (stab.hurt > 0) { flyer.shot(stab.push, stab.hurt, 7, ['Run through', 'Run through']); hurtFlash = 1; sound.play('hurt'); }
    }
    if (struck) {
      // (Where it found her: her middle, on the side it came from.)
      const l = Math.hypot(...struck) || 1, dir: Vec3 = [struck[0] / l, struck[1] / l, struck[2] / l];
      effects.hit([flyer.pos[0] - dir[0] * 0.25, flyer.pos[1] + 0.2 - dir[1] * 0.25, flyer.pos[2] - dir[2] * 0.25], dir);
      flyer.shot(struck, gunners.struckCost); hurtFlash = 1; sound.play('hurt');
    }
    // (A blade's swing heard as it starts, and felt if it lands.)
    if (gunners.swings.length && nearestSound(gunners.swings) < 60) sound.play('hit', 0.25, { rate: 1.7 });
    for (const cut of gunners.cuts) {
      const l = Math.hypot(...cut.by) || 1, dir: Vec3 = [cut.by[0] / l, cut.by[1] / l, cut.by[2] / l];
      effects.hit([flyer.pos[0] - dir[0] * 0.25, flyer.pos[1] + 0.2, flyer.pos[2] - dir[2] * 0.25], dir, 1.2);
      const why = cut.kind === 'blade' ? 'Cut down' : 'Beaten down';
      if (flyer.shot(cut.by, cut.cost, 4, [why, why])) sound.play('slam', 0.8);
      hurtFlash = 1; sound.play('hit', 0.9, { rate: 0.8 }); sound.play('hurt');
      shake.boom = Math.max(shake.boom, 0.4);
    }
    // (A missile away: the launch heard by how near it is, and a warning if it's after her.)
    if (gunners.launches.length) {
      const far = nearestSound(gunners.launches);
      if (far < 600) sound.play('launch', Math.min(1, 80 / Math.max(1, far)), { far: far / 500 });
      if (flyer.mode !== 'crashed') banner('Missile!', 1.2);
    }
    // (Missiles going off: the blast seen and heard, the picture jolted the nearer it is, and what it does to her.)
    for (const b of gunners.blasts) {
      effects.explosion(b.pos, b.size);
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
    if (gunners.shots.length) {
      for (const at of gunners.shots) effects.muzzle(at);
      const far = nearestSound(gunners.shots);
      if (far < 500) sound.play('shot', Math.min(1, 60 / Math.max(1, far)), { far: far / 400 });
    }
    // (Her own blows, on any gunner in reach.)
    // Only rooftop finishers stop the clock.
    if (flyer.strike && executing) {
      const power = flyer.flyby?.power ?? flyer.strike.dropkick;
      gunners.damage(executing, 'execution', flyer.strike, power);
      if (flyer.chainCount >= 2) banner(`Chain ×${flyer.chainCount}`, 1.2);
      const g = executing.pos, d = flyer.strike.dir;
      if (flyer.flyby) {
        const { forward, up, left } = flyer.flyby;
        const at: Vec3 = [g[0], g[1] + EXECUTE_CHEST + 0.12, g[2]];
        for (let i = 0; i < 3; i++) at[i] -= 0.22 * d[i] + 0.36 * forward[i];
        effects.kick(at, d, left, up);
        sound.play('hit', 1); sound.play('slam', 1, { rate: 0.79 });
        shake.boom = Math.max(shake.boom, 0.82);
      } else {
        effects.hit([g[0] - d[0] * 0.3, g[1] + 1.3, g[2] - d[2] * 0.3], [d[0], 0.4, d[2]], 1.4 + 0.8 * power);
        sound.play('hit', 1); sound.play('slam', 0.7 + 0.3 * power);
        shake.boom = Math.max(shake.boom, 0.45 + 0.15 * power);
        hitStop = hitStopLength = HIT_STOP;
      }
    } else if (flyer.strike) {
      const { at, dir, target, blow, reach = REACH, sneak } = flyer.strike;
      const hit = gunners.hit(at, dir, reach, target, blow, sneak);
      // (Nobody there to hit: perhaps a mech's leg is.)
      const plate = hit ? null : mechs.strike(at, dir, reach) ?? spiders.strike(at, dir, reach);
      if (plate) { hitStop = hitStopLength = 0.07; shake.boom = Math.max(shake.boom, 0.3); }
      if (hit) {
        if (hit.lastHit === 'sneak') banner('Sneak attack', 1);
        const clip = flyer.attack && ATTACKS[flyer.attack.move].clip;
        const punch = clip === 'punch1' || clip === 'punch2';
        const hard = hit.down ? 1.2 : punch && !flyer.attack?.advancing ? 1 : blow === 'punch' ? 0.65 : 0.9;
        // Both ground punches meet the waist, inset from the chest plate.
        const [x, , z] = hit.pos, inset = punch ? 0.16 : 0.3;
        effects.hit([x - dir[0] * inset, at[1], z - dir[2] * inset], [dir[0], 0.25, dir[2]], hard);
        sound.play('hit', Math.min(1, hard + 0.2), { rate: blow === 'kick' ? 0.88 : 1 });
        if (hit.down) sound.play('slam', 0.55);
        shake.boom = Math.max(shake.boom, 0.32 * hard);
        hitStop = hitStopLength = 0.09 * hard;
      }
    }
    // (What her arrows and blows did to a mech: sparks off its armour, a part hit, a part gone, or the whole of it.)
    for (const hit of mechs.hits) {
      const far = camera.position.distanceTo(new THREE.Vector3(...hit.at));
      if (hit.deflected) { sound.play('concrete', 0.6 * Math.min(1, 14 / far), { rate: 1.9 }); if (hit.part === 'head' && !hit.mech.down) banner('Armoured: break both launchers first', 1.1); continue; }
      sound.play('hit', Math.min(1, 20 / far), { rate: 0.72 });
      if (!hit.broke) continue;
      effects.explosion(hit.at, hit.final ? 1.5 : 0.45);
      sound.play('boom', Math.min(1, (hit.final ? 160 : 60) / Math.max(1, far)), { far: far / 900 });
      shake.boom = Math.max(shake.boom, Math.min(1, (hit.final ? 30 : 12) / Math.max(far, 1)));
      const left = hit.mech.parts;
      banner(hit.final ? 'Mech destroyed' : !left.armL.hp && !left.armR.hp ? 'Head exposed' : `${partLabel(hit.part)} destroyed`, 1.3);
    }
    for (const hit of spiders.hits) {
      const far = camera.position.distanceTo(new THREE.Vector3(...hit.at));
      if (hit.deflected) { sound.play('concrete', 0.6 * Math.min(1, 14 / far), { rate: 1.9 }); continue; }
      sound.play('hit', Math.min(1, 20 / far), { rate: 0.72 });
      if (!hit.broke) continue;
      effects.explosion(hit.at, hit.final ? 1.5 : 0.45);
      sound.play('boom', Math.min(1, (hit.final ? 160 : 60) / Math.max(1, far)), { far: far / 900 });
      shake.boom = Math.max(shake.boom, Math.min(1, (hit.final ? 30 : 12) / Math.max(far, 1)));
      banner(hit.final ? 'Spider tank destroyed' : `${spiderPartLabel(hit.part)} destroyed`, 1.3);
    }
    // (A bolt that's gone past her close without finding her: the whiz of it going by.)
    if (flyer.mode !== 'crashed') nearMisses();
    // And they're solid: on her feet she's stopped by one (walked round, not through); flying into one hurts as a wall would.
    if (flyer.mode !== 'crashed' && flyer.mode !== 'mounted' && !flyer.executing && !flyer.climbing) {
      const inWay = gunners.touching(flyer.pos, 0.35, flyer.pos[1] - flyer.hip, flyer.height);
      if (inWay && flyer.mode === 'flying') flyer.ram('Flew into a gunner', inWay.push);
      else if (inWay) { flyer.pos[0] += inWay.push[0]; flyer.pos[2] += inWay.push[1]; }
      const hull = mechs.touching(flyer.pos, 0.35, flyer.pos[1] - flyer.hip, flyer.height);
      if (hull && flyer.mode === 'flying') flyer.ram('Flew into a mech', hull.push);
      else if (hull) { flyer.pos[0] += hull.push[0]; flyer.pos[2] += hull.push[1]; }
      const tank = spiders.touching(flyer.pos, 0.35, flyer.pos[1] - flyer.hip, flyer.height);
      if (tank && flyer.mode === 'flying') flyer.ram('Flew into a spider tank', tank.push);
      else if (tank) { flyer.pos[0] += tank.push[0]; flyer.pos[2] += tank.push[1]; }
    }
    // (What she flew into in that step: heard as her body against it, and felt if it hurt.)
    for (const bump of flyer.bumps) {
      heardHits.push(bump.speed);
      if (bump.cost > 0) { hurtFlash = Math.max(hurtFlash, Math.min(1, 0.35 + bump.cost * 1.5)); sound.play('hurt'); }
    }
    flyer.bumps.length = 0;
    acc -= STEP;
  }
  draw(held, dt, inputTime, pace);
  requestAnimationFrame(frame);
}

function draw(held: ReturnType<typeof heldControls>, dt: number, inputTime: number, pace: number) {
  if (pendingCanvasResize) {
    renderer.setDrawingBufferSize(pageWidth, pageHeight, resolution.ratio);
    pendingCanvasResize = false;
  }
  // Drawn between the last two steps, by how far the clock is into the next: smooth at any frame rate.
  const a = acc / STEP, pp = flyer.prevPos, p = flyer.pos;
  flyer.renderAlpha = a;
  flyer.renderPos = [pp[0] + (p[0] - pp[0]) * a, pp[1] + (p[1] - pp[1]) * a, pp[2] + (p[2] - pp[2]) * a];
  if (hud.lost) { bow.reset(); sound.reset(); }
  const wasAiming = bow.aiming;
  bow.update(flyer, inputTime);
  if (wasAiming && !flyer.canDrawBow) banner('Out of stamina', 0.85);
  const bowPose = bow.pose(flyer, cam.yaw, cam.pitch);
  fey.update(flyer, dt, bowPose);
  bowView.update(fey, bowPose, bow, a);
  view.update(dt, camera.position);
  if (hurtFlash > 0) { hurtFlash = Math.max(0, hurtFlash - dt * 2.2); hurtEl.style.opacity = String(hurtFlash * hurtFlash); }
  const soldiers = gunnerBodies.update(gunners, camera.position, dt, a, effects);
  // (The effects' colours as they're to come out on the screen, at the exposure there is: a mid grey solved back through the tone curve.)
  const unit = picture.screenColour(MID_GREY, midGreyScene).g / MID_GREY.g;
  gunnersView.update(soldiers, unit);
  mechsView.update(camera.position, dt);
  spidersView.update(camera.position, dt);
  effects.setUnit(unit);
  view.setFlowDisplay(unit, renderer.getPixelRatio());
  if (dt > 0) for (const m of gunners.missiles) effects.missile(m, dt);
  effects.update(dt, camera.position);
  view.markLanded(flyer.landed);
  updateStreaks();
  const rp = flyer.renderPos;
  placeCamera(inputTime * pace);
  whale.update(Math.max(0, clock - STEP));
  roofProps.update(camera.position, Math.min(ROOF_REACH, options.draw), clock, frameSettings.quality);
  const roofRefresh = roofProps.refreshShadows(camera.position, clock);
  if (roofProps.raysChanged) native?.transport.invalidateInstances();
  // Let Three set up the rooftop buffers even for batches with zero instances.
  // The next update hides them again until there's something to draw.
  if (warmProps) {
    for (const mesh of roofProps.group.children) mesh.visible = true;
    warmProps = false;
  }
  // The dish continues to turn even after the last robot has fallen.
  const movingShadows = !!flyer.walrus || soldiers.nearby.length > 0 || roofProps.nearby || camera.position.distanceToSquared(whale.position) < 1020 ** 2;
  picture.playerAt(rp[0], rp[1], rp[2], options.shadows && options.shadowStrength > 0, movingShadows);
  updateLoot();
  updateReticle(inputTime);
  updateHud(dt, inputTime);
  markLanding();
  if (physicsDebug?.visible) physicsDebug.update(solid.rapier, flyer.pos);
  if (navDebug?.visible) navDebug.update(gunners, flyer.pos, dt, spiders);
  // (Who's after her: the detection ring round the middle of the picture. Not while she's down, or the HUD's off.)
  threat.update(gunners, camera, viewport, dt / Math.max(timeScale.value, 1e-3), flyer.mode !== 'crashed');
  sound.update({ mode: flyer.mode, speed: Math.hypot(...flyer.vel), altitude: flyer.altitude, brake: flyer.airBrake }, options.ambientSound, options.rain);
  actions.stride(flyer, fey);
  collisions();
  sky.follow(camera, skySun);
  lightWorld(dt || 1 / 60);
  glare.update(camera, skySun, dt || 1 / 60);
  followShadows();
  const shaking = shakeOn(dt);
  // (soar.lookFrom, set in the console, places the camera itself each frame: for close looks at what she can't stand by.)
  lookFrom?.(camera);
  // Cull against this frame's view, including any camera shake.
  camera.updateMatrixWorld();
  if (flyer.walrus?.leftBehind(flyer, walrusInView)) flyer.walrus = null;
  walrus.update(flyer);
  markWalrus();
  markExecutable(held);
  soldierHealth.update(soldiers.nearby, camera);
  mechHealth.update(mechs, camera);
  spiderHealth.update(spiders, camera);
  if (native) native.time = clock;
  fish.update(clock, camera, rp, flyer.vel, !flyer.noclip && (flyer.mode === 'flying' || flyer.mode === 'mounted'));
  rain.update(clock, camera.position, flyer.vel);
  city.wind.value = clock;
  city.paint.rain.value.set(options.rain, clock);
  city.setEdgeScreen(renderer.domElement.width, renderer.domElement.height, renderer.getPixelRatio());
  city.inspecting = inspectWalls.mask;
  city.update(camera.position, options.draw, dt || 1 / 60, buildingDetail, camera, sun.castShadow ? SHADOW_REACH : 0);
  if ('concrete' in picture) picture.concrete.footings.update(camera.position, city.nearPlinths, roofProps.sites.active);
  // Let the sun grid and the city request full refreshes first. Only a
  // change confined to static rooftop equipment may reuse the wide map.
  if ('roofShadowBounds' in picture) {
    picture.roofShadowBounds = roofRefresh && !sun.shadow.needsUpdate ? roofProps.shadowBounds : undefined;
  }
  if (roofRefresh) sun.shadow.needsUpdate = sunNear.shadow.needsUpdate = true;
  // Three also needs the renderer-wide switch. WebGPU reads the flags
  // per light, so moving the near grid can reuse the wide map.
  if (renderer instanceof THREE.WebGLRenderer && (sun.shadow.needsUpdate || sunNear.shadow.needsUpdate)) picture.shadowsStale = true;
  picture.edges.enabled = city.hasEdges;
  // (The buildings' edge lines bright red on the screen, whatever the exposure: solved back through the tone curve.)
  city.setEdgeColour(picture.screenColour(EDGE_RED, edgeScene));
  picture.clouds.meshPixelRatio = resolution.limit;
  updateCloudPaint(picture, options, renderer.getPixelRatio());
  if (inspectWalls.mask && renderer instanceof THREE.WebGLRenderer) city.drawWallAO(renderer, scene, camera);
  else picture.render(dt || 1 / 60);
  if (shaking) camera.quaternion.copy(shake.saved);
}

const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

/** Load in parallel. Neither the input loop nor the simulation runs behind the loading screen. */
export async function prepare(progress: (label: string, fraction: number) => void) {
  const base = import.meta.env.BASE_URL;
  const assets = [
    sharing.openLink(),
    walrus.loadDetail(`${base}characters/walrus-lods.bin`),
    picture.atmosphere, picture.clouds.brushes, loadCharcoal(),
    ...(native ? [native.finish.ready] : []),
    ...(picture.naturalLight ? [] : [city.loadStrokes(`${base}edges/pencil.png`)]),
    city.load(`${base}city/buildings.glb`, world, cityReady, linked?.place?.pos), CitySolid.ready,
    RoofProps.load(gunners, `${base}city/rooftops.glb`, city).then(props => { roofProps = props; }),
    gunnersView.loadFigures(`${base}characters/gunner-far.glb`),
    gunnerBodies.load(`${base}characters/gunner.glb`),
    mechsView.load(`${base}characters/mech.glb`),
    spidersView.load(`${base}characters/spider.glb`),
    fey.load(feyUrl, animationsUrl, leapUrl, airUrl, `${base}animations/moves.glb`),
  ];
  // One step for the game module, then the assets, placement and first render.
  let done = 1;
  const total = assets.length + 3;
  const loading = () => progress('Loading the world', done / total);
  loading();
  sound.prepare();
  await Promise.all(assets.map(async asset => {
    await asset;
    done++;
    loading();
  }));

  progress('Preparing the city', done / total);
  await nextFrame();
  await landscapeReady();
  flyer.hip = fey.hipHeight;
  flyer.walkSpeed = fey.pace.walk;
  flyer.runSpeed = fey.pace.run;
  flyer.sprintSpeed = fey.pace.sprint;
  setUpCity();
  roofProps.group.name = 'rooftops';
  scene.add(roofProps.group);
  if (picture instanceof RasterScene) picture.batchPlayerShadow(fey.root);
  else {
    // Upload static walls and pencil ribbons before a new building enters view.
    picture.setRayScene(city.rayModels, roofProps.rayMeshes());
    picture.prepareShaders([city.group]);
  }
  picture.prepareShaders([fey.root, fey.wings, roofProps.group]);
  prepareActors();

  // Start the camera at its final distance, including when opening a saved view in flight.
  const flying = flyer.mode === 'flying';
  chase.distance = (flying ? 4.2 : 4.5) * cam.zoom;
  if (flying) {
    if (!linked?.view) cam.yaw = flyer.yaw;
    camera.lookAt(orbitDirection());
  }
  camera.fov = options.fov;
  placeCamera(0);
  syncPause();
  progress('Drawing the sky', ++done / total);
  const held = heldControls(keys, undefined, { walk: false, noclip: flyer.noclip });
  // The linked camera can be kilometres from spawn. Start the nearest
  // tiles here, after synchronous shader preparation has finished.
  if (sun.castShadow) {
    const size = renderer instanceof THREE.WebGLRenderer ? Math.min(shadowSize, renderer.capabilities.maxTextureSize) : shadowSize;
    await picture.cityShadow.preload(picture.shadowDir, size, backend, camera.position);
  }
  // The first pass builds live shadows and seats the rooftop crews. The
  // second uses those maps and draws the crews with their final poses.
  await nextFrame();
  await landscapeReady();
  draw(held, 0, 0, 1);
  await nextFrame();
  await landscapeReady();
  draw(held, 0, 0, 1);
  if (gpu) {
    const error = await gpu.device.popErrorScope();
    if (error) fallback('WebGPU startup validation • ' + error.message);
  }
}

export function play() {
  if (gpuFailure) banner('WebGPU stopped. Running in WebGL. Reload to retry WebGPU.', 8);
  if (layout) {
    const collapse = document.getElementById('collapse');
    collapse?.addEventListener('click', syncPause);
    touch = touchControls(canvas, {
      pause: togglePause,
      settings: () => collapse?.click(),
      look: (x, y) => { if (!paused) lookAround(x, y); },
      press(action) {
        if (paused) return;
        usePadHints(false);
        switch (action) {
          case 'primary': pressJump(); break;
          case 'attack': if (bow.aiming) shoot(); else meleePressed = true; break;
          case 'aim': if (bow.aiming) bow.aiming = false; else raiseBow(); break;
          case 'stance': flyer.toggleCrouch(); break;
          case 'call': summonPressed = true; break;
          case 'use': interactPressed = true; break;
          case 'reset': respawnAtCheckpoint(); break;
        }
      },
    });
    updatePauseHint();
    updateLoot();
  }
  for (const type of ['pointerdown', 'keydown'] as const) window.addEventListener(type, () => sound.unlock(), { capture: true });
  gamepads.poll(connectedPads());
  syncPause();
  requestAnimationFrame(frame);
}

// For poking at in the console.
Object.assign(window, { soar: { optimizations: optimizationControls, gpuFailure, picture, flyer, world, camera, cam, fey, view, gunners, mechs, spiders, spidersView, gunnerBodies, mechsView, effects, renderer, where, goTo, showNav, get noclip() { return flyer.noclip; }, set noclip(on: boolean) { setNoclip(on); }, get lookFrom() { return lookFrom; }, set lookFrom(f: ((camera: THREE.PerspectiveCamera) => void) | undefined) { lookFrom = f; }, get timeScale() { return timeScale.value; }, set timeScale(v: number) { timeScale.value = v; } } });

// --- The animation's state, as monet shows its pose blend, for watching the mechanics.
const animEl = $('anim');
const bar = (w: number) => '█'.repeat(Math.round(Math.max(0, Math.min(1, w)) * 10)).padEnd(10, '·');
const signed = (w: number) => {
  const n = Math.round(Math.max(-1, Math.min(1, w)) * 5);
  return '·····'.slice(0, 5 + Math.min(n, 0)) + '█'.repeat(-Math.min(n, 0)) + '|' + '█'.repeat(Math.max(n, 0)) + '·····'.slice(Math.max(n, 0));
};
setInterval(() => {
  if (!debug || !options.anim) return;
  const s = fey.state;
  const lines = [
    `stand ${bar(s.idle * (1 - s.jump - s.fall) * (1 - s.suit))} ${s.idle.toFixed(2)}`,
    `walk  ${bar(s.walk * (1 - s.jump - s.fall) * (1 - s.suit))} ${s.walk.toFixed(2)}`,
    `run   ${bar(s.run * (1 - s.jump - s.fall) * (1 - s.suit))} ${s.run.toFixed(2)}`,
    `sprint${bar(s.sprint * (1 - s.jump - s.fall) * (1 - s.suit))} ${s.sprint.toFixed(2)}`,
    `jump  ${bar(s.jump * (1 - s.suit))} ${s.jump.toFixed(2)}`,
    `leap  ${bar(s.leap * (1 - s.suit))} ${s.leap.toFixed(2)}`,
    `climb ${bar(s.climb)} ${s.climb.toFixed(2)}`,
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
  // The wide map fades out at 0.86 of its half-width around the eye.
  // A 512-texel step leaves at least 0.875 on either side. Keep the
  // smaller step along depth and when the overhead sun swaps its up axis.
  const depthStep = 2 * SHADOW_REACH / 16;
  const step = Math.abs(dir.y) > 0.99 ? depthStep : 2 * depthStep;
  p.set(Math.round(p.x / step) * step, Math.round(p.y / step) * step, Math.round(p.z / depthStep) * depthStep).applyMatrix4(rot);
  const key = `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)},${dir.x.toFixed(4)},${dir.y.toFixed(4)},${dir.z.toFixed(4)},${SHADOW_REACH},${sun.castShadow}`;
  if (key !== shadowKey) { shadowKey = key; sun.shadow.needsUpdate = true; }
  picture.shadowsKept = true;
  sunRig.position.copy(p);
  // The near cascade gives way completely at 116 m. Even at the corner
  // of a 36 m grid cell, 116 + sqrt(2) * 18 < 144 m. A step moves the
  // projection by exactly 512 texels, preserving the shadow sample grid.
  sunNear.position.copy(sun.position); sunNear.color.copy(sun.color); sunNear.intensity = sun.intensity;
  const nearStep = (2 * NEAR_REACH) / 8, q = SHADOW_TMP.p.copy(camera.position).applyMatrix4(SHADOW_TMP.inv);
  q.set(Math.round(q.x / nearStep) * nearStep, Math.round(q.y / nearStep) * nearStep, Math.round(q.z / nearStep) * nearStep).applyMatrix4(rot);
  const nearKey = `${q.x.toFixed(2)},${q.y.toFixed(2)},${q.z.toFixed(2)},${dir.x.toFixed(4)},${dir.y.toFixed(4)},${dir.z.toFixed(4)},${sun.castShadow}`;
  if (nearKey !== shadowNearKey) { shadowNearKey = nearKey; sunNear.shadow.needsUpdate = true; }
  sunNearRig.position.copy(q);
  // (Her and the gunners' meshes come and go as they load: looked over now and then, not every frame.)
  if (shadowLook++ % 30 === 0) for (const root of [fey.root, fey.wings, gunnerBodies.group, gunnersView.group, mechsView.group, spidersView.group]) root.traverse((o) => { o.receiveShadow = true; });
}
let shadowKey = '', shadowNearKey = '', shadowLook = 0;
const SHADOW_TMP = { dir: new THREE.Vector3(), zero: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0), north: new THREE.Vector3(0, 0, 1), rot: new THREE.Matrix4(), inv: new THREE.Matrix4(), p: new THREE.Vector3() };
