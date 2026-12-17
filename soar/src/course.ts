import { BoxGeometry, BufferGeometry, CylinderGeometry, ExtrudeGeometry, Float32BufferAttribute, Shape } from 'three';
import { hillside, outcrops, ridge } from './courseRidge';
import { CitySolid } from './solid';
import type { Vec3, World } from './world';

export const areas = [
  { id: 'plaza', title: 'Plaza', pos: [0, 0, -10], yaw: 0 },
  { id: 'bowl', title: 'Bowl', pos: [28, 0, -9], yaw: 0 },
  { id: 'banks', title: 'Banks', pos: [-28, 0, -7], yaw: 0 },
  { id: 'boulders', title: 'Boulders', pos: [1, 0, 9], yaw: 0 },
  { id: 'wall', title: 'Climbing wall', pos: [0, 0, 24], yaw: 0 },
  { id: 'flight', title: 'Flight deck', pos: [0, 19, 67], yaw: Math.PI },
  { id: 'ridge', title: 'Ridge', pos: [30, 0, 30], yaw: 0 },
] satisfies { id: string; title: string; pos: Vec3; yaw: number }[];

export const slopes = [30, 45, 60, 80, 90];
// The slabs must meet exactly or the ground probe can see the plaza below.
const laneWidth = 4;
export const laneX = (index: number) => -28 + (2 - index) * laneWidth;
export type Finish = 'paving' | 'concrete' | 'lagoon' | 'clay' | 'ochre' | 'chalk' | 'meadow' | 'granite';
export interface Surface { geo: BufferGeometry; finish: Finish }

/** The last ring fits the square opening in the plaza. Stretch the
 * transition on the near side to leave a runnable way out of the bowl. */
function bowl() {
  const vertices = [28, -3.2, 3], indices: number[] = [];
  const count = 96, rings = 24;
  for (let i = 0; i <= rings + 1; i++) {
    const t = Math.min(i / rings, 1) * Math.PI / 2;
    for (let j = 0; j < count; j++) {
      const a = j * Math.PI * 2 / count, x = Math.cos(a), z = Math.sin(a);
      const exit = Math.max(0, -z) ** 6;
      const inset = (1 - exit) * 3.2 * (1 - Math.sin(t)) + exit * 5.6 * Math.cos(t);
      const r = i > rings ? 11 / Math.max(Math.abs(x), Math.abs(z)) : 9.5 - inset;
      vertices.push(28 + r * x, -3.2 * Math.cos(t), 3 + r * z);
      const u = 1 + i * count + j, v = 1 + i * count + (j + 1) % count;
      if (i === 0) indices.push(0, v, u);
      else indices.push(u - count, v - count, u, u, v - count, v);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Every practice surface, from the lip of a ramp to the cap of a
 * boulder, supplies its exact geometry to both Three and Rapier. */
export function courseGeometry() {
  const parts: Surface[] = [];
  const add = (geo: BufferGeometry, finish: Finish) => parts.push({ geo, finish });
  function slab(x: number, width: number, start: number, end: number, front: number, back = front,
      finish: Finish = 'concrete', base = -0.25) {
    const geo = new BoxGeometry(width, 1, end - start);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const near = p.getZ(i) < 0;
      p.setXYZ(i, x + p.getX(i), p.getY(i) < 0 ? base : near ? front : back, near ? start : end);
    }
    geo.computeVertexNormals();
    add(geo, finish);
  }
  function quarter(x: number, width: number, start: number, radius: number, direction: number) {
    const profile = new Shape();
    profile.moveTo(0, -0.2);
    profile.lineTo(0, 0);
    profile.absarc(0, radius, radius, -Math.PI / 2, 0, false);
    profile.lineTo(radius + 2.2, radius);
    profile.lineTo(radius + 2.2, -0.2);
    profile.closePath();
    const g = new ExtrudeGeometry(profile, { bevelEnabled: false, depth: width, curveSegments: 16 });
    add(g.translate(0, 0, -width / 2).rotateY(-direction * Math.PI / 2).translate(x, 0, start), 'lagoon');
  }

  // The bowl and the hillside meet the paving at deck level.
  slab(-14.5, 63, -22, 76, 0, 0, 'paving', -5);
  slab(31.5, 29, -22, -8, 0, 0, 'paving', -5);
  slab(31.5, 29, 14, ridge.near, 0, 0, 'paving', -5);
  slab(31.5, 29, ridge.far, 76, 0, 0, 'paving', -5);
  slab((ridge.right + 46) / 2, 46 - ridge.right, ridge.near, ridge.far, 0, 0, 'paving', -5);
  slab(42.5, 7, -8, 14, 0, 0, 'paving', -5);
  add(bowl(), 'lagoon');
  add(hillside(), 'meadow');
  add(outcrops(), 'granite');

  // Funbox, paired quarter pipes, manual pads, stairs and high ledges.
  slab(0, 5, 0, 3, 0, 1.1);
  slab(0, 5, 3, 6, 1.1, 1.1, 'clay');
  slab(0, 5, 6, 8, 1.1, 0);
  quarter(9, 8, -3.5, 3.4, 1);
  quarter(9, 8, -10, 2.4, -1);
  for (let i = 0; i < 7; i++) slab(-8.5, 6, -3 + i * 0.8, -2.2 + i * 0.8, (i + 1) * 0.3);
  slab(-8.5, 6, 2.6, 6, 2.1);
  slab(-5.1, 0.8, -3, 2.6, 0.78, 2.8, 'clay');
  slab(-14.5, 1.6, -6, 2, 0.65, 0.65, 'ochre');
  slab(-13, 2, 3, 7, 1.35);
  // Three rooftops with two different gaps, accessible from either side.
  for (const x of [-10, -1.5, 8.5]) slab(x, 6, -20, -15, 1.5, 1.5, 'lagoon');
  slopes.forEach((angle, i) => {
    const x = laneX(i), rim = angle === 60 ? 3.2 : angle === 80 ? 4.4 : 3.8;
    const z = 1 + rim / Math.tan(angle * Math.PI / 180);
    if (angle < 90) slab(x, laneWidth, 1, z, 0, rim, i % 2 ? 'clay' : 'lagoon');
    if (rim !== 3.8) slab(x, laneWidth, z, z + 1.8, rim, 3.8);
    slab(x, laneWidth, z + (rim !== 3.8 ? 1.8 : 0), 11, 3.8);
  });
  quarter(-27, 13, 18, 4.2, -1);
  quarter(-27, 13, 24, 4.2, 1);

  // Walk all the way around the freestanding faces. The first combines
  // outside corners with a sloping rim, the L gives an inside turn too.
  slab(1, 6, 14, 19, 5.3, 7.4, 'clay');
  slab(-8.5, 6, 15, 19, 5.5, 5.5, 'lagoon');
  slab(-12.5, 2, 10, 19, 5.5, 5.5, 'lagoon');
  add(new CylinderGeometry(3.35, 3.35, 7, 64).translate(10.5, 3.5, 16), 'ochre');
  add(new CylinderGeometry(2.7, 4, 5, 6).rotateY(0.3).translate(21, 2.5, 23), 'chalk');
  add(new CylinderGeometry(3, 2.2, 4, 5).translate(33, 2, 22), 'clay');
  // Large blank wall for stamina and horizontal movement, a break
  // between holds, an overhang, and open edges to jump off.
  slab(0, 16, 30, 34, 16, 16, 'chalk');
  slab(12.5, 7, 30, 34, 3, 3, 'lagoon');
  slab(12.5, 7, 30, 34, 10, 10, 'lagoon', 3.25);
  slab(-12, 7, 30, 34, 8, 8, 'clay');
  slab(-12, 7, 28.65, 30, 4.6, 4.6, 'ochre', 4.1);
  // The launch deck looks back toward the reverse of the tall wall.
  slab(0, 16, 62, 73, 19, 19, 'lagoon', 17.7);
  for (const x of [-6, 6]) slab(x, 1.6, 64, 71, 17.7);
  return parts;
}

export function courseWorld(parts: Surface[]): World {
  const solid = new CitySolid(parts.map(({ geo }) => {
    geo.computeBoundingSphere();
    const { center, radius } = geo.boundingSphere!;
    return {
      centre: center.toArray(), reach: radius,
      mesh: () => ({
        vertices: geo.attributes.position.array as Float32Array,
        indices: geo.index ? new Uint32Array(geo.index.array) : Uint32Array.from({ length: geo.attributes.position.count }, (_, i) => i),
      }),
    };
  }));
  const spawn = areas[0];
  solid.focus(spawn.pos, true);
  return { size: 400, blocks: [], clouds: [], updrafts: [], bottom: -8, spawn, solid };
}
