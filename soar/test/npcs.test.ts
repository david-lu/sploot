import { describe, expect, it } from 'vitest';
import { AIM_TIME, BOLT_SPEED, GUNNER_RANGE, Gunners, blocked, type Target } from '../src/npcs';
import type { Vec3, World } from '../src/world';
import { DT, empty, flying, keys, run, world } from './helpers';

/** One building with a flat roof, in an empty world. */
const town: World = { ...empty, blocks: [{ kind: 'rock', min: [-10, 0, -10], max: [10, 60, 10] }], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
const steps = (g: Gunners, t: Target, seconds: number, move = true) => {
  let hit: Vec3 | null = null;
  for (let k = 0; k < Math.round(seconds / DT); k++) {
    hit = g.step(t, DT) ?? hit;
    if (move) t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1] + t.vel[1] * DT, t.pos[2] + t.vel[2] * DT];
  }
  return hit;
};

describe('the gunners', () => {
  it('stand on rooftops: each on top of a building that is not a platform, away from where she starts, never in the air', () => {
    const g = new Gunners(world);
    expect(g.gunners.length).toBeGreaterThan(20);
    for (const n of g.gunners) {
      expect(n.block.kind).not.toBe('platform');
      expect(n.pos[1]).toBe(n.block.max[1]);
      expect(n.pos[0]).toBeGreaterThan(n.block.min[0]); expect(n.pos[0]).toBeLessThan(n.block.max[0]);
      expect(Math.hypot(n.pos[0] - world.spawn.pos[0], n.pos[2] - world.spawn.pos[2])).toBeGreaterThan(300);
    }
  });

  it('cannot fly, or move at all: after a long chase each is where it started', () => {
    const g = new Gunners(town), was = g.gunners.map((n) => [...n.pos]);
    steps(g, { pos: [100, 120, 0], vel: [0, 0, 40], mode: 'flying' }, 8);
    expect(g.gunners.map((n) => [...n.pos])).toEqual(was);
  });

  it('take aim first: nothing is fired until she has been in sight for the whole charge', () => {
    const g = new Gunners(town);
    for (const n of g.gunners) n.cool = 0;
    const t: Target = { pos: [120, 100, 0], vel: [0, 0, 0], mode: 'flying' };
    steps(g, t, AIM_TIME * 0.8, false);
    expect(g.fired).toBe(0);
    expect(g.gunners[0].aim).toBeGreaterThan(0.5);
    steps(g, t, AIM_TIME * 0.5, false);
    expect(g.fired).toBe(1);
  });

  it('hit her if she holds her course', () => {
    const g = new Gunners(town);
    const hit = steps(g, { pos: [150, 110, -200], vel: [0, 0, 45], mode: 'flying' }, 8);
    expect(hit).not.toBeNull();
    expect(Math.hypot(...hit!)).toBeCloseTo(BOLT_SPEED, 3);
  });

  it('miss her if she turns while the bolt is on its way', () => {
    const g = new Gunners(town);
    const t: Target = { pos: [260, 110, -200], vel: [0, 0, 45], mode: 'flying' };
    let hits = 0, shots = 0;
    for (let k = 0; k < 120 * 12; k++) {
      if (g.step(t, DT)) hits++;
      // (Each time one's fired, she breaks: a hard turn across her course.)
      if (g.fired > shots) { shots = g.fired; t.vel = [t.vel[2] * 0.9, t.vel[1] + (shots % 2 ? 14 : -14), -t.vel[0] * 0.9 + 6]; }
      t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1] + t.vel[1] * DT, t.pos[2] + t.vel[2] * DT];
      if (Math.hypot(t.pos[0], t.pos[2]) > GUNNER_RANGE * 0.9) t.vel = [-t.vel[0], t.vel[1], -t.vel[2]];
      if (t.pos[1] < 80 || t.pos[1] > 300) t.vel[1] = -t.vel[1];
    }
    expect(shots).toBeGreaterThan(1);
    expect(hits).toBe(0);
  });

  it('do not shoot what they cannot see, or out of range, or her on her feet or tumbling', () => {
    // (Behind a wall.)
    const walled: World = { ...town, blocks: [...town.blocks, { kind: 'rock', min: [40, 0, -80], max: [50, 400, 80] }] };
    const g = new Gunners(walled, 1);
    expect(blocked(walled, g.muzzle(g.gunners[0]), [120, 100, 0])).toBe(true);
    steps(g, { pos: [120, 100, 0], vel: [0, 0, 0], mode: 'flying' }, 6, false);
    expect(g.fired).toBe(0);
    const far = new Gunners(town);
    steps(far, { pos: [GUNNER_RANGE + 60, 100, 0], vel: [0, 0, 0], mode: 'flying' }, 6, false);
    expect(far.fired).toBe(0);
    for (const mode of ['ground', 'crashed']) {
      const h = new Gunners(town);
      steps(h, { pos: [120, 100, 0], vel: [0, 0, 0], mode }, 6, false);
      expect(h.fired, mode).toBe(0);
    }
  });

  it('a bolt stops at a building', () => {
    const walled: World = { ...town, blocks: [...town.blocks, { kind: 'rock', min: [140, 0, -80], max: [150, 400, 80] }] };
    const g = new Gunners(walled, 1);
    g.bolts.push({ pos: [20, 100, 0], vel: [BOLT_SPEED, 0, 0], life: 2 });
    const hit = steps(g, { pos: [200, 100, 0], vel: [0, 0, 0], mode: 'flying' }, 1.5, false);
    expect(hit).toBeNull();
    expect(g.bolts.length).toBe(0);
  });

  it('a bolt that finds her knocks her out of the sky, and she comes round', () => {
    const f = flying(empty, [0, 3000, 0], [0, -10, 50]);
    run(f, 1);
    f.shot([BOLT_SPEED, 0, 0]);
    expect(f.mode).toBe('crashed');
    expect(f.message).toBe('Shot down');
    expect(f.vel[0]).toBeGreaterThan(5);
    // (On her feet she's left alone.)
    const g = flying(empty, [0, 3000, 0], [0, -10, 50]);
    (g as unknown as { mode: string }).mode = 'ground';
    g.shot([BOLT_SPEED, 0, 0]);
    expect(g.mode).toBe('ground');
    void keys;
  });
});
