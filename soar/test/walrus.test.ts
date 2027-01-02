import { describe, expect, it, onTestFinished } from 'vitest';
import {
  type Camera, Group, type Material, Mesh, OrthographicCamera, PerspectiveCamera, Quaternion,
  Raycaster, Scene, SkinnedMesh, Vector3, type Vector4, type WebGLRenderer,
} from 'three';
import { ChaseCamera } from '../src/camera';
import { Flyer } from '../src/flight';
import { BOARD, boardingPath, landingPath, WHISTLE } from '../src/mounting';
import { Gunners } from '../src/npcs';
import { CitySolid } from '../src/solid';
import { FAST_SWIM, RIDER_DROP, SWIM_SPEED } from '../src/walrus';
import { setWalrusDetail } from '../src/walrusDetail';
import { WalrusView } from '../src/walrusView';
import type { World } from '../src/world';
import { useCharacter } from './character';
import { DT, empty, flying, keys, run } from './helpers';

const world: World = { ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } };

function call(f: Flyer) {
  f.step(keys({ summon: true }), DT);
  run(f, 3.2);
  expect(f.walrus?.arriving).toBe(false);
}

function aboard(w = world) {
  const f = new Flyer(w);
  call(f);
  expect(f.mode).toBe('ground');
  expect(f.canMount).toBe(true);
  f.step(keys({ jump: true }), DT);
  run(f, 1.6, keys({ brake: true }));
  expect(f.mode).toBe('mounted');
  expect(f.pos).toEqual(f.walrus!.seat);
  // Standard heading so tests can drive toward a particular wall.
  f.walrus!.yaw = f.yaw = 0;
  return f;
}

describe('sky walrus', () => {
  it('joins the face and all four flippers to one closed skin', () => {
    const meshes: Mesh[] = [];
    new WalrusView().traverse(part => {
      if (part instanceof Mesh && part.layers.isEnabled(0)) meshes.push(part);
    });
    expect(meshes).toHaveLength(1);
    expect(meshes[0]).toBeInstanceOf(SkinnedMesh);
    const { index, attributes } = meshes[0].geometry;
    const count = attributes.position.count;
    const neighbours = Array.from({ length: count }, () => [] as number[]);
    const edges = new Set<number>();
    for (let i = 0; i < index!.count; i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = index!.getX(i + j), b = index!.getX(i + (j + 1) % 3);
        neighbours[a].push(b);
        edges.add(a * count + b);
      }
    }
    // Each directed edge occurs once and has an opposite face.
    expect(edges.size).toBe(index!.count);
    expect(neighbours.every((row, a) => row.every(b => a !== b && edges.has(b * count + a)))).toBe(true);
    // Merging disconnected shapes into one draw would also pass the edge check.
    const reached = new Set([0]);
    for (const a of reached) for (const b of neighbours[a]) reached.add(b);
    expect(reached.size).toBe(count);
  });

  it('shares a closed skin across camera distances and shadow tiles without rebuilding it', async () => {
    const view = new WalrusView();
    const body = view.children.find((part): part is SkinnedMesh => part instanceof SkinnedMesh)!;
    const caster = body.children[0] as SkinnedMesh;
    const geometry = body.geometry, full = geometry.index!.count;
    const original = geometry.index!.array;
    const fs = await import(/* @vite-ignore */ 'node:fs' as string);
    const data = new Uint8Array(fs.readFileSync('public/characters/walrus-lods.bin'));
    setWalrusDetail(body, caster, data.buffer.slice(0, 16));
    expect(geometry.index!.array).toBe(original);
    setWalrusDetail(body, caster, data.buffer, () => view.fullDetail);
    const index = geometry.index!;
    expect(caster.geometry).toBe(geometry);
    expect(caster.skeleton).toBe(body.skeleton);
    expect(caster.morphTargetInfluences).toBe(body.morphTargetInfluences);
    expect(index.array.subarray(0, full).every((id, i) => id === original[i])).toBe(true);

    const scene = new Scene(), group = new Group();
    const renderer = { getCurrentViewport: (v: Vector4) => v.set(0, 0, 1024, 1024) } as WebGLRenderer;
    function draw(mesh: SkinnedMesh, camera: Camera) {
      const args = [renderer, scene, camera, geometry, mesh.material as Material, group] as const;
      mesh.onBeforeRender(...args);
      const { start, count } = geometry.drawRange;
      mesh.onAfterRender(...args);
      expect(geometry.index).toBe(index);
      expect(geometry.drawRange).toEqual({ start: 0, count: full });
      return { start, count };
    }
    const close = draw(body, new PerspectiveCamera(60, 1));
    const medium = draw(caster, new OrthographicCamera(-14, 14, 14, -14));
    const distant = draw(caster, new OrthographicCamera(-70, 70, 70, -70));
    expect(close).toEqual({ start: 0, count: full });
    expect(medium.count).toBeLessThan(full / 2);
    expect(distant.count).toBeLessThan(medium.count);
    const farCamera = new PerspectiveCamera(60, 1);
    farCamera.position.z = 100;
    farCamera.updateMatrixWorld();
    expect(draw(body, farCamera)).toEqual(distant);
    view.fullDetail = true;
    expect(draw(body, farCamera)).toEqual(close);
    expect(draw(caster, new OrthographicCamera(-70, 70, 70, -70))).toEqual(close);
    view.fullDetail = false;
    expect(draw(body, farCamera)).toEqual(distant);
    for (const { start, count } of [medium, distant]) {
      const ids = index.array.subarray(start, start + count);
      const n = geometry.attributes.position.count, edges = new Set<number>();
      expect(count).toBeGreaterThan(0);
      expect(ids.every(id => id < n)).toBe(true);
      for (let i = 0; i < count; i += 3) for (let k = 0; k < 3; k++) {
        edges.add(ids[i + k] * n + ids[i + (k + 1) % 3]);
      }
      expect(edges.size).toBe(count);
      expect([...edges].every(e => edges.has((e % n) * n + Math.floor(e / n)))).toBe(true);
    }
  });

  it('rounds the back across the seat and rises into the neck under her palms', () => {
    const view = new WalrusView();
    view.updateMatrixWorld();
    const top = (z: number, x = 0) => {
      const ray = new Raycaster(new Vector3(x, 1, z), new Vector3(0, -1, 0));
      return ray.intersectObject(view)[0].point.y;
    };
    for (const x of [-.2, .2]) expect(top(0)).toBeGreaterThan(top(0, x) + .04);
    const seat = top(0), shoulder = top(.36), neck = top(.5), brow = top(.72);
    expect(shoulder).toBeGreaterThan(seat + .04);
    expect(neck).toBeGreaterThan(shoulder);
    expect(neck).toBeGreaterThan(brow + .015);
  });

  function faceDepth() {
    const view = new WalrusView();
    view.updateMatrixWorld();
    return (x: number, y: number) => {
      // Sample the face in model space, independent of the seated hip height.
      const ray = new Raycaster(new Vector3(x, y + RIDER_DROP, 3), new Vector3(0, 0, -1));
      return ray.intersectObject(view)[0]?.point.z;
    };
  }

  it('rounds both muzzle pads into the cheeks and leaves a soft centre crease', () => {
    const front = faceDepth();
    const centre = front(0, -.76);
    for (const side of [-1, 1]) {
      const pad = front(.2 * side, -.76);
      expect(pad).toBeGreaterThan(centre + .12);
      expect(front(.04 * side, -.76) - centre).toBeLessThan(.05);
      // On a rounded pad, the surface recedes evenly on all four sides.
      const rim = [
        front(.2 * side, -.62), front(.2 * side, -.9),
        front(.08 * side, -.76), front(.32 * side, -.76),
      ];
      expect(Math.min(...rim)).toBeGreaterThan(1.4);
      expect(Math.max(...rim) - Math.min(...rim)).toBeLessThan(.025);
      expect(pad).toBeGreaterThan(Math.max(...rim) + .03);
      expect(pad).toBeGreaterThan(front(.2 * side, -.92) + .08);
    }
  });

  it('fills out the chin and slopes smoothly back into the chest', () => {
    const front = faceDepth();
    for (const x of [-.08, 0, .08]) {
      const chin = front(x, -1.02);
      const throat = front(x, -1.09);
      expect(chin).toBeGreaterThan(1.16);
      expect(front(x, -.96)).toBeGreaterThan(chin + .04);
      expect(chin).toBeGreaterThan(throat + .08);
      expect(throat).toBeGreaterThan(front(x, -1.16) + .08);
    }
  });

  it('keeps both tusks in narrow C-shaped arcs that curl back towards the face', () => {
    const front = faceDepth();
    const mouth = front(0, -.90);
    const chin = front(0, -.97);
    for (const side of [-1, 1]) {
      const lip = front(.2 * side, -.88);
      const root = front(.2 * side, -.96);
      expect(root).toBeLessThan(lip);
      expect(root).toBeGreaterThan(mouth + .05);
      // The first part of the tusk bows behind the chord from the lip
      // to the bend, then turns forward under the muzzle.
      const bend = front(.2 * side, -1.14);
      expect(front(.2 * side, -1.05)).toBeLessThan((root + bend) / 2 - .006);
      const shaft = front(.28 * side, -1.225);
      expect(shaft).toBeGreaterThan(lip + .025);
      expect(shaft).toBeGreaterThan(chin + .08);
      const tip = front(.46 * side, -.88);
      expect(tip).toBeGreaterThan(shaft + .25);
      expect(front(.46 * side, -1)).toBeGreaterThan(tip + .01);
      expect(front(.54 * side, -1)).toBeLessThan(1);
    }
    expect(front(0, -1.16)).toBeLessThan(1);
  });

  it('allows one successful whistle per ten seconds even if the walrus disappears', () => {
    const f = new Flyer(world);
    f.step(keys({ summon: true }), DT);
    expect(f.walrusCooldown).toBe(10);
    const first = f.walrus;
    run(f, 4);
    f.step(keys({ summon: true }), DT);
    expect(f.walrus).toBe(first);
    expect(f.canMount).toBe(true);
    f.walrus = null;
    run(f, 6 - 3 * DT);
    f.step(keys({ summon: true }), DT);
    expect(f.walrus).toBeNull();
    f.step(keys({ summon: true }), DT);
    expect(f.walrus).not.toBeNull();
    expect(f.walrusCooldown).toBe(10);
  });

  it('lets her whistle again on the first step after respawning', () => {
    const f = aboard();
    expect(f.walrusCooldown).toBeGreaterThan(0);
    f.respawn();
    expect(f.walrus).toBeNull();
    expect(f.walrusCooldown).toBe(0);
    expect(f.canSummon).toBe(true);
    f.step(keys({ summon: true }), DT);
    expect(f.walrus).not.toBeNull();
    expect(f.walrusCooldown).toBe(10);
  });

  it('keeps him nearby or on camera and dismisses him as soon as both conditions end', () => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!, [x, y, z] = w.seat;
    const outside = () => false;
    f.pos = [x, y + 60, z];
    expect(w.leftBehind(f, outside)).toBe(false);
    f.pos[1] += 0.1;
    expect(w.leftBehind(f, outside)).toBe(true);
    f.pos = [x + 350, y, z];
    expect(w.leftBehind(f, () => true)).toBe(false);
    const view = new WalrusView();
    view.update(f);
    expect(view.visible).toBe(true);
    expect(w.leftBehind(f, outside)).toBe(true);
  });

  it('lets a distant recall finish if Fey looks away during the swim', () => {
    const f = new Flyer(world);
    call(f);
    run(f, f.walrusCooldown);
    f.pos[0] += 90;
    f.step(keys({ summon: true, inView: () => true }), DT);
    const w = f.walrus!;
    expect(w.arriving).toBe(true);
    expect(w.leftBehind(f, () => false)).toBe(false);
    run(f, 6.1);
    expect(f.canMount).toBe(true);
  });

  it('swims in slowly from outside the view and banks onto the roof', () => {
    const f = new Flyer(world);
    f.step(keys({ summon: true, inView: p => p[0] < 10 }), DT);
    const w = f.walrus!;
    expect(w.seat[0]).toBeGreaterThan(10);
    expect(f.canMount).toBe(false);
    let bank = 0, pitch = 0;
    for (let i = 0; i < 240; i++) {
      f.step(keys(), DT);
      expect(Math.hypot(...w.velocity)).toBeLessThan(23);
      bank = Math.max(bank, Math.abs(w.bank));
      pitch = Math.max(pitch, Math.abs(w.pitch));
    }
    expect(w.arriving).toBe(true);
    expect(bank).toBeGreaterThan(0.09);
    expect(pitch).toBeGreaterThan(0.05);
    run(f, 1.2);
    expect(f.canMount).toBe(true);
    expect(f.mode).toBe('ground');
  });

  it('accelerates over several strokes, coasts and holds altitude at rest', () => {
    const f = aboard(), mount = f.walrus;
    f.step(keys({ summon: true }), DT);
    expect(f.walrus).toBe(mount);
    run(f, 0.5, keys({ forward: true, rise: true }));
    expect(f.vel[2]).toBeGreaterThan(3);
    expect(f.vel[2]).toBeLessThan(10);
    run(f, 3, keys({ forward: true, rise: true }));
    expect(f.vel[2]).toBeCloseTo(SWIM_SPEED, 1);
    expect(f.pos[1]).toBeGreaterThan(20);
    run(f, 2.8, keys({ sink: true, forward: true, shift: true }));
    expect(f.vel[2]).toBeCloseTo(47.6, 1);
    expect(f.vel[1]).toBeLessThan(-10);
    run(f, 0.65);
    expect(f.vel[2]).toBeGreaterThan(0.4 * FAST_SWIM);
    run(f, 3);
    const at = [...f.pos];
    run(f, 1);
    expect(f.pos).toEqual(at);
    expect(f.vel).toEqual([0, 0, 0]);
  });

  it.each([[false, 25.6], [true, 38.08]] as const)(
    'climbs and dives at the same speed (boost %s) and coasts to a hover', (shift, top) => {
      const f = aboard();
      run(f, 0.5, keys({ rise: true, shift }));
      expect(f.vel[1]).toBeCloseTo(12);
      run(f, 3, keys({ rise: true, shift }));
      expect(f.vel[1]).toBeCloseTo(top);
      run(f, 0.5, keys({ sink: true, shift }));
      expect(f.vel[1]).toBeLessThan(0);
      run(f, top / 24, keys({ sink: true, shift }));
      expect(f.vel[1]).toBeCloseTo(-top);
      run(f, 0.25);
      expect(f.vel[1]).toBeLessThan(-top / 2);
      run(f, 2);
      expect(f.vel[1]).toBe(0);
      expect(f.pos[1]).toBeGreaterThan(3);
    });

  it.each([{ forward: true }, { back: true }, { left: true }, { right: true }, { forward: true, left: true }])(
    'moves in the same direction as walking with a rotated camera and %o', input => {
      const f = aboard(), walker = new Flyer(world);
      const c = keys({ ...input, cameraYaw: 1.2 });
      run(walker, 1, c);
      run(f, 3.5, c);
      const speed = Math.hypot(walker.vel[0], walker.vel[2]);
      expect(speed).toBeGreaterThan(0);
      expect(f.vel[0]).toBeCloseTo(SWIM_SPEED * walker.vel[0] / speed);
      expect(f.vel[2]).toBeCloseTo(SWIM_SPEED * walker.vel[2] / speed);
      expect(f.vel[1]).toBe(0);
      expect(Math.sin(f.yaw)).toBeCloseTo(walker.vel[0] / speed, 2);
      expect(Math.cos(f.yaw)).toBeCloseTo(walker.vel[2] / speed, 2);
    });

  it('moves sideways immediately and eases out of the bank even with the key held', () => {
    const f = aboard(), w = f.walrus!;
    run(f, 0.25, keys({ right: true }));
    expect(f.vel[0]).toBeLessThan(-2);
    expect(f.vel[2]).toBeCloseTo(0);
    expect(w.yaw).toBeGreaterThan(-0.4);
    expect(w.steer).toBeLessThan(-0.5);
    run(f, 0.5, keys({ right: true }));
    expect(w.yaw).toBeLessThan(-0.85);
    expect(w.bank).toBeGreaterThan(0.16);
    run(f, 2, keys({ right: true }));
    expect(w.yaw).toBeCloseTo(-Math.PI / 2, 2);
    expect(w.bank).toBeCloseTo(0, 2);
    expect(w.pitch).toBeCloseTo(0, 2);
  });

  it('tracks a moving camera while swimming, then coasts on the same line during free look', () => {
    const f = aboard();
    run(f, 1, keys({ forward: true }));
    run(f, 1.5, keys({ forward: true, cameraYaw: Math.PI / 2 }));
    expect(f.vel[0]).toBeGreaterThan(15);
    expect(f.vel[2]).toBeCloseTo(0);
    run(f, 0.5, keys({ cameraYaw: -1 }));
    expect(f.vel[0]).toBeGreaterThan(6);
    expect(f.vel[2]).toBeCloseTo(0);
    run(f, 3);
    const at = [...f.pos], yaw = f.yaw;
    run(f, 1, keys({ cameraYaw: Math.PI }));
    expect(f.pos).toEqual(at);
    expect(f.yaw).toBeCloseTo(yaw);
  });

  it('keeps the view steady at full sideways speed while still easing a pan', () => {
    const chase = new ChaseCamera(), target = new Vector3(0, 100, 0);
    const eye = new Vector3(0, 102, -7), want = eye.clone();
    chase.reset(eye);
    const f = aboard();
    const frame = () => {
      f.renderPos = target.toArray();
      chase.follow(world, target, want, eye, 0.25, 1 / 60, undefined, f);
    };
    frame();
    for (let i = 0; i < 60; i++) {
      target.x -= FAST_SWIM / 60;
      want.x = target.x;
      frame();
    }
    expect(eye.x).toBeCloseTo(target.x);
    want.x += 4;
    frame();
    expect(eye.x - target.x).toBeCloseTo(1);
  });

  it('eases the camera back to the checkpoint when respawning mid-ride', () => {
    const f = aboard(), chase = new ChaseCamera();
    run(f, 2, keys({ right: true, rise: true }));
    const back = new Vector3(0, 2, -7);
    const eye = new Vector3(...f.pos).add(back);
    chase.reset(eye);
    chase.follow(world, new Vector3(...f.pos), eye.clone(), eye, 0.25, 1 / 60, undefined, f);
    const before = eye.clone();
    f.respawn();
    const target = new Vector3(...f.pos), want = target.clone().add(back);
    const aim = chase.follow(world, target, want, eye, 0.25, 1 / 60, 0, f);
    expect(aim.distanceTo(target)).toBeLessThan(1e-6);
    expect(eye.distanceTo(before.lerp(want, 0.25))).toBeLessThan(1e-6);
  });

  it.each([30, 60, 120])('eases into boarding and hopping back down at a steady angle at %i fps', fps => {
    const f = new Flyer(world);
    call(f);
    const dt = 1 / fps, follow = 1 - Math.exp(-20 * dt);
    const chase = new ChaseCamera(), back = new Vector3(0, Math.sin(0.29), -Math.cos(0.29));
    const eye = new Vector3(...f.pos).addScaledVector(back, chase.distance);
    eye.y += chase.lift;
    const velocity = new Vector3();
    chase.reset(eye);
    const frame = (jump = false) => {
      for (let i = 0; i < 120 / fps; i++) f.step(keys({ jump: jump && i === 0 }), DT);
      f.renderPos = f.prevPos;
      chase.frame(f, false, 1, dt);
      const target = new Vector3(...f.renderPos);
      target.y += chase.lift;
      const want = target.clone().addScaledVector(back, chase.distance);
      const before = eye.clone();
      const aim = chase.follow(world, target, want, eye, follow, dt, f.mode === 'ground' ? 0 : undefined, f);
      // A steady angle alone can hide a sudden surge toward or away from her.
      const next = eye.clone().sub(before).divideScalar(dt);
      expect(next.distanceTo(velocity) / dt).toBeLessThan(50);
      velocity.copy(next);
      expect(eye.clone().sub(aim).angleTo(back)).toBeLessThan(0.003);
      expect(aim.distanceTo(target)).toBeLessThan(1.5);
    };
    frame();
    frame(true);
    expect(f.walrus!.entry).toBeDefined();
    for (let i = 0; i < 2 * fps; i++) frame();
    expect(f.mode).toBe('mounted');
    expect(chase.distance).toBeCloseTo(6.7, 2);
    frame(true);
    expect(f.walrus!.departure?.kind).toBe('hop');
    for (let i = 0; i < 1.5 * fps; i++) frame();
    expect(f.mode).toBe('ground');
    expect(chase.rideBlend).toBe(0);
    expect(chase.distance).toBeLessThan(4.7);
  });

  it.each([30, 60, 120])('carries a bank and steering pan through a vertical catch at %i fps', fps => {
    const chase = new ChaseCamera(), camera = new PerspectiveCamera(), aim = new Vector3();
    camera.position.set(0, 6, -0.01);
    camera.lookAt(aim);
    camera.rotateZ(0.48);
    camera.rotateX(-0.15);
    camera.rotateY(-0.3);
    const previous = camera.quaternion.clone();
    for (let i = 0; i <= fps; i++) {
      const angle = i / fps;
      camera.position.set(0, 6 * Math.cos(angle), -6 * Math.sin(angle) - 0.01);
      if (!chase.boardView(camera, aim, i === 0, 1 / fps)) camera.lookAt(aim);
      expect(previous.angleTo(camera.quaternion)).toBeLessThan(i ? 4 / fps : 1e-6);
      previous.copy(camera.quaternion);
    }
    expect(chase.boardView(camera, aim, false, 1 / fps)).toBe(false);
  });

  it('keeps the same ride heading either side of straight down', () => {
    const chase = new ChaseCamera(), camera = new PerspectiveCamera();
    camera.up.set(0, 0, 1);
    for (const z of [-0.01, 0.01]) {
      camera.position.set(0, 6, z);
      camera.lookAt(0, 0, 0);
      const yaw = chase.rideHeading(camera.quaternion, z < 0 ? 0 : Math.PI);
      expect(Math.cos(yaw)).toBeCloseTo(1);
    }
  });

  it.each([1, 0.25])('takes up the swim without surging forward on a wingsuit catch at %s speed', scale => {
    const f = flying(empty, [0, 600, 0], [0, -14, 58]);
    const chase = new ChaseCamera(), dt = 1 / 60;
    const back = new Vector3(0, 14, -58).normalize();
    const eye = new Vector3(...f.pos).addScaledVector(back, 4.2);
    chase.reset(eye);
    let speed = 0;
    let clock = 0;
    for (let i = 0; i < 180 / scale; i++) {
      clock += dt * scale;
      while (clock >= DT) {
        f.step(keys({ summon: !f.walrus }), DT);
        clock -= DT;
      }
      f.renderAlpha = clock / DT;
      f.renderPos = new Vector3(...f.prevPos).lerp(new Vector3(...f.pos), f.renderAlpha).toArray();
      const mounted = f.mode === 'mounted';
      chase.frame(f, !mounted, 1, dt);
      const target = new Vector3(...f.renderPos);
      target.y += chase.lift;
      const want = target.clone().addScaledVector(back, chase.distance);
      const before = eye.clone();
      chase.follow(empty, target, want, eye, 1 - Math.exp(-12 * dt), dt, undefined, f);
      const next = before.distanceTo(eye) / dt;
      if (!mounted) speed = next;
      else if (f.modeTime < 0.12 * scale) expect(Math.abs(next - speed)).toBeLessThan(speed * 0.1);
      else expect(next).toBeLessThan(speed * 1.1);
    }
    expect(f.mode).toBe('mounted');
  });

  it('slows the eye over several frames when flying onto a hovering walrus', () => {
    const waiting = new Flyer(world);
    call(waiting);
    const f = flying(empty, [0.2, 305, -12], [0, -13, 40]);
    const w = f.walrus = waiting.walrus!;
    w.seat = [0, 300, 0];
    w.previous = [...w.seat];
    const chase = new ChaseCamera(), dt = 1 / 60;
    const back = new Vector3(0, 13, -40).normalize();
    const eye = new Vector3(...f.pos).addScaledVector(back, 4.2);
    chase.reset(eye);
    let speed = 0;
    for (let frame = 0; frame < 60; frame++) {
      run(f, dt);
      f.renderPos = f.prevPos;
      f.renderAlpha = 0;
      const target = new Vector3(...f.renderPos), want = target.clone().addScaledVector(back, 4.2);
      const before = eye.clone();
      const aim = chase.follow(empty, target, want, eye, 1 - Math.exp(-12 * dt), dt, undefined, f);
      const next = before.distanceTo(eye) / dt;
      if (f.mode === 'mounted') {
        expect(Math.abs(next - speed)).toBeLessThan(13);
        expect(aim.distanceTo(target)).toBeLessThan(1);
        expect(eye.distanceTo(target)).toBeGreaterThan(3.5);
      }
      speed = next;
    }
    expect(f.mode).toBe('mounted');
  });

  it('carries a fast upward jump through the first frame of wingsuit flight', () => {
    const f = aboard();
    run(f, 2, keys({ rise: true, shift: true }));
    const chase = new ChaseCamera(), back = new Vector3(0, 2, -7);
    const eye = new Vector3(...f.pos).add(back);
    chase.reset(eye);
    for (let i = 0; i < 40; i++) {
      if (i) {
        f.step(keys({ jump: i === 1 }), DT);
        f.step(keys(), DT);
      }
      const target = new Vector3(...f.pos), want = target.clone().add(back);
      const aim = chase.follow(world, target, want, eye, 1 - Math.exp(-20 / 60), 1 / 60, undefined, f);
      expect(eye.clone().sub(aim).angleTo(back)).toBeLessThan(0.003);
      expect(eye.distanceTo(want)).toBeLessThan(0.1);
      if (f.mode === 'flying') break;
      expect(chase.rideBlend).toBe(1);
    }
    expect(f.mode).toBe('flying');
    expect(chase.rideBlend).toBeGreaterThan(0.99);
    expect(chase.rideBlend).toBeLessThan(1);
  });

  it('preserves stick magnitude and supports slow and fast movement while climbing', () => {
    const f = aboard();
    run(f, 2, keys({ moveForward: 0.3, moveRight: 0.4, rise: true }));
    expect(f.vel[0]).toBeCloseTo(-0.4 * SWIM_SPEED);
    expect(f.vel[2]).toBeCloseTo(0.3 * SWIM_SPEED);
    expect(f.vel[1]).toBeCloseTo(25.6);
    run(f, 2, keys({ right: true, walk: true, rise: true }));
    expect(f.vel[0]).toBeCloseTo(-SWIM_SPEED / 2);
    expect(f.vel[1]).toBeCloseTo(12.8);
    run(f, 4, keys({ right: true, walk: true, shift: true, rise: true }));
    expect(f.vel[0]).toBeCloseTo(-FAST_SWIM);
    expect(f.vel[1]).toBeCloseTo(0.8 * FAST_SWIM);
  });

  it.each([
    ['flank', [200,-92,-120], [200,-92,100]],
    ['head', [0,-90,260], [175,-90,260]],
    ['tail', [0,-92,-270], [180,-92,-270]],
    ['flipper', [55,-240,-95], [55,-240,85]],
  ] as const)('moves the %s hold continuously with the approach and lands on the same seat', (kind, a, b) => {
    const line = (i: number) => a.map((v, j) => v + (b[j] - v) * i / 20) as [number, number, number];
    let last = boardingPath(kind, line(0), false);
    const first = new Vector3(...last.contact);
    for (let i = 1; i <= 20; i++) {
      const from = line(i);
      const move = boardingPath(kind, from, false);
      expect(move.path(BOARD.takeoff)).toEqual(from);
      const step = new Vector3(...move.contact).distanceTo(new Vector3(...last.contact));
      expect(step).toBeGreaterThan(0.1);
      expect(step).toBeLessThan(8);
      expect(move.path(BOARD.apex)[1]).toBeGreaterThan(40);
      expect(move.path(BOARD.seat)).toEqual([0, 0, 0]);
      expect(move.turn(BOARD.seat)).toBeCloseTo(0);
      last = move;
    }
    expect(first.distanceTo(new Vector3(...last.contact))).toBeGreaterThan(7);
  });

  it.each([0, 6])('drives off the roof without a speed jump from a %i m/s approach', speed => {
    const move = boardingPath('flank', [270, -123, 0], true, [-speed, 0, 0]);
    const at = (t: number) => new Vector3(...move.path(t));
    const h = 1e-6;
    const velocity = (t: number) => at(t + h).sub(at(t)).divideScalar(100 * BOARD.duration * h);
    expect(velocity(0).x).toBeCloseTo(-speed, 2);
    const push = velocity(BOARD.takeoff);
    expect(push.x).toBeLessThan(-4);
    expect(push.y).toBeGreaterThan(5);
    expect(velocity(BOARD.takeoff - h).distanceTo(push)).toBeLessThan(0.01);
    expect(velocity(BOARD.grip - h).distanceTo(velocity(BOARD.grip))).toBeLessThan(0.01);
  });

  it.each(['head', 'flank', 'tail', 'flipper'] as const)(
    'carries momentum through the %s push and accelerates down throughout free flight', kind => {
      const move = boardingPath(kind, kind === 'flipper' ? [55,-240,29] : [0,-110,0], false);
      const at = (t: number) => new Vector3(...move.path(t));
      const h = 0.00001;
      for (const t of [BOARD.grip, BOARD.load, BOARD.release]) {
        const before = at(t).sub(at(t - h)).divideScalar(h * BOARD.duration * 100);
        const after = at(t + h).sub(at(t)).divideScalar(h * BOARD.duration * 100);
        expect(before.distanceTo(after)).toBeLessThan(0.02);
      }
      const acceleration = (t: number) => at(t - 0.01).add(at(t + 0.01)).addScaledVector(at(t), -2).y;
      expect(acceleration(0.55)).toBeLessThan(0);
      expect(acceleration(0.55)).toBeCloseTo(acceleration(0.71), 6);
      // The shoulders take over without a pause or a second impulse.
      const arrival = at(BOARD.seat - h).y / (h * BOARD.duration * 100);
      expect(arrival).toBeCloseTo(move.seatSpeed, 2);
    });

  it.each([false, true])('descends directly from the actual approach without a second jump (suit %s)', flying => {
    for (const from of [[0,95,0], [151,74,-35], [30,80,-235], [15,80,55]] as const) {
      const move = landingPath([...from], [-3,-8,5], flying);
      expect(move.name).toBe(flying ? 'glide' : 'drop');
      expect(move.path(0)).toEqual(from);
      let [x, y, z] = move.path(0);
      for (let i = 1; i <= 100; i++) {
        const at = move.path(i / 100);
        expect(at[1]).toBeGreaterThanOrEqual(0);
        expect(at[1]).toBeLessThanOrEqual(y);
        expect(Math.hypot(at[0], at[2])).toBeLessThanOrEqual(Math.hypot(x, z));
        [x, y, z] = at;
      }
      expect(move.path(move.seat)).toEqual([0,0,0]);
    }
    const drop = (v: number) => landingPath([0,100,0], [0,-v,0], flying);
    expect(drop(12).path(0.18)[1]).toBeLessThan(drop(1).path(0.18)[1]);
  });

  it.each([[2.7,0,'flank',1], [-2.7,0,'flank',-1], [0,-3,'tail',1], [0,3,'head',1]] as const)(
    'boards at (%i, %i) with the %s animation', (x,z,kind,side) => {
      const f = new Flyer(world);
      call(f);
      const w = f.walrus!;
      w.yaw = 0;
      f.pos = [w.seat[0]+x, f.hip, w.seat[2]+z];
      f.step(keys({ jump: true }), DT);
      expect(w.entry).toMatchObject({ kind, side });
      run(f, BOARD.duration * 0.7);
      expect(f.pos[1]).toBeGreaterThan(w.seat[1]);
      run(f, BOARD.duration * 0.31);
      expect(f.pos).toEqual(w.seat);
    });

  it.each([-1, 1])('loads shoulder %i before the seat and recovers after the vault', side => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!;
    w.yaw = w.steer = w.yawRate = w.bank = 0;
    f.pos = [w.seat[0] + 2.7 * side, f.hip, w.seat[2]];
    f.step(keys({ jump: true }), DT);
    const { grip, seat, duration } = BOARD;
    run(f, grip * duration - DT);
    expect(w.bank).toBeCloseTo(0, 5);
    expect(w.brace).toBe(0);
    run(f, 0.28);
    expect(w.bank * side).toBeLessThan(-0.04);
    expect(w.bank * side).toBeGreaterThan(-0.14);
    expect(w.dip).toBe(0);
    run(f, duration, keys(), () => w.dip > 0);
    expect(w.entry!.phase).toBeCloseTo(seat, 1);
    run(f, 0.16);
    const low = w.dip;
    expect(low).toBeGreaterThan(0.04);
    const tilt = w.bank * side;
    expect(tilt).toBeLessThan(-0.045);
    run(f, 0.1);
    expect(w.entry).toBeUndefined();
    expect(w.bank * side).toBeGreaterThan(tilt + 0.025);
    expect(w.dip).toBeGreaterThan(0);
    expect(w.dip).toBeLessThan(low);
    expect(f.pos).toEqual(w.seat);
    run(f, 0.6);
    expect(w.dip).toBe(0);
    expect(w.bank).toBeCloseTo(0, 3);
  });

  it('absorbs a faster vertical drop more deeply without moving the flight path', () => {
    const drop = (speed: number) => {
      const f = new Flyer(world);
      call(f);
      const w = f.walrus!, [x, y, z] = w.seat;
      f.mode = 'air';
      f.pos = [x, y + 1.6, z];
      f.vel = [0, -speed, 0];
      run(f, 1, keys(), () => w.dip > 0);
      expect(w.entry?.kind).toBe('back');
      run(f, 0.16);
      expect(w.seat).toEqual([x, y, z]);
      return w.dip;
    };
    expect(drop(18)).toBeGreaterThan(drop(3) + 0.04);
  });

  it.each([
    [2.8, 0, 'flank', 1], [-2.8, 0, 'flank', -1],
    [0, -3, 'tail', 1], [0, 3, 'head', 1],
    [5.4, -0.6, 'flank', 1], [-5, 0.4, 'flank', -1],
  ] as const)('catches a single jump from (%f, %f) with %s', (x, z, kind, side) => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!;
    w.yaw = 0;
    f.pos = [w.seat[0] + x, f.hip, w.seat[2] + z];
    f.yaw = Math.atan2(-x, -z);
    if (Math.abs(x) > 4) f.vel = [-Math.sign(x) * 6, 0, 0];
    f.step(keys({ cameraYaw: f.yaw, forward: true, jump: true }), DT);
    expect(f.mode).toBe('air');
    run(f, 0.9, keys(), () => f.mode === 'mounted');
    expect(w.entry).toMatchObject({ kind, side });
    expect(w.entry!.phase).toBe(BOARD.takeoff);
    run(f, 1.2);
    expect(f.mode).toBe('mounted');
    expect(f.pos).toEqual(w.seat);
  });

  it.each([
    // Approach, distance at takeoff, seat height, sprint, contact
    [90, 1.8, 2.6, true, 'flank'], [-90, 3.1, 3.4, false, 'flank'],
    [0, 4, 3.4, true, 'tail'], [180, 3.6, 3.4, true, 'head'],
    [60, 3.8, 3.4, false, 'flank'], [90, 2.1, 3.4, true, 'flipper'],
    [-90, 8.35, 3.4, true, 'flipper'],
  ] as const)('catches a running jump from %i° at %fm with the seat at %fm (sprint %s)', (angle, distance, height, shift, kind) => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!;
    w.seat = [0, height, 0];
    w.yaw = 0.7;
    const cameraYaw = w.yaw + angle * Math.PI / 180;
    const dx = Math.sin(cameraYaw), dz = Math.cos(cameraYaw);
    const approach = keys({ forward: true, shift, cameraYaw });
    f.pos = [-dx * (distance + 4), f.hip, -dz * (distance + 4)];
    run(f, 2, approach, () => Math.hypot(f.pos[0], f.pos[2]) <= distance);
    expect(Math.hypot(f.vel[0], f.vel[2])).toBeGreaterThan(3.5);
    f.step({ ...approach, jump: true }, DT);
    expect(f.mode).toBe('air');
    run(f, 1.15, approach, () => f.mode !== 'air');
    expect(w.entry?.kind).toBe(kind);
    // Grab on the way in, before crossing the centre of the body.
    expect(f.pos[0] * dx + f.pos[2] * dz).toBeLessThan(-1);
    run(f, 2.7, keys(), () => {
      expect(f.pos[1]).toBeGreaterThan(0.65);
      return !w.entry;
    });
    expect(f.mode).toBe('mounted');
    expect(f.pos).toEqual(w.seat);
  });

  it('starts at the near flank when a single step crosses a moving walrus', () => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!;
    w.yaw = Math.PI / 2;
    w.previous = [0, 3.4, 0.2];
    w.seat = [0, 3.4, 0];
    f.mode = 'air';
    f.prevPos = [0, 2, -2.5];
    f.pos = [0, 2.1, 2.5];
    f.vel = [0, 0.2, 12];
    const at = w.grabPoint(f)!;
    expect(at[2]).toBeLessThan(-1.4);
    expect(at[1]).toBeGreaterThan(2);
    expect(at[1]).toBeLessThan(2.1);
    f.prevPos = [0, 2, -2.5];
    f.pos = [0, 2.1, -3];
    f.vel[2] = -12;
    expect(w.grabPoint(f)).toBeNull();
  });

  it.each([[-1, false], [1, false], [-1, true], [1, true]] as const)(
    'folds the near flipper along the ribs at a fixed shoulder (side %i, jumping %s)', (side, jumping) => {
      const f = new Flyer(world), view = new WalrusView();
      call(f);
      const w = f.walrus!;
      w.yaw = 0;
      f.pos = [w.seat[0] + side * 2.8, f.hip, w.seat[2]];
      view.update(f);
      const fore = (s: number) => view.children.find(p => p.position.z > 0 && s * p.position.x > 0)!;
      const near = fore(side), far = fore(-side), shoulder = near.position.clone();
      f.step(keys({ jump: true, forward: jumping, cameraYaw: -side * Math.PI / 2 }), DT);
      if (jumping) {
        run(f, 0.18);
        expect(f.mode).toBe('air');
        expect(side * w.foreFold).toBeGreaterThan(0.5);
      }
      run(f, 0.6, keys(), () => (w.entry?.phase ?? 0) >= 0.4);
      view.update(f);
      expect(near.position).toEqual(shoulder);
      expect(near.scale.toArray()).toEqual([1, 1, 1]);
      // The long axis points back and the wide axis is nearly vertical.
      expect(near.getWorldDirection(new Vector3()).z).toBeGreaterThan(0.8);
      const edge = new Vector3(1, 0, 0);
      expect(Math.abs(edge.clone().applyQuaternion(near.quaternion).y)).toBeGreaterThan(0.9);
      expect(Math.abs(edge.clone().applyQuaternion(far.quaternion).y)).toBeLessThan(0.5);
      run(f, 1);
      view.update(f);
      expect(Math.abs(edge.applyQuaternion(near.quaternion).y)).toBeLessThan(0.5);
    });

  it.each([0, Math.PI / 2])('leaves a jump past or away from the flank free (yaw %f)', cameraYaw => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!;
    w.yaw = 0;
    f.pos = [w.seat[0] + 2.2, f.hip, w.seat[2]];
    f.step(keys({ cameraYaw, forward: true, jump: true }), DT);
    run(f, 0.6);
    expect(f.mode).toBe('air');
  });

  it('catches an upward flight under the belly, leaving level and descending passes free', () => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!;
    w.seat = [0, 100, 0];
    w.yaw = 0;
    f.mode = 'flying';
    f.pos = [-0.5, 97.1, -0.1];
    f.vel = [18, 0, 0];
    expect(w.canGrab(f)).toBe(false);
    f.vel = [0, -10, 0];
    expect(w.canGrab(f)).toBe(false);
    f.vel = [-6, 12, 0];
    expect(w.canGrab(f)).toBe(false);
    f.vel = [6, 12, 0];
    f.step(keys(), DT);
    expect(w.entry).toMatchObject({ kind: 'flipper', side: -1 });
    run(f, BOARD.duration);
    expect(w.entry).toBeUndefined();
    expect(f.pos).toEqual(w.seat);
  });

  it('uses the open shoulder and rejects the lift when both sides are blocked', () => {
    const walls: World['blocks'] = [
      { kind: 'tower', min: [1.7, 0, -2], max: [3, 6, 2] },
      { kind: 'tower', min: [-3, 0, -2], max: [-1.7, 6, 2] },
    ];
    const f = new Flyer({ ...world, blocks: walls.slice(0, 1) });
    call(f);
    const w = f.walrus!;
    w.seat = [0, 5, 0];
    w.yaw = 0;
    f.mode = 'air';
    f.pos = [0.3, 2, 0];
    f.vel = [0, 6, 0];
    const blocked = new Flyer({ ...world, blocks: walls });
    blocked.mode = 'air';
    blocked.pos = [...f.pos];
    blocked.vel = [...f.vel];
    expect(w.canGrab(blocked)).toBe(false);
    f.step(keys(), DT);
    expect(w.entry).toMatchObject({ kind: 'flipper', side: -1 });
  });

  it.each([0, 90, -90, 180])('steps off a low, slow ride with Space facing %i degrees', degrees => {
    const f = aboard(), w = f.walrus!, cameraYaw = degrees * Math.PI / 180;
    const [x, y, z] = w.seat;
    w.velocity[0] = 0.6;
    f.step(keys({ jump: true, cameraYaw }), DT);
    expect(w.departure?.kind).toBe('hop');
    expect(Math.cos(f.yaw - cameraYaw)).toBeCloseTo(1);
    let peak = y;
    run(f, 1.1, keys(), rider => {
      peak = Math.max(peak, rider.pos[1]);
      return rider.mode !== 'air';
    });
    expect(f.mode).toBe('ground');
    expect(f.landing).toBe('soft');
    expect(peak - y).toBeLessThan(0.4);
    const distance = Math.hypot(f.pos[0] - x, f.pos[2] - z);
    expect(distance).toBeGreaterThan(1.9);
    expect(distance).toBeLessThan(3.3);
    expect(Math.cos(Math.atan2(f.pos[0] - x, f.pos[2] - z) - cameraYaw)).toBeCloseTo(1);
    run(f, 0.2);
    expect(f.canMount).toBe(true);
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('mounted');
  });

  it.each(['swimming', 'ascending', 'turning', 'high up'] as const)('keeps the full jump when %s', motion => {
    const f = aboard(), w = f.walrus!;
    if (motion === 'swimming') w.velocity[0] = 3;
    if (motion === 'ascending') w.velocity[1] = 3;
    if (motion === 'turning') w.yawRate = 1.2;
    if (motion === 'high up') w.seat[1] = 5;
    f.step(keys({ jump: true }), DT);
    expect(w.departure?.kind).toBe('leap');
    expect(f.vel[1]).toBeGreaterThan(5);
  });

  it.each([false, true])('checks whether an awake guard is engaged (hostile %s)', hostile => {
    const f = aboard();
    const crew = new Gunners({ ...world, blocks: [{ kind: 'rock', min: [400, 0, -15], max: [430, 60, 15] }] });
    f.opponents = crew;
    crew.awake = [crew.gunners[0]];
    crew.awake[0].hostile = hostile;
    f.step(keys({ jump: true }), DT);
    expect(f.walrus!.departure?.kind).toBe(hostile ? 'leap' : 'hop');
  });

  it.each([[0, 'leap'], [Math.PI, 'hop']] as const)('checks the landing side of the roof edge at yaw %f', (cameraYaw, kind) => {
    const f = aboard({ ...world, bottom: -100, blocks: [{ kind: 'rock', min: [-20, -10, -20], max: [20, 0, 20] }] });
    f.walrus!.seat[2] = 19;
    f.step(keys({ jump: true, cameraYaw }), DT);
    expect(f.walrus!.departure?.kind).toBe(kind);
  });

  it.each([
    ['leap', 0], ['back', 180], ['reach', 45], ['reach', -45],
    ['side', 90], ['side', -90], ['twist', 135], ['twist', -135],
  ] as const)(
    'uses a %s dismount looking %i degrees from the walrus just after taking a hit', (kind, degrees) => {
      const f = aboard(), cameraYaw = degrees * Math.PI / 180;
      f.hurt = 0;
      f.step(keys({ cameraYaw, jump: true }), DT);
      const jump = f.walrus!.departure!;
      expect(jump.kind).toBe(kind);
      if (kind !== 'leap' && kind !== 'back') expect(jump.side).toBe(Math.sign(degrees));
      expect(f.mode).toBe('air');
      expect(f.vel[1]).toBeGreaterThan(5);
      expect(f.vel[0]).toBeCloseTo(5.5 * Math.sin(cameraYaw));
      expect(f.vel[2]).toBeCloseTo(5.5 * Math.cos(cameraYaw));
      expect(Math.cos(f.yaw - cameraYaw)).toBeCloseTo(1, 6);
      run(f, 0.2, keys({ cameraYaw: cameraYaw + Math.PI, back: true }));
      expect(f.walrus!.departure).toBe(jump);
      expect(Math.cos(f.yaw - cameraYaw)).toBeCloseTo(1, 6);
      run(f, 0.6);
      expect(f.walrus!.departure).toBeUndefined();
    });

  it.each(['hop', 'reach'])('keeps the exact camera heading across the yaw seam during a %s even with the stick held elsewhere', kind => {
    const f = aboard();
    if (kind === 'reach') f.walrus!.seat[1] = 5;
    f.walrus!.yaw = f.yaw = 3;
    const cameraYaw = -2.7;
    f.step(keys({ cameraYaw, moveForward: -0.8, moveRight: 0.5, jump: true }), DT);
    expect(f.walrus!.departure).toMatchObject({ kind, side: 1 });
    expect(Math.atan2(f.vel[0], f.vel[2])).toBeCloseTo(cameraYaw, 6);
  });

  it('stays mounted when jump is pressed while aiming the bow', () => {
    const f = aboard();
    f.step(keys({ jump: true, aimingBow: true }), DT);
    expect(f.mode).toBe('mounted');
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('air');
  });

  it.each([-Math.PI / 2, Math.PI, 0.7])('leaves a fast ride along camera heading %f with no sideways drift', cameraYaw => {
    const f = aboard();
    run(f, 2, keys({ forward: true }));
    expect(f.vel[2]).toBeGreaterThan(20);
    f.step(keys({ cameraYaw, right: true, jump: true }), DT);
    const [x, , z] = f.pos;
    run(f, 0.3, keys({ cameraYaw: cameraYaw + 1 }));
    const dx = f.pos[0] - x, dz = f.pos[2] - z;
    expect(dx * Math.cos(cameraYaw) - dz * Math.sin(cameraYaw)).toBeCloseTo(0, 5);
    expect(dx * Math.sin(cameraYaw) + dz * Math.cos(cameraYaw)).toBeGreaterThan(1.5);
  });

  it('floats over a raised roof edge without losing speed', () => {
    const f = aboard({ ...world, blocks: [{ kind: 'rock', min: [-50, 0, 8], max: [50, 0.53, 8.25] }] });
    run(f, 1.7, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(16);
    expect(f.vel[2]).toBeGreaterThan(18);
    expect(f.pos[1]).toBeGreaterThan(2.45);
  });

  it('slides along a stepped slope without climbing it from repeated grazing hits', () => {
    const blocks: World['blocks'] = Array.from({ length: 40 }, (_, i) => ({
      kind: 'rock', min: [-100, 0, 7 + i * 0.4], max: [100, (i + 1) * 0.22, 7.4 + i * 0.4],
    }));
    const f = aboard({ ...world, blocks });
    const y = f.pos[1];
    const diagonal = keys({ forward: true, cameraYaw: 1.1 });
    run(f, 2, diagonal);
    const x = f.pos[0];
    run(f, 1, diagonal);
    expect(f.pos[0] - x).toBeGreaterThan(4);
    expect(f.pos[1] - y).toBeLessThan(0.75);
    expect(f.vel[1]).toBe(0);
    run(f, 0.6, keys({ rise: true }));
    expect(f.pos[1] - y).toBeGreaterThan(3);
  });

  it('can skim a second ledge after clearing the first one', () => {
    const f = aboard({ ...world, blocks: [
      { kind: 'rock', min: [-50, 0, 8], max: [50, 0.53, 8.25] },
      { kind: 'rock', min: [-50, 0, 14], max: [50, 1.05, 14.25] },
    ] });
    run(f, 1.9, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(19);
    expect(f.pos[1]).toBeGreaterThan(3);
  });

  it('jumps clear with momentum and can open the wings on the next tap', () => {
    const f = aboard();
    run(f, 2.3, keys({ rise: true, forward: true }));
    f.step(keys({ jump: true, forward: true }), DT);
    expect(f.mode).toBe('air');
    expect(f.vel[2]).toBeGreaterThan(20);
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('flying');
    run(f, 1);
    expect(f.canMount).toBe(false);
    f.respawn();
    expect(f.walrus).toBeNull();
    expect(f.mode).toBe('ground');
  });

  it('automatically opens the wingsuit clear of a hover, well before falling', () => {
    const f = aboard();
    run(f, 1, keys({ rise: true }));
    run(f, 3);
    f.step(keys({ jump: true }), DT);
    run(f, 0.3);
    expect(f.mode).toBe('air');
    expect(f.canMount).toBe(false);
    run(f, 0.15);
    expect(f.mode).toBe('flying');
    run(f, 0.22);
    expect(f.suit).toBeGreaterThan(0.94);
  });

  it('lets her approach on foot without walking through the belly', () => {
    const f = new Flyer(world);
    call(f);
    const [x, , z] = f.walrus!.seat;
    run(f, 0.65, keys({ cameraYaw: Math.atan2(x, z), forward: true }));
    expect(Math.hypot(f.pos[0] - x, f.pos[2] - z)).toBeGreaterThan(1.3);
    expect(f.canMount).toBe(true);
  });

  it('leaves a hovering mount behind on a full jump and allows a return on foot', () => {
    const f = aboard();
    f.walrus!.seat[1] = 5;
    f.step(keys({ jump: true }), DT);
    run(f, 2);
    expect(f.mode).toBe('ground');
    expect(f.canMount).toBe(false);
    run(f, f.walrusCooldown);
    call(f);
    expect(f.canMount).toBe(true);
    f.setNoclip(true);
    expect(f.walrus).toBeNull();
    f.step(keys({ summon: true }), DT);
    expect(f.walrus).toBeNull();
  });

  it('catches a falling rider on the waiting walrus without a Space press or a checkpoint', () => {
    const f = new Flyer(world);
    call(f);
    const [x, y, z] = f.walrus!.seat;
    f.mode = 'air';
    f.pos = [x, y + 2.8, z];
    run(f, 1, keys(), () => !!f.walrus!.entry);
    expect(f.walrus!.entry?.kind).toBe('back');
    run(f, BOARD.duration);
    expect(f.mode).toBe('mounted');
    expect(f.pos).toEqual(f.walrus!.seat);
    expect(f.checkpoint).toBe(world.spawn);
    expect(f.justLanded).toBeNull();
  });

  it.each([[0, -14, 58], [52, -23, -10], [0, -100, 2], [0, -5, 40]])(
    'meets a descending wingsuit at (%i, %i, %i) without braking', (x, y, z) => {
      const f = flying(empty, [0, 500, 0], [x, y, z]);
      f.step(keys({ summon: true }), DT);
      run(f, 3.2);
      expect(f.mode).toBe('mounted');
      expect(f.pos).toEqual(f.walrus!.seat);
      expect(f.touchdown).toBeNull();
    });

  it.each(['glide', 'dive'])('keeps the incoming swim through contact in a %s', approach => {
    const dive = approach === 'dive';
    const f = flying(empty, [0, 600, 0], dive ? [0, -100, 2] : [0, -14, 58]);
    f.step(keys({ summon: true, forward: dive }), DT);
    run(f, 2.5, keys({ forward: dive }), () => f.mode === 'mounted');
    const w = f.walrus!;
    expect(w.entry?.flying).toBe(true);
    if (dive) expect(w.entry?.steepness).toBeGreaterThan(0.95);
    const incoming = new Vector3(...w.seat).sub(new Vector3(...w.previous)).divideScalar(DT);
    expect(incoming.distanceTo(new Vector3(...w.velocity))).toBeLessThan(1e-5);
    const steer = keys({ right: true, rise: true });
    run(f, 0.1, steer);
    expect(incoming.distanceTo(new Vector3(...w.velocity))).toBeLessThan(0.01);
    expect(f.vel).toEqual(w.velocity);
    run(f, 1, steer);
    expect(w.velocity[0]).toBeLessThan(-10);
    expect(w.velocity[1]).toBeGreaterThan(incoming.y);
  });

  it('lands across a stationary back without launching him forward', () => {
    const f = flying(empty, [0, 500, -1], [0, -8, 80]);
    const waiting = new Flyer(world);
    call(waiting);
    f.walrus = waiting.walrus!;
    f.walrus.seat = [0, 499.3, 0];
    run(f, 0.08);
    expect(f.mode).toBe('mounted');
    expect(f.walrus.velocity).toEqual([0, 0, 0]);
    expect(Math.abs(f.pos[2] - f.walrus.seat[2])).toBeLessThan(0.8);
  });

  it.each([[1.53, -0.35, 'flank'], [-1.5, 0.3, 'flank'], [0, -2.4, 'tail'], [0, 1.72, 'head']] as const)(
    'catches a drop on a rotated back at local (%i, %i)', (side, along, kind) => {
      const f = new Flyer(world);
      call(f);
      const w = f.walrus!;
      w.yaw = Math.PI / 2;
      f.mode = 'air';
      f.pos = [w.seat[0] + along, w.seat[1] + 2.6, w.seat[2] - side];
      run(f, 0.8, keys(), () => !!w.entry);
      expect(w.entry?.kind).toBe(kind);
      expect(w.entry?.move.name).toBe('drop');
      run(f, 0.8);
      expect(f.pos).toEqual(w.seat);
    });

  it.each([
    [0, -3.2, 0, 15, 'tail', 1],
    [0, -4, 0, 96, 'tail', 1],
    [2.8, 0, -32, 0, 'flank', 1],
    [-2.8, 0, 54, 0, 'flank', -1],
    [-2.3, -1.2, 27, 14, 'flank', -1],
    [0, 3.2, 0, -51, 'head', 1],
  ] as const)('flies in at (%i,%i) with velocity (%i,%i) and uses %s', (x, z, vx, vz, kind, side) => {
    const f = flying(empty, [x, 400.55, z], [vx, -0.4, vz]);
    const waiting = new Flyer(world);
    call(waiting);
    const w = f.walrus = waiting.walrus!;
    w.yaw = 0;
    w.seat = [0, 400, 0];
    run(f, 0.22, keys(), () => f.mode === 'mounted');
    expect(w.entry?.kind).toBe(kind);
    if (kind === 'flank') expect(w.entry!.side).toBe(side);
    expect(Math.hypot(f.vel[0], f.vel[2])).toBeLessThanOrEqual(FAST_SWIM + 1e-6);
    const move = w.entry!.move;
    expect(move.name).toBe('glide');
    const time = run(f, 1.15, keys(), () => {
      expect(w.brace).toBe(0);
      return !w.entry;
    });
    expect(time).toBeCloseTo(move.duration, 1);
    expect(time).toBeLessThan(BOARD.duration * (1 - BOARD.takeoff));
    expect(f.pos).toEqual(w.seat);
  });

  it('only prepares for a pass that will cross the back at landing height', () => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!;
    w.yaw = 0;
    w.seat = [0, 400, 0];
    f.mode = 'flying';
    f.pos = [0, 400.7, -5];
    f.vel = [0, -1, 24];
    expect(w.landingLead(f, 0.74)).toBeGreaterThan(0.25);
    expect(w.entry).toBeUndefined();
    f.pos[0] = 1.8;
    expect(w.landingLead(f, 0.74)).toBe(0);
    f.pos[0] = 0;
    f.vel[1] = -20;
    expect(w.landingLead(f, 0.74)).toBe(0);
    f.vel[1] = 3;
    expect(w.landingLead(f, 0.74)).toBe(0);
  });

  it('takes the descent angle relative to a moving swimmer', () => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!;
    w.velocity[0] = 12;
    w.velocity[1] = -3;
    w.velocity[2] = 9;
    f.mode = 'flying';
    f.pos = [...w.seat];
    f.pos[1] += 0.8;
    const descend = (degrees: number) => {
      const pitch = degrees * Math.PI / 180;
      f.vel = [12 + 10 * Math.cos(pitch), -3 - 10 * Math.sin(pitch), 9];
      return w.landingSteepness(f);
    };
    expect(descend(-20)).toBe(0);
    expect(descend(25)).toBe(0);
    expect(descend(90)).toBe(1);
    expect(descend(52.5)).toBeCloseTo(0.5);
    w.board(f);
    expect(w.entry?.steepness).toBeCloseTo(0.5);
  });

  it('sweeps the whole interval and rejects overhead, upward and obstructed passes', () => {
    const f = new Flyer(world);
    call(f);
    const w = f.walrus!;
    w.yaw = 0;
    w.previous = [0, 400, 0];
    w.seat = [0, 400, 0];
    f.mode = 'flying';
    f.prevPos = [-3, 400.5, 0]; f.pos = [3, 400.5, 0];
    expect(w.landingPoint(f, 0.74)![0]).toBeLessThan(-1.5);
    f.prevPos[1] = f.pos[1] = 400;
    expect(w.landingPoint(f, 0.74)![0]).toBeLessThan(-1.5);
    f.prevPos[1] = f.pos[1] = 399.4;
    expect(w.landingPoint(f, 0.74)).toBeNull();
    f.prevPos[1] = f.pos[1] = 402;
    expect(w.landingPoint(f, 0.74)).toBeNull();
    f.prevPos = [0, 399.9, 0]; f.pos = [0, 400.4, 0];
    expect(w.landingPoint(f, 0.74)).toBeNull();
    const blocked = new Flyer({ ...world, blocks: [{ kind: 'rock', min: [0.68,399,-4], max: [0.73,403,4] }] });
    blocked.mode = 'air';
    blocked.prevPos = [1.42, 401.4, 0]; blocked.pos = [1.42, 400.6, 0];
    expect(w.landingPoint(blocked, blocked.hip)).toBeNull();
    blocked.pos = [1.8, 399.6, 0];
    blocked.vel = [-4, 2, 0];
    expect(w.canGrab(blocked)).toBe(false);
    blocked.prevPos = [1.8, 398.5, 0];
    blocked.pos = [0.4, 398.6, 0];
    expect(w.grabPoint(blocked)).toBeNull();
  });

  it('tracks a runner through a turn until she can mount, then waits', () => {
    const f = new Flyer(world);
    f.step(keys({ summon: true }), DT);
    run(f, 3.3, (_, t) => keys({ forward: true, shift: true, cameraYaw: t < 1 ? 0 : 1.4 }), () => f.canMount);
    expect(Math.hypot(f.pos[0], f.pos[2])).toBeGreaterThan(10);
    expect(f.canMount).toBe(true);
    const at = [...f.walrus!.seat];
    run(f, 0.6, keys({ forward: true }));
    expect(f.walrus!.seat).toEqual(at);
  });

  it('follows a runner’s position without copying her initial velocity', () => {
    const standing = new Flyer(world), running = new Flyer(world);
    running.vel[0] = running.sprintSpeed;
    for (const f of [standing, running]) f.step(keys({ summon: true }), DT);
    const stride = running.pos[0] - standing.pos[0];
    expect(stride).toBeGreaterThan(0);
    expect(running.walrus!.seat).toEqual(standing.walrus!.seat);
    standing.step(keys(), DT);
    running.step(keys(), DT);
    const shift = running.walrus!.seat[0] - standing.walrus!.seat[0];
    expect(shift).toBeGreaterThan(0);
    expect(shift).toBeLessThan(stride / 2);
  });

  it('heads for where a runner is now instead of copying her movement', () => {
    const standing = new Flyer(world), running = new Flyer(world);
    for (const f of [standing, running]) f.step(keys({ summon: true }), DT);
    const shift = () => Math.hypot(...running.walrus!.seat.map((p, i) => p - standing.walrus!.seat[i]));
    // A sidestep while he is still far off barely changes his course.
    run(standing, 0.6);
    run(running, 0.6, keys({ right: true, shift: true }));
    const stride = Math.hypot(running.pos[0] - standing.pos[0], running.pos[2] - standing.pos[2]);
    expect(stride).toBeGreaterThan(3);
    expect(shift()).toBeLessThan(stride / 3);
    // He only moves the way he's swimming, never sideways along with her.
    let slide = 0;
    run(running, 3, (f) => {
      const w = f.walrus!, [x, , z] = w.velocity;
      if (w.arriving && Math.hypot(x, z) > 2) slide = Math.max(slide, Math.abs(x * Math.cos(w.yaw) - z * Math.sin(w.yaw)) / Math.hypot(x, z));
      return keys({ right: true, shift: true });
    }, () => running.canMount);
    expect(running.canMount).toBe(true);
    expect(slide).toBeLessThan(0.5);
  });

  it('keeps the same swim arc when Fey jumps during the approach', () => {
    const standing = new Flyer(world), jumping = new Flyer(world);
    for (const f of [standing, jumping]) {
      f.step(keys({ summon: true }), DT);
      run(f, 0.45);
    }
    let height = 0, deviation = 0;
    for (let i = 0; i < 180; i++) {
      standing.step(keys(), DT);
      jumping.step(keys({ jump: i === 0 }), DT);
      height = Math.max(height, jumping.pos[1] - standing.pos[1]);
      deviation = Math.max(deviation, Math.abs(jumping.walrus!.seat[1] - standing.walrus!.seat[1]));
    }
    expect(height).toBeGreaterThan(1);
    expect(deviation).toBeLessThan(0.01);
    run(jumping, 1.5);
    expect(jumping.canMount).toBe(true);
  });

  it('aims for the roof when called partway through a jump', () => {
    const f = new Flyer(world), standing = new Flyer(world);
    f.step(keys({ jump: true }), DT);
    run(f, 0.3);
    expect(f.mode).toBe('air');
    expect(f.vel[1]).toBeGreaterThan(0);
    standing.step(keys({ summon: true }), DT);
    f.step(keys({ summon: true }), DT);
    const w = f.walrus!;
    expect(w.previous[1]).toBeCloseTo(standing.walrus!.previous[1]);
    run(f, 3.2);
    expect(f.canMount).toBe(true);
    expect(w.seat[1]).toBeCloseTo(2.12);
  });

  it('switches to a flight intercept when the suit opens during a call', () => {
    const f = new Flyer(world);
    f.mode = 'air';
    f.pos = [0, 120, 0];
    f.vel = [0, -2, 9];
    f.step(keys({ summon: true }), DT);
    run(f, 0.3);
    expect(f.walrus!.arriving).toBe(true);
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('flying');
    run(f, 3, keys(), () => f.mode === 'mounted');
    expect(f.mode).toBe('mounted');
    expect(f.walrus!.entry?.flying).toBe(true);
  });

  it('meets a banking, diving wingsuit after a large course change', () => {
    const f = flying(empty, [0, 600, 0], [0, -9, 48]);
    f.step(keys({ summon: true }), DT);
    run(f, 2.5, (_, t) => keys({ left: t < 1.1, forward: true }), () => f.mode === 'mounted');
    expect(Math.abs(f.pos[0])).toBeGreaterThan(10);
    expect(f.mode).toBe('mounted');
    expect(f.walrus!.entry?.flying).toBe(true);
  });

  it('can swim through a narrow lane with the usual side approaches walled off', () => {
    const f = new Flyer({ ...world, blocks: [
      { kind: 'rock', min: [-40,0,-50], max: [-1.45,40,50] },
      { kind: 'rock', min: [1.45,0,-50], max: [40,40,50] },
    ] });
    f.step(keys({ summon: true, inView: p => p[2] > -8 }), DT);
    const w = f.walrus!;
    expect(w.previous[2]).toBeLessThan(-8);
    run(f, 3.4, () => {
      expect(Math.abs(w.seat[0])).toBeLessThan(0.51);
      return keys();
    });
    expect(f.canMount).toBe(true);
  });

  it('finds a vertical approach when the only opening is above the roof', () => {
    const f = new Flyer(world);
    f.step(keys({ summon: true, inView: ([x,y,z]) => y < 12 || Math.hypot(x,z) > 2 }), DT);
    expect(f.walrus!.previous[1]).toBeGreaterThan(12);
    run(f, 3.3);
    expect(f.canMount).toBe(true);
  });

  it('changes course when a sprint brings a wall into the swim', () => {
    const f = new Flyer({ ...world, blocks: [{ kind: 'rock', min: [6,0,7], max: [7,5,80] }] });
    f.step(keys({ summon: true, inView: p => p[0] < 12 }), DT);
    const w = f.walrus!;
    expect(w.seat[0]).toBeGreaterThan(12);
    let crossed = false;
    run(f, 6, () => {
      if (w.seat[0] > 5.06 && w.seat[0] < 7.94) {
        expect(w.seat[2] < 6.06 || w.seat[1] >= 6.96).toBe(true);
        crossed = true;
      }
      return keys({ forward: true, shift: true });
    }, () => f.canMount);
    expect(crossed).toBe(true);
    expect(f.canMount).toBe(true);
  });

  it.each([
    // A 19 cm stone just off the approach line, then a parapet and a real wall.
    [-0.95, -0.85, 0.19, 1], [-50, 50, 0.6, 1], [-50, 50, 4.9, 5.1],
  ])('takes a bounded detour past an obstacle from x=%f to %f, height %fm', (left, right, height, limit) => {
    const f = new Flyer({ ...world, blocks: [{ kind: 'rock', min: [left, 0, 13.95], max: [right, height, 14.05] }] });
    call(f);
    run(f, f.walrusCooldown);
    f.walrus!.seat = [0, 2.12, 15];
    f.step(keys({ summon: true, inView: () => true }), DT);
    const w = f.walrus!;
    expect(w.arriving).toBe(true);
    let peak = w.seat[1], fastest = Math.abs(w.velocity[1]);
    run(f, 5, () => {
      peak = Math.max(peak, w.seat[1]);
      fastest = Math.max(fastest, Math.abs(w.velocity[1]));
      return keys();
    }, () => f.canMount);
    expect(f.canMount).toBe(true);
    expect(peak - 2.12).toBeLessThan(limit);
    expect(fastest).toBeLessThanOrEqual(6);
    expect(w.seat[1]).toBeCloseTo(2.12);
  });

  it('recalls the visible walrus around a pillar from his actual position', () => {
    const f = new Flyer({ ...world, blocks: [{ kind: 'rock', min: [-2,0,6], max: [2,55,8] }] });
    call(f);
    run(f, f.walrusCooldown);
    f.walrus!.seat = [0, 2.12, 15];
    f.step(keys({ summon: true, inView: () => true }), DT);
    const w = f.walrus!;
    expect(w.arriving).toBe(true);
    expect(w.previous).toEqual([0, 2.12, 15]);
    run(f, 5, () => {
      if (w.seat[2] >= 5.06 && w.seat[2] <= 8.94) expect(Math.abs(w.seat[0])).toBeGreaterThan(2.94);
      return keys();
    });
    expect(f.canMount).toBe(true);
  });

  it('ignores an off-centre drop and a pass through the back from below', () => {
    const f = new Flyer(world);
    call(f);
    const [x, y, z] = f.walrus!.seat;
    f.mode = 'air';
    f.pos = [x, y, z];
    f.vel[1] = 6;
    run(f, 0.4);
    expect(f.mode).toBe('air');
    f.pos[0] += 2.5;
    run(f, 1.2);
    expect(f.mode).toBe('ground');
  });

  it('bounces off a thin wall at top speed even while swimming into it', () => {
    const f = aboard({ ...world, blocks: [{ kind: 'tower', min: [-50, 0, 160], max: [50, 20, 160.1] }] });
    const drive = keys({ forward: true, shift: true, sink: true });
    run(f, 5, drive, () => f.vel[2] < 0);
    expect(f.mode).toBe('mounted');
    expect(f.pos[2]).toBeGreaterThan(158);
    expect(f.pos[2]).toBeLessThan(159.1);
    expect(f.pos[1]).toBeGreaterThan(2);
    expect(f.walrus!.bounceSpeed).toBeCloseTo(FAST_SWIM);
    const impactZ = f.pos[2], rebound = -f.vel[2];
    expect(rebound).toBeGreaterThan(0.7 * FAST_SWIM);
    run(f, 0.15, drive);
    // Keep at least half the rebound speed on average against the thrust.
    expect(impactZ - f.pos[2]).toBeGreaterThan(0.5 * rebound * 0.15);
    expect(f.walrus!.bounceSpeed).toBe(0);
  });

  it.each([0, 20])('springs up from a dive onto a surface at %i m and keeps moving forward', height => {
    const f = aboard({ ...world, blocks: height ? [{ kind: 'platform', min: [-30, 0, 10], max: [30, height, 100] }] : [] });
    const w = f.walrus!;
    w.seat = [0, height + 18, 20];
    run(f, 1.5, keys({ sink: true, forward: true }), () => f.vel[1] > 0);
    expect(f.pos).toEqual(w.seat);
    expect(f.pos[1] - height).toBeGreaterThan(1.95);
    expect(f.pos[1] - height).toBeLessThan(2.4);
    expect(f.vel[1]).toBeGreaterThan(18);
    expect(f.vel[2]).toBeGreaterThan(12);
    run(f, 0.2);
    expect(f.pos[1] - height).toBeGreaterThan(5);
  });

  it.each([3.8, 4.2])('judges a 50 m/s pass by the speed into a diagonal wall (%f m/s)', async inward => {
    await CitySolid.ready;
    const solid = new CitySolid([{
      centre: [0, 10, 0], reach: 50, mesh: () => ({
        vertices: new Float32Array([-30, 0, 30, 30, 0, -30, 30, 20, -30, -30, 20, 30]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      }),
    }]);
    onTestFinished(() => solid.rapier.free());
    const f = aboard({ ...world }), w = f.walrus!, s = Math.SQRT1_2;
    f.world.solid = solid;
    w.seat = [-0.95 * s, 10, -0.95 * s];
    solid.focus(w.seat, true);
    w.velocity[0] = (inward + 50) * s;
    w.velocity[2] = (inward - 50) * s;
    f.step(keys(), DT);
    const across = (f.vel[0] + f.vel[2]) * s;
    expect((f.vel[0] - f.vel[2]) * s).toBeGreaterThan(49);
    if (inward < 4) {
      expect(across).toBeCloseTo(0, 2);
      expect(w.bounceSpeed).toBe(0);
      // Keep pressing slightly into the same face for another 25 metres.
      const rub = keys({ forward: true, shift: true, cameraYaw: 3 * Math.PI / 4 - 0.05 });
      for (let i = 0; i < 60; i++) {
        f.step(rub, DT);
        expect(w.bounceSpeed).toBe(0);
        expect(f.pos[0] - f.prevPos[0]).toBeGreaterThan(0.25);
      }
      expect(f.pos[1]).toBeCloseTo(10, 2);
      expect(-(f.pos[0] + f.pos[2]) * s).toBeCloseTo(0.94, 1);
    } else {
      expect(across).toBeLessThan(-3);
      expect(w.bounceSpeed).toBeGreaterThan(4);
    }
  });

  it('does not summon through walls', () => {
    const closed = new Flyer({ ...world, blocks: [{ kind: 'rock', min: [-5, 2.05, -5], max: [5, 3, 5] }] });
    closed.step(keys({ summon: true }), DT);
    expect(closed.walrus).toBeNull();
    expect(closed.walrusCooldown).toBe(0);
  });
});

describe('seated pose', () => {
  const fey = useCharacter();

  // Measure across her own shoulders, even in the middle of a turn.
  // Both straight arms would add about 97 cm to the shoulder span.
  function armSpread() {
    const point = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
    const shoulders = point('upperArmL').sub(point('upperArmR'));
    return point('handL').sub(point('handR')).sub(shoulders).dot(shoulders.normalize());
  }

  it('lifts her right shoulder and dips her chin into the whistle, then eases back down', () => {
    const f = new Flyer(world);
    fey.update(f, 1 / 60);
    const joint = (name: string) => fey.root.getObjectByName(name)!;
    const lips = () => joint('head').localToWorld(new Vector3(0, 0.036, 0.288));
    const shoulder = () => joint('upperArmR').getWorldPosition(new Vector3()).y;
    const fingertip = () => joint('index3R').localToWorld(new Vector3(-0.09, -0.008, 0.004));
    const resting = { mouth: lips().y, shoulder: shoulder() };
    let last = fingertip();
    for (let frame = 1; frame <= Math.ceil(60 * WHISTLE.end); frame++) {
      f.step(keys({ summon: frame === 1 }), DT);
      f.step(keys(), DT);
      fey.update(f, 1 / 60);
      const tip = fingertip(), t = f.walrus!.age;
      expect(tip.distanceTo(last)).toBeLessThan(0.085);
      if (t >= WHISTLE.contact && t < WHISTLE.contact + 1 / 60) {
        expect(shoulder()).toBeGreaterThan(resting.shoulder + 0.015);
        expect(lips().y).toBeLessThan(resting.mouth - 0.012);
      }
      if (t >= WHISTLE.contact && t <= WHISTLE.release) {
        expect(tip.distanceTo(lips())).toBeLessThan(0.015);
        const thumb = joint('thumb3R').localToWorld(new Vector3(-0.056, -0.071, 0.031));
        expect(thumb.distanceTo(lips())).toBeLessThan(0.015);
      }
      last = tip;
    }
    expect(last.distanceTo(lips())).toBeGreaterThan(0.45);
  });

  it('curls and opens the fingers, then blends straight into the wingsuit', () => {
    const f = aboard();
    f.walrus!.seat[1] = 100;
    run(f, 0.25);
    fey.update(f, 1 / 60);
    f.step(keys({ jump: true, cameraYaw: Math.PI / 2 }), DT);
    const index = fey.root.getObjectByName('index2L')!, wrist = fey.root.getObjectByName('handL')!;
    const initial = index.quaternion.clone(), last = new Vector3();
    for (let frame = 1; frame <= 42; frame++) {
      run(f, 1 / 60);
      fey.update(f, 1 / 60);
      if (frame === 8) expect(index.quaternion.angleTo(initial)).toBeGreaterThan(0.3);
      if (frame === 19) expect(index.quaternion.angleTo(initial)).toBeLessThan(0.15);
      const p = fey.root.worldToLocal(wrist.getWorldPosition(new Vector3()));
      if (frame >= 23 && frame <= 28) expect(p.distanceTo(last)).toBeLessThan(0.2);
      last.copy(p);
    }
    expect(f.mode).toBe('flying');
    expect(fey.state.suit).toBeGreaterThan(0.95);
  });

  it('keeps the push on the moving back as the walrus starts coasting', () => {
    const f = aboard(), view = new WalrusView();
    run(f, 4.3, keys({ forward: true, shift: true }));
    fey.update(f, 1 / 60);
    f.step(keys({ jump: true }), DT);
    run(f, 0.075);
    fey.update(f, 1 / 60);
    view.update(f);
    const hips = view.worldToLocal(fey.root.getObjectByName('hips')!.getWorldPosition(new Vector3()));
    expect(Math.abs(hips.z)).toBeLessThan(0.035);
    expect(Math.abs(hips.y)).toBeLessThan(0.055);
  });

  it.each([90, -135, 179, -179, 180])('turns the rider through %i degrees onto the camera line', degrees => {
    const f = aboard(), cameraYaw = degrees * Math.PI / 180;
    run(f, 2, keys({ forward: true }));
    fey.update(f, 1 / 60);
    f.step(keys({ jump: true, cameraYaw }), DT);
    const [x, , z] = f.pos;
    const heading = new Vector3(Math.sin(cameraYaw), 0, Math.cos(cameraYaw));
    const last = fey.root.quaternion.clone();
    for (let i = 1; i <= 36; i++) {
      run(f, 1 / 60, keys({ cameraYaw: cameraYaw + 1 }));
      fey.update(f, 1 / 60);
      const { position, quaternion } = fey.root;
      expect((position.x - x) * heading.z - (position.z - z) * heading.x).toBeCloseTo(0, 4);
      expect(quaternion.angleTo(last)).toBeLessThan(0.32);
      if (i >= 24) expect(fey.root.getWorldDirection(new Vector3()).dot(heading)).toBeGreaterThan(0.99);
      last.copy(quaternion);
    }
  });

  it.each([
    ['hop', 0], ['leap', 0], ['reach', -45], ['side', 90], ['twist', 135], ['back', -180],
  ] as const)('keeps the arms swinging through the %s dismount without locking both elbows or flipping a wrist', (kind, yaw) => {
    const f = aboard(), cameraYaw = yaw * Math.PI / 180;
    if (kind !== 'hop') f.walrus!.seat[1] = 100;
    run(f, 0.25);
    fey.update(f, 1 / 60);
    const joints = ['lowerArmL', 'lowerArmR', 'handL', 'handR'].map(name => fey.root.getObjectByName(name)!.quaternion);
    const previous = joints.map(q => q.clone());
    f.step(keys({ jump: true, cameraYaw }), DT);
    expect(f.walrus!.departure?.kind).toBe(kind);
    for (let i = 0; i < 48; i++) {
      run(f, 1 / 60, keys({ cameraYaw }));
      fey.update(f, 1 / 60);
      // The wingsuit needs the full arm span once it opens.
      if (fey.state.suit > 0.8 || f.mode === 'ground') break;
      expect(armSpread()).toBeLessThan(0.85);
      for (const [j, q] of joints.entries()) {
        expect(previous[j].angleTo(q)).toBeLessThan(Math.PI / 4);
        previous[j].copy(q);
      }
    }
  });

  it('lets her spring up when the walrus dives out from under her', () => {
    const f = aboard(), w = f.walrus!;
    w.seat[1] = 150;
    run(f, 2, keys({ shift: true, sink: true }));
    fey.update(f, 1 / 60);
    f.step(keys({ jump: true, cameraYaw: -Math.PI / 2 }), DT);
    const launch = w.seat[1];
    run(f, 0.1);
    fey.update(f, 1 / 60);
    expect(w.seat[1]).toBeLessThan(launch - 3);
    expect(fey.root.position.y).toBeGreaterThan(launch - 0.07);
  });

  it.each([-1, 1])('releases the leading hand first on a diagonal jump to side %i', side => {
    const f = aboard();
    f.hurt = 0;
    fey.update(f, 1 / 60);
    f.step(keys({ cameraYaw: side * Math.PI / 4, jump: true }), DT);
    run(f, 0.14);
    fey.update(f, 1 / 60);
    const palm = (side: string) => fey.root.getObjectByName('middle3' + side)!.getWorldPosition(new Vector3());
    expect((palm('L').y - palm('R').y) * side).toBeGreaterThan(0.24);
  });

  it('pulls out of a headfirst dive before the catch and keeps rotating smoothly into the seat', () => {
    const waiting = new Flyer(world);
    call(waiting);
    const f = flying(empty, [0.12, 307, -0.7], [0, -25, 2]);
    f.hip = fey.hipHeight;
    const w = f.walrus = waiting.walrus!;
    w.yaw = 0;
    w.seat = [0, 300, 0];
    w.previous = [...w.seat];
    const dive = new Quaternion(), previous = new Quaternion();
    let pullout = 0;
    for (let i = 0; i < 45; i++) {
      run(f, 1 / 60);
      fey.update(f, 1 / 60);
      const q = fey.root.quaternion;
      if (!i) dive.copy(q);
      else expect(q.angleTo(previous)).toBeLessThan(0.27);
      if (f.mode === 'flying') pullout = q.angleTo(dive);
      previous.copy(q);
    }
    expect(pullout).toBeGreaterThan(0.8);
    expect(f.mode).toBe('mounted');
  });

  it.each(['drop', 'glide'] as const)('raises the hands progressively on a steep %s and keeps the same plant', name => {
    const sample = (degrees: number) => {
      const f = new Flyer(world);
      f.hip = fey.hipHeight;
      call(f);
      const w = f.walrus!, pitch = degrees * Math.PI / 180;
      w.yaw = 0;
      w.seat = [0, 300, 0];
      f.mode = name === 'glide' ? 'flying' : 'air';
      f.pos = [0.12, 301, -0.16];
      f.vel = [0, -18 * Math.sin(pitch), 18 * Math.cos(pitch)];
      w.board(f);
      f.mode = 'mounted';
      const { duration, seat } = w.entry!.move;
      const wrist = (phase: number) => {
        f.modeTime = phase * duration;
        w.carry(f);
        fey.update(f, 1 / 60);
        return fey.root.worldToLocal(fey.root.getObjectByName('handL')!.getWorldPosition(new Vector3()));
      };
      return { lift: wrist(name === 'glide' ? 0.35 : 0.28).y, plant: wrist(seat) };
    };
    const low = sample(20), angled = sample(52.5), above = sample(90);
    expect(angled.lift - low.lift).toBeGreaterThan(0.07);
    expect(above.lift - angled.lift).toBeGreaterThan(0.07);
    expect(angled.plant.distanceTo(low.plant)).toBeLessThan(0.01);
    expect(above.plant.distanceTo(low.plant)).toBeLessThan(0.01);
  });

  it.each(['drop', 'glide'] as const)('carries the %s through the knees and wrists before the chest settles', name => {
    const f = new Flyer(world);
    f.hip = fey.hipHeight;
    call(f);
    const w = f.walrus!, glide = name === 'glide';
    w.yaw = 0;
    w.seat = [0, 300, 0];
    w.previous = [...w.seat];
    f.mode = glide ? 'flying' : 'air';
    f.modeTime = 0.7;
    f.suit = glide ? 1 : 0;
    f.pos = glide ? [-3, 300.76, 0.2] : [0.12, 302.42, -0.16];
    f.prevPos = [...f.pos];
    f.vel = glide ? [33, -0.75, -2.2] : [0, -2.3, 0];
    f.yaw = Math.atan2(-f.pos[0], -f.pos[2]);
    const point = (joint: string) => fey.root.worldToLocal(fey.root.getObjectByName(joint)!.getWorldPosition(new Vector3()));
    const gap = (joint: string) => Math.abs(point(joint + 'L').y - point(joint + 'R').y);
    let knees = 0, reach = 0, atSeat = 0, lowest = Infinity, head = 0;
    for (let frame = 0; frame < 80; frame++) {
      run(f, 1 / 60);
      fey.update(f, 1 / 60);
      if (f.mode === 'air') knees = gap('lowerLeg');
      head = point('head').y - point('hips').y;
      if (!w.entry) continue;
      expect(w.entry.move.name).toBe(name);
      if (w.entry.phase < w.entry.move.seat) {
        if (w.entry.phase > 0.15) expect(armSpread()).toBeLessThan(0.85);
        reach = Math.max(reach, gap('hand'));
        // Folding the legs mustn't pull the falling hips toward the floor.
        expect(fey.root.position.y).toBeCloseTo(f.pos[1] + w.heave * w.follow, 4);
      } else {
        if (!atSeat) {
          atSeat = head;
          expect(gap('hand')).toBeGreaterThan(0.035);
          expect(Math.abs(point('footL').z - point('footR').z)).toBeGreaterThan(0.045);
        }
        if (w.entry.phase > w.entry.move.seat + 0.1) expect(gap('hand')).toBeLessThan(0.01);
        if (w.entry.phase > w.entry.move.seat + 0.18) expect(point('footL').z).toBeCloseTo(point('footR').z, 2);
        lowest = Math.min(lowest, head);
      }
    }
    if (!glide) expect(knees).toBeGreaterThan(0.13);
    expect(reach).toBeGreaterThan(0.22);
    expect(atSeat - lowest).toBeGreaterThan(0.05);
    expect(head - lowest).toBeGreaterThan(0.08);
  });

  it.each([
    ['back', 0, 2, 0, 0, -6, 0],
    ['tail', 0, 0.99, -4, 0, -4, 33],
    ['flank', 4, 0.9, 0, -40, -3, 0],
    ['head', 0, 0.93, 4, 0, -3, -50],
  ] as const)('keeps both knees moving smoothly when boarding from the %s', (kind, x, y, z, vx, vy, vz) => {
    const waiting = new Flyer(world);
    call(waiting);
    const f = kind === 'back' ? waiting : flying(empty, [x, 300 + y, z], [vx, vy, vz]);
    if (kind === 'back') {
      f.mode = 'air';
      f.modeTime = 0.3;
      f.pos = [x, 300 + y, z];
      f.vel = [vx, vy, vz];
    }
    f.hip = fey.hipHeight;
    const w = f.walrus = waiting.walrus!;
    w.yaw = 0;
    w.seat = [0, 300, 0];
    w.previous = [...w.seat];
    const knees = ['lowerLegL', 'lowerLegR'].map(name => fey.root.getObjectByName(name)!);
    let previous: Vector3[] | undefined, largestStep = 0, spread = 0;
    for (let i = 0; i < 80; i++) {
      run(f, 1 / 60);
      fey.update(f, 1 / 60);
      if (!w.entry || w.entry.phase < 0.12) continue;
      expect(w.entry.kind).toBe(kind);
      // Measure in her turning frame so the pivot and the walrus's speed
      // don't mask a knee flipping as the heel swings under the hip.
      const current = knees.map(knee => fey.root.worldToLocal(knee.getWorldPosition(new Vector3())));
      for (const [j, p] of current.entries()) {
        if (previous) largestStep = Math.max(largestStep, p.distanceTo(previous[j]));
        spread = Math.max(spread, Math.abs(p.x));
      }
      previous = current;
    }
    expect(previous).toBeDefined();
    expect(largestStep).toBeLessThan(0.1);
    if (kind === 'back') expect(spread).toBeLessThan(0.33);
  });

  it('keeps the full cape over both shoulders and clear of the moving back', () => {
    const f = aboard(), view = new WalrusView(), cape = fey.wings;
    const ray = new Raycaster();
    const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
    const { uv, position } = cape.geometry.attributes;
    const centre = Array.from({ length: uv.count }, (_, i) => i).filter(i => uv.getX(i) === 0.5);
    for (const controls of [keys(), keys({ right: true, rise: true }), keys({ left: true, sink: true })]) {
      for (let i = 0; i < 20; i++) {
        run(f, 1 / 30, controls);
        fey.update(f, 1 / 30);
      }
      view.update(f);
      view.updateMatrixWorld();
      cape.updateMatrixWorld();
      for (const side of ['L', 'R']) {
        const shoulder = joint('upperArm' + side).lerp(joint('lowerArm' + side), 0.2);
        ray.set(shoulder, new Vector3(0, 1, 0).applyQuaternion(cape.quaternion));
        const cover = ray.intersectObject(cape)[0];
        expect(cover?.distance).toBeGreaterThan(0.045);
        expect(cover?.distance).toBeLessThan(0.09);
      }
      // Measure along the folds, including the portion lying on the hide.
      const seam = centre.map(i => cape.localToWorld(new Vector3().fromBufferAttribute(position, i)));
      const length = seam.slice(1).reduce((sum, p, i) => sum + p.distanceTo(seam[i]), 0);
      expect(length).toBeGreaterThan(1);
      expect(length).toBeLessThan(1.12);
      const down = new Vector3(0, -1, 0).applyQuaternion(view.quaternion);
      for (const p of [seam[Math.floor(centre.length * 0.8)], seam.at(-1)!]) {
        ray.set(p.clone().addScaledVector(down, -1), down);
        const gap = ray.intersectObject(view)[0].distance - 1;
        expect(gap).toBeGreaterThan(0);
        if (!controls.moveRight) expect(gap).toBeLessThan(0.065);
      }
    }
  });

  it.each([[-1, false, 0], [1, true, 0], [1, false, -1.6], [-1, true, 1.3]] as const)('plants one wrist and swings the free arm on side %i (jumping %s, z %f)', (side, jumping, z) => {
    const f = new Flyer(world), view = new WalrusView();
    f.hip = fey.hipHeight;
    call(f);
    const w = f.walrus!;
    w.yaw = 0;
    f.pos = [w.seat[0] + 2.7 * side, f.hip, w.seat[2] + z];
    f.yaw = Math.atan2(-side * 2.7, -z);
    fey.update(f, 1 / 60);
    f.step(keys({ jump: true, forward: jumping, cameraYaw: f.yaw }), DT);
    if (jumping) run(f, 0.9, keys(), () => !!w.entry);
    expect(w.entry?.kind).toBe('flank');
    const pose = (phase: number) => {
      while (w.entry && w.entry.phase < phase) {
        run(f, 1 / 60);
        fey.update(f, 1 / 60);
      }
      view.update(f);
      view.updateMatrixWorld();
    };
    const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
    if (!jumping) {
      pose(BOARD.takeoff);
      expect(joint('hips').y).toBeLessThan(f.hip - 0.16);
      const coil = fey.root.worldToLocal(joint('hips'));
      expect(side * coil.x).toBeLessThan(-0.035);
      expect(coil.z).toBeLessThan(-0.05);
      expect(Math.abs(Math.min(joint('toeL').y, joint('toeR').y) - 0.02)).toBeLessThan(0.02);
    }
    const planted = side > 0 ? 'L' : 'R', free = side > 0 ? 'R' : 'L';
    const hold = () => {
      const down = new Vector3(0, -1, 0).applyQuaternion(view.quaternion);
      const ray = new Raycaster(joint('middle3' + planted).addScaledVector(down, -1), down);
      expect(Math.abs(ray.intersectObject(view)[0].distance - 1)).toBeLessThan(0.04);
      return view.worldToLocal(joint('hand' + planted));
    };
    pose(BOARD.grip + 0.02);
    const palm = hold(), hips = view.worldToLocal(joint('hips'));
    expect(palm.z).toBeCloseTo(w.entry!.move.contact[2] / 100, 2);
    if (z) expect(Math.sign(z) * palm.z).toBeGreaterThan(0.25);
    const freeHand = view.worldToLocal(joint('hand' + free));
    pose(BOARD.release - 0.02);
    expect(hold().distanceTo(palm)).toBeLessThan(0.02);
    expect(view.worldToLocal(joint('hand' + free)).y).toBeGreaterThan(freeHand.y + 0.3);
    expect(side * (hips.x - view.worldToLocal(joint('hips')).x)).toBeGreaterThan(0.09);

    // The outside boot swings above the hip, then forward past the
    // tucked heel. Measure the scissor in her turning frame.
    const local = (bone: string) => fey.root.worldToLocal(joint(bone));
    pose(BOARD.release + 0.09);
    expect(local('foot' + free).y - local('hips').y).toBeGreaterThan(0.12);
    pose(BOARD.apex);
    expect(local('foot' + free).z - local('foot' + planted).z).toBeGreaterThan(0.65);

    // The near palm gets to the neck while the other hand and hips
    // are still falling. It stays planted as both bodies take the load.
    pose(BOARD.seat - 0.03);
    const brace = hold();
    const head = () => view.worldToLocal(joint('head')).y - view.worldToLocal(joint('hips')).y;
    const high = head();
    expect(view.worldToLocal(joint('hips')).y).toBeGreaterThan(0.025);
    expect(view.worldToLocal(joint('hand' + free)).y).toBeGreaterThan(brace.y + 0.025);
    pose(BOARD.seat + 0.085);
    expect(hold().distanceTo(brace)).toBeLessThan(0.025);
    expect(high - head()).toBeGreaterThan(0.1);
    expect(w.dip).toBeGreaterThan(0.075);
  });

  it.each([[2.7, 0], [0.2, 3], [0.4, -3]])('keeps the elbows and wrists turning through takeoff from (%f, %f)', (x, z) => {
    const f = new Flyer(world);
    f.hip = fey.hipHeight;
    call(f);
    const w = f.walrus!;
    w.yaw = 0;
    f.pos = [w.seat[0] + x, f.hip, w.seat[2] + z];
    f.yaw = Math.atan2(-x, -z);
    for (let i = 0; i < 20; i++) fey.update(f, 1 / 60);
    const arms = ['upperArmL', 'upperArmR', 'lowerArmL', 'lowerArmR', 'handL', 'handR']
      .map(name => fey.root.getObjectByName(name)!.quaternion);
    const previous = arms.map(q => q.clone());
    f.step(keys({ jump: true }), DT);
    expect(w.entry).toBeDefined();
    while (w.entry) {
      run(f, 1 / 60);
      fey.update(f, 1 / 60);
      expect(armSpread()).toBeLessThan(0.85);
      for (const [i, q] of arms.entries()) {
        expect(previous[i].angleTo(q)).toBeLessThan(Math.PI / 4);
        previous[i].copy(q);
      }
    }
  });

  it.each([[-1, 1], [1, 1], [1, 0.25]])('springs off the moving flipper without a second hold (side %i, render phase %f)', (side, alpha) => {
    const f = new Flyer(world), view = new WalrusView();
    f.hip = fey.hipHeight;
    call(f);
    const w = f.walrus!;
    w.seat = [0, 4.65, 0];
    w.yaw = 0;
    f.pos = [0, f.hip, 0];
    f.yaw = -side * Math.PI / 2;
    f.step(keys({ jump: true }), DT);
    run(f, 0.5, keys(), () => f.mode === 'mounted');
    expect(w.entry).toMatchObject({ kind: 'flipper', side });
    const fin = view.children.find(p => p.position.z > 0 && p.position.x * side > 0)!;
    const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
    const pose = (phase: number) => {
      while (w.entry && w.boardPhase(alpha) < phase) {
        run(f, 1 / 60);
        f.renderAlpha = alpha;
        f.renderPos = new Vector3(...f.prevPos).lerp(new Vector3(...f.pos), alpha).toArray();
        fey.update(f, 1 / 60);
        expect(armSpread()).toBeLessThan(0.85);
      }
      view.update(f);
      view.updateMatrixWorld();
    };
    pose(BOARD.grip);
    const grip = ['L', 'R'].map(s => fin.worldToLocal(joint('hand' + s)));
    const low = joint('hips');
    pose(BOARD.release - 0.02);
    for (const [i, s] of ['L', 'R'].entries()) {
      expect(fin.worldToLocal(joint('hand' + s)).distanceTo(grip[i])).toBeLessThan(0.035);
      const p = fin.worldToLocal(joint('middle3' + s));
      const ray = new Raycaster(fin.localToWorld(new Vector3(p.x, 1, p.z)),
        new Vector3(0, -1, 0).transformDirection(fin.matrixWorld));
      expect(Math.abs(p.y - (1 - ray.intersectObject(view)[0].distance))).toBeLessThan(0.035);
    }
    expect(joint('hips').y).toBeGreaterThan(low.y + 0.2);
    pose(BOARD.apex);
    expect(joint('hips').y).toBeGreaterThan(w.seat[1] + 0.5);
    for (const s of ['L', 'R']) expect(joint('hand' + s).y).toBeGreaterThan(w.seat[1] + 0.5);
    run(f, 0.5);
    expect(w.entry).toBeUndefined();
    expect(f.pos).toEqual(w.seat);
  });

  it.each([
    ['head', 1.8, 3, false], ['head', -0.4, 3, true],
    ['tail', 1.8, -3, false], ['tail', -0.4, -3, true],
  ] as const)('pushes off the %s at (%f, %f) and clears the hide (jumping %s)', (kind, x, z, jumping) => {
    const f = new Flyer(world), view = new WalrusView();
    f.hip = fey.hipHeight;
    call(f);
    const w = f.walrus!;
    w.yaw = 0;
    f.pos = [w.seat[0] + x, f.hip, w.seat[2] + z];
    f.yaw = Math.atan2(-x, -z);
    f.step(keys({ jump: true, forward: jumping, cameraYaw: f.yaw }), DT);
    if (!w.entry) run(f, 0.8, keys(), () => !!w.entry);
    expect(w.entry).toMatchObject({ kind, side: Math.sign(x) });
    const pose = (phase: number) => {
      while (w.entry && w.entry.phase < phase) {
        run(f, 1 / 60);
        fey.update(f, 1 / 60);
      }
      view.update(f);
      view.updateMatrixWorld();
    };
    const joint = (name: string) => view.worldToLocal(fey.root.getObjectByName(name)!.getWorldPosition(new Vector3()));
    const gap = (bone: string) => {
      const p = joint(bone);
      const ray = new Raycaster(view.localToWorld(new Vector3(p.x, 1, p.z)), new Vector3(0, -1, 0).applyQuaternion(view.quaternion));
      return p.y - (1 - ray.intersectObject(view)[0].distance);
    };
    for (const t of [BOARD.grip, BOARD.load, BOARD.release - 0.02]) {
      pose(t);
      for (const side of ['L', 'R']) expect(Math.abs(gap('middle3' + side))).toBeLessThan(0.045);
    }
    pose(BOARD.apex);
    for (const side of ['L', 'R']) {
      expect(joint('hand' + side).y).toBeGreaterThan(0.6);
      expect(joint('foot' + side).y).toBeGreaterThan(0.2);
    }
    pose(BOARD.seat);
    expect(joint('hips').length()).toBeLessThan(0.01);
    expect(Math.abs(gap('middle3L'))).toBeLessThan(0.035);
  });

  it('clears the rump with both knees on the way up from behind', () => {
    const f = new Flyer(world), view = new WalrusView();
    call(f);
    const w = f.walrus!;
    w.yaw = 0;
    f.pos = [w.seat[0], f.hip, w.seat[2] - 3];
    f.step(keys({ jump: true }), DT);
    expect(w.entry?.kind).toBe('tail');
    for (let i = 0; i < BOARD.duration * 30; i++) {
      run(f, 1 / 30);
      view.update(f);
      fey.update(f, 1 / 30);
      if (i < 9 || i % 4 !== 0) continue;
      view.updateMatrixWorld();
      for (const bone of ['lowerLegL', 'lowerLegR']) {
        const knee = view.worldToLocal(fey.root.getObjectByName(bone)!.getWorldPosition(new Vector3()));
        const ray = new Raycaster(view.localToWorld(new Vector3(knee.x, 1, knee.z)), new Vector3(0, -1, 0).applyQuaternion(view.quaternion));
        const hit = ray.intersectObject(view)[0];
        if (hit) expect(knee.y - (1 - hit.distance)).toBeGreaterThan(0.025);
      }
    }
  });

  it('keeps both palms on the raised neck as the head pitches up and down', () => {
    const f = aboard(), view = new WalrusView();
    for (const controls of [keys(), keys({ rise: true }), keys({ sink: true })]) {
      run(f, 1, controls);
      view.update(f);
      view.updateMatrixWorld();
      fey.update(f, 1 / 30);
      const down = new Vector3(0, -1, 0).applyQuaternion(view.quaternion);
      for (const side of ['L', 'R']) for (const bone of ['middle1', 'middle3', 'index3']) {
        const joint = fey.root.getObjectByName(bone + side)!.getWorldPosition(new Vector3());
        const ray = new Raycaster(joint.addScaledVector(down, -1), down);
        const gap = ray.intersectObject(view)[0].distance - 1;
        expect(gap).toBeGreaterThan(-.005);
        expect(gap).toBeLessThan(.03);
      }
    }
  });

  it('keeps her heels tucked, inner feet against the hide and palms on the neck through a bank', () => {
    const f = aboard(), view = new WalrusView();
    for (let i = 0; i < 45; i++) {
      run(f, 1 / 30, keys({ forward: true, right: i > 36, rise: true }));
      view.update(f);
      fey.update(f, 1 / 30);
    }
    view.updateMatrixWorld();
    const joint = (name: string) => view.worldToLocal(fey.root.getObjectByName(name)!.getWorldPosition(new Vector3()));
    expect(joint('hips').length()).toBeLessThan(0.01);
    expect(fey.state.suit).toBe(0);
    const gap = (name: string) => {
      const v = joint(name);
      const ray = new Raycaster(view.localToWorld(new Vector3(v.x, 1, v.z)), new Vector3(0, -1, 0).applyQuaternion(view.quaternion));
      return v.y - (1 - ray.intersectObject(view)[0].distance);
    };
    expect(gap('hips')).toBeCloseTo(0.115, 2);
    for (const side of ['L', 'R']) {
      const knee = joint('lowerLeg' + side);
      const ankle = joint('foot' + side);
      expect(Math.abs(ankle.x)).toBeLessThan(0.44);
      expect(ankle.z).toBeLessThan(-0.075);
      expect(ankle.y).toBeGreaterThan(-0.30);
      expect(Math.abs(knee.x)).toBeLessThan(0.33);
      expect(knee.y).toBeGreaterThan(-0.16);
      expect(knee.z).toBeGreaterThan(0.24);
      expect(gap('toe' + side)).toBeGreaterThan(0.015);
      // From the centre of the arch, the hide should be half a foot-width
      // away along the inward axis, with its normal facing the inner edge.
      const foot = fey.root.getObjectByName('foot' + side)!;
      const rotation = foot.getWorldQuaternion(new Quaternion());
      const arch = new Vector3(0, -0.11, 0.064).applyQuaternion(rotation).add(foot.getWorldPosition(new Vector3()));
      const inward = new Vector3(side === 'L' ? -1 : 1, 0, 0).applyQuaternion(rotation);
      const [hit] = new Raycaster(arch, inward).intersectObject(view);
      expect(hit.distance).toBeGreaterThan(0.05);
      expect(hit.distance).toBeLessThan(0.10);
      expect(hit.face!.normal.dot(inward.applyQuaternion(view.quaternion.clone().invert()))).toBeLessThan(-0.85);
      expect(Math.abs(gap('middle3' + side))).toBeLessThan(0.025);
    }
  });
});
