/** The equipment stays with a building, even as its crew moves or falls. */
import type { Flyer } from './flight';
import type { Gunner, Gunners } from './npcs';
import { random, type Block, type Solid, type Vec3 } from './world';

// Metres in the baked kit. Leave the open sides of the dish free to fly through.
const SIZE = {
  cargo: [10.5, 5.5, 5.2], generator: [3.2, 4.22, 2], relay: [2, 4.1, 2],
  base: [3.5, 2.5, 3.5], chest: [1.9, 0.8, 1.2],
} satisfies Record<string, Vec3>;
export type PropKind = keyof typeof SIZE;
export interface Prop { kind: PropKind; foot: Vec3; yaw: number; scale: number }
export interface Roof {
  block: Block;
  crew: readonly Gunner[];
  starts?: Vec3[];
  props: Prop[];
  release: (() => void)[];
  active: boolean;
  distance: number;
  entered: number;
  opened?: number;
}

function size(kind: PropKind, scale: number): Vec3 {
  const [w, h, d] = SIZE[kind];
  return [w * scale, h * scale, d * scale];
}

/** Probe the centre, edges and interior of the footprint. Looking down from
 * above excludes shafts, broken parapets and lower floors under an overhang. */
function support(b: Block, solid: Solid | undefined, [x, y, z]: Vec3, w: number, d: number, maxDrop: number) {
  if (x - w / 2 < b.min[0] + 0.35 || x + w / 2 > b.max[0] - 0.35 ||
      z - d / 2 < b.min[2] + 0.35 || z + d / 2 > b.max[2] - 0.35) return null;
  if (!solid) return b.max[1];
  const over = b.max[1] + 250;
  const top = solid.floorBelow(x, over, z, true);
  if (top === null || top - y > 0.6 || y - top > maxDrop) return null;
  const nx = Math.ceil(w / 0.85), nz = Math.ceil(d / 0.85);
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) {
    const h = solid.floorBelow(x + w * (i / nx - 0.5), over, z + d * (j / nz - 0.5), true);
    if (h === null || Math.abs(h - top) > 0.07) return null;
  }
  return top;
}

function layout(roof: Roof, solid?: Solid) {
  const { block, crew, props } = roof;
  const starts = roof.starts = crew.map(g => g.roofStart);
  props.length = 0;
  const [x, y, z] = starts[0];
  // Private sequence per building, independent of patrols and streaming order.
  const rnd = random(Math.imul(Math.round(block.min[0] * 10), 73856093) ^ Math.round(block.min[2] * 10));
  const turn = Math.floor(rnd() * 4), side = rnd() < 0.5 ? -1 : 1;
  const occupied: { x: number; z: number; w: number; d: number }[] = [];

  // Align the long edges to the building. Search along each side of the
  // clearing, then try the narrower strips near the crew on a broken roof.
  function place(kind: PropKind, start: number, distance: number, scale = 1, maxDrop = 0.6) {
    const [width, , depth] = size(kind, scale);
    for (const r of [distance, distance * 0.72, distance * 1.35, distance * 0.5]) {
      for (let i = 0; i < 4; i++) {
        const yaw = (start + side * i) * Math.PI / 2;
        const sin = Math.round(Math.sin(yaw)), cos = Math.round(Math.cos(yaw));
        const w = sin ? depth : width, d = sin ? width : depth;
        for (const offset of [0, 0.5, -0.5, 1, -1]) {
          const a = x - sin * r + cos * offset * r, b = z - cos * r - sin * offset * r;
          if (starts.some(p => Math.abs(a - p[0]) < w / 2 + 2 && Math.abs(b - p[2]) < d / 2 + 2)) continue;
          if (occupied.some(o => Math.abs(o.x - a) < (w + o.w) / 2 + 0.8 && Math.abs(o.z - b) < (d + o.d) / 2 + 0.8)) continue;
          const top = support(block, solid, [a, y, b], w, d, maxDrop);
          if (top === null) continue;
          occupied.push({ x: a, z: b, w, d });
          const prop: Prop = { kind, foot: [a, top, b], yaw, scale };
          props.push(prop);
          return prop;
        }
      }
    }
  }

  const radius = crew.length > 1 ? 12 : 9;
  // Reserve the prize first, close enough to reach without climbing the freight.
  place('chest', turn, radius * 0.54) ?? place('chest', turn, radius * 0.54, 1, 1.5);
  const cargo = place('cargo', turn, radius, 1 + 0.25 * rnd()) ?? place('cargo', turn, radius, 0.72);
  if (cargo) {
    // Both pieces sit on the roof of the container. The dish can turn
    // through a full circle without its rim crossing the aerial.
    const { foot: [cx, cy, cz], yaw, scale } = cargo;
    for (const kind of ['base', 'relay'] as const) {
      const dx = (kind === 'base' ? -2.35 : 3.05) * scale;
      props.push({ kind, yaw, scale, foot: [cx + Math.cos(yaw) * dx, cy + (SIZE.cargo[1] - 0.18) * scale, cz - Math.sin(yaw) * dx] });
    }
  } else {
    place('base', turn, radius, 0.8);
    place('relay', turn + side, radius * 0.78);
  }
  if (crew.length >= 3 && rnd() < 0.7) place('cargo', turn + 2, radius + 2);
  place('generator', turn + side, radius * 0.85);
}

export const LOOT_TIME = 1.2;

/** Only deployed sites take part in collision queries and interaction. The
 * opened state belongs to the roof for this run, like the platform tally. */
export class Rooftops {
  private readonly roofs: Roof[] = [];
  readonly active: Roof[] = [];
  cores = 0;
  constructor(private readonly npcs: Gunners) {
    for (const [block, crew] of npcs.rooftops) this.roofs.push({ block, crew, props: [], release: [], active: false, distance: Infinity, entered: 0 });
  }

  update(x: number, y: number, z: number, reach: number, clock = 0): boolean {
    let changed = false;
    const solid = this.npcs.world.solid;
    for (const roof of this.roofs) {
      const { crew, starts } = roof;
      const [a, b, c] = crew[0].roofStart;
      let distance = Math.hypot(x - a, y - b, z - c);
      if (distance < reach + 150 && solid?.roofReady?.(roof.block) && crew.some(g => !this.npcs.grounded(g))) {
        this.npcs.prepareRoof(crew);
        const [u, v, w] = crew[0].roofStart;
        distance = Math.hypot(x - u, y - v, z - w);
      }
      roof.distance = distance;
      const active = distance < reach && crew.every(g => this.npcs.grounded(g));
      if (active && !roof.active) roof.entered = clock;
      // A higher storey streaming in or a respawn can change the slab.
      const moved = active && (!starts || crew.some((g, i) => starts[i] !== g.roofStart));
      if (active === roof.active && !moved) continue;
      changed = true;
      roof.active = active;
      for (const release of roof.release) release();
      roof.release.length = 0;
      if (moved) layout(roof, solid);
      if (active && solid?.addRoofProp) for (const p of roof.props) {
        roof.release.push(solid.addRoofProp(p.foot, size(p.kind, p.scale), p.yaw));
      }
    }
    if (changed) {
      this.active.length = 0;
      for (const roof of this.roofs) if (roof.active) this.active.push(roof);
    }
    return changed;
  }

  nearbyChest(flyer: Flyer) {
    if (flyer.noclip || flyer.mode !== 'ground' || flyer.busy || flyer.execution) return;
    const [x, y, z] = flyer.pos;
    for (const roof of this.active) {
      if (roof.opened !== undefined) continue;
      const chest = roof.props.find(p => p.kind === 'chest');
      if (!chest) continue;
      const [a, b, c] = chest.foot;
      if (Math.abs(y - flyer.hip - b) > 0.6 || Math.hypot(a - x, c - z) > 2.7) continue;
      if (!this.npcs.world.solid?.blocked([x, y + 0.4, z], [a, b + 0.95, c])) return roof;
    }
  }

  open(flyer: Flyer, clock: number) {
    const roof = this.nearbyChest(flyer);
    if (!roof) return false;
    roof.opened = clock;
    this.cores++;
    flyer.health = Math.min(1, flyer.health + 0.5);
    return true;
  }
}
