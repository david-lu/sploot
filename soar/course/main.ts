import { targetBudgetRatio } from '../src/frameSettings';
import * as T from 'three';
import feyUrl from '../../monet/public/characters/fey.glb?url';
import airUrl from '../../monet/public/animations/air.glb?url';
import leapUrl from '../../monet/public/animations/leap.glb?url';
import animationsUrl from '../../monet/public/animations/iglesias.glb?url';
import { ActionSounds } from '../src/actionSounds';
import { ChaseCamera } from '../src/camera';
import { Character } from '../src/character';
import { areas, courseGeometry, courseWorld } from '../src/course';
import { coursePicture } from '../src/coursePicture';
import { courseView } from '../src/courseView';
import { staticModels } from '../engine/instances';
import { fallback } from '../engine/device';
import { renderBackend } from '../src/renderBackend';
import { Flyer, PHYSICS_STEP as STEP } from '../src/flight';
import { controlHints, movementHints, movementState, playerHud, setReadout } from '../src/hud';
import { connectedPads, Gamepads, heldControls } from '../src/input';
import { layout } from '../src/mobile';
import { CitySolid } from '../src/solid';
import { Sound } from '../src/sound';
import { stick, track } from '../src/touch';

const el = (id: string) => document.getElementById(id)!;
const query = new URLSearchParams(location.search);
const requestedArea = query.get('area');
const startArea = Math.max(0, areas.findIndex(area => area.id === requestedArea));
const keys = new Set<string>(), pads = new Gamepads();
const sound = new Sound(import.meta.env.BASE_URL), actions = new ActionSounds(sound);

async function start() {
  const placeholder = el('game') as HTMLCanvasElement;
  const backend = await renderBackend(query, placeholder);
  const { gpu, gpuFailure, renderer, rendererName } = backend;
  const canvas = renderer.domElement;
  canvas.dataset.renderer = rendererName.toLowerCase();
  if (gpu) {
    canvas.id = placeholder.id;
    canvas.ariaLabel = placeholder.ariaLabel;
    placeholder.replaceWith(canvas);
    gpu.device.pushErrorScope('validation');
  }
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(53, 1, 0.05, 380);
  const chase = new ChaseCamera();
  const parkReady = coursePicture(backend, scene, camera);
  let resized = false;
  function resize() {
    const limit = gpu ? Math.min(gpu.device.limits.maxTextureDimension2D / Math.max(innerWidth, innerHeight),
      targetBudgetRatio(innerWidth, innerHeight, false, (layout ? 160 : 1408) * 1024 ** 2)) : 1.75;
    const ratio = Math.min(layout ? 1.25 : 2, devicePixelRatio, limit);
    renderer.setDrawingBufferSize(innerWidth, innerHeight, ratio);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    resized = true;
  }
  resize();
  window.addEventListener('resize', resize);
  const fey = new Character();
  const actors = [fey.root, fey.wings];
  const model = fey.load(feyUrl, animationsUrl, leapUrl, airUrl, import.meta.env.BASE_URL + 'animations/moves.glb');
  // Prepare wind and action sounds during loading so the first input only starts playback.
  sound.prepare();
  const park = await parkReady;
  await Promise.all([CitySolid.ready, park.ready, model]);
  // The basic WebGL fallback has no city uniforms. Keep the original
  // charcoal materials registered with the native renderer.
  if (!park.picture) for (const actor of actors) {
    actor.traverse(m => {
      if (m instanceof T.Mesh) {
        m.material = m.material.clone();
        m.castShadow = m.receiveShadow = true;
      }
    });
  }
  const parts = courseGeometry();
  courseView(scene, parts, !park.picture);
  if (park.picture && 'setRayScene' in park.picture) park.picture.setRayScene(staticModels(scene));
  else park.picture?.prepareScenery(scene);
  scene.add(...actors);
  park.picture?.playerShadow(actors);
  park.picture?.prepareShaders([scene]);
  const world = courseWorld(parts);
  const flyer = new Flyer(world);
  let selected = startArea;
  flyer.hip = fey.hipHeight;
  flyer.walkSpeed = fey.pace.walk;
  flyer.runSpeed = fey.pace.run;
  flyer.sprintSpeed = fey.pace.sprint;
  Object.assign(window, { soar: { world, flyer, fey, camera, scene, renderer, picture: park.picture, gpuFailure } });

  const orbit = { yaw: 0, pitch: 0.36 };
  let zoom = 1, climbPitch = 0, slideDrop = 0, snap = true, paused = false;
  let jump = false, walk = false, melee = false, muted = false;
  const hud = playerHud(flyer, el('hud'), el('banner'));
  const speed = el('speed'), state = el('state'), launchButton = el('launch');
  let spawn = flyer.spawnId, lastHelp = '', padHints = false, hudClock = 1;
  const links = areas.map((area, index) => {
    const a = document.createElement('a');
    const url = new URL(location.href);
    if (index) url.searchParams.set('area', area.id);
    else url.searchParams.delete('area');
    a.href = url.href;
    a.innerHTML = '<kbd>' + (index + 1) + '</kbd><span>' + area.title + '</span>';
    a.title = area.title;
    a.ariaLabel = 'Go to ' + area.title;
    a.onclick = e => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault(); a.blur(); retry(index);
    };
    document.querySelector('nav')!.append(a);
    return a;
  });
  function retry(i = selected) {
    selected = i;
    flyer.checkpoint = areas[i];
    flyer.respawn();
    hud.reset();
    hudClock = 1;
    links.forEach((a, n) => { if (n === i) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current'); });
    history.replaceState(null, '', links[i].href);
    keys.clear(); jump = melee = false;
    sound.reset();
    if (paused) pause();
  }
  function pause() {
    paused = !paused;
    el('resume').hidden = !paused;
    el('pause').ariaLabel = paused ? 'Resume' : 'Pause';
    sound.pause(paused);
    keys.clear(); jump = melee = false;
  }
  retry();
  el('retry').onclick = () => retry();
  el('pause').onclick = el('resume').onclick = pause;
  for (const button of document.querySelectorAll('button')) button.addEventListener('click', () => button.blur());
  function canLaunch() {
    const [x, y, z] = flyer.pos;
    return flyer.mode === 'ground' && y > 19 && z > 61 && Math.abs(x) < 8;
  }
  function launch() {
    if (!paused && canLaunch()) flyer.placeAt([0, 20.5, 62], Math.PI, true, [0, -1.5, -24]);
  }
  launchButton.onclick = launch;
  function key(code: string) {
    if (code === 'Escape') return pause();
    if (code === 'KeyR') return retry();
    if (code === 'KeyT') return retry(0);
    const area = code.startsWith('Digit') ? Number(code.slice(5)) - 1 : -1;
    if (areas[area]) return retry(area);
    if (code === 'KeyM') { muted = !muted; sound.set(!muted, 0.8); }
    if (paused) return;
    keys.add(code);
    if (code === 'Space') jump = true;
    if (code === 'KeyC') flyer.toggleCrouch();
    if (code === 'CapsLock') walk = !walk;
    if (code === 'KeyE') launch();
    if (code === 'KeyF') melee = true;
  }
  window.addEventListener('keydown', e => {
    if (e.metaKey || e.altKey || e.ctrlKey || (e.code === 'Space' && e.target instanceof HTMLButtonElement)) return;
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    if (!e.repeat) { padHints = false; sound.unlock(); key(e.code); }
  });
  window.addEventListener('keyup', e => keys.delete(e.code));
  window.addEventListener('blur', () => { keys.clear(); jump = melee = false; });
  window.addEventListener('pointerdown', () => { padHints = false; sound.unlock(); });
  const look = (dx: number, dy: number) => {
    if (paused) return;
    orbit.yaw -= dx; orbit.pitch = T.MathUtils.clamp(orbit.pitch + dy, -1.1, 1.3);
  };
  canvas.onpointerdown = e => canvas.setPointerCapture(e.pointerId);
  canvas.onpointermove = e => {
    if (canvas.hasPointerCapture(e.pointerId)) look(e.movementX * 0.006, e.movementY * 0.006);
  };
  canvas.onwheel = e => { zoom = T.MathUtils.clamp(zoom * Math.exp(e.deltaY * 0.001), 0.55, 2); };
  const mobile = el('mobile');
  const move = layout ? stick(mobile, 'Move') : null;
  if (move) {
    mobile.hidden = false;
    for (const [id, code] of [['jump', 'Space'], ['drop', 'KeyC'], ['sprint', 'ShiftLeft']]) {
      track(el(id), () => key(code), undefined, () => keys.delete(code));
    }
  }
  function updateHud(dt: number) {
    const launchHidden = !canLaunch();
    if (launchButton.hidden !== launchHidden) launchButton.hidden = launchHidden;
    if ((hudClock += dt) >= 0.1 || hud.modeChanged) {
      hudClock = 0;
      hud.meters();
      setReadout(speed, Math.hypot(...flyer.vel).toFixed(1));
      setReadout(state, movementState(flyer, padHints ? 'pad' : move ? 'touch' : 'keys',
        walk && !keys.has('ShiftLeft') && !keys.has('ShiftRight')));
    }
    hud.update(dt);
    const flying = flyer.mode === 'flying';
    const stance = flyer.wall ? 'Let go' : flyer.sliding || flyer.crouch > 0.5 ? 'Stand' : flyer.canSlide ? 'Slide' : 'Crouch';
    const jumpAction = flyer.wall ? 'Leap' : flying ? 'Brake' : flyer.canOpenSuit ? 'Glide' : 'Jump';
    const id = stance + jumpAction + padHints + flyer.mode;
    if (lastHelp === id) return;
    lastHelp = id;
    el('jump').textContent = jumpAction;
    el('drop').textContent = flying ? 'Pitch' : stance;
    launchButton.querySelector('kbd')!.textContent = padHints ? 'Y/△' : 'E';
    el('retry').querySelector('kbd')!.textContent = padHints ? 'D-pad ←' : 'R';
    const hints = padHints ? movementHints.pad : movementHints.keys;
    controlHints(el('keys'), flyer.wall ? hints.wall : flying ? hints.flying : padHints
      ? [['LS', 'Move'], ['RT/R2', 'Sprint'], ['A/×', jumpAction], ['B/○', stance], ['RS', 'Look']]
      : [['WASD', 'Move'], ['Shift', 'Sprint'], ['Space', jumpAction], ['C', stance], ['Drag', 'Look']]);
  }
  let clock = performance.now(), acc = 0;
  function frame(now: number) {
    const dt = Math.min(0.1, Math.max(0, now - clock) / 1000);
    clock = now;
    const pad = pads.poll(connectedPads());
    if (!pad) padHints = false;
    else if (pad.active && !padHints) { padHints = true; sound.unlock(); }
    if (pad?.pause) pause();
    if (!paused) {
      if (pad?.respawn) retry();
      if (pad?.tower) retry(0);
      if (pad?.crouch) flyer.toggleCrouch();
      if (pad?.jump) jump = true;
      if (pad?.interact) launch();
      if (pad?.melee) melee = true;
      if (pad) look(pad.lookX * dt * 3, pad.lookY * dt * 2);
      const held = heldControls(keys, pad, { walk });
      if (move && (move.state.x || move.state.y)) {
        held.moveRight = move.state.x; held.moveForward = -move.state.y;
      }
      acc += dt;
      while (acc >= STEP) {
        const before = flyer.mode, wallYaw = flyer.climbHeading, climbing = flyer.climbing;
        flyer.step({ ...held, jump, melee, cameraYaw: orbit.yaw }, STEP);
        actions.step(flyer, before, jump, STEP);
        // Look up for a climb from below. A descent keeps the roof view
        // as its starting point, including when she settles on the wall.
        if (!climbing && flyer.climbing) climbPitch = flyer.climb?.lower ? 0 : 0.26;
        chase.followClimb(orbit, flyer, wallYaw);
        jump = melee = false;
        acc -= STEP;
      }
      if (flyer.spawnId !== spawn) {
        spawn = flyer.spawnId;
        orbit.yaw = flyer.yaw;
        const area = areas[selected].id;
        orbit.pitch = flyer.mode === 'flying' ? 0.17 : area === 'bowl' || area === 'flight' ? 0.41 : area === 'ridge' ? 0.12 : 0.24;
        snap = true;
      }
      const alpha = flyer.renderAlpha = acc / STEP;
      const p = flyer.renderPos = new T.Vector3(...flyer.prevPos).lerp(new T.Vector3(...flyer.pos), alpha).toArray();
      fey.update(flyer, dt);
      actions.stride(flyer, fey);
      // Follow the drop over the last stride, then ease up with the push-off.
      slideDrop = snap ? 0 : T.MathUtils.damp(slideDrop, flyer.sliding ? 0.48 : 0, 6, dt);
      const aim = new T.Vector3(...p); aim.y += 0.32 - slideDrop;
      const { yaw, pitch } = orbit;
      const angle = pitch - (flyer.climbing ? climbPitch : 0);
      const dir = new T.Vector3(Math.sin(yaw) * Math.cos(angle), -Math.sin(angle), Math.cos(yaw) * Math.cos(angle));
      const want = aim.clone().addScaledVector(dir, -5.1 * zoom);
      if (snap) chase.reset(want);
      camera.lookAt(chase.follow(world, aim, want, camera.position, snap ? 1 : 1 - Math.exp(-15 * dt), dt,
        flyer.mode === 'ground' ? p[1] - flyer.hip : undefined, flyer));
      snap = false;
      updateHud(dt);
    }
    if (!paused || resized) {
      resized = false;
      park.draw(paused ? 0 : dt, flyer.renderPos ?? flyer.pos);
    }
  }
  frame(clock);
  if (gpu) {
    const error = await gpu.device.popErrorScope();
    if (error) return fallback('WebGPU startup validation • ' + error.message);
  }
  clock = performance.now();
  requestAnimationFrame(function animate(now) {
    frame(now);
    requestAnimationFrame(animate);
  });
  el('loading').hidden = true;
}
start().catch(error => {
  el('loading').textContent = 'Could not load the park. Reload to try again.';
  console.error(error);
});
