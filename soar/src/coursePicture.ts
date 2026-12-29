import { initialClouds } from './prepareClouds';
import * as T from 'three';
import { loadCharcoal } from './charcoal';
import { NEAR_SHADOW_FILTER } from './city';
import type { RenderBackend } from './renderBackend';
import { presetHaze } from './haze';
import { CLEAR, presetViews } from './looks';
import { configurePicture, luminousLighting, updateCloudPaint } from './pictureStyle';
import { QUALITY_PRESETS } from './quality';
import { resolveFrameSettings } from './frameSettings';
import { random, type Cloud } from './world';

// The city banks are kilometres across. Keep these outside the flying lane
// and below the islands so that every checkpoint has a clear approach.
function parkClouds() {
  const clouds: Cloud[] = [];
  const roll = random(789);
  for (let i = 0; i < 16; i++) {
    const angle = i * Math.PI / 8;
    const distance = 230 + roll() * 120;
    const x = Math.cos(angle) * distance, z = 22 + Math.sin(angle) * distance;
    const base = roll() * 55 - 25, w = 50 + roll() * 60;
    clouds.push({ min: [x - w, base, z - 55], max: [x + w, base + 36 + roll() * 85, z + 55], shape: 'heap' });
  }
  for (let i = 0; i < 24; i++) {
    const x = roll() * 350 - 175, z = roll() * 350 - 153;
    clouds.push({ min: [x - 70, -105, z - 48], max: [x + 70, -45 - roll() * 24, z + 48], shape: 'heap' });
  }
  return clouds;
}

export async function coursePicture(backend: RenderBackend, scene: T.Scene, camera: T.PerspectiveCamera) {
  if (backend.rendererName === 'WebGL') return webGLPark(backend.renderer, scene, camera);
  const { renderer, createPicture, gpu } = backend;
  const sky = new T.LightProbe();
  if (!gpu) scene.add(sky);
  const picture = createPicture(scene, camera, new T.Vector3(), await initialClouds(parkClouds()));
  if (!gpu) picture.edges.enabled = false;
  picture.luminous = luminousLighting();
  const ready = Promise.all([picture.atmosphere, picture.clouds.brushes, loadCharcoal(),
    'finish' in picture ? picture.finish.ready : undefined]);
  const sun = new T.DirectionalLight(), near = new T.DirectionalLight();
  const views = presetViews('Clear day');
  // Fade the small outlying islands over tens of metres while leaving the gym clear.
  const hazeProfile = presetHaze([18, 0, '#91c1eb', 0], [80, 0.36, '#95c9f1', 0.4], [160, 0.78, '#abe2f3', 0.65]);
  const style = { ...CLEAR, ...views, draw: 650, sunTurn: -36, hazeProfile, awayHaze: { ...views.awayHaze, hazeProfile } };
  camera.far = style.draw * 1.1;
  picture.setFrameSettings(resolveFrameSettings({ ...style, quality: QUALITY_PRESETS.High }, gpu ? 'webgpu' : 'webgl'));
  configurePicture(picture, style, sun, near);

  // Two fixed projections cover all seven areas. Only Fey's own shadow map
  // needs to be drawn again when she moves.
  for (const light of [sun, near]) {
    const reach = light === sun ? 170 : 75;
    light.castShadow = true;
    if (!gpu) light.shadow.mapSize.setScalar(2048);
    light.target.position.set(0, 6, 25);
    light.position.copy(light.target.position).addScaledVector(picture.sunDir, 200);
    const c = light.shadow.camera;
    Object.assign(c, { left: -reach, bottom: -reach, right: reach, top: reach, near: 1, far: 400 });
    c.updateProjectionMatrix();
    scene.add(light, light.target);
  }
  Object.assign(near.shadow, NEAR_SHADOW_FILTER);
  sun.shadow.bias = -0.0001;
  sun.shadow.normalBias = 0.08;
  picture.shadowsKept = true;
  function draw(dt: number, player: readonly number[]) {
    if ('time' in picture) picture.time += dt;
    picture.playerAt(player[0], player[1], player[2], true);
    picture.light(sun, sky, dt, near);
    updateCloudPaint(picture, style, renderer.getPixelRatio());
    picture.render(dt);
  }
  return { picture, ready, draw };
}

function webGLPark(renderer: T.WebGLRenderer, scene: T.Scene, camera: T.PerspectiveCamera) {
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  scene.background = new T.Color(0x94d4ed);
  scene.fog = new T.FogExp2(0xb8dfed, 0.012);
  const sun = new T.DirectionalLight(0xffedce, 2.08);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(2048);
  Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 1, far: 80 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0001;
  sun.shadow.normalBias = 0.012;
  scene.add(sun, sun.target, new T.HemisphereLight(0xd7efff, 0xffdeca, 1.95));
  const direction = new T.Vector3(19, 26, -14);
  function draw(_dt: number, player: readonly number[]) {
    sun.target.position.fromArray(player);
    sun.position.copy(sun.target.position).add(direction);
    renderer.render(scene, camera);
  }
  return { picture: null, ready: undefined, draw };
}
