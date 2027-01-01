import { describe, expect, it } from 'vitest';
import { BOTTOM, blockBelow, makeWorld } from '../src/world';
import { avenues, CITY_RADIUS, cityRings } from '../src/capital';
import { fittingBounds, keepInstallations, serviceRoof } from '../src/roofLayout';
import { bedHeight, bedOffset, stationSize } from '../src/roofConcrete';
import { towerProfile } from '../src/towerProfiles';
import { skylineLayout } from '../src/skyline';
import { RuinCity, inCut, inCut3, keepRuins, layoutLineup, layoutRuins, ruinKinds, subtractRects, type RuinBox } from '../src/ruins';
import { kindGeometry } from '../src/ruinMeshes';

const CITY = { half: 2400, cloud: BOTTOM - 60, floor: BOTTOM - 200, launch: { size: 20, top: 600 } };
const box = (x: number, z: number, w: number, d: number, y0: number, y1: number): RuinBox =>
  ({ min: [x - w / 2, y0, z - d / 2], max: [x + w / 2, y1, z + d / 2] });

describe('ruin generator', () => {
  it('gives the same building for the same seed and boxes, and another for another seed', () => {
    const make = (seed: number) => {
      const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
      c.add(seed, [box(0, 0, 40, 30, CITY.floor, 260), box(0, 0, 24, 20, 260, 340), box(70, 0, 30, 30, CITY.floor, 220)]);
      return JSON.stringify({ s: c.sections, b: c.blocks });
    };
    expect(make(5)).toBe(make(5));
    expect(make(5)).not.toBe(make(6));
  });

  it('caps a box that another stands on, so its roof round the upper one is somewhere to stand', () => {
    const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
    const roofs = c.add(3, [box(0, 0, 60, 60, CITY.floor, 200), box(0, 0, 24, 24, 200, 320)], { setbacks: false });
    const podium = roofs.filter((b) => Math.abs(b.max[1] - 200) < 8);
    expect(podium.length).toBeGreaterThan(0);
    // The upper tower's own footprint is carved out of the podium's deck.
    for (const p of podium) expect(p.max[0] <= -12 || p.min[0] >= 12 || p.max[2] <= -12 || p.min[2] >= 12).toBe(true);
    // The upper one has a top of its own, whole or broken into steps.
    expect(roofs.some((b) => b.max[1] > 290)).toBe(true);
  });

  it('spirals ledges up a stack of slabs, each body a storey of them, open only where the next slab leaves it', () => {
    const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
    const roofs = c.add(9, [box(0, 0, 32, 28, CITY.floor, 330)], { style: 'brutalist', plan: 'rect', family: 0, top: 'head', setbacks: false, lobby: false });
    // Below the head, a ledge every slab (12 m), turning to a new side each time.
    const ledges = roofs.filter((b) => b.max[1] < 300).sort((a, b) => a.max[1] - b.max[1]);
    expect(ledges.length).toBeGreaterThan(20);
    const middles = ledges.slice(0, 4).map((b) => [Math.sign(Math.round((b.min[0] + b.max[0]) / 2)), Math.sign(Math.round((b.min[2] + b.max[2]) / 2))].join());
    expect(new Set(middles).size).toBe(4);
    // None under the head: its foot covers the top slab.
    const head = c.sections.find((s) => c.kinds[s.kind].crown === 'head')!;
    expect(ledges.every((b) => b.max[1] < head.pos[1] - 0.5)).toBe(true);
  });

  it('only reaches a crown out where the neighbours leave room for it', () => {
    // Pairs of sleek towers 6 m apart: no saucers or halos between them.
    const crowns = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((seed) => {
      const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
      c.add(seed, [box(-18, 0, 30, 30, CITY.floor, 300), box(18, 0, 30, 30, CITY.floor, 300)], { style: 'scifi', plan: 'chamfer', bridges: 0 });
      return c.sections.map((s) => c.kinds[s.kind].crown).filter(Boolean);
    });
    expect(crowns.length).toBeGreaterThan(0);
    expect(crowns.every((k) => k !== 'saucer' && k !== 'halo')).toBe(true);
  });

  it('subtracts holes from a rect without overlap or loss', () => {
    const parts = subtractRects({ x0: 0, z0: 0, x1: 10, z1: 10 }, [{ x0: 3, z0: 3, x1: 6, z1: 6 }]);
    const area = parts.reduce((a, r) => a + (r.x1 - r.x0) * (r.z1 - r.z0), 0);
    expect(area).toBeCloseTo(100 - 9);
  });
});

describe('ruined city layout', () => {
  const { plan, blocks } = layoutRuins(7, CITY);
  // (The same city with none built of blocks: every family's whole repertoire, as before the kit's blocks.)
  const families = layoutRuins(7, { ...CITY, kit: 0 }).plan;

  it('fits the rings between open avenues and keeps the centre at least twice as tall across seeds', () => {
    const options = { ...CITY, launch: { size: 28, top: 1280 } };
    for (const seed of [1, 2, 7, 10, 501, 8128]) {
      const lots = cityRings(seed, CITY_RADIUS, options), roads = avenues(seed);
      expect(lots.every(l => l.radius < CITY_RADIUS)).toBe(true);
      expect(new Set(lots.map(l => Math.round(l.radius / 220))).size).toBe(5);
      expect(new Set(lots.map(l => Math.max(...l.boxes.map(b => b.max[1])))).size).toBeGreaterThan(30);
      let clearance = Infinity;
      for (const lot of lots) for (const b of lot.boxes) {
        expect(b.max[1]).toBeGreaterThan(b.min[1]);
        expect(b.max[1] - options.floor).toBeLessThanOrEqual((options.launch.top - options.floor) / 2);
        for (const road of roads) {
          const a = lot.angle - road;
          if (Math.cos(a) < 0) continue;
          for (const x of [b.min[0], b.max[0]]) for (const z of [b.min[2], b.max[2]]) {
            const distance = x * Math.cos(a) + (lot.radius + z) * Math.sin(a);
            clearance = Math.min(clearance, Math.abs(distance));
          }
        }
      }
      expect(clearance).toBeGreaterThan(55);
    }
  });

  it('keeps the seeded scatter outside a clear circuit beyond the perimeter', () => {
    const out = plan.buildings.filter(b => Math.hypot(b.x, b.z) > CITY_RADIUS);
    expect(out.length).toBeGreaterThan(100);
    expect(out.every(b => Math.hypot(b.x, b.z) >= CITY_RADIUS + 160)).toBe(true);
    const distant = (b: { x: number; z: number }) => Math.hypot(b.x, b.z) > 2100;
    const positions = (b: { x: number; z: number }) => [b.x, b.z];
    expect(out.filter(distant).map(positions)).toEqual(families.buildings.filter(distant).map(positions));
  });

  it('keeps rotated landing rectangles inside their section and clear of the launch run', () => {
    const gear = plan.roofSites!.flatMap(site => site.props).filter(p => p.foot[1] === CITY.launch.top);
    expect(gear.every(p => Math.hypot(p.foot[0], p.foot[2]) > 6)).toBe(true);
    let checked = 0;
    for (const sec of plan.sections) {
      if (Number.isInteger(sec.turn)) continue;
      const a = sec.turn * Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
      const [w, , d] = plan.kinds[sec.kind].size;
      for (const deck of sec.roofs ?? []) {
        for (const x of [deck.min[0], deck.max[0]]) for (const z of [deck.min[2], deck.max[2]]) {
          const u = x - sec.pos[0], v = z - sec.pos[2];
          expect(Math.abs(c * u - s * v)).toBeLessThanOrEqual(w * sec.scale[0] / 2 + 1e-6);
          expect(Math.abs(s * u + c * v)).toBeLessThanOrEqual(d * sec.scale[2] / 2 + 1e-6);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(150);
  });

  it('is half brutalist, half sci-fi', () => {
    const brutal = plan.buildings.filter((b) => b.style === 'brutalist').length;
    expect(plan.buildings.length).toBeGreaterThan(100);
    expect(brutal / plan.buildings.length).toBeGreaterThan(0.38);
    expect(brutal / plan.buildings.length).toBeLessThan(0.62);
  });

  it('has plenty of roofs to stand on, some buildings with several', () => {
    const big = blocks.filter((b) => b.max[0] - b.min[0] >= 8 && b.max[2] - b.min[2] >= 8);
    expect(big.length).toBeGreaterThan(300);
    for (const b of blocks) {
      expect(b.min[1]).toBeLessThan(b.max[1]);
      for (const v of [...b.min, ...b.max]) expect(Number.isFinite(v)).toBe(true);
    }
    const damaged = plan.sections.filter(s => plan.kinds[s.kind].blocks && plan.kinds[s.kind].cuts);
    expect(damaged.length).toBeGreaterThan(20);
    expect(damaged.filter(s => (s.roofs?.length ?? 0) > 1).length).toBeGreaterThan(10);
  });

  it('uses every role of the kit, and every crown', () => {
    const roles = new Set(families.sections.map((s) => families.kinds[s.kind].role));
    for (const r of ['body', 'breach', 'lobby', 'cap', 'crown', 'broken', 'bridge', 'ring']) expect(roles).toContain(r);
    // The lineup explicitly requests each crown, independently of the distribution in a random city.
    const lineup = layoutLineup(7, CITY).plan;
    const crowns = new Set(lineup.sections.map(s => lineup.kinds[s.kind].crown));
    for (const c of ['head', 'frame', 'bunker', 'stepped', 'louvre', 'saucer', 'prongs', 'halo', 'spire', 'wedge', 'crest', 'mitre', 'horns', 'flare']) expect(crowns).toContain(c);
    const systems = new Set(families.sections.map((s) => families.kinds[s.kind].system));
    for (const f of ['jenga', 'monolith', 'outrigger', 'slot', 'obelisk', 'ringed', 'podded']) expect(systems).toContain(f);
  });

  it('instances procedural towers in the game and reserves unique kinds for cuts', () => {
    const towers = plan.sections.filter(s => plan.kinds[s.kind].role === 'block');
    expect(towers.length).toBeGreaterThan(plan.buildings.length * 0.9);
    const intact = towers.filter(s => !plan.kinds[s.kind].cuts);
    expect(new Set(intact.map(s => s.kind)).size).toBeLessThan(intact.length);
    expect(intact.every(s => plan.kinds[s.kind].blocks!.length > 1)).toBe(true);
    expect(intact.some(s => s.roofs && s.roofs.length > 1)).toBe(true);
  });

  it('gives landing rings decks of their own', () => {
    const rings = families.sections.filter((s) => families.kinds[s.kind].role === 'ring');
    expect(rings.length).toBeGreaterThan(4);
    expect(rings.filter((s) => s.roofs?.length).length).toBeGreaterThan(rings.length / 2);
  });

  it('stands the spire whole at the middle, its head\'s roof the first tower block, at the top', () => {
    const parts = plan.sections.filter((s) => plan.kinds[s.kind].role === 'launch');
    expect(new Set(parts.map((s) => plan.kinds[s.kind].part))).toEqual(new Set(['foot', 'podium', 'shaft', 'head']));
    expect(parts.every((s) => s.pos[0] === 0 && s.pos[2] === 0 && !plan.kinds[s.kind].cuts)).toBe(true);
    const top = blocks.find((b) => b.kind === 'tower')!;
    expect(top.max[1]).toBe(600);
    expect(top.min[0] < 0 && top.max[0] > 0 && top.min[2] < 0 && top.max[2] > 0).toBe(true);
    // (Each part stood on the last, foot to roof.)
    const ys = parts.map((s) => s.pos[1]);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
  });

  it('builds the base from separate towers at varied heights and keeps each support narrow', () => {
    const towers = plan.buildings.slice(1).filter(b => Math.hypot(b.x, b.z) < 11 * CITY.launch.size);
    expect(towers.length).toBeGreaterThan(20);
    expect(new Set(towers.map(b => b.top)).size).toBeGreaterThan(10);
    const spire = plan.kinds.filter(k => k.role === 'launch').flatMap(k => k.blocks ?? []);
    expect(Math.max(...spire.map(b => Math.min(b.w, b.d)))).toBeLessThan(6 * CITY.launch.size);
  });

  it('can be cut down to some buildings, keeping only their blocks', () => {
    const kept = keepRuins(plan, (b) => Math.hypot(b.x, b.z) > 1500);
    expect(kept.plan.buildings.length).toBeGreaterThan(0);
    expect(kept.plan.buildings.length).toBeLessThan(plan.buildings.length);
    expect(kept.plan.sections.every((s) => kept.plan.buildings[s.building])).toBe(true);
  });

  it('is what makeWorld gives with ruins on, and the old city stays the default', () => {
    const world = makeWorld(undefined, { ruins: true }), city = world.ruins!;
    const [spire] = city.buildings;
    const wards = city.buildings.filter(b => Math.hypot(b.x - spire.x, b.z - spire.z) <= CITY_RADIUS).slice(1);
    const damaged = new Set(city.sections.filter(s => s.column && city.kinds[s.kind].cuts).map(s => city.buildings[s.building]));
    const outer = city.buildings.filter(b => Math.hypot(b.x - spire.x, b.z - spire.z) > CITY_RADIUS);
    // The scatter is centred on the starting roof. A different roof
    // changes the peripheral lots slightly around the 2,064 baseline.
    expect(city.buildings.length / 2064).toBeCloseTo(0.7, 2);
    let neighbours = 0, similar = 0;
    for (const [i, a] of outer.entries()) for (let j = 0; j < i; j++) {
      const b = outer[j];
      if ((a.x - b.x) ** 2 + (a.z - b.z) ** 2 >= 300 ** 2) continue;
      neighbours++;
      if (Math.abs(a.top - b.top) < 0.1 * Math.max(a.top, b.top)) similar++;
    }
    expect(similar / neighbours).toBeLessThan(0.05);
    // Sample empty space as well as neighbours. A cluster of low roofs
    // should still have a visible landmark within a glide.
    let largestGap = 0, landmarkGap = 0;
    for (let x = -7500; x <= 7500; x += 500) for (let z = -7500; z <= 7500; z += 500) {
      if (Math.hypot(x - spire.x, z - spire.z) < 1700) continue;
      let nearest = Infinity, landmark = Infinity;
      for (const b of city.buildings) {
        const d2 = (x - b.x) ** 2 + (z - b.z) ** 2;
        nearest = Math.min(nearest, d2);
        if (b.top > 180) landmark = Math.min(landmark, d2);
      }
      largestGap = Math.max(largestGap, Math.sqrt(nearest));
      landmarkGap = Math.max(landmarkGap, Math.sqrt(landmark));
    }
    expect(largestGap).toBeLessThan(650);
    expect(landmarkGap).toBeLessThan(950);
    expect(wards.filter(b => damaged.has(b)).length).toBeGreaterThan(wards.length * 0.55);
    expect(outer.filter(b => damaged.has(b)).length).toBeGreaterThan(outer.length * 0.45);
    expect(damaged.has(city.buildings[0])).toBe(false);
    expect(city.buildings[0].top).toBeGreaterThanOrEqual(2 * Math.max(...wards.map(b => b.top)));
    // The outskirts continue through the starting view at the same density.
    // No requirement to flank the player or to leave an empty central strip.
    const { yaw } = world.spawn;
    expect(world.spawn.pos[1]).toBeGreaterThan(550);
    const ahead = outer.filter(b => {
      const along = b.x * Math.sin(yaw) + b.z * Math.cos(yaw);
      const across = b.x * Math.cos(yaw) - b.z * Math.sin(yaw);
      return along > 0 && along < 4000 && Math.abs(across) < 0.7 * along;
    });
    expect(ahead.length).toBeGreaterThan(60);
    expect(ahead.some(b => b.top < 90)).toBe(true);
    expect(ahead.some(b => b.top > 400 && Math.hypot(b.x, b.z) > 1500)).toBe(true);
    const arms = city.sections.filter(s => s.building === 0 && s.turn !== 0);
    expect(new Set(arms.map(s => s.scale[1])).size).toBe(3);
    expect(new Set(arms.map(s => s.kind)).size).toBe(1);
    expect(makeWorld(7).ruins).toBeUndefined();
  });

  it('distributes a finite skyline across all bearings without reusing towers', () => {
    const stacks = Array.from({ length: 400 }, () => []);
    const tops = stacks.map((_, i) => 150 + i);
    const placed = skylineLayout(stacks, tops);
    expect(placed.length).toBeGreaterThan(350);
    expect(new Set(placed.map(p => p.stack)).size).toBe(placed.length);
    const sectors = new Set(placed.map(({ x, z }) => Math.floor(Math.atan2(x, z) * 8 / Math.PI)));
    expect(sectors.size).toBe(16);
  });

  it.each([1, 7, 48, 107])('launches into the outskirts with the capital behind the player for seed %i', seed => {
    const world = makeWorld(seed, { ruins: true });
    const { pos, yaw } = world.spawn, [x, y, z] = pos;
    const spire = world.ruins!.buildings[0], r = Math.hypot(x - spire.x, z - spire.z);
    const { sections, buildings, kinds } = world.ruins!;
    expect(sections.some(s => ['bridge', 'span'].includes(kinds[s.kind].role))).toBe(false);
    // Each stop is within a glide of the existing network, starting
    // with the current by the roof. Cover all four sides and corners.
    const stops = world.updrafts.filter(u => u.crossing).map(u => u.points.at(-1)!.pos);
    expect(stops.length).toBeGreaterThan(130);
    for (const [i, [a, h, b]] of stops.entries()) {
      expect(h).toBeGreaterThan(2000);
      if (i) expect(stops.slice(0, i).some(([u, , v]) => Math.hypot(a - u, b - v) < 1400)).toBe(true);
    }
    for (const a of [-7700, 0, 7700]) for (const b of [-7700, 0, 7700]) {
      expect(stops.some(([u, , v]) => Math.hypot(a - u, b - v) < 1300)).toBe(true);
    }
    const towers = buildings.map(() => [] as typeof sections);
    const hit = new Set<number>();
    for (const s of sections) {
      if (!s.column || kinds[s.kind].role !== 'block') continue;
      towers[s.building].push(s);
      if (kinds[s.kind].cuts?.length) hit.add(s.building);
    }
    expect(hit.size).toBe(Math.round(0.6 * buildings.length));
    // Exclude the central spire. No differences in position, heading,
    // scale, material, damage or roof props qualify as a unique tower.
    const profiles = towers.slice(1).map(parts => towerProfile(parts, kinds));
    expect(new Set(profiles).size).toBe(buildings.length - 1);
    const horizon = world.ruins!.horizon!;
    const used = new Set(sections.map(s => s.kind));
    expect(horizon.every(parts => parts.every(s => used.has(s.kind)))).toBe(true);
    const distant = horizon.map(parts => towerProfile(parts, kinds));
    expect(new Set([...profiles, ...distant]).size).toBe(profiles.length + distant.length);
    expect(world.size).toBe(16000);
    expect(Math.hypot(x, z)).toBeLessThan(10);
    expect(r).toBeGreaterThan(3100);
    const floors = new Set(world.blocks);
    expect(world.blocks.every(b => [0, 2].every(axis =>
      b.min[axis] >= -world.size / 2 && b.max[axis] <= world.size / 2))).toBe(true);
    expect(world.ruins!.sections.every(s => (!s.roofs || s.roofs.every(b => floors.has(b))) &&
      (s.above === undefined || world.ruins!.sections[s.above].building === s.building))).toBe(true);
    // The old district and its first current move together. The lookout
    // stays clear even when the new outskirts reuse its host building.
    const [tx, , tz] = world.updrafts[0].points[0].pos;
    expect(Math.hypot(tx - spire.x, tz - spire.z - 700)).toBeLessThan(100);
    expect(world.clouds.some(c => pos.every((v, i) => c.min[i] <= v && c.max[i] >= v))).toBe(false);
    for (const side of [-1, 1]) for (const axis of [0, 2]) {
      expect(world.blocks.some(b => b.max[axis] * side > 7000)).toBe(true);
      expect(world.updrafts.some(u => u.points[0].pos[axis] * side > 7000)).toBe(true);
    }
    const roof = blockBelow(world, ...pos);
    expect(roof?.kind).toBe('rock');
    expect(roof?.max[1]).toBe(y);
    expect(((x - spire.x) * Math.sin(yaw) + (z - spire.z) * Math.cos(yaw)) / r).toBeCloseTo(1);
    const lookout = world.ruins!.sections.find(s => s.roofs?.includes(roof!))!;
    // The existing column tapers all the way to the only top slab.
    // No freestanding launch platform or broad floor directly beneath it.
    expect(lookout.column).toBe(true);
    const shaft = kinds[lookout.kind];
    const head = shaft.blocks!.at(-1)!, shoulder = shaft.blocks!.at(-2)!;
    expect(head.w * lookout.scale[0] * head.d * lookout.scale[2]).toBeLessThan(115);
    expect(shoulder.pad).toEqual({ x: head.x, z: head.z, w: head.w, d: head.d });
    expect(shoulder.y1).toBe(head.y0);
    expect(lookout.roofs!.filter(f => f.max[1] > y - 10)).toEqual([roof]);
    expect(Math.min(x - roof!.min[0], roof!.max[0] - x, z - roof!.min[2], roof!.max[2] - z)).toBeGreaterThan(0.95);
    const fittings = sections.filter(s => !s.column && s.building === lookout.building && Math.abs(s.pos[1] - y) < 0.01);
    expect(fittings.length).toBeGreaterThan(0);
    const check = (a: number, b: number, hw: number, hd: number) => {
      expect(Math.hypot(Math.max(0, Math.abs(x - a) - hw), Math.max(0, Math.abs(z - b) - hd))).toBeGreaterThan(0.84);
    };
    for (const part of fittings) {
      const [w, , d] = kinds[part.kind].size;
      const [a, b] = [w * part.scale[0] / 2, d * part.scale[2] / 2];
      check(part.pos[0], part.pos[2], part.turn % 2 ? b : a, part.turn % 2 ? a : b);
    }
    for (const site of world.ruins!.roofSites!) for (const p of site.props) {
      if (Math.abs(p.foot[1] - y) > 0.01) continue;
      const { halfWidth, halfDepth } = fittingBounds(p, 0);
      check(p.foot[0], p.foot[2], halfWidth, halfDepth);
    }
  });

  it('fits one connected installation over a real service line at any rotation', () => {
    for (let seed = 0; seed < 30; seed++) {
      const angle = seed * 0.47, c = Math.cos(angle), s = Math.sin(angle);
      const machine = (['turbine', 'generator', 'tanks'] as const)[seed % 3];
      const { props, concrete } = serviceRoof([50, 380, -72], 58, 36, angle, seed, false, undefined, {
        feeds: [{ machine, point: [50 + c * 7 - s * 16, 352, -72 - s * 7 - c * 16], normal: [-s, -c] }],
      });
      const house = concrete.find(p => p.group === 0)!;
      expect(house.form).toBe({ generator: 'repeater', turbine: 'chillers', tanks: 'manifold' }[machine]);
      expect(Math.cos(house.yaw - angle)).toBeCloseTo(1);
      expect(c * (house.foot[0] - 50) - s * (house.foot[2] + 72)).toBeCloseTo(7);
      expect(props.length).toBeGreaterThanOrEqual(2);
      expect(props.every(p => p.kind === machine && p.yaw === house.yaw)).toBe(true);
      expect(concrete.length).toBe(props.length + 1);
      for (const p of props) {
        const bed = concrete.find(b => b.group === p.group)!;
        const parent = concrete.find(b => b.group === p.group! - Math.sign(p.group!))!;
        expect(bed.form).toBe(machine);
        expect(bed.size[2]).toBeCloseTo(parent.size[2]);
        const dx = bed.foot[0] - parent.foot[0], dz = bed.foot[2] - parent.foot[2];
        // Each run touches the preceding one end-to-end at the same depth.
        expect(Math.abs(dx * c - dz * s)).toBeCloseTo((bed.size[0] + parent.size[0]) / 2);
        expect(dx * s + dz * c).toBeCloseTo(0);
        expect(p.foot[0]).toBeCloseTo(bed.foot[0] + s * bedOffset);
        expect(p.foot[2]).toBeCloseTo(bed.foot[2] + c * bedOffset);
        expect(p.foot[1]).toBeCloseTo(bed.foot[1] + bedHeight);
      }
      for (const p of [...props, ...concrete]) {
        const x = p.foot[0] - 50, z = p.foot[2] + 72;
        const { halfWidth: a, halfDepth: b } = fittingBounds(p, angle);
        expect(Math.abs(c * x - s * z) + a).toBeLessThan(29);
        expect(Math.abs(s * x + c * z) + b).toBeLessThan(18);
        expect(s * x + c * z + b + 4.8).toBeLessThan(18);
      }
    }
  });

  it('puts the working side of each house against the longer equipment row', () => {
    for (const [machine, left, right] of [
      ['generator', 'switchroom', 'repeater'], ['tanks', 'manifold', 'pump'], ['turbine', 'chillers', 'scrubber'],
    ] as const) {
      for (const offset of [15, -15]) {
        const { concrete, props } = serviceRoof([0, 300, 0], 58, 36, 0, 2, false, undefined, {
          feeds: [{ machine, point: [offset, 291, -16], normal: [0, -1] }],
        });
        const house = concrete[0];
        expect(house.form).toBe(offset > 0 ? left : right);
        expect(house.foot[0]).toBeCloseTo(offset);
        expect(props.filter(p => p.group! * offset < 0).length).toBeGreaterThan(props.length / 2);
        for (const bed of concrete.slice(1)) expect(bed.size[2]).toBeCloseTo(house.size[2]);
      }
    }
  });

  it('connects a pair of generators through the rectifier between them', () => {
    const { concrete, props } = serviceRoof([0, 300, 0], 30, 24, 0, 2, false, undefined, {
      feeds: [{ machine: 'generator', point: [0, 288, -12], normal: [0, -1] }],
    });
    expect(concrete[0]).toMatchObject({ form: 'rectifier', group: 0, size: stationSize('rectifier') });
    expect(props.map(p => p.group)).toEqual([-1, 1]);
    expect(props.every(p => p.kind === 'generator')).toBe(true);
  });

  it('keeps the generator feed but drops the mast under a low overhang', () => {
    const site = serviceRoof([0, 300, 0], 58, 36, 0, 4, false, undefined, {
      feeds: [{ machine: 'generator', point: [0, 285, -18], normal: [0, -1] }],
      clear: p => fittingBounds(p, 0).height <= 6,
    });
    expect(site.concrete[0].form).toBe('lift');
    expect(site.props.length).toBeGreaterThan(0);
    expect(site.props.every(p => p.kind === 'generator')).toBe(true);
  });

  it('moves the entire plant when the preferred edge is blocked, testing the apron too', () => {
    const args = [[0, 300, 0] as [number, number, number], 58, 36, 0, 0, false] as const;
    const open = serviceRoof(...args);
    const blocked = serviceRoof(...args, undefined, {
      clear: (p, apron) => p.foot[2] > 0 && apron === 4.8,
    });
    expect(open.concrete[0].foot[2]).toBeLessThan(0);
    expect(blocked.concrete[0].foot[2]).toBeGreaterThan(0);
    expect(blocked.props.length).toBe(open.props.length);
    expect(serviceRoof(...args, undefined, { clear: () => false }).concrete).toEqual([]);
  });

  it('keeps the terrace controls on the open side and respects small and circular crowns', () => {
    for (const sign of [-1, 1]) {
      const ledge = serviceRoof([sign * 18, 280, 0], 12, 36, 0, 4, true, [0, 0, 0]);
      expect(ledge.props).toHaveLength(1);
      expect(ledge.concrete[0].form).toBe('switchroom');
      expect(Math.sin(ledge.props[0].yaw)).toBeCloseTo(sign);
    }
    const summit = serviceRoof([0, 300, 0], 10, 9, 0, 5, false);
    expect(summit.props).toHaveLength(0);
    expect(summit.concrete.every(p => p.form === 'parapet')).toBe(true);
  });

  it('scales the whole station to the drum, with the longer axis parallel and a clear walk around it', () => {
    for (const [w, d, form] of [[32, 40, 'uplink'], [18, 17, 'relay'], [9, 9, 'repeater'], [42, 18, 'chillers']] as const) {
      const yaw = 0.83;
      const drum = serviceRoof([0, 300, 0], w, d, yaw, 5, false, undefined, { round: true });
      expect(drum.props).toEqual([]);
      expect(drum.concrete).toMatchObject([{ form, foot: [0, 300, 0] }]);
      const unit = drum.concrete[0], bounds = fittingBounds(unit, yaw);
      expect(bounds.halfWidth + 2).toBeLessThanOrEqual(w / 2 + 1e-6);
      expect(bounds.halfDepth + 2).toBeLessThanOrEqual(d / 2 + 1e-6);
      expect(bounds.halfWidth > bounds.halfDepth).toBe(w >= d);
      const [a, b, c] = stationSize(form);
      expect(unit.size[0] / a).toBeCloseTo(unit.size[1] / b);
      expect(unit.size[0] / a).toBeCloseTo(unit.size[2] / c);
    }
  });

  it('turns the access apron to the clear side and shrinks only as far as the roof allows', () => {
    const args = [[0, 300, 0] as [number, number, number], 18, 17, 0, 5, false, undefined] as const;
    const full = serviceRoof(...args, { round: true }).concrete[0];
    const fed = serviceRoof(...args, { round: true, feeds: [
      { machine: 'generator', point: [0, 281, -9], normal: [0, -1] },
      { machine: 'turbine', point: [0, 297, 9], normal: [0, 1] },
    ] }).concrete[0];
    expect(Math.cos(fed.yaw)).toBeCloseTo(-1);
    expect(fed.size).toEqual(full.size);
    const smaller = serviceRoof(...args, { round: true, clear: (p, aisle) =>
      'form' in p && p.size[0] < full.size[0] && Math.cos(p.yaw) < 0 && aisle === 2 }).concrete[0];
    expect(smaller.size[0]).toBeCloseTo(full.size[0] * 0.85);
    expect(Math.cos(smaller.yaw)).toBeCloseTo(-1);
    expect(serviceRoof(...args, { round: true, clear: () => false }).concrete).toEqual([]);
    expect(serviceRoof([0, 300, 0], 6, 5, 0, 5, false, undefined, { round: true }).concrete).toEqual([]);
  });

  it('keeps the supports separate inside narrow roofs, with each machine over its own bed', () => {
    for (let seed = 0; seed < 160; seed++) {
      const width = 11 + seed % 32, depth = 6 + (seed * 7 % 53) / 4;
      const site = serviceRoof([0, 170, 0], width, depth, 0, seed, seed % 3 === 1);
      const placed = [...site.concrete, ...site.props].map(p => ({
        x: p.foot[0], z: p.foot[2], ...fittingBounds(p, 0), group: p.group, machine: 'kind' in p,
      }));
      for (const [i, p] of placed.entries()) {
        expect(Math.abs(p.x) + p.halfWidth).toBeLessThan(width / 2);
        expect(Math.abs(p.z) + p.halfDepth).toBeLessThan(depth / 2);
        for (const q of placed.slice(i + 1)) {
          if (p.group === q.group && q.machine) {
            expect(Math.abs(p.x - q.x) + q.halfWidth).toBeLessThan(p.halfWidth);
            expect(Math.abs(p.z - q.z) + q.halfDepth).toBeLessThan(p.halfDepth);
          } else expect(Math.abs(p.x - q.x) >= p.halfWidth + q.halfWidth - 1e-6 ||
            Math.abs(p.z - q.z) >= p.halfDepth + q.halfDepth - 1e-6, 'seed ' + seed).toBe(true);
        }
      }
    }
  });

  it('drops disconnected pipes and equipment beyond a damaged support, preserving the other branch', () => {
    const site = serviceRoof([0, 255, 0], 36, 58, 0.47, 5, false);
    expect(site.props.map(p => p.group).sort()).toEqual([-1, -2, 1, 2]);
    const left = site.props.filter(p => p.group! < 0);
    keepInstallations(site, part => !('form' in part && part.group === 1));
    expect(site.props).toEqual(left);
    expect(site.concrete.every(p => p.group! <= 0)).toBe(true);
    keepInstallations(site, part => part.group !== 0);
    expect(site.props).toHaveLength(0);
    expect(site.concrete).toHaveLength(0);
  });
});

describe('ruin cutters', () => {
  const tower = (seed: number, cuts: RuinBox[]) => {
    const c = new RuinCity({ cloud: CITY.cloud, floor: CITY.floor });
    const blocks = c.add(seed, [box(0, 0, 32, 28, CITY.floor, 300), box(60, 0, 32, 28, CITY.floor, 300)], { style: 'brutalist', plan: 'rect', family: 1, top: 'head', breaches: 0, lobby: false, bridges: 0, spans: 0, form: 'shaft', cuts });
    return { c, blocks };
  };

  it('takes what a cutter overlaps out of every tower it crosses, leaving a floor at its foot', () => {
    // A cutter through the gap between two towers, biting into both, from 150 up to 190.
    const { c, blocks } = tower(4, [box(30, 0, 40, 12, 150, 190)]);
    const cut = c.sections.filter((s) => c.kinds[s.kind].role === 'breach');
    expect(new Set(cut.map((s) => s.pos[0])).size).toBe(2);
    for (const s of cut) expect(c.kinds[s.kind].cuts!.length).toBeGreaterThan(0);
    // Somewhere to stand where each bite bottoms out (snapped to a storey of the body it's in).
    const floors = blocks.filter((b) => Math.abs(b.max[1] - 150) < 3 && b.max[0] - b.min[0] > 2);
    expect(floors.some((b) => b.max[0] < 30)).toBe(true);
    expect(floors.some((b) => b.min[0] > 30)).toBe(true);
  });

  it('makes one kind for the same cut, and leaves the uncut alone', () => {
    const a = tower(4, [box(30, 0, 40, 12, 150, 190)]), b = tower(4, []);
    expect(a.c.kinds.length).toBeGreaterThan(b.c.kinds.length);
    expect(b.c.sections.some((s) => b.c.kinds[s.kind].role === 'breach')).toBe(false);
    expect(JSON.stringify(a.c.sections)).toBe(JSON.stringify(tower(4, [box(30, 0, 40, 12, 150, 190)]).c.sections));
  });

  it('leaves no wall inside a cut', () => {
    for (const k of ruinKinds().filter((k) => k.cuts)) for (let lod = 0; lod < 3; lod++) {
      const pos = kindGeometry(k, lod).building.getAttribute('position').array as Float32Array;
      for (let i = 0; i < pos.length; i += 9) {
        const x = (pos[i] + pos[i + 3] + pos[i + 6]) / 3, y = (pos[i + 1] + pos[i + 4] + pos[i + 7]) / 3, z = (pos[i + 2] + pos[i + 5] + pos[i + 8]) / 3;
        // (Shelves of floor, the slabs hanging off them, piers and rubble stand off its walls: allow them a margin in from each.)
        const deep = k.cuts!.some((c) => (c.planes ? inCut3(c, x, y, z, 9) : inCut(c, x, z, 11) && y > c.y0 + 0.3 && y < c.y1 - 0.3));
        expect(deep).toBe(false);
      }
    }
  });
});

describe('ruin kit', () => {
  it('builds every kind at every LOD, finite and getting lighter', () => {
    for (const k of ruinKinds()) {
      let last = Infinity;
      for (let lod = 0; lod < 3; lod++) {
        const { building } = kindGeometry(k, lod);
        const pos = building.getAttribute('position').array as Float32Array;
        expect(pos.length).toBeGreaterThan(0);
        expect(pos.every(Number.isFinite)).toBe(true);
        const tris = (building.index?.count ?? pos.length / 3) / 3;
        expect(tris).toBeLessThanOrEqual(last * 1.05);
        last = tris;
      }
    }
  });
});
