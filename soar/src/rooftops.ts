/** The equipment stays with a building, even as its crew moves or falls. */
import type { Flyer } from './flight';
import type { Gunner, Gunners } from './npcs';
import { CARGO_DECK, outpost, perimeter, SIZE, type Bay, type PropKind } from './outpost';
import { OUTPOST_COLLIDERS } from './outpostColliders';
import type { Block, Solid, Vec3 } from './world';

export type { PropKind } from './outpost';
export interface Prop { kind: PropKind; foot: Vec3; yaw: number; scale: number }
type Footprint = { x: number; z: number; w: number; d: number };
export interface Roof {
  /** A camp's roof; for a ruin's own equipment (decor), the box its pieces stand in. */
  block: Block;
  crew: readonly Gunner[];
  /** A ruin roof's equipment (ruins.ts roofPlant): where the roof is. Its props are placed already, it has no crew,
   * and it's taken part in by distance alone. */
  decor?: Vec3;
  section?: number;
  starts?: Vec3[];
  /** Permanent machinery already occupying part of this crew's roof. */
  reserved?: Footprint[];
  props: Prop[];
  release: (() => void)[];
  releaseLid?: () => void;
  active: boolean;
  distance: number;
  /** Combined coverage of both mesh levels, including the arrival fade. */
  coverage?: number;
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

/** Where a site is: its crew's start, or a ruin roof's middle. */
export const siteAt = (roof: Roof): Vec3 => roof.decor ?? roof.crew[0].roofStart;

function layout(roof: Roof, solid?: Solid) {
  const { block, crew, props } = roof;
  const starts = roof.starts = crew.map(g => g.roofStart);
  props.length = 0;
  const [x, y, z] = starts[0];
  const { plan, turn, mirror } = outpost(block);
  const span = Math.min(block.max[0] - block.min[0], block.max[2] - block.min[2]);
  const spacing = Math.min(1, Math.max(0.8, (span - 0.8) / 36.8));
  const occupied: Footprint[] = roof.reserved?.slice() ?? [];
  const across = turn % 2 !== 0;

  // A break at the side of the yard needn't close the entrance. Test the
  // approach separately, including a stride beyond the two gate returns.
  if (span >= 26 && support(block, solid, [x, y, z], 9, 9, 0.05) !== null) {
    occupied.push({ x, z, w: 9, d: 9 });
  }
  const angle = turn * Math.PI / 2, length = 15.5 * spacing;
  const ax = x + Math.sin(angle) * length / 2, az = z + Math.cos(angle) * length / 2;
  const entrance = support(block, solid, [ax, y, az], across ? length : 3.2, across ? 3.2 : length, 0.1) !== null;
  if (entrance) occupied.push({
    x: ax, z: az, w: across ? length : 6 * spacing, d: across ? 6 * spacing : length,
  });

  // Try one rigid transform for the whole bay. Offsets are in plan metres,
  // so the short ends of a container and its loading aisle turn together.
  function fit(bay: Bay, rotation = turn, options: { du?: number; dv?: number; scale?: number; drop?: number; origin?: Vec3 } = {}) {
    const { du = 0, dv = 0, scale = spacing, drop = 0.6, origin = starts[0] } = options;
    const angle = rotation * Math.PI / 2;
    const sin = Math.round(Math.sin(angle)), cos = Math.round(Math.cos(angle));
    const count = props.length;
    for (const [kind, u, v, facing = 0] of bay) {
      const yaw = angle + mirror * facing * Math.PI / 2;
      const a = origin[0] + (cos * mirror * (u + du) + sin * (v + dv)) * scale;
      const b = origin[2] + (cos * (v + dv) - sin * mirror * (u + du)) * scale;
      const unit = kind === 'chest' ? 1 : scale;
      const [width, , depth] = size(kind, unit);
      const turned = (rotation + facing) % 2 !== 0;
      const w = turned ? depth : width, d = turned ? width : depth;
      const clear = !starts.some(p => Math.abs(a - p[0]) < w / 2 + 2 && Math.abs(b - p[2]) < d / 2 + 2)
        && !occupied.some(o => Math.abs(o.x - a) < (w + o.w) / 2 - 1e-5 && Math.abs(o.z - b) < (d + o.d) / 2 - 1e-5);
      const top = clear ? support(block, solid, [a, origin[1], b], w, d, drop) : null;
      if (top === null || (props.length > count && Math.abs(top - props[count].foot[1]) > 0.07)) {
        if (props.length === count) return false;
        continue;
      }
      occupied.push({ x: a, z: b, w, d });
      props.push({ kind, foot: [a, top, b], yaw, scale: unit });
    }
    return true;
  }

  // On a narrow strip, align the first piece with the strip and face it
  // back into the yard. Its neighbours retain their original offsets.
  function onEdge(bay: Bay, radii: number[], scale: number, drop = 0.6) {
    const [[, u, v, facing = 0]] = bay;
    const sin = Math.round(Math.sin(facing * Math.PI / 2)), cos = Math.round(Math.cos(facing * Math.PI / 2));
    for (let i = 0; i < 4; i++) for (const r of radii) {
      // A shallow lip needs the row offset sideways past the whole crew.
      const offsets = r <= 2 ? [3.5, -3.5, 4, -4, 5, -5] : [0, r / 2, -r / 2, r, -r];
      if (r > 2 && r <= 7) offsets.push(2 * r, -2 * r);
      for (const offset of offsets) {
        const du = (offset * cos - r * sin) / scale - u;
        const dv = (-offset * sin - r * cos) / scale - v;
        if (fit(bay, turn + i, { du, dv, scale, drop })) return true;
      }
    }
    return false;
  }

  // First choice is the loading apron. Try other sides before looking
  // for a short ledge for just the case and a pallet behind it.
  for (let i = 0; i < 4; i++) if (fit(plan.stores, turn + i)) break;
  if (!props.length) {
    const row: Bay = [['chest', 0, 0, 2], ['supplies', 0, 2.3, 2]];
    if (!onEdge(row, [6.6, 4.8, 8.8, 3.2], 1)) onEdge(row, [4.8, 6.6, 3.2], 1, 1.5);
  }

  const chest = props.find(p => p.kind === 'chest');
  const needsPallet = props.length === 1;
  // A crew guarding a working plant brings its stores. Leave the
  // maintenance lane open instead of building a second compound here.
  if (roof.reserved?.length) return;

  // Give the defining building first choice of a smaller plot if its
  // original one is missing. Never scatter its accessories around the roof.
  const [main, ...wings] = plan.bays;
  if (!fit(main)) onEdge(main, [10, 8, 6, 4.5], 0.8);
  const has = (kind: PropKind) => props.some(p => p.kind === kind);
  const missing: Bay[] = [];
  for (const bay of wings) if (!fit(bay)) missing.push(bay);

  // Set the perimeter before retrying the missing wings, so a displaced
  // building cannot break a fence run. Drop isolated panels.
  if (props.some(p => ['shelter', 'cargo', 'tower', 'turbine', 'tanks', 'generator'].includes(p.kind))) {
    for (const run of perimeter) {
      if (!entrance && run[0][0] === 'barrier') continue;
      const before = props.length;
      if (fit(run) && props.length === before + 1) {
        props.pop();
        occupied.pop();
      }
    }
  }

  for (const bay of missing) {
    const [[kind]] = bay;
    if (has(kind) || kind === 'mast' || kind === 'supplies') continue;
    // Leave space for the wings already in place. A single rotated group
    // can make use of a terrace too narrow for the full courtyard.
    if (![1, 2, 3].some(i => fit(bay, turn + i))) onEdge(bay, [9, 7, 5], 0.8);
  }

  // Where the full unloading area was clipped, tuck one pallet against
  // the back or either end of the case, keeping the opening side free.
  if (chest && needsPallet) {
    const facing = Math.round(chest.yaw / (Math.PI / 2));
    for (const [u, v] of [[0, -2.5], [3.8, 0], [-3.8, 0]]) {
      if (fit([['supplies', u, v]], facing, { scale: 0.8, drop: 0.07, origin: chest.foot })) break;
    }
  }
  // Short service rows on split-level crowns can run along a narrow lip.
  if (props.length < 5 && chest) {
    const ledges = [6, 4, 8, 3.5, 2, 1.5, 1];
    if (!has('generator')) onEdge([['generator', 0, 0], ['mast', 2.85, 0]], ledges, 0.8, 1.5);
    if (!has('supplies')) onEdge([['supplies', 0, 0], ['supplies', 3.6, 0]], ledges, 0.8, 1.5);
    if (props.length < 3 && !has('mast')) onEdge([['mast', 0, 0]], ledges, 0.8, 1.5);
  }

  // The communications container carries a rotating dish and an aerial.
  // Separate the pivots so the reflector clears the aerial through a full turn.
  if (!plan.communications) return;
  const cargo = props.find(p => p.kind === 'cargo');
  if (cargo) {
    const { foot: [cx, cy, cz], yaw, scale } = cargo;
    for (const kind of ['base', 'relay'] as const) {
      const dx = (kind === 'base' ? -2.35 : 3.05) * scale;
      props.push({ kind, yaw, scale, foot: [cx + Math.cos(yaw) * dx, cy + CARGO_DECK * scale, cz - Math.sin(yaw) * dx] });
    }
  } else {
    onEdge([['base', 0, 0], ['relay', 5.4, 0]], [10, 7, 5], 0.8);
  }
}

const LID_HEIGHT = 0.4;

function colliders(roof: Roof, solid: Solid) {
  if (!solid.addRoofProp) return;
  for (const { kind, scale, foot: [x, y, z], yaw } of roof.props) {
    const cos = Math.cos(yaw) * scale, sin = Math.sin(yaw) * scale;
    for (const { foot: [u, v, w], shape } of OUTPOST_COLLIDERS[kind]) {
      const foot: Vec3 = [x + cos * u + sin * w, y + scale * v, z + cos * w - sin * u];
      roof.release.push(solid.addRoofProp(foot, shape, yaw, scale));
    }
    if (kind === 'chest' && roof.opened === undefined) {
      roof.releaseLid = solid.addRoofProp([x, y + SIZE.chest[1], z], [1.77, LID_HEIGHT, 1.12], yaw);
    }
  }
}

/** How near a ruin roof's equipment is solid. */
const DECOR_SOLID = 300;

export const LOOT_TIME = 1.2;
export const CRATE_LOOT = { item: 'metalScraps', quantity: 1 } as const;

/** Only deployed sites take part in collision queries and interaction. The
 * opened state belongs to the roof for this run, like the platform tally. */
export class Rooftops {
  private readonly roofs: Roof[] = [];
  readonly active: Roof[] = [];
  constructor(private readonly npcs: Gunners) {
    // (Crews posted by name keep a bare roof, and a post with nobody on it, such as a roof a mech holds alone,
    // has no camp to furnish.)
    if (npcs.camps) for (const [block, crew] of npcs.rooftops) if (crew.length) this.roofs.push({ block, crew, props: [], release: [], active: false, distance: Infinity, entered: 0 });
    // A camp can replace loose furniture, but removing a bolted machine
    // would leave its pipes and concrete sockets behind. Keep a working
    // gap around the plinth even before the contacts have streamed in.
    for (const roof of this.roofs) {
      roof.reserved = npcs.machinery.get(roof.block)?.map(p => ({ ...p, w: p.w + 3, d: p.d + 3 }));
    }
    const camped = this.roofs.map(r => r.block);
    for (const site of npcs.world.ruins?.roofSites ?? []) {
      const [x, y, z] = site.centre;
      if (!site.props.some(p => p.foot[1] > y) &&
        camped.some(b => x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2] && Math.abs(y - b.max[1]) < 4)) continue;
      const props = site.props.map(p => ({ ...p, scale: 1 }));
      const block: Block = { kind: 'tower', min: [x, y - 1, z], max: [x, y, z] };
      for (const { kind, foot } of props) {
        const r = Math.hypot(SIZE[kind][0], SIZE[kind][2]) / 2;
        block.min = [Math.min(block.min[0], foot[0] - r), block.min[1], Math.min(block.min[2], foot[2] - r)];
        block.max = [Math.max(block.max[0], foot[0] + r), Math.max(block.max[1], foot[1] + SIZE[kind][1]), Math.max(block.max[2], foot[2] + r)];
      }
      this.roofs.push({ block, crew: [], decor: site.centre, section: site.section, props, release: [], active: false, distance: Infinity, entered: 0 });
    }
  }

  /** How many of each piece there are among the ruins' roofs, at most all drawn at once. */
  decorCount(kind: PropKind) {
    let n = 0;
    for (const r of this.roofs) if (r.decor) for (const p of r.props) if (p.kind === kind) n++;
    return n;
  }

  update(x: number, y: number, z: number, reach: number, clock = 0): boolean {
    let changed = false;
    const solid = this.npcs.world.solid;
    for (const roof of this.roofs) {
      if (roof.decor) {
        // (Drawn out to the reach; solid only near enough to be run into, the colliders being far more of them.)
        const distance = roof.distance = Math.hypot(x - roof.decor[0], y - roof.decor[1], z - roof.decor[2]);
        const active = distance < reach, held = distance < DECOR_SOLID;
        if (active !== roof.active) {
          changed = true;
          roof.active = active;
          if (active) roof.entered = clock;
        }
        if (held === roof.release.length > 0 || !solid) continue;
        for (const release of roof.release) release();
        roof.release.length = 0;
        if (held) colliders(roof, solid);
        continue;
      }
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
      roof.releaseLid?.();
      roof.releaseLid = undefined;
      for (const release of roof.release) release();
      roof.release.length = 0;
      if (moved) layout(roof, solid);
      if (active && solid) colliders(roof, solid);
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
      const aboveLid = b + SIZE.chest[1] + LID_HEIGHT + 0.05;
      if (!this.npcs.world.solid?.blocked([x, y + 0.4, z], [a, aboveLid, c])) return roof;
    }
  }

  open(flyer: Flyer, clock: number) {
    const roof = this.nearbyChest(flyer);
    if (!roof) return false;
    flyer.inventory.add(CRATE_LOOT.item, CRATE_LOOT.quantity);
    roof.opened = clock;
    roof.releaseLid?.();
    roof.releaseLid = undefined;
    flyer.health = Math.min(1, flyer.health + 0.5);
    return true;
  }
}
