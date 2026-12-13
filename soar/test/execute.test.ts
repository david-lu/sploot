import { describe, expect, it } from 'vitest';
import { CHAIN_RANGE, CREW, EXECUTE_RANGE, Gunners, type Target } from '../src/npcs';
import { ATTACKS, CHAIN_WINDOW, EXECUTE_REACH, type Flyer } from '../src/flight';
import type { Block, World } from '../src/world';
import { DT, empty, flying, keys } from './helpers';

/** One building with a flat roof, in an empty world, and its gunner. */
const roof: Block = { kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] };
const town: World = { ...empty, blocks: [roof], spawn: { pos: [5000, 0, 5000], yaw: 0 } };

/** Her flying toward it from the south, a little above, `far` metres off. */
const approach = (far: number) => {
  const g = new Gunners(town), n = g.gunners[0];
  const f = flying(town, [n.pos[0], n.pos[1] + far * 0.4, n.pos[2] - far], [0, -10, 45]);
  return { g, n, f };
};

describe('executions', () => {
  it('a gunner ahead and near enough can be executed; one too far, or behind her, cannot', () => {
    const { g, n, f } = approach(50);
    expect(g.executable(f.pos, f.vel)).toBe(n);
    const far = approach(EXECUTE_RANGE * 1.6);
    expect(far.g.executable(far.f.pos, far.f.vel)).toBeNull();
    expect(g.executable(f.pos, [0, 0, -45])).toBeNull();
  });

  it('a flying kick: she swoops in at it, her foot meets its chest from a leg away, she drops onto its roof, and the keys are hers again', () => {
    const { g, n, f } = approach(50);
    expect(f.execute(n.pos)).toBe(true);
    g.pin(n);
    let struck = false, steps = 0, kicked = 0;
    while (f.execution && steps++ < 120 * 8) {
      // (The player mashing keys: they're ignored.)
      f.step(keys({ left: true, forward: true, melee: true }), DT);
      g.step({ pos: f.pos, vel: f.vel, mode: f.execution ? 'crashed' : f.mode } as Target, DT);
      // (Never on her feet before the kick lands: it's thrown from the air.)
      if (!struck) expect(f.mode).not.toBe('ground');
      if (f.strike && !struck) {
        struck = true; kicked = f.kick;
        expect(Math.hypot(f.pos[0] - n.pos[0], f.pos[2] - n.pos[2])).toBeCloseTo(EXECUTE_REACH, 1);
        expect(f.pos[1]).toBeGreaterThan(n.pos[1] + 0.5);
        g.kill(n, f.pos);
      }
    }
    expect(struck).toBe(true);
    expect(kicked).toBe(1);
    expect(f.execution).toBeNull();
    expect(f.mode).toBe('ground');
    // (On its roof.)
    expect(f.pos[1] - f.hip).toBeCloseTo(n.pos[1], 0);
    for (let k = 0; k < 120 * 30; k++) g.step({ pos: f.pos, vel: f.vel, mode: 'ground' }, DT);
    expect(n.down).toBeGreaterThan(0);
    expect(g.executable([n.pos[0], n.pos[1] + 20, n.pos[2] - 40], [0, -10, 45])).toBeNull();
  });

  it('a big roof has a crew; a small one, one', () => {
    const big: Block = { kind: 'rock', min: [-35, 0, -35], max: [35, 60, 35] };
    const g = new Gunners({ ...empty, blocks: [big], spawn: { pos: [5000, 0, 5000], yaw: 0 } });
    expect(g.gunners.length).toBe(CREW);
    for (const a of g.gunners) for (const b of g.gunners) if (a !== b) expect(Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2])).toBeGreaterThan(5.9);
    expect(new Gunners(town).gunners.length).toBe(1);
  });

  it('keeps the long opening dive but only marks and leaps to nearby robots afterwards', () => {
    const { g, n, f } = approach(50);
    expect(f.execute([0, 60, -8])).toBe(true);
    for (let k = 0; k < 4 / DT && !f.canChain; k++) f.step(keys(), DT);
    expect(f.canChain).toBe(true);
    const next = () => g.executable(f.pos, f.vel, CHAIN_RANGE, -2);
    // Just under nine metres to the next robot, including the space left by the opening kick.
    expect(next()).toBeNull();
    expect(f.execute(n.pos)).toBe(false);
    n.pos[2] = f.pos[2] + 7.9;
    expect(next()).toBe(n);
    n.pos[2] += 0.2;
    expect(f.execute(n.pos)).toBe(false);
    expect(f.chainCount).toBe(1);
    n.pos[2] -= 0.2;
    expect(f.execute(n.pos)).toBe(true);
  });

  it('straight after a kill, F chains to the next gunner, then the window closes a moment after landing', () => {
    const big: Block = { kind: 'rock', min: [-35, 0, -35], max: [35, 60, 35] };
    const w: World = { ...empty, blocks: [big], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
    const g = new Gunners(w), first = g.gunners[0];
    const f = flying(w, [first.pos[0], first.pos[1] + 20, first.pos[2] - 50], [0, -10, 45]);
    const finish = (f: Flyer, n: typeof first) => {
      g.pin(n);
      for (let k = 0; k < 120 * 6 && !f.strike; k++) { f.step(keys(), DT); g.step({ pos: f.pos, vel: f.vel, mode: 'crashed' }, DT); }
      expect(f.strike).not.toBeNull();
      g.kill(n, f.pos);
    };
    expect(f.execute(first.pos)).toBe(true);
    finish(f, first);
    // (Coming off it: the next, any way round, near enough.)
    f.step(keys(), DT);
    expect(f.canChain).toBe(true);
    const next = g.executable(f.pos, f.vel, CHAIN_RANGE, -2);
    expect(next).not.toBeNull();
    expect(next).not.toBe(first);
    expect(f.execute(next!.pos)).toBe(true);
    finish(f, next!);
    expect(next!.down).toBeGreaterThan(0);
    // (Down off it, the window stays open a moment, then shuts.)
    for (let k = 0; k < 120 * 4 && f.execution; k++) f.step(keys(), DT);
    expect(f.execution).toBeNull();
    expect(f.canChain).toBe(true);
    for (let k = 0; k < Math.ceil((CHAIN_WINDOW + 0.1) / DT); k++) f.step(keys(), DT);
    expect(f.canChain).toBe(false);
    expect(f.chainCount).toBe(0);
  });

  it('cycles through five distinct attacks, including when the next leap starts after landing', () => {
    const { f } = approach(50);
    const clips = ['kick1', 'punch1', 'kick2', 'punch3', 'punch2', 'kick1'];
    for (const [i, clip] of clips.entries()) {
      const x = i % 2 === 0 ? 0 : 2.5;
      expect(f.execute([x, 60, 0])).toBe(true);
      expect(f.chainCount).toBe(i);
      const move = f.execution!.move;
      expect(ATTACKS[move].clip).toBe(clip);
      expect(f.execute([x, 60, 5])).toBe(false);
      for (let k = 0; k < 4 / DT && !f.strike; k++) {
        const gap = Math.hypot(f.pos[0] - x, f.pos[2]);
        f.step(keys(), DT);
        if (i > 0) expect(Math.hypot(f.pos[0] - x, f.pos[2])).toBeLessThanOrEqual(gap + 1e-6);
      }
      expect(f.strike?.move).toBe(move);
      expect(f.chainCount).toBe(i + 1);
      const a = ATTACKS[move];
      expect(f.executionTime / a.time).toBeCloseTo(a.air.contact, 5);
      expect(Math.hypot(f.pos[0] - x, f.pos[2])).toBeCloseTo(a.air.reach, 5);
      expect(f.pos[1] - 60).toBeCloseTo(a.air.high, 5);
      // Continue one from the roof and the rest directly from the rebound.
      if (i === 1) for (let k = 0; k < 4 / DT && f.execution; k++) f.step(keys(), DT);
      f.step(keys(), DT);
      if (i === 1) expect(f.mode).toBe('ground');
      expect(f.strike).toBeNull();
      expect(f.canChain).toBe(true);
    }
    f.respawn();
    expect(f.chainCount).toBe(0);
    expect(f.canChain).toBe(false);
  });

  it('pinned, it holds its fire and stands still', () => {
    const { g, n, f } = approach(50);
    g.pin(n);
    const was = [...n.pos];
    for (let k = 0; k < 120 * 4; k++) g.step({ pos: f.pos, vel: [0, 0, 0], mode: 'flying' }, DT);
    expect(g.fired + g.launched).toBe(0);
    expect(n.pos).toEqual(was);
  });
});
