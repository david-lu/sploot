import { describe, expect, it } from 'vitest';
import { Raycaster, Vector3 } from 'three';
import { ChaseCamera } from '../src/camera';
import { Flyer } from '../src/flight';
import { FAST_SWIM, SWIM_SPEED } from '../src/walrus';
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
    expect(f.vel[2]).toBeCloseTo(FAST_SWIM, 1);
    expect(f.vel[1]).toBeLessThan(-10);
    run(f, 0.65);
    expect(f.vel[2]).toBeGreaterThan(25);
    run(f, 3);
    const at = [...f.pos];
    run(f, 1);
    expect(f.pos).toEqual(at);
    expect(f.vel).toEqual([0, 0, 0]);
  });

  it.each([[false, 25.6], [true, 54.4]] as const)(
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
    const frame = () => chase.follow(world, target, want, eye, 0.25, 1 / 60, undefined, true);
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
    expect(f.vel[1]).toBeCloseTo(54.4);
  });

  it.each([[2.7,0,'flank',1], [-2.7,0,'flank',-1], [0,-3,'rear',1], [0,3,'front',1]] as const)(
    'boards at (%i, %i) with the %s animation', (x,z,kind,side) => {
      const f = new Flyer(world);
      call(f);
      const w = f.walrus!;
      w.yaw = 0;
      f.pos = [w.seat[0]+x, f.hip, w.seat[2]+z];
      f.step(keys({ jump: true }), DT);
      expect(w.entry).toMatchObject({ kind, side });
      run(f, 0.75);
      expect(f.pos[1]).toBeGreaterThan(w.seat[1]);
      run(f, 0.8);
      expect(f.pos).toEqual(w.seat);
    });

  it.each([
    ['leap', 0, 0], ['leap', 1, 0], ['back', -1, 0],
    ['reach', 1, -1], ['reach', 1, 1], ['side', 0, -1], ['side', 0, 1],
    ['twist', -1, -1], ['twist', -1, 1],
  ] as const)(
    'pushes off into a %s dismount for forward %i, right %i', (kind, moveForward, moveRight) => {
      const f = aboard();
      f.step(keys({ moveForward, moveRight, jump: true }), DT);
      const jump = f.walrus!.departure!;
      expect(jump.kind).toBe(kind);
      if (moveRight) expect(jump.side).toBe(-moveRight);
      expect(f.mode).toBe('air');
      expect(f.vel[1]).toBeGreaterThan(5);
      const forward = moveRight || moveForward ? moveForward : 1;
      const scale = 5.5 / Math.hypot(forward, moveRight);
      expect(f.vel[0] - f.walrus!.velocity[0]).toBeCloseTo(-moveRight * scale);
      expect(f.vel[2] - f.walrus!.velocity[2]).toBeCloseTo(forward * scale);
      run(f, 0.2, keys({ moveRight: -moveRight, back: true }));
      expect(f.walrus!.departure).toBe(jump);
      run(f, 0.6);
      expect(f.walrus!.departure).toBeUndefined();
    });

  it('preserves the stick angle across the yaw seam while choosing the leading arm', () => {
    const f = aboard();
    f.walrus!.yaw = f.yaw = 3;
    f.step(keys({ cameraYaw: 3, moveForward: 0.8, moveRight: -0.5, jump: true }), DT);
    expect(f.walrus!.departure).toMatchObject({ kind: 'reach', side: 1 });
    expect(Math.atan2(f.vel[0], f.vel[2])).toBeCloseTo(3 + Math.atan2(0.5, 0.8) - 2 * Math.PI);
  });

  it('stays mounted when jump is pressed while aiming the bow', () => {
    const f = aboard();
    f.step(keys({ jump: true, aimingBow: true }), DT);
    expect(f.mode).toBe('mounted');
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('air');
  });

  it('jumps toward the camera-relative input and chooses the pose on that side of the mount', () => {
    const f = aboard();
    f.step(keys({ cameraYaw: -Math.PI / 2, forward: true, jump: true }), DT);
    expect(f.walrus!.departure).toMatchObject({ kind: 'side', side: -1 });
    expect(f.vel[0]).toBeLessThan(-5);
    expect(f.vel[2]).toBeCloseTo(0);
  });

  it('floats over a raised roof edge without losing speed', () => {
    const f = aboard({ ...world, blocks: [{ kind: 'rock', min: [-50, 0, 8], max: [50, 0.53, 8.25] }] });
    run(f, 1.7, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(16);
    expect(f.vel[2]).toBeGreaterThan(18);
    expect(f.pos[1]).toBeGreaterThan(2.45);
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

  it('keeps Space free for the wingsuit throughout a jump from a hover', () => {
    const f = aboard();
    run(f, 1, keys({ rise: true }));
    run(f, 3);
    f.step(keys({ jump: true }), DT);
    run(f, 0.45);
    expect(f.canMount).toBe(false);
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('flying');
  });

  it('lets her approach on foot without walking through the belly', () => {
    const f = new Flyer(world);
    call(f);
    const [x, , z] = f.walrus!.seat;
    run(f, 0.65, keys({ cameraYaw: Math.atan2(x, z), forward: true }));
    expect(Math.hypot(f.pos[0] - x, f.pos[2] - z)).toBeGreaterThan(1.3);
    expect(f.canMount).toBe(true);
  });

  it('leaves a hovering mount behind on a jump and allows a return on foot', () => {
    const f = aboard();
    f.step(keys({ jump: true }), DT);
    run(f, 2);
    expect(f.mode).toBe('ground');
    expect(f.canMount).toBe(false);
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
    run(f, 1);
    expect(f.walrus!.entry?.kind).toBe('landing');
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

  it('lands across a stationary back and stays on its back as it picks up speed', () => {
    const f = flying(empty, [0, 500, -1], [0, -8, 80]);
    const waiting = new Flyer(world);
    call(waiting);
    f.walrus = waiting.walrus!;
    f.walrus.seat = [0, 499.3, 0];
    run(f, 0.08);
    expect(f.mode).toBe('mounted');
    expect(Math.abs(f.pos[2] - f.walrus.seat[2])).toBeLessThan(0.8);
  });

  it.each([[1.53, -0.35], [-1.5, 0.3], [0, -2.4], [0, 1.72]])(
    'catches a drop on a rotated back at local (%i, %i)', (side, along) => {
      const f = new Flyer(world);
      call(f);
      const w = f.walrus!;
      w.yaw = Math.PI / 2;
      f.mode = 'air';
      f.pos = [w.seat[0] + along, w.seat[1] + 2.6, w.seat[2] - side];
      run(f, 0.8);
      expect(w.entry?.kind).toBe('landing');
      run(f, 0.8);
      expect(f.pos).toEqual(w.seat);
    });

  it.each([
    [0, -3.2, 0, 15, 'glide', 1],
    [0, -4, 0, 96, 'glide', 1],
    [2.8, 0, -32, 0, 'swing', 1],
    [-2.8, 0, 54, 0, 'swing', -1],
    [-2.3, -1.2, 27, 14, 'swing', -1],
    [0, 3.2, 0, -51, 'pivot', 1],
  ] as const)('flies in at (%i,%i) with velocity (%i,%i) and uses %s', (x, z, vx, vz, kind, side) => {
    const f = flying(empty, [x, 400.55, z], [vx, -0.4, vz]);
    const waiting = new Flyer(world);
    call(waiting);
    const w = f.walrus = waiting.walrus!;
    w.yaw = 0;
    w.seat = [0, 400, 0];
    run(f, 0.22, keys(), () => f.mode === 'mounted');
    expect(w.entry?.kind).toBe(kind);
    if (kind === 'swing') expect(w.entry!.side).toBe(side);
    expect(Math.hypot(f.vel[0], f.vel[2])).toBeLessThanOrEqual(FAST_SWIM + 1e-6);
    const time = run(f, 1.15, keys(), () => !w.entry);
    if (vz === 96) expect(time).toBeLessThan(0.7);
    if (vz === 15) expect(time).toBeGreaterThan(0.8);
    expect(f.pos).toEqual(w.seat);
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
    expect(w.landed(f, 0.74)).toBe(true);
    f.prevPos[1] = f.pos[1] = 400;
    expect(w.landed(f, 0.74)).toBe(true);
    f.prevPos[1] = f.pos[1] = 399.4;
    expect(w.landed(f, 0.74)).toBe(false);
    f.prevPos[1] = f.pos[1] = 402;
    expect(w.landed(f, 0.74)).toBe(false);
    f.prevPos = [0, 399.9, 0]; f.pos = [0, 400.4, 0];
    expect(w.landed(f, 0.74)).toBe(false);
    const blocked = new Flyer({ ...world, blocks: [{ kind: 'rock', min: [0.68,399,-4], max: [0.73,403,4] }] });
    blocked.mode = 'air';
    blocked.prevPos = [1.42, 401.4, 0]; blocked.pos = [1.42, 400.6, 0];
    expect(w.landed(blocked, blocked.hip)).toBe(false);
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

  it('recalls the visible walrus around a pillar from his actual position', () => {
    const f = new Flyer({ ...world, blocks: [{ kind: 'rock', min: [-2,0,6], max: [2,55,8] }] });
    call(f);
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

  it('does not summon through walls and stops at a wall even at top speed', () => {
    const f = aboard({ ...world, blocks: [{ kind: 'rock', min: [-50, 0, 12], max: [50, 20, 12.1] }] });
    run(f, 2, keys({ forward: true, shift: true, sink: true }));
    expect(f.pos[2]).toBeGreaterThan(9);
    expect(f.pos[2]).toBeLessThan(11.1);
    expect(f.pos[1]).toBeGreaterThan(2);
    const closed = new Flyer({ ...world, blocks: [{ kind: 'rock', min: [-5, 2.05, -5], max: [5, 3, 5] }] });
    closed.step(keys({ summon: true }), DT);
    expect(closed.walrus).toBeNull();
  });
});

describe('seated pose', () => {
  const fey = useCharacter();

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

  it('lets her spring up when the walrus dives out from under her', () => {
    const f = aboard(), w = f.walrus!;
    w.seat[1] = 150;
    run(f, 2, keys({ shift: true, sink: true }));
    fey.update(f, 1 / 60);
    f.step(keys({ jump: true, right: true }), DT);
    const launch = w.seat[1];
    run(f, 0.1);
    fey.update(f, 1 / 60);
    expect(w.seat[1]).toBeLessThan(launch - 3);
    expect(fey.root.position.y).toBeGreaterThan(launch - 0.07);
  });

  it.each([-1, 1])('releases the leading hand first on a diagonal jump to side %i', moveRight => {
    const f = aboard();
    fey.update(f, 1 / 60);
    f.step(keys({ moveRight, forward: true, jump: true }), DT);
    run(f, 0.14);
    fey.update(f, 1 / 60);
    const palm = (side: string) => fey.root.getObjectByName('middle3' + side)!.getWorldPosition(new Vector3());
    expect((palm('R').y - palm('L').y) * moveRight).toBeGreaterThan(0.24);
  });

  it.each([
    ['landing', 0, 2, 0, 0, -6, 0],
    ['glide', 0, 0.99, -4, 0, -4, 33],
    ['swing', 4, 0.9, 0, -40, -3, 0],
    ['pivot', 0, 0.93, 4, 0, -3, -50],
  ] as const)('keeps both knees moving smoothly through a %s', (kind, x, y, z, vx, vy, vz) => {
    const waiting = new Flyer(world);
    call(waiting);
    const f = kind === 'landing' ? waiting : flying(empty, [x, 300 + y, z], [vx, vy, vz]);
    if (kind === 'landing') {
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
    if (kind === 'landing') expect(spread).toBeLessThan(0.33);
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

  it('clears the rump with both knees on the way up from behind', () => {
    const f = new Flyer(world), view = new WalrusView();
    call(f);
    const w = f.walrus!;
    w.yaw = 0;
    f.pos = [w.seat[0], f.hip, w.seat[2] - 3];
    f.step(keys({ jump: true }), DT);
    expect(w.entry?.kind).toBe('rear');
    for (let i = 0; i < 27; i++) {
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

  it('keeps her heels under her hips, knees forward and palms on the neck through a bank', () => {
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
      expect(Math.abs(ankle.z)).toBeLessThan(0.08);
      expect(Math.abs(knee.x)).toBeLessThan(0.33);
      expect(knee.z).toBeGreaterThan(0.24);
      expect(gap('toe' + side)).toBeGreaterThan(0.015);
      expect(Math.abs(gap('middle3' + side))).toBeLessThan(0.025);
    }
  });
});
