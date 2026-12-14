import { Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Flyer } from '../src/flight';
import { useCharacter } from './character';
import { DT, empty, keys } from './helpers';

const nessa = useCharacter();
const joint = (name: string) => nessa.root.getObjectByName(name)!.getWorldPosition(new Vector3());

function approach(gait: 'idle' | 'walk' | 'run' | 'sprint', phase: number, fps: number) {
  const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
  f.hip = nessa.hipHeight;
  f.respawn();
  f.walkSpeed = nessa.pace.walk;
  f.runSpeed = nessa.pace.run;
  f.sprintSpeed = nessa.pace.sprint;
  f.vel[2] = nessa.state.speed = gait === 'idle' ? 0 : nessa.pace[gait];
  const advance = (jump = false) => {
    for (let i = 0; i < 120 / fps; i++) {
      const moving = gait !== 'idle' && f.mode !== 'flying';
      f.step(keys({ forward: moving, shift: moving && gait === 'sprint', walk: gait === 'walk', jump: jump && i === 0 }), DT);
    }
    nessa.update(f, 1 / fps);
  };
  for (let i = 0; i < fps / 2; i++) advance();
  nessa.state.phase = phase;
  advance();
  return { f, advance };
}

it('keeps both hands below the shoulders and the shawl over the upper arms through a standing jump', () => {
  const { f, advance } = approach('idle', 0, 60);
  const ray = new Raycaster(), up = new Vector3(0, 1, 0);
  advance(true);
  expect(f.mode).toBe('air');
  for (let i = 0; i < 75; i++) {
    nessa.wings.updateMatrixWorld();
    for (const side of ['L', 'R']) {
      const shoulder = joint('upperArm' + side);
      expect(joint('hand' + side).y).toBeLessThan(shoulder.y);
      ray.set(shoulder.lerp(joint('lowerArm' + side), 0.3), up);
      const [cover] = ray.intersectObject(nessa.wings);
      expect(cover?.distance).toBeGreaterThan(0.045);
    }
    advance();
  }
  expect(f.mode).toBe('ground');
});

describe('running jumps', () => {
  it.each([
    ['run', 0.12, 'R', 60],
    ['sprint', 0.6, 'L', 30],
  ] as const)('drives the free knee from a %s at phase %f and lands on the %s foot at %i fps', (gait, phase, lead, fps) => {
    const { f, advance } = approach(gait, phase, fps);
    const foot = () => joint('foot' + lead);
    const toe = () => joint('toe' + lead);
    const hips = () => joint('hips');
    const trail = lead === 'R' ? 'L' : 'R';
    expect(foot().y).toBeGreaterThan(joint('foot' + trail).y);
    advance(true);
    for (let i = 1; i < fps / 5; i++) advance();
    expect(joint('lowerLeg' + lead).y).toBeGreaterThan(hips().y - 0.14);
    const drive = foot().z - hips().z;
    for (let i = 0; i < 0.5 * fps; i++) advance();
    expect(foot().z - hips().z).toBeGreaterThan(drive + 0.1);
    expect(nessa.state.leap).toBeGreaterThan(0.98);

    for (let i = 0; i < fps && f.mode === 'air'; i++) advance();
    expect(f.mode).toBe('ground');
    const plant = toe(), height = hips().y;
    expect(plant.y).toBeLessThan(0.04);
    expect(joint('foot' + trail).y).toBeGreaterThan(0.3);
    for (let i = 0; i < fps / 15; i++) {
      advance();
      expect(Math.abs(toe().z - plant.z)).toBeLessThan(0.05);
    }
    expect(hips().y).toBeLessThan(height - 0.05);
    for (let i = 0; i < fps / 5; i++) advance();
    expect(nessa.state.leap).toBeCloseTo(0);
    expect(nessa.state.run + nessa.state.sprint).toBeGreaterThan(0.95);
  });

  it('keeps a walking jump on the ordinary clip even as she gains speed in the air', () => {
    const { advance } = approach('walk', 0.1, 60);
    advance(true);
    for (let i = 0; i < 40; i++) advance();
    expect(nessa.state.jump).toBeGreaterThan(0.99);
    expect(nessa.state.leap).toBeCloseTo(0);
  });

  it.each([0.15, 0.5, 1])('carries the stride into flight when the suit opens %f s after takeoff', delay => {
    const { f, advance } = approach('sprint', 0.1, 60);
    advance(true);
    f.world.bottom = -1000; // Clear the edge of the roof.
    for (let i = 1; i < delay * 60; i++) advance();
    // Measure movement relative to her hips so a fast descent counts only once.
    const pose = () => {
      const hips = joint('hips');
      return ['head', 'handL', 'handR', 'footL', 'footR'].map(name => joint(name).sub(hips));
    };
    let before = pose(), maxStep = 0, maxChange = 0;
    let velocity: Vector3[] | undefined;
    for (let i = 0; i < 45; i++) {
      advance(i === 0);
      const now = pose();
      if (i === 17) {
        // Halfway through deployment her chest should already be tipping forward.
        expect(nessa.state.suit).toBeCloseTo(0.5);
        expect(now[0].z).toBeGreaterThan(0.16);
      }
      const step = now.map((v, j) => v.clone().sub(before[j]));
      for (const [j, v] of step.entries()) {
        maxStep = Math.max(maxStep, v.length());
        if (velocity) maxChange = Math.max(maxChange, v.distanceTo(velocity[j]));
      }
      before = now;
      velocity = step;
    }
    expect(f.mode).toBe('flying');
    expect(nessa.state.suit).toBeCloseTo(1);
    expect(maxStep).toBeLessThan(0.12);
    expect(maxChange).toBeLessThan(0.035);
  });
});
