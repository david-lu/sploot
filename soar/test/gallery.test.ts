import { describe, expect, it } from 'vitest';
import { GAP, HUB, RAMP, RISE, ROOF, SLAB, SPIRE, START, galleryCast, galleryWorld, hub, slabMesh, slabs, stations } from '../src/gallery';
import { Mechs } from '../src/mech';
import { Gunners, type Kind, type Target } from '../src/npcs';
import { WALKABLE_Y } from '../src/world';

const DT = 1 / 120;

describe('the rogues’ gallery', () => {
  const at = stations(), world = galleryWorld(at), cast = galleryCast(at), middle = hub();
  const centre = (b: { min: number[]; max: number[] }) => [(b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2];
  /** Her, standing this far out from the middle of the middle platform toward a station. */
  const stood = (s: (typeof at)[number], out: number): Target => ({ pos: [s.out[0] * out, middle.max[1] + 1, s.out[1] * out], vel: [0, 0, 0], mode: 'ground' });

  it('puts a different kind of enemy on each side of her: the mech, the marksmen, the soldiers and the jetpack pair', () => {
    expect(at.map(s => s.side).sort()).toEqual(['Ahead', 'Behind', 'Left', 'Right']);
    const by = (side: string) => at.find(s => s.side === side)!;
    // The mech is the one she's looking at as she starts.
    expect(by('Ahead')).toMatchObject({ mech: true, kinds: [] });
    expect(by('Ahead').out[0] * Math.sin(START.yaw) + by('Ahead').out[1] * Math.cos(START.yaw)).toBeCloseTo(1, 9);
    expect(new Set(by('Right').kinds)).toEqual(new Set<Kind>(['marksman']));
    expect(by('Left')).toMatchObject({ kinds: ['rifle', 'rifle'], jetpack: true });
    // Every weapon a regular soldier carries is on the soldiers' platform.
    expect([...by('Behind').kinds].sort()).toEqual(['blade', 'grenadier', 'rifle', 'rocket', 'shotgun']);
    // (Her right is -x: she faces +z with +x on her left.)
    expect(by('Right').out).toEqual([-1, 0]);
    expect(by('Left').out).toEqual([1, 0]);
  });

  it('stands her on a high platform in the middle with the others right beside it', () => {
    expect(centre(middle)).toEqual([0, 0]);
    expect(middle.max[0] - middle.min[0]).toBe(HUB);
    expect(START.pos).toEqual([0, middle.max[1], 0]);
    expect(world.spawn).toBe(START);
    expect(world.blocks).toContain(world.blocks.find(b => b.kind === 'tower' && b.max[1] === middle.max[1]));
    for (const s of at) {
      expect(world.blocks).toContain(s.roof);
      expect(middle.max[1] - s.roof.max[1]).toBe(RISE);
      expect(s.roof.max[1] - s.roof.min[1]).toBe(SLAB);
      // Across a short gap on its own side, square on to the middle.
      const [x, z] = centre(s.roof);
      expect(x * s.out[0] + z * s.out[1]).toBe(HUB / 2 + GAP + ROOF / 2);
      expect(Math.abs(x * s.out[1] - z * s.out[0])).toBe(0);
      // Nobody on it is more than 50 m from where she starts.
      expect(Math.hypot(x, z) + 7).toBeLessThan(50);
    }
    // Nothing of the city within reach, and no updraft to blow her about over it.
    for (const b of world.blocks) if (b !== world.blocks[0] && !at.some(s => s.roof === b)) expect(Math.hypot(...centre(b) as [number, number])).toBeGreaterThan(1400);
    for (const u of world.updrafts) expect(Math.hypot(u.points[0].pos[0], u.points[0].pos[2])).toBeGreaterThan(1400);
  });

  it('builds it of flat slabs: decks on columns, and two walls for cover on each platform clear of the way in', () => {
    const all = slabs(at);
    expect(all.filter(x => x.part === 'hub').length).toBe(1);
    expect(all.filter(x => x.part === 'deck').length).toBe(at.length);
    expect(all.filter(x => x.part === 'column').length).toBe(at.length + 1);
    expect(all.filter(x => x.part === 'cover').length).toBe(at.length * 2);
    expect(all.filter(x => x.part === 'post').length).toBe(at.length * 2);
    // And the spider tank's tower with the block on its roof, the tower's top the roof the physics keeps for it.
    expect(all.filter(x => x.part === 'spire').map(x => x.roof)).toEqual([SPIRE]);
    expect(all.filter(x => x.part === 'keep').length).toBe(1);
    expect(all.find(x => x.part === 'spire')!.centre[1] + all.find(x => x.part === 'spire')!.size[1] / 2).toBe(SPIRE.max[1]);
    for (const s of at) {
      // The deck is the roof the physics keeps for its crew.
      const deck = all.find(x => x.roof === s.roof)!;
      expect(deck.centre[1] + deck.size[1] / 2).toBe(s.roof.max[1]);
      const [rx, rz] = centre(s.roof);
      for (const w of all.filter(x => x.part === 'cover' && Math.hypot(x.centre[0] - rx, x.centre[2] - rz) < ROOF / 2)) {
        const { vertices } = slabMesh(w);
        let low = Infinity, high = -Infinity;
        for (let i = 0; i < 8; i++) {
          const x = vertices[i * 3], y = vertices[i * 3 + 1], z = vertices[i * 3 + 2];
          low = Math.min(low, y); high = Math.max(high, y);
          // On the deck, and well off the line from the middle to the deck's middle.
          expect(x).toBeGreaterThan(s.roof.min[0]); expect(x).toBeLessThan(s.roof.max[0]);
          expect(z).toBeGreaterThan(s.roof.min[2]); expect(z).toBeLessThan(s.roof.max[2]);
          expect(Math.abs(x * s.out[1] - z * s.out[0])).toBeGreaterThan(8);
        }
        expect(low).toBeCloseTo(s.roof.max[1], 6);
        expect(high - low).toBeGreaterThan(2);
      }
    }
    // A box's triangles all face outward: each one's normal points away from the box's middle.
    const one = all.find(x => x.part === 'ramp')!, { vertices, indices } = slabMesh(one);
    expect(indices.length).toBe(36);
    for (let t = 0; t < 12; t++) {
      const [a, b, c] = [0, 1, 2].map(k => [0, 1, 2].map(j => vertices[indices[t * 3 + k] * 3 + j]));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      expect(n[0] * (a[0] - one.centre[0]) + n[1] * (a[1] - one.centre[1]) + n[2] * (a[2] - one.centre[2])).toBeGreaterThan(0);
    }
  });

  it('joins the middle to each platform with a ramp she can walk: its top meets both edges', () => {
    const all = slabs(at);
    for (const s of at) {
      const [rx, rz] = centre(s.roof);
      const ramp = all.find(x => x.part === 'ramp' && Math.hypot(x.centre[0] - rx, x.centre[2] - rz) < ROOF)!;
      expect(ramp.size[0]).toBe(RAMP);
      // Shallow enough to stand on.
      expect(Math.cos(ramp.pitch!)).toBeGreaterThan(WALKABLE_Y + 0.05);
      // Its top face's four corners: the upper two on the middle's edge at its height, the lower two just inside
      // the platform's edge and just under its top.
      const { vertices } = slabMesh(ramp), top = [2, 3, 6, 7].map(i => [vertices[i * 3], vertices[i * 3 + 1], vertices[i * 3 + 2]]);
      const along = (p: number[]) => p[0] * s.out[0] + p[2] * s.out[1], across = (p: number[]) => p[0] * s.out[1] - p[2] * s.out[0];
      const edge = HUB / 2, upper = top.filter(p => along(p) < edge + GAP / 2), lower = top.filter(p => along(p) >= edge + GAP / 2);
      expect(upper.length).toBe(2);
      for (const p of upper) { expect(along(p)).toBeCloseTo(edge, 5); expect(p[1]).toBeCloseTo(middle.max[1], 5); }
      for (const p of lower) {
        expect(along(p)).toBeGreaterThan(edge + GAP); expect(along(p)).toBeLessThan(edge + GAP + 1);
        expect(p[1]).toBeLessThan(s.roof.max[1]); expect(p[1]).toBeGreaterThan(s.roof.max[1] - 0.5);
      }
      for (const p of top) expect(Math.abs(across(p))).toBeCloseTo(RAMP / 2, 5);
    }
  });

  it('posts exactly the crews asked for, and stands the mech on its platform from the start', () => {
    const g = new Gunners(world, 0, 23, 60, cast.posts), m = new Mechs(g, undefined, undefined, cast.mechs);
    expect(g.gunners.length).toBe(at.reduce((n, s) => n + s.kinds.length, 0));
    // (Every platform is a post, the mech's own with nobody on it, so its floor is kept solid from the middle. So
    // is the spider tank's tower, which no crew holds.)
    expect(g.rooftops.size).toBe(at.length + 1);
    expect(g.rooftops.get(SPIRE)).toEqual([]);
    expect(cast.spiders.map(x => x.block)).toEqual([SPIRE]);
    expect(m.mechs.length).toBe(1);
    for (const s of at) {
      const team = g.rooftops.get(s.roof) ?? [];
      expect(team.map(x => x.kind)).toEqual([...s.kinds]);
      expect(team.filter(x => x.jetpack).length).toBe(s.jetpack ? 1 : 0);
      for (const x of team) {
        expect(x.pos[1]).toBe(s.roof.max[1]);
        expect(Math.abs(x.pos[0] - centre(s.roof)[0])).toBeLessThan(ROOF / 2 - 8);
        expect(Math.abs(x.pos[2] - centre(s.roof)[1])).toBeLessThan(ROOF / 2 - 8);
      }
      for (const a of team) for (const b of team) if (a !== b) expect(Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2])).toBeGreaterThan(3);
      const walkers = m.mechs.filter(x => x.block === s.roof);
      expect(walkers.length).toBe(s.mech ? 1 : 0);
      for (const w of walkers) {
        // On the deck, facing the middle, and nearer it than 35 m from where she starts.
        expect(w.placed).toBe(true);
        expect(w.pos[1]).toBe(s.roof.max[1]);
        expect(Math.sin(w.yaw) * -w.pos[0] + Math.cos(w.yaw) * -w.pos[2]).toBeCloseTo(Math.hypot(w.pos[0], w.pos[2]), 6);
        expect(Math.hypot(w.pos[0], w.pos[2])).toBeLessThan(35);
        expect(Math.abs(w.pos[0] - centre(s.roof)[0])).toBeLessThan(ROOF / 2 - 5);
        expect(Math.abs(w.pos[2] - centre(s.roof)[1])).toBeLessThan(ROOF / 2 - 5);
      }
    }
    // And it's there again the moment she starts over.
    m.step({ pos: [0, 900, 0], vel: [0, 0, 0], mode: 'flying' }, DT);
    m.reset();
    expect(m.mechs.every(x => x.placed)).toBe(true);
  });

  it('hides her in the middle of the middle platform, and shows her to a side from its edge', () => {
    const g = new Gunners(world, 0, 23, 60, cast.posts), m = new Mechs(g, undefined, undefined, cast.mechs);
    const before = g.gunners.map(x => [...x.pos]);
    // Where she starts: nobody below has a line to her.
    for (let k = 0; k < 8 * 120; k++) { g.step(stood(at[0], 0), DT); m.step(stood(at[0], 0), DT); }
    expect(g.gunners.some(x => x.hostile)).toBe(false);
    expect(m.mechs.some(x => x.hostile)).toBe(false);
    // At the marksmen's edge they take her on, and charge.
    const snipers = at.find(s => s.kinds[0] === 'marksman')!, there = stood(snipers, HUB / 2 - 1), team = g.rooftops.get(snipers.roof)!;
    for (let k = 0; k < 6 * 120; k++) g.step(there, DT);
    expect(team.some(x => x.hostile && x.aim > 0.3)).toBe(true);
    // At the mech's edge, the mech does.
    const walker = at.find(s => s.mech)!;
    for (let k = 0; k < 8 * 120; k++) m.step(stood(walker, HUB / 2 - 1), DT);
    expect(m.mechs[0].hostile).toBe(true);
    // And a reset puts every soldier back where it began.
    g.reset();
    g.gunners.forEach((x, i) => x.pos.forEach((v, k) => expect(v).toBeCloseTo(before[i][k], 6)));
    expect(g.gunners.every(x => !x.hostile && x.down === 0)).toBe(true);
  });
});
