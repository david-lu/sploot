import { describe, expect, it } from 'vitest';
import {
  BEAM_FADE, BLADE, CREW, FIREARMS, Gunners, HEAVIES, JAB, ROCKET_EVERY, ROSTERS, SHELL_BLAST, SHELL_RANGE, reach,
  type Gunner, type Kind, type Target,
} from '../src/npcs';
import type { Block, World } from '../src/world';
import { DT, empty } from './helpers';

const roof: Block = { kind: 'rock', min: [-35, 0, -35], max: [35, 60, 35] };
const town: World = { ...empty, blocks: [roof], spawn: { pos: [5000, 0, 5000], yaw: 0 } };

/** One soldier of a kind on the roof, awake to her, and the rest of its crew out of it. */
function lone(kind: Kind, at: [number, number] = [0, 0]) {
  const g = new Gunners(town), n = g.gunners[0];
  for (const o of g.gunners.slice(1)) g.kill(o, [0, 0, 0]);
  n.kind = kind; n.pos = [at[0], 60, at[1]]; n.detection = 1; n.look = 0; n.cool = 0;
  return { g, n };
}
const hover = (x: number, y = 62): Target => ({ pos: [x, y, 0], vel: [0, 0, 0], mode: 'flying' });
const afoot = (x: number, z = 0): Target => ({ pos: [x, 60.9, z], vel: [0, 0, 0], mode: 'ground' });

describe('who carries what', () => {
  it('fills full crews from the rosters in turn and leaves small ones as rifles', () => {
    const blocks: Block[] = [];
    for (let i = 0; i < 8; i++) blocks.push({ kind: 'rock', min: [i * 200, 0, 0], max: [i * 200 + 70, 60, 70] });
    for (let i = 0; i < 4; i++) blocks.push({ kind: 'rock', min: [i * 200, 0, 400], max: [i * 200 + 30, 60, 430] });
    const g = new Gunners({ ...empty, blocks, spawn: { pos: [9000, 0, 9000], yaw: 0 } });
    const crews = [...g.rooftops.values()], full = crews.filter(c => c.length === CREW), small = crews.filter(c => c.length < 3);
    // (An outpost's plan can leave a broad roof a soldier short.)
    expect(full.length).toBeGreaterThanOrEqual(4);
    expect(small.length).toBeGreaterThanOrEqual(4);
    const seen = new Set<Kind>();
    for (const crew of crews) {
      for (const n of crew) seen.add(n.kind);
      // Whoever has the jetpack has a rifle to use from the air.
      for (const n of crew) if (n.jetpack) expect(n.kind).toBe('rifle');
      expect(crew.filter(n => n.jetpack).length).toBeLessThanOrEqual(1);
    }
    for (const crew of small) for (const n of crew) expect(['rifle', ...HEAVIES]).toContain(n.kind);
    expect([...seen].sort()).toEqual(['blade', 'grenadier', 'marksman', 'rifle', 'rocket', 'shotgun']);
    // The first roster is the plain one: three rifles, and the fourth soldier's heavy weapon.
    expect(new Gunners(town).gunners.map(n => n.kind)).toEqual([...ROSTERS[0], HEAVIES[0]]);
    const heavy = g.gunners.filter(n => HEAVIES.includes(n.kind));
    expect(heavy).toHaveLength(Math.floor(g.gunners.length / ROCKET_EVERY));
  });
});

describe('the shotgun', () => {
  const f = FIREARMS.shotgun!;
  it('throws a pattern at once that is spent well inside rifle range', () => {
    const { g, n } = lone('shotgun'), t = hover(25);
    let shots = 0, longest = 0;
    for (let k = 0; k < 6 * 120; k++) {
      const before = g.bolts.length;
      g.step(t, DT);
      if (g.shots.length) { shots++; expect(g.bolts.length - before).toBeGreaterThanOrEqual(f.pellets - 1); }
      for (const b of g.bolts) longest = Math.max(longest, Math.hypot(b.pos[0] - n.pos[0], b.pos[1] - n.pos[1], b.pos[2] - n.pos[2]));
    }
    expect(shots).toBeGreaterThanOrEqual(2);
    expect(shots).toBeLessThanOrEqual(3);
    expect(g.fired).toBe(shots * f.pellets);
    expect(longest).toBeLessThan(reach(f) + 3);
    expect(reach(f)).toBeLessThan(50);
  });

  it('costs most up close, where the whole pattern lands, and little once it has opened out', () => {
    const cost = (far: number) => {
      let total = 0, shots = 0;
      for (let seed = 0; seed < 8; seed++) {
        const g = new Gunners(town, 150, 31 + seed), n = g.gunners[0], t = hover(far, 61.5);
        for (const o of g.gunners.slice(1)) g.kill(o, [0, 0, 0]);
        n.kind = 'shotgun'; n.pos = [0, 60, 0]; n.detection = 1; n.look = 0; n.cool = 0;
        for (let k = 0; k < 5 * 120; k++) {
          const hit = g.step(t, DT);
          if (g.shots.length) shots++;
          if (hit) { total += g.struckCost!; expect(g.struckCost!).toBeLessThanOrEqual(f.pellets * f.cost! + 1e-9); }
        }
      }
      return total / shots;
    };
    const close = cost(8), mid = cost(26), far = cost(42);
    // More than a rifle bolt's 0.17 a shot from close by, on average, misses and all.
    expect(close).toBeGreaterThan(0.17);
    expect(mid).toBeLessThan(close * 0.6);
    expect(far).toBeLessThan(mid);
    expect(far).toBeLessThan(0.05);
  });

  it('holds its fire at a flyer out of reach, and runs in on one on foot', () => {
    const far = lone('shotgun'), high = hover(20, 60 + reach(f) + 25);
    for (let k = 0; k < 5 * 120; k++) far.g.step(high, DT);
    expect(far.n.sees && far.n.hostile).toBe(true);
    expect(far.g.fired).toBe(0);

    const { g, n } = lone('shotgun', [-30, 0]), t = afoot(30);
    const minds = new Set<string>();
    let firedFrom = Infinity;
    for (let k = 0; k < 14 * 120; k++) {
      g.step(t, DT);
      minds.add(n.mind);
      if (g.shots.length && firedFrom === Infinity) firedFrom = t.pos[0] - n.pos[0];
    }
    expect(minds.has('charge')).toBe(true);
    expect(firedFrom).toBeLessThan(reach(f));
    // It stops to shoot once she's well inside its reach, without coming to arm's length.
    expect(firedFrom).toBeLessThan(0.45 * reach(f));
    expect(t.pos[0] - n.pos[0]).toBeGreaterThan(10);
  });
});

describe('the marksman', () => {
  const f = FIREARMS.marksman!;
  it('charges for a long time, from nothing each time, for one fast, heavy bolt', () => {
    const { g, n } = lone('marksman'), t = hover(120, 70);
    const fired: number[] = [], charge: number[] = [];
    let cost: number | undefined, hits = 0;
    for (let k = 0; k < 30 * 120; k++) {
      const hit = g.step(t, DT);
      charge.push(n.aim);
      if (g.shots.length) { fired.push(k * DT); expect(g.bolts.length).toBe(1); expect(n.aim).toBe(0); }
      if (hit) { hits++; cost = g.struckCost; }
    }
    // (The charge builds the whole time, which is what its laser shows.)
    expect(f.aim).toBeGreaterThanOrEqual(5);
    expect(fired[0]).toBeGreaterThan(f.aim - 0.1);
    expect(fired[0]).toBeLessThan(f.aim + 0.3);
    expect(charge[60]).toBeGreaterThan(0.05);
    expect(charge[360]).toBeGreaterThan(charge[60] + 0.4);
    // Every shot after it takes the whole charge again.
    expect(fired.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < fired.length; i++) expect(fired[i] - fired[i - 1]).toBeGreaterThan(f.aim - 0.05);
    expect(hits).toBeGreaterThan(0);
    expect(cost).toBe(f.cost);
    expect(f.speed).toBeGreaterThan(FIREARMS.rifle!.speed * 1.5);
  });

  it('fires a laser: a beam from the gun that reaches her almost at once, ends on her, and hangs a moment', () => {
    const { g, n } = lone('marksman'), t = hover(150, 70);
    expect(f.beam).toBe(true);
    // Across 150 m in well under a fifth of a second, where a rifle's bolt takes over a second.
    expect(150 / f.speed).toBeLessThan(0.2);
    expect(f.speed * f.life).toBeGreaterThan(300);
    expect(f.cost).toBeGreaterThanOrEqual(0.5);
    let fired = -1, landed = -1, gone = -1, struck = false;
    const reach: number[] = [];
    for (let k = 0; k < 8 * 120 && gone < 0; k++) {
      const hit = g.step(t, DT);
      if (g.shots.length && fired < 0) { fired = k; expect(g.beams.length).toBe(1); expect(g.beams[0].owner).toBe(n); }
      if (fired < 0) { expect(g.beams.length).toBe(0); continue; }
      const beam = g.beams[0];
      if (beam) reach.push(Math.hypot(beam.to[0] - beam.from[0], beam.to[1] - beam.from[1], beam.to[2] - beam.from[2]));
      if (hit) { struck = true; landed = k; expect(g.struckCost).toBe(f.cost); }
      if (beam && !beam.live && landed < 0) landed = k;
      if (!beam) gone = k;
    }
    expect(fired).toBeGreaterThan(0);
    // It grows from the muzzle (which the beam is drawn from, in place of a bolt), and never shrinks.
    for (let i = 1; i < reach.length; i++) expect(reach[i]).toBeGreaterThanOrEqual(reach[i - 1] - 1e-9);
    expect(g.bolts.every(b => !b.beam)).toBe(true);
    expect((landed - fired) * DT).toBeLessThan(0.45);
    // On her, if it hit: it stops where she is, not beyond.
    if (struck) expect(Math.abs(reach[reach.length - 1] - Math.hypot(150, 8.5))).toBeLessThan(3);
    // And it's cleared a moment after it lands.
    expect((gone - landed) * DT).toBeGreaterThan(BEAM_FADE - 0.02);
    expect((gone - landed) * DT).toBeLessThan(BEAM_FADE + 0.05);
    g.reset();
    expect(g.beams.length).toBe(0);
  });

  it('loses its charge when she breaks the line', () => {
    const wall: Block = { kind: 'rock', min: [40, 0, -30], max: [42, 90, 30] };
    const g = new Gunners({ ...town, blocks: [roof, wall] }), n = g.gunners[0];
    for (const o of g.gunners.slice(1)) g.kill(o, [0, 0, 0]);
    n.kind = 'marksman'; n.pos = [0, 60, 0]; n.detection = 1; n.look = 0; n.cool = 0;
    // In the open above the wall for four seconds, then down behind it.
    const open = hover(120, 170), hidden = hover(120, 62);
    for (let k = 0; k < 4 * 120; k++) g.step(open, DT);
    const built = n.aim;
    expect(built).toBeGreaterThan(0.6);
    expect(g.fired).toBe(0);
    for (let k = 0; k < 1.5 * 120; k++) g.step(hidden, DT);
    expect(n.aim).toBeLessThan(built - 0.5);
    expect(g.fired).toBe(0);
  });

  it('never leaves its post for her', () => {
    const { g, n } = lone('marksman', [-20, 0]), t = afoot(25);
    for (let k = 0; k < 6 * 120; k++) { g.step(t, DT); expect(n.mind).not.toBe('charge'); expect(n.mind).not.toBe('hunt'); }
    expect(g.fired).toBeGreaterThan(0);
  });
});

describe('the grenadier', () => {
  it('lobs a shell that bursts where she is', () => {
    const { g } = lone('grenadier'), t = hover(70, 75);
    let peak = -Infinity, blasts = 0, hurt = 0, nearest = Infinity;
    for (let k = 0; k < 10 * 120; k++) {
      g.step(t, DT);
      for (const s of g.shells) peak = Math.max(peak, s.pos[1]);
      for (const b of g.blasts) {
        blasts++;
        nearest = Math.min(nearest, Math.hypot(b.pos[0] - t.pos[0], b.pos[1] - t.pos[1], b.pos[2] - t.pos[2]));
        if (b.hurt > 0) hurt++;
        expect(b.size).toBeCloseTo(SHELL_BLAST / 8);
      }
    }
    expect(g.launched).toBeGreaterThanOrEqual(2);
    expect(blasts).toBe(g.launched - g.shells.length);
    expect(g.fired).toBe(0);
    // An arc, not a line: it rises above both of them on the way.
    expect(peak).toBeGreaterThan(75);
    expect(nearest).toBeLessThan(SHELL_BLAST);
    expect(hurt).toBeGreaterThan(0);
  });

  it('bursts on what it meets, and saves its shells for what it can reach', () => {
    const wall: Block = { kind: 'rock', min: [40, 0, -30], max: [41, 90, 30] };
    const g = new Gunners({ ...town, blocks: [roof, wall] });
    // A shell on its way to her as she slips behind a wall.
    const t = hover(46, 64);
    g.shells.push({ pos: [0, 63, 0], vel: [40, 4, 0], fuse: 5 });
    let blasts = 0;
    for (let k = 0; k < 3 * 120; k++) { g.step(t, DT); for (const b of g.blasts) { blasts++; expect(b.pos[0]).toBeLessThan(40.01); expect(b.pos[0]).toBeGreaterThan(39); expect(b.hurt).toBe(0); } }
    expect(blasts).toBe(1);
    expect(g.shells).toHaveLength(0);
    // The same burst with nothing between them reaches her.
    const open = new Gunners(town), near = hover(39, 62);
    open.shells.push({ pos: [0, 63, 0], vel: [40, 4, 0], fuse: 0.95 });
    let hurt = 0;
    for (let k = 0; k < 3 * 120; k++) { open.step(near, DT); for (const b of open.blasts) hurt += b.hurt; }
    expect(hurt).toBeGreaterThan(0.05);

    const { g: far } = lone('grenadier'), off = hover(SHELL_RANGE + 40, 80);
    for (let k = 0; k < 6 * 120; k++) far.step(off, DT);
    expect(far.launched).toBe(0);
  });
});

describe('the blade', () => {
  const run = (g: Gunners, _n: Gunner, t: Target, seconds: number, each?: (s: number) => void) => {
    const cuts: number[] = [];
    let swung = -1;
    for (let k = 0; k < Math.round(seconds / DT); k++) {
      each?.(k * DT);
      g.step(t, DT);
      if (g.swings.length && swung < 0) swung = k * DT;
      for (const c of g.cuts) { cuts.push(k * DT); expect(c.cost).toBe(BLADE.cost); }
    }
    return { cuts, swung };
  };

  it('runs her down and cuts, a beat after the swing starts', () => {
    const { g, n } = lone('blade', [-20, 0]), t = afoot(10);
    const { cuts, swung } = run(g, n, t, 8);
    expect(swung).toBeGreaterThan(4);
    expect(swung).toBeLessThan(6.5);
    expect(cuts[0] - swung).toBeCloseTo(BLADE.hit, 1);
    // One stroke at a time, with a breath between.
    expect(cuts.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < cuts.length; i++) expect(cuts[i] - cuts[i - 1]).toBeGreaterThan(BLADE.time);
    expect(Math.hypot(t.pos[0] - n.pos[0], t.pos[2] - n.pos[2])).toBeLessThan(BLADE.start + 0.2);
    expect(g.fired + g.launched).toBe(0);
    expect(g.bolts).toHaveLength(0);
  });

  it('misses if she is out of reach when the stroke comes down', () => {
    const { g, n } = lone('blade', [8, 0]), t = afoot(10);
    let moved = false;
    const { cuts, swung } = run(g, n, t, 2.5, () => {
      // The swing is her cue: she's gone before it lands.
      if (n.swing !== null && !moved) { moved = true; t.pos = [10 + BLADE.reach + 2.5, 60.9, 0]; }
    });
    expect(swung).toBeGreaterThanOrEqual(0);
    expect(moved).toBe(true);
    expect(cuts.filter(c => c < swung + BLADE.time)).toHaveLength(0);
  });

  it('is put off its stroke by a hit', () => {
    const { g, n } = lone('blade', [8.5, 0]), t = afoot(10);
    let struck = false;
    const { cuts } = run(g, n, t, 1.2, () => {
      if (n.swing !== null && n.swing > 0.1 && !struck) { struck = true; g.damage(n, 'strike', { at: t.pos, dir: [-1, 0, 0], blow: 'punch' }); }
    });
    expect(struck).toBe(true);
    expect(n.swing).toBeNull();
    expect(cuts).toHaveLength(0);
  });

  it('has nothing for a flyer but to watch from the edge', () => {
    const { g, n } = lone('blade'), t = hover(45, 75);
    for (let k = 0; k < 6 * 120; k++) { g.step(t, DT); expect(n.mind).not.toBe('charge'); expect(n.swing).toBeNull(); }
    expect(n.sees && n.hostile).toBe(true);
    expect(g.fired + g.launched).toBe(0);
    expect(n.pos[0]).toBeGreaterThan(20);
  });
});

describe('a soldier with a gun, at arm\'s length', () => {
  const fight = (kind: Kind, gap: number, seconds: number) => {
    const { g, n } = lone(kind, [10 - gap, 0]), t = afoot(10);
    // (Squared up to her already.)
    n.yaw = n.face = Math.PI / 2;
    const start = [...n.pos];
    const blows: number[] = [], kinds = new Set<Kind>();
    let shots = 0, busy = 0;
    for (let k = 0; k < Math.round(seconds / DT); k++) {
      const before = g.fired + g.launched + g.shells.length;
      g.step(t, DT);
      // Nothing leaves the barrel while the blow is in progress.
      if (n.swing !== null) { busy++; expect(g.fired + g.launched + g.shells.length).toBeLessThanOrEqual(before); }
      for (const c of g.cuts) { blows.push(k * DT); kinds.add(c.kind); expect(c.cost).toBe(JAB.cost); }
      shots = g.fired + g.launched;
    }
    return { g, n, blows, kinds, shots, busy, moved: Math.hypot(n.pos[0] - start[0], n.pos[2] - start[2]) };
  };

  it.each(['rifle', 'shotgun', 'marksman', 'rocket', 'grenadier'] as Kind[])('a %s hits her with it instead of backing away', kind => {
    const { blows, kinds, moved, n } = fight(kind, 1.4, 4);
    expect(blows.length).toBeGreaterThanOrEqual(2);
    expect(blows[0]).toBeCloseTo(JAB.hit, 1);
    for (let i = 1; i < blows.length; i++) expect(blows[i] - blows[i - 1]).toBeGreaterThan(JAB.time + JAB.rest - 0.05);
    expect([...kinds]).toEqual([kind]);
    // It stood where it was.
    expect(moved).toBeLessThan(0.3);
    expect(n.mind).not.toBe('reposition');
  });

  it('a rifle keeps shooting when she is near but out of reach, and holds its ground', () => {
    const { blows, shots, moved, busy } = fight('rifle', 4, 5);
    expect(blows).toHaveLength(0);
    expect(busy).toBe(0);
    expect(shots).toBeGreaterThan(8);
    expect(moved).toBeLessThan(0.3);
  });

  it('fires between blows', () => {
    const { blows, shots } = fight('rifle', 1.4, 8);
    expect(blows.length).toBeGreaterThanOrEqual(3);
    expect(shots).toBeGreaterThan(0);
  });

  it('leaves a flyer passing close to its gun', () => {
    const { g, n } = lone('rifle'), t: Target = { pos: [1.2, 61.2, 0], vel: [0, 0, 0], mode: 'flying' };
    for (let k = 0; k < 2 * 120; k++) { g.step(t, DT); expect(n.swing).toBeNull(); }
  });
});
