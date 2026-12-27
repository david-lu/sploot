/**
 * soar: what's solid, from the buildings' own walls. Each storey of each building (city.ts) is a triangle mesh in
 * the physics engine (Rapier, the ragdoll's), and the game asks the engine what she'd hit and what's under her
 * feet, in place of the world's plain boxes (world.ts hands its questions on here when a world has a `solid`).
 * The ragdoll tumbles in this same physics world, against these same meshes.
 *
 * Only the walls around her are active. Keep a few disabled meshes for the return trip, and let the
 * browser prepare the next one in spare time. Both paths use the same distances for enabling walls.
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { COLLISION } from './collisionGroups';
import { NORMAL_EPS, WALKABLE_Y, type Block, type RoofShape, type Solid, type SurfaceHit, type Vec3 } from './world';

/** A storey's walls: where it is and how far it reaches (m), and its triangles (world space) when they're wanted. */
export interface SolidPiece {
  /** Conservative world bounds, including overhangs and rubble. */
  bounds?: [Vec3, Vec3];
  roof?: Block;
  /** Every block whose top is one of this piece's floors, when there's more than one (a broken top's bays). */
  roofs?: Block[];
  centre: Vec3; reach: number;
  /** Optional slices of a large wall. Without a part, return the entire mesh. */
  parts?: number;
  mesh: (part?: number) => { vertices: Float32Array; indices: Uint32Array };
}

/** How near her (m, to its nearest side) a storey is put in the engine, and how far before it's taken out. */
export const REACH = 320, LET_GO = 420;
const CACHE_SIZE = 16;
type Wall = RAPIER.Collider[];

function distanceToPiece(p: SolidPiece, at: Vec3) {
  if (p.bounds) {
    const [lo, hi] = p.bounds;
    const x = Math.max(lo[0] - at[0], 0, at[0] - hi[0]);
    const y = Math.max(lo[1] - at[1], 0, at[1] - hi[1]);
    const z = Math.max(lo[2] - at[2], 0, at[2] - hi[2]);
    return Math.sqrt(x * x + y * y + z * z);
  }
  const x = p.centre[0] - at[0], y = p.centre[1] - at[1], z = p.centre[2] - at[2];
  return Math.sqrt(x * x + y * y + z * z) - p.reach;
}

export class CitySolid implements Solid {
  /** Shared by the walls, rooftop equipment, whale and ragdolls. */
  readonly rapier: RAPIER.World;
  private pieces: SolidPiece[];
  private roofPieces = new Map<Block, number>();
  /** The pieces holding a staffed roof. */
  private staffed = new Set<number>();
  private held = new Map<number, Wall>();
  private inactive = new Map<number, Wall>();
  private upcoming = -1;
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  private sight = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  private ball = new RAPIER.Ball(1);
  private level = { x: 0, y: 0, z: 0, w: 1 };
  private stale = false;
  private bounds = new Map<number, [Vec3, Vec3]>();
  private down = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  private capsules = new Map<number, RAPIER.Capsule>();
  /** One shape per body size. Thousands of navigation samples ask for the same few. */
  private capsule(height: number, radius: number) {
    const key = Math.round(height * 1000) * 100000 + Math.round(radius * 1000);
    let shape = this.capsules.get(key);
    if (!shape) this.capsules.set(key, shape = new RAPIER.Capsule(height / 2 - radius, radius));
    return shape;
  }
  onChange?: (min: Vec3, max: Vec3) => void;
  private focusPoint: Vec3 = [0, 0, 0];
  private loadedRadius = 0;
  propRevision = 0;

  /** (Wait for the engine first: `await CitySolid.ready`.) */
  static ready: Promise<void> = RAPIER.init();

  constructor(pieces: SolidPiece[], occupied?: ReadonlyMap<Block, unknown>, private readonly preload = REACH) {
    pieces.forEach((p, i) => {
      if (p.bounds) this.bounds.set(i, p.bounds);
      for (const roof of p.roofs ?? (p.roof ? [p.roof] : [])) {
        if (occupied?.has(roof)) { this.roofPieces.set(roof, i); this.staffed.add(i); }
      }
    });
    this.pieces = pieces;
    this.rapier = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  }

  roofReady(block: Block) {
    const i = this.roofPieces.get(block);
    return i !== undefined && this.held.has(i);
  }

  /** How many storeys can be hit now. */
  get count() { return this.held.size; }

  loadedAround(p: Vec3, radius: number) {
    const [x, y, z] = this.focusPoint;
    return Math.hypot(p[0] - x, p[1] - y, p[2] - z) + radius <= this.loadedRadius;
  }

  /**
   * Where she is: the storeys round there are put in, the ones left behind taken out. `all`: every one within
   * reach at once (starting, or put somewhere new). At startup also bring in the staffed rooftops
   * that would otherwise stream in one per frame.
   */
  focus(at: Vec3, all: boolean | 'startup' = false) {
    const wanted: [number, number][] = [];
    // Only the top of a staffed building is needed ahead of time. Fill idle
    // frames nearest first, never delaying local walls or a teleport.
    let next = -1, nearest = this.preload;
    let ahead = -1, gap = LET_GO - REACH;
    this.pieces.forEach((p, i) => {
      const d = distanceToPiece(p, at);
      const has = this.held.get(i);
      const occupied = this.staffed.has(i);
      if (has) {
        if (d > (occupied ? this.preload + 100 : LET_GO)) {
          for (const part of has) part.setEnabled(false);
          this.held.delete(i);
          this.inactive.set(i, has);
          this.stale = true;
          this.changed(i);
        }
      } else if (d < REACH) wanted.push([d, i]);
      else if (occupied && d < this.preload) {
        if (all === 'startup') wanted.push([d, i]);
        else if (d < nearest) { next = i; nearest = d; }
      } else {
        // Pick just the closest boundary even if already cached, so hovering can't churn the cache.
        const remaining = d - (occupied ? this.preload : REACH);
        if (remaining < gap) { ahead = i; gap = remaining; }
      }
    });
    if (!wanted.length && next >= 0) {
      wanted.push([nearest, next]);
      next = -1;
    }
    wanted.sort((a, b) => a[0] - b[0]);
    // A clear cast past the nearest unstreamed piece isn't proof that the
    // entire approach is clear. Only certify the fully populated region.
    this.focusPoint = [...at];
    let count = 0;
    for (const [distance, i] of wanted) {
      // Normally do one slice per frame. Always finish on a jump or
      // if we catch up with a partially prepared wall at high speed.
      const wall = this.buildWall(i, !!all || distance < REACH / 4);
      if (!this.complete(i, wall)) break;
      this.inactive.delete(i);
      for (const part of wall) part.setEnabled(true);
      this.held.set(i, wall);
      this.stale = true;
      this.changed(i);
      count++;
      if (!all && count < wanted.length) {
        // Already prepared walls need no construction budget.
        const next = wanted[count][1];
        if (!this.complete(next, this.inactive.get(next))) break;
      }
    }
    this.loadedRadius = Math.min(REACH, wanted[count]?.[0] ?? REACH);
    this.trimCache();
    this.upcoming = wanted[count]?.[1] ?? (next >= 0 ? next : ahead);
    this.settle();
    return wanted.length;
  }

  private changed(i: number) {
    const box = this.bounds.get(i);
    if (box) this.onChange?.(box[0], box[1]);
  }

  private complete(i: number, wall?: Wall) {
    return wall !== undefined && wall.length >= (this.pieces[i].parts ?? 1);
  }

  // Keep partial walls in the same bounded cache as finished ones. A
  // cancelled approach cannot leave colliders behind or expose a partial roof.
  private buildWall(i: number, finish: boolean) {
    const wall = this.inactive.get(i) ?? [];
    // Refresh the cache position of a slice we're still working on.
    this.inactive.delete(i);
    while (!this.complete(i, wall)) {
      wall.push(this.makeWall(i, wall.length));
      if (!finish) break;
    }
    this.inactive.set(i, wall);
    return wall;
  }

  private makeWall(i: number, part: number) {
    const piece = this.pieces[i];
    const { vertices, indices } = piece.mesh(part);
    if (!piece.bounds) {
      const [min, max]: [Vec3, Vec3] = this.bounds.get(i) ?? [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
      for (let v = 0; v < vertices.length; v++) {
        const c = v % 3;
        if (vertices[v] < min[c]) min[c] = vertices[v];
        if (vertices[v] > max[c]) max[c] = vertices[v];
      }
      this.bounds.set(i, [min, max]);
    }
    const walls = RAPIER.ColliderDesc.trimesh(vertices, indices)
      .setCollisionGroups(COLLISION.building).setFriction(0.8).setRestitution(0).setEnabled(false);
    return this.rapier.createCollider(walls);
  }

  private trimCache() {
    while (this.inactive.size > CACHE_SIZE) {
      const [i, wall] = this.inactive.entries().next().value!;
      this.inactive.delete(i);
      for (const part of wall) this.rapier.removeCollider(part, false);
    }
  }

  get canPrepareWall() { return this.upcoming >= 0 && !this.complete(this.upcoming, this.inactive.get(this.upcoming)); }

  /** Always use the latest focus, even if the idle callback was requested several frames ago. */
  prepareWall() {
    if (!this.canPrepareWall) return;
    this.buildWall(this.upcoming, false);
    this.trimCache();
  }

  /** (The engine only knows of new walls once it's stepped: a step of no time at all, which moves nothing.) */
  private settle() {
    if (!this.stale) return;
    this.stale = false;
    const dt = this.rapier.timestep;
    this.rapier.timestep = 1e-9;
    this.rapier.step();
    this.rapier.timestep = dt;
  }

  addRoofProp([x, y, z]: Vec3, shape: RoofShape, yaw: number, scale = 1) {
    let desc: RAPIER.ColliderDesc;
    if (Array.isArray(shape)) {
      const [w, h, d] = shape;
      desc = RAPIER.ColliderDesc.cuboid(w * scale / 2, h * scale / 2, d * scale / 2);
      y += h * scale / 2;
    } else if ('radius' in shape) {
      desc = RAPIER.ColliderDesc.cylinder(shape.height * scale / 2, shape.radius * scale);
      y += shape.height * scale / 2;
    } else {
      const hull = RAPIER.ColliderDesc.convexHull(scale === 1 ? shape.vertices : shape.vertices.map(v => v * scale));
      if (!hull) throw new Error('Degenerate rooftop hull');
      desc = hull;
    }
    desc.setTranslation(x, y, z)
      .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) })
      .setFriction(0.8).setCollisionGroups(COLLISION.roofProp);
    const prop = this.rapier.createCollider(desc);
    this.stale = true;
    this.propRevision++;
    // Loose bounds are enough to say which navigation tiles to sample again.
    const r = Array.isArray(shape) ? Math.hypot(...shape) * scale / 2
      : 'radius' in shape ? Math.hypot(shape.radius, shape.height / 2) * scale
      : Math.sqrt(shape.vertices.reduce((most, _, i, v) => i % 3 ? most : Math.max(most, v[i] ** 2 + v[i + 1] ** 2 + v[i + 2] ** 2), 0)) * scale;
    const { x: cx, y: cy, z: cz } = prop.translation();
    const min: Vec3 = [cx - r, cy - r, cz - r], max: Vec3 = [cx + r, cy + r, cz + r];
    this.onChange?.(min, max);
    return () => { this.rapier.removeCollider(prop, false); this.stale = true; this.propRevision++; this.onChange?.(min, max); };
  }

  surfaces(x: number, z: number, top: number, bottom: number, out: number[], headroom = 0) {
    this.settle();
    const ray = this.down, fixed = RAPIER.QueryFilterFlags.ONLY_FIXED;
    ray.origin.x = x; ray.origin.z = z;
    let y = Math.fround(top);
    for (let n = 0; n < 24 && y > bottom; n++) {
      ray.origin.y = y;
      const hit = this.rapier.castRayAndGetNormal(ray, y - bottom, true, fixed);
      if (!hit) break;
      if (hit.timeOfImpact < 1e-4) {
        // Inside a solid shape. Come out of its underside and carry on below.
        const exit = this.rapier.castRay(ray, y - bottom, false, fixed);
        y = Math.fround(y - Math.max(0.02, exit ? exit.timeOfImpact + 0.02 : 0.25));
        continue;
      }
      const h = y - hit.timeOfImpact;
      out.push(h, hit.normal.y >= WALKABLE_Y - NORMAL_EPS ? 1 : 0);
      // Nothing further down has room over it for a body, or is near enough a floor to be its footing.
      if (h - headroom < bottom) break;
      y = Math.fround(h - 0.05);
    }
  }

  /** An upright drum with a flat base. A capsule's round foot would slip in beside a low crate. */
  roomFor(x: number, bottom: number, z: number, height: number, radius: number) {
    const key = -(Math.round(height * 1000) * 100000 + Math.round(radius * 1000));
    let drum = this.capsules.get(key) as RAPIER.Shape | undefined;
    if (!drum) this.capsules.set(key, (drum = new RAPIER.Cylinder(height / 2, radius)) as unknown as RAPIER.Capsule);
    return !this.rapier.intersectionWithShape({ x, y: bottom + height / 2, z }, this.level, drum, RAPIER.QueryFilterFlags.ONLY_FIXED);
  }

  anythingIn(min: Vec3, max: Vec3) {
    this.settle();
    const box = new RAPIER.Cuboid((max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2);
    const centre = { x: (min[0] + max[0]) / 2, y: (min[1] + max[1]) / 2, z: (min[2] + max[2]) / 2 };
    return this.rapier.intersectionWithShape(centre, this.level, box, RAPIER.QueryFilterFlags.ONLY_FIXED) !== null;
  }

  floorBelow(x: number, y: number, z: number, buildingsOnly = false): number | null {
    // Keep this fixed. The moving skin has its own time-aware floor query.
    // Rapier casts from a float32 origin. Subtract the hit distance from
    // that same height or the rounding error feeds back into the next
    // footing check and shakes the camera even when standing still.
    const fromY = Math.fround(y + 0.01);
    this.ray.origin.x = x; this.ray.origin.y = fromY; this.ray.origin.z = z;
    const hit = this.rapier.castRay(this.ray, 4000, true, RAPIER.QueryFilterFlags.ONLY_FIXED, buildingsOnly ? COLLISION.buildingsOnly : undefined);
    return hit ? fromY - hit.timeOfImpact : null;
  }

  footContact(x: number, y: number, z: number, reach = 0.15) {
    // Keep the expensive normal query local to the character's stance.
    const from = Math.fround(y + reach + 0.001);
    return this.fixedHit([x, from, z], [0, -1, 0], 2 * reach + 0.002);
  }

  fixedHit(from: Vec3, direction: Vec3, reach: number) {
    const r = this.sight;
    [r.origin.x, r.origin.y, r.origin.z] = from;
    [r.dir.x, r.dir.y, r.dir.z] = direction;
    const hit = this.rapier.castRayAndGetNormal(r, reach, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
    if (!hit || !hit.timeOfImpact) return null;
    const p = r.pointAt(hit.timeOfImpact), n = hit.normal;
    return { point: [p.x, p.y, p.z] as Vec3, normal: [n.x, n.y, n.z] as Vec3 };
  }

  propGapFloor(x: number, y: number, z: number, radius: number, floor: number): number {
    // Find both rims even off centre, where the far one can be a full
    // body width away. Allow a millimetre for float32 city coordinates.
    const width = 2 * radius + 0.001;
    const at = { x: Math.fround(x), y: (y + floor) / 2, z: Math.fround(z) };
    const column = new RAPIER.Cuboid(width, (y - floor) / 2, width);
    const edges: { dx: number; dz: number; bottom: number; top: number; underfoot: boolean }[] = [];
    const above = { ...at, y: Math.fround(y) }, below = { ...at, y: Math.fround(floor) };
    this.rapier.intersectionsWithShape(at, this.level, column, prop => {
      // Project both ends of the column onto the actual surface. The
      // highest point of a pitched roof can be metres away from this gap.
      const p = prop.projectPoint(above, true)!.point;
      const top = p.y, bottom = prop.projectPoint(below, true)!.point.y;
      const dx = p.x - at.x, dz = p.z - at.z;
      // A wall continuing above the probe can oppose a rim but isn't a floor.
      const underfoot = top < above.y && Math.hypot(dx, dz) <= width / 2;
      for (const edge of edges) {
        // Only opposing faces can trap her. A lone ledge stays a drop.
        if (edge.dx * dx + edge.dz * dz >= 0 || Math.hypot(dx - edge.dx, dz - edge.dz) >= width) continue;
        if (Math.min(top, edge.top) <= Math.max(bottom, edge.bottom)) continue;
        // Catch the higher rim first if the body overlaps it on descent.
        if (underfoot) floor = Math.max(floor, top);
        if (edge.underfoot) floor = Math.max(floor, edge.top);
      }
      edges.push({ dx, dz, bottom, top, underfoot });
      return true;
    }, RAPIER.QueryFilterFlags.ONLY_FIXED, COLLISION.roofPropsOnly);
    return floor;
  }

  blocked(a: Vec3, b: Vec3, first?: Pick<SurfaceHit, 'fraction' | 'normal'>): boolean {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz);
    if (l < 1e-6) return false;
    this.sight.origin.x = a[0]; this.sight.origin.y = a[1]; this.sight.origin.z = a[2];
    this.sight.dir.x = dx / l; this.sight.dir.y = dy / l; this.sight.dir.z = dz / l;
    const filter = RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC;
    if (!first) return this.rapier.castRay(this.sight, l, true, filter) !== null;
    const hit = this.rapier.castRayAndGetNormal(this.sight, l, true, filter);
    if (!hit) return false;
    first.fraction = hit.timeOfImpact / l;
    const n = hit.normal;
    // A muzzle inside a solid prop has no entry face.
    first.normal = n.x || n.y || n.z ? [n.x, n.y, n.z] : [-dx / l, -dy / l, -dz / l];
    return true;
  }

  touches(x: number, y: number, z: number, r: number): boolean {
    this.ball.radius = r;
    return this.rapier.intersectionWithShape({ x, y, z }, this.level, this.ball, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC) !== null;
  }

  sweep(from: Vec3, to: Vec3, radius: number, height?: number, refineNormal = false): SurfaceHit | null {
    const [x, y, z] = from;
    const delta = { x: to[0] - x, y: to[1] - y, z: to[2] - z };
    this.ball.radius = radius;
    const shape = height === undefined ? this.ball : this.capsule(height, radius);
    // Walking along a wall or away from it can start in contact.
    const hit = this.rapier.castShape({ x, y, z }, this.level, delta, shape, 0, 1, height === undefined, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC);
    if (!hit) return null;
    // At grazing angles the cast normal can tilt into the path of travel.
    // Project the centre onto the collider to recover the sphere's radius
    // vector before using that normal to reflect a high velocity.
    if (refineNormal && height === undefined) {
      const t = hit.time_of_impact;
      const centre = { x: x + t * delta.x, y: y + t * delta.y, z: z + t * delta.z };
      const point = hit.collider.projectPoint(centre, false)?.point;
      if (point) {
        const dx = centre.x - point.x, dy = centre.y - point.y, dz = centre.z - point.z;
        const d = Math.hypot(dx, dy, dz);
        if (d > 1e-6) return { fraction: t, depth: radius - d, point: [point.x, point.y, point.z],
          normal: [dx / d, dy / d, dz / d], moving: hit.collider.parent()?.isKinematic() };
      }
    }
    const { witness1: p, normal1: n } = hit;
    return { fraction: hit.time_of_impact, point: [p.x, p.y, p.z], normal: [n.x, n.y, n.z],
      moving: hit.collider.parent()?.isKinematic() };
  }

  canStand(x: number, floor: number, z: number, height: number, radius: number, buildingsOnly?: boolean): boolean {
    const body = this.capsule(height, radius);
    const centre = { x, y: floor + height / 2 + 0.02, z };
    return !this.rapier.intersectionWithShape(centre, this.level, body, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC, buildingsOnly ? COLLISION.buildingsOnly : undefined);
  }

  pushOut(x: number, y: number, z: number, r: number): [number, number] | null {
    const near = this.rapier.projectPoint({ x, y, z }, false, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC);
    if (!near) return null;
    const dx = x - near.point.x, dy = y - near.point.y, dz = z - near.point.z, d = Math.hypot(dx, dy, dz);
    // (A wall, not the floor she's on or a ceiling: what's nearest is off to the side of her.)
    const flat = Math.hypot(dx, dz);
    if (d >= r || d < 1e-6 || flat < Math.abs(dy)) return null;
    const out = (r - d) / flat;
    return [dx * out, dz * out];
  }
}
