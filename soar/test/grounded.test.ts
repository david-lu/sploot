import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { CitySolid, type SolidPiece } from '../src/solid';
import { GIRTH, Gunners } from '../src/npcs';
import { GUNNER_HEIGHT } from '../src/figureSize';
import type { Vec3, World } from '../src/world';
import { DT, world } from './helpers';

/** A hollow box of walls, as a storey's would be: `half` m each way from (cx, cz), from y0 to y1. */
function box(cx: number, cz: number, y0: number, y1: number, half = 10): SolidPiece {
  const v: number[] = [], idx: number[] = [];
  for (const y of [y0, y1]) for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) v.push(cx + x * half, y, cz + z * half);
  for (const [a, b, c, d] of [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) idx.push(a, b, c, a, c, d);
  return { centre: [cx, (y0 + y1) / 2, cz], reach: Math.hypot(half, half, (y1 - y0) / 2), mesh: () => ({ vertices: new Float32Array(v), indices: new Uint32Array(idx) }) };
}

describe('gunners on the walls', () => {
  beforeAll(async () => { await CitySolid.ready; });

  it.each([
    { where: 'beyond a container', x: 65, height: 5 },
    { where: 'beyond a low chest', x: 65, height: 0.8 },
    { where: 'directly above a container', x: 6, height: 5 },
  ])('stays on clear roof when she vanishes in the sky $where', ({ x, height }) => {
    const solid = new CitySolid([box(0, 0, 0, 100, 15)]);
    onTestFinished(() => solid.rapier.free());
    const w: World = { ...world, blocks: [{ kind: 'rock', min: [-15, 0, -15], max: [15, 100, 15] }],
      solid, spawn: { pos: [5000, 0, 5000], yaw: 0 } };
    const g = new Gunners(w), n = g.gunners[0];
    solid.addRoofProp([6, 100, 0], [3, height, 6], 0);
    solid.focus([0, 100, 0], true);
    n.detection = 1;
    n.look = 0;
    const t = { pos: [x, 200, 0] as Vec3, vel: [0, 0, 0] as Vec3, mode: 'flying' };
    g.step(t, DT);
    expect(n.hostile).toBe(true);
    t.pos = [-65, 400, 0];
    const run = (seconds: number) => {
      for (let k = 0; k < 120 * seconds; k++) {
        g.step(t, DT);
        expect(n.pos[1]).toBeCloseTo(100);
        expect(solid.canStand(n.pos[0], n.pos[1], n.pos[2], GUNNER_HEIGHT, GIRTH)).toBe(true);
      }
    };
    run(5);
    expect(n.speed).toBe(0);
    if (x === 6) {
      // There's no place to stand directly below her. Stop nearby to scan.
      expect(Math.hypot(n.pos[0] - x, n.pos[2])).toBeLessThan(4);
    } else {
      expect(n.pos[0]).toBeCloseTo(13.8);
      expect(n.pos[2]).toBeCloseTo(0);
    }
    // It goes on to look from other places, and those are places it can stand too.
    const first = [...n.pos];
    let furthest = 0;
    for (let k = 0; k < 20; k++) { run(1); furthest = Math.max(furthest, Math.hypot(n.pos[0] - first[0], n.pos[2] - first[2])); }
    expect(furthest).toBeGreaterThan(2);
  });

  it('one whose building is not in yet is nowhere (not drawn, not shooting); once its walls are in, a whole crew is on them, none in the air', () => {
    // (A big building, 60 m square, its walls' top at 100: its box says 90.)
    const s = new CitySolid([box(0, 0, 0, 100, 30)]);
    const w: World = { ...world, blocks: [{ kind: 'rock', min: [-30, 0, -30], max: [30, 90, 30] }], updrafts: [], bottom: -90, solid: s, spawn: { pos: [5000, 0, 5000], yaw: 0 } };
    const g = new Gunners(w);
    g.onWalls = true;
    expect(g.gunners.length).toBeGreaterThan(1);
    const her = { pos: [120, 130, 0] as Vec3, vel: [0, 0, 0] as Vec3, mode: 'flying' };
    // (Her near it, but its walls not yet in the physics.)
    for (let k = 0; k < 120 * 3; k++) g.step(her, DT);
    for (const n of g.gunners) expect(g.grounded(n)).toBe(false);
    expect(g.fired + g.launched).toBe(0);
    expect(g.executable([0, 110, -40], [0, -5, 40])).toBeNull();
    // (Now they are.)
    s.focus(her.pos, true);
    for (let k = 0; k < 120 * 3; k++) g.step(her, DT);
    for (const n of g.gunners) {
      expect(g.grounded(n)).toBe(true);
      // (On the walls' top, with the floor right under its feet.)
      expect(n.pos[1]).toBeCloseTo(100, 1);
      expect(s.floorBelow(n.pos[0], n.pos[1] + 1, n.pos[2])).toBeCloseTo(n.pos[1], 1);
    }
    for (const a of g.gunners) for (const b of g.gunners) if (a !== b) {
      const gap = Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]);
      expect(gap).toBeGreaterThan(3);
      expect(gap).toBeLessThan(9);
    }

    // Reset discards old footing and retries immediately on the loaded roof.
    g.reset();
    for (const n of g.gunners) expect(g.grounded(n)).toBe(false);
    g.step(her, DT);
    for (const n of g.gunners) {
      expect(g.grounded(n)).toBe(true);
      expect(n.pos[1]).toBeCloseTo(100, 1);
    }
  });

  it('put on a lower storey before the top was in, one is put up on top once it is', () => {
    const lower = box(0, 0, 0, 60, 30), upper = box(0, 0, 60, 100, 30);
    // (Only the lower storey's in at first: the upper one's centre is out of reach.)
    const s = new CitySolid([lower, { ...upper, centre: [0, 5000, 0] }]);
    const w: World = { ...world, blocks: [{ kind: 'rock', min: [-30, 0, -30], max: [30, 90, 30] }], updrafts: [], bottom: -90, solid: s, spawn: { pos: [5000, 0, 5000], yaw: 0 } };
    const g = new Gunners(w);
    g.onWalls = true;
    s.focus([120, 60, 0], true);
    const her = { pos: [120, 130, 0] as Vec3, vel: [0, 0, 0] as Vec3, mode: 'crashed' };
    for (let k = 0; k < 120 * 2; k++) g.step(her, DT);
    expect(g.gunners[0].pos[1]).toBeCloseTo(60, 1);
    // (The upper storey comes in.)
    const s2 = s as unknown as { pieces: SolidPiece[] };
    s2.pieces[1] = upper;
    s.focus([120, 60, 0], true);
    for (let k = 0; k < 120 * 4; k++) g.step(her, DT);
    for (const n of g.gunners) expect(n.pos[1]).toBeCloseTo(100, 1);
  });
});
