import * as T from 'three';
import feyUrl from '../../monet/public/characters/fey.glb?url';
import airUrl from '../../monet/public/animations/air.glb?url';
import leapUrl from '../../monet/public/animations/leap.glb?url';
import animationsUrl from '../../monet/public/animations/iglesias.glb?url';
import { ActionSounds } from '../src/actionSounds';
import { ChaseCamera } from '../src/camera';
import { Character } from '../src/character';
import { areas, courseGeometry, courseWorld } from '../src/course';
import { courseView } from '../src/courseView';
import { Flyer, PHYSICS_STEP as STEP } from '../src/flight';
import { connectedPads, Gamepads, heldControls } from '../src/input';
import { layout } from '../src/mobile';
import { CitySolid } from '../src/solid';
import { Sound } from '../src/sound';
import { stick, track } from '../src/touch';

const el = (id: string) => document.getElementById(id)!;
const canvas = el('game') as HTMLCanvasElement;
const requestedArea = new URLSearchParams(location.search).get('area');
const startArea = Math.max(0, areas.findIndex(area => area.id === requestedArea));
const keys = new Set<string>(), pads = new Gamepads();
const sound = new Sound(import.meta.env.BASE_URL), actions = new ActionSounds(sound);

async function parkRenderer() {
  if (navigator.gpu && new URLSearchParams(location.search).get('renderer') !== 'webgl') {
    // The park uses stock materials. Three can translate them and select its
    // WebGL backend if the browser has no suitable adapter.
    const { WebGPURenderer } = await import('three/webgpu');
    const renderer = new WebGPURenderer({ canvas, antialias: true });
    await renderer.init();
    canvas.dataset.renderer = 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl';
    return renderer;
  }
  canvas.dataset.renderer = 'webgl';
  return new T.WebGLRenderer({ canvas, antialias: true });
}

async function start() {
  const renderer = await parkRenderer();
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(53, 1, 0.05, 380);
  const chase = new ChaseCamera();
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  function resize() {
    renderer.setPixelRatio(Math.min(layout ? 1.25 : 1.75, devicePixelRatio));
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener('resize', resize);
  const fey = new Character();
  await Promise.all([CitySolid.ready,
    fey.load(feyUrl, animationsUrl, leapUrl, airUrl, import.meta.env.BASE_URL + 'animations/moves.glb')]);
  // Keep the skinned materials and maps without the city's atmosphere hooks.
  for (const actor of [fey.root, fey.wings]) {
    actor.traverse(m => {
      if (m instanceof T.Mesh) {
        m.material = m.material.clone();
        m.castShadow = m.receiveShadow = true;
      }
    });
    scene.add(actor);
  }
  const parts = courseGeometry();
  const light = courseView(scene, parts);
  const world = courseWorld(parts);
  const flyer = new Flyer(world);
  let selected = startArea;
  flyer.hip = fey.hipHeight;
  flyer.walkSpeed = fey.pace.walk;
  flyer.runSpeed = fey.pace.run;
  flyer.sprintSpeed = fey.pace.sprint;
  Object.assign(window, { soar: { world, flyer, fey, camera, scene } });

  const orbit = { yaw: 0, pitch: 0.36 };
  let zoom = 1, climbPitch = 0, slideDrop = 0, snap = true, paused = false;
  let jump = false, walk = false, melee = false, muted = false;
  let spawn = flyer.spawnId, lastHelp = '';
  const links = areas.map((area, index) => {
    const a = document.createElement('a');
    a.href = '?area=' + area.id;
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
    links.forEach((a, n) => { if (n === i) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current'); });
    history.replaceState(null, '', i ? links[i].href : location.pathname);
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
  el('launch').onclick = launch;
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
    if (!e.repeat) { sound.unlock(); key(e.code); }
  });
  window.addEventListener('keyup', e => keys.delete(e.code));
  window.addEventListener('blur', () => { keys.clear(); jump = melee = false; });
  window.addEventListener('pointerdown', () => sound.unlock());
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
  function hud() {
    el('launch').hidden = !canLaunch();
    const state = flyer.wall ? 'Climbing' : flyer.climb?.lower ? 'Lowering' : flyer.climb ? 'Pull-up' : flyer.mode === 'flying' ? 'Flying'
      : flyer.mode === 'air' ? 'Airborne' : flyer.sliding ? 'Sliding' : flyer.crouch > 0.5 ? 'Crouching' : 'On foot';
    el('speed').textContent = Math.hypot(...flyer.vel).toFixed(1);
    el('state').textContent = state;
    el('stamina').ariaValueNow = String(Math.round(flyer.stamina * 100));
    el('stamina').firstElementChild!.setAttribute('style', 'transform:scaleX(' + flyer.stamina + ')');
    const stance = flyer.wall ? 'Let go' : flyer.sliding || flyer.crouch > 0.5 ? 'Stand' : flyer.canSlide ? 'Slide' : 'Crouch';
    const id = state + stance + (flyer.canOpenSuit ? 'glide' : '');
    if (lastHelp === id) return;
    lastHelp = id;
    const jumpAction = flyer.wall ? 'Leap' : flyer.mode === 'flying' ? 'Hold to catch' : flyer.canOpenSuit ? 'Glide' : 'Jump';
    el('jump').textContent = jumpAction;
    el('drop').textContent = stance;
    const help = [['WASD', flyer.wall ? 'Climb' : 'Move'], ['Space', jumpAction],
      ...(flyer.wall ? [['S + Space', 'Kick off']] : [['Shift', 'Sprint']]), ['C', stance], ['Drag', 'Look']];
    el('keys').innerHTML = help.map(([k, label]) => '<span><kbd>' + k + '</kbd>' + label + '</span>').join('');
  }
  let clock = performance.now(), acc = 0;
  function frame(now: number) {
    const dt = Math.min(0.1, Math.max(0, now - clock) / 1000);
    clock = now;
    const pad = pads.poll(connectedPads());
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
        if (flyer.spawnId !== spawn) {
          spawn = flyer.spawnId;
          orbit.yaw = flyer.yaw;
          const area = areas[selected].id;
          orbit.pitch = flyer.mode === 'flying' ? 0.17 : area === 'bowl' || area === 'flight' ? 0.41 : area === 'ridge' ? 0.12 : 0.24;
          snap = true;
        }
        jump = melee = false;
        acc -= STEP;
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
      light(aim);
      hud();
      renderer.render(scene, camera);
    }
    requestAnimationFrame(frame);
  }
  frame(clock);
  el('loading').hidden = true;
}
start().catch(error => {
  el('loading').textContent = 'Could not load the park. Reload to try again.';
  console.error(error);
});
