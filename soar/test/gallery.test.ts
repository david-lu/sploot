import { describe, expect, it } from 'vitest';
import { GAP, PERCH, RAMP, RISE, ROOF, SLAB, galleryCast, galleryWorld, slabMesh, slabs, stations } from '../src/gallery';
import { WALKABLE_Y } from '../src/world';
import { Mechs } from '../src/mech';
import { GUNNER_RANGE, Gunners, type Kind, type Target } from '../src/npcs';

const DT = 1 / 120;

describe('the rogues’ gallery', () => {
  const at = stations(), world = galleryWorld(at), cast = galleryCast(at);
  const middle = (b: { min: number[]; max: number[] }) => [(b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2];

  it('has a station for every kind of soldier, one for the mech, and one for the lot', () => {
    const alone = at.filter(s => new Set(s.kinds).size === 1 && !s.mech).map(s => s.kinds[0]);
    for (const kind of ['rifle', 'shotgun', 'marksman', 'grenadier', 'rocket', 'blade'] as Kind[]) expect(alone).toContain(kind);
    expect(at.some(s => s.mech && !s.kinds.length)).toBe(true);
    expect(at.some(s => s.jetpack && !s.mech)).toBe(true);
    expect(at.some(s => s.mech && new Set(s.kinds).size === 6)).toBe(true);
    // (The number keys reach them all.)
    expect(at.length).toBeLessThanOrEqual(9);
  });

  it('keeps the stations out of each other’s sight', () => {
    for (const a of at) for (const b of at) {
      if (a === b) continue;
      const [ax, az] = middle(a.roof), [bx, bz] = middle(b.roof), [px, pz] = middle(b.perch);
      expect(Math.hypot(ax - bx, az - bz)).toBeGreaterThan(GUNNER_RANGE + 150);
      expect(Math.hypot(ax - px, az - pz)).toBeGreaterThan(GUNNER_RANGE + 60);
    }
  });

  it('starts her close: a short ramp from the enemies, none of them more than 40 m off', () => {
    for (const s of at) {
      const [rx, rz] = middle(s.roof), [x, , z] = s.start.pos;
      // (From where she stands, 2 m in from the perch's edge, to the far side of the crew's ring.)
      expect(Math.hypot(rx - x, rz - z) - (PERCH / 2 - 2) + 7).toBeLessThan(35);
    }
  });

  it('starts her on a perch above each roof, across a gap, facing it', () => {
    for (const s of at) {
      const gap = Math.max(s.roof.min[0] - s.perch.max[0], s.perch.min[0] - s.roof.max[0], s.roof.min[2] - s.perch.max[2], s.perch.min[2] - s.roof.max[2]);
      expect(gap).toBeGreaterThan(GAP - 2);
      expect(gap).toBeLessThan(GAP + 2);
      expect(s.perch.max[1] - s.roof.max[1]).toBe(RISE);
      const [rx, rz] = middle(s.roof), [x, , z] = s.start.pos;
      const to = Math.hypot(rx - x, rz - z);
      expect(Math.sin(s.start.yaw) * (rx - x) + Math.cos(s.start.yaw) * (rz - z)).toBeCloseTo(to, 3);
      expect(world.blocks).toContain(s.perch);
      expect(world.blocks).toContain(s.roof);
    }
    expect(world.spawn).toBe(at[0].start);
    // Nothing of the city within reach of the ring, and no updraft to blow her about over it.
    for (const b of world.blocks) if (!at.some(s => s.roof === b || s.perch === b)) expect(Math.hypot(...middle(b) as [number, number])).toBeGreaterThan(1400);
    for (const u of world.updrafts) expect(Math.hypot(u.points[0].pos[0], u.points[0].pos[2])).toBeGreaterThan(1400);
  });

  it('builds each station as flat slabs: a deck and a perch on columns, and two walls for cover clear of the middle', () => {
    const all = slabs(at);
    expect(all.filter(x => x.part === 'deck').length).toBe(at.length);
    expect(all.filter(x => x.part === 'perch').length).toBe(at.length);
    expect(all.filter(x => x.part === 'column').length).toBe(at.length * 2);
    expect(all.filter(x => x.part === 'cover').length).toBe(at.length * 2);
    for (const s of at) {
      // Thin enough that the city draws no building in the box, and the deck is the roof the physics keeps for its crew.
      expect(s.roof.max[1] - s.roof.min[1]).toBe(SLAB);
      const deck = all.find(x => x.roof === s.roof)!;
      expect(deck.centre[1] + deck.size[1] / 2).toBe(s.roof.max[1]);
      const [rx, rz] = middle(s.roof), [px, , pz] = s.start.pos;
      for (const w of all.filter(x => x.part === 'cover' && Math.hypot(x.centre[0] - rx, x.centre[2] - rz) < ROOF / 2)) {
        const { vertices } = slabMesh(w);
        let low = Infinity, high = -Infinity;
        for (let i = 0; i < 8; i++) {
          const x = vertices[i * 3], y = vertices[i * 3 + 1], z = vertices[i * 3 + 2];
          low = Math.min(low, y); high = Math.max(high, y);
          // On the deck, and well off the line from the perch to the deck's middle.
          expect(x).toBeGreaterThan(s.roof.min[0]); expect(x).toBeLessThan(s.roof.max[0]);
          expect(z).toBeGreaterThan(s.roof.min[2]); expect(z).toBeLessThan(s.roof.max[2]);
          const ux = Math.sin(s.start.yaw), uz = Math.cos(s.start.yaw);
          expect(Math.abs((x - px) * uz - (z - pz) * ux)).toBeGreaterThan(8);
        }
        expect(low).toBeCloseTo(s.roof.max[1], 6);
        expect(high - low).toBeGreaterThan(2);
      }
    }
    // A box's triangles all face outward: each one's normal points away from the box's middle.
    const one = all.find(x => x.part === 'cover')!, { vertices, indices } = slabMesh(one);
    expect(indices.length).toBe(36);
    for (let t = 0; t < 12; t++) {
      const [a, b, c] = [0, 1, 2].map(k => [0, 1, 2].map(j => vertices[indices[t * 3 + k] * 3 + j]));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      expect(n[0] * (a[0] - one.centre[0]) + n[1] * (a[1] - one.centre[1]) + n[2] * (a[2] - one.centre[2])).toBeGreaterThan(0);
    }
  });

  it('joins each perch to its deck with a ramp she can walk: its top meets both edges, square to them', () => {
    const all = slabs(at);
    for (const s of at) {
      // The perch is square on to its deck: the way across runs along one axis.
      const ux = Math.sin(s.start.yaw), uz = Math.cos(s.start.yaw);
      expect(Math.min(Math.abs(ux), Math.abs(uz))).toBeLessThan(1e-9);
      const [rx, rz] = middle(s.roof), [px, , pz] = s.start.pos;
      const ramp = all.find(x => x.part === 'ramp' && Math.hypot(x.centre[0] - rx, x.centre[2] - rz) < ROOF)!;
      expect(ramp.size[0]).toBe(RAMP);
      // Shallow enough to stand on.
      expect(Math.cos(ramp.pitch!)).toBeGreaterThan(WALKABLE_Y + 0.05);
      // Its top face's four corners: the upper two on the perch's edge at the perch's height, the lower two just
      // inside the deck's edge and just under its top.
      const { vertices } = slabMesh(ramp), top = [2, 3, 6, 7].map(i => [vertices[i * 3], vertices[i * 3 + 1], vertices[i * 3 + 2]]);
      const along = (p: number[]) => (p[0] - px) * ux + (p[2] - pz) * uz, across = (p: number[]) => (p[0] - px) * uz - (p[2] - pz) * ux;
      const edge = PERCH / 2, upper = top.filter(p => along(p) < edge + GAP / 2), lower = top.filter(p => along(p) >= edge + GAP / 2);
      expect(upper.length).toBe(2);
      for (const p of upper) { expect(along(p)).toBeCloseTo(edge, 6); expect(p[1]).toBeCloseTo(s.perch.max[1], 6); }
      for (const p of lower) {
        expect(along(p)).toBeGreaterThan(edge + GAP); expect(along(p)).toBeLessThan(edge + GAP + 1);
        expect(p[1]).toBeLessThan(s.roof.max[1]); expect(p[1]).toBeGreaterThan(s.roof.max[1] - 0.4);
      }
      for (const p of top) expect(Math.abs(across(p))).toBeCloseTo(RAMP / 2, 6);
    }
  });

  it('posts exactly the crews asked for, and a mech where one is', () => {
    const g = new Gunners(world, 0, 23, 60, cast.posts), m = new Mechs(g, undefined, undefined, cast.mechs);
    expect(g.gunners.length).toBe(at.reduce((n, s) => n + s.kinds.length, 0));
    // (Every station's roof is a post, the mech's own with nobody on it, so its floor is kept solid from the perch.)
    expect(g.rooftops.size).toBe(at.length);
    for (const s of at) {
      const team = g.rooftops.get(s.roof) ?? [];
      expect(team.map(x => x.kind)).toEqual([...s.kinds]);
      expect(team.filter(x => x.jetpack).length).toBe(s.jetpack ? 1 : 0);
      for (const x of team) {
        expect(x.pos[1]).toBe(s.roof.max[1]);
        expect(x.pos[0]).toBeGreaterThan(s.roof.min[0] + 10);
        expect(x.pos[0]).toBeLessThan(s.roof.max[0] - 10);
      }
      for (const a of team) for (const b of team) if (a !== b) expect(Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2])).toBeGreaterThan(3);
      const walkers = m.mechs.filter(x => x.block === s.roof);
      expect(walkers.length).toBe(s.mech ? 1 : 0);
      for (const w of walkers) {
        // There from the start, on the deck, clear of the crew, facing the perch; and again after a reset.
        expect(w.placed).toBe(true);
        expect(w.pos[1]).toBe(s.roof.max[1]);
        for (const x of team) expect(Math.hypot(x.pos[0] - w.pos[0], x.pos[2] - w.pos[2])).toBeGreaterThan(4);
        const [px, , pz] = s.start.pos;
        expect(Math.sin(w.yaw) * (px - w.pos[0]) + Math.cos(w.yaw) * (pz - w.pos[2])).toBeGreaterThan(10);
        expect(Math.abs(w.pos[0] - (s.roof.min[0] + s.roof.max[0]) / 2)).toBeLessThan(ROOF / 2 - 5);
        expect(Math.abs(w.pos[2] - (s.roof.min[2] + s.roof.max[2]) / 2)).toBeLessThan(ROOF / 2 - 5);
      }
    }
    m.step({ pos: [0, 900, 0], vel: [0, 0, 0], mode: 'flying' }, DT);
    m.reset();
    expect(m.mechs.every(x => x.placed)).toBe(true);
    {
    }
  });

  it('wakes only the station she is at, and puts it back as it was', () => {
    const g = new Gunners(world, 0, 23, 60, cast.posts);
    const s = at.find(x => x.kinds[0] === 'rifle' && !x.mech)!;
    const [px, , pz] = s.start.pos;
    const before = g.gunners.map(x => [...x.pos]);
    // (At the perch's edge, where main.ts puts her.)
    const out = (s.perch.max[0] - s.perch.min[0]) / 2 - 2;
    const target: Target = { pos: [px + Math.sin(s.start.yaw) * out, s.perch.max[1] + 1, pz + Math.cos(s.start.yaw) * out], vel: [0, 0, 0], mode: 'ground' };
    for (let k = 0; k < 20 * 120; k++) g.step(target, DT);
    const here = g.rooftops.get(s.roof)!;
    expect(here.some(x => x.hostile)).toBe(true);
    expect(g.fired).toBeGreaterThan(0);
    for (const x of g.gunners) if (!here.includes(x)) { expect(x.hostile).toBe(false); expect(x.detection).toBe(0); }
    g.reset();
    g.gunners.forEach((x, i) => x.pos.forEach((v, k) => expect(v).toBeCloseTo(before[i][k], 6)));
    expect(g.gunners.every(x => !x.hostile && x.down === 0)).toBe(true);
  });
});
