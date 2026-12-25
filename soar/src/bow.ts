import { Box3, MathUtils, Ray, Sphere, Vector3 } from 'three';
import { CROUCH_DROP, GUNNER_HEIGHT } from './figureSize';
import type { BowPose } from './bowPose';
import { STAMINA, type Flyer } from './flight';
import type { GunnerBodies } from './gunnerBody';
import { blocked, GIRTH, GUNNER_RANGE, type Gunner, type Gunners } from './npcs';
import type { MechHit, Mechs } from './mech';
import type { SpiderHit, Spiders } from './spider';
import type { Vec3 } from './world';

const SPEED = 240, RANGE = GUNNER_RANGE, REDRAW = 0.55, REACH = 0.22;

export interface Arrow {
  ray: Ray;
  previous: number;
  travel: number;
}
export interface ArrowImpact {
  at: Vec3;
  dir: Vec3;
  robot?: Gunner;
  /** A part of a mech, and what the arrow did to it. */
  mech?: MechHit | SpiderHit;
}

function handsAvailable(f: Flyer) {
  // Riding occupies the legs. Only the climb into the seat needs her hands.
  const handsFree = f.mode === 'mounted' ? !!f.walrus && !f.walrus.entry : !f.busy;
  return !f.noclip && f.mode !== 'crashed' && handsFree && !f.recover &&
    !f.attack && !f.jumpKick && !f.executing && !f.flyby;
}

export function canAim(f: Flyer) {
  return f.canDrawBow && handsAvailable(f);
}

type Helmets = Pick<GunnerBodies, 'headCentre'>;
const box = new Box3(), helmet = new Sphere(new Vector3(), 0.2), contact = new Vector3();
/** Use the same query for the reticle and for each short stretch of flight.
 * Check scenery only up to the first robot, including cover beside the player. */
function trace(crew: Gunners, bodies: Helmets | undefined, ray: Ray, distance: number, aiming = false, mechs?: Mechs, spiders?: Spiders) {
  const { origin } = ray;
  let robot: Gunner | undefined;
  let headshot = false;
  let focus = distance;
  for (const g of crew.near(origin.x, origin.z)) {
    if (g.down || g.pinned || !crew.grounded(g)) continue;
    const [x, y, z] = g.pos;
    if (Math.abs(x - origin.x) > distance + 1 || Math.abs(z - origin.z) > distance + 1) continue;
    if (!bodies?.headCentre(g, helmet.center)) helmet.center.set(x, y + GUNNER_HEIGHT - 0.18, z);
    // Keep the shoulders below the helmet. A shot coming from above
    // can hit either one, and the first contact wins.
    box.min.set(x - GIRTH, y, z - GIRTH);
    box.max.set(x + GIRTH, helmet.center.y - 0.16, z + GIRTH);
    const body = box.containsPoint(origin) ? 0 : ray.intersectBox(box, contact) ? contact.distanceTo(origin) : Infinity;
    const head = helmet.containsPoint(origin) ? 0 : ray.intersectSphere(helmet, contact) ? contact.distanceTo(origin) : Infinity;
    const d = Math.min(head, body);
    if (d <= distance) {
      distance = d;
      robot = g;
      headshot = head <= body;
    } else if (aiming && ray.distanceSqToPoint(helmet.center) < 1) {
      // For a near miss, converge at the robot's depth. Converging at the
      // horizon instead would send the arrow low into its shoulder.
      focus = Math.min(focus, origin.distanceTo(helmet.center));
    }
  }
  // A mech's part nearer than any soldier takes the arrow instead.
  let plate = mechs?.trace(origin.toArray(), ray.direction.toArray(), distance);
  if (plate) { distance = plate.distance; robot = undefined; headshot = false; }
  // And a spider tank's nearer than either.
  const tank = spiders?.trace(origin.toArray(), ray.direction.toArray(), distance);
  if (tank) { distance = tank.distance; robot = undefined; headshot = false; plate = undefined; }
  if (aiming && !robot && !plate && !tank) distance = focus;
  const a = origin.toArray(), b = ray.at(distance, contact).toArray();
  const world = crew.world;
  if (world.solid) {
    const wall = world.solid.sweep(a, b, 0.025);
    if (wall) return { distance: distance * wall.fraction, robot: undefined, headshot: false, plate: undefined, tank: undefined };
  } else if (blocked(world, a, b)) {
    // The simple block world only supplies a yes/no sight test.
    let lo = 0, hi = distance;
    while (hi - lo > 0.01) {
      const mid = (lo + hi) / 2;
      if (blocked(world, a, ray.at(mid, contact).toArray())) hi = mid;
      else lo = mid;
    }
    return { distance: hi, robot: undefined, headshot: false, plate: undefined, tank: undefined };
  }
  return robot || plate || tank || aiming ? { distance, robot, headshot, plate, tank } : null;
}

export class Bow {
  readonly arrows: Arrow[] = [];
  aiming = false;
  private raise = 0;
  private reload = 0;
  private lift = 0;
  private elapsed = 0;

  constructor(private readonly crew: Gunners, private readonly bodies?: Helmets, private readonly mechs?: Mechs, private readonly spiders?: Spiders) {}

  get weight() { return MathUtils.smoothstep(this.raise, 0, 1); }
  get airborne() { return MathUtils.smoothstep(this.lift, 0, 1); }
  get draw() { return MathUtils.smoothstep(REDRAW - this.reload, REACH, REDRAW); }
  get ready() { return this.reload === 0; }

  /** Bring both hands together before drawing. After a shot the string
   * springs back immediately, while her fingers follow through and reach. */
  pose(f: Flyer, yaw: number, pitch: number): BowPose | undefined {
    if (!this.raise || !handsAvailable(f)) return;
    const air = this.airborne;
    const readyAt = 0.58 + 0.11 * air;
    const weight = MathUtils.smoothstep(this.raise, 0.05 * air, readyAt);
    return {
      yaw, pitch, air, time: this.elapsed, weight,
      turn: MathUtils.lerp(weight, this.weight, air),
      draw: MathUtils.smoothstep(this.raise, readyAt, 1) * this.draw,
      release: Math.max(0, 1 - (REDRAW - this.reload) / REACH),
    };
  }

  pace(f: Flyer) {
    return this.aiming && canAim(f) && f.mode !== 'ground' ? 0.2 : 1;
  }

  /** Raising the bow and readying the next arrow follow the player's input clock. */
  update(f: Flyer, seconds: number) {
    if (this.aiming && canAim(f)) f.stamina -= seconds * STAMINA.aim;
    if (!canAim(f)) this.aiming = false;
    this.reload = Math.max(0, this.reload - seconds);
    if (!this.aiming && !this.raise) return;

    // Lift the knee in the air, then reach for the ground just before contact.
    const inAir = f.mode === 'air' || f.mode === 'flying';
    const touchingDown = f.mode === 'flying' ? f.contactIn < 0.08 :
      f.mode === 'air' && f.vel[1] < 0 && f.altitude - f.hip < -f.vel[1] * 0.08;
    const lift = inAir && !touchingDown ? 1 : 0;
    if (!this.raise) this.lift = lift;
    else this.lift = MathUtils.clamp(this.lift + seconds / (lift ? 0.38 : -0.28), 0, 1);
    const duration = this.aiming ? 0.32 + 0.15 * this.airborne : 0.24 + 0.64 * this.airborne;
    this.raise = MathUtils.clamp(this.raise + (this.aiming ? seconds : -seconds) / duration, 0, 1);
    this.elapsed = this.raise ? this.elapsed + seconds : 0;
  }

  reset() {
    this.aiming = false;
    this.raise = this.reload = this.lift = this.elapsed = this.arrows.length = 0;
  }

  /** Pick a point under the cursor, then launch from Fey. A clear view
   * over a wall doesn't let her shoot through it. */
  fire(f: Flyer, eye: Vector3, look: Vec3) {
    if (!this.aiming || !this.ready || !canAim(f)) return false;
    const sight = new Ray(eye, new Vector3(...look).normalize());
    const aim = trace(this.crew, this.bodies, sight, RANGE, true, this.mechs, this.spiders);
    const origin = new Vector3(...(f.renderPos ?? f.pos));
    origin.y += 0.47 - CROUCH_DROP * f.crouch + (f.mode === 'mounted' ? f.walrus!.heave : 0);
    const dir = sight.at(aim?.distance ?? RANGE, new Vector3()).sub(origin);
    if (dir.dot(sight.direction) <= 0) return false;
    this.arrows.push({ ray: new Ray(origin, dir.normalize()), travel: 0, previous: 0 });
    this.reload = REDRAW;
    return true;
  }

  /** The arrows themselves share the world's fixed physics clock. */
  step(dt: number, impact: (hit: ArrowImpact) => void) {
    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const arrow = this.arrows[i], { ray, travel } = arrow;
      const start = new Ray(ray.at(travel, new Vector3()), ray.direction);
      const distance = Math.min(SPEED * dt, RANGE - travel);
      const hit = trace(this.crew, this.bodies, start, distance, false, this.mechs, this.spiders);
      arrow.previous = travel;
      arrow.travel += distance;
      if (hit) {
        const at = start.at(hit.distance, contact).toArray(), dir = ray.direction.toArray();
        if (hit.robot) this.crew.damage(hit.robot, hit.headshot ? 'headshot' : 'arrow', { at: ray.origin.toArray(), dir, blow: 'punch' });
        const mech = hit.plate ? this.mechs!.damage(hit.plate.mech, hit.plate.part, at) : hit.tank && this.spiders!.damage(hit.tank.spider, hit.tank.part, at);
        impact({ at, dir, robot: hit.robot, mech: mech || undefined });
      }
      if (hit || arrow.travel >= RANGE) this.arrows.splice(i, 1);
    }
  }
}
