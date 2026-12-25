import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { courseGeometry, courseWorld } from '../src/course';
import { CitySolid, type SolidPiece } from '../src/solid';
import { CELL, NavGrid, SOLDIER, blockProbe, landingTime, leapAt, solidProbe, type NavProbe, type Route } from '../src/nav';
import type { Block, Vec3, World } from '../src/world';
import { empty } from './helpers';

/** Search until every tile the route could use has been sampled. */
function route(nav: NavGrid, from: Vec3, to: Vec3): Route | null {
  for (let tries = 0; tries < 100; tries++) {
    const search = nav.search(from, to);
    if (search === null) return null;
    if (search) {
      while (!search.run(200));
      if (!search.route!.pending) return search.route;
    }
    nav.settle();
  }
  throw new Error('The grid never settled');
}
const leaps = (r: Route) => r.steps.filter(s => s.leap).map(s => s.leap!);

describe('navigation in the movement park', () => {
  let world: World, nav: NavGrid;
  beforeAll(async () => {
    await CitySolid.ready;
    world = courseWorld(courseGeometry());
    nav = new NavGrid(solidProbe(world.solid!));
  });

  it('walks up the stair set and over the funbox without a hop', () => {
    for (const [from, to] of [[[-8.5, 0, -6], [-8.5, 2.1, 4]], [[0, 0, -4], [0, 1.1, 4.5]]] as [Vec3, Vec3][]) {
      const r = route(nav, from, to)!;
      expect(r.complete).toBe(true);
      expect(leaps(r)).toHaveLength(0);
      expect(r.steps.at(-1)!.pos[1]).toBeCloseTo(to[1], 1);
      // A straight run at 4.6 m/s, give or take the climb.
      expect(r.cost).toBeLessThan(Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) / SOLDIER.speed + 0.5);
    }
  });

  it('leaps the two gaps between the three rooftops, and onto one from the paving', () => {
    const across = route(nav, [-10, 1.5, -17.5], [8.5, 1.5, -17.5])!;
    expect(across.complete).toBe(true);
    expect(leaps(across)).toHaveLength(2);
    for (const leap of leaps(across)) {
      expect(leap.from[1]).toBeCloseTo(1.5, 2);
      expect(leap.to[1]).toBeCloseTo(1.5, 2);
      // Over the gap, not through the floor: the arc rises, then comes down on the far side.
      expect(leapAt(leap, leap.time / 2)[1]).toBeGreaterThan(1.8);
      expect(Math.hypot(leap.to[0] - leap.from[0], leap.to[2] - leap.from[2]) / leap.time).toBeLessThanOrEqual(SOLDIER.leapSpeed + 1e-6);
    }
    const up = route(nav, [-10, 0, -10], [-10, 1.5, -17.5])!;
    expect(up.complete).toBe(true);
    expect(leaps(up)).toHaveLength(1);
    expect(leaps(up)[0].to[1] - leaps(up)[0].from[1]).toBeCloseTo(1.5, 2);
  });

  it('drops off a ledge it could never climb, and says so when asked to go up', () => {
    const down = route(nav, [-8.5, 5.5, 17], [-8.5, 0, 8])!;
    expect(down.complete).toBe(true);
    const [drop] = leaps(down);
    expect(drop.from[1] - drop.to[1]).toBeCloseTo(5.5, 1);
    // A longer fall takes longer to shake off.
    expect(landingTime(drop)).toBeGreaterThan(landingTime(leaps(route(nav, [-10, 1.5, -17.5], [8.5, 1.5, -17.5])!)[0]));
    const up = route(nav, [-8.5, 0, 8], [-8.5, 5.5, 17])!;
    expect(up.complete).toBe(false);
    // As near as it can get: the foot of the wall.
    expect(up.steps.at(-1)!.pos[1]).toBeCloseTo(0, 1);
    expect(up.steps.at(-1)!.pos[2]).toBeGreaterThan(10);
  });

  it('only stands where the whole body fits with floor all round', () => {
    nav.settle();
    const solid = world.solid!;
    let cells = 0;
    for (const [x, y, z] of nav.cellsNear([0, 0, 0], 40)) {
      cells++;
      expect(solid.roomFor!(x, y + SOLDIER.step + 0.02, z, SOLDIER.height - SOLDIER.step, SOLDIER.radius)).toBe(true);
      for (const [dx, dz] of [[CELL, 0], [-CELL, 0], [0, CELL], [0, -CELL]]) {
        const floor = solid.floorBelow(x + dx, y + SOLDIER.step, z + dz);
        expect(floor).not.toBeNull();
        expect(y - floor!).toBeLessThanOrEqual(SOLDIER.step + 1e-3);
      }
    }
    expect(cells).toBeGreaterThan(5000);
  });

  it('spreads a search over several calls and counts swept arcs against each', () => {
    expect(route(nav, [30, 0, -15], [-30, 0, 60])!.complete).toBe(true);
    const search = nav.search([30, 0, -15], [-30, 0, 60])!;
    let calls = 1;
    while (!search.run(100)) calls++;
    expect(calls).toBeGreaterThan(3);
    expect(search.route!.complete).toBe(true);
  });
});

describe('navigation over plain blocks', () => {
  const roof: Block = { kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] };
  const town: World = { ...empty, blocks: [roof], spawn: { pos: [5000, 0, 5000], yaw: 0 } };

  it('keeps a stride in from the edge of a roof and a body clear of a wall on it', () => {
    const wall: Block = { kind: 'rock', min: [-1, 60, -6], max: [1, 64, 6] };
    const nav = new NavGrid(blockProbe({ ...town, blocks: [roof, wall] }));
    nav.at(0, 60, 10); nav.at(-10, 60, -10); nav.at(10, 60, -10); nav.at(-10, 60, 10);
    nav.settle();
    let cells = 0;
    for (const [x, y, z] of nav.cellsNear([0, 60, 0], 30)) {
      if (y !== 60) continue;
      cells++;
      expect(Math.max(Math.abs(x), Math.abs(z))).toBeLessThanOrEqual(15 - CELL);
      if (Math.abs(z) < 6) expect(Math.abs(x)).toBeGreaterThanOrEqual(1 + SOLDIER.radius);
    }
    expect(cells).toBeGreaterThan(2500);
    // Straight across is through the wall. The route goes round its end.
    expect(nav.walkable([-8, 60, 0], [8, 60, 0])).toBe(false);
    const r = route(nav, [-8, 60, 0], [8, 60, 0])!;
    expect(r.complete).toBe(true);
    expect(leaps(r)).toHaveLength(0);
    expect(Math.max(...r.steps.map(s => Math.abs(s.pos[2])))).toBeGreaterThan(6);
    expect(r.steps.at(-1)!.pos).toEqual([8, 60, 0]);
  });

  it('hops onto a crate and off a roof onto the one below, but not up again', () => {
    const crate: Block = { kind: 'rock', min: [4, 60, -3], max: [8, 62, 3] };
    const low: Block = { kind: 'rock', min: [17, 0, -15], max: [45, 52, 15] };
    const nav = new NavGrid(blockProbe({ ...town, blocks: [roof, crate, low] }));
    const onto = route(nav, [0, 60, 0], [6, 62, 0])!;
    expect(onto.complete).toBe(true);
    expect(leaps(onto).map(l => l.to[1] - l.from[1])).toEqual([2]);
    // Too close to the face for a plain hop: up it first, then over the lip.
    const [climb] = leaps(onto);
    expect(climb.ease).toBe(2);
    expect(leapAt(climb, climb.time * 0.3)[0] - climb.from[0]).toBeLessThan(0.2 * (climb.to[0] - climb.from[0]));
    const down = route(nav, [0, 60, 8], [30, 52, 8])!;
    expect(down.complete).toBe(true);
    expect(leaps(down).map(l => l.to[1] - l.from[1])).toEqual([-8]);
    expect(route(nav, [30, 52, 8], [0, 60, 8])!.complete).toBe(false);
  });

  it('finds a floor on the seam between two layers of tiles, however the physics rounds its height', () => {
    // A deck 3 m thick with its top at 160 m, which is where one layer of tiles ends and the next begins. As
    // measured in the gallery: a ray from the upper layer's start finds the top a hair under 160, one from the
    // lower layer's finds it at 160 exactly, and the hollow inside offers a second "floor" at 157.
    const probe: NavProbe = {
      enter: () => true,
      surfaces(x, z, top, bottom, out) {
        if (Math.abs(x) > 20 || Math.abs(z) > 20) return;
        const seen = top > 170 ? 159.99999809265137 : 160;
        if (seen <= top && seen > bottom) out.push(seen, 1);
        if (157 <= top && 157 > bottom) out.push(157, 1);
      },
      fits: () => true,
      clear: () => true,
    };
    const nav = new NavGrid(probe);
    const across = route(nav, [-8, 160, 0], [8, 160, 0])!;
    expect(across.complete).toBe(true);
    for (const s of across.steps) expect(s.pos[1]).toBeCloseTo(160, 4);
    expect(nav.at(5, 160, 5)).toBeGreaterThanOrEqual(0);
    expect(nav.pos(nav.nearest(5.2, 160, 5.1, 2, 2.5))[1]).toBeCloseTo(160, 4);
    // It comes down onto the top, not into the hollow under it.
    expect(nav.pos(nav.below(5, 175, 5, 16))[1]).toBeCloseTo(160, 4);
  });

  it('samples again where the collision has changed', async () => {
    await CitySolid.ready;
    const slab: SolidPiece = {
      centre: [0, 100, 0], reach: 30,
      mesh: () => ({ vertices: new Float32Array([-20, 100, -20, 20, 100, -20, 20, 100, 20, -20, 100, 20]), indices: new Uint32Array([0, 2, 1, 2, 0, 3]) }),
    };
    const solid = new CitySolid([slab]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], true);
    const nav = new NavGrid(solidProbe(solid));
    solid.onChange = (min, max) => nav.invalidate(min, max);
    expect(leaps(route(nav, [-8, 100, 0], [8, 100, 0])!)).toHaveLength(0);
    expect(nav.walkable([-8, 100, 0], [8, 100, 0])).toBe(true);
    const dropped = nav.dropped;
    // Cargo arrives across the way.
    const remove = solid.addRoofProp([0, 100, 0], [2, 5, 12], 0);
    expect(nav.dropped).toBeGreaterThan(dropped);
    const round = route(nav, [-8, 100, 0], [8, 100, 0])!;
    expect(round.complete).toBe(true);
    expect(Math.max(...round.steps.map(s => Math.abs(s.pos[2])))).toBeGreaterThan(6);
    remove();
    // Each look asks for the next tile it's missing.
    let straight = nav.walkable([-8, 100, 0], [8, 100, 0]);
    expect(straight).toBeUndefined();
    for (let k = 0; k < 20 && straight === undefined; k++) { nav.settle(); straight = nav.walkable([-8, 100, 0], [8, 100, 0]); }
    expect(straight).toBe(true);
  });
});
