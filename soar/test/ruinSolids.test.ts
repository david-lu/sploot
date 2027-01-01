import { Ray, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { cutterFaces, cutPour } from '../src/blockCuts';
import { DebrisBed } from '../src/debrisBed';
import source from '../src/destruction.json';
import { buildMap } from '../src/ruinMap';
import { kindGeometry } from '../src/ruinMeshes';
import { DEFAULT_DESTRUCTION, type Plane } from '../src/ruins';
import type { Vec3 } from '../src/world';

// Check shells separately. A sheet doubled back on itself has balanced
// edges, as do two different pieces welded at a single four-face edge.
function checkSolids(p: Vector3[], indices: number[]) {
  const owner = new Map<number, number>();
  const count = p.length;
  for (let i = 0; i < indices.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = indices[i + j], b = indices[i + (j + 1) % 3];
      const key = a * count + b;
      if (a === b || owner.has(key)) throw Error('Collapsed or multiply owned directed edge');
      owner.set(key, i);
    }
  }
  const seen = new Set<number>();
  const u = new Vector3(), v = new Vector3();
  let pieces = 0;
  for (let start = 0; start < indices.length; start += 3) {
    if (seen.has(start)) continue;
    const faces = new Set([start]), origin = p[indices[start]];
    let volume = 0, area = 0;
    for (const i of faces) {
      seen.add(i);
      const a = p[indices[i]], b = p[indices[i + 1]], c = p[indices[i + 2]];
      const n = u.subVectors(b, a).cross(v.subVectors(c, a));
      if (!(n.lengthSq() > 0)) throw Error('Degenerate triangle');
      area += n.length() / 2;
      volume += n.dot(v.subVectors(a, origin)) / 6;
      for (let j = 0; j < 3; j++) {
        const reverse = indices[i + (j + 1) % 3] * count + indices[i + j];
        const next = owner.get(reverse);
        if (next === undefined) throw Error('Unsealed edge');
        faces.add(next);
      }
    }
    expect(faces.size).toBeGreaterThanOrEqual(4);
    expect(2 * volume / area, 'effective thickness in metres').toBeGreaterThan(0.001);
    pieces++;
  }
  return pieces;
}

describe('shattered concrete', () => {
  it('uses a denser chipped version of each rock at close range', () => {
    expect(source.chipped.length).toBe(source.rocks.length);
    expect(source.chipped.every((m, i) => m.t.length >= 3 * source.rocks[i].t.length)).toBe(true);
  });

  it('keeps every packed Blender asset solid without folds after simplification', () => {
    const ray = new Ray(), hit = new Vector3();
    for (const { p, t } of [...source.bays.flat(), ...source.rocks, ...source.chipped]) {
      const points = Array.from({ length: p.length / 3 }, (_, i) => new Vector3().fromArray(p, i * 3));
      expect(checkSolids(points, t)).toBe(1);
      // Intersect each distinct edge with all triangles except those
      // touching its endpoints. Include the opposite face of a fold.
      for (let i = 0; i < t.length; i++) {
        const a = t[i], b = t[i % 3 === 2 ? i - 2 : i + 1];
        if (a > b) continue;
        ray.origin.copy(points[a]);
        ray.direction.subVectors(points[b], points[a]);
        const length = ray.direction.length();
        ray.direction.normalize();
        for (let j = 0; j < t.length; j += 3) {
          const u = t[j], v = t[j + 1], w = t[j + 2];
          if (u === a || u === b || v === a || v === b || w === a || w === b) continue;
          if (!ray.intersectTriangle(points[u], points[v], points[w], false, hit)) continue;
          const d = ray.origin.distanceTo(hit);
          if (d > 1e-5 && d < length - 1e-5) throw Error('Edge passes through a face');
        }
      }
    }
  });

  it('rejects a paper-thin remnant even if its whole back is still attached', () => {
    const box = (r: number, z0: number): Plane[] => [
      { n: [0, 0, -1], d: -z0 }, { n: [0, 0, 1], d: r },
      { n: [1, 0, 0], d: r }, { n: [-1, 0, 0], d: r },
      { n: [0, 1, 0], d: r }, { n: [0, -1, 0], d: r },
    ];
    const solid = cutterFaces(box(2, 0)).map(f => ({ n: f.n, pts: f.points }));
    const cut = (z: number) => cutPour(solid, [cutterFaces(box(3, z))], true);
    expect(cut(0.004)).toHaveLength(0);
    expect(cut(0.4)).toHaveLength(6);
  });

  it('seats both skins together on three bearings and rejects a steep drop', () => {
    const bed = new DebrisBed(0);
    bed.add([0, 0, 0], [4, 2, 0], [0, 0, 4]);
    const foot: Vec3[] = [[0.5, 2, 0.5], [2, 2, 0.5], [0.5, 2, 2]];
    const top: Vec3[] = foot.map(([x, y, z]) => [x, y + 0.4, z]);
    expect(bed.settle([...foot, ...top], foot, 0.5, 0)).toBe(true);
    for (const [i, [x, y, z]] of foot.entries()) {
      expect(y).toBeCloseTo(bed.height(x, z));
      expect(top[i][1] - y).toBeCloseTo(0.4);
    }
    const before = structuredClone(foot);
    bed.add([0, 0, 0], [4, 12, 0], [0, 0, 4]);
    expect(bed.settle([...foot, ...top], foot, 0.5, 0)).toBe(false);
    expect(foot).toEqual(before);
  });

  it('emits separate closed solids for overlapping blocks, slopes and impacts at all distances', () => {
    const { plan } = buildMap({
      seed: 7, blocks: [{ min: [-20, 0, -24], max: [20, 164, 24] }],
      style: 'mixed', damage: 0, bridges: false, cuts: [],
    });
    const k = plan.kinds[plan.sections[0].kind];
    k.size = [40, 164, 48];
    k.blocks = [-4, 4].map(x => ({ x, z: 0, w: 32, d: 48, y0: 0, y1: 164, corner: 2, face: 'plates' }));
    for (const seed of [0, 3, 7]) {
      k.destruction = { ...DEFAULT_DESTRUCTION, seed, debris: 1, rebar: 1 };
      k.cuts = [{ x0: -12, x1: 12, y0: 48, y1: 84, z0: -4, z1: 30 }];
      if (seed) {
        const { plan } = buildMap({
          seed, style: 'mixed', damage: 0, bridges: false, blocks: [{ min: [-20, 0, -24], max: [20, 164, 24] }],
          cuts: [{ poly: [[-14, 0], [14, 0], [14, 28], [-14, 28]], y0: 54, y1: 82, impact: { seed, noise: 1 } }],
        });
        k.cuts = plan.kinds[plan.sections[0].kind].cuts;
      }
      for (const lod of [0, 1, 2]) {
        const g = kindGeometry(k, lod).building, position = g.attributes.position;
        const ids = new Map<string, number>(), p: Vector3[] = [], indices: number[] = [];
        for (let i = g.userData.structureVertices; i < position.count; i++) {
          const q = new Vector3().fromBufferAttribute(position, i), key = q.toArray().join(',');
          if (!ids.has(key)) ids.set(key, p.push(q) - 1);
          indices.push(ids.get(key)!);
        }
        expect(checkSolids(p, indices)).toBeGreaterThan(0);
      }
    }
  });
});
