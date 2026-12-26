import { describe, expect, it } from 'vitest';
import { SPACING, SurfaceNav, type Climber } from '../src/spiderNav';
import { blockProbe } from '../src/spider';
import type { Block, Vec3, World } from '../src/world';
import { empty } from './helpers';

const roof: Block = { kind: 'rock', min: [-20, 0, -20], max: [20, 60, 20] };
/** A block as high as a wall on the roof, off to one side. */
const wall: Block = { kind: 'rock', min: [8, 60, -9], max: [16, 72, 9] };
/** A shelf on the roof, too low and narrow to turn up onto. */
const sill: Block = { kind: 'rock', min: [-16, 60, -16], max: [-14, 61.2, 0] };
const world: World = { ...empty, blocks: [roof, wall, sill], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
const agent: Climber = { ride: 1.126, step: 0.8, fold: 0.2, open: 25, speed: 3.2, cross: 1.25 };

function built() {
  const nav = new SurfaceNav([-26, 20, -26], [26, 84, 26], agent);
  const ray = blockProbe(world);
  let rounds = 0;
  while (!nav.ready) { nav.build(ray, 300); rounds++; }
  return { nav, rounds };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('the spider tank’s map of its building', () => {
  const { nav, rounds } = built();

  it('is built a few hundred rays at a time, of places on every face it could stand on', () => {
    expect(rounds).toBeGreaterThan(5);
    expect(nav.rays).toBeLessThan(15000);
    const faces = new Map<string, number>();
    for (let i = 0; i < nav.size; i++) {
      const key = nav.n[i].map(v => Math.round(v)).join(',');
      faces.set(key, (faces.get(key) ?? 0) + 1);
    }
    // The roof and its four walls, and the block's top and walls. Nothing underneath anything.
    for (const k of ['0,1,0', '1,0,0', '-1,0,0', '0,0,1', '0,0,-1']) expect(faces.get(k)).toBeGreaterThan(10);
    expect([...faces.keys()].every(k => k.split(',')[1] !== '-1')).toBe(true);
    // A SPACING clear of every edge, with the whole face round it.
    for (let i = 0; i < nav.size; i++) {
      const [x, y, z] = nav.p[i];
      if (nav.n[i][1] > 0.9 && y === 60) {
        expect(Math.max(Math.abs(x), Math.abs(z))).toBeLessThan(20 - SPACING + 1e-6);
        // Not on the sill, nor right beside it.
        expect(x >= -16 - SPACING && x <= -14 + SPACING && z >= -16 - SPACING && z <= SPACING).toBe(false);
      }
    }
  });

  it('joins places on a face by walks, and across folds where two faces meet', () => {
    let walks = 0, folds = 0;
    for (let i = 0; i < nav.size; i++) for (const f of nav.folds[i]) f ? folds++ : walks++;
    expect(walks).toBeGreaterThan(folds * 4);
    expect(folds).toBeGreaterThan(20);
  });

  it('finds the way from a wall up over the edge, across the roof and up onto the block', () => {
    const start = nav.nearest([0, 50, 20], [0, 0, 1]), goal = nav.nearest([12, 72, 0], [0, 1, 0]);
    expect(start).toBeGreaterThanOrEqual(0); expect(goal).toBeGreaterThanOrEqual(0);
    let reached = Infinity;
    const search = nav.explore(start, 120, 0, (id, cost) => { if (id === goal) { reached = cost; return true; } });
    const route = search.route(goal);
    expect(route[0]).toBe(start); expect(route.at(-1)).toBe(goal);
    // Wall, roof, the block's wall, its top: three folds on the way.
    const faces = route.map(id => nav.n[id]).filter((n, k, all) => k === 0 || dot(n, all[k - 1]) < 0.9);
    expect(faces).toHaveLength(4);
    expect(faces[0]).toEqual([0, 0, 1]);
    expect(faces[1][1]).toBe(1); expect(faces[3][1]).toBe(1);
    expect(faces[2][1]).toBe(0);
    expect(nav.p[route[route.indexOf(route.find(id => nav.n[id] === faces[3])!)]][1]).toBe(72);
    // Nearly as short as the straight line along the faces.
    expect(reached).toBeLessThan(60);
  });

  it('goes round a place it has failed to get to, for a while', () => {
    const start = nav.nearest([0, 60, 0], [0, 1, 0]), goal = nav.nearest([0, 60, 14], [0, 1, 0]);
    const way = () => { const s = nav.explore(start, 60, 5, id => id === goal); return s.route(goal); };
    const first = way(), middle = first[Math.floor(first.length / 2)];
    nav.avoid(middle, 0);
    expect(way()).not.toContain(middle);
  });
});
