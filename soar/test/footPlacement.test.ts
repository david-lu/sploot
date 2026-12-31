import { SkinnedMesh, Vector3 } from 'three';
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { ChaseCamera } from '../src/camera';
import { Flyer } from '../src/flight';
import { CitySolid } from '../src/solid';
import type { Vec3, World } from '../src/world';
import { useCharacter } from './character';
import { DT, empty, keys } from './helpers';

describe('foot placement around obstacles and on slopes', () => {
  const fey = useCharacter();
  const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
  // Measure the skinned feet independently of the solver's contact points.
  const feet: [SkinnedMesh, number, string][] = [];
  beforeAll(async () => {
    await CitySolid.ready;
    fey.root.traverse(mesh => {
      if (!(mesh instanceof SkinnedMesh)) return;
      const indices = mesh.geometry.attributes.skinIndex;
      for (let i = 0; i < indices.count; i++) {
        const name = mesh.skeleton.bones[indices.getX(i)].name;
        if (/^(foot|toe)[LR]$/.test(name)) feet.push([mesh, i, name.slice(-1)]);
      }
    });
    expect(feet.length).toBeGreaterThan(0);
  });

  function sole(distance: (p: Vector3, side: string) => number) {
    const p = new Vector3();
    let min = Infinity;
    for (const [mesh, i, side] of feet) {
      mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld);
      min = Math.min(min, distance(p, side));
    }
    return min;
  }

  function roof(centre: Vec3, size: Vec3) {
    const solid = new CitySolid([{ centre: [0, 0, 0], reach: 10, mesh: () => ({
      vertices: new Float32Array([-4, 0, -7, -4, 0, 7, 4, 0, 7, 4, 0, -7]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    }) }]);
    onTestFinished(() => solid.rapier.free());
    solid.addRoofProp(centre, size, 0);
    solid.focus([0, 0, 0], true);
    return { ...empty, solid };
  }

  function start(world: World, pos: Vec3, yaw = 0) {
    const f = new Flyer({ ...world, spawn: { pos, yaw } });
    f.hip = fey.hipHeight;
    f.walkSpeed = fey.pace.walk; f.runSpeed = fey.pace.run; f.sprintSpeed = fey.pace.sprint;
    f.respawn();
    for (let i = 0; i < 100; i++) fey.update(f, DT * 2);
    fey.state.phase = 0;
    return f;
  }

  it.each([
    { gait: 'run across', yaw: Math.PI / 2, shift: false },
    { gait: 'climb with sprint held', yaw: 0, shift: true },
    { gait: 'sprint down', yaw: Math.PI, shift: true },
  ])('fits both feet to a 30° bank during a $gait', ({ yaw, shift }) => {
    const normal: Vec3 = [0, Math.cos(Math.PI / 6), -0.5];
    const height = (z: number) => 10 + z * Math.tan(Math.PI / 6);
    const f = start({ ...empty, movingFloor: { minHeight: 0, sample(x, z) {
      const point: Vec3 = [x, height(z), z];
      return { point, normal, at: () => point };
    } } }, [0, 10, 0], yaw);
    const ctrl = keys({ forward: true, cameraYaw: yaw, shift });
    const min = { L: Infinity, R: Infinity }, max = { L: -Infinity, R: -Infinity };
    const lean = new Vector3();
    for (let i = 0; i < 105; i++) {
      f.step(ctrl, DT); f.step(ctrl, DT);
      fey.update(f, 2 * DT);
      if (i < 45) continue;
      lean.add(joint('head').sub(joint('hips')));
      for (const side of ['L', 'R'] as const) {
        const gap = sole((p, s) => s === side ? (p.y - height(p.z)) * normal[1] : Infinity);
        min[side] = Math.min(min[side], gap);
        max[side] = Math.max(max[side], gap);
      }
    }
    for (const side of ['L', 'R'] as const) {
      expect(Math.abs(min[side])).toBeLessThan(0.01);
      expect(max[side]).toBeGreaterThan(0.05);
    }
    lean.divideScalar(60);
    if (yaw === Math.PI / 2) {
      // A small uphill weight shift and a forward bend, even on a banked ride.
      expect(lean.z).toBeGreaterThan(0.01);
      expect(lean.z).toBeLessThan(0.12);
      expect(lean.x).toBeGreaterThan(0.1);
    } else if (!yaw) {
      expect(lean.z).toBeGreaterThan(0.18);
      expect(fey.state.sprint).toBeLessThan(0.01);
    } else expect(fey.state.sprint).toBeGreaterThan(0.95);
  });

  it.each([0, Math.PI])('walks through both ends of a ramp without a stair step at yaw %s', yaw => {
    const height = (z: number) => 10 + Math.min(2, Math.max(0, z)) * Math.tan(Math.PI / 6);
    const vertices: number[] = [], indices: number[] = [];
    for (const z of [-4, 0, 2, 6]) {
      const i = vertices.length / 3;
      vertices.push(-4, height(z), z, 4, height(z), z);
      if (i) indices.push(i - 2, i, i + 1, i - 2, i + 1, i - 1);
    }
    const solid = new CitySolid([{ centre: [0, 10, 0], reach: 10, mesh: () => ({
      vertices: new Float32Array(vertices), indices: new Uint32Array(indices),
    }) }]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 10, 0], true);
    const z = yaw ? 2.5 : -0.5;
    const f = start({ ...empty, solid }, [0, height(z), z], yaw);
    const ctrl = keys({ forward: true, walk: true, cameraYaw: yaw });
    const knees = ['L', 'R'].map(s => fey.root.getObjectByName('lowerLeg' + s)!.quaternion);
    for (let i = 0; i < 130; i++) {
      const prev = knees.map(q => q.clone());
      f.step(ctrl, DT); f.step(ctrl, DT);
      fey.update(f, 2 * DT);
      expect(Math.abs(sole(p => p.y - height(p.z)))).toBeLessThan(0.02);
      knees.forEach((q, k) => expect(q.angleTo(prev[k])).toBeLessThan(0.4));
    }
    expect(Math.abs(f.pos[2] - z)).toBeGreaterThan(3);
  });

  it.each([0, Math.PI])('stands across two level surfaces while breathing at yaw %s', yaw => {
    const f = start(roof([0.54, 0, 0], [1, 0.23, 2]), [0, 0, 0], yaw);
    const high = yaw ? 'R' : 'L', low = yaw ? 'L' : 'R';
    const planted = joint('toe' + high);
    for (let i = 0; i < 90; i++) {
      fey.update(f, DT * 2);
      expect(joint('toe' + high).distanceTo(planted)).toBeLessThan(0.005);
      expect(sole((p, side) => side === high ? p.y - 0.23 : Infinity)).toBeCloseTo(0, 2);
      expect(sole((p, side) => side === low ? p.y : Infinity)).toBeCloseTo(0, 2);
      expect(fey.bootClearance(f, high)).toBeCloseTo(0, 3);
      expect(fey.bootClearance(f, low)).toBeCloseTo(0, 3);
    }
    expect(f.pos).toEqual([0, f.hip, 0]);
  });

  it('reaches a lower tread with the free leg but leaves a deep drop alone', () => {
    const ledge = (height: number): World => ({ ...empty, blocks: [
      { kind: 'platform', min: [-0.02, 0, -2], max: [2, height, 2] },
    ] });
    start(ledge(0.24), [0, 0.24, 0]);
    expect(joint('footL').y - joint('footR').y).toBeCloseTo(0.24, 2);
    expect(sole(p => p.y)).toBeCloseTo(0, 2);
    start(ledge(2), [0, 2, 0]);
    expect(Math.abs(joint('footL').y - joint('footR').y)).toBeLessThan(0.01);
  });

  it('keeps both soles on a prop after the climb settles', () => {
    const f = start(roof([0, 0, 2], [6, 0.23, 4]), [0, 0, -1]);
    while (f.pos[2] < 0.8 && f.modeTime < 2) {
      f.step(keys({ forward: true }), DT);
      fey.update(f, DT);
    }
    for (let i = 0; i < 150; i++) {
      f.step(keys(), DT);
      fey.update(f, DT);
    }
    expect(f.pos[1] - f.hip).toBeCloseTo(0.23);
    expect(fey.stepOffset).toBeCloseTo(0, 3);
    for (const foot of ['L', 'R']) expect(sole((p, side) => foot === side ? p.y - 0.23 : Infinity)).toBeCloseTo(0, 2);
  });

  // The launch tower has two shallow steps cut into its mesh. The outer
  // lip overhangs the base of the riser by 5 cm.
  function launchLedge() {
    const vertices: number[] = [], indices: number[] = [];
    for (const [x, y] of [[5, 612.21368], [7.86885, 612.21368], [7.86885, 612.37927],
      [9.15895, 612.37927], [9.10905, 612.59119], [10, 612.59119]]) {
      const i = vertices.length / 3;
      vertices.push(x, y, 5, x, y, 8.6);
      if (i) indices.push(i - 2, i - 1, i + 1, i - 2, i + 1, i);
    }
    const solid = new CitySolid([{ centre: [7, 612, 7], reach: 5, mesh: () => ({
      vertices: new Float32Array(vertices), indices: new Uint32Array(indices),
    }) }]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([9.36, 612.59, 8.16], true);
    return { ...empty, solid };
  }

  it.each([[8.45, 20], [8.62, 31]])('keeps a foot in contact through a walk and stop from x=%s', (x, frames) => {
    const f = start(launchLedge(), [x, 612.37927, 7.4], Math.PI / 2);
    const walk = keys({ forward: true, walk: true, cameraYaw: f.yaw });
    const stop = keys({ cameraYaw: f.yaw });
    for (let i = 0; i < frames + 70; i++) {
      const input = i < frames ? walk : stop;
      f.step(input, DT); f.step(input, DT);
      fey.update(f, 2 * DT);
      const clearance = sole(p => p.y - (p.x >= 9.10905 ? 612.59119 : 612.37927));
      expect(clearance).toBeGreaterThan(-0.01);
      expect(clearance).toBeLessThan(0.02);
    }
    expect(f.pos[0] > 9.10905).toBe(frames === 31);
  });

  it('rests the heel, ball and toes on the roof before and after stepping up', () => {
    const f = start(launchLedge(), [8.62, 612.37927, 7.4], Math.PI / 2);
    const checkFoot = (floor: number) => {
      for (const foot of ['L', 'R']) {
        const ankle = joint('foot' + foot);
        // A single minimum across the whole foot misses upturned toes.
        for (const [from, to] of [[-0.08, -0.01], [0.06, 0.11], [0.13, 0.2]]) {
          const gap = sole((p, side) => side === foot && p.x >= ankle.x + from && p.x <= ankle.x + to
            ? p.y - floor : Infinity);
          expect(Math.abs(gap)).toBeLessThan(0.006);
        }
      }
    };
    checkFoot(612.37927);
    let pushedOff = false;
    for (let i = 0; i < 105; i++) {
      const input = keys({ forward: i < 31, walk: true, cameraYaw: f.yaw });
      f.step(input, DT); f.step(input, DT);
      fey.update(f, 2 * DT);
      if (i < 15) {
        // The trailing heel can lift while the toe pad still bears weight.
        const toe = joint('toeR'), heel = joint('footR');
        const tip = sole((p, s) => s === 'R' && p.x > toe.x + 0.04 ? p.y : Infinity);
        if (heel.y > 612.54 && Math.abs(tip - 612.37927) < 0.008) pushedOff = true;
      }
      if (i >= 85) checkFoot(612.59119);
    }
    expect(pushedOff).toBe(true);
  });

  it.each([['walk', 2], ['run', 4], ['run', 2], ['run', 1], ['sprint', 2]] as const)(
    'lifts the foot smoothly from a short approach to the launch ledge (%s, %i ticks per frame)', (gait, ticks) => {
      const f = start(launchLedge(), [8.62, 612.37927, 7.4], Math.PI / 2);
      const input = keys({ forward: true, cameraYaw: f.yaw, walk: gait === 'walk', shift: gait === 'sprint' });
      const legs = () => ['L', 'R'].map(s => ({
        ankle: joint('foot' + s), knee: fey.root.getObjectByName('lowerLeg' + s)!.quaternion.clone(),
      }));
      let previous = legs(), gap = Infinity;
      for (let i = 0; i < 90 && f.pos[0] < 9.29; i++) {
        for (let tick = 0; tick < ticks; tick++) f.step(input, DT);
        fey.update(f, ticks * DT);
        const now = legs();
        for (let j = 0; j < now.length; j++) {
          expect(Math.abs(now[j].ankle.y - previous[j].ankle.y)).toBeLessThan(4 * ticks * DT);
          expect(now[j].knee.angleTo(previous[j].knee)).toBeLessThan(24 * ticks * DT);
        }
        gap = Math.min(gap, sole(p => p.x > 9.11 ? p.y - 612.59119 : Infinity));
        previous = now;
      }
      expect(f.pos[0]).toBeGreaterThan(9.28);
      expect(gap).toBeGreaterThan(-0.01);
      expect(gap).toBeLessThan(0.015);
    });

  it('unfolds the knees gradually when running down from the starting corner', () => {
    const f = start(launchLedge(), [9.36, 612.59119, 8.16], Math.PI + 1.045);
    const input = keys({ forward: true, cameraYaw: f.yaw });
    const knees = ['L', 'R'].map(side => fey.root.getObjectByName('lowerLeg' + side)!.quaternion);
    const previous = knees.map(q => q.clone());
    for (let i = 0; i < 56; i++) {
      f.step(input, DT); f.step(input, DT);
      fey.update(f, 2 * DT);
      knees.forEach((q, j) => {
        expect(q.angleTo(previous[j])).toBeLessThan(0.45);
        previous[j].copy(q);
      });
    }
    expect(f.pos[1] - f.hip).toBeCloseTo(612.21368, 3);
  });

  it('keeps weight on the trailing toes until the leading foot reaches the lower step', () => {
    const f = start(launchLedge(), [9.36, 612.59119, 8.16], Math.PI + 1.045);
    const walk = keys({ forward: true, walk: true, cameraYaw: f.yaw });
    for (let i = 0; i < 80; i++) {
      f.step(walk, DT); f.step(walk, DT);
      fey.update(f, 2 * DT);
      const gap = sole(p => p.y - (p.x >= 9.10905 ? 612.59119 : p.x >= 7.86885 ? 612.37927 : 612.21368));
      expect(gap).toBeGreaterThan(-0.01);
      expect(gap).toBeLessThan(0.025);
    }
    expect(f.pos[1] - f.hip).toBeCloseTo(612.21368, 3);
  });

  it.each(['walk', 'sprint'])('eases the hips, head and camera up and down a step at a %s', gait => {
    const f = start(roof([0, 0, 1], [6, 0.23, 2]), [0, 0, -2.15]);
    const input = keys({ forward: true, walk: gait === 'walk', shift: gait === 'sprint' });
    const camera = new ChaseCamera(), eye = new Vector3();
    const dt = 2 * DT, blend = 1 - Math.exp(-20 * dt);
    let last: number[] = [], peak = 0, rising = 0, falling = 0;
    for (let i = 0; i < 240 && f.pos[2] < 3.7; i++) {
      f.step(input, DT); f.step(input, DT);
      fey.update(f, dt);
      const [x, y, z] = f.pos, floor = y - f.hip, support = floor + fey.stepOffset;
      const target = new Vector3(x, y + fey.stepOffset + 0.55, z);
      const want = target.clone().add(new Vector3(0, 1, -4));
      if (!last.length) camera.reset(want);
      camera.follow(f.world, target, want, eye, blend, dt, floor, f);
      const now = [support, joint('hips').y, joint('head').y, eye.y];
      if (z > -0.6) {
        for (let j = 0; j < now.length; j++) {
          expect(Math.abs(now[j] - last[j])).toBeLessThan(j === 0 || j === 3 ? 0.036 : 0.05);
        }
        if (support - last[0] > 0.003) rising++;
        if (last[0] - support > 0.003) falling++;
        peak = Math.max(peak, support);
      }
      last = now;
    }
    expect(peak).toBeCloseTo(0.23, 2);
    expect(last[0]).toBeCloseTo(0, 2);
    expect(rising).toBeGreaterThan(8);
    expect(falling).toBeGreaterThan(8);
  });

  it.each(['walk', 'run', 'sprint', 'sneak', 'stealth sprint'])('clears a step before the body reaches it during a %s', gait => {
    const f = start(roof([0, 0, 2], [6, 0.23, 4]), [0, 0, -2.15]);
    if (gait === 'sneak' || gait === 'stealth sprint') f.toggleCrouch();
    const input = keys({ forward: true, walk: gait === 'walk', shift: gait === 'sprint' || gait === 'stealth sprint' });
    let gap = Infinity, plant = Infinity;
    for (let i = 0; i < 150 && f.pos[2] < 0.37; i++) {
      f.step(input, DT); f.step(input, DT);
      fey.update(f, DT * 2);
      if (f.pos[2] < -0.8) continue;
      const clearance = sole(p => p.z > 0.001 ? p.y - 0.23 : Infinity);
      if (f.pos[2] < 0) gap = Math.min(gap, clearance);
      plant = Math.min(plant, clearance);
    }
    expect(gap).toBeGreaterThan(-0.01);
    expect(gap).toBeLessThan(0.09);
    expect(plant).toBeGreaterThan(-0.01);
    expect(plant).toBeLessThan(0.01);
    expect(f.pos[1] - f.hip).toBeCloseTo(0.23);
  });

  it('keeps the heel down when only the toes graze a riser', () => {
    const f = start(roof([0, 0, 1.14], [6, 0.24, 2]), [0, 0, 0]);
    expect(sole(p => 0.14 - p.z)).toBeGreaterThan(0);
    expect(joint('footL').y).toBeLessThan(0.15);
    expect(joint('footR').y).toBeLessThan(0.15);
    expect(f.pos).toEqual([0, f.hip, 0]);
  });

  it('releases the leg when the prop disappears and on takeoff', () => {
    const w = roof([0, 0, 4], [1, 0.1, 1]);
    const add = () => w.solid.addRoofProp([0.54, 0, 0], [1, 0.28, 2], 0);
    const remove = add();
    w.solid.focus([0, 0, 0], true);
    const f = start(w, [0, 0, 0]);
    const split = () => joint('footL').y - joint('footR').y;
    expect(split()).toBeCloseTo(0.28, 2);
    remove();
    w.solid.focus(f.pos);
    fey.update(f, DT);
    expect(split()).toBeGreaterThan(0.2);
    for (let i = 0; i < 45; i++) fey.update(f, DT);
    expect(Math.abs(split())).toBeLessThan(0.01);
    add();
    w.solid.focus(f.pos);
    for (let i = 0; i < 45; i++) fey.update(f, DT);
    expect(split()).toBeCloseTo(0.28, 2);
    f.step(keys({ jump: true }), DT);
    fey.update(f, DT);
    expect(f.mode).toBe('air');
    expect(split()).toBeGreaterThan(0.2);
    for (let i = 0; i < 40; i++) {
      f.step(keys(), DT);
      fey.update(f, DT);
    }
    expect(fey.state.jump).toBeGreaterThan(0.9);
    expect(fey['placement'].clearance('L')).toBeUndefined();
  });

  it('shortens strides against the side of a chest that is too high to step on', () => {
    const f = start(roof([0, 0, 1], [6, 0.8, 2]), [0, 0, -2.15]);
    let nearest = Infinity;
    for (let i = 0; i < 75; i++) {
      f.step(keys({ forward: true }), DT); f.step(keys({ forward: true }), DT);
      fey.update(f, DT * 2);
      nearest = Math.min(nearest, sole(p => -p.z));
    }
    expect(nearest).toBeGreaterThan(0);
    expect(nearest).toBeLessThan(0.1);
    expect(f.pos[1]).toBeCloseTo(f.hip);
  });
});
