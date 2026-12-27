import { describe, expect, it } from 'vitest';
import { ARENA, BODY, DECK, GAP, HUB, POSTS, RAMP, RISE, ROOM, SLAB, SPAWNS, START, WALLS, galleryWorld, hub, mechSpots, slabMesh, slabs, spiderSpots } from '../src/gallery';
import { MECH_APART, Mechs } from '../src/mech';
import { SPIDER_APART, Spiders } from '../src/spider';
import { Gunners, type Gunner, type Kind, type Target } from '../src/npcs';
import { WALKABLE_Y, type World } from '../src/world';

const DT = 1 / 120;

describe('the rogues’ gallery', () => {
  const world = galleryWorld(), middle = hub();
  const centre = (b: { min: number[]; max: number[] }) => [(b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2];
  /** The same with the enemies' platform's body as a box too (in the game it's solid by its slabs), for a tank to cling to. */
  const bodied: World = { ...world, bottom: undefined, blocks: [...world.blocks, BODY] };
  /** Her, standing this far out toward the enemies' platform from the middle of hers. */
  const stood = (out: number): Target => ({ pos: [0, middle.max[1] + 1, out], vel: [0, 0, 0], mode: 'ground' });
  const edge = stood(HUB / 2 - 1), inMiddle = stood(0);
  /** Turn soldiers her way: they only notice her in front of them. */
  const face = (t: Target, ns: readonly Gunner[]) => { for (const n of ns) { n.yaw = n.face = Math.atan2(t.pos[0] - n.pos[0], t.pos[2] - n.pos[2]); n.turn = 0; n.wait = 10; } };
  const step = (g: Gunners, m: Mechs | null, t: Spiders | null, her: Target, seconds: number) => {
    for (let k = 0; k < seconds * 120; k++) { g.step(her, DT); m?.step(her, DT); t?.step(her, DT); }
  };

  it('stands her on a high platform with the enemies’ platform below it, straight ahead', () => {
    expect(centre(middle)).toEqual([0, 0]);
    expect(middle.max[0] - middle.min[0]).toBe(HUB);
    expect(START.pos).toEqual([0, middle.max[1], 0]);
    expect(world.spawn).toBe(START);
    expect(world.blocks.slice(0, 2)).toEqual([middle, DECK]);
    expect(middle.max[1] - DECK.max[1]).toBe(RISE);
    expect(DECK.max[1] - DECK.min[1]).toBe(SLAB);
    expect(DECK.max[0] - DECK.min[0]).toBe(ARENA);
    // In front of her as she starts (she faces +z), across a short gap.
    expect(centre(DECK)[0]).toBe(0);
    expect(Math.sin(START.yaw)).toBeCloseTo(0, 9);
    expect(Math.cos(START.yaw)).toBeCloseTo(1, 9);
    expect(DECK.min[2] - middle.max[2]).toBe(GAP);
    // The body is the deck carried all the way down.
    expect([BODY.min[0], BODY.min[2], ...BODY.max]).toEqual([DECK.min[0], DECK.min[2], ...DECK.max]);
    expect(BODY.min[1]).toBeLessThan(DECK.min[1] - 100);
    // Nothing of the city within reach, and no updraft to blow her about over it.
    for (const b of world.blocks.slice(2)) expect(Math.hypot(...centre(b) as [number, number])).toBeGreaterThan(1400);
    for (const u of world.updrafts) expect(Math.hypot(u.points[0].pos[0], u.points[0].pos[2])).toBeGreaterThan(1400);
  });

  it('builds it of flat slabs: her deck on a column, theirs on a body as broad, and walls for cover clear of the way in', () => {
    const all = slabs(), one = (part: string) => all.filter(x => x.part === part);
    expect(one('hub').length).toBe(1);
    expect(one('column').length).toBe(1);
    expect(one('ramp').length).toBe(1);
    expect(one('post').length).toBe(2);
    expect(one('cover').length).toBe(WALLS.length);
    // The deck and the body are the roofs the physics keeps for the soldiers and the spider tanks.
    const [deck] = one('deck'), [body] = one('body');
    expect(deck.roof).toBe(DECK);
    expect(body.roof).toBe(BODY);
    expect(deck.centre[1] + deck.size[1] / 2).toBe(DECK.max[1]);
    // The body meets the deck's underside flush, and is as broad: one wall from the deck's edge down.
    expect(body.centre[1] + body.size[1] / 2).toBe(DECK.min[1]);
    expect(body.centre[1] - body.size[1] / 2).toBe(BODY.min[1]);
    expect([body.size[0], body.size[2], body.centre[0], body.centre[2]]).toEqual([deck.size[0], deck.size[2], deck.centre[0], deck.centre[2]]);
    for (const w of one('cover')) {
      const { vertices } = slabMesh(w);
      let low = Infinity, high = -Infinity;
      for (let i = 0; i < 8; i++) {
        const x = vertices[i * 3], y = vertices[i * 3 + 1], z = vertices[i * 3 + 2];
        low = Math.min(low, y); high = Math.max(high, y);
        // On the deck, and well off the line from her to the deck's middle.
        expect(x).toBeGreaterThan(DECK.min[0]); expect(x).toBeLessThan(DECK.max[0]);
        expect(z).toBeGreaterThan(DECK.min[2]); expect(z).toBeLessThan(DECK.max[2]);
        expect(Math.abs(x)).toBeGreaterThan(8);
      }
      expect(low).toBeCloseTo(DECK.max[1], 6);
      expect(high - low).toBeGreaterThan(2);
    }
    // A box's triangles all face outward: each one's normal points away from the box's middle.
    const ramp = one('ramp')[0], { vertices, indices } = slabMesh(ramp);
    expect(indices.length).toBe(36);
    for (let t = 0; t < 12; t++) {
      const [a, b, c] = [0, 1, 2].map(k => [0, 1, 2].map(j => vertices[indices[t * 3 + k] * 3 + j]));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      expect(n[0] * (a[0] - ramp.centre[0]) + n[1] * (a[1] - ramp.centre[1]) + n[2] * (a[2] - ramp.centre[2])).toBeGreaterThan(0);
    }
  });

  it('joins her platform to theirs with a ramp she can walk: its top meets both edges', () => {
    const ramp = slabs().find(x => x.part === 'ramp')!;
    expect(ramp.size[0]).toBe(RAMP);
    // Shallow enough to stand on.
    expect(Math.cos(ramp.pitch!)).toBeGreaterThan(WALKABLE_Y + 0.05);
    // Its top face's four corners: the upper two on her platform's edge at its height, the lower two just inside
    // the deck's edge and just under its top.
    const { vertices } = slabMesh(ramp), top = [2, 3, 6, 7].map(i => [vertices[i * 3], vertices[i * 3 + 1], vertices[i * 3 + 2]]);
    const brink = HUB / 2, upper = top.filter(p => p[2] < brink + GAP / 2), lower = top.filter(p => p[2] >= brink + GAP / 2);
    expect(upper.length).toBe(2);
    for (const p of upper) { expect(p[2]).toBeCloseTo(brink, 5); expect(p[1]).toBeCloseTo(middle.max[1], 5); }
    for (const p of lower) {
      expect(p[2]).toBeGreaterThan(brink + GAP); expect(p[2]).toBeLessThan(brink + GAP + 1);
      expect(p[1]).toBeLessThan(DECK.max[1]); expect(p[1]).toBeGreaterThan(DECK.max[1] - 0.5);
    }
    for (const p of top) expect(Math.abs(p[0])).toBeCloseTo(RAMP / 2, 5);
  });

  it('starts empty, with the deck and the body as posts so their floors and walls are kept solid', () => {
    const g = new Gunners(world, 0, 23, 60, POSTS), m = new Mechs(g, undefined, undefined, []), t = new Spiders(g, []);
    expect(g.gunners.length + m.mechs.length + t.spiders.length).toBe(0);
    expect([...g.rooftops.keys()]).toEqual([DECK, BODY]);
  });

  it('has one of every kind to ask for, and places for each machine well clear of each other', () => {
    expect(SPAWNS.filter(x => x.mech).length).toBe(1);
    expect(SPAWNS.filter(x => x.spider).length).toBe(1);
    expect(new Set(SPAWNS.filter(x => x.kind && !x.jetpack).map(x => x.kind))).toEqual(new Set<Kind>(['marksman', 'rifle', 'shotgun', 'grenadier', 'rocket', 'blade']));
    expect(SPAWNS.filter(x => x.jetpack).map(x => x.kind)).toEqual(['rifle']);
    // (One to a number key, 1 to 9.)
    expect(SPAWNS.length).toBeLessThanOrEqual(9);
    const stands = mechSpots(), clings = spiderSpots();
    expect(stands.length).toBe(ROOM.mechs);
    expect(clings.length).toBe(ROOM.spiders);
    for (const a of stands) {
      // On the deck, facing her, clear of its edges and of the cover.
      expect(a.block).toBe(DECK);
      expect(a.pos![1]).toBe(DECK.max[1]);
      expect(Math.abs(a.pos![0] - centre(DECK)[0])).toBeLessThan(ARENA / 2 - 3);
      expect(Math.abs(a.pos![2] - centre(DECK)[1])).toBeLessThan(ARENA / 2 - 3);
      expect(Math.cos(a.yaw!)).toBeCloseTo(-1, 9);
      for (const [along, across] of WALLS) expect(Math.hypot(a.pos![0] - across, a.pos![2] - centre(DECK)[1] - along)).toBeGreaterThan(5);
      for (const b of stands) if (a !== b) expect(Math.hypot(a.pos![0] - b.pos![0], a.pos![2] - b.pos![2])).toBeGreaterThan(MECH_APART + 2);
    }
    for (const a of clings) {
      // Flat against a wall of the body, below the deck's top, and headed up it.
      expect(a.block).toBe(BODY);
      expect(a.pos[1]).toBeLessThan(BODY.max[1]);
      const wall = [a.pos[0] === BODY.min[0], a.pos[0] === BODY.max[0], a.pos[2] === BODY.min[2], a.pos[2] === BODY.max[2]].filter(Boolean).length;
      expect(wall).toBe(1);
      expect(a.up[1]).toBe(0);
      expect(a.up[0] * a.fwd![0] + a.up[1] * a.fwd![1] + a.up[2] * a.fwd![2]).toBeCloseTo(0, 9);
      // (Not under the ramp, where it would come up into it.)
      if (a.up[2] === -1 && a.pos[1] > DECK.max[1] - 8) expect(Math.abs(a.pos[0])).toBeGreaterThan(RAMP / 2 + 3);
      for (const b of clings) if (a !== b) expect(Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2])).toBeGreaterThan(SPIDER_APART + 1);
    }
  });

  it('posts soldiers of any kind to the deck, clear of each other, until it is full; they hold off till she shows herself at the edge', () => {
    const g = new Gunners(world, 0, 23, 60, POSTS), team = g.rooftops.get(DECK)!;
    const blade = g.post(DECK, 'blade')!, marksman = g.post(DECK, 'marksman')!, jet = g.post(DECK, 'rifle', true)!;
    expect([blade.kind, marksman.kind, jet.kind, jet.jetpack]).toEqual(['blade', 'marksman', 'rifle', true]);
    expect(team).toEqual([blade, marksman, jet]);
    // (Not to a roof that isn't a post.)
    expect(g.post({ kind: 'rock', min: [500, 0, 500], max: [530, 100, 530] }, 'rifle')).toBeNull();
    // From the middle of hers nobody below has a line to her; at its front edge they take her on.
    step(g, null, null, inMiddle, 8);
    expect(g.gunners.some(x => x.hostile)).toBe(false);
    face(edge, [marksman]);
    step(g, null, null, edge, 6);
    expect(marksman.hostile).toBe(true);
    // Filled: every one on the deck, clear of every other as they were stood, and then no more.
    g.clear();
    let n = 0;
    while (g.post(DECK, 'rifle') && n++ < 99);
    expect(team.length).toBeGreaterThan(24);
    expect(team.length).toBeLessThanOrEqual(ROOM.soldiers);
    expect(g.room(DECK)).toBeNull();
    for (const a of team) {
      expect(a.pos[1]).toBe(DECK.max[1]);
      expect(Math.abs(a.pos[0] - centre(DECK)[0])).toBeLessThan(ARENA / 2 - 2);
      expect(Math.abs(a.pos[2] - centre(DECK)[1])).toBeLessThan(ARENA / 2 - 2);
      for (const b of team) if (a !== b) expect(Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2])).toBeGreaterThan(3);
    }
    // And they're all there again when she starts over.
    const count = g.gunners.length;
    g.reset();
    expect(g.gunners.length).toBe(count);
  });

  it('stands a mech on the deck facing her and sets a spider tank on the body; from her middle neither sees her, from the edge both come for her', () => {
    const g = new Gunners(bodied, 0, 23, 60, POSTS), m = new Mechs(g, undefined, undefined, []), t = new Spiders(g, []);
    const mech = m.add(mechSpots()[0]), tank = t.add(spiderSpots()[0]);
    step(g, m, t, inMiddle, 6);
    expect(mech.placed && tank.placed).toBe(true);
    expect(mech.pos[1]).toBe(DECK.max[1]);
    expect(mech.hostile).toBe(false);
    // (It patrols, and only notices her in front of it: it may have to turn her way first.)
    for (let k = 0; k < 25 * 120 && !mech.hostile; k++) { g.step(edge, DT); m.step(edge, DT); t.step(edge, DT); }
    expect(mech.hostile).toBe(true);
    expect(tank.walked).toBeGreaterThan(2);
  });

  it('takes every enemy away, leaves the deck to be posted to again, and stays clear when she starts over', () => {
    const g = new Gunners(bodied, 0, 23, 60, POSTS), m = new Mechs(g, undefined, undefined, []), t = new Spiders(g, []);
    m.add(mechSpots()[0]); t.add(spiderSpots()[0]); g.post(DECK, 'rocket'); g.post(DECK, 'grenadier');
    step(g, m, t, edge, 4);
    g.clear(); m.clear(); t.clear();
    expect(g.gunners.length + m.mechs.length + t.spiders.length).toBe(0);
    expect(g.bolts.length + g.missiles.length + g.shells.length).toBe(0);
    expect([...g.rooftops.keys()]).toEqual([DECK, BODY]);
    expect([...g.rooftops.values()].every(team => team.length === 0)).toBe(true);
    // Nothing to step, and nothing comes back.
    step(g, m, t, edge, 1);
    g.reset(); m.reset(); t.reset();
    expect(g.gunners.length + m.mechs.length + t.spiders.length).toBe(0);
    // One of each, alone, and those are what a fresh start brings back.
    const mech = m.add(mechSpots()[0]), tank = t.add(spiderSpots()[0]), blade = g.post(DECK, 'blade')!;
    step(g, m, t, edge, 4);
    g.reset(); m.reset(); t.reset();
    expect([g.gunners, m.mechs, t.spiders]).toEqual([[blade], [mech], [tank]]);
  });

  it('keeps its machines out of each other: mechs on the deck, and tanks on the body, stop short of one another', () => {
    const g = new Gunners(bodied, 0, 23, 60, POSTS), m = new Mechs(g, undefined, undefined, []), t = new Spiders(g, []);
    for (const spot of mechSpots()) m.add(spot);
    for (const spot of spiderSpots()) t.add(spot);
    let mechs = Infinity, tanks = Infinity;
    for (let k = 0; k < 40 * 120; k++) {
      g.step(edge, DT); m.step(edge, DT); t.step(edge, DT);
      if (k % 12) continue;
      for (const a of m.mechs) for (const b of m.mechs) if (a !== b) mechs = Math.min(mechs, Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]));
      for (const a of t.spiders) for (const b of t.spiders) if (a !== b && a.placed && b.placed) tanks = Math.min(tanks, Math.hypot(a.centre[0] - b.centre[0], a.centre[1] - b.centre[1], a.centre[2] - b.centre[2]));
    }
    expect(m.mechs.every(a => a.placed)).toBe(true);
    expect(t.spiders.every(a => a.placed)).toBe(true);
    // (They did move.)
    expect(m.mechs.reduce((sum, a) => sum + a.walked, 0)).toBeGreaterThan(5);
    expect(t.spiders.reduce((sum, a) => sum + a.walked, 0)).toBeGreaterThan(20);
    expect(mechs).toBeGreaterThanOrEqual(MECH_APART - 1e-6);
    expect(tanks).toBeGreaterThanOrEqual(SPIDER_APART - 1e-6);
  });
});
