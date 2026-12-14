import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Flyer, SNEAK_SPEED } from '../src/flight';
import { Gunners } from '../src/npcs';
import { useCharacter } from './character';
import { DT, empty, keys, len, run } from './helpers';

const ground = () => new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });

describe('sneaking', () => {
  it('stays low after one tap, preserves walk and lets sprint take priority', () => {
    const f = ground(), walk = keys({ forward: true, walk: true });
    f.toggleCrouch();
    run(f, 0.1);
    expect(f.crouch).toBeGreaterThan(0);
    expect(f.crouch).toBeLessThan(1);
    run(f, 1, keys({ right: true, forward: true }));
    expect(f.crouch).toBe(1);
    expect(len(f.vel)).toBeCloseTo(SNEAK_SPEED);
    expect(len(f.vel)).toBeLessThan(f.runSpeed);
    run(f, 1, keys({ forward: true, shift: true }));
    expect(f.crouch).toBe(0);
    expect(len(f.vel)).toBeCloseTo(f.sprintSpeed);
    run(f, 1, walk);
    expect(f.crouch).toBe(1);
    f.toggleCrouch();
    run(f, 1, walk);
    expect(f.crouch).toBe(0);
    expect(len(f.vel)).toBeCloseTo(f.walkSpeed);
  });

  it('clears the low stance for a jump, noclip and respawn', () => {
    const f = ground();
    for (const leave of [() => f.step(keys({ jump: true }), DT), () => f.setNoclip(true), () => f.respawn()]) {
      f.toggleCrouch();
      run(f, 0.5);
      expect(f.gunnerTarget.crouch).toBe(1);
      leave();
      expect(f.gunnerTarget.crouch).toBe(0);
      f.setNoclip(false);
      f.respawn();
      run(f, 0.5);
      expect(f.crouch).toBe(0);
    }
  });

  it('halves detection gain, preserves alertness and still allows instant recognition up close', () => {
    const g = new Gunners({ ...empty, spawn: { pos: [5000, 0, 0], yaw: 0 },
      blocks: [{ kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] }] });
    const f = ground(), n = g.gunners[0];
    f.toggleCrouch();
    run(f, 0.5);
    f.pos = [0, 60 + f.hip, 100];
    n.look = 0;
    for (let i = 0; i < 360; i++) g.step(f.gunnerTarget, DT);
    expect(n.detection).toBeCloseTo(0.5, 3);
    expect(n.hostile).toBe(false);
    f.pos[2] = 3;
    g.step(f.gunnerTarget, DT);
    expect(n).toMatchObject({ detection: 1, hostile: true });
    f.pos[2] = 100;
    g.step(f.gunnerTarget, DT);
    expect(n).toMatchObject({ detection: 1, hostile: true });
  });

  it('can disappear behind low cover without changing the ground under her feet', () => {
    const g = new Gunners({ ...empty, spawn: { pos: [5000, 0, 0], yaw: 0 }, blocks: [
      { kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] },
      { kind: 'rock', min: [-3, 60, 20], max: [3, 60.9, 21] },
    ] });
    const f = new Flyer({ ...empty, spawn: { pos: [0, 60, 22], yaw: 0 },
      blocks: [{ kind: 'platform', min: [-4, 0, 20], max: [4, 60, 24] }] });
    const n = g.gunners[0];
    n.look = 0;
    g.step(f.gunnerTarget, DT);
    expect(n.sees).toBe(true);
    f.toggleCrouch();
    for (let i = 0; i < 60; i++) { f.step(keys(), DT); g.step(f.gunnerTarget, DT); }
    expect(f.pos[1] - f.hip).toBeCloseTo(60);
    expect(n).toMatchObject({ sees: false, detection: 0 });
  });
});

describe('crouch animation', () => {
  const nessa = useCharacter();
  const joint = (name: string) => nessa.root.getObjectByName(name)!.getWorldPosition(new Vector3());
  it('lowers her head and hips and alternates planted feet over a stride', () => {
    const f = ground();
    f.hip = nessa.hipHeight;
    f.respawn();
    const frames = (count: number, forward = false) => {
      for (let i = 0; i < count; i++) {
        run(f, 1 / 60, keys({ forward }));
        nessa.update(f, 1 / 60);
      }
    };
    frames(20);
    const head = joint('head').y;
    f.toggleCrouch();
    frames(30);
    // She leans over her knees without sitting all the way down on her heels.
    const idleHips = joint('hips');
    expect(joint('head').y).toBeLessThan(head - 0.24);
    expect(idleHips.y).toBeCloseTo(f.gunnerTarget.pos[1], 1);
    expect(idleHips.y).toBeGreaterThan(0.47);
    expect(joint('neck').z - idleHips.z).toBeGreaterThan(0.16);
    frames(40, true);
    const lifted = new Set<string>();
    const hands = ['handL', 'handR'].map(joint);
    const swing: number[][] = [[], []];
    for (let i = 0; i < 48; i++) {
      frames(1, true);
      const hips = joint('hips');
      expect(hips.y).toBeGreaterThan(0.5);
      expect(joint('neck').z - hips.z).toBeGreaterThan(0.24);
      const left = joint('footL').y, right = joint('footR').y;
      expect(Math.min(left, right)).toBeCloseTo(0.07, 1);
      // A bad FBX resample flips both shoulders during the passing step.
      for (const [j, name] of ['handL', 'handR'].entries()) {
        const hand = joint(name);
        expect(hands[j].distanceTo(hand)).toBeLessThan(0.16);
        swing[j].push(hand.z - f.pos[2]);
        hands[j] = hand;
      }
      if (left > 0.14) lifted.add('L');
      if (right > 0.14) lifted.add('R');
    }
    expect(lifted.size).toBe(2);
    // Keep a little counter-swing without reaching far forward on each step.
    for (const samples of swing) {
      const travel = Math.max(...samples) - Math.min(...samples);
      expect(travel).toBeGreaterThan(0.06);
      expect(travel).toBeLessThan(0.3);
    }
  });
});
