import { MathUtils, Matrix4, Quaternion, Vector3, type Group } from 'three';
import { STEP_DOWN, STEP_UP } from '../../monet/src/locomotion';
import type { Pose } from '../../monet/src/rig';
import { TOE_HEIGHT } from '../../monet/src/sneak';
import type { Flyer } from './flight';
import { crossesBlock } from './npcs';
import { fixedBelow, movingBelow, type Vec3, type World } from './world';

const up = new Vector3(0, 1, 0), hinge = new Vector3(1, 0, 0);
const sides = ['L', 'R'] as const;
/** Ankle clearance used to detect contact in the level gait clips (m). */
export const SOLE = 0.07;
// Points on Fey's bare sole, in the local frames of the ankle and toe.
const heelOffset = new Vector3(0, -0.133, -0.065);
const tipOffset = new Vector3(0, -0.06, 0.09);
// In the flat pose the ball sits 4 mm below the heel in ankle space.
// The toe pad curves back up from the ball in toe space.
const flatFoot = Math.atan2(-0.137 - heelOffset.y, 0.082 - heelOffset.z);
const flatToe = Math.atan2(TOE_HEIGHT + tipOffset.y, tipOffset.z);
const pitch = (angle: number) => new Quaternion().setFromAxisAngle(hinge, angle);

// Signed rotation about the local hinge that makes a segment parallel
// to the tread. Keep its heading and lateral roll from the animation.
function level(q: Quaternion, normal: Vector3) {
  const n = normal.clone().applyQuaternion(q.clone().invert());
  return Math.atan2(n.z, n.y);
}

// Bend in the direction of the toes. Keep the knee a hinge even when
// the ankles are tilted in different directions.
export function legPose(hip: Vector3, ankle: Vector3, heading: number, upper: number, lower: number) {
  const leg = hip.clone().sub(ankle), length = Math.max(1e-6, leg.length());
  const aim = new Quaternion().setFromUnitVectors(up, leg.normalize()).multiply(new Quaternion().setFromAxisAngle(up, heading));
  const angle = (a: number, b: number) =>
    Math.acos(MathUtils.clamp((a * a + length * length - b * b) / (2 * a * length), -1, 1));
  return { thigh: aim.clone().multiply(new Quaternion().setFromAxisAngle(hinge, -angle(upper, lower))),
    shin: aim.multiply(new Quaternion().setFromAxisAngle(hinge, angle(lower, upper))) };
}

/** A reachable tread, relative to the plane the animation is already standing on. */
export function footSupport(f: Flyer, x: number, y: number, z: number) {
  const w = f.world;
  const hit = f.riding ? movingBelow(w, x, y + STEP_UP, z)
    : w.solid?.footContact ? w.solid.footContact(x, y, z, STEP_UP)
    : { point: [x, fixedBelow(w, x, y + STEP_UP, z), z] as Vec3, normal: [0, 1, 0] as Vec3 };
  return hit && hit.normal[1] >= 0.6 && Math.abs(hit.point[1] - y) <= STEP_UP + 0.001 ? hit : null;
}

// A boot swings beyond the body's clearance. Slide it back along the
// face normal, keeping the part of the stride parallel to the wall.
function avoidWall(world: World, at: Vec3, above: number, p: Vector3, radius: number, shift: Vector3) {
  const y = above + 0.005 + (world.solid ? radius : 0);
  const a: Vec3 = [at[0], y, at[2]], b: Vec3 = [p.x + shift.x, y, p.z + shift.z];
  const box = { fraction: 1, normal: [0, 0, 0] as Vec3 };
  const hit = world.solid ? world.solid.sweep(a, b, radius)
    : crossesBlock(world, a, b, radius, radius * 2, box) ? box : null;
  if (!hit || Math.abs(hit.normal[1]) > 0.6) return;
  const [x, , z] = hit.normal;
  const depth = ((a[0] - b[0]) * x + (a[2] - b[2]) * z) * (1 - hit.fraction) / (x * x + z * z);
  if (depth > 0) { shift.x += depth * x; shift.z += depth * z; }
}

function boot() {
  return { previous: new Vector3(), shift: new Vector3(), hold: new Vector3(), advance: new Vector3(),
    pitch: 0, curl: 0, lift: 0, speed: 0, bend: 0, sole: -Infinity, tread: -Infinity, clearance: undefined as number | undefined };
}

// Exact critically damped step, shared by the feet and the pelvis.
function ease(error: number, speed: number, rate: number, dt: number) {
  const decay = Math.exp(-rate * dt), t = (speed + rate * error) * dt;
  return { error: (error + t) * decay, speed: (speed - rate * t) * decay };
}

/** Fit the sampled stride to the scenery after turning and leaning the body. */
export class FootPlacement {
  private readonly boots = { L: boot(), R: boot() };
  private active = false;
  private lastFloor?: number;
  private velocity = 0;
  private offset = 0;
  private blend = 1;

  constructor(private index: Map<string, number>, private scale: number, private hips: number) {}

  clearance(side: 'L' | 'R') { return this.boots[side].clearance; }
  get stepOffset() { return this.offset; }

  reset() {
    this.lastFloor = undefined;
    this.velocity = this.offset = 0;
    this.blend = 0;
    if (!this.active) return;
    this.active = false;
    for (const side of sides) {
      const b = this.boots[side];
      b.shift.set(0, 0, 0);
      b.hold.set(0, 0, 0);
      b.advance.set(0, 0, 0);
      b.pitch = b.curl = b.lift = b.speed = b.bend = 0;
      b.sole = b.tread = -Infinity;
      b.clearance = undefined;
    }
  }

  private trace(f: Flyer, dt: number, low: number, balance: number,
      position: (name: string) => Vector3, rotation: (name: string) => Quaternion) {
    const at = f.renderPos ?? f.pos, floor = at[1] - f.hip;
    const plane = f.rideNormal, moving = Math.hypot(f.vel[0], f.vel[2]) > 0.1;
    const base = (x: number, z: number) => plane
      ? floor - ((x - at[0]) * plane[0] + (z - at[2]) * plane[2]) / plane[1] : floor;
    const height = (x: number, z: number) => {
      const y = base(x, z), hit = footSupport(f, x, y, z);
      return hit ? hit.point[1] - y : -Infinity;
    };
    const legs = sides.map(side => {
      const b = this.boots[side], ankle = position('foot' + side), toe = position('toe' + side);
      const shoe = rotation('foot' + side), toes = rotation('toe' + side);
      const ground = base(toe.x, toe.z);
      const swing = Math.min(ankle.y - ground - SOLE, toe.y - ground - MathUtils.lerp(0.02, TOE_HEIGHT, low + balance));
      const plant = 1 - MathUtils.smoothstep(swing, 0.01, 0.1);
      b.pitch = b.curl = 0;
      const weight = f.riding ? 0 : plant * (1 - balance) * this.blend;
      const hit = weight > 0 ? footSupport(f, ankle.x, floor, ankle.z) : null;
      if (weight > 0) {
        const n = hit ? new Vector3(...hit.normal) : up;
        // The rig's flat sole slopes slightly from heel to ball, then
        // curves up to the tip. Allow the heel to rise during toe-off.
        b.pitch = Math.max(0, level(shoe, n) + flatFoot) * weight;
        b.curl = (level(toes, n) + flatToe) * weight;
        toe.sub(ankle).applyQuaternion(shoe.clone().invert());
        shoe.multiply(pitch(b.pitch));
        toe.applyQuaternion(shoe).add(ankle);
        toes.multiply(pitch(b.curl));
      }
      const heel = heelOffset.clone().applyQuaternion(shoe).add(ankle);
      const tip = tipOffset.clone().applyQuaternion(toes).add(toe);
      const shift = b.shift.set(0, 0, 0);
      if (!f.riding) {
        // When a stride would end with only the tip touching a riser,
        // carry the ball of the foot onto it before transferring weight.
        const lead = new Vector3(f.vel[0], 0, f.vel[2]).setLength(0.13);
        const high = moving && b.lift > 0.09 ? height(tip.x + lead.x, tip.z + lead.z) : 0;
        const forward = moving ? height(tip.x, tip.z) : 0;
        const down = Number.isFinite(forward) && forward < -0.01 &&
          height(heel.x + lead.x, heel.z + lead.z) < -0.01 && height(heel.x - 0.3 * lead.x, heel.z - 0.3 * lead.z) > -0.005;
        const climbing = high > 0.01 && (hit ? hit.point[1] - floor : height(ankle.x, ankle.z)) < high - 0.005;
        if (!down && !climbing) lead.set(0, 0, 0);
        b.advance.add(lead.sub(b.advance).clampLength(0, 1.8 * dt));
        shift.copy(b.advance);
        avoidWall(f.world, at, floor + STEP_UP, heel, 0.055, shift);
        avoidWall(f.world, at, floor + STEP_UP, tip, 0.06, shift);
      }
      // A high corner can support the foot. Missing ground at the edge
      // of the roof must never pull it down to the storey below.
      const sample = (p: Vector3) => height(p.x + shift.x, p.z + shift.z);
      let rear = sample(heel), ball = sample(toe), front = ball;
      // The moving skin is continuous. Reserve the extra corner probes
      // for fixed geometry where a toe alone can cross a sharp edge.
      if (!f.riding) {
        const edge = hinge.clone().applyQuaternion(toes).multiplyScalar(0.05);
        const across = (p: Vector3) => Math.max(sample(p.clone().add(edge)), sample(p.clone().sub(edge)));
        const back = heel.clone().add(new Vector3(0, 0, -0.015).applyQuaternion(shoe));
        const instep = ankle.clone().add(new Vector3(0, 0, 0.078).applyQuaternion(shoe));
        const end = tip.clone().add(new Vector3(0, 0, 0.016).applyQuaternion(toes));
        rear = Math.max(rear, across(back), across(instep));
        front = across(end);
        // If only the tip grazes a riser at rest, shorten the stance.
        // A projecting lip can still be over the toes after a wall sweep.
        if (!moving && swing < 0.005 && front > 0.005 && Math.max(rear, ball) <= 0.002) {
          const original = shift.clone();
          avoidWall(f.world, at, floor, toe, 0.115, shift);
          if (across(end) > 0.005) shift.copy(original);
          else front = ball;
        }
        ball = Math.max(ball, across(toe));
      }
      const h = Math.max(rear, ball, front);
      heel.add(shift); toe.add(shift); tip.add(shift);
      const step = Number.isFinite(h) && Math.abs(h) > 0.002 ? h : 0;
      // Measure each part of the sole against the surface beneath it. A
      // heel hanging over the edge mustn't prop the toes above the tread.
      const gap = Number.isFinite(h) ? Math.min(
        heel.y - base(heel.x, heel.z) + h - rear,
        toe.y - TOE_HEIGHT - base(toe.x, toe.z) + h - Math.max(ball, front),
        tip.y - base(tip.x, tip.z) + h - front) :
        Math.min(heel.y - floor, toe.y - TOE_HEIGHT - floor, tip.y - floor);

      // The first stride can travel forward with the toe still at floor
      // height. Look along that travel even before the clip lifts the heel.
      const stride = ankle.clone().add(shift).sub(b.previous).setY(0);
      const ahead = stride.clone().multiplyScalar(dt > 0 ? 0.13 / dt : 0).clampLength(0, 0.42);
      b.previous.copy(ankle).add(shift);
      const next = this.active && moving && !f.riding && ahead.lengthSq() > 0.0016
        ? height(tip.x + ahead.x, tip.z + ahead.z) : -Infinity;
      const rise = next > step + 0.005 ? next : step;
      return { b, shift, step, rise, gap, swing, plant, stride, tread: ground + h };
    });
    this.active = true;
    // Look a fraction of a stride ahead of the hips, including on the
    // way down, when a toe can still be on the edge of the upper tread.
    const ahead = moving && !f.riding ? height(at[0] + f.vel[0] * 0.085, at[2] + f.vel[2] * 0.085) : 0;
    const next = Number.isFinite(ahead) && Math.abs(ahead) > 0.002 ? ahead : 0;
    const dy = (this.lastFloor ?? floor) - floor;
    const descending = moving && !f.riding && (next < -0.005 || dy > 0.005);
    let support = next, weight = 2;
    for (const { b, shift, step, rise, gap, swing, plant, stride, tread } of legs) {
      // The clips are anchored at the ankle. Keep fitting the actual sole
      // even when both feet and the collider have reached the same level.
      const climbing = step > 0 || b.hold.lengthSq() > 0 || (Number.isFinite(b.tread) && tread > b.tread + 0.005);
      const fit = !f.riding || step !== 0;
      b.tread = Number.isFinite(tread) ? tread : floor;
      // Start transferring weight as the leading foot plants. Keep a
      // share on the floor under the hips while straddling the edge.
      if (moving && !f.riding) {
        support += step * plant;
        weight += plant;
      }
      // Roll off the upper tread on the toe while the other leg reaches
      // down. Release with the swing so the foot can clear the edge.
      const rolling = descending && rise === step && legs.some(l => l.step < step - 0.01);
      const travel = MathUtils.clamp(swing - (rolling ? 0.04 : 0), 0, 0.04);
      // Take up a rise before contact, let a high swing pass freely and
      // reach down only as this foot starts bearing weight.
      const approach = rise > 0 ? Math.max(0, rise - 0.4 * swing) : rise * plant;
      const lift = fit ? (rolling ? step + travel - gap : Math.max(approach, rise + travel - gap)) : 0;
      // Ease the correction in world space so the collider rising under
      // the stride doesn't lift a planted ankle a second time.
      const error = b.lift + (Math.abs(dy) <= STEP_DOWN ? dy : 0) - lift;
      const eased = ease(error, b.speed, step < 0 ? 48 : 48 - 15 * plant, dt);
      b.lift = lift + eased.error;
      b.speed = eased.speed;
      if (Math.abs(b.lift - lift) < 0.001 && Math.abs(b.speed) < 0.04) { b.lift = lift; b.speed = 0; }

      // Starting close to a step can leave too little time to lift the
      // foot. Hold it behind the lip until it can clear the remaining
      // height in one frame, then let the stride catch up.
      const below = climbing && !f.riding && Number.isFinite(b.sole)
        && tread - b.sole > 2.4 * dt && b.lift + gap < step - Math.min(0.02, 2 * dt);
      if (below) {
        b.hold.sub(stride).clampLength(0, 0.35);
      } else {
        b.hold.clampLength(0, Math.max(0, b.hold.length() - 2.5 * dt));
        const contact = travel < 0.01 && rise === step && b.lift - (step - gap) < 0.02;
        if (fit && (contact || b.lift < step - gap)) {
          b.lift = step - gap;
          b.speed = 0;
        }
      }
      shift.add(b.hold);
      shift.y = b.lift * (1 - balance) * (f.riding ? 1 : this.blend);
      b.sole = floor + gap + shift.y;
      b.clearance = fit && !below ? gap + shift.y - step : undefined;
    }
    return support / weight;
  }

  // Follow the support height in world space. The collider can clear the
  // riser in two frames, while the body rises over the course of a stride.
  // Leave the clip's own vertical motion and moving platforms intact.
  private follow(f: Flyer, floor: number, target: number, dt: number) {
    if (f.mode !== 'ground' || f.riding) {
      this.lastFloor = undefined;
      this.velocity = 0;
      this.offset += MathUtils.clamp(target - this.offset, -dt * 3, dt * 3);
      return;
    }
    if (this.lastFloor === undefined || Math.abs(this.lastFloor - floor) > STEP_DOWN) {
      this.lastFloor = floor;
      this.velocity = this.offset = 0;
    }
    const error = this.lastFloor - floor + this.offset - target;
    this.lastFloor = floor;
    // On the way down the lead leg must reach the lower tread
    // before the trailing heel lifts off the edge.
    const rate = error > 0 ? 30 : 17;
    const eased = ease(error, this.velocity, rate + Math.hypot(f.vel[0], f.vel[2]), dt);
    this.offset = target + eased.error;
    this.velocity = eased.speed;
    if (Math.abs(this.offset) < 0.0001 && Math.abs(this.velocity) < 0.002) this.velocity = this.offset = 0;
  }

  apply(f: Flyer, dt: number, root: Group, pose: Pose, world: Float32Array, low: number, balance: number) {
    const joint = (name: string) => this.index.get(name)!;
    const position = (name: string) => {
      const p = new Vector3().fromArray(world, joint(name) * 16 + 12);
      p.y -= this.hips;
      return p.multiplyScalar(this.scale).applyQuaternion(root.quaternion).add(root.position);
    };
    const rotation = (name: string) => new Quaternion()
      .setFromRotationMatrix(new Matrix4().fromArray(world, joint(name) * 16)).premultiply(root.quaternion);
    const floor = (f.renderPos ?? f.pos)[1] - f.hip;
    let support = 0;
    // Blend back from poses with their own contact points, such as a
    // landing. Keep the same timing for the hips and the soles.
    this.blend = MathUtils.clamp(this.blend + (f.mode === 'ground' && !f.riding ? dt : -dt) / 0.075, 0, 1);
    if (f.mode === 'ground') support = this.trace(f, dt, low, balance, position, rotation);
    else {
      // Release the last correction through takeoff without sampling a
      // new surface while airborne.
      for (const side of sides) {
        const b = this.boots[side];
        b.pitch *= Math.exp(-24 * dt);
        b.curl *= Math.exp(-24 * dt);
        b.shift.clampLength(0, Math.max(0, b.shift.length() - dt * 4));
        b.clearance = undefined;
      }
    }
    // Share the difference between the clip's ankle height and the
    // skinned heel between the pelvis and a little flex at the knees.
    const stance = (-heelOffset.y - SOLE) * 0.75 * this.blend * (1 - low) * (1 - balance);
    const adjusted = ({ shift, pitch, curl }: ReturnType<typeof boot>) =>
      shift.lengthSq() >= 1e-10 || Math.abs(pitch) + Math.abs(curl) > 0.0001;
    const active = sides.some(side => adjusted(this.boots[side]));
    if (!active && !stance && !this.offset && !this.velocity && (this.lastFloor === undefined || this.lastFloor === floor)) {
      this.lastFloor = floor;
      this.boots.L.bend = this.boots.R.bend = 0;
      return false;
    }
    const targets = sides.map(side => {
      const { shift } = this.boots[side], ankle = position('foot' + side);
      const hip = position('upperLeg' + side), knee = position('lowerLeg' + side);
      const upper = hip.distanceTo(knee), lower = ankle.distanceTo(knee);
      hip.y += stance;
      ankle.add(shift);
      const reach = Math.sqrt(Math.max(0, (upper + lower) ** 2 - (hip.x - ankle.x) ** 2 - (hip.z - ankle.z) ** 2));
      support = Math.min(support, ankle.y + reach - hip.y);
      return { side, hip, ankle, upper, lower };
    });
    this.follow(f, floor, active && f.mode === 'ground' ? support : 0, dt);
    const pelvis = rotation('hips');
    for (const { side, hip, ankle, upper, lower } of targets) {
      const b = this.boots[side];
      if (!stance && !this.offset && !adjusted(b)) { b.bend = 0; continue; }
      const axis = hinge.clone().applyQuaternion(rotation('upperLeg' + side));
      hip.y += this.offset;
      // Keep the knee slightly soft at full reach. A few millimetres
      // at a locked knee can otherwise snap it into a bend in one frame.
      const length = hip.distanceTo(ankle);
      const bend = Math.acos(MathUtils.clamp((length ** 2 - upper ** 2 - lower ** 2) / (2 * upper * lower), -1, 1));
      b.bend = Math.max(0.18, bend, b.bend - 16 * dt);
      const reach = Math.sqrt(upper ** 2 + lower ** 2 + 2 * upper * lower * Math.cos(b.bend));
      if (length > reach) {
        const short = 1 - reach / length;
        if (b.clearance !== undefined) b.clearance += (hip.y - ankle.y) * short;
        ankle.lerp(hip, short);
      }
      const { thigh, shin } = legPose(hip, ankle, Math.atan2(-axis.z, axis.x), upper, lower);
      const set = (name: string, q: Quaternion, parent: Quaternion) =>
        parent.clone().invert().multiply(q).toArray(pose.r, 4 * joint(name + side));
      set('upperLeg', thigh, pelvis); set('lowerLeg', shin, thigh);
      const shoe = rotation('foot' + side).multiply(pitch(b.pitch));
      set('foot', shoe, shin);
      set('toe', rotation('toe' + side).multiply(pitch(b.curl)), shoe);
    }
    root.position.y += stance + this.offset;
    return true;
  }
}
