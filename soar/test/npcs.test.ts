import { describe, expect, it } from 'vitest';
import { AIM_TIME, BOLT_SPEED, BURST, DOWN, GIRTH, GUNNER_HP, GUNNER_RANGE, Gunners, RUN, WALK, blocked, type Target } from '../src/npcs';
import type { Block, Vec3, World } from '../src/world';
import { ATTACKS, DODGE_AGAIN, DODGE_TIME, Flyer, HEAL_AFTER, HEAL_TIME, HIT_COST, REACH } from '../src/flight';

/** How many bolts it takes to knock her down. */
const SHOTS = Math.ceil(1 / HIT_COST - 1e-6);
import { DT, empty, flying, keys, run, world } from './helpers';

/** One building with a flat roof, in an empty world. */
const roof: Block = { kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] };
const town: World = { ...empty, blocks: [roof], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
const steps = (g: Gunners, t: Target, seconds: number, move = true) => {
  let hit: Vec3 | null = null;
  for (let k = 0; k < Math.round(seconds / DT); k++) {
    hit = g.step(t, DT) ?? hit;
    if (move) t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1] + t.vel[1] * DT, t.pos[2] + t.vel[2] * DT];
  }
  return hit;
};
const still = (pos: Vec3, mode = 'flying'): Target => ({ pos, vel: [0, 0, 0], mode });

describe('the gunners', () => {
  it('there are plenty, each on top of a building that is not a platform, away from where she starts', () => {
    const g = new Gunners(world);
    expect(g.gunners.length).toBeGreaterThan(80);
    for (const n of g.gunners) {
      expect(n.block.kind).not.toBe('platform');
      expect(n.pos[1]).toBe(n.block.max[1]);
      expect(Math.hypot(n.pos[0] - world.spawn.pos[0], n.pos[2] - world.spawn.pos[2])).toBeGreaterThan(300);
    }
  });

  it('cannot fly, or leave their roofs: patrolling, or chasing a shot at her all round the building, each stays on top of its own', () => {
    const g = new Gunners(world);
    const n = g.gunners[0], c = n.pos, t: Target = { pos: [c[0] + 150, c[1] + 40, c[2]], vel: [0, 0, 0], mode: 'flying' };
    let moved = 0;
    for (let k = 0; k < 120 * 40; k++) {
      // (Round and round it, in sight.)
      const a = k * DT * 0.5;
      // (And up over its roof and down beside its walls: in sight, then hidden, so it has to run for a look.)
      t.pos = [c[0] + Math.cos(a) * 60, c[1] - 30 + 70 * Math.sin(a * 0.7), c[2] + Math.sin(a) * 60]; t.vel = [-Math.sin(a) * 30, 0, Math.cos(a) * 30];
      if (t.pos[1] < 2) t.pos[1] = 2;
      const was = [...n.pos];
      g.step(t, DT);
      moved += Math.hypot(n.pos[0] - was[0], n.pos[2] - was[2]);
      for (const x of g.awake) {
        expect(x.pos[1]).toBe(x.block.max[1]);
        expect(x.pos[0]).toBeGreaterThanOrEqual(x.block.min[0]); expect(x.pos[0]).toBeLessThanOrEqual(x.block.max[0]);
        expect(x.pos[2]).toBeGreaterThanOrEqual(x.block.min[2]); expect(x.pos[2]).toBeLessThanOrEqual(x.block.max[2]);
      }
    }
    expect(moved).toBeGreaterThan(5);
  });

  it('walk on patrol when there is nothing to shoot at', () => {
    const g = new Gunners(town), n = g.gunners[0], was = [...n.pos];
    let fastest = 0, walked = 0;
    for (let k = 0; k < 120 * 30; k++) {
      const p = [...n.pos];
      g.step(still([GUNNER_RANGE + 80, 200, 0]), DT);   // (out of range, near enough to be awake)
      const v = Math.hypot(n.pos[0] - p[0], n.pos[2] - p[2]) / DT;
      fastest = Math.max(fastest, v); walked += v * DT;
    }
    expect(walked).toBeGreaterThan(8);
    expect(fastest).toBeCloseTo(WALK, 1);
    expect(g.fired).toBe(0);
    void was;
  });

  it('run to the edge of the roof nearest her when she is hidden from where they stand, then stand and fire', () => {
    const g = new Gunners(town), n = g.gunners[0];
    // (Low, beside the building: under the roof's edge from its middle.)
    const t = still([60, 20, 0]);
    expect(blocked(town, g.muzzle(n), t.pos)).toBe(true);
    let fastest = 0, firedMoving = false;
    for (let k = 0; k < 120 * 8; k++) {
      const p = [...n.pos], f = g.fired;
      g.step(t, DT);
      const v = Math.hypot(n.pos[0] - p[0], n.pos[2] - p[2]) / DT;
      fastest = Math.max(fastest, v);
      if (g.fired > f && v > 0.01) firedMoving = true;
    }
    expect(fastest).toBeCloseTo(RUN, 1);
    expect(n.pos[0]).toBeGreaterThan(roof.max[0] - 2);   // (at the east edge, toward her)
    expect(g.fired).toBeGreaterThan(0);
    expect(firedMoving).toBe(false);
  });

  it('take aim first, then fire a burst', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.pos = [13.8, 60, 0]; n.cool = 0;
    const t = still([200, 90, 0]);
    steps(g, t, AIM_TIME * 0.8, false);
    expect(g.fired).toBe(0);
    expect(n.aim).toBeGreaterThan(0.5);
    steps(g, t, AIM_TIME * 0.4 + 1, false);
    expect(g.fired).toBe(BURST);
    // (And goes on: burst after burst while she's there.)
    steps(g, t, 6, false);
    expect(g.fired).toBeGreaterThanOrEqual(BURST * 3);
  });

  it('hit her if she holds her course', () => {
    const g = new Gunners(town);
    const hit = steps(g, { pos: [120, 110, -160], vel: [0, 0, 45], mode: 'flying' }, 8);
    expect(hit).not.toBeNull();
    expect(Math.hypot(...hit!)).toBeCloseTo(BOLT_SPEED, 3);
  });

  it('mostly miss her if she keeps turning', () => {
    const g = new Gunners(town);
    const t: Target = { pos: [180, 140, 0], vel: [0, 0, 50], mode: 'flying' };
    let hits = 0;
    for (let k = 0; k < 120 * 30; k++) {
      if (g.step(t, DT)) hits++;
      // (Weaving: a hard turn one way then the other, and up and down, every second or so.)
      const a = k * DT, turn = 1.3 * Math.sign(Math.sin(a * 2.6)), c = Math.cos(turn * DT), s = Math.sin(turn * DT);
      t.vel = [t.vel[0] * c - t.vel[2] * s, 22 * Math.sin(a * 3.1), t.vel[0] * s + t.vel[2] * c];
      t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1] + t.vel[1] * DT, t.pos[2] + t.vel[2] * DT];
      // (Kept within reach of it.)
      const d = Math.hypot(t.pos[0], t.pos[2]);
      if (d > GUNNER_RANGE * 0.8) { const k2 = (GUNNER_RANGE * 0.8) / d; t.pos = [t.pos[0] * k2, t.pos[1], t.pos[2] * k2]; }
    }
    expect(g.fired).toBeGreaterThan(BURST * 6);
    expect(hits / g.fired).toBeLessThan(0.05);
  });

  it('shoot at her on her feet too, but not while she is down', () => {
    const onFoot = new Gunners(town);
    const hit = steps(onFoot, still([120, 1, 0], 'ground'), 6, false);
    expect(onFoot.fired).toBeGreaterThan(0);
    expect(hit).not.toBeNull();
    const down = new Gunners(town);
    steps(down, still([120, 1, 0], 'crashed'), 6, false);
    expect(down.fired).toBe(0);
  });

  it('do not shoot what they cannot see, or out of range', () => {
    const walled: World = { ...town, blocks: [...town.blocks, { kind: 'rock', min: [40, 0, -200], max: [50, 400, 200] }] };
    const g = new Gunners(walled, 1);
    steps(g, still([120, 100, 0]), 6, false);
    expect(g.fired).toBe(0);
    const far = new Gunners(town);
    steps(far, still([GUNNER_RANGE + 60, 100, 0]), 6, false);
    expect(far.fired).toBe(0);
  });

  it('a bolt stops at a building', () => {
    const walled: World = { ...town, blocks: [...town.blocks, { kind: 'rock', min: [140, 0, -80], max: [150, 400, 80] }] };
    const g = new Gunners(walled, 1);
    g.bolts.push({ pos: [20, 100, 0], vel: [BOLT_SPEED, 0, 0], life: 2 });
    const hit = steps(g, still([200, 100, 0], 'crashed'), 1.5, false);
    expect(hit).toBeNull();
    expect(g.bolts.length).toBe(0);
  });

  it('she can take a few: the bolt that takes the last of her health is the one that knocks her down', () => {
    const f = flying(empty, [0, 3000, 0], [0, -10, 50]);
    run(f, 1);
    expect(f.health).toBe(1);
    expect(f.shot([BOLT_SPEED, 0, 0])).toBe(false);
    expect(f.mode).toBe('flying');
    expect(f.health).toBeCloseTo(1 - HIT_COST, 6);
    for (let k = 2; k < SHOTS; k++) expect(f.shot([BOLT_SPEED, 0, 0])).toBe(false);
    expect(f.shot([BOLT_SPEED, 0, 0])).toBe(true);
    expect(f.mode).toBe('crashed');
    expect(f.message).toBe('Shot down');
    // (Down, she isn't hit again.)
    const was = [...f.vel];
    expect(f.shot([0, 0, BOLT_SPEED])).toBe(false);
    expect(f.vel).toEqual(was);
    const g = flying(empty, [0, 3000, 0], [0, 0, 0]);
    (g as unknown as { mode: string }).mode = 'ground';
    for (let k = 0; k < SHOTS; k++) g.shot([BOLT_SPEED, 0, 0]);
    expect(g.mode).toBe('crashed');
    expect(g.message).toBe('Shot');
  });

  it('her health comes back when she is left alone a moment', () => {
    const f = flying(empty, [0, 5000, 0], [0, -10, 50]);
    f.shot([BOLT_SPEED, 0, 0]); f.shot([BOLT_SPEED, 0, 0]);
    const low = f.health;
    run(f, HEAL_AFTER * 0.8);
    expect(f.health).toBe(low);
    run(f, HEAL_AFTER * 0.2 + HEAL_TIME * 0.5);
    expect(f.health).toBeGreaterThan(low + 0.3);
    run(f, HEAL_TIME);
    expect(f.health).toBe(1);
    expect(f.mode).toBe('flying');
    // (And each hit starts the wait again.)
    f.shot([BOLT_SPEED, 0, 0]);
    run(f, HEAL_AFTER * 0.5);
    f.shot([BOLT_SPEED, 0, 0]);
    run(f, HEAL_AFTER * 0.8);
    expect(f.health).toBeCloseTo(1 - 2 * HIT_COST, 6);
  });

  it('and is whole again once she has come round from being knocked down', () => {
    const f = flying(empty, [0, 5000, 0], [0, -10, 50]);
    for (let k = 0; k < SHOTS; k++) f.shot([BOLT_SPEED, 0, 0]);
    expect(f.health).toBe(0);
    // (No body to tumble in a test: she's put back on her feet at the checkpoint.)
    run(f, 3);
    expect(f.mode).not.toBe('crashed');
    expect(f.health).toBe(1);
  });
});

describe('they are solid', () => {
  it('something inside one is pushed out of it, the short way', () => {
    const g = new Gunners(town), n = g.gunners[0];
    const hit = g.touching([n.pos[0] + 0.3, n.pos[1] + 0.9, n.pos[2]], 0.35, n.pos[1], 1.7)!;
    expect(hit.gunner).toBe(n);
    expect(hit.push[0]).toBeCloseTo(0.35 + GIRTH - 0.3, 5);
    expect(hit.push[1]).toBeCloseTo(0, 5);
    expect(g.touching([n.pos[0] + 2, n.pos[1] + 0.9, n.pos[2]], 0.35, n.pos[1], 1.7)).toBeNull();
    // (Over its head, or under its roof: not touching.)
    expect(g.touching([n.pos[0], n.pos[1] + 6, n.pos[2]], 0.35, n.pos[1] + 5, 1.7)).toBeNull();
    expect(g.touching([n.pos[0], n.pos[1] - 10, n.pos[2]], 0.35, n.pos[1] - 11, 1.7)).toBeNull();
  });

  it('from far off they are worse shots: the bolts scatter wider about her', () => {
    // (How far off the line to her, in radians, the bolts of a few bursts leave: near, and far.)
    const scatter = (far: number) => {
      const g = new Gunners(town), n = g.gunners[0], t = still([n.pos[0], n.pos[1] + 40, n.pos[2] + far]);
      let sum = 0, count = 0, seen = new Set<object>();
      for (let k = 0; k < 120 * 12; k++) {
        g.step(t, DT);
        for (const b of g.bolts) if (!seen.has(b)) {
          seen.add(b);
          const m = g.muzzle(n), to = [t.pos[0] - m[0], t.pos[1] - m[1], t.pos[2] - m[2]], l = Math.hypot(...to), v = Math.hypot(...b.vel);
          sum += Math.acos(Math.min(1, (to[0] * b.vel[0] + to[1] * b.vel[1] + to[2] * b.vel[2]) / (l * v))); count++;
        }
      }
      expect(count).toBeGreaterThan(8);
      return sum / count;
    };
    expect(scatter(250)).toBeGreaterThan(scatter(40) * 2);
  });

  it('flying into one knocks her down', () => {
    const f = flying(empty, [0, 3000, 0], [0, -10, 50]);
    f.knock('Flew into a gunner');
    expect(f.mode).toBe('crashed');
    expect(f.message).toBe('Flew into a gunner');
  });
});

describe('built to scale', () => {
  it('sight lines through the grid agree with trying every block', () => {
    const every = (a: Vec3, b: Vec3) => {
      if (a[1] < 0 || b[1] < 0) return true;
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      return world.blocks.some((k) => {
        let t0 = 0, t1 = 1;
        for (let c = 0; c < 3 && t0 <= t1; c++) {
          if (Math.abs(d[c]) < 1e-9) { if (a[c] < k.min[c] || a[c] > k.max[c]) t0 = 2; continue; }
          const u = (k.min[c] - a[c]) / d[c], v = (k.max[c] - a[c]) / d[c];
          t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
        }
        return t0 <= t1;
      });
    };
    let s = 5; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    let yes = 0;
    for (let i = 0; i < 3000; i++) {
      const a: Vec3 = [(rnd() - 0.5) * 6000, rnd() * 600, (rnd() - 0.5) * 6000];
      const b: Vec3 = [a[0] + (rnd() - 0.5) * 900, rnd() * 600, a[2] + (rnd() - 0.5) * 900];
      const want = every(a, b);
      expect(blocked(world, a, b)).toBe(want);
      if (want) yes++;
    }
    expect(yes).toBeGreaterThan(50);
  });

  it('with thousands of them over a huge city, a step only thinks about the few near her', () => {
    // (A city 30 km across: 10,000 buildings, a gunner on each.)
    const blocks: Block[] = [];
    for (let i = 0; i < 100; i++) for (let j = 0; j < 100; j++) blocks.push({ kind: 'rock', min: [i * 300 - 15000, 0, j * 300 - 15000], max: [i * 300 - 15000 + 20, 80, j * 300 - 15000 + 20] });
    const city: World = { ...empty, blocks, spawn: { pos: [1e6, 0, 1e6], yaw: 0 } };
    const g = new Gunners(city, 20000, 7, 10);
    expect(g.gunners.length).toBe(10000);
    const t: Target = { pos: [100, 150, 100], vel: [40, 0, 0], mode: 'flying' };
    g.step(t, DT);
    expect(g.awake.length).toBeLessThan(40);
    const t0 = performance.now();
    steps(g, t, 5);
    const each = (performance.now() - t0) / (5 / DT);
    // (A step, bolts and all, in well under a tenth of a millisecond... allowing for a slow machine.)
    expect(each).toBeLessThan(0.5);
    expect(g.fired).toBeGreaterThan(0);
  });
});

describe('her melee', () => {
  const standing = () => {
    const f = new Flyer(town);
    f.pos = [0, 60 + f.hip, 0]; f.prevPos = [...f.pos]; f.vel = [0, 0, 0]; f.yaw = 0;
    (f as unknown as { mode: string }).mode = 'ground';
    return f;
  };
  it('a press is a strike that lands once, part-way through, in front of her', () => {
    const f = standing();
    f.step(keys({ melee: true }), DT);
    expect(f.attack?.move).toBe(0);
    let landed = 0, when = 0, t = DT;
    for (; f.attack; t += DT) { f.step(keys(), DT); if (f.strike) { landed++; when = t; expect(f.strike.dir[2]).toBeCloseTo(1, 5); } }
    expect(landed).toBe(1);
    expect(when).toBeCloseTo(ATTACKS[0].hits, 1);
    expect(t).toBeCloseTo(ATTACKS[0].time, 1);
  });

  it('pressed again and again, the strikes run into one another: the whole combo, each landing', () => {
    const f = standing();
    const moves: number[] = [];
    let landed = 0;
    for (let k = 0; k < 120 * 6; k++) {
      // (Mashing: a press every fifth of a second.)
      f.step(keys({ melee: k % 24 === 0 }), DT);
      if (f.attack && moves[moves.length - 1] !== f.attack.move) moves.push(f.attack.move);
      if (f.strike) landed++;
      if (moves.length >= ATTACKS.length && !f.attack) break;
    }
    expect(moves).toEqual(ATTACKS.map((_, i) => i));
    expect(landed).toBe(ATTACKS.length);
  });

  it('a dodge is a quick dart the way the keys point, facing as she was, with no bolt finding her through it; and not again at once', () => {
    const f = standing();
    // (Facing +z, the camera along +z: D is to her right, -x.)
    f.step(keys({ dodge: true, right: true }), DT);
    expect(f.dodging).not.toBeNull();
    expect(f.shot([BOLT_SPEED, 0, 0])).toBe(false);
    expect(f.health).toBe(1);
    const from = [...f.pos];
    let t = 0;
    for (; f.dodging; t += DT) f.step(keys({ dodge: true }), DT);
    expect(t).toBeCloseTo(DODGE_TIME, 1);
    expect(from[0] - f.pos[0]).toBeGreaterThan(2);
    expect(from[0] - f.pos[0]).toBeLessThan(3.5);
    expect(Math.abs(f.pos[2] - from[2])).toBeLessThan(0.2);
    expect(f.yaw).toBeCloseTo(0, 5);
    // (Straight after, a press does nothing yet; a moment later it does.)
    f.step(keys({ dodge: true }), DT);
    expect(f.dodging).toBeNull();
    for (let k = 0; k < 120 * DODGE_AGAIN + 2; k++) f.step(keys(), DT);
    f.step(keys({ dodge: true }), DT);
    expect(f.dodging).not.toBeNull();
  });

  it('with no key held she darts back from the way she faces', () => {
    const f = standing(), from = [...f.pos];
    f.step(keys({ dodge: true }), DT);
    for (; f.dodging;) f.step(keys(), DT);
    expect(from[2] - f.pos[2]).toBeGreaterThan(2);
  });

  it('a dodge breaks off a strike', () => {
    const f = standing();
    f.step(keys({ melee: true }), DT);
    f.step(keys({ dodge: true }), DT);
    f.step(keys(), DT);
    expect(f.attack).toBeNull();
    expect(f.dodging).not.toBeNull();
  });

  it('three blows put a gunner down; down, it neither shoots nor stands in the way; and it gets up again whole', () => {
    const g = new Gunners(town), n = g.gunners[0];
    const at: Vec3 = [n.pos[0], n.pos[1] + 1, n.pos[2] - 1.2], toward: Vec3 = [0, 0, 1];
    // (Not from behind her, or out of reach.)
    expect(g.hit(at, [0, 0, -1], REACH)).toBeNull();
    expect(g.hit([at[0], at[1], at[2] - 3], toward, REACH)).toBeNull();
    expect(g.hit(at, toward, REACH)).toBe(n);
    expect(n.hp).toBe(GUNNER_HP - 1);
    expect(n.reel).toBeGreaterThan(0);
    g.hit(at, toward, REACH); g.hit(at, toward, REACH);
    expect(n.down).toBeGreaterThan(0);
    expect(g.touching([n.pos[0], n.pos[1] + 0.9, n.pos[2]], 0.35, n.pos[1], 1.7)).toBeNull();
    expect(g.hit(at, toward, REACH)).toBeNull();
    steps(g, still([120, 100, 0]), 6, false);
    expect(g.fired).toBe(0);
    steps(g, still([120, 100, 0]), DOWN, false);
    expect(n.down).toBe(0);
    expect(n.hp).toBe(GUNNER_HP);
    expect(g.fired).toBeGreaterThan(0);
  });

  it('a blow staggers it out of its aim', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.pos = [13.8, 60, 0];
    steps(g, still([200, 90, 0]), 0.6, false);
    expect(n.aim).toBeGreaterThan(0.3);
    g.hit([n.pos[0], n.pos[1] + 1, n.pos[2] - 1], [0, 0, 1], REACH);
    g.step(still([200, 90, 0]), DT);
    expect(n.aim).toBe(0);
    expect(g.fired).toBe(0);
  });
});
