import { describe, expect, it } from 'vitest';
import { KEEP, SPIRE, galleryCast, galleryWorld, hub, stations } from '../src/gallery';
import { Gunners, type Target } from '../src/npcs';
import {
  BOXES, CANNON, CROSS, FEET, HIPS, LEAD, LEG_REACH, LEGS, MUZZLE_AHEAD, PARTS, PART_HP, RIDE, SPIDER_GIRTH, STAB, TRIPODS, TURN_IN,
  Spiders, blockProbe, gunOf, inWorld, partCentre, type PartName, type Spider, TURN_OVER, WALK,
} from '../src/spider';
import type { Block, Vec3, World } from '../src/world';
import { DT, empty } from './helpers';

const roof: Block = { kind: 'rock', min: [-20, 0, -20], max: [20, 60, 20] };
/** A block as high as a wall on the roof, off to one side. */
const wall: Block = { kind: 'rock', min: [8, 60, -9], max: [16, 72, 9] };
const town = (...more: Block[]): World => ({ ...empty, blocks: [roof, ...more], spawn: { pos: [5000, 0, 5000], yaw: 0 } });
/** How near a square edge its hips go as they swing over it, and how far under its hips its belly is. */
const OVER = TURN_OVER - (TURN_OVER - RIDE) * Math.SQRT2, BELLY = 0.22;
const nowhere: Target = { pos: [0, -900, 0], vel: [0, 0, 0], mode: 'flying' };
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.hypot(...a);
const angle = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));

/** How far a point is outside the nearest of some boxes (negative: inside one). */
function outside(p: Vec3, blocks: readonly Block[]) {
  let best = Infinity;
  for (const b of blocks) {
    const d = [0, 1, 2].map(i => Math.max(b.min[i] - p[i], p[i] - b.max[i]));
    const out = Math.hypot(...d.map(x => Math.max(0, x))), within = Math.min(0, Math.max(...d));
    best = Math.min(best, out + within);
  }
  return best;
}

/** One spider tank stood on a face of the world, headed a given way on its rounds and not about to stop. */
function crawler(world: World, at: Vec3, up: Vec3, fwd: Vec3) {
  const g = new Gunners(world, 0), spiders = new Spiders(g, [{ block: world.blocks[0], pos: at, up, fwd }]);
  spiders.step(nowhere, DT);
  const s = spiders.spiders[0];
  const go = (way: Vec3 = fwd) => { s.heading = [...way]; s.stride = 1e6; s.wait = 0; };
  go();
  return { g, spiders, s, go };
}

/**
 * Walk it until it has crossed `folds` of them (or the time's up), checking at every step what should hold however
 * it goes: it never jumps or snaps round, its hips keep their height off whatever is nearest, three feet are always
 * down, and every foot that's down is on something and within the leg's reach of its hip.
 */
function walk(c: ReturnType<typeof crawler>, world: World, folds: number, seconds = 30) {
  const { s, spiders } = c;
  let spun = 0, moved = 0, low = Infinity, far = 0, steps = 0, off = 0, air = 0;
  for (let k = 0; k < seconds * 120 && s.crossed < folds; k++) {
    const was = { centre: [...s.centre] as Vec3, up: [...s.up] as Vec3, fwd: [...s.fwd] as Vec3 };
    spiders.step(nowhere, DT);
    spun = Math.max(spun, angle(was.up, s.up) / DT, angle(was.fwd, s.fwd) / DT);
    moved = Math.max(moved, len(sub(s.centre, was.centre)) / DT);
    low = Math.min(low, outside(s.centre, world.blocks));
    const down = s.feet.filter(f => f.step === null);
    air = Math.max(air, 6 - down.length);
    for (const t of TRIPODS) expect(t.every(i => s.feet[i].step === null) || TRIPODS.every(o => o === t || o.every(i => s.feet[i].step === null))).toBe(true);
    s.feet.forEach((f, i) => {
      if (f.step === null && f.grip) off = Math.max(off, Math.abs(outside(f.at, world.blocks)));
      far = Math.max(far, len(sub(f.at, spiders.hip(s, i))));
    });
    steps++;
  }
  return { spun, moved, low, far, off, air, seconds: steps * DT };
}

describe('the spider tank on its walls', () => {
  it('stands where it is put, on any face, with its six feet under it', () => {
    for (const [at, up, fwd] of [[[0, 60, 0], [0, 1, 0], [0, 0, 1]], [[0, 40, 20], [0, 0, 1], [0, 1, 0]], [[-20, 30, 3], [-1, 0, 0], [0, 0, 1]]] as [Vec3, Vec3, Vec3][]) {
      const { s, spiders } = crawler(town(), at, up, fwd);
      expect(s.placed).toBe(true);
      expect(s.up).toEqual(up); expect(s.fwd).toEqual(fwd);
      expect(dot(sub(s.centre, at), up)).toBeCloseTo(RIDE, 6);
      expect(s.feet).toHaveLength(LEGS.length);
      s.feet.forEach((f, i) => {
        expect(f.grip).toBe(true);
        expect(f.normal).toEqual(up);
        // On the face, out from its hip where the model's foot rests.
        expect(dot(sub(f.at, at), up)).toBeCloseTo(0, 6);
        const rest = inWorld(s, FEET[i][0], -RIDE, FEET[i][1]);
        expect(len(sub(f.at, rest))).toBeLessThan(1e-6);
        expect(len(sub(f.at, spiders.hip(s, i)))).toBeLessThan(LEG_REACH);
        expect(spiders.hip(s, i)).toEqual(inWorld(s, HIPS[i][0], 0, HIPS[i][1]));
      });
    }
  });

  it('walks over the edge of a roof and on down the wall', () => {
    const world = town(), c = crawler(world, [0, 60, 8], [0, 1, 0], [0, 0, 1]);
    const seen = walk(c, world, 1);
    const { s } = c;
    expect(s.crossed).toBe(1);
    // On the wall now, head down, its hips their own height out from it.
    expect(s.up[2]).toBeCloseTo(1, 6); expect(s.fwd[1]).toBeCloseTo(-1, 6);
    expect(s.centre[2]).toBeCloseTo(20 + RIDE, 3);
    expect(s.centre[1]).toBeLessThan(60 - LEAD + 0.05);
    // Its hips went over the corner on the wide arc: nearer it than they walk, with its belly well clear.
    expect(seen.low).toBeGreaterThan(OVER - 0.02);
    expect(seen.low).toBeLessThan(OVER + 0.02);
    expect(OVER - BELLY).toBeGreaterThan(0.5);
    // No jump and no snap: it never moved faster than it walks, nor turned faster than that takes it round the arc.
    expect(seen.moved).toBeLessThan(1.6);
    expect(seen.spun).toBeLessThan(2.2 * CROSS / RIDE);
    // Feet that are down are on the roof or the wall, and never further off than a leg reaches.
    expect(seen.off).toBeLessThan(1e-3);
    expect(seen.far).toBeLessThan(LEG_REACH + 0.5);
    expect(seen.air).toBe(3);
    // And it goes on down.
    const from = s.centre[1];
    walk(c, world, 2, 3);
    expect(s.centre[1]).toBeLessThan(from - 2);
    for (const f of s.feet) if (f.step === null) expect(f.at[2]).toBeCloseTo(20, 3);
  });

  it('comes up a wall and over onto the roof', () => {
    const world = town(), c = crawler(world, [3, 45, 20], [0, 0, 1], [0, 1, 0]);
    const seen = walk(c, world, 1);
    const { s } = c;
    expect(s.crossed).toBe(1);
    expect(s.up[1]).toBeCloseTo(1, 6); expect(s.fwd[2]).toBeCloseTo(-1, 6);
    expect(s.centre[1]).toBeCloseTo(60 + RIDE, 3);
    expect(seen.low).toBeGreaterThan(OVER - 0.02);
    expect(seen.off).toBeLessThan(1e-3);
    walk(c, world, 2, 4);
    for (const f of s.feet) if (f.step === null) expect(f.at[1]).toBeCloseTo(60, 3);
  });

  it('goes round the corner of a building from one wall to the next', () => {
    const world = town(), c = crawler(world, [8, 30, 20], [0, 0, 1], [1, 0, 0]);
    const seen = walk(c, world, 1);
    const { s } = c;
    expect(s.crossed).toBe(1);
    expect(s.up[0]).toBeCloseTo(1, 6); expect(s.fwd[2]).toBeCloseTo(-1, 6);
    expect(s.centre[0]).toBeCloseTo(20 + RIDE, 3);
    // It kept its height on the wall all the way round.
    expect(s.centre[1]).toBeCloseTo(30, 3);
    expect(seen.low).toBeGreaterThan(OVER - 0.02);
    expect(seen.off).toBeLessThan(1e-3);
  });

  it('turns up into a corner from the floor onto a wall, on an arc wide enough for its gun', () => {
    const world = town(wall), c = crawler(world, [-6, 60, 0], [0, 1, 0], [1, 0, 0]);
    const { s, spiders } = c;
    let near = Infinity, nose = Infinity, low = Infinity, spun = 0;
    for (let k = 0; k < 30 * 120 && s.crossed < 1; k++) {
      const up = [...s.up] as Vec3;
      spiders.step(nowhere, DT);
      spun = Math.max(spun, angle(up, s.up) / DT);
      // Its muzzle, and the front corners of its hull, as it comes up.
      nose = Math.min(nose, outside(gunOf({ ...s, turret: 0, pitch: 0 }).muzzle, world.blocks));
      for (const x of [-1, 1]) near = Math.min(near, outside(inWorld(s, x * SPIDER_GIRTH, -0.2, 1.1), world.blocks));
      low = Math.min(low, outside(s.centre, world.blocks));
    }
    expect(s.crossed).toBe(1);
    // On the wall's face, headed up it.
    expect(s.up[0]).toBeCloseTo(-1, 6); expect(s.fwd[1]).toBeCloseTo(1, 6);
    expect(s.centre[0]).toBeCloseTo(8 - RIDE, 3);
    expect(nose).toBeGreaterThan(0.05);
    expect(near).toBeGreaterThan(0.05);
    expect(low).toBeGreaterThan(RIDE - 0.02);
    // (The arc is the one its gun needs: no tighter.)
    expect(Math.hypot(MUZZLE_AHEAD, BOXES.turret.at[1])).toBeLessThan(TURN_IN + RIDE + MUZZLE_AHEAD);
    expect(spun).toBeLessThan(2.2 * CROSS / TURN_IN);
    // And on up, and over the top of it.
    walk(c, world, 2, 20);
    expect(s.crossed).toBe(2);
    expect(s.up[1]).toBeCloseTo(1, 6);
    expect(s.centre[1]).toBeCloseTo(72 + RIDE, 3);
  });

  it('crosses a fold it comes at on a slant, carrying on along it as it goes', () => {
    const world = town(), way: Vec3 = [Math.sin(0.5), 0, Math.cos(0.5)], c = crawler(world, [-6, 60, 6], [0, 1, 0], way);
    const seen = walk(c, world, 1);
    const { s } = c;
    expect(s.crossed).toBe(1);
    expect(s.up[2]).toBeCloseTo(1, 6);
    // Still headed as far along the edge as it was, now down the wall with it.
    expect(s.fwd[0]).toBeCloseTo(way[0], 5); expect(s.fwd[1]).toBeCloseTo(-way[2], 5);
    // (On the slant one front hip is at the edge sooner, so the arc is wider and its hips go a little nearer the corner.)
    expect(seen.low).toBeGreaterThan(RIDE - (HIPS[0][1] * way[2] + HIPS[0][0] * way[0]) * Math.tan(Math.PI / 8) - 0.02);
    expect(seen.off).toBeLessThan(1e-3);
    expect(seen.moved).toBeLessThan(1.6);
  });

  it('reaches over a fold with its leading feet before its hips follow', () => {
    const world = town(), c = crawler(world, [0, 60, 12], [0, 1, 0], [0, 0, 1]);
    const { s, spiders } = c;
    let first: number | null = null, last: number | null = null;
    for (let k = 0; k < 30 * 120 && s.crossed < 1; k++) {
      spiders.step(nowhere, DT);
      const onWall = s.feet.map(f => f.step === null && f.normal[2] > 0.9);
      // The first foot onto the wall is a front one, while the tank is still upright on the roof.
      if (first === null && onWall.some(Boolean)) { first = onWall.findIndex(Boolean); expect(s.up[1]).toBeGreaterThan(0.95); }
      if (onWall.every(Boolean) && last === null) last = k;
    }
    expect(first === 0 || first === 1).toBe(true);
    // And its rear feet are still on the roof as its hips go over.
    expect(last).toBeNull();
    expect(s.feet.some(f => f.normal[1] > 0.9)).toBe(true);
  });

  it('feels for an open way when its way is closed, and comes about no faster than its feet walk it round', () => {
    // The same kerb, too low to climb: it comes up to it, stops, and takes a way that's open.
    const kerb: Block = { kind: 'rock', min: [6, 60, -15], max: [9, 61.5, 15] };
    const world = town(kerb), c = crawler(world, [0, 60, 0], [0, 1, 0], [1, 0, 0]), { s, spiders } = c;
    const feel = spiders as unknown as { clearWay(s: Spider, dir: Vec3, probe: unknown, far: number): number; wayRound(s: Spider, probe: unknown, toward: Vec3 | null): { dir: Vec3; clear: number } | null; probe(): unknown };
    expect(feel.clearWay(s, [1, 0, 0], feel.probe(), 5)).toBeLessThan(5);
    expect(feel.clearWay(s, [-1, 0, 0], feel.probe(), 5)).toBe(5);
    let spun = 0, turned = false, stood = 0;
    for (let k = 0; k < 14 * 120; k++) {
      const was = [...s.fwd] as Vec3, at = [...s.centre] as Vec3;
      spiders.step(nowhere, DT);
      spun = Math.max(spun, angle(was, s.fwd) / DT);
      // Turned away from the kerb and gone that way: that way was open, so nothing stops it at once.
      if (s.fwd[0] < 0.5 && len(sub(s.centre, at)) > 0) turned = true;
      if (!s.moving) stood += DT;
    }
    expect(turned).toBe(true);
    // (It stopped to consider, and not for the rest of the day.)
    expect(stood).toBeGreaterThan(1); expect(stood).toBeLessThan(9);
    expect(spun).toBeLessThan(WALK / Math.hypot(...FEET[0]) + 1e-6);
    // Going somewhere, it's the open way nearest that way.
    spiders.stand(s, [3.5, 60, 0], [0, 1, 0], [1, 0, 0]);
    const way = feel.wayRound(s, feel.probe(), [0.6, 0, 0.8])!;
    expect(way.clear).toBeGreaterThan(1.8);
    expect(dot(way.dir, [0, 0, 1])).toBeGreaterThan(0.8);
  });

  it('falls to what is below when what it stands on is gone, and stands there', () => {
    const slab: Block = { kind: 'rock', min: [-4, 66, -4], max: [4, 67, 4] };
    const world = town(slab), c = crawler(world, [0, 67, 0], [0, 1, 0], [0, 0, 1]), { s, spiders } = c;
    expect(s.centre[1]).toBeCloseTo(67 + RIDE, 6);
    // (As it walks: it's as it goes that it feels for what's under it.)
    for (let k = 0; k < 60; k++) spiders.step(nowhere, DT);
    (world.blocks as Block[]).pop();
    let fell = false, fast = 0;
    for (let k = 0; k < 4 * 120; k++) {
      const y = s.centre[1];
      spiders.step(nowhere, DT);
      fell ||= s.fall !== null;
      fast = Math.max(fast, Math.abs(s.centre[1] - y) / DT);
    }
    expect(fell).toBe(true);
    expect(s.fall).toBeNull(); expect(s.settle).toBeNull(); expect(s.down).toBe(false);
    expect(s.centre[1]).toBeCloseTo(60 + RIDE, 3);
    // It came down under gravity and was let down onto its feet, not put there between one step and the next.
    expect(fast).toBeLessThan(40);
    for (const f of s.feet) if (f.step === null) { expect(f.grip).toBe(true); expect(f.at[1]).toBeCloseTo(60, 3); }
  });

  it('will not turn up a wall too low to stand on, nor walk off into nothing', () => {
    // A kerb half its height: it can't climb onto its face, and stops short of scraping it.
    const kerb: Block = { kind: 'rock', min: [6, 60, -15], max: [9, 61.5, 15] };
    const world = town(kerb), c = crawler(world, [-4, 60, 0], [0, 1, 0], [1, 0, 0]);
    const seen = walk(c, world, 1, 12);
    expect(c.s.crossed).toBe(0);
    expect(c.s.up[1]).toBe(1);
    expect(seen.low).toBeGreaterThan(RIDE - 0.02);
    for (const x of [-1, 1]) expect(outside(inWorld(c.s, x * SPIDER_GIRTH, 0, 1.1), world.blocks)).toBeGreaterThan(0);
    // A ledge with nothing under it to go down: a slab in the air.
    const slab: Block = { kind: 'rock', min: [-10, 58, -10], max: [10, 60, 10] };
    const air: World = { ...empty, blocks: [slab], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
    const d = crawler(air, [0, 60, 0], [0, 1, 0], [0, 0, 1]);
    for (let k = 0; k < 40 * 120; k++) {
      d.spiders.step(nowhere, DT);
      // Wherever it goes on it (over the edge and underneath included), its hips are never off it, nor nearer
      // it than the arc over an edge takes them.
      const off = outside(d.s.centre, air.blocks);
      expect(off).toBeLessThan(RIDE + 0.05); expect(off).toBeGreaterThan(OVER - 0.02);
    }
  });

  it('wanders its building on its rounds without ever leaving it', () => {
    const world = town(wall), g = new Gunners(world, 0), spiders = new Spiders(g, [{ block: roof, pos: [0, 60, 0], up: [0, 1, 0] }]);
    const s = spiders.spiders[0];
    let walked = false, stood = false;
    for (let k = 0; k < 240 * 120; k++) {
      spiders.step(nowhere, DT);
      walked ||= s.moving; stood ||= !s.moving;
      expect(Math.abs(outside(s.centre, world.blocks) - RIDE)).toBeLessThan(0.6);
      expect(s.feet.filter(f => f.step === null).length).toBeGreaterThanOrEqual(3);
    }
    expect(walked && stood).toBe(true);
    // In four minutes it has been over a fold or two.
    expect(s.crossed).toBeGreaterThan(0);
  });
});

describe('the spider tank as an enemy', () => {
  const hover = (x: number, y: number, z: number): Target => ({ pos: [x, y, z], vel: [0, 0, 0], mode: 'flying' });
  const afoot = (x: number, y: number, z: number): Target => ({ pos: [x, y, z], vel: [0, 0, 0], mode: 'ground' });
  function posted(world = town(), at: Vec3 = [0, 60, 0], up: Vec3 = [0, 1, 0], fwd: Vec3 = [0, 0, 1]) {
    const g = new Gunners(world, 0), spiders = new Spiders(g, [{ block: world.blocks[0], pos: at, up, fwd }]);
    const tick = (t: Target, seconds = DT) => { for (let k = 0; k < Math.round(seconds / DT); k++) { g.step(t, DT); spiders.step(t, DT); } };
    tick(nowhere, 0.1);
    return { g, spiders, s: spiders.spiders[0], tick };
  }
  const smash = (spiders: Spiders, s: Spider, part: PartName) => { let last; for (let i = 0; i < PART_HP[part]; i++) last = spiders.damage(s, part, partCentre(s, part)); return last!; };

  it('lays its gun on her and fires a shell that goes off where she is', () => {
    const { g, s, tick } = posted(), her = hover(30, 75, 40);
    tick(her, 2.5);
    expect(s.hostile).toBe(true);
    // It stops to shoot, and its turret comes round to her.
    let fired = 0, burst: Vec3 | null = null;
    for (let k = 0; k < 8 * 120 && !burst; k++) {
      tick(her);
      fired = g.launched;
      for (const b of g.blasts) burst = [...b.pos];
    }
    expect(fired).toBeGreaterThan(0);
    expect(s.moving).toBe(false);
    const gun = gunOf(s), to = sub(her.pos, gun.trunnion);
    expect(angle(gun.bore, to.map(x => x / len(to)) as Vec3)).toBeLessThan(0.08);
    expect(burst).not.toBeNull();
    expect(len(sub(burst!, her.pos))).toBeLessThan(2.5);
  });

  it('leads her when she is moving, and holds its fire when she is too near', () => {
    const { g, s, tick } = posted();
    let t = 0;
    const flying = (): Target => ({ pos: [-60 + 22 * t, 80, 70], vel: [22, 0, 0], mode: 'flying' });
    let nearest = Infinity;
    for (let k = 0; k < 9 * 120; k++) {
      t += DT; tick(flying());
      for (const b of g.blasts) nearest = Math.min(nearest, len(sub(b.pos, flying().pos)));
    }
    expect(g.launched).toBeGreaterThan(0);
    expect(nearest).toBeLessThan(5);
    const close = posted(), near = afoot(0, 61, CANNON.safe - 2);
    close.tick(near, 6);
    expect(close.s.hostile).toBe(true);
    expect(close.g.launched).toBe(0);
    expect(s.parts.turret.hp).toBe(PART_HP.turret);
  });

  it('drives a foreleg down at her when she comes within reach on foot', () => {
    const { spiders, s, tick } = posted(), her = afoot(0, 61, STAB.range - 1);
    let hurt = 0, blows = 0;
    for (let k = 0; k < 6 * 120; k++) { tick(her); for (const b of spiders.stabs) { blows++; hurt += b.hurt; } }
    expect(blows).toBeGreaterThan(0);
    expect(hurt).toBeGreaterThan(0);
    // Not from the air, though.
    const up = posted(), over = hover(0, 64, 2);
    let any = 0;
    for (let k = 0; k < 4 * 120; k++) { up.tick(over); any += up.spiders.stabs.length; }
    expect(any).toBe(0);
    expect(s.down).toBe(false);
  });

  it('has a turret to knock out and a hull to destroy', () => {
    const { g, spiders, s, tick } = posted(), her = hover(30, 75, 40);
    expect(PARTS).toEqual(['turret', 'hull']);
    // An arrow down its line meets the part that's there: the turret from above, the hull from the side.
    const top = spiders.trace([0, 80, -0.4], [0, -1, 0], 40), side = spiders.trace([30, 60 + RIDE + 0.3, 0], [-1, 0, 0], 60);
    expect(top).toMatchObject({ spider: s, part: 'turret' });
    expect(side).toMatchObject({ spider: s, part: 'hull' });
    expect(side!.distance).toBeCloseTo(30 - SPIDER_GIRTH, 2);
    expect(spiders.trace([30, 90, 0], [-1, 0, 0], 60)).toBeNull();
    const first = spiders.damage(s, 'turret', partCentre(s, 'turret'));
    expect(first).toMatchObject({ broke: false, deflected: false, final: false });
    expect(s.hostile).toBe(true);
    let gone = first;
    while (s.parts.turret.hp) gone = spiders.damage(s, 'turret', partCentre(s, 'turret'));
    expect(gone.broke).toBe(true);
    expect(s.parts.turret.hp).toBe(0);
    expect(s.stagger).toBeGreaterThan(0);
    // With its turret out it fires nothing more.
    const before = g.launched;
    tick(her, 8);
    expect(g.launched).toBe(before);
    expect(spiders.damage(s, 'turret', partCentre(s, 'turret')).deflected).toBe(true);
    const end = smash(spiders, s, 'hull');
    expect(end).toMatchObject({ broke: true, final: true });
    expect(s.down).toBe(true);
    expect(spiders.destroyed).toBe(1);
    expect(spiders.active(s)).toBe(false);
    expect(spiders.trace([30, 60 + RIDE + 0.3, 0], [-1, 0, 0], 60)).toBeNull();
    // A wreck on a roof stays where it is, and is still in the way.
    tick(her, 2);
    expect(s.centre[1]).toBeCloseTo(60 + RIDE, 3);
    expect(spiders.touching([s.centre[0] + 0.5, 61, s.centre[2]], 0.35, 60, 1.7)).not.toBeNull();
    expect(spiders.touching([s.centre[0] + 5, 61, s.centre[2]], 0.35, 60, 1.7)).toBeNull();
    spiders.reset();
    expect(s.down).toBe(false);
    expect(s.parts.hull.hp).toBe(PART_HP.hull);
  });

  it('lets go of a wall when it is destroyed, and falls to what is below', () => {
    const ledge: Block = { kind: 'rock', min: [-8, 0, 20], max: [8, 20, 34] };
    const { spiders, s } = posted(town(ledge), [0, 45, 20], [0, 0, 1], [0, 1, 0]);
    expect(s.up[2]).toBe(1);
    smash(spiders, s, 'hull');
    expect(s.fall).not.toBeNull();
    // (It comes down with a crash, once.)
    let crashes = 0;
    for (let k = 0; k < 5 * 120; k++) { spiders.step(nowhere, DT); crashes += spiders.crashes.length; }
    expect(crashes).toBe(1);
    expect(s.fall).toBeNull(); expect(s.settle).toBeNull();
    expect(s.up[1]).toBeCloseTo(1, 6);
    expect(s.centre[1]).toBeCloseTo(20 + RIDE, 3);
    expect(s.centre[2]).toBeGreaterThan(20);
  });

  it('is hurt by a blast that goes off against it', () => {
    const { g, spiders, s, tick } = posted();
    g.blasts.push({ pos: [0, 61.5, 1.6], direct: false, hurt: 0, push: [0, 0, 0] });
    spiders.step(nowhere, DT);
    expect(s.parts.hull.hp + s.parts.turret.hp).toBe(PART_HP.hull + PART_HP.turret - 1);
    tick(nowhere, 0.1);
  });

  it('is shielded from a blast by a wall between them', () => {
    // (The same blast a few metres off: it tells without the wall, and not with one in between.)
    const blast = { pos: [0, 61.5, 4.5] as Vec3, direct: false, hurt: 0, push: [0, 0, 0] as Vec3 };
    const open = posted();
    open.g.blasts.push({ ...blast });
    open.spiders.step(nowhere, DT);
    expect(open.s.parts.hull.hp + open.s.parts.turret.hp).toBe(PART_HP.hull + PART_HP.turret - 1);
    const walled = posted(town({ kind: 'rock', min: [-10, 60, 3.6], max: [10, 70, 3.9] }));
    walled.g.blasts.push({ ...blast });
    walled.spiders.step(nowhere, DT);
    expect(walled.s.parts.hull.hp + walled.s.parts.turret.hp).toBe(PART_HP.hull + PART_HP.turret);
  });

  it('waits at a fold for her to show again, where crossing it would only send it back', () => {
    // She was seen out past the roof's edge and level with it, and has gone. It goes to the edge and no further.
    const { s, tick } = posted(town(), [0, 60, 0]);
    s.hostile = true; s.detection = 1; s.lastSeen = { pos: [0, 62, 90], age: 0 };
    tick(nowhere, 14);
    expect(s.crossed).toBe(0);
    expect(s.up[1]).toBe(1);
    expect(s.centre[2]).toBeGreaterThan(15);
    expect(s.moving).toBe(false);
  });

  it('goes round the corner of its building by its map to where its gun bears on her down below', () => {
    // She's on the ground well out past the far side. From the wall it's on the building is in the way, and from
    // the roof or the far wall she's too far below what its gun can be lowered to: the sides near the far end.
    const { g, s, tick, spiders } = posted(town(), [-20, 50, 0], [-1, 0, 0], [0, 1, 0]), her = afoot(100, 1.6, 0);
    s.hostile = true; s.detection = 1; s.lastSeen = { pos: [...her.pos], age: 0 };
    let routed = false;
    for (let k = 0; k < 40 && !g.launched; k++) { tick(her, 1); routed ||= s.route?.kind === 'hunt'; }
    expect(routed).toBe(true);
    expect(s.crossed).toBeGreaterThanOrEqual(1);
    expect(Math.abs(s.up[2])).toBeCloseTo(1, 6);
    expect(s.centre[0]).toBeGreaterThan(5);
    expect(g.launched).toBeGreaterThan(0);
    expect([...spiders.maps.values()][0].live!.size).toBeGreaterThan(100);
  });

  it('not finding her where it last saw her, goes to look for her from somewhere that sees what it could not', () => {
    // A screen stands off its wall. It's told she was out past the screen's end; by the time it has got where it
    // would have a shot at her there she's gone behind the screen, out of its sight from anywhere on that wall.
    const screen: Block = { kind: 'rock', min: [30, 0, -12], max: [32, 80, 10] };
    const { s, tick } = posted(town(screen), [20, 30, 0], [1, 0, 0], [0, 0, 1]), her = afoot(60, 30, -40);
    s.hostile = true; s.detection = 1; s.lastSeen = { pos: [60, 30, 0], age: 0 };
    let looked = false;
    for (let k = 0; k < 40 * 120 && !s.sees; k++) { tick(her); looked ||= s.route?.kind === 'look'; }
    expect(looked).toBe(true);
    // And it has her in sight again.
    expect(s.sees).toBe(true);
    expect(s.lastSeen!.age).toBe(0);
  });

  it('told of her too far off for its gun, goes round its building to the side nearest her, by its map', () => {
    // On the far wall from her, with word of her (from those who can see her) but no sight of her itself.
    const { s, tick } = posted(town(), [-20, 30, 0], [-1, 0, 0], [0, 1, 0]);
    let routed = false;
    for (let k = 0; k < 40 * 120 && s.centre[0] < 15; k++) {
      s.lastSeen = { pos: [400, 40, 0], age: 0 };
      tick(nowhere);
      routed ||= s.route?.kind === 'hunt';
    }
    expect(routed).toBe(true);
    expect(s.hostile).toBe(false);
    expect(s.centre[0]).toBeGreaterThan(15);
  });

  it('on a plinth too small for its map, does not take the roof under it for where it is', () => {
    // Nowhere on the plinth's top is on its map (it's too small), and the roof round it is, a step down.
    const plinth: Block = { kind: 'rock', min: [-2, 60, -2], max: [2, 62.5, 2] };
    const { s, tick, spiders } = posted(town(plinth), [0, 62.5, 0], [0, 1, 0], [0, 0, 1]);
    for (let k = 0; k < 20 * 120; k++) tick(nowhere);
    expect([...spiders.maps.values()][0].live!.size).toBeGreaterThan(100);
    // It never set out for a place on the roof as if it were on it already, to be held up at the edge of the plinth.
    expect(spiders.routes.stuck).toBe(0);
    expect(s.placed).toBe(true);
  });

  it('hit by her from out of its sight, goes round its building after her', () => {
    // On the far wall from her: she's out of its sight behind the building.
    const { s, tick, spiders } = posted(town(), [-20, 30, 0], [-1, 0, 0], [0, 1, 0]), her = hover(70, 40, 0);
    tick(her, 2);
    expect(s.sees).toBe(false);
    expect(s.hostile).toBe(false);
    spiders.damage(s, 'hull', partCentre(s, 'hull'));
    let after = false;
    for (let k = 0; k < 40 * 120 && !s.sees; k++) { tick(her); after ||= s.route?.kind === 'hunt' || s.route?.kind === 'look'; }
    expect(after).toBe(true);
    expect(s.sees).toBe(true);
  });

  it('fallen off its wall to the ground, finds its way back up to its post by its map', () => {
    const ground: Block = { kind: 'rock', min: [-100, -5, -100], max: [100, 0, 100] };
    const { s, tick, spiders } = posted(town(ground), [-20, 50, 0], [-1, 0, 0], [0, 1, 0]);
    tick(nowhere, 6);
    s.fall = [-3, 0, 0]; s.cross = null;
    let routed = false;
    for (let k = 0; k < 12 * 120 && !routed; k++) { tick(nowhere); routed = !s.fall && !s.settle && s.route !== null; }
    // Its map now goes down to where it is, and it has a way back up by it.
    expect(routed).toBe(true);
    expect(s.centre[1]).toBeLessThan(2);
    expect([...spiders.maps.values()][0].min[1]).toBeLessThan(0);
    for (let k = 0; k < 40 * 120 && s.centre[1] < 40; k++) tick(nowhere);
    expect(s.centre[1]).toBeGreaterThan(40);
  });

  it('moves on to another place to fire from after a couple of shells, firing as it goes', () => {
    const { g, s, tick } = posted(town(), [0, 60, 0]), her = hover(0, 66, 80);
    const from: Vec3[] = [];
    for (let k = 0; k < 30 * 120; k++) {
      const before = g.launched;
      tick(her);
      if (g.launched > before) from.push([...s.centre]);
    }
    expect(from.length).toBeGreaterThanOrEqual(6);
    // It never stays put for long: no more than a couple of shells from the same few metres.
    let apart = 0;
    for (let i = 0; i + 2 < from.length; i++) apart = Math.max(apart, len(sub(from[i + 2], from[i])));
    expect(apart).toBeGreaterThan(5);
    // Always from its roof, where it has her in sight.
    for (const p of from) expect(p[1]).toBeCloseTo(60 + RIDE, 1);
  });

  it('falls back out of her sight when its hull is half gone, then comes on again', () => {
    const { s, spiders, tick } = posted(town(), [0, 60, 0]), her = hover(0, 66, 80);
    tick(her, 3);
    expect(s.sees).toBe(true);
    spiders.damage(s, 'hull', partCentre(s, 'hull'), PART_HP.hull / 2);
    let hid = false, covered = false;
    for (let k = 0; k < 15 * 120 && !hid; k++) { tick(her); covered ||= s.route?.kind === 'cover'; hid ||= covered && !s.sees && !s.moving; }
    expect(covered && hid).toBe(true);
    // Only the once for its hull.
    let back = false;
    for (let k = 0; k < 25 * 120 && !back; k++) { tick(her); back = s.sees && s.cover <= 0; }
    expect(back).toBe(true);
    spiders.damage(s, 'hull', partCentre(s, 'hull'), 1);
    expect(s.cover).toBeLessThanOrEqual(0);
  });

  it('with its turret knocked out it hides, then comes for her on foot with its forelegs', () => {
    const { s, spiders, tick } = posted(town(), [0, 60, 0]), her = afoot(0, 61.6, 12);
    tick(her, 2);
    spiders.damage(s, 'turret', partCentre(s, 'turret'), PART_HP.turret);
    let covered = false, stabbed = false;
    for (let k = 0; k < 40 * 120 && !stabbed; k++) { tick(her); covered ||= s.route?.kind === 'cover'; stabbed = spiders.stabs.some(x => x.hurt > 0); }
    expect(covered).toBe(true);
    expect(stabbed).toBe(true);
  });

  it('climbs to where its gun will bear when she is straight out from the wall it is on', () => {
    const { g, s, tick } = posted(town(), [0, 50, 20], [0, 0, 1], [1, 0, 0]), her = hover(0, 66, 80);
    tick(her, 14);
    // Up over the edge and onto the roof, and firing from there.
    expect(s.crossed).toBe(1);
    expect(s.up[1]).toBeCloseTo(1, 6);
    expect(g.launched).toBeGreaterThan(0);
  });
});

describe('the spider tank in the rogues’ gallery', () => {
  const at = stations(), base = galleryWorld(at), cast = galleryCast(at), middle = hub();
  const world: World = { ...base, bottom: undefined, blocks: [...base.blocks, SPIRE, KEEP] };

  it('clings to the wall of its own tower, out of reach of the platforms and out of sight of where she starts', () => {
    expect(cast.spiders).toHaveLength(1);
    const g = new Gunners(world, 0, 23, 60, cast.posts), spiders = new Spiders(g, cast.spiders), s = spiders.spiders[0];
    const start: Target = { pos: [0, middle.max[1] + 1.6, 0], vel: [0, 0, 0], mode: 'ground' };
    spiders.step(start, DT);
    expect(s.placed).toBe(true);
    // On a wall, head up, under the level of its roof.
    expect(s.up[1]).toBe(0); expect(s.fwd[1]).toBe(1);
    expect(s.centre[1]).toBeLessThan(SPIRE.max[1] - 3);
    expect(Math.abs(outside(s.centre, [SPIRE, KEEP]) - RIDE)).toBeLessThan(1e-6);
    // Further from every platform than a soldier can jump.
    for (const st of at) expect(outside([SPIRE.min[0], st.roof.max[1], SPIRE.min[2]], [st.roof])).toBeGreaterThan(6);
    // Wherever its rounds take it (over the roof and up the block on it included), she's hidden from it while she
    // stays in the middle of the middle platform.
    let top = false, high = -Infinity;
    for (let k = 0; k < 300 * 120; k++) {
      spiders.step(start, DT);
      top ||= s.up[1] > 0.99; high = Math.max(high, s.centre[1]);
      expect(s.sees).toBe(false);
      expect(Math.abs(outside(s.centre, [SPIRE, KEEP]) - RIDE)).toBeLessThan(0.6);
    }
    expect(s.hostile).toBe(false);
    expect(top).toBe(true);
    expect(s.crossed).toBeGreaterThan(0);
    // From the corner of the middle platform nearest it she looks down on the whole of its roof, and it sees her.
    const corner: Target = { pos: [6.5, middle.max[1] + 1.6, 6.5], vel: [0, 0, 0], mode: 'ground' };
    for (const [x, z] of [[26, 26], [34, 26], [26, 34], [29, 29]]) {
      spiders.stand(s, [x, SPIRE.max[1], z], [0, 1, 0], [-1, 0, -1]);
      s.hostile = false; s.detection = 0; s.lastSeen = null;
      for (let k = 0; k < 4 * 120 && !s.hostile; k++) spiders.step(corner, DT);
      expect(s.hostile).toBe(true);
    }
    // And is back on its wall the moment she starts over.
    spiders.reset();
    spiders.step(start, DT);
    expect(s.placed).toBe(true);
    expect(s.up).toEqual([0, 0, -1]);
    expect(high).toBeGreaterThan(SPIRE.max[1]);
  });

  it('has a block on its roof to turn up onto, flush with the tower’s own walls', () => {
    expect(KEEP.min[1]).toBe(SPIRE.max[1]);
    expect(KEEP.max[0]).toBe(SPIRE.max[0]); expect(KEEP.max[2]).toBe(SPIRE.max[2]);
    // High enough for the whole turn, and a top broad enough to stand on.
    expect(KEEP.max[1] - KEEP.min[1]).toBeGreaterThan(RIDE + TURN_IN + LEAD);
    expect(KEEP.max[0] - KEEP.min[0]).toBeGreaterThan(2 * FEET[2][0]);
    const probe = blockProbe(world), hit = probe([34, SPIRE.max[1] + 20, 34], [0, -1, 0], 40);
    expect(hit!.point[1]).toBe(KEEP.max[1]);
  });
});
