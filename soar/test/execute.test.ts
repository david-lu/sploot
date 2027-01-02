import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { TOE_HEIGHT } from '../../monet/src/sneak';
import { BURST, CHAIN_RANGE, CREW, EXECUTE_CHEST, EXECUTE_RANGE, Gunners } from '../src/npcs';
import { AERIAL_ATTACKS, ATTACKS, CHAIN_WINDOW, EXECUTE_REACH, type Flyer } from '../src/flight';
import type { Block, World } from '../src/world';
import { DT, dot, empty, flying, keys, len, run, wrap } from './helpers';
import { useCharacter } from './character';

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
  it.each([28, 55, 120])('brakes from %i m/s, drives into one kick, then builds speed back up', speed => {
    const f = flying(empty, [0, 500, -40], [0, 0, speed]);
    expect(f.execute([0, 500 - EXECUTE_CHEST, 0], 0, true)).toBe(true);
    let slow = 0, hits = 0, drive = 0;
    run(f, 3, keys(), () => {
      const vz = (f.pos[2] - f.prevPos[2]) / DT;
      expect(vz).toBeGreaterThan(0);
      if (f.flyby && f.flyby.t < 0 && vz < 5 && f.pos[2] > -2) slow += DT;
      if (f.flyby && f.flyby.t > -0.08 && f.flyby.t < 0) drive = Math.max(drive, vz);
      if (f.strike) {
        expect(f.vel[2]).toBeLessThan(3);
        hits++;
      }
      return !f.flyby;
    });
    expect(hits).toBe(1);
    expect(slow).toBeGreaterThan(0.22);
    expect(drive).toBeGreaterThan(7);
    expect(f.flyby).toBeNull();
    expect(f.vel[2] / speed).toBeCloseTo(0.6, 1);
  });

  it.each([
    { name: 'glide', vel: [0, -9, 55], target: [6, 492, 40] },
    { name: 'fast dive', vel: [30, -80, 95], target: [-5, 470, 32] },
    { name: 'vertical dive', vel: [0, -90, 0], target: [0, 462, 0] },
    { name: 'close pass', vel: [0, 0, 110], target: [-1, 499, 4] },
    { name: 'point-blank pass', vel: [0, 0, 80], target: [0.6, 500 - EXECUTE_CHEST, 0.9] },
  ] as const)('flies through a $name with the suit open and the original heading', ({ vel, target }) => {
    const f = flying(empty, [0, 500, 0], [...vel]);
    expect(f.execute([...target], 0, true)).toBe(true);
    expect(f.gunnerTarget.executing).toBe(true);
    expect(f.execute([...target], 0, true)).toBe(false);
    run(f, 2, keys(), () => {
      expect(f.mode).toBe('flying');
      expect(f.suit).toBe(1);
      expect(dot(f.vel, [...vel])).toBeGreaterThan(0);
      expect(dot(f.bodyForward, f.bodyUp)).toBeCloseTo(0);
      return !!f.strike;
    });
    expect(f.strike).toMatchObject({ blow: 'kick', dropkick: 0 });
    expect(len(f.vel)).toBeLessThan(3);
    expect(f.airspeed).toBeCloseTo(len(f.vel));
    expect(f.canChain).toBe(false);
    f.step(keys({ right: true }), DT);
    expect(f.lean).toBeGreaterThan(0);
    expect(f.gunnerTarget.executing).toBe(false);
    run(f, 0.5, keys(), () => {
      expect(f.strike).toBeNull();
      return false;
    });
    expect(f.flyby).toBeNull();
    expect(f.mode).toBe('flying');
    expect(dot(f.vel, [...vel]) / (len(f.vel) * len([...vel]))).toBeGreaterThan(0.95);
    expect(len(f.vel) / len([...vel])).toBeCloseTo(0.6, 1);
  });

  it('lets the pilot brake out of the kick and stay slow on release', () => {
    const f = flying(empty, [0, 500, -20], [0, 0, 80]);
    f.execute([0, 500 - EXECUTE_CHEST, 0], 0, true);
    run(f, 2, keys(), () => !!f.strike);
    f.step(keys({ brakeTrigger: true }), DT);
    run(f, 0.5);
    expect(f.flyby).toBeNull();
    expect(len(f.vel)).toBeLessThan(12);
  });

  it('cuts the pass short on hitting a wall and clears the kick on respawn', () => {
    const f = flying(town, [0, 45, -30], [0, 0, 55]);
    f.execute([0, 44, 10], 0, true);
    run(f, 1, keys(), () => !f.executing);
    expect(f.mode).toBe('crashed');
    expect(f.strike).toBeNull();
    expect(f.flyby).toBeNull();
    f.placeAt([0, 120, -30], 0, true, [0, 0, 55]);
    expect(f.execute([0, 120, 10], 0, true)).toBe(true);
    f.respawn();
    expect(f.executing).toBe(false);
    expect(f.flyby).toBeNull();
  });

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
      g.step(f.gunnerTarget, DT);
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
      for (let k = 0; k < 120 * 6 && !f.strike; k++) { f.step(keys(), DT); g.step(f.gunnerTarget, DT); }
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

  it.each([
    ['head on', 0, 5, Math.PI, 'kick1'],
    ['left flank', 0, 5, Math.PI / 2, 'punch1'],
    ['right flank', 0, 5, -Math.PI / 2, 'punch2'],
    ['behind', 0, 5, 0, 'kick2'],
    ['steep dive', 0, 35, Math.PI, 'kick2'],
    ['climbing', 0, -4, Math.PI, 'punch3'],
    ['shallow left turn', -12, 5, Math.PI, 'risingKick'],
    ['shallow right turn', 12, 5, Math.PI, 'risingKick'],
    ['wide left flank', 0, 5, Math.PI / 3, 'sideKick'],
    ['wide right flank', 0, 5, -Math.PI / 3, 'sideKick'],
  ] as const)('chooses the %s approach before the robot turns, and lands that move once', (_, x, y, yaw, clip) => {
    const { g, n } = approach(20);
    n.pos[2] = roof.min[2] + 2; // A clear line to its chest even from below the edge.
    const f = flying(town, [n.pos[0] + x, n.pos[1] + y, n.pos[2] - 20], [0, -y, 30]);
    n.yaw = yaw;
    expect(g.executable(f.pos, f.vel)).toBe(n);
    expect(f.execute(n.pos, n.yaw)).toBe(true);
    g.pin(n);
    const move = f.execution!.move, a = AERIAL_ATTACKS[move];
    expect(a.clip).toBe(clip);
    let hits = 0;
    for (let k = 0; k < 4 / DT && f.execution; k++) {
      f.step(keys(), DT);
      g.step(f.gunnerTarget, DT);
      if (!f.strike) continue;
      hits++;
      expect(f.strike.move).toBe(move);
      expect(f.executionTime / a.time).toBeCloseTo(a.air.contact, 5);
      expect(Math.hypot(f.pos[0] - n.pos[0], f.pos[2] - n.pos[2])).toBeCloseTo(a.air.reach, 5);
      expect(f.pos[1] - n.pos[1]).toBeCloseTo(a.air.high, 5);
    }
    expect(hits).toBe(1);
  });

  it('selects the dropkick by entry speed, even when the approach brakes before contact', () => {
    const strike = (kmh: number) => {
      const f = flying(town, [0, 68, -20], [0, 0, kmh / 3.6]);
      expect(f.execute([0, 60, 0], Math.PI / 2)).toBe(true);
      const power = f.execution!.dropkick;
      run(f, 2, keys(), f => !!f.strike);
      expect(f.airspeed).toBeLessThan(300 / 3.6);
      expect(f.strike!.dropkick).toBe(power);
      return f.strike!;
    };
    const slow = strike(299), fast = strike(300), top = strike(450);
    expect(slow.dropkick).toBe(0);
    expect(AERIAL_ATTACKS[slow.move].clip).toBe('punch1');
    expect(fast.dropkick).toBeGreaterThan(0);
    expect(top.dropkick).toBeGreaterThan(fast.dropkick);
    expect(strike(600).dropkick).toBe(top.dropkick);
  });

  it('keeps a close vertical dive above the roof with a stable heading', () => {
    const f = flying(town, [0, 65, 0], [0, -80, 0]);
    f.yaw = 2.1;
    f.execute([0, 60, 0]);
    run(f, 2, keys(), g => {
      expect(g.pos[1]).toBeGreaterThan(60 + g.hip);
      expect(wrap(g.yaw - 2.1)).toBeCloseTo(0);
      expect(Math.hypot(...g.bodyUp)).toBeCloseTo(1);
      return !!g.strike;
    });
    expect(AERIAL_ATTACKS[f.strike!.move].clip).toBe('kick2');
  });

  it('turns smoothly from the last impact into a new angle, even across the yaw wrap', () => {
    const f = flying(town, [-2, 65, 20], [2, -5, -20]);
    f.execute([0, 60, 0]);
    run(f, 3, keys(), f => !!f.strike);
    expect(f.execute([-5, 60, -3])).toBe(true);
    expect(AERIAL_ATTACKS[f.execution!.move].clip).toBe('punch1');
    const start = f.yaw;
    let turn = 0;
    for (let k = 0; k < 120 && !f.strike; k++) {
      const yaw = f.yaw;
      f.step(keys(), DT);
      expect(f.kick).toBe(1);
      expect(Math.abs(wrap(f.yaw - yaw))).toBeLessThan(0.1);
      turn += Math.abs(wrap(f.yaw - yaw));
    }
    expect(f.chainCount).toBe(2);
    expect(turn).toBeCloseTo(Math.abs(wrap(Math.atan2(-5 - f.pos[0], -3 - f.pos[2]) - start)), 5);
  });

  it.each([
    ['ahead', 0, 'kick1'],
    ['left', Math.PI / 2, 'punch1'],
    ['right', -Math.PI / 2, 'punch2'],
    ['behind', Math.PI, 'kick2'],
  ] as const)('chooses the follow-up %s from her facing, regardless of the robot’s yaw', (_, angle, clip) => {
    for (const targetYaw of [0, Math.PI / 2, Math.PI]) {
      const { f } = approach(20);
      f.execute([0, 60, 0]);
      run(f, 3, keys(), f => !f.execution);
      f.yaw = 2.9;
      const aim = f.yaw + angle;
      expect(f.execute([f.pos[0] + 2.5 * Math.sin(aim), 60, f.pos[2] + 2.5 * Math.cos(aim)], targetYaw)).toBe(true);
      expect(AERIAL_ATTACKS[f.execution!.move].clip).toBe(clip);
      run(f, 1, keys(), f => !!f.strike);
      expect(wrap(f.yaw - aim)).toBeCloseTo(0, 5);
    }
  });

  it.each([
    [2.5, ['punch1', 'risingKick', 'sideKick', 'punch2']],
    [5, ['punch1', 'sideKick', 'risingKick', 'punch2']],
  ] as const)('varies repeated side turns %s m apart, counting both hands as one lunge', (gap, expected) => {
    const f = flying(town, [0, 65, -20], [0, -5, 35]);
    f.execute([0, 60, 0], Math.PI);
    run(f, 3, keys(), f => !!f.strike);
    for (const [i, clip] of expected.entries()) {
      const turn = i % 2 ? -Math.PI / 2 : Math.PI / 2;
      const x = Math.sin(f.yaw + turn), z = Math.cos(f.yaw + turn);
      // A rejected input should not use up the next choice.
      expect(f.execute([f.pos[0] + x * 10, 60, f.pos[2] + z * 10])).toBe(false);
      expect(f.execute([f.pos[0] + x * gap, 60, f.pos[2] + z * gap])).toBe(true);
      expect(AERIAL_ATTACKS[f.execution!.move].clip).toBe(clip);
      run(f, 2, keys(), f => !!f.strike);
      expect(f.chainCount).toBe(i + 2);
    }
  });

  it('breaks up successive uppercuts with a rising kick', () => {
    const f = flying(town, [0, 56, -33], [0, 5, 30]);
    f.execute([0, 60, -13]);
    run(f, 3, keys(), f => !!f.strike);
    expect(AERIAL_ATTACKS[f.strike!.move].clip).toBe('punch3');
    expect(f.execute([0, 61, -11])).toBe(true);
    run(f, 2, keys(), f => !!f.strike);
    expect(AERIAL_ATTACKS[f.strike!.move].clip).toBe('risingKick');
  });

  it.each([4, 7.5])('takes a single running step across %s metres without interrupting the chain', gap => {
    const { f } = approach(20);
    f.execute([0, 60, 0]);
    run(f, 3, keys(), f => !!f.strike);
    const start = f.pos[2], target = start + gap;
    expect(f.execute([0, 60, target])).toBe(true);
    let pushes = 0, rising = false, height = 0, z = f.pos[2];
    for (let k = 0; k < 120 && !f.strike; k++) {
      expect(f.canChain).toBe(false);
      expect(f.chainCount).toBe(1);
      const vy = f.vel[1];
      f.step(keys({ jump: true, melee: true }), DT);
      if (!f.strike) expect(Math.abs(f.vel[1] - vy)).toBeLessThan(1.2);
      expect(f.pos[2]).toBeGreaterThan(z);
      z = f.pos[2];
      if (!rising && f.vel[1] > 0 && f.altitude < f.hip + 0.08) {
        expect(z).toBeGreaterThan(start);
        expect(z).toBeLessThan(target - EXECUTE_REACH);
        pushes++;
      }
      rising = f.vel[1] > 0;
      if (pushes) height = Math.max(height, f.altitude - f.hip);
    }
    expect(pushes).toBe(1);
    expect(height).toBeGreaterThan(0.7);
    expect(f.chainCount).toBe(2);
    expect(AERIAL_ATTACKS[f.strike!.move].clip).toBe('kick1');
    expect(f.pos[2]).toBeCloseTo(target - EXECUTE_REACH, 5);
  });

  it.each(['nearby', 'open gap', 'already landed'] as const)('skips the extra step when %s', kind => {
    const w = kind === 'open gap' ? { ...town, blocks: [
      { ...roof, max: [15, 60, 0.2] as [number, number, number] },
      { ...roof, min: [-15, 0, 4] as [number, number, number] },
    ] } : town;
    const f = flying(w, [0, 65, -20], [0, -5, 30]);
    f.execute([0, 60, 0]);
    run(f, 3, keys(), f => kind === 'already landed' ? !f.execution : !!f.strike);
    expect(f.execute([0, 60, f.pos[2] + (kind === 'nearby' ? 3.99 : 7.5)])).toBe(true);
    run(f, 1, keys(), f => {
      expect(f.pos[1]).toBeGreaterThan(60 + f.hip);
      return !!f.strike;
    });
    expect(f.chainCount).toBe(2);
  });

  it('alternates feet on straight kicks, including a leap after landing', () => {
    const { f } = approach(50);
    for (let i = 0; i < 6; i++) {
      const z = -10 + 4 * i;
      expect(f.execute([0, 60, z])).toBe(true);
      expect(f.chainCount).toBe(i);
      const move = f.execution!.move;
      expect(AERIAL_ATTACKS[move].clip).toBe('kick1');
      expect(f.execution!.mirrored).toBe(i % 2 === 1);
      expect(f.execute([0, 60, z + 5])).toBe(false);
      for (let k = 0; k < 4 / DT && !f.strike; k++) {
        const gap = Math.hypot(f.pos[0], f.pos[2] - z);
        f.step(keys(), DT);
        if (i > 0) expect(Math.hypot(f.pos[0], f.pos[2] - z)).toBeLessThanOrEqual(gap + 1e-6);
      }
      expect(f.strike?.move).toBe(move);
      expect(f.chainCount).toBe(i + 1);
      const a = AERIAL_ATTACKS[move];
      expect(f.executionTime / a.time).toBeCloseTo(a.air.contact, 5);
      expect(Math.hypot(f.pos[0], f.pos[2] - z)).toBeCloseTo(a.air.reach, 5);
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

  it('keeps the marked robot planted and finishes its burst during the swoop', () => {
    const { g, n, f } = approach(50);
    n.cool = n.look = 0;
    n.detection = n.aim = 1;
    // (Aimed, and so facing her.)
    n.face = Math.atan2(f.pos[0] - n.pos[0], f.pos[2] - n.pos[2]);
    g.step(f.gunnerTarget, DT);
    expect(g.fired).toBe(1);
    expect(f.execute(n.pos, n.yaw)).toBe(true);
    g.pin(n);
    const was = [...n.pos];
    for (let k = 0; k < 240 && !f.strike; k++) {
      f.step(keys(), DT);
      g.step(f.gunnerTarget, DT);
    }
    expect(f.strike).not.toBeNull();
    expect(g.fired).toBe(BURST);
    expect(n.pos).toEqual(was);
    expect(n.speed).toBe(0);
  });

  it('keeps the crew firing through the rebound and follow-up, then ends the penalty', () => {
    const w: World = { ...town, blocks: [{ kind: 'rock', min: [-35, 0, -35], max: [35, 60, 35] }] };
    const g = new Gunners(w), [first, second, other] = g.gunners;
    const f = flying(w, [0, 68, -20], [0, -10, 45]);
    expect(f.execute(first.pos, first.yaw)).toBe(true);
    g.pin(first);
    run(f, 3, keys(), f => !!f.strike);
    g.kill(first, f.pos);
    expect(f.gunnerTarget).toMatchObject({ mode: 'air', executing: true });
    other.look = other.cool = 0;
    other.detection = other.aim = 1;
    other.face = Math.atan2(f.pos[0] - other.pos[0], f.pos[2] - other.pos[2]);
    g.step(f.gunnerTarget, DT);
    expect(g.fired).toBe(1);
    expect(f.execute(second.pos, second.yaw)).toBe(true);
    g.pin(second);
    for (let i = 0; i < 120 && !f.strike; i++) {
      f.step(keys(), DT);
      expect(f.gunnerTarget.executing).toBe(true);
      g.step(f.gunnerTarget, DT);
    }
    expect(f.chainCount).toBe(2);
    expect(other.burst).toBe(0);
    expect(g.fired).toBeGreaterThanOrEqual(BURST);
    g.kill(second, f.pos);
    run(f, 3, keys(), f => !f.execution);
    expect(f.gunnerTarget.executing).toBe(false);
  });
});

describe('combo animation on the character rig', () => {
  const fey = useCharacter();
  const joint = (name: string) => fey.root.getObjectByName(name)!;

  it.each(['L', 'R'])('draws the %s knee in and drives the boot to the airborne guard’s chest', side => {
    const f = flying(empty, [0, 500, -40], [0, 0, 85]);
    const x = side === 'L' ? 5 : -5;
    const chest = new Vector3(x, 500, 0);
    const at = (name: string) => joint(name).getWorldPosition(new Vector3());
    for (let i = 0; i < 60; i++) fey.update(f, 1 / 60);
    f.execute([x, 500 - EXECUTE_CHEST, 0], 0, true);
    let bent = 0, knee = 0;
    const foot = side === 'L' ? 'footR' : 'footL';
    run(f, 2, keys(), () => {
      fey.update(f, DT);
      if (f.flyby && f.flyby.t < -0.1) bent = at(foot).distanceTo(at('hips'));
      if (f.flyby && f.flyby.t < -0.15) {
        const raised = at(side === 'L' ? 'lowerLegR' : 'lowerLegL');
        knee = (raised.x - at('hips').x) * f.flyby.side;
      }
      return !!f.strike;
    });
    expect(knee).toBeGreaterThan(0.25);
    expect(at(foot).distanceTo(chest)).toBeLessThan(0.24);
    expect(at(foot).distanceTo(at('hips')) - bent).toBeGreaterThan(0.32);
    expect(at('foot' + side).distanceTo(chest)).toBeGreaterThan(0.9);
    expect(fey.state.suit).toBe(0);
  });

  it.each(['R', 'L'])('spins through a %s jumping heel kick and catches on the other foot', side => {
    const { f, g, n } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const other = side === 'R' ? 'L' : 'R';
    const at = (bone: string) => joint(bone).getWorldPosition(new Vector3());
    const step = (melee = false, jump = false) => { f.step(keys({ melee, jump }), DT); fey.update(f, DT); };
    for (let i = 0; i < 30; i++) step();
    if (side === 'L') {
      step(true);
      for (let i = 0; i < 120 && f.attack; i++) step();
    }
    f.opponents = g;
    n.pos = [0, 60, 2.7];
    step(true, true);
    const sign = side === 'R' ? 1 : -1;
    const chest = () => {
      const look = joint('chest').getWorldDirection(new Vector3());
      return Math.atan2(look.x, look.z);
    };
    let previous = chest(), rotation = 0;
    const turn = () => {
      step();
      const now = chest(), delta = wrap(now - previous);
      expect(Math.abs(delta)).toBeLessThan(0.4);
      expect(f.yaw).toBeCloseTo(0, 5);
      rotation += delta;
      previous = now;
    };
    const length = () => at('upperLeg' + side).distanceTo(at('foot' + side));
    for (let i = 0; i < 60 && f.jumpKick!.time < f.jumpKick!.hits - 0.145; i++) turn();
    expect(length()).toBeLessThan(0.55);
    // The boot sweeps across the aim line, even though her travel stays straight.
    for (let i = 0; i < 18 && f.jumpKick!.time < f.jumpKick!.hits - 0.055; i++) turn();
    expect(sign * at('foot' + side).x).toBeGreaterThan(0.35);
    for (let i = 0; i < 12 && !f.strike; i++) turn();
    expect(f.strike?.target).toBe(n);
    expect(-sign * rotation).toBeGreaterThan(5);
    expect(joint('head').getWorldDirection(new Vector3()).z).toBeGreaterThan(0.96);
    expect(length()).toBeGreaterThan(0.75);
    const heel = at('foot' + side);
    expect(Math.abs(heel.x)).toBeLessThan(0.12);
    expect(heel.z).toBeGreaterThan(n.pos[2] - 0.30);
    expect(Math.abs(heel.y - f.strike!.at[1])).toBeLessThan(0.1);
    expect(at('foot' + other).z).toBeLessThan(at('hips').z);
    for (let i = 0; i < 7; i++) turn();
    expect(sign * at('foot' + side).x).toBeLessThan(-0.35);
    for (let i = 0; i < 12; i++) turn();
    expect(length()).toBeLessThan(0.55);
    // The knee folds before the heel finishes sweeping back under her.
    const boot = () => at('foot' + side).sub(at('hips'));
    let last = boot();
    expect(sign * last.x).toBeLessThan(-0.35);
    for (let i = 0; i < 60 && f.mode === 'air'; i++) {
      turn();
      const next = boot();
      if (f.mode === 'air') expect(next.distanceTo(last)).toBeLessThan(3.8 * DT);
      last = next;
    }
    expect(Math.abs(rotation + sign * 2 * Math.PI)).toBeLessThan(0.45);
    expect(f.mode).toBe('ground');
    expect(at('toe' + other).y).toBeLessThan(60.04);
    expect(at('toe' + side).y).toBeGreaterThan(at('toe' + other).y);
  });

  it('keeps the turn continuous on a late midair press and lands facing forward', () => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const facing = () => {
      const look = joint('chest').getWorldDirection(new Vector3());
      return Math.atan2(look.x, look.z);
    };
    const step = (jump = false, melee = false) => { f.step(keys({ jump, melee }), DT); fey.update(f, DT); };
    step(true);
    for (let i = 0; i < 90 && f.reboundLandingIn > 0.31; i++) step();
    expect(f.canJumpKick).toBe(true);
    let previous = facing(), spin = 0, hits = 0;
    for (let i = 0; i < 60 && f.mode === 'air'; i++) {
      step(false, i === 0);
      const now = facing(), delta = wrap(now - previous);
      expect(Math.abs(delta)).toBeLessThan(0.65);
      spin += delta;
      previous = now;
      if (f.strike) hits++;
    }
    expect(hits).toBe(1);
    expect(f.mode).toBe('ground');
    expect(Math.abs(spin + 2 * Math.PI)).toBeLessThan(0.5);
  });

  it('keeps the free hand up and the lead foot still through both single F strikes', () => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const at = (bone: string) => joint(bone).getWorldPosition(new Vector3());
    for (let i = 0; i < 120; i++) { f.step(keys(), DT); fey.update(f, DT); }
    for (const side of ['R', 'L']) {
      const guard = side === 'R' ? 'L' : 'R';
      let plant: Vector3 | undefined;
      for (let i = 0; i < 120; i++) {
        f.step(keys({ melee: i === 0 }), DT);
        fey.update(f, DT);
        if (!f.attack) break;
        const offset = f.attack.time - ATTACKS[f.attack.move].hits;
        // Measure the pads under the toe joints. The back foot lifts
        // briefly to brace, then both soles pivot on the roof.
        for (const foot of ['toeL', 'toeR']) {
          const pad = at(foot).y - 60 - TOE_HEIGHT;
          expect(pad, foot + ' at ' + i).toBeGreaterThan(-0.01);
          expect(pad, foot + ' at ' + i).toBeLessThan(Math.abs(offset) < 0.06 ? 0.01 : 0.04);
          expect(Math.abs(at(foot).z), foot + ' at ' + i).toBeLessThan(0.15);
        }
        if (Math.abs(offset) > 0.06) continue;
        const foot = at('foot' + guard);
        plant ??= foot;
        expect(foot.distanceTo(plant)).toBeLessThan(0.03);
        expect(at('hips').y).toBeGreaterThan(60.73);
        if (!f.strike) continue;
        expect(at('hand' + guard).y).toBeGreaterThan(61.02);
        const hit = at((side === 'R' ? 'middle1' : 'lowerArm') + side);
        expect(Math.abs(hit.y - f.strike.at[1])).toBeLessThan(0.1);
      }
      expect(plant).toBeDefined();
    }
  });

  it.each([
    ['front kick', 0, Math.PI, 35],
    ['rising kick', -20, Math.PI, 29],
    ['side kick', 0, Math.PI / 3, 35],
    ['dropkick', 0, Math.PI, 115],
  ] as const)('loads the %s before extending, keeps looking at the robot and gathers the leg on rebound', (_, vx, yaw, vz) => {
    const f = flying(town, [0, 68, -27], [vx, -7, vz]);
    f.hip = fey.hipHeight;
    const step = () => { f.step(keys(), DT); fey.update(f, DT); };
    const at = (name: string) => joint(name).getWorldPosition(new Vector3());
    const reach = () => at('upperLegR').distanceTo(at('footR'));
    expect(f.execute([0, 60, 0], yaw)).toBe(true);
    const dive = f.execution!;
    while (dive.time - dive.t > 0.1) step();
    expect(reach()).toBeLessThan(0.6);
    for (let i = 0; i < 15 && !f.strike; i++) step();
    expect(f.strike).not.toBeNull();
    expect(reach()).toBeGreaterThan(0.75);
    if (AERIAL_ATTACKS[dive.move].clip === 'kick1' && !dive.dropkick) {
      const hips = at('hips');
      expect(at('footR').distanceTo(new Vector3(0, 60 + EXECUTE_CHEST, 0))).toBeLessThan(0.18);
      expect(hips.z - at('footL').z).toBeGreaterThan(0.5);
      expect(hips.z - at('head').z).toBeGreaterThan(0.12);
    }
    const look = joint('head').getWorldDirection(new Vector3());
    expect(look.dot(new Vector3(...f.strike!.dir))).toBeGreaterThan(0.9);
    const hips = joint('hips').quaternion.clone();
    for (let i = 0; i < 7; i++) step();
    // The hips keep moving while the leg is still extended.
    expect(hips.angleTo(joint('hips').quaternion)).toBeGreaterThan(0.04);
    expect(reach()).toBeGreaterThan(0.69);
    for (let i = 0; i < 13; i++) step();
    expect(reach()).toBeLessThan(0.62);
  });

  it.each([1, -1])('leads with the outside knee on fast flank %s, hits with both feet and chains into a rear kick', flank => {
    const f = flying(town, [0, 95, -20], [0, -80, 55]);
    f.hip = fey.hipHeight;
    const step = () => { f.step(keys(), DT); fey.update(f, DT); };
    expect(f.execute([0, 60, 0], flank * Math.PI / 2)).toBe(true);
    for (let i = 0; i < 240 && !f.strike; i++) step();
    expect(f.strike!.dropkick).toBeGreaterThan(0);
    const chest = new Vector3(0, 60 + EXECUTE_CHEST, 0);
    const feet = ['toeL', 'toeR'].map(name => joint(name).getWorldPosition(new Vector3()));
    for (const foot of feet) expect(foot.distanceTo(chest)).toBeLessThan(0.24);
    expect(flank * (feet[1].y - feet[0].y)).toBeGreaterThan(0.1);
    expect(f.execute([1, 60, -6])).toBe(true);
    expect(AERIAL_ATTACKS[f.execution!.move].clip).toBe('kick2');
    step();
    for (const [i, foot] of feet.entries()) {
      const next = joint(i ? 'toeR' : 'toeL').getWorldPosition(new Vector3());
      expect(next.distanceTo(foot)).toBeLessThan(0.12);
    }
    for (let i = 0; i < 120 && !f.strike; i++) step();
    expect(f.strike!.dropkick).toBe(0);
    expect(f.chainCount).toBe(2);
  });

  it.each([
    [5, 0, 'punch1', 'toeL', 'middle1R'],
    [-5, 0, 'punch2', 'toeR', 'middle1L'],
    [3, 4, 'risingKick', 'toeL', 'toeR'],
    [-3, 4, 'risingKick', 'toeR', 'toeL'],
    [5, -2.5, 'sideKick', 'toeL', 'footR'],
    [-5, -2.5, 'sideKick', 'toeR', 'footL'],
    [1, -5, 'kick2', 'toeR', 'toeL'],
    [-1, -5, 'kick2', 'toeL', 'toeR'],
  ] as const)('plants the matching foot and turns smoothly into the hit at (%s, %s)', (x, dz, clip, foot, limb) => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.execute([0, 60, 0]);
    run(f, 3, keys(), f => !!f.strike);
    fey.update(f, DT);
    const z = f.pos[2] + dz;
    expect(f.execute([x, 60, z], Math.PI)).toBe(true);
    expect(AERIAL_ATTACKS[f.execution!.move].clip).toBe(clip);
    const hips = joint('hips').quaternion, prior = hips.clone();
    const hop = f.execution!, forward = new Vector3(x, 0, dz).normalize();
    const driving = joint(foot === 'toeL' ? 'lowerLegR' : 'lowerLegL');
    const trailing = joint(foot === 'toeL' ? 'lowerLegL' : 'lowerLegR');
    let contacts = 0;
    for (let k = 0; k < 120 && !f.strike; k++) {
      f.step(keys(), DT);
      fey.update(f, DT);
      if (joint(foot).getWorldPosition(new Vector3()).y < 60.025) contacts++;
      // The knee that came up at toe-off stays in front through the windup.
      if (clip !== 'kick2' && hop.t > hop.lead + 0.06) {
        const stride = driving.getWorldPosition(new Vector3()).sub(trailing.getWorldPosition(new Vector3()));
        expect(stride.dot(forward)).toBeGreaterThan(0.1);
      }
      expect(hips.angleTo(prior)).toBeLessThan(0.4);
      prior.copy(hips);
    }
    expect(contacts).toBeGreaterThan(5);
    expect(f.chainCount).toBe(2);
    const hit = joint(limb).getWorldPosition(new Vector3());
    expect(hit.distanceTo(new Vector3(x, 60 + EXECUTE_CHEST, z))).toBeLessThan(0.3);
  });

  it.each([1, -1])('blends a rising kick straight into a side kick on flank %s without snapping the arm', sign => {
    const f = flying(town, [0, 68, -27], [-sign * 20, -7, 29]);
    f.hip = fey.hipHeight;
    const step = () => { f.step(keys(), DT); fey.update(f, DT); };
    const side = sign > 0 ? 'R' : 'L';
    f.execute([0, 60, 0], Math.PI);
    for (let i = 0; i < 240 && !f.strike; i++) step();
    expect(AERIAL_ATTACKS[f.strike!.move].clip).toBe('risingKick');
    const thigh = joint('upperLeg' + side).getWorldPosition(new Vector3());
    const boot = joint('foot' + side).getWorldPosition(new Vector3());
    expect(boot.distanceTo(thigh)).toBeGreaterThan(0.74);
    expect(boot.y - thigh.y).toBeGreaterThan(0.3);
    expect(boot.distanceTo(new Vector3(0, 60 + EXECUTE_CHEST, 0))).toBeLessThan(0.27);
    expect(Math.abs(boot.x - f.pos[0])).toBeGreaterThan(0.4);
    const elbow = joint('lowerArm' + side).quaternion, previous = elbow.clone();
    const aim = f.yaw + sign * 2 * Math.PI / 3;
    const x = f.pos[0] + 2.6 * Math.sin(aim), z = f.pos[2] + 2.6 * Math.cos(aim);
    expect(f.execute([x, 60, z])).toBe(true);
    expect(f.execution!.plant).toBeUndefined();
    for (let i = 0; i < 120 && !f.strike; i++) {
      step();
      expect(elbow.angleTo(previous)).toBeLessThan(0.4);
      previous.copy(elbow);
    }
    expect(AERIAL_ATTACKS[f.strike!.move].clip).toBe('sideKick');
    const heel = joint('foot' + side).getWorldPosition(new Vector3());
    expect(heel.distanceTo(new Vector3(x, 60 + EXECUTE_CHEST, z))).toBeLessThan(0.2);
  });

  it.each([1, -1])('gathers on the rebound and catches her weight on the matching side after flank %s', sign => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    const step = () => { f.step(keys(), DT); fey.update(f, DT); };
    const at = (name: string) => joint(name).getWorldPosition(new Vector3());
    const back = sign > 0 ? 'R' : 'L', front = sign > 0 ? 'L' : 'R';
    expect(f.execute([0, 60, 0], sign * Math.PI / 2)).toBe(true);
    for (let k = 0; k < 240 && !f.strike; k++) step();
    const yaw = f.yaw;
    for (let k = 0; k < 48; k++) step();
    const hips = at('hips');
    expect(at('lowerLeg' + front).y).toBeGreaterThan(hips.y - 0.08);
    expect(at('foot' + front).z - at('foot' + back).z).toBeGreaterThan(0.4);
    expect(at('head').z - hips.z).toBeGreaterThan(0.11);
    // The arms open for balance and one foot reaches first. Keep looking
    // ahead while drifting back, including the first step on the roof.
    for (let k = 0; k < 90 && f.execution; k++) {
      step();
      expect(Math.max(at('handL').y, at('handR').y)).toBeLessThan(at('head').y);
    }
    expect(f.mode).toBe('ground');
    const planted = at('toe' + back), height = at('hips').y;
    expect(planted.y).toBeCloseTo(60.02, 2);
    expect(at('toe' + front).y).toBeGreaterThan(planted.y + 0.025);
    for (let k = 0; k < 9; k++) {
      step();
      expect(at('toe' + back).distanceTo(planted)).toBeLessThan(0.07);
    }
    expect(at('hips').y).toBeLessThan(height - 0.05);
    expect(wrap(f.yaw - yaw)).toBeCloseTo(0);
    expect(f.canChain).toBe(true);
    f.step(keys({ left: true }), DT);
    expect(f.yaw).toBeGreaterThan(yaw);
  });

  it('stays gathered when the rebound carries her off the roof', () => {
    const f = flying(town, [0, 68, -41], [0, -7, 35]);
    f.hip = fey.hipHeight;
    const step = () => { f.step(keys(), DT); fey.update(f, DT); };
    expect(f.execute([0, 60, -13])).toBe(true);
    for (let k = 0; k < 240 && !f.strike; k++) step();
    for (let k = 0; k < 94; k++) step();
    expect(f.pos[2]).toBeLessThan(roof.min[2]);
    expect(f.mode).toBe('air');
    const y = (name: string) => joint(name).getWorldPosition(new Vector3()).y;
    expect(y('lowerLegL')).toBeGreaterThan(y('hips') - 0.2);
    expect(y('footR')).toBeGreaterThan(y('hips') - 0.65);
    for (let k = 0; k < 120 && f.execution; k++) step();
    expect(f.mode).toBe('flying');
  });

  it.each([2.7, 5])('carries a late airborne input smoothly into a follow-up %s metres ahead', gap => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    const step = () => { f.step(keys(), DT); fey.update(f, DT); };
    f.execute([0, 60, 0]);
    for (let k = 0; k < 240 && !f.strike; k++) step();
    for (let k = 0; k < 60; k++) step();
    expect(f.kick).toBe(0);
    const parts = ['hips', 'chest', 'upperLegL', 'lowerLegR', 'upperArmL', 'lowerArmR'].map(joint);
    const previous = parts.map(b => b.quaternion.clone());
    const z = f.pos[2] + gap;
    expect(f.execute([0, 60, z])).toBe(true);
    expect(!!f.execution!.plant).toBe(gap >= 4);
    for (let k = 0; k < 140 && !f.strike; k++) {
      step();
      for (const [i, b] of parts.entries()) {
        expect(b.quaternion.angleTo(previous[i])).toBeLessThan(k === 0 ? 0.1 : 0.4);
        previous[i].copy(b.quaternion);
      }
    }
    expect(f.chainCount).toBe(2);
    const toe = joint('toeL').getWorldPosition(new Vector3());
    expect(toe.distanceTo(new Vector3(0, 60 + EXECUTE_CHEST, z))).toBeLessThan(0.3);
  });

  it.each([4, 7.5])('plants the previous kicking foot and drives the opposite knee into a hit %s metres away', gap => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    const at = (name: string) => joint(name).getWorldPosition(new Vector3());
    const step = () => { f.step(keys(), DT); fey.update(f, DT); };
    f.execute([0, 60, 0]);
    for (let k = 0; k < 240 && !f.strike; k++) step();
    expect(f.execution!.knee).toBe('R');
    const target = f.pos[2] + gap;
    expect(f.execute([0, 60, target])).toBe(true);
    expect(f.execution!.knee).toBe('L');
    const planted: Vector3[] = [];
    let knee = -Infinity, lift = 0, lastY = at('hips').y;
    for (let k = 0; k < 120 && !f.strike; k++) {
      step();
      const toe = at('toeR'), hips = at('hips');
      // The root should rise with the jump, without a catch-up frame when the heel releases.
      expect((hips.y - lastY) / DT).toBeLessThan(10);
      lastY = hips.y;
      if (toe.y < 60.025) {
        planted.push(toe);
        expect(at('footL').y).toBeGreaterThan(60.2);
        expect(hips.y).toBeLessThan(60 + f.hip);
      }
      if (planted.length) {
        knee = Math.max(knee, at('lowerLegL').z - hips.z);
        lift = Math.max(lift, toe.y - 60);
      }
    }
    expect(planted.length).toBeGreaterThan(5);
    expect(Math.max(...planted.map(p => p.distanceTo(planted[0])))).toBeLessThan(0.12);
    expect(knee).toBeGreaterThan(0.25);
    expect(lift).toBeGreaterThan(0.8);
    expect(at('toeL').distanceTo(new Vector3(0, 60 + EXECUTE_CHEST, target))).toBeLessThan(0.3);
  });

  it('tucks the legs and pitches forward between hits, then reaches the next target', () => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    const at = (name: string) => joint(name).getWorldPosition(new Vector3());
    const step = () => { f.step(keys(), DT); fey.update(f, DT); };
    const targets = [
      [0, 60, -5, 'kick1', 'toeR'], [2.6, 60, -5, 'punch1', 'middle1R'],
      [0, 60, -5, 'kick2', 'toeR'], [-2.6, 61, -5, 'punch3', 'middle1R'],
      [-2.6, 61, -7.6, 'punch2', 'middle1L'],
    ] as const;
    for (const [i, [x, y, z, clip, limb]] of targets.entries()) {
      expect(f.execute([x, y, z])).toBe(true);
      expect(AERIAL_ATTACKS[f.execution!.move].clip).toBe(clip);
      expect(f.execution!.plant).toBeUndefined();
      const duration = f.execution!.time;
      if (i > 0) {
        for (let t = 0; t < duration / 2; t += DT) step();
        const hips = at('hips');
        // A planted stance puts both ankles about 65 cm below the pelvis.
        expect(Math.max(at('footL').y, at('footR').y)).toBeGreaterThan(hips.y - 0.4);
        expect(Math.max(at('lowerLegL').y, at('lowerLegR').y)).toBeGreaterThan(hips.y - 0.23);
        if (i === 1) expect(at('head').x - hips.x).toBeGreaterThan(0.24);
      }
      for (let k = 0; k < 3 / DT && !f.strike; k++) step();
      expect(f.chainCount).toBe(i + 1);
      expect(at(limb).distanceTo(new Vector3(x, y + EXECUTE_CHEST, z))).toBeLessThan(0.3);
      for (let k = 0; k < 8; k++) step();
    }
  });

  it.each([1, -1])('turns into a close elbow and then a high crescent from side %s', sign => {
    const f = flying(town, [0, 68, -27], [0, -7, 35]);
    f.hip = fey.hipHeight;
    const step = () => { f.step(keys(), DT); fey.update(f, DT); };
    f.execute([0, 60, 0], Math.PI / 2);
    for (let k = 0; k < 240 && !f.strike; k++) step();
    const side = sign > 0 ? 'R' : 'L', opposite = sign > 0 ? 'L' : 'R';
    for (const [clip, angle, distance, limb] of [
      ['elbow', sign * Math.PI / 2, 1.9, 'lowerArm' + side],
      ['crescent', -sign * 0.93, 5, 'foot' + opposite],
    ] as const) {
      const aim = f.yaw + angle;
      const x = f.pos[0] + distance * Math.sin(aim), z = f.pos[2] + distance * Math.cos(aim);
      expect(f.execute([x, 60, z])).toBe(true);
      expect(AERIAL_ATTACKS[f.execution!.move].clip).toBe(clip);
      expect(!!f.execution!.plant).toBe(distance >= 4);
      const hips = joint('hips').quaternion, last = hips.clone();
      for (let k = 0; k < 120 && !f.strike; k++) {
        step();
        expect(hips.angleTo(last)).toBeLessThan(0.4);
        last.copy(hips);
      }
      expect(f.strike?.blow).toBe(clip === 'elbow' ? 'punch' : 'kick');
      const hit = joint(limb).getWorldPosition(new Vector3());
      expect(hit.distanceTo(new Vector3(x, 60 + EXECUTE_CHEST, z))).toBeLessThan(0.25);
    }
  });

  it.each(['R', 'L'])('plants, chambers and recovers the %s front kick without skating', side => {
    const { f, g, n } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const other = side === 'R' ? 'L' : 'R';
    const at = (name: string) => joint(name).getWorldPosition(new Vector3());
    const step = (melee = false) => { f.step(keys({ melee, forward: melee && f.attack?.index === 1 }), DT); fey.update(f, DT); };
    // A single completed strike changes which side opens the next combo.
    if (side === 'L') {
      step(true);
      for (let k = 0; k < 120 && f.attack; k++) step();
    }
    step(true);
    for (let k = 0; k < 120 && f.attack!.index < 2; k++) {
      if (f.attack!.index === 1) {
        f.opponents = g;
        n.pos = [0, 60, 3.15];
      }
      step(k % 24 === 0);
    }
    expect(ATTACKS[f.attack!.move].clip).toBe('kick1');
    expect(f.attack!.aim?.lead).toBe(other);
    const length = () => at('foot' + side).distanceTo(at('upperLeg' + side));
    let chamber = Infinity, plant: Vector3 | undefined;
    for (let k = 0; k < 120 && !f.strike; k++) {
      step();
      const knee = at('lowerLeg' + side);
      if (knee.y > at('hips').y) {
        chamber = Math.min(chamber, length());
        expect(knee.distanceTo(at('hand' + side))).toBeGreaterThan(0.12);
      }
      if (f.attack!.time > 0.19) {
        const toe = at('toe' + other);
        plant ??= toe;
        expect(toe.distanceTo(plant)).toBeLessThan(0.015);
      }
    }
    expect(f.strike?.target).toBe(n);
    expect(chamber).toBeLessThan(0.36);
    expect(length()).toBeGreaterThan(0.75);
    const boot = at('foot' + side);
    expect(boot.y).toBeGreaterThan(61.1);
    expect(n.pos[2] - boot.z).toBeLessThan(0.32);
    expect(at('toe' + side).y - boot.y).toBeGreaterThan(0.09);
    for (let k = 1; k <= 36; k++) {
      step();
      if (k === 16) expect(length()).toBeLessThan(0.4);
      expect(at('toe' + other).distanceTo(plant!)).toBeLessThan(0.02);
      expect(at('toe' + side).y).toBeGreaterThan(59.99);
    }
    expect(at('toe' + side).y).toBeCloseTo(60 + TOE_HEIGHT, 2);
    // Without a queued spin the planted foot steps back into idle.
    const landed = at('toe' + side);
    let lift = 0;
    for (let k = 0; k < 20; k++) {
      step();
      lift = Math.max(lift, at('toe' + other).y - 60);
      expect(at('toe' + side).distanceTo(landed)).toBeLessThan(0.04);
    }
    expect(lift - TOE_HEIGHT).toBeGreaterThan(0.06);
    expect(at('toe' + other).y).toBeCloseTo(60 + TOE_HEIGHT, 2);
  });

  it('loops both standing haymakers over the shoulder and follows through across the body', () => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const paths: { time: number; fist: Vector3 }[][] = [[], []];
    for (let i = 0; i < 120; i++) {
      f.step(keys({ melee: i === 0 || i === 24 }), DT);
      fey.update(f, DT);
      const { index, move, time } = f.attack!;
      const side = index === 0 ? 'R' : 'L';
      const fist = joint('middle1' + side).getWorldPosition(new Vector3());
      if (f.strike) {
        const shoulder = joint('upperArm' + side).getWorldPosition(new Vector3());
        const elbow = joint('lowerArm' + side).getWorldPosition(new Vector3());
        expect(Math.abs(fist.y - shoulder.y)).toBeLessThan(0.04);
        expect(Math.abs(fist.y - elbow.y)).toBeLessThan(0.03);
        expect(Math.abs(elbow.x - fist.x)).toBeGreaterThan(0.07);
        expect(fist.y).toBeCloseTo(f.strike.at[1], 1);
      }
      if (index === 0) fist.x *= -1; // Positive is outwards for either hand.
      paths[index].push({ time: time - ATTACKS[move].hits, fist });
    }
    for (const path of paths) {
      const at = (t: number) => path.find(p => p.time >= t)!.fist;
      const guard = at(-0.13), wide = at(-0.06), hit = at(0);
      expect(wide.x - guard.x).toBeGreaterThan(0.2);
      expect(at(-0.08).x).toBeGreaterThan(0.55);
      expect(wide.y - hit.y).toBeGreaterThan(0.12);
      expect(Math.abs(hit.x)).toBeLessThan(0.05);
      // Most of the reach arrives in the final 60 ms. Brace briefly before
      // the follow-through crosses the centreline and the elbow folds back.
      expect(hit.z - wide.z).toBeGreaterThan(0.45);
      expect(hit.z).toBeGreaterThan(0.95);
      expect(at(0.025).distanceTo(hit)).toBeLessThan(0.06);
      expect(at(0.08).x).toBeLessThan(-0.3);
      expect(at(0.08).y).toBeLessThan(hit.y - 0.1);
      expect(at(0.15).z).toBeLessThan(0.55);
    }
  });

  it('drives both advancing fists forward at shoulder height through contact', () => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.runSpeed = fey.pace.run;
    f.sprintSpeed = fey.pace.sprint;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const at = (name: string) => joint(name).getWorldPosition(new Vector3());
    const hits: string[] = [];
    for (let i = 0; i < 0.75 / DT; i++) {
      f.step(keys({ forward: true, melee: i === 0 || i === 36 }), DT);
      fey.update(f, DT);
      const a = f.attack!, side = a.index === 0 ? 'R' : 'L';
      const offset = a.time - ATTACKS[a.move].hits;
      if (offset < -0.07 || offset > 0.035) continue;
      const shoulder = at('upperArm' + side), fist = at('middle1' + side);
      expect(Math.abs(fist.y - shoulder.y)).toBeLessThan(0.04);
      if (!f.strike) continue;
      hits.push(side);
      expect(fist.z - shoulder.z).toBeGreaterThan(0.5);
      expect(Math.abs(fist.x - shoulder.x)).toBeLessThan(0.06);
      expect(Math.abs(fist.y - at('lowerArm' + side).y)).toBeLessThan(0.04);
      expect(Math.abs(fist.y - f.strike.at[1])).toBeLessThan(0.05);
    }
    expect(hits).toEqual(['R', 'L']);
  });

  it('alternates the actual striking limbs through two full ground combos, including the restart', () => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const at = (name: string) => joint(name).getWorldPosition(new Vector3());
    const moves: string[] = [];
    for (let combo = 0; combo < 2; combo++) {
      let airborne = 0, height = 0;
      for (let k = 0; k < 4 / DT; k++) {
        f.step(keys({ melee: k % 24 === 0 }), DT);
        fey.update(f, DT);
        if (!f.attack) break;
        if (ATTACKS[f.attack.move].clip === 'punch3' && f.attack.landed) {
          // Don't pull the pelvis down onto one ankle in mid-turn.
          const y = at('hips').y;
          if (height) expect(Math.abs(y - height)).toBeLessThan(0.045);
          height = y;
          if (Math.min(at('toeL').y, at('toeR').y) > 60.1) airborne += DT;
        }
        if (!f.strike) continue;
        const clip = ATTACKS[f.strike.move].clip;
        const side = moves.length % 2 ? 'L' : 'R', other = side === 'R' ? 'L' : 'R';
        const part = clip === 'elbow' ? 'lowerArm' : clip.startsWith('punch') ? 'middle1' : 'foot';
        const hit = at(part + side);
        // The planted elbow stays compact, with no travelling step under it.
        expect(hit.z, clip + side).toBeGreaterThan(clip === 'elbow' ? 0.55 : part === 'foot' ? 1 : 0.84);
        expect(hit.z - at(part + other).z, clip + side).toBeGreaterThan(0.15);
        if (clip === 'elbow') expect(hit.z - at('hand' + side).z).toBeGreaterThan(0.1);
        if (clip === 'crescent') expect(hit.y).toBeGreaterThan(61.2);
        if (clip === 'crescent') expect(at('foot' + other).y).toBeLessThan(60.13);
        if (clip === 'elbow') expect(at('toe' + other).y).toBeCloseTo(60 + TOE_HEIGHT, 2);
        moves.push(clip);
      }
      expect(airborne).toBeGreaterThan(0.1);
      expect(Math.min(at('toeL').y, at('toeR').y)).toBeCloseTo(60 + TOE_HEIGHT, 2);
    }
    expect(moves).toEqual([
      'punch1', 'punch2', 'kick1', 'kick2', 'elbow', 'crescent', 'punch3',
      'elbow', 'crescent', 'kick1', 'kick2', 'punch1', 'punch2', 'punch3',
    ]);
  });

  it('steps into every forward combo hit, alternating the boot that takes the weight', () => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    for (let i = 0; i < 60; i++) { f.step(keys(), DT); fey.update(f, DT); }
    let last = 0, hits = 0, lift = 0;
    for (let i = 0; i < 4 / DT && hits < ATTACKS.length; i++) {
      f.step(keys({ forward: true, melee: i % 24 === 0 }), DT);
      fey.update(f, DT);
      const a = f.attack!;
      if (a.index !== hits) continue;
      const toe = joint(hits % 2 ? 'toeR' : 'toeL').getWorldPosition(new Vector3());
      lift = Math.max(lift, toe.y - 60);
      if (!f.strike) continue;
      const clip = ATTACKS[a.move].clip;
      expect(f.pos[2] - last, clip).toBeGreaterThan(0.3);
      if (clip === 'elbow') expect(joint('lowerArmR').getWorldPosition(new Vector3()).z - f.pos[2]).toBeGreaterThan(0.7);
      expect(lift, clip).toBeGreaterThan(0.04);
      expect(toe.y, clip).toBeLessThan(60.07);
      hits++;
      last = f.pos[2];
      lift = 0;
    }
    expect(hits).toBe(ATTACKS.length);
  });

  it.each([
    ['tap', 30], ['tap', 120], ['hold', 60], ['lunge', 60],
  ] as const)('pushes off the back toe and catches the hit on the lead leg (%s at %i fps)', (mode, fps) => {
    const { f, g, n } = approach(20);
    f.hip = fey.hipHeight;
    f.runSpeed = fey.pace.run;
    f.sprintSpeed = fey.pace.sprint;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    if (mode === 'lunge') {
      f.opponents = g;
      n.pos = [0, 60, 2];
    }
    const at = (bone: string) => joint(bone).getWorldPosition(new Vector3());
    for (let i = 0; i < 60; i++) { f.step(keys(), DT); fey.update(f, DT); }
    const back = at('toeR'), height = at('hips').y;
    let plant: Vector3 | undefined, lift = 0;
    const ticks = Math.round(1 / (fps * DT));
    for (let i = 0; i < 0.4 / DT; i++) {
      f.step(keys({ forward: i === 0 || mode === 'hold', melee: i === 0 }), DT);
      if ((i + 1) % ticks) continue;
      fey.update(f, 1 / fps);
      const t = (i + 1) * DT, toe = at('toeL'), rear = at('toeR');
      lift = Math.max(lift, toe.y - 60);
      if (t <= (mode === 'lunge' ? 0.067 : 0.1)) expect(Math.abs(rear.z - back.z)).toBeLessThan(0.04);
      if (i + 1 === Math.round(0.1 / DT)) expect(height - at('hips').y).toBeGreaterThan(0.12);
      if (t >= 0.2 && t <= (mode === 'lunge' ? 0.25 : 0.3)) {
        plant ??= toe;
        expect(toe.y).toBeLessThan(60.055);
        expect(toe.distanceTo(plant)).toBeLessThan(0.04);
      }
      expect(Math.min(toe.y, rear.y)).toBeGreaterThanOrEqual(60 - 0.005);
    }
    expect(lift).toBeGreaterThan(0.12);
    expect(plant!.z - back.z).toBeGreaterThan(0.8);
  });

  it.each(['R', 'L'])('plants the opposite boot through a moving %s strike and steps past it in recovery', side => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const step = (melee = false, forward = false) => { f.step(keys({ melee, forward }), DT); fey.update(f, DT); };
    const at = (bone: string) => joint(bone).getWorldPosition(new Vector3());
    for (let i = 0; i < 60; i++) step();
    if (side === 'L') {
      step(true);
      for (let i = 0; i < 120 && f.attack; i++) step();
    }
    const lead = side === 'R' ? 'L' : 'R';
    let plant: Vector3 | undefined, passed = false, hit = false;
    for (let i = 0; i < 120; i++) {
      step(i === 0, true);
      if (!f.attack) break;
      const front = at('foot' + lead), back = at('foot' + side);
      const move = ATTACKS[f.attack.move];
      if (Math.abs(f.attack.time - move.hits) < 0.05) {
        plant ??= front;
        expect(front.y).toBeLessThan(60.11);
        expect(front.distanceTo(plant)).toBeLessThan(0.06);
      }
      if (f.strike) {
        hit = true;
        expect(move.clip).toBe(side === 'R' ? 'punch1' : 'elbow');
        expect(f.pos[2]).toBeGreaterThan(0.55);
        expect(back.y - front.y).toBeGreaterThan(0.18);
        expect(back.z).toBeLessThan(front.z - 0.2);
      }
      if (hit && back.z > front.z + 0.35 && back.y < 60.11 && front.y > 60.2) passed = true;
    }
    expect(passed).toBe(true);
  });

  it.each([false, true])('carries a running step into the queued attack (jump = %s)', jump => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const feet = () => ['footL', 'footR'].map(bone => joint(bone).getWorldPosition(new Vector3()));
    for (let i = -48; i < 90; i++) {
      const before = feet();
      f.step(keys({ forward: true, melee: i === 0 || i === 22, jump: jump && i === 22 }), DT);
      fey.update(f, DT);
      if (!f.jumpKick && f.attack?.index !== 1) continue;
      feet().forEach((foot, k) => expect(foot.distanceTo(before[k])).toBeLessThan(0.12));
      return;
    }
    throw new Error('Queued attack did not start');
  });

  it.each([
    ['punch1', 3.2, 'L'], ['punch1', 5.5, 'L'], ['elbow', 3.5, 'R'],
  ] as const)('drives into a %s from %s m and holds a split stance through contact', (clip, distance, lead) => {
    const { f, g, n } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    if (clip === 'elbow') {
      f.step(keys({ melee: true }), DT);
      run(f, 1, keys(), f => !f.attack);
    }
    f.opponents = g;
    n.pos = [0, 60, distance];
    const at = (name: string) => joint(name).getWorldPosition(new Vector3());
    let lift = 0, lean = 0, width = 0, planted: Vector3 | undefined;
    for (let i = 0; i < 120 && !f.strike; i++) {
      f.step(keys({ melee: i === 0, forward: i === 0 }), DT);
      fey.update(f, DT);
      const foot = at('foot' + lead);
      lift = Math.max(lift, foot.y - 60);
      lean = Math.max(lean, at('head').z - at('hips').z);
      width = Math.max(width, -at('middle1R').x);
      if (f.attack!.time > ATTACKS[f.attack!.move].hits - 0.04) {
        planted ??= foot;
        expect(foot.distanceTo(planted)).toBeLessThan(0.06);
      }
    }
    expect(f.strike?.target).toBe(n);
    expect(ATTACKS[f.strike!.move].clip).toBe(clip);
    expect(lift).toBeGreaterThan(0.4);
    expect(lean).toBeGreaterThan(0.26);
    expect(planted!.y - 60).toBeCloseTo(0.07, 2);
    const contact = clip === 'elbow' ? at('lowerArmL') : at('handR');
    expect(contact.z).toBeGreaterThan(n.pos[2] - 0.3);
    if (clip === 'punch1') {
      expect(width).toBeGreaterThan(0.46);
      expect(Math.abs(at('middle1R').x)).toBeLessThan(0.05);
      expect(Math.abs(at('middle1R').y - at('upperArmR').y)).toBeLessThan(0.04);
      expect(at('middle1R').y).toBeCloseTo(f.strike!.at[1], 1);
    }
    const rear = lead === 'L' ? 'R' : 'L';
    for (let i = 0; i < 5; i++) {
      expect(at('foot' + lead).distanceTo(planted!)).toBeLessThan(0.025);
      expect(at('foot' + lead).z - at('foot' + rear).z).toBeGreaterThan(0.72);
      expect(at('toe' + rear).y).toBeLessThan(60.035);
      expect(at('hips').y).toBeLessThan(60.72);
      expect(at('head').z - at('hips').z).toBeGreaterThan(0.19);
      f.step(keys(), DT);
      fey.update(f, DT);
    }
  });

  it('releases the advancing stride in time to kick with the free leg after a turn', () => {
    const { f, g, n } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    f.opponents = g;
    n.pos = [0, 60, 1.1];
    for (let i = 0; i < 240; i++) {
      f.step(keys({ melee: i % 24 === 0, forward: i % 24 === 0 }), DT);
      fey.update(f, DT);
      if (f.strike?.move === 1) n.pos = [2.4, 60, 1.8];
      if (f.strike?.move === 2) break;
    }
    expect(f.strike?.target).toBe(n);
    expect(f.attack?.aim?.travel).toBeGreaterThan(1);
    const support = joint('footL').getWorldPosition(new Vector3());
    const foot = joint('footR').getWorldPosition(new Vector3());
    expect(joint('toeL').getWorldPosition(new Vector3()).y - 60).toBeCloseTo(TOE_HEIGHT, 2);
    expect(foot.y - support.y).toBeGreaterThan(0.75);
    expect(Math.hypot(foot.x - n.pos[0], foot.z - n.pos[2])).toBeLessThan(0.3);
  });

  it('keeps the outgoing hand moving through a buffered follow-up, then releases the last pose smoothly', () => {
    const { f } = approach(20);
    f.hip = fey.hipHeight;
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    const hand = () => joint('handR').getWorldPosition(new Vector3());
    let previous = hand(), before = new Vector3(), links = 0;
    for (let k = 0; k < 4 / DT; k++) {
      f.step(keys({ melee: k % 24 === 0 }), DT);
      fey.update(f, DT);
      const now = hand(), delta = now.clone().sub(previous);
      if (f.attack?.time === 0) {
        if (!links) {
          expect(delta.length()).toBeGreaterThan(0.005);
          expect(delta.distanceTo(before)).toBeLessThan(0.01);
        }
        links++;
      }
      if (!f.attack) {
        expect(delta.length()).toBeLessThan(0.02);
        break;
      }
      previous = now; before = delta;
    }
    expect(links).toBe(ATTACKS.length - 1);
  });

  it('carries the uppercut spin into a turning punch without reversing or flipping the hips', () => {
    const f = flying(town, [0, 56, -33], [0, 5, 30]);
    f.execute([0, 60, -13]);
    run(f, 3, keys(), f => !!f.strike);
    expect(AERIAL_ATTACKS[f.strike!.move].clip).toBe('punch3');
    fey.update(f, DT);
    const hips = joint('hips').quaternion, prior = hips.clone();
    expect(f.execute([5, 60, -13])).toBe(true);
    for (let k = 0; k < 120 && !f.strike; k++) {
      f.step(keys(), DT);
      fey.update(f, DT);
      expect(hips.angleTo(prior)).toBeLessThan(0.4);
      prior.copy(hips);
    }
    expect(AERIAL_ATTACKS[f.strike!.move].clip).toBe('punch1');
    const hand = joint('middle1R').getWorldPosition(new Vector3());
    expect(hand.distanceTo(new Vector3(5, 60 + EXECUTE_CHEST, -13))).toBeLessThan(0.3);
  });
});
