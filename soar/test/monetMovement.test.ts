import { expect, it, vi } from 'vitest';
import { Physics } from '../../monet/src/physics';
import { Flyer } from '../src/flight';
import { DT, empty, keys } from './helpers';

// The standalone test runner doesn't use Monet's Vite alias for Sploot.
vi.mock('sploot', () => import('../../src/math'));

type Vec = [number, number, number];

function walkScene(scale = 1, up = 1) {
  const input = { move: [0, 0, 0], fast: false, jump: false };
  let eye: Vec = [0, 1.5 * scale * up, 0];
  const controls = {
    distance: 7.5 * scale, enabled: true, mode: 'walk', up: [0, up, 0], eye: () => eye, setEye: (p: Vec) => { eye = p; },
    levelAxes: () => ({ forward: [0, 0, 1], right: [-up, 0, 0] }), input: () => input,
    takeJump: () => { const jump = input.jump; input.jump = false; return jump ? performance.now() : null; },
  };
  const physics = new Physics(controls as unknown as ConstructorParameters<typeof Physics>[0]);
  const grid = {
    voxel: 0.01 * scale, sphere: (_p: Vec, _r: number, _push?: Vec) => false,
    raycast: (p: Vec): number | null => p[1] * up,
  };
  physics.grid = grid as unknown as Physics['grid'];
  physics.enabled = true;
  physics.measure();
  return { physics, input, grid, position: () => [eye[0] * up / scale, eye[1] * up / scale - 1.5, eye[2] / scale] };
}

it.each([[1, 1, 1], [0.24, -1, 2], [3, 1, 4]])('matches Soar on a flat scene at scale %f, up %i, %i ticks per frame', (scale, up, ticks) => {
  const { physics, input, position } = walkScene(scale, up);
  const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
  for (let i = 0; i < 1440; i += ticks) {
    const walk = i < 60, shift = i >= 120 && i < 1320, jump = i === 80 || i === 264;
    const moveRight = i >= 40 && i < 156 ? 1 : 0;
    const moveForward = i < 1320 ? 1 : 0;
    physics.walking = walk;
    Object.assign(input, { move: [moveRight, 0, moveForward], fast: shift, jump });
    physics.step(ticks * DT);
    for (let j = 0; j < ticks; j++) f.step(keys({ moveRight, moveForward, walk, shift, jump: jump && !j }), DT);
    const p = position();
    for (let a = 0; a < 3; a++) {
      expect(p[a]).toBeCloseTo(f.pos[a] - (a === 1 ? f.hip : 0), 6);
      expect(physics.motion.vel[a]).toBeCloseTo(f.vel[a], 6);
    }
    expect(physics.inAir).toBe(f.mode === 'air');
    expect(physics.motion.yaw).toBeCloseTo(f.yaw, 7);
    expect(physics.stamina).toBeCloseTo(f.stamina, 7);
  }
});

it('retains a brief jump press between ticks, stops at a low ceiling and lands', () => {
  const { physics, input, grid, position } = walkScene();
  grid.sphere = (p, r) => p[1] + r > 2;
  input.jump = true;
  physics.step(DT / 2);
  expect(physics.inAir).toBe(false);
  physics.step(DT / 2);
  expect(physics.inAir).toBe(true);
  let peak = 0;
  for (let i = 0; i < 160; i++) {
    physics.step(DT);
    peak = Math.max(peak, position()[1]);
  }
  expect(peak).toBeGreaterThan(0.25);
  expect(peak).toBeLessThanOrEqual(0.31);
  expect(position()[1]).toBeCloseTo(0);
  expect(physics.inAir).toBe(false);
});

it('slides along a wall, and treats a missing scan floor as a gap in the capture', () => {
  const { physics, input, grid, position } = walkScene();
  grid.sphere = (p, r, push) => {
    if (p[2] + r <= 1) return false;
    if (push) push[2] = -1;
    return true;
  };
  grid.raycast = p => p[0] < -1 ? null : p[1];
  input.move = [1, 0, 1];
  for (let i = 0; i < 120; i++) physics.step(DT);
  expect(position()[0]).toBeLessThan(-1.8);
  expect(position()[2]).toBeGreaterThan(0.65);
  expect(position()[2]).toBeLessThan(0.81);
  expect(position()[1]).toBeCloseTo(0);
});

it('matches Soar when crouching, sprinting, jumping and toggling again', () => {
  const { physics, input, position } = walkScene();
  const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
  for (let i = 0; i < 500; i++) {
    if ([0, 210, 385, 455].includes(i)) {
      physics.toggleCrouch();
      f.toggleCrouch();
    }
    const walk = i >= 30 && i < 65, shift = i >= 90 && i < 130, jump = i === 190;
    const moveForward = i > 30 && i < 400 ? 1 : 0;
    physics.walking = walk;
    Object.assign(input, { move: [0, 0, moveForward], fast: shift, jump });
    physics.step(DT);
    f.step(keys({ moveForward, walk, shift, jump }), DT);
    expect(physics.crouch, `tick ${i}, ${f.mode}, braking ${f.braking}, busy ${f.busy}`).toBeCloseTo(f.crouch, 7);
    expect(physics.stealthSprint).toBe(shift);
    expect(physics.stealthSprint).toBe(f.stealthSprint);
    expect(physics.inAir).toBe(f.mode === 'air');
    expect(physics.stamina).toBeCloseTo(f.stamina, 7);
    expect(position()[2]).toBeCloseTo(f.pos[2], 6);
  }
});

it('matches Soar through a sprint slide, turn and jump in a scaled, inverted scene', () => {
  const { physics, input, position } = walkScene(0.36, -1);
  const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
  for (let i = 0; i < 230; i++) {
    const moveRight = i >= 84 ? 1 : 0, jump = i === 165;
    if (i === 84) { f.toggleCrouch(); physics.toggleCrouch(); }
    Object.assign(input, { move: [moveRight, 0, 1], fast: true, jump });
    physics.step(DT);
    f.step(keys({ moveRight, forward: true, shift: true, jump }), DT);
    expect(physics.sliding).toBe(i >= 84 && i < 165);
    expect(physics.sliding).toBe(f.sliding);
    expect(physics.crouch).toBeCloseTo(f.crouch, 7);
    expect(physics.stamina).toBeCloseTo(f.stamina, 7);
    expect(position()[0]).toBeCloseTo(f.pos[0], 6);
    expect(position()[2]).toBeCloseTo(f.pos[2], 6);
  }
});

it('keeps the feet on the floor and blocks standing, jumping and sprinting beneath a beam', () => {
  const { physics, input, grid, position } = walkScene();
  physics.toggleCrouch();
  for (let i = 0; i < 40; i++) physics.step(DT);
  expect(physics.crouch).toBe(1);
  grid.sphere = (p, r) => p[2] < 2 && p[1] + r > 1.4;
  grid.raycast = p => p[2] < 2 && p[1] > 1.4 ? 0 : p[1];
  physics.toggleCrouch();
  Object.assign(input, { move: [0, 0, 1], fast: true, jump: true });
  for (let i = 0; i < 115; i++) physics.step(DT);
  expect(physics.inAir).toBe(false);
  expect(physics.crouch).toBe(1);
  expect(physics.motion.vel[2]).toBeCloseTo(2, 3);
  expect(physics.stamina).toBe(1);
  for (let i = 0; i < 60; i++) physics.step(DT);
  expect(position()[2]).toBeGreaterThan(2);
  expect(position()[1]).toBeCloseTo(0);
  expect(physics.crouch).toBe(0);
  expect(physics.motion.vel[2]).toBeGreaterThan(5);
});
