/** Contact surfaces in the same local metres as outpostMesh. Keep broad
 * surfaces continuous across trim, seams and individual grille slats. */
import { BARRIER_PROFILE as barrier, CARGO_DECK, shelterProfile, SIZE, type PropKind } from './outpost';
import type { RoofShape, Vec3 } from './world';

interface Part { foot: Vec3; shape: RoofShape }

function box(x: number, bottom: number, z: number, w: number, h: number, d: number): Part {
  return { foot: [x, bottom, z], shape: [w, h, d] };
}

function drum(x: number, bottom: number, z: number, radius: number, height: number): Part {
  return { foot: [x, bottom, z], shape: { radius, height } };
}

function hull(points: number[][], x = 0, z = 0): Part {
  return { foot: [x, 0, z], shape: { vertices: new Float32Array(points.flat()) } };
}

const sides = [-1, 1];
function prism(profile: number[][], depth: number, across = false, x = 0, z = 0) {
  return hull(sides.flatMap(s => profile.map(([u, y]) =>
    across ? [s * depth / 2, y, -u] : [u, y, s * depth / 2])), x, z);
}

function shelter() {
  // Split at the inside corner of the raised fold. A single convex hull
  // would turn the low flat half of the roof into a ramp.
  const [a, b, c, d, e, f, g, h] = shelterProfile(0.1);
  const joint = [c[0] + (d[0] - c[0]) * (f[1] - c[1]) / (d[1] - c[1]), f[1]];
  return [
    prism([a, b, c, joint, g, h], 7.78),
    prism([joint, d, e, f], 7.78),
    box(0, 0, 0, 7.16, 2.63, 7.8),
    ...sides.map(s => box(0, 0, s * 4, 6.54, 3.18, 0.28)),
    box(-0.65, 3.73, -1.87, 2.48, 0.52, 2.52),
    box(-0.65, 4.25, -1.87, 2.07, 0.115, 2.14),
    box(1.81, 4.02, 0, 0.49, 0.32, 7.72),
  ];
}

function turbine() {
  const fan = (r: number, depth: number, z: number) =>
    prism(Array.from({ length: 16 }, (_, i) => {
      const a = i * Math.PI / 8;
      return [Math.sin(a) * r, 2.18 + Math.cos(a) * r];
    }), depth, false, 0, z);
  return [
    box(0, 0, 0, 5.6, 0.42, 6.2),
    box(0, 0.42, 0, 4.3, 0.8, 5.6),
    fan(1.7, 4.07, 0),
    ...sides.flatMap(s => [
      fan(1.92, 0.85, s * 2.46),
      fan(1.66, 0.2, s * 2.985),
      box(s * 2.17, 0.42, 0, 1.06, 1.68, 5.53),
    ]),
  ];
}

function tanks() {
  const shoulder = [1.15, 0.73].flatMap((r, j) => Array.from({ length: 16 }, (_, i) => {
    const a = i * Math.PI / 8;
    return [r * Math.sin(a), 4.04 + j * 0.26, r * Math.cos(a)];
  }));
  return [
    box(0, 0, 0, 5.4, 0.32, 3.1),
    box(0, 0.32, 0, 5.16, 0.63, 2.77),
    ...sides.flatMap(s => [
      drum(s * 1.255, 0.95, 0, 1.15, 3.09),
      hull(shoulder, s * 1.255),
      drum(s * 1.255, 4.3, 0, 0.5, 0.3),
      box(0, 4.16, s * 1.35, 5.36, 0.16, 0.2),
      box(s * 2.59, 4.16, 0, 0.18, 0.16, 2.8),
      ...sides.map(t => box(s * 2.59, 0.32, t * 1.35, 0.18, 3.84, 0.2)),
    ]),
  ];
}

function pipes() {
  // Break each bend into three convex sections so the space under it stays open.
  const arc = (i: number, r: number) => [r * Math.cos(i * Math.PI / 14), 0.41 + r * Math.sin(i * Math.PI / 14)];
  const sections = [[0, 4], [4, 10], [10, 14]].map(([start, end]) => [
    ...Array.from({ length: end - start + 1 }, (_, i) => arc(start + i, 0.94)),
    arc(end, 0.42), arc(start, 0.42),
  ]);
  return [
    box(0, 0, 0, 3.2, 0.28, 2.1),
    ...[-0.97, 0, 0.97].flatMap(x => [
      ...sections.map(profile => prism(profile, 0.52, true, x)),
      ...sides.map(s => drum(x, 0.28, s * 0.68, 0.36, 0.31)),
    ]),
  ];
}

function dishBase() {
  // The four legs lean in towards the pivot, leaving the sides open.
  const legs = sides.flatMap(s => sides.map(t => hull([0, 2.24].flatMap(y => {
    const offset = y ? 0.72 : 1.22;
    return sides.flatMap(u => sides.map(v => [s * offset + u * 0.23, y, t * offset + v * 0.23]));
  }))));
  return [drum(0, 0, 0, 0.55, 2.24), ...legs, box(0, 2.24, 0, 3.06, 0.26, 2.98)];
}

export const OUTPOST_COLLIDERS: Record<PropKind, Part[]> = {
  supplies: [
    box(0, 0, 0, 3.3, 0.22, 2.3),
    box(-0.58, 0.22, 0, 2.07, 1.78, 2.05),
    ...sides.map(s => drum(1.08, 0.22, s * 0.53, 0.485, 1.42)),
  ],
  generator: [
    box(0, 0, 0, 3.2, 0.38, 2),
    box(0, 0.38, 0, 3.05, 2.36, 1.93),
    box(0, 2.74, 0, 3.19, 0.135, 1.96),
    ...sides.map(s => drum(1.02, 2.875, s * 0.43, 0.21, 1.345)),
  ],
  cargo: [
    box(0, 0, 0, 10.4, CARGO_DECK, 5.16),
    ...sides.map(s => box(0, CARGO_DECK, s * 2.45, 10.5, 0.18, 0.26)),
    box(0.64, CARGO_DECK, 0, 1.05, 0.14, 4.65),
  ],
  shelter: shelter(),
  turbine: turbine(),
  tanks: tanks(),
  pipes: pipes(),
  base: dishBase(),
  chest: [box(0, 0, 0, ...SIZE.chest)],
  tower: [
    box(0, 0, 0, 3.2, 0.54, 3.2),
    box(0, 0.54, 0, 2.68, 1.44, 2.68),
    box(0, 1.98, 0, 1.94, 4.02, 1.94),
    box(0, 6, 0, 4.8, 0.255, 4.8),
    ...sides.flatMap(s => [
      box(0, 6.255, s * 2.34, 4.72, 1.015, 0.06),
      box(s * 2.34, 6.255, 0, 0.06, 1.015, 4.72),
    ]),
    box(0, 6.255, -0.26, 3.8, 1.825, 3.6),
    box(0, 8.08, -0.15, 4.2, 0.42, 4.2),
    box(0.69, 8.5, -0.75, 1.28, 0.25, 1.53),
  ],
  mast: [
    box(0, 0, 0, 1.8, 0.44, 1.8),
    box(0, 0.44, 0, 1.26, 1.12, 1.24),
    box(0, 1.56, 0, 0.59, 5.08, 0.58),
    box(0, 6.64, 0.03, 1.78, 0.96, 0.47),
  ],
  relay: [
    box(0, 0, 0, 2, 0.32, 2),
    box(0, 0.32, 0, 1.32, 0.775, 1.32),
    drum(0, 1.095, 0, 0.145, 2.805),
    ...sides.map(s => box(s * 0.54, 2.13, 0, 0.19, 1.5, 0.41)),
  ],
  barrier: [
    prism([...barrier.slice(0, 4), ...barrier.slice(6)], 4.4, true),
    prism(barrier.slice(3, 7), 4.4, true),
  ],
  fence: [
    box(0, 0, 0, 7.89, 0.34, 0.52),
    box(0, 0.34, 0, 7.67, 2.08, 0.13),
    // Give her a continuous foothold across panel joints, even at 80% scale.
    box(0, 2.42, 0, SIZE.fence[0], 0.08, 0.44),
    ...[-3.76, 0, 3.76].map(x => box(x, 0, 0, 0.48, 0.71, 0.8)),
  ],
};
