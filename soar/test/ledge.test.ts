import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ChaseCamera } from '../src/camera';
import { Flyer } from '../src/flight';
import { CLIMB_TIME } from '../src/ledge';
import type { World } from '../src/world';
import { useCharacter } from './character';
import { DT, empty, keys, run, wrap } from './helpers';

const fey = useCharacter();
const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());

function ledge(height: number, yaw = 0): World {
  return {
    ...empty, spawn: { pos: [0, 0, -0.35], yaw },
    blocks: [{ kind: 'platform', min: [-3, 0, 0], max: [3, height, 4] }],
  };
}

describe('climbing a ledge', () => {
  it('turns over a crouched edge, hangs through held input and can climb down or back up', () => {
    const world = ledge(5, Math.PI);
    world.spawn.pos = [0, 5, 2];
    const f = new Flyer(world);
    f.toggleCrouch();
    const approach = keys({ forward: true, cameraYaw: Math.PI });
    run(f, 2, approach, g => !!g.climb);
    expect(f.climb?.lower).toBeTruthy();
    const duration = run(f, 1, approach, g => !!g.wall);
    expect(duration).toBeCloseTo(0.65, 1);
    run(f, 1, approach);
    expect(f.wall).toBeTruthy();
    expect(f.pos[2]).toBeCloseTo(-0.4);
    expect(f.yaw).toBeCloseTo(0);
    const y = f.pos[1];
    run(f, 0.5, keys({ back: true }));
    expect(f.pos[1]).toBeLessThan(y - 0.5);
    run(f, 2, keys({ forward: true }));
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(5 + f.hip);
  });

  it.each([
    ['forward', Math.PI, keys({ forward: true }), true],
    ['sideways', Math.PI / 2, keys({ left: true }), true],
    ['across the yaw seam', Math.PI * 1.4, keys({ right: true }), true],
    ['backwards', 0, keys({ back: true }), false],
    ['over the shoulder', -0.47, keys({ back: true }), false],
  ] as const)('keeps a continuous view during a crouched drop %s', (_, yaw, input, pan) => {
    const world = ledge(5, yaw);
    world.spawn.pos = [0, 5, 1];
    const f = new Flyer(world), chase = new ChaseCamera();
    const orbit = { yaw, pitch: 0.38 };
    const eye = new Vector3();
    let travel = 0;
    f.toggleCrouch();
    for (let i = 0; i < 2 / DT && !f.wall; i++) {
      const previousYaw = f.climbHeading, before = { ...orbit }, lastEye = eye.clone();
      f.step({ ...input, cameraYaw: orbit.yaw }, DT);
      chase.followClimb(orbit, f, previousYaw);
      const aim = new Vector3(...f.pos);
      const { yaw: a, pitch: p } = orbit;
      const dir = new Vector3(Math.sin(a) * Math.cos(p), -Math.sin(p), Math.cos(a) * Math.cos(p));
      const want = aim.clone().addScaledVector(dir, -5);
      if (!i) chase.reset(want);
      chase.follow(world, aim, want, eye, 0.12, DT, undefined, f);
      if (!f.climbing) continue;
      if (!pan || previousYaw === undefined) expect(orbit).toEqual(before);
      expect(Math.abs(a - before.yaw)).toBeLessThan(0.07);
      expect(Math.abs(p - before.pitch)).toBeLessThan(0.01);
      expect(eye.distanceTo(lastEye)).toBeLessThan(0.36);
      expect(eye.distanceTo(aim)).toBeGreaterThan(4);
      travel += Math.abs(a - before.yaw);
    }
    expect(f.wall).toBeTruthy();
    expect(travel).toBeCloseTo(pan ? Math.abs(wrap(yaw)) : 0);
    expect(wrap(orbit.yaw)).toBeCloseTo(pan ? 0 : yaw);
    expect(orbit.pitch).toBeCloseTo(pan ? 0 : 0.38);
    expect(eye.z).toBeLessThan(f.pos[2] - 4);
  });

  it.each([0.55, 1.2, 1.7])('pulls up a %s m step and only earns the checkpoint on top', height => {
    const f = new Flyer(ledge(height, -0.42));
    f.step(keys({ jump: true }), DT);
    expect(f.climb).not.toBeNull();
    expect(f.yaw).toBeCloseTo(0, 1);
    expect(f.busy).toBe(true);
    expect(f.landed.size).toBe(0);
    let highestStep = 0;
    for (let i = 0; i < 150 && f.climb; i++) {
      f.step(keys({ back: true, melee: true, jump: true }), DT);
      highestStep = Math.max(highestStep, Math.hypot(...f.pos.map((x, j) => x - f.prevPos[j])));
      expect(f.attack).toBeNull();
    }
    expect(highestStep).toBeLessThan(0.06);
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(height + f.hip);
    expect(f.pos[2]).toBeGreaterThan(0.35);
    expect(f.landed.size).toBe(1);
    expect(f.busy).toBe(false);
    run(f, 0.3, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(1);
  });

  it('catches a higher lip while jumping toward it, then finishes even after release', () => {
    const f = new Flyer(ledge(2.75));
    f.step(keys({ forward: true, jump: true }), DT);
    expect(f.climb).toBeNull();
    run(f, 0.5, keys({ forward: true }), g => !!g.climb);
    expect(f.climb).not.toBeNull();
    run(f, CLIMB_TIME + 0.2);
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(f.hip + 2.75);
  });

  it.each([0.25, 0.3, 0.45])('catches a %s m deep wall from a standing jump and can continue over it', depth => {
    const w = ledge(2.55, 0.37);
    w.blocks[0].max[2] = depth;
    const f = new Flyer(w);
    f.step(keys({ jump: true }), DT);
    run(f, 0.6, keys(), g => !!g.climb);
    expect(f.climb?.narrow).toBe(true);
    run(f, CLIMB_TIME + 0.2);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(2.55);
    expect(f.pos[2]).toBeCloseTo(0.12, 2);
    run(f, 0.35, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(depth);
    expect(f.mode).toBe('air');
  });

  it('leaves an ordinary jump alone for steps, tall walls, insufficient footing and low ceilings', () => {
    const shallow = ledge(1.5), narrow = ledge(1.5), covered = ledge(1.5);
    shallow.blocks[0].max[2] = 0.14;
    narrow.blocks[0].max[0] = 0.18;
    covered.blocks.push({ kind: 'rock', min: [-3, 2.65, 0.2], max: [3, 3, 4] });
    for (const w of [ledge(0.25), ledge(4), shallow, narrow, covered, ledge(1.5, Math.PI)]) {
      const f = new Flyer(w);
      f.step(keys({ jump: true }), DT);
      expect(f.climb).toBeNull();
      expect(f.vel[1]).toBeGreaterThan(5);
    }
  });

  it('keeps the wings shut over a drop and clears the grip on reset or noclip', () => {
    const f = new Flyer({ ...ledge(1.55), bottom: -50 });
    for (const reset of [() => f.respawn(), () => f.setNoclip(true)]) {
      f.step(keys({ jump: true }), DT);
      expect(f.climb).not.toBeNull();
      expect(f.altitude).toBeGreaterThan(6);
      expect(f.canOpenSuit).toBe(false);
      run(f, 0.2, keys({ jump: true }));
      expect(f.mode).toBe('air');
      reset();
      expect(f.climb).toBeNull();
      expect(f.busy).toBe(false);
    }
  });

  it.each([0.8, 1.05, 1.25, 1.4, 1.74, 2.55])('clears the %s m edge with her fingers and rolls off the supporting wrist', height => {
    const w = ledge(height);
    w.blocks[0].max[2] = 0.3;
    const f = new Flyer(w);
    f.hip = fey.hipHeight;
    f.respawn();
    for (let i = 0; i < 20; i++) fey.update(f, 1 / 60);
    let caught = false, bend = 0, under = 0;
    for (let i = 0; i < 180; i++) {
      f.step(keys({ jump: i === 0 }), DT);
      fey.update(f, DT);
      if (!f.climb) continue;
      caught = true;
      for (const side of ['L', 'R']) {
        const wrist = joint('hand' + side), finger = joint('middle3' + side);
        under = Math.max(under, Math.min(finger.z, height - finger.y));
        const forearm = wrist.clone().sub(joint('lowerArm' + side));
        bend = Math.max(bend, forearm.angleTo(finger.sub(wrist)));
      }
    }
    expect(caught).toBe(true);
    expect(under).toBeLessThan(0.005);
    expect(bend).toBeLessThan(Math.PI / 2);
  });

  it.each([[4, 0.31], [0.25, 0.09]])('plants both hands then steps onto a %s m deep ledge', (depth, plant) => {
    const height = 1.74, f = new Flyer(ledge(height));
    f.world.blocks[0].max[2] = depth;
    f.hip = fey.hipHeight;
    f.respawn();
    for (let i = 0; i < 20; i++) fey.update(f, 1 / 60);
    f.step(keys({ jump: true }), DT);
    let palms = 0, steps = 0;
    for (let i = 0; i < 80; i++) {
      f.step(keys(), DT);
      f.step(keys(), DT);
      f.renderAlpha = 0.35;
      f.renderPos = [0, 1, 2].map(j => f.prevPos[j] + (f.pos[j] - f.prevPos[j]) * f.renderAlpha) as typeof f.pos;
      fey.update(f, 2 * DT);
      const t = f.climb?.time ?? 1;
      if (t > 0.21 && t < 0.35) {
        for (const side of ['L', 'R']) {
          const p = joint('hand' + side);
          expect(Math.abs(p.y - height - 0.04)).toBeLessThan(0.01);
          expect(Math.abs(p.z - 0.05)).toBeLessThan(0.01);
        }
        palms++;
      }
      if (t > 0.52 && t < 0.55) {
        expect(joint('handL').y).toBeGreaterThan(height + 0.16);
        expect(joint('handR').y).toBeCloseTo(height + 0.04, 2);
      }
      if (t > 0.67 && t < 0.86) {
        expect(joint('footL').y).toBeCloseTo(height + 0.07, 2);
        expect(joint('footL').z).toBeCloseTo(plant, 2);
        expect(joint('toeL').z).toBeLessThan(depth);
        steps++;
      }
      for (const n of ['lowerLegL', 'lowerLegR', 'footL', 'footR', 'toeL', 'toeR']) {
        const p = joint(n);
        if (p.z > 0) expect(p.y, n).toBeGreaterThan(height - 0.01);
      }
    }
    expect(palms).toBeGreaterThan(7);
    expect(steps).toBeGreaterThan(8);
    expect(fey.state.climb).toBe(0);
    expect(fey.state.land).toBe(0);
    expect(joint('hips').y).toBeCloseTo(f.pos[1], 1);
  });
});
