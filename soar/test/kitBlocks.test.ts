import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { detailBlock } from '../src/blockDetail';
import { designKit } from '../src/kitBlocks';
import { buildMap, parseMap, sampleMap, type RuinMap } from '../src/ruinMap';
import { kindGeometry } from '../src/ruinMeshes';
import { inCut3, type RuinPrism } from '../src/ruins';

const map: RuinMap = {
  seed: 7, blocks: [{ min: [-20, 0, -24], max: [20, 164, 24] }],
  cuts: [], style: 'mixed', bridges: false, damage: 0,
};
const cut: RuinPrism = { poly: [[-30, -14], [30, -14], [30, 4], [-30, 4]], y0: 50.5, y1: 84, offset: [0, 9] };
const kind = (m: RuinMap) => {
  const { plan } = buildMap(m);
  return plan.kinds[plan.sections[0].kind];
};

describe('sci-fi brutalist blocks', () => {
  it('fills the requested envelope, from small podiums to broad towers', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const w = 6 + (seed * 37) % 90, d = 6 + (seed * 53) % 50, h = 6 + seed * 1.4;
      const bs = designKit(seed, w, d, h, seed % 2 ? 'scifi' : 'brutalist', false);
      expect(bs.length).toBeGreaterThan(2);
      expect(Math.max(...bs.map(b => b.y1))).toBeCloseTo(h);
      let outside = 0;
      for (const b of bs) {
        detailBlock(b, seed, seed, 0, (lower, y0, y1, _color, upper = lower) => {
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

  it('cuts obliquely through a rotated block, including trims, ribs and intermediate floors at every LOD', () => {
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
      // The wall ends at the cutter. The remaining vertices are rubble
      // and exposed steel, allowed to protrude from its sides and floor.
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
    for (const name of ['position', 'color', 'normal', 'uv']) {
      const a = g.getAttribute(name), b = again.getAttribute(name);
      expect(a.count).toBe(count);
      expect(a.array.every((v, i) => Number.isFinite(v) && v === b.array[i])).toBe(true);
    }
    const clean = kindGeometry(k, 0, false).building;
    expect(clean.userData.solidVertices).toBeUndefined();
    expect(clean.getAttribute('position').count).toBeLessThan(count);
    const far = kindGeometry(k, 2).building;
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
    expect(across(15, 9)[0].point.x).toBeGreaterThanOrEqual(-7.0001);
    expect(across(33.9, -5)[0].point.x).toBeLessThan(-24);
  });

  it('removes every part of a block when a cutter engulfs it', () => {
    const m = { ...map, cuts: [{ ...cut, y0: -5, y1: 200, offset: undefined, poly: [[-30, -30], [30, -30], [30, 30], [-30, 30]] } as RuinPrism] };
    const k = kind(m);
    expect(inCut3(k.cuts![0], 0, 12, 0)).toBe(true);
    expect(kindGeometry(k, 0).building.getAttribute('position').count).toBe(0);
    expect(buildMap(m).blocks).toEqual([]);
  });
});
