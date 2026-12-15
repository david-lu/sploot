/**
 * soar: what's solid, from the buildings' own walls. Each storey of each building (city.ts) is a triangle mesh in
 * the physics engine (Rapier, the ragdoll's), and the game asks the engine what she'd hit and what's under her
 * feet, in place of the world's plain boxes (world.ts hands its questions on here when a world has a `solid`).
 * The ragdoll tumbles in this same physics world, against these same meshes.
 *
 * Most of the city is nowhere near her, so only the storeys round her are in the engine at all: the ones within
 * REACH of where she is are put in (one a frame, nearest first, so flying into a new part of town never
 * stalls a frame), and taken out again once she's well away. The engine sorts those by where they are, so a
 * question costs the same however many there are.
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { COLLISION } from './collisionGroups';
import type { Block, Solid, SurfaceHit, Vec3 } from './world';

/** A storey's walls: where it is and how far it reaches (m), and its triangles (world space) when they're wanted. */
export interface SolidPiece { roof?: Block; centre: Vec3; reach: number; mesh: () => { vertices: Float32Array; indices: Uint32Array } }

/** How near her (m, to its nearest side) a storey is put in the engine, and how far before it's taken out. */
const REACH = 320, LET_GO = 420;
/** How many are put in in one go (each takes some tens of milliseconds to sort its triangles). */
const AT_ONCE = 1;

export class CitySolid implements Solid {
  /** The physics world: the buildings' walls, and the ragdoll when there is one. */
  readonly rapier: RAPIER.World;
  private pieces: SolidPiece[];
  private roofPieces = new Map<Block, number>();
  private held = new Map<number, RAPIER.Collider>();
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  private sight = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  private ball = new RAPIER.Ball(1);
  private level = { x: 0, y: 0, z: 0, w: 1 };
  private stale = false;
  private focusPoint: Vec3 = [0, 0, 0];
  private loadedRadius = 0;
  propRevision = 0;

  /** (Wait for the engine first: `await CitySolid.ready`.) */
  static ready: Promise<void> = RAPIER.init();

  constructor(pieces: SolidPiece[], occupied?: ReadonlyMap<Block, unknown>, private readonly preload = REACH) {
    pieces.forEach((p, i) => {
      if (p.roof && occupied?.has(p.roof)) this.roofPieces.set(p.roof, i);
    });
    this.pieces = pieces;
    this.rapier = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  }

  roofReady(block: Block) {
    const i = this.roofPieces.get(block);
    return i !== undefined && this.held.has(i);
  }

  /** How many storeys are in the engine now. */
  get count() { return this.held.size; }

  loadedAround(p: Vec3, radius: number) {
    const [x, y, z] = this.focusPoint;
    return Math.hypot(p[0] - x, p[1] - y, p[2] - z) + radius <= this.loadedRadius;
  }

  /**
   * Where she is: the storeys round there are put in, the ones left behind taken out. `all`: every one within
   * reach at once (starting, or put somewhere new), however long it takes.
   */
  focus(at: Vec3, all = false) {
    const wanted: [number, number][] = [];
    // Only the top of a staffed building is needed ahead of time. Fill idle
    // frames nearest first, never delaying local walls or a teleport.
    let next = -1, nearest = this.preload;
    this.pieces.forEach((p, i) => {
      const d = Math.hypot(p.centre[0] - at[0], p.centre[1] - at[1], p.centre[2] - at[2]) - p.reach;
      const has = this.held.get(i);
      const occupied = p.roof && this.roofPieces.has(p.roof);
      if (has && d > (occupied ? this.preload + 100 : LET_GO)) { this.rapier.removeCollider(has, false); this.held.delete(i); }
      else if (!has && d < REACH) wanted.push([d, i]);
      else if (!has && occupied && d < nearest) { next = i; nearest = d; }
    });
    if (!wanted.length && next >= 0) wanted.push([nearest, next]);
    wanted.sort((a, b) => a[0] - b[0]);
    // A clear cast past the nearest unstreamed piece isn't proof that the
    // entire approach is clear. Only certify the fully populated region.
    this.focusPoint = [...at];
    this.loadedRadius = all ? REACH : wanted[AT_ONCE]?.[0] ?? REACH;
    for (const [, i] of all ? wanted : wanted.slice(0, AT_ONCE)) {
      const { vertices, indices } = this.pieces[i].mesh();
      const walls = RAPIER.ColliderDesc.trimesh(vertices, indices)
        .setCollisionGroups(COLLISION.building).setFriction(0.8).setRestitution(0);
      this.held.set(i, this.rapier.createCollider(walls));
      this.stale = true;
    }
    this.settle();
    return wanted.length;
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

  addRoofProp([x, y, z]: Vec3, [w, h, d]: Vec3, yaw: number) {
    const box = RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2)
      .setTranslation(x, y + h / 2, z)
      .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) })
      .setFriction(0.8).setCollisionGroups(COLLISION.roofProp);
    const prop = this.rapier.createCollider(box);
    this.stale = true;
    this.propRevision++;
    return () => { this.rapier.removeCollider(prop, false); this.stale = true; this.propRevision++; };
  }

  floorBelow(x: number, y: number, z: number, buildingsOnly = false): number | null {
    // Rapier casts from a float32 origin. Subtract the hit distance from
    // that same height or the rounding error feeds back into the next
    // footing check and shakes the camera even when standing still.
    const fromY = Math.fround(y + 0.01);
    this.ray.origin.x = x; this.ray.origin.y = fromY; this.ray.origin.z = z;
    const hit = this.rapier.castRay(this.ray, 4000, true, RAPIER.QueryFilterFlags.ONLY_FIXED, buildingsOnly ? COLLISION.buildingsOnly : undefined);
    return hit ? fromY - hit.timeOfImpact : null;
  }

  blocked(a: Vec3, b: Vec3): boolean {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz);
    if (l < 1e-6) return false;
    this.sight.origin.x = a[0]; this.sight.origin.y = a[1]; this.sight.origin.z = a[2];
    this.sight.dir.x = dx / l; this.sight.dir.y = dy / l; this.sight.dir.z = dz / l;
    return this.rapier.castRay(this.sight, l, true, RAPIER.QueryFilterFlags.ONLY_FIXED) !== null;
  }

  touches(x: number, y: number, z: number, r: number): boolean {
    this.ball.radius = r;
    return this.rapier.intersectionWithShape({ x, y, z }, this.level, this.ball, RAPIER.QueryFilterFlags.ONLY_FIXED) !== null;
  }

  sweep(from: Vec3, to: Vec3, radius: number, height?: number): SurfaceHit | null {
    const [x, y, z] = from;
    const delta = { x: to[0] - x, y: to[1] - y, z: to[2] - z };
    this.ball.radius = radius;
    const shape = height === undefined ? this.ball : new RAPIER.Capsule(height / 2 - radius, radius);
    // Walking along a wall or away from it can start in contact.
    const hit = this.rapier.castShape({ x, y, z }, this.level, delta, shape, 0, 1, height === undefined, RAPIER.QueryFilterFlags.ONLY_FIXED);
    if (!hit) return null;
    const { witness1: p, normal1: n } = hit;
    return { fraction: hit.time_of_impact, point: [p.x, p.y, p.z], normal: [n.x, n.y, n.z] };
  }

  canStand(x: number, floor: number, z: number, height: number, radius: number, buildingsOnly?: boolean): boolean {
    const body = new RAPIER.Capsule(height / 2 - radius, radius);
    const centre = { x, y: floor + height / 2 + 0.02, z };
    return !this.rapier.intersectionWithShape(centre, this.level, body, RAPIER.QueryFilterFlags.ONLY_FIXED, buildingsOnly ? COLLISION.buildingsOnly : undefined);
  }

  pushOut(x: number, y: number, z: number, r: number): [number, number] | null {
    const near = this.rapier.projectPoint({ x, y, z }, false, RAPIER.QueryFilterFlags.ONLY_FIXED);
    if (!near) return null;
    const dx = x - near.point.x, dy = y - near.point.y, dz = z - near.point.z, d = Math.hypot(dx, dy, dz);
    // (A wall, not the floor she's on or a ceiling: what's nearest is off to the side of her.)
    const flat = Math.hypot(dx, dz);
    if (d >= r || d < 1e-6 || flat < Math.abs(dy)) return null;
    const out = (r - d) / flat;
    return [dx * out, dz * out];
  }
}
