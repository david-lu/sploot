/** Sections baked by scripts/bake-destruction.py from Destruction Tools.
 * The bake uses metres in Z-up space, packed as millimetres. Each pair
 * of storeys has one continuous crest, actual openings and a solid sill. */
import source from './destruction.json';
import { rng } from './kitBlocks';
import { FLOOR, type Plane } from './ruins';
import { along, delta, dot, length, mix } from './ruinVectors';
import type { Vec3 as V } from './world';

export type Wall = { poly: V[]; n: V; planes: Plane[]; out: V; side: V; lo: number; hi: number; area: number; seed: number };
export type Section = { left: V; right: V; width: number };
type Mesh = { p: number[]; t: number[] };
function unpack(mesh: Mesh) {
  const vertices: V[] = [];
  for (let i = 0; i < mesh.p.length; i += 3) {
    vertices.push([mesh.p[i] / 1000, mesh.p[i + 1] / 1000, mesh.p[i + 2] / 1000]);
  }
  return { vertices, indices: mesh.t };
}

export const rocks = source.rocks.map(unpack);
export const chippedRocks = source.chipped.map(unpack);
export const rockCost = Math.max(...chippedRocks.map(r => r.indices.length / 3));
const designs = source.bays.map(stages => stages.map(mesh => ({ ...unpack(mesh), lost: mesh.lost })));

// Hold the same locations across the collapse dial, even when the
// less damaged stage happens to take fewer triangles.
export const bayCost = Math.max(...designs.flat().map(b => b.indices.length / 3));

export function sectionAt({ poly, side }: Wall, y: number): Section | undefined {
  let left: V | undefined, right: V | undefined;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if ((a[1] > y) === (b[1] > y)) continue;
    const p = mix(a, b, (y - a[1]) / (b[1] - a[1]));
    if (!left || dot(p, side) < dot(left, side)) left = p;
    if (!right || dot(p, side) > dot(right, side)) right = p;
  }
  if (!left || !right) return;
  const width = length(delta(right, left));
  if (width > 0.003) return { left, right, width };
}

/** One side of a floor still keys into the core. The other has sheared
 * through the rebar and pitched down as a sheet. Build its two skins
 * together, including the missing wedge on the leading edge. */
export function slabBreak(wall: Wall, y: number, reach: (p: V) => number) {
  const { side, out, n } = wall;
  if (Math.abs(n[1]) > 0.43 || y - wall.lo < 4.4) return;
  const a = sectionAt(wall, y), b = sectionAt(wall, y - 4);
  if (!a || !b) return;
  const left = Math.max(dot(a.left, side), dot(b.left, side)) + 0.2;
  const right = Math.min(dot(a.right, side), dot(b.right, side)) - 0.2;
  if (right - left < 4.2) return;
  const r = rng(wall.seed ^ Math.imul(y, 31847));
  const width = Math.min(right - left, 4.8 + 4.7 * r());
  const start = left + (right - left - width) * r();
  const origin = along(a.left, side, start - dot(a.left, side));
  const rake = n[1] / dot(n, out);
  const at = (x: number, drop: number, depth: number) => {
    const p = along(along(origin, side, x), out, depth + rake * drop);
    p[1] -= drop;
    return p;
  };
  const depth = Math.min(3.2 + 1.15 * r(), ...[0, width].flatMap(x => [reach(at(x, 0, 0)), reach(at(x, 4, 0))]));
  if (depth < 1.98) return;
  const pitch = (1.65 + 1.65 * r()) / depth;
  const split = 2 + Math.floor(3 * r()), end = r() < .5 ? 0 : 6;
  const breaks = Array.from({ length: 7 }, (_, i) => {
    const t = i === 0 || i === 6 ? i : i + (r() - .5) * .72;
    const x = width * t / 6;
    const front = depth * (i === split ? .23 + r() * .24 : i === end ? .24 + r() * .36 : .57 + .41 * r());
    const broken = front * (.68 + .31 * r());
    return { x, front, broken };
  });
  // Keep the original fault and bearings. Chip two smaller steps out
  // of each long run between them, with a different break underneath.
  const section = (x: number, front: number, broken: number) => {
    const drop = front * pitch;
    const lower = Math.max(drop + .12, broken * pitch + .52);
    return { back: at(x, 0, -.09), toe: at(x, drop, front),
      base: at(x, .52, -.09), chip: at(x, lower, broken) };
  };
  const ribs = [];
  for (const [i, a] of breaks.entries()) {
    ribs.push(section(a.x, a.front, a.broken));
    const b = breaks[i + 1];
    if (!b) break;
    for (const t of [0.19 + r() * 0.23, 0.59 + r() * 0.23]) {
      const x = a.x + (b.x - a.x) * t;
      const front = a.front + (b.front - a.front) * t;
      const bite = Math.min(0.32, front * 0.2, (b.x - a.x) * 0.27) * r();
      const edge = front - bite;
      const chip = Math.min(edge * 0.97, a.broken + (b.broken - a.broken) * t - bite * r());
      ribs.push(section(x, edge, chip));
    }
  }
  return ribs;
}

/** Inscribe a prism between two sections of the surviving convex face.
 * One affine map per bay keeps every cut edge, hole and stair-step joined.
 * Limit the projection from both sides to leave a corridor through the cut. */
export function brokenBays(wall: Wall, level: number, budget: number, reach: (p: V) => number) {
  const { lo, hi, seed, side, out } = wall;
  // Steep facets are broken ceiling or floor, not standing walls.
  if (Math.abs(wall.n[1]) > 0.48) return [];
  const stage = Math.round(level * (source.levels.length - 1));
  const random = rng(seed ^ 0xa19f);
  const layers = [];
  for (let y = Math.ceil((lo + 0.65) / FLOOR) * FLOOR; y + 7.55 < hi; y += FLOOR) {
    const bottom = sectionAt(wall, y - 0.52), top = sectionAt(wall, y + 7.5);
    if (!bottom || !top) continue;
    const loSide = Math.max(dot(bottom.left, side), dot(top.left, side));
    const hiSide = Math.min(dot(bottom.right, side), dot(top.right, side));
    const room = hiSide - loSide - 0.68;
    if (room < 4.6) continue;
    layers.push({ y, bottom, top, room, loSide, rank: Math.min(room, 15) * (0.6 + random()) });
  }
  const bays: { y: number; vertices: V[]; indices: number[]; reverse: boolean; lost: number }[] = [];
  for (const { y, bottom, top, room, loSide } of layers.sort((a, b) => b.rank - a.rank)) {
    if (bays.some(bay => Math.abs(bay.y - y) <= 2 * FLOOR)) continue;
    const design = designs[Math.floor(random() * designs.length)][stage];
    if (bayCost > budget) break;
    const width = Math.min(room, 8.8 + 5.4 * random());
    const fraction = 0.09 + random() * 0.82;
    const lip = loSide + 0.34 + (room - width) * fraction;
    const start = (s: Section) => along(s.left, side, lip - dot(s.left, side));
    const foot = start(bottom), head = start(top);
    const depth = Math.min(2.18, ...[foot, head, along(foot, side, width), along(head, side, width)].map(reach));
    if (depth < 1.28) continue;
    const reverse = random() < 0.5;
    const vertices = design.vertices.map(([x, d, z]) => {
      const alongWall = x / source.width;
      const q = mix(foot, head, (z + 0.52) / 8.02);
      const p = along(q, side, width * (reverse ? 1 - alongWall : alongWall));
      return along(p, out, d * depth / (source.depth + 0.02));
    });
    // Blender's +Y is outward. The horizontal basis (side, out, up)
    // reverses handedness unless the plan was mirrored as well.
    const lost = design.lost * (width / source.width) * (depth / (source.depth + 0.02));
    bays.push({ y, vertices, indices: design.indices, reverse, lost });
    budget -= bayCost;
  }
  return bays;
}
