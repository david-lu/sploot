import { MathUtils, type PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { CROUCH_DROP } from './figureSize';
import type { Controls, Flyer } from './flight';
import { BOARD } from './mounting';
import { floorBelow, type Solid, type Vec3, type World } from './world';

/** A critically damped pan reaches 95% of a new angle in about 160 ms. */
class PanAxis {
  private angle = 0;
  private velocity = 0;

  reset() {
    this.angle = this.velocity = 0;
  }

  step(target: number, dt: number) {
    const rate = 30, decay = Math.exp(-rate * dt);
    const gap = this.angle - target, v = this.velocity + rate * gap;
    this.angle = target + (gap + v * dt) * decay;
    this.velocity = (this.velocity - rate * v * dt) * decay;
    if (!target && Math.abs(this.angle) < 1e-5 && Math.abs(this.velocity) < 1e-3) this.reset();
    return this.angle;
  }
}

/** How far the player is aiming ahead of the chase camera, in radians.
 * Only look input can start a manoeuvre. The chase, framing tilt, roll, shake
 * and collision corrections must never start one on their own. */
export class FlightLook {
  right = 0;
  down = 0;
  private idle = 0;
  private pitchIdle = 0;
  private pendingPitch = 0;
  private readonly previous = new Quaternion();
  private readonly panRight = new PanAxis();
  private readonly panDown = new PanAxis();

  constructor(public steering: boolean) {}

  reset() {
    this.cancel();
    this.panRight.reset();
    this.panDown.reset();
  }

  /** Stop steering immediately, leaving the view to ease back to centre. */
  cancel() {
    this.right = this.down = this.idle = 0;
    this.pitchIdle = this.pendingPitch = 0;
  }

  move(dx: number, dy: number) {
    if (!dx && !dy) return;
    this.idle = 0;
    if (!this.steering) {
      this.right += dx;
      this.down += dy;
      return;
    }
    this.right = MathUtils.clamp(this.right + dx, -1.5, 1.5);
    if (!dy) return;
    this.pitchIdle = 0;
    // A pull-up should bite immediately, even after a long dive. Allow a few
    // pixels of play when starting or reversing so a sideways pan stays level.
    if (dy * this.down <= 0) {
      this.pendingPitch += dy;
      if (Math.abs(this.pendingPitch) < 0.02) return;
      dy = this.pendingPitch;
      this.down = 0;
    }
    this.pendingPitch = 0;
    // Give a short upward stroke more flare. Full travel still matches S.
    this.down = MathUtils.clamp(this.down + (dy < 0 ? 1.5 * dy : dy), -1, 0.4);
  }

  /** Use the same bank and pitch controls as the keys. A manual input takes
   * over its axis and cancels any unfinished camera turn on that axis. */
  steer(c: Controls, flyer: Pick<Flyer, 'spin' | 'lean'>) {
    if (!this.steering) return;
    if (c.moveRight) this.right = 0;
    if (c.moveForward) this.down = this.pendingPitch = 0;
    if (this.right) {
      // Start levelling the wings early. Both her roll and the turn itself
      // carry on for a while after she lets go of the stick.
      const coast = 0.4 * flyer.spin - 0.2 * flyer.lean;
      c.moveRight = MathUtils.clamp(3 * (this.right + coast), -1, 1);
    }
    if (this.down) c.moveForward = MathUtils.clamp(4 * this.down, -1, 1);
  }

  /** Pan from the eye toward a point in the screen's X/Y plane. The camera
   * stays behind her. Limit the lead so she stays in view during a hard turn. */
  aim(camera: PerspectiveCamera, dt: number) {
    if (!this.steering) return;
    const halfHeight = Math.tan(camera.fov * Math.PI / 360);
    const horizontal = Math.min(0.35, Math.atan(0.4 * halfHeight * camera.aspect));
    const vertical = Math.min(0.2, Math.atan(0.3 * halfHeight));
    // Ease only the visible angles, after limiting the lead. Steering still
    // gets the full drag immediately, including a sudden pull out of a dive.
    const yaw = this.panRight.step(horizontal * Math.tanh(this.right / horizontal), dt);
    const pitch = this.panDown.step(vertical * Math.tanh(this.down / vertical), dt);
    if (!yaw && !pitch) return;
    // Keep the horizon steady in a glide. Near vertical, turn about screen
    // up instead so a sideways drag still looks sideways through a loop.
    const up = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    up.lerp(new Vector3(0, 1, 0), MathUtils.smoothstep(up.y, 0.5, 0.85)).normalize();
    camera.rotateOnWorldAxis(up, -yaw);
    camera.rotateX(-pitch);
  }

  follow(frame: Quaternion, dt: number, held: boolean) {
    this.idle += dt;
    this.pitchIdle += dt;
    if (this.steering && (this.right || this.down)) {
      // Spend the requested angle as the chase turns into it, even with the
      // mouse held. Measure in the previous frame so loops have no yaw seam.
      const ahead = new Vector3(0, 0, -1).applyQuaternion(frame).applyQuaternion(this.previous.invert());
      const remaining = (angle: number, step: number) =>
        angle - MathUtils.clamp(step, Math.min(angle, 0), Math.max(angle, 0));
      this.right = remaining(this.right, Math.atan2(ahead.x, -ahead.z));
      this.down = remaining(this.down, -Math.asin(MathUtils.clamp(ahead.y, -1, 1)));
    }
    this.previous.copy(frame);
    if (!this.steering && held) return;
    // Release even a full dive within half a second of the last vertical
    // input. A horizontal turn mustn't keep pushing the nose down.
    if (this.steering && this.pitchIdle > 0.18) {
      this.pendingPitch = 0;
      const release = Math.min(dt, this.pitchIdle - 0.18);
      if (this.down > 0) this.down = Math.max(0, this.down - 1.4 * release);
    }
    // Give a flare or bank time to finish, then ease off an unreachable aim.
    if (this.idle > 1) this.right *= Math.exp(-2 * dt);
    if ((this.steering ? this.pitchIdle : this.idle) > 1) this.down *= Math.exp(-2 * dt);
    if (Math.abs(this.right) < 1e-4) this.right = 0;
    if (Math.abs(this.down) < 1e-4) this.down = 0;
  }
}

const FLOOR_CLEARANCE = 0.4, CAMERA_RADIUS = 0.3;
/** Ignore momentary openings between pieces of a wall or ceiling (seconds). */
const RELEASE_DELAY = 0.04;
/** Seconds to change framing or release the swim after landing or opening the suit. */
const RIDE_TRANSITION = 0.6;
// A diving chase may be several metres behind the rider at contact.
// Let the arm shorten over a full stroke, even if she sits down sooner.
const CATCH_TIME = 0.95;

/** At a triangle edge the reported normal can switch between faces. The
 * contact's position on the swept ball gives a steadier vertical component. */
function probe(solid: Solid, from: Vec3, to: Vec3, radius = CAMERA_RADIUS) {
  const hit = solid.sweep(from, to, radius);
  if (!hit) return null;
  const { fraction, point } = hit;
  const centre = from[1] + (to[1] - from[1]) * fraction;
  return { fraction, height: point[1], normalY: (centre - point[1]) / radius };
}

/** Follow the jump with the same easing as the eye. Otherwise every change
 * in vertical speed pitches the view, especially when the eye is pinned
 * under a ceiling. Keep her in frame on long drops and reset on teleports. */
export function chaseAimHeight(previous: number, height: number, follow: number) {
  const gap = height - previous;
  if (Math.abs(gap) > 1) return height;
  return height - Math.max(-0.25, Math.min(0.25, gap * (1 - follow)));
}

/** Geometry can shorten the arm or change its height. Neither correction
 * belongs in the orbit: otherwise the next frame probes a different piece
 * of the building, even when the player and the controls haven't moved. */
export class ChaseCamera {
  distance = 4.5;
  lift = 0.55;
  private readonly orbit = new Vector3();
  private readonly arm = new CameraArm();
  private readonly pivot = new Vector3();
  private readonly pivotVelocity = new Vector3();
  private boarding?: { arm: Vector3; lift: Vector3; seat?: Vector3 };
  private view?: { frame: Quaternion; pan: Quaternion; roll: number; time: number };
  private previousPosition?: Vector3;
  private lastSpawn?: symbol;
  private framingTime = 0;
  private rideTime = 0;
  private lowerPan?: { yaw: number; pitch: number };

  get rideBlend() { return MathUtils.smoothstep(this.rideTime, 0, RIDE_TRANSITION); }

  /** Start pulling back and lowering the view as she boards. Start the
   * reverse move at push-off, before we let go of the swim's momentum. */
  frame(f: Flyer, flying: boolean, zoom: number, dt: number) {
    this.framingTime = MathUtils.clamp(this.framingTime + (f.mode === 'mounted' ? dt : -dt), 0, RIDE_TRANSITION);
    const ride = MathUtils.smoothstep(this.framingTime, 0, RIDE_TRANSITION);
    const lift = MathUtils.lerp(flying ? 0.6 : 0.55 - CROUCH_DROP * f.crouch, -0.26, ride);
    const wide = (6.7 + 0.85 * (f.walrus?.effort ?? 0)) * Math.max(0.7, zoom);
    const distance = MathUtils.lerp((flying ? 4.2 : 4.5) * zoom, wide, ride);
    this.lift += (lift - this.lift) * (1 - Math.exp(-3 * dt));
    this.distance += (distance - this.distance) * (1 - Math.exp(-(2 + 3 * ride) * dt));
  }

  /** Clear tracking history. Supply an eye position to move the camera immediately. */
  reset(eye?: Vector3) {
    if (eye) this.orbit.copy(eye);
    this.lowerPan = undefined;
    this.arm.reset();
    this.previousPosition = undefined;
    this.pivotVelocity.setScalar(0);
    this.boarding = undefined;
    this.view = undefined;
    this.framingTime = 0;
    this.rideTime = 0;
  }

  /** Orbit around the lip as she lowers herself. A view already behind
   * her on the wall keeps its yaw and pitch, including off-centre views. */
  followClimb(orbit: { yaw: number; pitch: number }, flyer: Flyer, previousYaw?: number) {
    const yaw = flyer.climbHeading;
    if (yaw === undefined) return;
    const climb = flyer.climb;
    const turn = yaw - (previousYaw ?? orbit.yaw);
    const delta = Math.atan2(Math.sin(turn), Math.cos(turn));
    if (previousYaw !== undefined) {
      // Carry the player's view around corners with the surface.
      orbit.yaw += delta;
    } else if (climb?.lower) {
      // Leave the rear 60° on either side alone. Ease into the full
      // correction as the view approaches a side profile.
      const weight = MathUtils.smoothstep(Math.abs(delta), Math.PI / 3, Math.PI / 2);
      this.lowerPan = weight ? {
        yaw: delta * weight,
        pitch: (climb.lower.wall.face.tilt - orbit.pitch) * weight,
      } : undefined;
    }
    if (!climb?.lower || !this.lowerPan) return;
    // The clip runs backwards. Add only this step's motion so manual look
    // still works, and let the chase settle before she takes the grip.
    const step = MathUtils.smoothstep(climb.previous, 0.1, 1) - MathUtils.smoothstep(climb.time, 0.1, 1);
    orbit.yaw += this.lowerPan.yaw * step;
    orbit.pitch += this.lowerPan.pitch * step;
  }

  /** At a vertical catch the horizontal projection of the sightline
   * can reverse in one step. Use screen up to exit on the same heading. */
  rideHeading(view: Quaternion, yaw: number) {
    const ahead = new Vector3(0, 0, -1).applyQuaternion(view);
    const top = new Vector3(0, 1, 0).applyQuaternion(view).multiplyScalar(-Math.sign(ahead.y));
    const turn = Math.atan2(top.x, top.z) - yaw;
    return yaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * MathUtils.smoothstep(Math.abs(ahead.y), 0.93, 0.995);
  }

  /** Preserve the visible flight pan and bank on the first mounted
   * frame. Transport the screen axes with the orbit, then level them
   * as the horizon comes back into view, even through a vertical dive. */
  boardView(camera: PerspectiveCamera, aim: Vector3, entering: boolean, dt: number) {
    if (entering) {
      const to = aim.clone().sub(camera.position).normalize();
      const from = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      const frame = new Quaternion().setFromUnitVectors(from, to).multiply(camera.quaternion);
      const pan = frame.clone().invert().multiply(camera.quaternion);
      this.view = { frame, pan, roll: 0, time: 0 };
      return true;
    }
    const view = this.view;
    if (!view) return false;
    view.time += dt;
    const to = aim.clone().sub(camera.position).normalize();
    const from = new Vector3(0, 0, -1).applyQuaternion(view.frame);
    view.frame.premultiply(new Quaternion().setFromUnitVectors(from, to)).normalize();
    const right = new Vector3(1, 0, 0).applyQuaternion(view.frame);
    const up = new Vector3(0, 1, 0).applyQuaternion(view.frame);
    const turn = Math.atan2(right.y, up.y) - view.roll;
    view.roll += Math.atan2(Math.sin(turn), Math.cos(turn));
    camera.quaternion.copy(view.frame);
    camera.rotateZ(-view.roll * MathUtils.smoothstep(view.time, 0, RIDE_TRANSITION));
    camera.quaternion.multiply(view.pan.clone().slerp(new Quaternion(), MathUtils.smoothstep(view.time, 0, 0.42)));
    if (view.time >= RIDE_TRANSITION) this.view = undefined;
    return true;
  }

  /** A critically damped spring in the moving rider's frame. Follow fast
   * travel directly and soften the vault, push off and touchdown. */
  private ridePivot(target: Vector3, delta: Vector3, dt: number, phase?: number, catching = false) {
    // During a vault delta already measures just the swim. Follow even a
    // slow coast so there is no trailing distance to close at the seat.
    const carry = phase === undefined ? MathUtils.smoothstep(delta.length(), 12 * dt, 24 * dt) : 1;
    const rate = phase === undefined ? MathUtils.lerp(18, 32, carry)
      : MathUtils.lerp(12, 32, MathUtils.smoothstep(phase, 0.75, 1));
    const decay = Math.exp(-rate * dt);
    const gap = this.pivot.clone().addScaledVector(delta, carry).sub(target);
    const motion = delta.multiplyScalar(carry / dt);
    this.pivotVelocity.sub(motion);
    // Limit the spring to 70 cm past a stationary back. Its free travel
    // peaks at speed / (rate * e). Spend excess closing speed shortening
    // the trailing arm so the eye can keep moving while the aim stops.
    if (catching && this.boarding) {
      const speed = this.pivotVelocity.length(), limit = rate * Math.E * 0.7;
      if (speed > limit) {
        const arm = this.boarding.arm;
        const lag = Math.max(0, -arm.dot(this.pivotVelocity) / speed);
        const travel = Math.min(0.65 * lag, 0.06 * (speed - limit));
        arm.addScaledVector(this.pivotVelocity, travel / speed);
        this.pivotVelocity.multiplyScalar(limit / speed);
      }
    }
    const v = this.pivotVelocity.clone().addScaledVector(gap, rate);
    this.pivotVelocity.addScaledVector(v, -rate * dt).multiplyScalar(decay).add(motion);
    return gap.addScaledVector(v, dt).multiplyScalar(decay).add(target);
  }

  /** Keep the camera angle steady as she vaults aboard or jumps off.
   * Ease the pivot with the eye so changes of vertical speed don't pitch or swing the view. */
  private track(f: Flyer, target: Vector3, want: Vector3, blend: number, dt: number) {
    if (this.lastSpawn !== f.spawnId) {
      // Drop the walrus's motion and let the camera ease back from its current position.
      this.lastSpawn = f.spawnId;
      this.reset();
    }
    if (!dt && this.previousPosition) return this.pivot.clone();
    const mounted = f.mode === 'mounted', boarding = mounted ? f.walrus!.entry : undefined;
    const riding = mounted || (f.mode === 'air' && f.walrusJump);
    this.rideTime = riding ? RIDE_TRANSITION : Math.max(0, this.rideTime - dt);
    const at = f.renderPos ?? f.pos;
    // Preserve the distance the chase has fallen behind during the approach.
    // Let that offset fade away while pans still move the arm immediately.
    if (!mounted || (!boarding && f.modeTime >= CATCH_TIME)) this.boarding = undefined;
    if (!mounted) this.view = undefined;
    if (boarding && this.previousPosition && !this.boarding) {
      this.boarding = {
        arm: this.orbit.clone().sub(this.pivot).sub(want).add(target),
        lift: this.pivot.clone().sub(this.previousPosition).sub(target).add(new Vector3(...at)),
      };
    }
    this.orbit.lerp(want, blend);
    const aim = target.clone();
    if (this.previousPosition && !riding && (f.mode === 'ground' || f.mode === 'air')) {
      aim.y = chaseAimHeight(this.pivot.y, target.y, blend);
    }
    if (!this.previousPosition) this.pivotVelocity.set(...f.vel);
    else if (this.rideTime) {
      const weight = this.rideBlend;
      // Carry the full swim, including speed retained through a catch
      // or launch. Measure travel without changes of framing or zoom.
      const delta = new Vector3(...at).sub(this.previousPosition);
      let next: Vector3;
      if (mounted && !boarding) {
        next = this.pivot.clone().add(delta).lerp(target, blend);
        this.pivotVelocity.copy(delta).divideScalar(dt);
      } else {
        // Carry the swim directly and let the spring follow the vault.
        let phase = boarding?.phase;
        if (boarding && this.boarding) {
          // The first frame still spans the approach. Then measure the
          // same interpolated seat as the skin, including in slow motion.
          const w = f.walrus!;
          const seat = new Vector3(...w.previous).lerp(new Vector3(...w.seat), f.renderAlpha);
          if (boarding.catching) aim.addScaledVector(this.boarding.lift, 1 - MathUtils.smoothstep(f.modeTime, 0, 0.45));
          else {
            phase = w.boardPhase(f.renderAlpha);
            if (boarding.takeoff) {
              // Frame the handhold while her feet are still on the roof.
              // Carry a quarter of the swim at first, then all of it by
              // the grip, including the distance he covered as she coiled.
              const lead = 0.34 * MathUtils.smoothstep(phase, 0, 0.14)
                * (1 - MathUtils.smoothstep(phase, 0.14, 0.4));
              aim.addScaledVector(seat.clone().sub(new Vector3(...at)), lead);
              seat.lerp(new Vector3(...boarding.takeoff.seat), 0.75 * (1 - MathUtils.smoothstep(phase, 0, BOARD.grip)));
            }
          }
          if (this.boarding.seat) delta.subVectors(seat, this.boarding.seat);
          this.boarding.seat = seat;
        }
        // Let the remaining vault motion settle into the ordinary ride
        // before the entry ends, even if the swimmer is slowing down.
        const seated = boarding && !boarding.catching && phase !== undefined
          ? MathUtils.smoothstep(phase, BOARD.seat, 1) : 0;
        const ride = seated ? this.pivot.clone().add(delta).lerp(target, blend) : null;
        next = this.ridePivot(aim, delta, dt, phase, boarding?.catching);
        if (ride) next.lerp(ride, seated);
      }
      // Replace only the translation from the ordinary chase. The arm
      // still eases pans and zooms, even at full sideways speed.
      const ordinary = this.pivot.lerp(target, blend);
      aim.lerp(next, weight);
      this.orbit.addScaledVector(next.sub(ordinary), weight);
    } else {
      this.pivotVelocity.subVectors(aim, this.pivot).divideScalar(dt);
    }
    if (this.boarding) this.orbit.addScaledVector(this.boarding.arm, blend * (1 - MathUtils.smoothstep(f.modeTime, 0, CATCH_TIME)));
    (this.previousPosition ??= new Vector3()).set(...at);
    this.pivot.copy(aim);
    return aim;
  }

  follow(world: World, target: Vector3, want: Vector3, eye: Vector3, blend: number, dt: number, feet?: number, flyer?: Flyer) {
    if (!flyer) this.orbit.lerp(want, blend);
    const aim = flyer ? this.track(flyer, target, want, blend, dt) : target;
    // End the sub-millimetre tail of a pan at the same point at any frame rate.
    if (blend > 0 && this.orbit.distanceToSquared(want) < 1e-8) this.orbit.copy(want);
    eye.copy(this.orbit);
    keepCameraClear(world, aim, eye, feet, this.arm, dt);
    return aim;
  }
}

class CameraArm {
  private previous?: { from: Vec3; to: Vec3 };
  private height?: number;
  private adjusted = false;
  private heightDelay = 0;
  private reach?: number;
  private reachDelay = 0;
  private velocity = 0;

  reset() {
    this.previous = undefined;
    this.height = this.reach = undefined;
    this.adjusted = false;
    this.heightDelay = this.reachDelay = 0;
    this.velocity = 0;
  }

  /** Ease abrupt changes of floor or ceiling as we pan past an edge. Track
   * height relative to the aim so moving together doesn't add lag. */
  elevation(wanted: number, clear: number, dt: number) {
    const adjusted = wanted !== clear;
    if (adjusted) this.heightDelay = RELEASE_DELAY;
    else if (this.heightDelay > 0 && this.height !== undefined) {
      this.heightDelay = Math.max(0, this.heightDelay - dt);
      if (this.heightDelay > 0 && Math.abs(clear - this.height) > 5 * dt) return this.height;
    }
    if (this.height !== undefined && (adjusted || this.adjusted)) {
      const delta = clear - this.height;
      // Follow ordinary steps and jumps directly. Ease only the excess.
      clear -= Math.sign(delta) * Math.max(0, Math.abs(delta) - 5 * dt) * Math.exp(-9 * dt);
    }
    this.adjusted = clear !== wanted;
    this.height = clear;
    return clear;
  }

  /** Look a tenth of a second ahead in a pan or a walk. A near corner
   * can enter the view even when a more distant wall already blocks it.
   * Cap the lead at 65 cm so fast turns don't probe unrelated geometry. */
  private anticipate(solid: Solid, from: Vec3, to: Vec3, dt: number) {
    const last = this.previous;
    this.previous = { from, to };
    if (!last || dt <= 0) return 1;
    const ax = from[0] - last.from[0], az = from[2] - last.from[2];
    const bx = to[0] - last.to[0], bz = to[2] - last.to[2];
    const step = Math.max(Math.hypot(ax, az), Math.hypot(bx, bz));
    if (step < 0.05 * dt) return 1;
    const lead = Math.min(0.1 / dt, 0.65 / step);
    const hit = probe(solid,
      [from[0] + ax * lead, from[1], from[2] + az * lead],
      [to[0] + bx * lead, to[1], to[2] + bz * lead],
    );
    // Anticipate walls and overhangs. A rising floor lifts the eye instead.
    return hit && hit.fraction > 0 && hit.normalY < 0.7 ? hit.fraction : 1;
  }

  /** Spring towards the predicted distance, always within this frame's
   * sweep. Retract faster than we extend across a possible one-frame gap. */
  extend(solid: Solid, from: Vec3, to: Vec3, limit: number, dt: number) {
    const preferred = Math.min(limit, this.anticipate(solid, from, to, dt));
    if (this.reach === undefined) {
      this.reach = limit;
      if (limit < 1) this.reachDelay = RELEASE_DELAY;
      return limit;
    }
    if (preferred <= this.reach) this.reachDelay = RELEASE_DELAY;
    else {
      const held = Math.min(dt, this.reachDelay);
      this.reachDelay -= held;
      dt -= held;
    }
    // Exact critically damped step. Drop momentum on a direction change.
    const rate = preferred < this.reach ? 35 : 17;
    const gap = this.reach - preferred;
    if (this.velocity * gap >= 0) this.velocity = 0;
    const v = this.velocity + rate * gap, decay = Math.exp(-rate * dt);
    this.reach = preferred + (gap + v * dt) * decay;
    this.velocity = (this.velocity - rate * v * dt) * decay;
    if ((this.reach - preferred) * gap <= 0) { this.reach = preferred; this.velocity = 0; }
    if (this.reach > limit) { this.reach = limit; this.velocity = 0; }
    return this.reach;
  }
}

/** A fast tilt can put the eye a whole storey below the roof. Look down from
 * her height, and keep her footing as a lower bound even out past the edge. */
function aboveFloor(world: World, from: Vec3, eye: Vector3, feet?: number) {
  if (eye.y >= from[1] + FLOOR_CLEARANCE) return eye.y;
  let floor = floorBelow(world, eye.x, from[1], eye.z);
  // Her feet ease up a step over several frames. The step is already there.
  if (feet !== undefined) floor = Math.max(floor, feet, floorBelow(world, ...from));
  const low = floor + FLOOR_CLEARANCE;
  let height = Math.max(eye.y, low);
  // The ground under the eye can drop away just beyond a raised rim.
  if (feet !== undefined && world.solid && height < from[1]) {
    const rim = probe(world.solid, from, [eye.x, low, eye.z]);
    if (rim && rim.fraction > 0 && rim.normalY > 0.7 && rim.height + FLOOR_CLEARANCE < from[1]) {
      height = Math.max(height, rim.height + FLOOR_CLEARANCE);
    }
  }
  return height;
}

/** Resolve the full orbit first, then sweep the path we'll actually use. */
export function keepCameraClear(world: World, target: Vector3, eye: Vector3, feet?: number, arm?: CameraArm, dt = 0) {
  const from: Vec3 = [target.x, target.y, target.z];
  const to: Vec3 = [eye.x, aboveFloor(world, from, eye, feet), eye.z];
  const solid = world.solid;
  if (!solid) { eye.y = to[1]; return; }
  const start = from[1], end = to[1];
  let hit = probe(solid, from, to);

  // At the top of a jump the aim point can be closer to the ceiling than
  // the camera's radius. Find the underside from just below in that case.
  const low = start - CAMERA_RADIUS;
  const overhead = hit?.fraction === 0 ? probe(solid, [from[0], low, from[2]], from) : hit;
  if (overhead && overhead.height > start && overhead.normalY < -0.7) {
    // A sphere grazing a seam can report a very tilted normal on a flat
    // ceiling. Use the contact height, then check for a lower underside at
    // the far end (e.g. a sloping roof) instead of extrapolating that tilt.
    const ceiling = Math.max(low, overhead.height - CAMERA_RADIUS - 0.01);
    from[1] = Math.min(start, ceiling);
    to[1] = Math.min(end, ceiling);
    if (to[1] > low) {
      const under = probe(solid, [to[0], low, to[2]], to);
      if (under && under.fraction > 0 && under.normalY < -0.7) {
        to[1] = Math.max(low, low + (to[1] - low) * under.fraction - 0.01);
      }
    }
  }

  if (arm) {
    to[1] = start + arm.elevation(eye.y - start, to[1] - start, dt);
    if (feet !== undefined) to[1] = Math.max(to[1], feet + FLOOR_CLEARANCE);
  }
  // Even a single-frame swing or an eased change of height must stop
  // short of a wall. Only shrink the probe if it overlaps at the start.
  if (from[1] !== start || to[1] !== end) hit = probe(solid, from, to);
  if (hit?.fraction === 0) hit = probe(solid, from, to, 0.05);
  const limit = hit && hit.fraction > 0 ? hit.fraction : 1;
  const reach = arm ? arm.extend(solid, from, to, limit, dt) : limit;
  eye.set(
    from[0] + (to[0] - from[0]) * reach,
    from[1] + (to[1] - from[1]) * reach,
    from[2] + (to[2] - from[2]) * reach,
  );
}
