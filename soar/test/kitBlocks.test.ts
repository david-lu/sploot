import { type BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { detailBlock, supportOf } from '../src/blockDetail';
import { blockedBy, drawEquipment, fitGrille, isDeckPart, wallCooling, type Equipment } from '../src/blockEquipment';
import { cutterFaces, cutPour } from '../src/blockCuts';
import { bayCost, brokenBays, slabBreak, type Wall } from '../src/ruinBays';
import { damageRuns } from '../src/ruinEdges';
import { DebrisBed } from '../src/debrisBed';
import { designKit, roofCourses, type KitBlock } from '../src/kitBlocks';
import { buildMap, parseMap, sampleMap, type RuinMap } from '../src/ruinMap';
import { indexedRuin, kindGeometry } from '../src/ruinMeshes';
import { addRoofConcrete, stationSize } from '../src/roofConcrete';
import { DEFAULT_DESTRUCTION, inCut3, RuinCity, type Plane, type RuinPrism } from '../src/ruins';

const map: RuinMap = {
  seed: 7, blocks: [{ min: [-20, 0, -24], max: [20, 164, 24] }],
  cuts: [], style: 'mixed', bridges: false, damage: 0,
};
const cut: RuinPrism = { poly: [[-30, -14], [30, -14], [30, 4], [-30, 4]], y0: 50.5, y1: 84, offset: [0, 9] };
const kind = (m: RuinMap) => {
  const { plan } = buildMap(m);
  return plan.kinds[plan.sections[0].kind];
};

// Compare exact uploaded coordinates, including the points where two
// differently clipped faces meet. Opposite directed edges must cancel.
function checkClosed(g: BufferGeometry, from: number, to: number) {
  const p = g.getAttribute('position'), n = g.getAttribute('normal');
  const ids = new Map<string, number>(), edges = new Map<number, number>();
  const id = (i: number) => {
    const key = [p.getX(i), p.getY(i), p.getZ(i)].join(',');
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key)!;
  };
  const edge = (a: number, b: number) => {
    const key = Math.min(a, b) * p.count + Math.max(a, b);
    const balance = (edges.get(key) ?? 0) + Math.sign(a - b);
    if (balance) edges.set(key, balance); else edges.delete(key);
  };
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
  let invalid = 0;
  for (let i = from; i < to; i += 3) {
    const u = id(i), v = id(i + 1), w = id(i + 2);
    edge(u, v); edge(v, w); edge(w, u);
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1).sub(a);
    c.fromBufferAttribute(p, i + 2).sub(a);
    const face = b.cross(c).normalize();
    // Flat concrete must match its winding exactly. At a rounded rubble
    // corner all three shading normals must still face outwards.
    const smooth = i >= g.userData.structureVertices && g.hasAttribute('rubble')
      && (n.getX(i) !== n.getX(i + 1) || n.getY(i) !== n.getY(i + 1) || n.getZ(i) !== n.getZ(i + 1)
       || n.getX(i) !== n.getX(i + 2) || n.getY(i) !== n.getY(i + 2) || n.getZ(i) !== n.getZ(i + 2));
    for (let j = 0; j < 3; j++) {
      normal.fromBufferAttribute(n, i + j);
      if (!(Math.abs(normal.lengthSq() - 1) < 1e-5 && face.dot(normal) > (smooth ? 0.72 : 0.999))) invalid++;
    }
  }
  expect(invalid, 'collapsed or inverted triangles').toBe(0);
  expect(edges.size, 'unpaired edges').toBe(0);
}

describe('sci-fi brutalist blocks', () => {
  it('drops a severed strip of cladding but keeps both sides of a structural tunnel', () => {
    const boxPlanes = (r: number, z0: number, z1: number): Plane[] => [
      { n: [0, 0, -1], d: -z0 }, { n: [0, 0, 1], d: z1 },
      { n: [1, 0, 0], d: r }, { n: [-1, 0, 0], d: r },
      { n: [0, 1, 0], d: r }, { n: [0, -1, 0], d: r },
    ];
    const solid = cutterFaces(boxPlanes(2, 0, 3)).map(f => ({ pts: f.points, n: f.n }));
    const blade = cutterFaces(boxPlanes(4, 1, 2));
    const zs = (panel: boolean) => cutPour(solid, [blade], panel).flatMap(f => f.pts.map(p => p[2]));
    expect(new Set(zs(false))).toEqual(new Set([0, 1, 2, 3]));
    expect(new Set(zs(true))).toEqual(new Set([0, 1]));
  });

  it('settles successively smaller debris on the highest supporting triangle', () => {
    const bed = new DebrisBed(40);
    bed.add([0, 40, 0], [4, 44, 0], [0, 40, 4]);
    expect(bed.height(1, 1)).toBeCloseTo(41);
    expect(bed.height(3, 3)).toBe(40);
    bed.reserve([1, 40, 1], 0.6);
    expect(bed.free([1.5, 40, 1], 0.2)).toBe(false);
    expect(bed.free([2, 40, 1], 0.2)).toBe(true);
    bed.add([0, 42, 0], [0, 42, 3], [3, 42, 0]);
    bed.beginLayer();
    expect(bed.free([1, 40, 1], 0.2)).toBe(true);
    expect(bed.height(1, 1)).toBe(42);
    expect(bed.height(2.5, 0)).toBe(42.5);
  });

  it('carries loose pieces downhill, relaxes neighbours and supports only completed layers', () => {
    const bed = new DebrisBed(0);
    bed.add([0, 0, 0], [6, 6, 0], [0, 0, 6]);
    bed.beginLayer();
    const a: [number, number, number] = [2, 0, 1], b: typeof a = [2, 0, 1.1];
    bed.flow([{ p: a, radius: 0.4 }, { p: b, radius: 0.4 }], 0.4);
    expect(a[0]).toBeCloseTo(1.4);
    expect(b[2] - a[2]).toBeGreaterThanOrEqual(0.8);
    expect((b[2] + a[2]) / 2).toBeCloseTo(1.05);
    bed.add([0, 3, 0], [6, 3, 0], [0, 3, 6]);
    expect(bed.height(1, 1)).toBe(1);
    bed.beginLayer();
    expect(bed.height(1, 1)).toBe(3);
  });

  it('separates tapered damage runs with intact stretches along an edge', () => {
    const runs = damageRuns(41, 36);
    expect(runs.length).toBeGreaterThan(1);
    expect(runs).toEqual(damageRuns(41, 36));
    expect(runs).not.toEqual(damageRuns(41, 37));
    for (const [i, [from, to]] of runs.entries()) {
      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeGreaterThan(from);
      expect(to).toBeLessThanOrEqual(41);
      if (i) expect(from).toBeGreaterThan(runs[i - 1][1]);
    }
  });

  it('collapses the Blender bays in place and accounts for progressively more missing wall', () => {
    const wall: Wall = {
      seed: 9, poly: [[-10, 0, 0], [10, 0, 0], [10, 34, 0], [-10, 34, 0]],
      n: [0, 0, 1], out: [0, 0, 1], side: [1, 0, 0], lo: 0, hi: 34, area: 680, planes: [],
    };
    for (let seed = 0; seed < 10; seed++) {
      const at = (level: number) => brokenBays({ ...wall, seed }, level, bayCost * 2, () => 3);
      const intact = at(0);
      expect(intact.length).toBe(2);
      let lost = 0;
      for (const level of [0.25, 0.5, 0.75, 1]) {
        const bays = at(level);
        expect(bays.map(b => b.y)).toEqual(intact.map(b => b.y));
        expect(bays.every(b => b.vertices.every(([x, , z]) => Math.abs(x) < 10 && z <= 2.2))).toBe(true);
        const next = bays.reduce((s, b) => s + b.lost, 0);
        expect(next).toBeGreaterThan(lost);
        lost = next;
      }
    }
    expect(brokenBays(wall, 0.5, bayCost, () => 0.9)).toEqual([]);
  });

  it('cuts a noisy curved impact from the same cage at every detail level', () => {
    const impact: RuinPrism = { poly: [[-14, 7], [14, 7], [14, 35], [-14, 35]],
      y0: 54, y1: 82, impact: { seed: 3, noise: 0.85 } };
    const k = kind({ ...map, cuts: [impact] });
    const c = k.cuts![0];
    expect(c.planes).toHaveLength(26);
    const x = (c.x0 + c.x1) / 2, z = (c.z0 + c.z1) / 2;
    expect(inCut3(c, x, 68, z)).toBe(true);
    expect(inCut3(c, c.x1 - 1, 55, c.z1 - 1)).toBe(false);
    for (const lod of [0, 1, 2]) {
      const g = kindGeometry(k, lod).building;
      checkClosed(g, 0, g.userData.structureVertices);
      checkClosed(g, g.userData.structureVertices, g.userData.solidVertices);
      checkClosed(g, g.userData.solidVertices, g.attributes.position.count);
    }
    const next = kind({ ...map, cuts: [{ ...impact, impact: { seed: 3, noise: 0 } }] });
    expect(next.cuts![0].planes).not.toEqual(c.planes);
    expect(next.blocks).toEqual(k.blocks);
  });

  it('keeps an exposed sill under all eight impact shapes and weathers only the cut skin', () => {
    const impact: RuinPrism = { poly: [[-14, 0], [14, 0], [14, 28], [-14, 28]], y0: 54, y1: 82 };
    for (let seed = 0; seed < 8; seed++) {
      const k = kind({ ...map, cuts: [{ ...impact, impact: { seed, noise: 1 } }] });
      const g = kindGeometry(k, 0).building;
      const { position, rubble } = g.attributes, { structureVertices, solidVertices } = g.userData;
      let feet = 0, scars = 0;
      for (let i = structureVertices; i < solidVertices; i++) {
        if (Math.abs(position.getY(i) - (impact.y0 - .012)) < .001) feet++;
      }
      for (let i = 0; i < position.count; i += 3) {
        const weathered = (j: number) => rubble.getX(j) + rubble.getY(j) > 1.01;
        if (!weathered(i) && !weathered(i + 1) && !weathered(i + 2)) continue;
        expect(i).toBeLessThan(structureVertices);
        expect(weathered(i) && weathered(i + 1) && weathered(i + 2)).toBe(true);
        scars++;
      }
      expect(feet).toBeGreaterThan(0);
      expect(scars).toBeGreaterThan(0);
    }
  });

  it('holds a torn slab at its back edge, limits its reach and omits it in a narrow cut', () => {
    const wall: Wall = {
      seed: 14, poly: [[-10, 0, 0], [10, 0, 0], [10, 20, -4], [-10, 20, -4]],
      n: [0, 0.2, 1], out: [0, 0, 1], side: [1, 0, 0], lo: 0, hi: 20, area: 400, planes: [],
    };
    expect(slabBreak(wall, 8, () => 1.5)).toBeUndefined();
    expect(slabBreak(wall, 4, () => 4)).toBeUndefined();
    const ribs = slabBreak(wall, 8, () => 3)!;
    expect(ribs.length).toBeGreaterThan(4);
    for (const { back, toe, chip } of ribs) {
      expect(back[1]).toBe(8);
      expect(back[2] + back[1] * .2).toBeLessThan(0);
      expect(toe[2] + toe[1] * .2).toBeLessThanOrEqual(3);
      expect(toe[1]).toBeLessThan(back[1]);
      expect(chip[1]).toBeLessThan(toe[1]);
    }
  });

  it('carves the rim in the solid and keeps rebar entirely out of collision', () => {
    const k = kind({ ...map, cuts: [cut] });
    const build = (edges: number, rebar: number, debris = 0, lod = 0) =>
      kindGeometry({ ...k, destruction: { seed: 15, edges, rebar, debris } }, lod).building;
    const plain = build(0, 0), worn = build(1, 0), steel = build(1, 1);
    expect(worn.userData.structureVertices).toBeGreaterThan(plain.userData.structureVertices);
    expect(worn.userData.solidVertices).toBe(worn.attributes.position.count);
    expect(steel.userData.solidVertices).toBe(worn.userData.solidVertices);
    const rods = steel.attributes.position.count - worn.attributes.position.count;
    expect(rods).toBeGreaterThan(0);
    expect(rods % (14 * 3)).toBe(0);
    checkClosed(worn, 0, worn.userData.structureVertices);
    checkClosed(steel, steel.userData.solidVertices, steel.attributes.position.count);
    const full = build(1, 1, 1), stones = build(1, 0, 1);
    expect(stones.userData.solidVertices).toBeGreaterThan(worn.userData.solidVertices);
    expect(stones.attributes.position.count).toBeGreaterThan(stones.userData.solidVertices);
    expect(full.attributes.position.count).toBe(stones.attributes.position.count + rods);
    for (const name of ['position', 'normal', 'color', 'rubble']) {
      const concrete = stones.attributes[name].array;
      expect(full.attributes[name].array.slice(0, concrete.length)).toEqual(concrete);
    }
    for (const lod of [1, 2]) {
      expect(build(1, 0, 1, lod).attributes.position.array).toEqual(build(1, 1, 1, lod).attributes.position.array);
    }
  });

  it('rerolls the fracture without changing the design, cutters, or landing plan', () => {
    const make = (seed: number) => buildMap({ ...map, cuts: [cut], destruction: { ...DEFAULT_DESTRUCTION, seed } });
    const a = make(5), b = make(87);
    const first = a.plan.kinds[a.plan.sections[0].kind], next = b.plan.kinds[b.plan.sections[0].kind];
    expect(first.cuts).toEqual(next.cuts);
    expect(first.blocks).toEqual(next.blocks);
    expect(a.blocks).toEqual(b.blocks);
    const mesh = (k: typeof first) => kindGeometry(k, 0).building.attributes.position.array;
    expect(mesh(first)).not.toEqual(mesh(next));
    expect(mesh(first)).toEqual(mesh(first));
  });

  it('reuses render corners without changing a single triangle, crease or paint value', () => {
    const k = kind({ ...map, cuts: [cut] });
    for (const lod of [0, 1, 2]) {
      const original = kindGeometry(k, lod).building;
      const packed = indexedRuin(original);
      expect(packed.attributes.position.count).toBeLessThan(original.attributes.position.count);
      const expanded = packed.toNonIndexed();
      for (const [key, attr] of Object.entries(original.attributes)) {
        const copy = expanded.getAttribute(key);
        expect(copy.normalized).toBe(attr.normalized);
        expect(copy.array.length).toBe(attr.array.length);
        expect(copy.array.every((value, i) => value === attr.array[i])).toBe(true);
      }
    }
  });

  it('drops the two internal faces at each vent shoulder only from the exterior draw', () => {
    const k = kind(map);
    k.blocks = [{ face: 'mantle', x: 0, z: 0, w: 8, d: 6, y0: 0, y1: 4, corner: 0 }];
    for (const lod of [0, 1]) {
      const original = kindGeometry(k, lod).building;
      const full = indexedRuin(original);
      const visible = indexedRuin(original, true).toNonIndexed();
      // Two cheeks per side, each sharing two oppositely facing quads.
      expect(full.index!.count - visible.attributes.position.count).toBe(4 * 2 * 2 * 6);
      expect(full.index!.count).toBe(original.attributes.position.count);
      checkClosed(visible, 0, visible.attributes.position.count);
      checkClosed(original, 0, original.attributes.position.count);
    }
    // A cut through the shoulders exposes the surfaces on both sides.
    k.cuts = [{ x0: -6, x1: 6, z0: -5, z1: 5, y0: 0.7, y1: 1.9 }];
    const cut = kindGeometry(k, 0, false).building;
    const exterior = indexedRuin(cut, true).toNonIndexed();
    expect(exterior.attributes.position.array).toEqual(cut.attributes.position.array);
    checkClosed(exterior, 0, exterior.attributes.position.count);
  });

  it('laps the spines over flush joints without moving the solid or opening the shoulder', () => {
    const k = kind(map);
    k.blocks = [{ face: 'slope', x: 0, z: 0, w: 3.6, d: 5, y0: 0, y1: 3, corner: 0 }];
    for (const lod of [0, 1]) {
      const original = kindGeometry(k, lod).building;
      const before = original.attributes.position.array.slice();
      const solid = indexedRuin(original), exterior = indexedRuin(original, true);
      const visible = exterior.toNonIndexed();
      checkClosed(visible, 0, visible.attributes.position.count);
      const moved = new Set<number>();
      const xyz = exterior.attributes.position.array;
      for (let i = 0; i < xyz.length; i++) {
        const delta = xyz[i] - solid.attributes.position.array[i];
        if (!delta) continue;
        expect(Math.abs(delta)).toBeCloseTo(0.012, 5);
        moved.add(Math.sign(delta) * (1 + i % 3));
      }
      expect(moved).toEqual(new Set([-3, -1, 1, 3]));
      expect(original.attributes.position.array).toEqual(before);
    }
    k.cuts = [{ x0: 0, x1: 3, z0: -3, z1: 3, y0: 0.5, y1: 1.5 }];
    const cut = kindGeometry(k, 0, false).building;
    expect(indexedRuin(cut, true).attributes.position.array).toEqual(indexedRuin(cut).attributes.position.array);
  });

  it('closes the service runs, seats them in the wall and simplifies them with distance', () => {
    const k = kind(map);
    k.size = [48, 164, 40];
    const wall: KitBlock = { face: 'fins', x: 0, z: 0, w: 48, d: 40, y0: 0, y1: 164, corner: 3 };
    k.blocks = [wall];
    let runs = 0;
    for (let seed = 1; seed <= 8; seed++) {
      k.seed = seed;
      detailBlock(wall, seed, 0, () => {}, run => {
        expect(run.high - run.low).toBeGreaterThan(5 * run.depth);
        expect(Math.abs(run.port[1]) + run.depth).toBeCloseTo(wall.d / 2);
        runs++;
      });
      let last = Infinity;
      for (const lod of [0, 1, 2]) {
        const g = kindGeometry(k, lod).building, count = g.getAttribute('position').count;
        checkClosed(g, 0, count);
        expect(count).toBeLessThan(last);
        expect(g.boundingBox!.max.z).toBeLessThanOrEqual(20);
        expect(g.boundingBox!.min.z).toBeGreaterThanOrEqual(-20);
        last = count;
      }
    }
    expect(runs).toBeGreaterThan(3);
  });

  it('fits seeded hardware within the panel envelope and drops it beyond the near mesh', () => {
    const types = new Set<string>(), walls = new Set<string>();
    let outside = 0;
    for (let seed = 1; seed <= 24; seed++) {
      for (const b of designKit(seed, 54, 46, 188, 'scifi', false)) {
        const units = (lod: number) => {
          const parts: Equipment[] = [];
          detailBlock(b, seed, lod, () => {}, undefined, part => parts.push(part));
          return parts;
        };
        const close = units(0);
        expect(close).toEqual(units(0));
        expect(units(1)).toHaveLength(0);
        expect(units(2)).toHaveLength(0);
        for (const unit of close) {
          types.add(unit.kind);
          walls.add(unit.normal.join());
          let back = Infinity, front = -Infinity;
          drawEquipment(unit, [], points => {
            for (const [x, y, z] of points) {
              const n = (x - unit.mount[0]) * unit.normal[0] + (z - unit.mount[2]) * unit.normal[1];
              back = Math.min(back, n);
              front = Math.max(front, n);
              if (Math.abs(x - b.x) > b.w / 2 || Math.abs(z - b.z) > b.d / 2 || y < b.y0 || y > b.y1) outside++;
            }
          });
          expect(back).toBeLessThan(0);
          expect(front).toBeCloseTo(unit.depth);
        }
      }
    }
    expect(outside).toBe(0);
    expect(walls.size).toBe(4);
    expect(types).toEqual(new Set(['duct', 'grille', 'single', 'pair', 'bank', 'header',
      'filter', 'shutter', 'exchanger', 'brace', 'coolingLoop', 'coolingRiser', 'filterBank']));
  });

  it('chooses a circuit by the shape and depth of the recess and keeps both pipe ends seated', () => {
    const slot = { mount: [0, 0, 0] as [number, number, number], normal: [0, 1] as [number, number],
      width: 6, height: 24, depth: 2 };
    expect(wallCooling({ ...slot, depth: 0.2 })).toBeUndefined();
    expect(wallCooling({ ...slot, height: 4 })).toBeUndefined();
    for (const mirrored of [false, true]) {
      const tall = wallCooling(slot, mirrored)!;
      expect(tall).toMatchObject({ kind: 'coolingLoop', mirrored, width: 6, height: 24 });
      const wide = wallCooling({ ...slot, width: 24, height: 4 })!;
      expect(wide.kind).toBe('filterBank');
      const riser = wallCooling({ ...slot, height: 60 }, mirrored)!;
      expect(riser.kind).toBe('coolingRiser');
      for (const unit of [tall, wide, riser]) {
        const { width, height, depth } = unit;
        const faces: number[][][] = [];
        drawEquipment(unit, [], face => faces.push(face));
        const points = faces.flat();
        expect(points.every(([x, y, z]) => Math.abs(x) <= width / 2 + 1e-6 &&
          y >= -1e-6 && y <= height + 1e-6 && z <= depth + 1e-6)).toBe(true);
        // Each six-sided pipe cap should end inside one of the castings.
        // Look for the solid's two opposing faces bracketing that point.
        const caps = faces.filter(f => f.length === 6 && f.every(p => p[2] > depth * 0.15 && p[2] < depth * 0.83));
        expect(caps).toHaveLength(4);
        for (const cap of caps) {
          const [x, y, z] = [0, 1, 2].map(i => cap.reduce((sum, p) => sum + p[i], 0) / cap.length);
          for (const side of [-1, 1]) {
            expect(faces.some(f => f.length === 4 && f.every(p => (p[2] - z) * side > 0) &&
              f.some(p => p[0] < x) && f.some(p => p[0] > x) && f.some(p => p[1] < y) && f.some(p => p[1] > y))).toBe(true);
          }
        }
      }
    }
  });

  it('keeps air clear in front of flat grates and takes both lines out when either end is cut', () => {
    for (const [width, height] of [[6, 24], [24, 4], [6, 60]]) {
      const unit = wallCooling({ mount: [0, 0, 0], normal: [0, 1], width, height, depth: 3 })!;
      const wing: KitBlock = { face: 'spine', x: 0, z: unit.depth * 1.5, w: 1, d: 0.1,
        y0: 0, y1: height, corner: 0 };
      expect(blockedBy(unit, wing)).toBe(true);
      expect(blockedBy(unit, { ...wing, z: unit.depth * 2 + 1 })).toBe(false);
      for (const side of [-1, 1]) {
        const x = width * 0.4 * side, y = height * (0.5 + 0.4 * side);
        const cut = { x0: x - 0.2, x1: x + 0.2, y0: y - 0.2, y1: y + 0.2, z0: -1, z1: 1 };
        let faces = 0;
        drawEquipment(unit, [{ cut }], () => faces++);
        expect(faces).toBe(0);
      }
    }
  });

  it('fits the sloped grille only along an inside edge and turns its foot onto that surface', () => {
    const slot = { mount: [0, 4, 10] as [number, number, number], normal: [0, 1] as [number, number],
      width: 10, height: 8, depth: 4 };
    expect(fitGrille(slot, {})).toBeUndefined();
    expect(fitGrille(slot, { left: 0.1, sill: 0.04 })).toBeUndefined();
    for (const seat of ['left', 'right', 'sill'] as const) {
      const unit = fitGrille(slot, { left: 1, right: 1, sill: 1, [seat]: 3 })!;
      expect(unit).toMatchObject({ kind: 'grille', seat, depth: 3 });
      const points: number[][] = [];
      drawEquipment(unit, [], face => points.push(...face));
      const atFoot = points.filter(([x, y]) => Math.abs(seat === 'sill' ? y - 4 : x - (seat === 'left' ? -5 : 5)) < 1e-6);
      // The broad end of the wedge, not its thin brow, touches the return.
      expect(Math.max(...atFoot.map(p => p[2]))).toBeCloseTo(13);
      expect(Math.min(...atFoot.map(p => p[2]))).toBeLessThan(10);
      const wing: KitBlock = { face: 'spine', x: 0, z: 15, w: 10, d: 1, corner: 0, y0: 0, y1: 14 };
      expect(blockedBy(unit, wing)).toBe(true);
      expect(blockedBy(unit, { ...wing, z: 18 })).toBe(false);
    }
  });

  it('supports the back and bearing faces of the hardware with real pours, even on rotated walls', () => {
    let corners = 0, sills = 0;
    const mounted = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      for (const block of designKit(seed, 54, 46, 188, 'scifi', false)) {
        const parts: Equipment[] = [];
        const solids: { base: number[][]; y0: number; y1: number }[] = [];
        detailBlock(block, seed, 0, (base, y0, y1, _, top, _lap, panel) => {
          if (!top) solids.push({ base: panel ? [...base].reverse() : base, y0, y1 });
        }, undefined, part => parts.push(part));
        for (const unit of parts) {
          if (!['grille', 'shutter', 'brace', 'filter', 'exchanger', 'coolingLoop', 'coolingRiser', 'filterBank'].includes(unit.kind)) continue;
          mounted.add(unit.kind);
          const { mount: [x, y, z], normal: [nx, nz], width, height, depth } = unit;
          const filled = (u: number, v: number, n: number) => {
            const a = x + nz * u + nx * n, b = z - nx * u + nz * n;
            return solids.some(({ base, y0, y1 }) => y0 <= y + v && y1 >= y + v && base.every(([l, r], i) => {
              const [p, q] = base[(i + 1) % base.length];
              return (p - l) * (b - r) <= (q - r) * (a - l) + 1e-6;
            }));
          };
          for (const t of [0.03, 0.5, 0.97]) {
            const u = (t - 0.5) * width, v = t * height;
            expect(filled(u, v, -0.01)).toBe(true);
            if (unit.kind === 'shutter' || (unit.kind === 'grille' && unit.seat === 'sill')) {
              expect(filled(u, -0.01, depth * 0.95)).toBe(true);
            } else if (unit.kind === 'grille') {
              expect(filled((unit.seat === 'left' ? -1 : 1) * (width / 2 + 0.01), v, depth * 0.95)).toBe(true);
            }
            expect(filled(u, v, depth * 0.5)).toBe(false);
          }
          if (unit.kind === 'grille') {
            if (unit.seat === 'sill') sills++; else corners++;
          }
          if (unit.kind === 'brace') {
            // Both pistons must meet the two interrupted concrete fins.
            for (const sign of [-1, 1]) for (const v of [-0.01, height + 0.01]) {
              expect(filled(sign * 0.19 * width, v, depth * 0.8)).toBe(true);
            }
          }
          if (unit.kind === 'filter') {
            const bank = parts.find(p => p.kind === 'bank' && p.normal[0] === nx && p.normal[1] === nz)!;
            expect(bank.mount[1]).toBeCloseTo(y);
            expect(Math.abs((x - bank.mount[0]) * nz - (z - bank.mount[2]) * nx)).toBeGreaterThan((width + bank.width) / 2);
          }
        }
      }
    }
    expect(corners).toBeGreaterThan(0);
    expect(sills).toBeGreaterThan(0);
    expect(mounted).toEqual(new Set(['grille', 'filter', 'shutter', 'exchanger', 'brace', 'coolingLoop', 'coolingRiser', 'filterBank']));
  });

  const stations = ['uplink', 'repeater', 'chillers', 'relay', 'switchroom', 'manifold', 'scrubber', 'pump', 'rectifier'] as const;
  it('supports every station fitting and leaves its neighbours and rear ports clear', () => {
    const { plan } = buildMap(map);
    for (const form of stations) {
      const size = stationSize(form);
      addRoofConcrete(plan, [{ building: 0, part: { form, size, foot: [0, 0, 0], yaw: 0 } }]);
      const blocks = plan.kinds[plan.kinds.length - 1].blocks!, base = blocks[0];
      for (const b of blocks) {
        const fittings: Equipment[] = [];
        detailBlock(b, 0, 0, () => {}, undefined, unit => fittings.push(unit));
        if (isDeckPart(b.face) || b.face === 'cowl') {
          expect(blocks.some(s => s.y1 === b.y0 && Math.abs(s.x - b.x) + b.w / 2 <= s.w / 2 + 1e-6 &&
            Math.abs(s.z - b.z) + b.d / 2 <= s.d / 2 + 1e-6)).toBe(true);
          expect(fittings[0].kind).toBe(b.face);
        }
        if (b.face === 'access') expect(fittings[0].kind).toBe('shutter');
        if (b.ports) expect(fittings.slice(-3).map(p => p.kind)).toEqual(['exchanger', 'pair', 'pair']);
        for (const unit of fittings) {
          expect(blocks.some(s => s !== b && blockedBy(unit, s)), form + ' ' + unit.kind).toBe(false);
          const points: number[][] = [];
          drawEquipment(unit, [], face => points.push(...face));
          expect(points.every(([x, y, z]) => Math.abs(x) < base.w / 2 && Math.abs(z) < base.d / 2 &&
            y >= base.y1 - 1e-6 && y <= size[1] + 1e-6)).toBe(true);
          if (unit.kind !== 'exchanger') expect(Math.min(...points.map(p => p[1]))).toBeCloseTo(b.y0);
          if ((form === 'chillers' || form === 'scrubber') && unit.kind === 'pair') {
            const [x, y, z] = unit.mount;
            const branch = blocks.find(s => s.face === 'conduit' && s.x === x && s.y0 === y)!;
            expect(branch.z + branch.d / 2).toBeCloseTo(z - unit.depth);
            expect(blocks.some(s => s.face === 'conduit' && s.w === base.w &&
              Math.abs(s.z - (branch.z - branch.d / 2)) < 1e-6)).toBe(true);
          }
          if (b.sill && unit.normal[1] === 1) {
            expect(unit.mount[2]).toBeCloseTo(b.z + b.d / 2);
            expect(unit.depth).toBeLessThanOrEqual(b.sill);
          } else if (unit.kind === 'pair' || unit.kind === 'exchanger') {
            expect(unit.normal).toEqual([0, -1]);
            expect(Math.max(...points.map(p => p[2]))).toBeGreaterThan(b.z - b.d / 2);
          }
        }
      }
    }
  });

  it('lands the pitched covers and packs against the rail and seats both terminal feeds', () => {
    const { plan } = buildMap(map);
    for (const form of ['pump', 'rectifier', 'lift'] as const) {
      const size: [number, number, number] = form === 'lift' ? [12, 6, 8] : stationSize(form);
      addRoofConcrete(plan, [{ building: 0, part: { form, size, foot: [0, 0, 0], yaw: 0 } }]);
      const blocks = plan.kinds[plan.kinds.length - 1].blocks!;
      const covers = blocks.filter(b => b.face === 'hatch' || b.face === 'powerPack' || b.face === 'feeder');
      expect(covers.map(b => b.face)).toEqual(form === 'pump' ? ['hatch', 'feeder', 'feeder'] : ['powerPack', 'powerPack']);
      for (const cover of covers) {
        expect(blocks.some(b => b.face === 'spine' && b.y0 === cover.y0 &&
          Math.abs(b.x - cover.x) + cover.w / 2 <= b.w / 2 &&
          Math.abs(b.z + b.d / 2 - (cover.z - cover.d / 2)) < 1e-6)).toBe(true);
        expect(cover.y1).toBeLessThanOrEqual(size[1]);
      }
      const towers = blocks.filter(b => b.face === 'terminal');
      expect(towers).toHaveLength(form === 'lift' ? 0 : 2);
      for (const tower of towers) {
        expect(tower.z + tower.d / 2).toBeLessThanOrEqual(size[2] / 2 - 0.18 + 1e-6);
        const leads = blocks.filter(b => b.face === 'conduit' && Math.abs(tower.x - b.x) < tower.w / 2);
        expect(leads).toHaveLength(2);
        for (const p of leads) {
          expect(p.z + p.d / 2).toBeCloseTo(tower.z - tower.d / 2);
          expect(blocks.some(b => b.face === 'spine' && p.y0 >= b.y0 && p.y1 <= b.y1 &&
            Math.abs(p.x - b.x) + p.w / 2 <= b.w / 2 &&
            Math.abs(p.z - p.d / 2 - (b.z + b.d / 2)) < 1e-6)).toBe(true);
        }
      }
    }
  });

  it('lines up the two antenna bays across a clear route to the shutter', () => {
    const { plan } = buildMap(map);
    addRoofConcrete(plan, [{ building: 0, part: { form: 'uplink', size: stationSize('uplink'), foot: [0, 0, 0], yaw: 0 } }]);
    const blocks = plan.kinds[plan.kinds.length - 1].blocks!;
    const door = blocks.find(b => b.face === 'access')!;
    const masts = blocks.filter(b => b.face === 'aerial');
    expect(masts).toHaveLength(2);
    expect(masts[1]).toMatchObject({ x: -masts[0].x, y0: masts[0].y0, z: masts[0].z, y1: masts[0].y1 });
    for (const m of masts) {
      const wall = blocks.find(b => b.ports && b.x === m.x)!;
      const cooler = blocks.find(b => b.face === 'cooler' && b.x === m.x)!;
      expect(wall.z).toBe(m.z);
      expect(cooler.z - cooler.d / 2).toBeCloseTo(wall.z + wall.d / 2);
    }
    expect(door.x).toBe(0);
    expect(blocks.some(b => b.y1 > door.y0 && b.y0 < door.y1 && b.z + b.d / 2 > door.z + door.d / 2 &&
      Math.abs(b.x) - b.w / 2 < door.w / 2 - 1e-6)).toBe(false);
  });

  it('steps the relay masts down on one beam and connects the cooling wing across the gap', () => {
    const { plan } = buildMap(map);
    addRoofConcrete(plan, [{ building: 0, part: { form: 'relay', size: stationSize('relay'), foot: [0, 0, 0], yaw: 0 } }]);
    const blocks = plan.kinds[plan.kinds.length - 1].blocks!;
    const room = blocks.find(b => b.face === 'access')!;
    const [tall, short] = blocks.filter(b => b.face === 'aerial');
    expect(tall.y1).toBeGreaterThan(short.y1);
    expect(tall.y0).toBe(short.y0);
    for (const mast of [tall, short]) expect(Math.abs(mast.x - room.x) + mast.w / 2).toBeLessThan(room.w / 2);
    const bank = blocks.find(b => b.ports)!;
    const [a, b] = blocks.filter(b => b.face === 'trunk');
    expect(a.d).toBeLessThan(b.d);
    for (const duct of [a, b]) {
      expect(duct.z - duct.d / 2).toBeCloseTo(bank.z + bank.d / 2);
      expect(duct.x - duct.w / 2).toBeGreaterThan(room.x + room.w / 2);
    }
    const pipes = blocks.filter(b => b.face === 'conduit' && b.w > b.d);
    expect(pipes).toHaveLength(2);
    for (const pipe of pipes) {
      expect(pipe.x - pipe.w / 2).toBeCloseTo(room.x + room.w / 2);
      expect(pipe.x + pipe.w / 2).toBeCloseTo(bank.x - bank.w / 2);
      expect(pipe.y1).toBeLessThan(Math.min(room.y1, bank.y1));
    }
  });

  it('plumbs each staggered pressure column into the tank main', () => {
    const { plan } = buildMap(map);
    addRoofConcrete(plan, [{ building: 0, part: { form: 'manifold', size: stationSize('manifold'), foot: [0, 0, 0], yaw: 0 } }]);
    const blocks = plan.kinds[plan.kinds.length - 1].blocks!;
    const [base, main] = blocks;
    const columns = blocks.filter(b => b.face === 'vessel');
    expect(columns).toHaveLength(2);
    expect(columns[0].z).toBeLessThan(columns[1].z);
    expect(columns[0].y1).toBeGreaterThan(columns[1].y1);
    for (const column of columns) {
      const pipes = blocks.filter(p => p.face === 'conduit' && Math.abs(p.x - column.x) < column.w / 2);
      expect(pipes).toHaveLength(2);
      for (const p of pipes) {
        expect(p.z - p.d / 2).toBeCloseTo(main.z + main.d / 2);
        expect(p.z + p.d / 2).toBeCloseTo(column.z - column.d / 2);
        expect(p.y0).toBeGreaterThan(base.y1);
        expect(p.y1).toBeLessThan(main.y1);
      }
    }
  });

  it('omits the exchanger and pipes when a neighbour blocks the housing', () => {
    const { plan } = buildMap(map);
    addRoofConcrete(plan, [{ building: 0, part: { form: 'chillers', size: stationSize('chillers'), foot: [0, 0, 0], yaw: 0 } }]);
    const station = plan.kinds[plan.kinds.length - 1];
    const base = station.blocks![0], housing = station.blocks!.find(b => b.face === 'compressor')!;
    const blocker: KitBlock = { ...base, w: 1, d: 1, x: housing.x, z: housing.z + housing.d / 2, y0: base.y1, y1: 2 };
    const metal = (blocks: KitBlock[]) => kindGeometry({ ...station, blocks }, 0, false).building.getAttribute('servicePipe');
    expect(metal([base, housing])).toBeDefined();
    expect(metal([base, housing, blocker])).toBeUndefined();
  });

  it('seats both vented cowls on the exhaust stacks and preserves their height at distance', () => {
    const { plan } = buildMap(map);
    addRoofConcrete(plan, [{ building: 0, part: { form: 'exhaust', foot: [0, 0, 0], yaw: 0, size: [12, 6, 8] } }]);
    const k = plan.kinds[plan.kinds.length - 1];
    const caps = k.blocks!.filter(b => b.face === 'cowl');
    expect(caps).toHaveLength(2);
    for (const cap of caps) {
      const stack = k.blocks!.find(b => b.x === cap.x && b.y1 === cap.y0)!;
      expect(stack).toMatchObject({ face: 'fins', z: cap.z, w: cap.w, d: cap.d });
      const points: number[][] = [];
      detailBlock(cap, 1, 0, () => {}, undefined, unit => {
        expect(k.blocks!.some(b => b !== cap && blockedBy(unit, b))).toBe(false);
        drawEquipment(unit, [], face => points.push(...face));
      });
      expect(Math.min(...points.map(p => p[1]))).toBeCloseTo(stack.y1);
      expect(Math.max(...points.map(p => p[1]))).toBeCloseTo(cap.y1);
    }
    for (const lod of [0, 1, 2]) {
      const g = kindGeometry(k, lod).building;
      checkClosed(g, 0, g.attributes.position.count);
      expect(g.boundingBox!.max.y).toBeCloseTo(k.size[1]);
    }
  });

  it('removes a whole pipe assembly when a cut reaches it and keeps the opposite wall intact', () => {
    const k = kind(map);
    const wall: KitBlock = { face: 'plates', x: 0, z: 0, w: 48, d: 40, y0: 0, y1: 164, corner: 3 };
    k.blocks = [wall];
    const parts: Equipment[] = [];
    detailBlock(wall, k.seed, 0, () => {}, undefined, part => parts.push(part));
    const run = parts.find(p => p.kind === 'pair' || p.kind === 'single')!;
    const [x, y, z] = run.mount;
    const centre = y + run.height / 2;
    const countMetal = () => {
      const g = kindGeometry(k, 0, false).building;
      checkClosed(g, 0, g.attributes.position.count);
      return Array.from(g.attributes.servicePipe.array).filter(Boolean).length;
    };
    const before = countMetal();
    let lost = 0;
    drawEquipment(run, [], p => { lost += (p.length - 2) * 3; });
    k.cuts = [{ x0: x - 1, x1: x + 1, y0: centre - 1, y1: centre + 1, z0: z - 1, z1: z + 1 }];
    expect(before).toBeGreaterThan(lost);
    expect(countMetal()).toBe(before - lost);
  });

  it('fills the requested envelope, from small podiums to broad towers', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const w = 6 + (seed * 37) % 90, d = 6 + (seed * 53) % 50, h = 6 + seed * 1.4;
      const bs = designKit(seed, w, d, h, seed % 2 ? 'scifi' : 'brutalist', false);
      expect(bs.length).toBeGreaterThan(2);
      expect(Math.max(...bs.map(b => b.y1))).toBeCloseTo(h);
      let outside = 0;
      for (const b of bs) {
        detailBlock(b, seed, 0, (lower, y0, y1, _color, upper = lower) => {
          if (y0 < -1e-6 || y1 > h + 1e-6 || !Number.isFinite(y0 + y1)) outside++;
          for (const [x, z] of [...lower, ...upper]) {
            if (Math.abs(x) > w / 2 + 1e-6 || Math.abs(z) > d / 2 + 1e-6 || !Number.isFinite(x + z)) outside++;
          }
        });
        expect(b.y1).toBeGreaterThan(b.y0);
        expect(Math.abs(b.x) + b.w / 2).toBeLessThanOrEqual(w / 2 + 1e-6);
        expect(Math.abs(b.z) + b.d / 2).toBeLessThanOrEqual(d / 2 + 1e-6);
      }
      expect(outside, `seed ${seed}`).toBe(0);
    }
  });

  it('keeps the inspection covers accessible under rotated roof layouts', () => {
    let checked = 0;
    for (let seed = 1; seed <= 32; seed++) {
      const { plan } = buildMap({ ...map, seed, blocks: [{ min: [-29, 0, -22], max: [29, 164, 22] }] });
      const host = plan.sections[0], k = plan.kinds[host.kind];
      const angle = host.turn * Math.PI / 2, c = Math.cos(angle), s = Math.sin(angle);
      for (const b of k.blocks!.filter(b => b.y1 === k.roof)) for (const cover of roofCourses(b).covers) {
        for (const part of plan.sections) {
          const item = plan.kinds[part.kind];
          if (item.plinthCorner === undefined || Math.abs(part.pos[1] - 164) > 0.01) continue;
          const dx = part.pos[0] - host.pos[0], dz = part.pos[2] - host.pos[2];
          const u = c * dx - s * dz, v = s * dx + c * dz;
          const a = item.size[0] * part.scale[0] / 2, d = item.size[2] * part.scale[2] / 2;
          const swap = Math.abs(Math.round(part.turn - host.turn)) % 2;
          expect(Math.abs(u - cover.x * host.scale[0]) >= (swap ? d : a) + cover.w * host.scale[0] / 2 ||
            Math.abs(v - cover.z * host.scale[2]) >= (swap ? a : d) + cover.d * host.scale[2] / 2, 'seed ' + seed).toBe(true);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(40);
  });

  it('keeps roof channels shallow and the beds, feed lines and kit housings closed', () => {
    const { plan } = buildMap({ ...map, seed: 20, blocks: [{ min: [-29, 0, -22], max: [29, 164, 22] }] });
    const k = plan.kinds[plan.sections[0].kind];
    const g = kindGeometry(k, 0, false).building;
    checkClosed(g, 0, g.attributes.position.count);
    const top = k.roof!, ys = g.attributes.position;
    expect(g.boundingBox!.max.y).toBeCloseTo(top);
    expect(Array.from({ length: ys.count }, (_, i) => ys.getY(i)).filter(y => y < top - 0.01 && y > top - 0.07).length)
      .toBeGreaterThan(20);
    const first = plan.kinds.length;
    addRoofConcrete(plan, ([...stations, 'generator', 'tanks', 'turbine', 'lift'] as const).map(form => ({
      building: 0, part: { form, foot: [0, 0, 0], size: [12, 6, 8], yaw: 0 },
    })));
    for (const item of plan.kinds.slice(first)) for (const lod of [0, 1, 2]) {
      const mesh = kindGeometry(item, lod, false).building;
      checkClosed(mesh, 0, mesh.attributes.position.count);
      expect(mesh.boundingBox!.max.y).toBeLessThanOrEqual(item.size[1] + 1e-5);
    }
  });

  it('keeps rooftop equipment away from damage without clearing the whole roof', () => {
    const m = { ...map, blocks: [{ min: [-44, 0, -40], max: [44, 210, 40] }] as RuinMap['blocks'] };
    const props = buildMap(m).plan.roofSites![0].props;
    const [x, y, z] = props[0].foot;
    const hit: RuinPrism = { poly: [[x - 2, z - 2], [x + 2, z - 2], [x + 2, z + 2], [x - 2, z + 2]], y0: y - 8, y1: y + 8 };
    const remaining = buildMap({ ...m, cuts: [hit] }).plan.roofSites![0].props;
    expect(remaining).not.toContainEqual(props[0]);
    expect(remaining).toContainEqual(props.at(-1));
  });

  it('changes the structure with the seed and preserves the mesh at a fixed seed', () => {
    const variants = Array.from({ length: 48 }, (_, i) => kind({ ...map, seed: i + 1 }).blocks!.map(b => b.face).join());
    expect(new Set(variants).size).toBeGreaterThanOrEqual(6);
    const mesh = () => kindGeometry(kind(map), 0).building;
    const a = mesh(), b = mesh();
    for (const attr of ['position', 'color']) expect(a.getAttribute(attr).array).toEqual(b.getAttribute(attr).array);
  });

  it('varies the concrete mix by seed and keeps the same neutral palette through cuts and LOD changes', () => {
    const mixes = new Set<number>();
    const k = kind({ ...map, cuts: [cut] });
    for (let seed = 1; seed <= 8; seed++) {
      // Hold the massing constant to isolate the colour of the pour.
      const variants = [0, 1, 2].map(lod => kindGeometry({ ...k, seed }, lod).building);
      const first = variants[0].getAttribute('color');
      mixes.add(first.getX(0) / first.getZ(0));
      for (const geometry of variants) {
        const colour = geometry.getAttribute('color');
        expect(colour.getX(0)).toBe(first.getX(0));
        expect(colour.getZ(0)).toBe(first.getZ(0));
        let saturation = 0;
        for (let i = 0; i < colour.count; i++) {
          const r = colour.getX(i), g = colour.getY(i), b = colour.getZ(i);
          saturation = Math.max(saturation, 1 - Math.min(r, g, b) / Math.max(r, g, b));
        }
        expect(saturation).toBeLessThan(0.4);
      }
    }
    expect(mixes.size).toBe(8);
  });

  it('allows setbacks along the broad axis and centres expansions over their supports', () => {
    let flares = 0, setbacks = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const parts = designKit(seed, 52, 42, 24 + seed % 260, seed % 2 ? 'scifi' : 'brutalist', false);
      for (const b of parts) {
        expect(b.z).toBe(0);
        if (b.pad) {
          expect(b.pad.z).toBe(b.z);
          if (b.pad.w > b.w || b.pad.d > b.d) {
            expect(b.pad.x).toBe(b.x);
            flares++;
          } else if (b.pad.x !== b.x) setbacks++;
        }
        // A flat step can widen too. Bridges sit on a pair of piers.
        const below = parts.filter(p => p.y1 === b.y0 && p.face !== 'spine');
        if (below.length !== 1) continue;
        const seat = below[0].pad ?? below[0];
        if (b.w > seat.w || b.d > seat.d) expect(b.x).toBeCloseTo(seat.x, 9);
      }
    }
    expect(flares).toBeGreaterThan(0);
    expect(setbacks).toBeGreaterThan(0);
  });

  it('keeps sloping decks over their piers and spans the gap between twin pylons', () => {
    let transfers = 0, spans = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const w = 22 + (37 * seed) % 65, d = 12 + (19 * seed) % (w - 11);
      const parts = designKit(seed, w, d, Math.max(d * 1.18, 28 + seed * 43 % 245), 'scifi', false);
      for (const b of parts) {
        if (b.face === 'transfer') {
          const p = b.pad!, dx = Math.abs(p.x - b.x), dz = Math.abs(p.z - b.z);
          expect(Math.max(dx / b.w, dz / b.d)).toBeLessThan(1 / 6);
          const projection = Math.max(dx + (p.w - b.w) / 2, dz + (p.d - b.d) / 2);
          expect(projection).toBeLessThanOrEqual(1.1 * (b.y1 - b.y0) + 1e-6);
          transfers++;
        }
        if (b.face === 'bridge' && b.w > 0.7 * w) {
          expect(b.x).toBe(0);
          const piers = parts.filter(p => p.y1 === b.y0 && p.face !== 'spine');
          expect(piers).toHaveLength(2);
          for (const p of piers) {
            expect(Math.abs(p.x - b.x)).toBeLessThan(b.w / 2);
            expect(Math.abs(p.z - b.z)).toBeLessThan(b.d / 2);
          }
          const cap = parts.find(p => p.y0 === b.y1 && p.face === 'plates')!;
          expect(piers.some(p => Math.abs(p.x - cap.x) < p.w / 6 && Math.abs(p.z - cap.z) < p.d / 6)).toBe(true);
          spans++;
        }
      }
    }
    expect(transfers).toBeGreaterThan(300);
    expect(spans).toBeGreaterThan(20);
  });

  it('leaves concrete in each individual shaft under automatic side damage', () => {
    let hit = 0;
    for (let seed = 1; seed <= 80; seed++) {
      const city = new RuinCity({ cloud: 0, floor: -40 });
      city.add(seed, [{ min: [-18, 0, -24], max: [18, 168, 24] }], { form: 'kit', ruined: 0, breaches: 1 });
      const k = city.kinds[city.sections[0].kind];
      if (!k.cuts?.length) continue;
      const cuts = k.cuts;
      for (const b of k.blocks!) {
        if (b.face === 'plant' || b.face === 'bridge' || b.face === 'spine') continue;
        const support = supportOf(b);
        for (let y = Math.max(b.y0, cuts[0].y0) + 2; y < Math.min(b.y1, cuts[0].y1); y += 4) {
          const ring = support.at?.(y) ?? support.poly;
          const xs = ring.map(p => p[0]), zs = ring.map(p => p[1]);
          const w = Math.max(...xs) - Math.min(...xs), d = Math.max(...zs) - Math.min(...zs);
          let missing = 0;
          for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) {
            const x = Math.min(...xs) + w * (0.12 + i * 0.095), z = Math.min(...zs) + d * (0.12 + j * 0.095);
            if (cuts.some(c => inCut3(c, x, y, z))) missing++;
          }
          expect(missing, `seed ${seed}, ${b.face} at ${y}`).toBeLessThan(41);
          if (missing) hit++;
        }
      }
    }
    expect(hit).toBeGreaterThan(80);
  });

  it('places cut floors on the actual slope of an overhanging deck', () => {
    const blocks = Array.from({ length: 48 }, (_, i) => designKit(i + 1, 50, 44, 175, 'scifi', false)).flat();
    expect(blocks.some(b => b.round && b.face === 'drum')).toBe(true);
    const deck = blocks.find(b => b.face === 'transfer' && b.pad!.w > b.w * 1.2)!;
    const support = supportOf(deck);
    let checked = 0;
    detailBlock(deck, 1, 0, (lower, y0, y1, _color, upper) => {
      if (!upper || lower.length !== 8) return;
      for (const t of [0.15, 0.5, 0.85]) {
        const ring = support.at!(y0 + (y1 - y0) * t);
        for (let i = 0; i < lower.length; i++) {
          for (const axis of [0, 1]) {
            expect(ring[i][axis]).toBeCloseTo((1 - t) * lower[i][axis] + t * upper[i][axis], 6);
          }
        }
        checked++;
      }
    });
    expect(checked).toBe(3);
  });

  it('seals the structure and rubble across sloping and round walls at every LOD', () => {
    const parts: KitBlock[] = [
      { face: 'drum', round: true, x: 0, z: 0, w: 36, d: 32, y0: 0, y1: 164, corner: 0 },
      { face: 'transfer', x: -6, z: 0, w: 18, d: 18, y0: 0, y1: 164, corner: 1,
        pad: { x: 1, z: 0, w: 42, d: 36 } },
    ];
    const k = kind(map);
    k.size = [48, 164, 40];
    k.cuts = [{ x0: -8, x1: 8, y0: 48, y1: 92, z0: -4, z1: 30 }];
    for (const part of parts) {
      k.blocks = [part];
      for (const lod of [0, 1, 2]) {
        const g = kindGeometry(k, lod).building;
        const { structureVertices, solidVertices } = g.userData;
        if (lod === 0) expect(solidVertices).toBeGreaterThan(structureVertices);
        checkClosed(g, 0, structureVertices);
        checkClosed(g, structureVertices, solidVertices);
        checkClosed(g, solidVertices, g.getAttribute('position').count);
      }
    }
  });

  it('cuts obliquely through a rotated block, including trims, ribs and the core at every LOD', () => {
    const m = { ...map, cuts: [cut] };
    expect(parseMap(JSON.stringify(m))).toEqual(m);
    expect(parseMap(JSON.stringify({ ...map, cuts: [{ ...cut, offset: [1] }] }))).toBeUndefined();
    const { plan, blocks } = buildMap(m), k = plan.kinds[plan.sections[0].kind];
    expect(blocks.some(b => Math.abs(b.max[1] - cut.y0) < 1e-5)).toBe(true);
    const turn = plan.sections[0].turn;
    expect(turn % 2).toBe(1);
    let last = Infinity;
    for (let lod = 0; lod < 3; lod++) {
      const g = kindGeometry(k, lod).building, p = g.getAttribute('position');
      expect(g.getAttribute('color').count).toBe(p.count);
      expect(p.array.every(Number.isFinite)).toBe(true);
      expect(p.count).toBeLessThan(last);
      last = p.count;
      expect(g.boundingBox!.max.toArray()).toEqual([24, 164, 20]);
      expect(g.boundingBox!.min.toArray()).toEqual([-24, 0, -20]);
      let interior = 0, section = 0;
      // The wall ends at the cutter. The remaining vertices are rubble,
      // allowed to protrude from its sides and floor.
      for (let i = 0; i < g.userData.structureVertices; i += 3) {
        const x = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3;
        const y = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3;
        const dz = (turn === 1 ? -x : x) - 9 * (y - cut.y0) / (cut.y1 - cut.y0);
        if (y > cut.y0 + 1e-4 && y < cut.y1 - 1e-4) {
          if (dz > -14 + 1e-4 && dz < 4 - 1e-4) interior++;
          if (Math.abs(dz - 4) < 1e-4) section++;
        }
      }
      expect(interior).toBe(0);
      expect(section).toBeGreaterThan(0);
    }
  });

  it('seals the entire back and sides of a partial cut in solid concrete', () => {
    const k = kind(map);
    k.size = [40, 164, 48];
    k.blocks = [{ x: 0, z: 0, w: 40, d: 48, y0: 0, y1: 164, corner: 2, face: 'plates' }];
    k.cuts = [{ x0: -8, x1: 8, y0: 48, y1: 92, z0: -4, z1: 30 }];
    for (const lod of [0, 1, 2]) {
      const g = kindGeometry(k, lod).building;
      g.setDrawRange(0, g.userData.structureVertices);
      const mesh = new Mesh(g, new MeshBasicMaterial());
      for (let y = 49.3; y < 92; y += 1.7) {
        for (const x of [-7.8, -5, -1, 0.1, 4.5, 7.8]) {
          const back = new Raycaster(new Vector3(x, y, 0), new Vector3(0, 0, -1));
          const hit = back.intersectObject(mesh)[0];
          expect(hit?.distance).toBeGreaterThanOrEqual(3.99999);
          expect(hit.distance).toBeLessThan(4.52);
        }
        for (const side of [-1, 1]) {
          const wall = new Raycaster(new Vector3(0, y, 3), new Vector3(side, 0, 0));
          expect(wall.intersectObject(mesh)[0]?.distance).toBeLessThan(8.52);
        }
      }
    }
  });

  it('packs the space between broken floor slabs with displaced concrete against a sealed core', () => {
    const k = kind(map);
    k.size = [40, 164, 48];
    k.blocks = [{ x: 0, z: 0, w: 40, d: 48, y0: 0, y1: 164, corner: 2, face: 'plates' }];
    k.cuts = [{ x0: -8, x1: 8, y0: 48, y1: 84, z0: -4, z1: 30 }];
    const g = kindGeometry(k, 0).building;
    const { structureVertices, solidVertices } = g.userData;
    const p = g.getAttribute('position'), texture = g.getAttribute('rubble');
    const floors = new Set<number>(), sagging = new Set<number>();
    for (let i = structureVertices; i < solidVertices; i++) {
      if (Math.abs(p.getX(i)) > 7 || p.getZ(i) < -3.8 || p.getZ(i) > -1.5) continue;
      const y = p.getY(i);
      if (Math.abs(texture.getY(i) - 0.98) > 1 / 255) continue;
      if (y % 4 === 0) floors.add(y);
      // Both sides of a sound slab sit on the storey grid or 51cm
      // below it. A buckled edge has to leave both of those planes.
      const drop = Math.ceil(y / 4) * 4 - y;
      if (drop > 0.1 && Math.abs(drop - 0.51) > 0.1) sagging.add(Math.ceil(y / 4));
    }
    expect(floors.size).toBeGreaterThanOrEqual(5);
    expect(sagging.size).toBeGreaterThanOrEqual(2);
    g.setDrawRange(0, solidVertices);
    const mesh = new Mesh(g, new MeshBasicMaterial());
    const depths: number[] = [];
    for (let y = 54; y < 82; y += 4) {
      for (const x of [-5.2, -2.7, 0.1, 3, 5.3]) {
        const hit = new Raycaster(new Vector3(x, y, 0), new Vector3(0, 0, -1)).intersectObject(mesh)[0];
        expect(hit.distance).toBeLessThanOrEqual(4.0001);
        depths.push(4 - hit.distance);
      }
    }
    expect(depths.filter(d => d > 0.1).length).toBeGreaterThan(depths.length * 0.7);
    expect(Math.max(...depths) - Math.min(...depths)).toBeGreaterThan(0.5);
  });

  it('closes cut surfaces and rubble at every LOD within the section budget', () => {
    // This concave shape has an outside edge collinear with an internal
    // diagonal, plus an extra point on the straight run.
    const notch: RuinPrism = { poly: [[-5, -30], [0, -30], [5, -30], [5, 30], [-5, 30], [0, 0]], y0: 26, y1: 70 };
    for (const cuts of [[notch], [cut, notch], [cut, cut], [notch, { ...notch, y0: 70, y1: 104 }]]) {
      const k = kind({ ...map, cuts });
      for (const lod of [0, 1, 2]) {
        const g = kindGeometry(k, lod).building;
        const { structureVertices, solidVertices } = g.userData, count = g.getAttribute('position').count;
        checkClosed(g, 0, structureVertices);
        checkClosed(g, structureVertices, solidVertices);
        checkClosed(g, solidVertices, count);
        const clean = kindGeometry(k, lod, false).building.getAttribute('position').count;
        expect((count - clean) / 3).toBeLessThanOrEqual([10000, 880, 12][lod]);
        expect(g.groups.length).toBe(0);
        const [w, h, d] = k.size;
        const { min, max } = g.boundingBox!;
        expect(min.x >= -w / 2 && min.y >= 0 && min.z >= -d / 2).toBe(true);
        expect(max.x <= w / 2 && max.y <= h && max.z <= d / 2).toBe(true);
      }
    }
  });

  it('leaves the middle of a narrow slot clear between opposing rubble faces', () => {
    const k = kind(map);
    k.size = [40, 164, 48];
    k.blocks = [{ x: 0, z: 0, w: 40, d: 48, y0: 0, y1: 164, corner: 2, face: 'plates' }];
    k.cuts = [{ x0: -1.5, x1: 1.5, y0: 48, y1: 84, z0: -30, z1: 30 }];
    for (const lod of [0, 1, 2]) {
      const g = kindGeometry(k, lod).building;
      g.setDrawRange(0, g.userData.solidVertices);
      const mesh = new Mesh(g, new MeshBasicMaterial({ side: DoubleSide }));
      for (const x of [-0.65, 0, 0.65]) {
        for (let y = 51; y < 83; y += 0.47) {
          const ray = new Raycaster(new Vector3(x, y, -31), new Vector3(0, 0, 1));
          expect(ray.intersectObject(mesh)).toHaveLength(0);
        }
      }
    }
  });

  it('keeps seeded rubble stable and separates heavy pieces from visual debris', () => {
    const { plan } = buildMap(sampleMap());
    const k = plan.kinds.find(k => k.role === 'block' && k.cuts?.length)!;
    const g = kindGeometry(k, 0).building, again = kindGeometry(k, 0).building;
    const { structureVertices, solidVertices } = g.userData;
    const count = g.getAttribute('position').count;
    expect(structureVertices).toBeGreaterThan(0);
    expect(solidVertices).toBeGreaterThan(structureVertices);
    expect(count).toBeGreaterThan(solidVertices);
    // City collides with the prefix of the same indexed mesh.
    expect(solidVertices % 3).toBe(0);
    expect(g.index!.array.every((v, i) => v === i)).toBe(true);
    for (const name of ['position', 'color', 'normal', 'uv', 'rubble']) {
      const a = g.getAttribute(name), b = again.getAttribute(name);
      expect(a.count).toBe(count);
      expect(a.array.every((v, i) => Number.isFinite(v) && v === b.array[i])).toBe(true);
    }
    const weights = g.getAttribute('rubble');
    expect(weights.normalized).toBe(true);
    expect(weights.itemSize).toBe(2);
    expect(weights.array.some((v, i) => i % 2 === 0 && v > 204)).toBe(true);
    expect(weights.array.some((v, i) => i % 2 === 1 && v > 204)).toBe(true);
    const normals = g.getAttribute('normal'), n = new Vector3(), m = new Vector3();
    let rounded = 0, flat = 0;
    for (let i = structureVertices; i < count; i += 3) {
      if (n.fromBufferAttribute(normals, i).dot(m.fromBufferAttribute(normals, i + 1)) < 0.999) rounded++;
      else flat++;
    }
    expect(rounded).toBeGreaterThan(50);
    expect(flat).toBeGreaterThan(rounded);
    const clean = kindGeometry(k, 0, false).building;
    expect(clean.hasAttribute('rubble')).toBe(false);
    expect(clean.userData.solidVertices).toBeUndefined();
    expect(clean.getAttribute('position').count).toBeLessThan(count);
    const far = kindGeometry(k, 2).building;
    expect(far.hasAttribute('rubble')).toBe(false);
    expect(far.userData.solidVertices).toBe(far.getAttribute('position').count);
    expect(far.userData.solidVertices).toBeGreaterThan(far.userData.structureVertices);
  });

  it('rests rubble on the surviving sill when a second cut passes through it', () => {
    const slot: RuinPrism = { poly: [[-5, -30], [5, -30], [5, 30], [-5, 30]], y0: 26, y1: 70 };
    const { plan } = buildMap({ ...map, cuts: [cut, slot] });
    const sec = plan.sections[0], g = kindGeometry(plan.kinds[sec.kind], 0).building;
    const p = g.getAttribute('position'), { structureVertices, solidVertices } = g.userData;
    // Raycast only the building itself, without the rubble on top.
    g.setDrawRange(0, structureVertices);
    const mesh = new Mesh(g, new MeshBasicMaterial({ side: DoubleSide }));
    const feet = new Map<string, Vector3>();
    for (let i = structureVertices; i < solidVertices; i++) {
      const y = p.getY(i);
      if (y < cut.y0 - 0.02 || y > cut.y0 + 0.001) continue;
      const x = p.getX(i), z = p.getZ(i);
      expect(Math.abs(sec.turn % 2 ? z : x)).toBeGreaterThanOrEqual(4.999);
      feet.set(`${Math.round(x)},${Math.round(z)}`, new Vector3(x, cut.y0 + 0.1, z));
    }
    expect(feet.size).toBeGreaterThan(5);
    for (const foot of feet.values()) {
      const down = new Raycaster(foot, new Vector3(0, -1, 0));
      expect(down.intersectObject(mesh)[0]?.point.y).toBeCloseTo(cut.y0, 4);
    }
  });

  it('opens a clear flight path and leaves the landing surface at the specified height', () => {
    const { plan, blocks } = buildMap({ ...map, cuts: [cut] });
    const sec = plan.sections[0], k = plan.kinds[sec.kind];
    const floor = blocks.find(b => Math.abs(b.max[1] - cut.y0) < 1e-5)!;
    const x = (floor.min[0] + floor.max[0]) / 2, z = (floor.min[2] + floor.max[2]) / 2;
    for (const lod of [0, 1, 2]) {
      const mesh = new Mesh(kindGeometry(k, lod).building, new MeshBasicMaterial({ side: DoubleSide }));
      mesh.rotation.y = sec.turn * Math.PI / 2;
      mesh.updateMatrixWorld();
      const path = new Raycaster(new Vector3(-35, 60, -2), new Vector3(1, 0, 0));
      expect(path.intersectObject(mesh)).toHaveLength(0);
      const down = new Raycaster(new Vector3(x, cut.y0 + 2, z), new Vector3(0, -1, 0));
      expect(down.intersectObject(mesh)[0]?.point.y).toBeCloseTo(cut.y0, 4);
    }
  });

  it('keeps a roof at the lower end of a slanted cut that exits through the opposite edge', () => {
    const blocks: RuinMap['blocks'] = [{ min: [-20, 0, -20], max: [20, 32, 20] }];
    const slope: RuinPrism = { poly: [[-24, -25], [-8, -25], [-8, 25], [-24, 25]], y0: 8, y1: 40, offset: [40, 0] };
    const built = buildMap({ ...map, blocks, cuts: [slope] });
    const roofAt = (x: number) => built.blocks.some(b => b.max[1] === 32 && b.min[0] < x && b.max[0] > x);
    expect(roofAt(-10)).toBe(true);
    expect(roofAt(12)).toBe(false);
  });

  it('passes through both sides of a concave, multi-block opening without internal partitions', () => {
    const blocks: RuinMap['blocks'] = [
      { min: [-32, 0, -18], max: [0, 34, 18] },
      { min: [0, 0, -18], max: [32, 34, 18] },
    ];
    const l: RuinPrism = { poly: [[-40, -14], [40, -14], [40, 0], [-7, 0], [-7, 25], [-40, 25]], y0: 8, y1: 28 };
    const { plan } = buildMap({ ...map, blocks, cuts: [l] });
    const meshes = plan.sections.map(sec => {
      const mesh = new Mesh(kindGeometry(plan.kinds[sec.kind], 0).building, new MeshBasicMaterial({ side: DoubleSide }));
      mesh.position.set(...sec.pos);
      mesh.rotation.y = sec.turn * Math.PI / 2;
      mesh.updateMatrixWorld();
      return mesh;
    });
    const across = (y: number, z: number) => new Raycaster(new Vector3(-44, y, z), new Vector3(1, 0, 0)).intersectObjects(meshes);
    expect(across(15, -5)).toHaveLength(0);
    // The rubble projects into the opening. Its solid backing must
    // still end exactly on the authored edge of the concave cutter.
    expect(across(15, 9)[0].point.x).toBeGreaterThanOrEqual(-9.2);
    expect(across(33.9, -5)[0].point.x).toBeLessThan(-24);
    for (const m of meshes) m.geometry.setDrawRange(0, m.geometry.userData.structureVertices);
    expect(across(15, -5)).toHaveLength(0);
    expect(across(15, 9)[0].point.x).toBeCloseTo(-7, 4);
  });

  it('removes every part of a block when a cutter engulfs it', () => {
    const m = { ...map, cuts: [{ ...cut, y0: -5, y1: 200, offset: undefined, poly: [[-30, -30], [30, -30], [30, 30], [-30, 30]] } as RuinPrism] };
    const k = kind(m);
    expect(inCut3(k.cuts![0], 0, 12, 0)).toBe(true);
    expect(kindGeometry(k, 0).building.getAttribute('position').count).toBe(0);
    expect(buildMap(m).blocks).toEqual([]);
  });
});
