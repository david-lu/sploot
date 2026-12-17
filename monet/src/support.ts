import { CubicInterpolant, Euler, MathUtils, Matrix4, Quaternion, Vector3, WrapAroundEnding, ZeroSlopeEnding } from 'three';
import type { Clip, Joint, Quat, Track } from './rig';

// Positions in cm from the support surface, +x left and +z forward. Turns in degrees.
// Key the supports in floor space so a planted foot stays put as her weight travels over it.
type XYZ = [number, number, number];
type Ankle = [x: number, y: number, z: number, pitch: number, yaw: number, roll: number];
type Foot = Ankle | [...Ankle, toePitch: number];
type Hand = [x: number, y: number, z: number, elbowX: number, elbowY: number, elbowZ: number];
type Targets = [hips: XYZ, pelvis: XYZ, chest: XYZ, head: XYZ, footL: Foot, footR: Foot, handL: Hand, handR: Hand];
export type SupportKey = [phase: number, ...Targets];
type Side = 'L' | 'R';
type SupportOptions = {
  mirror?: boolean; inPlace?: boolean; loop?: boolean;
  release?: (phase: number, side: Side) => number;
  /** Rotate the clavicle toward the reach in chest space before solving the elbow. */
  poseShoulder?: (phase: number, side: Side, reach: Vector3) => Quaternion;
  /** Ease out of a reach before the elbow locks. Zero for a planted palm. */
  softReach?: (phase: number, side: Side) => number;
  /** Aim the palm in support space and key the knuckles in their local frames. */
  poseHand?: (phase: number, side: Side, direction: Vector3, finger: (name: string, q: Quat) => void) => Quaternion;
};

const angle = ([x, y, z]: XYZ) => new Quaternion().setFromEuler(
  new Euler(MathUtils.degToRad(x), MathUtils.degToRad(y), MathUtils.degToRad(z), 'ZYX'));
const at = (v: number[]) => new Vector3().fromArray(v);

/** Two-bone reach. The pole selects which way the knee or elbow bends. */
function reach(start: Vector3, end: Vector3, pole: Vector3, a: number, b: number) {
  const dir = end.clone().sub(start);
  const d = MathUtils.clamp(dir.length(), Math.abs(a - b) + 0.01, a + b - 0.01);
  dir.normalize();
  const along = (a * a - b * b + d * d) / (2 * d);
  return start.clone().addScaledVector(dir, along).addScaledVector(
    pole.projectOnPlane(dir).normalize(), Math.sqrt(Math.max(0, a * a - along * along)));
}

/** Aim the two arm bones in the same frame as the shoulder and hand targets. */
export function supportArm(shoulder: Vector3, wrist: Vector3, pole: Vector3, upper: Vector3, lower: Vector3, chest: Quaternion) {
  const elbow = reach(shoulder, wrist, pole, upper.length(), lower.length());
  const aim = (rest: Vector3, dir: Vector3, parent: Quaternion) =>
    new Quaternion().setFromUnitVectors(rest.clone().normalize().applyQuaternion(parent), dir.normalize()).multiply(parent);
  const arm = aim(upper, elbow.clone().sub(shoulder), chest);
  const fore = aim(lower, wrist.clone().sub(elbow), arm);
  return { arm, fore };
}

// Don't let a moving neighbour pull a planted target off the surface.
// The simulation samples the very same curve when the hips drive travel.
export function supportCurve(keys: SupportKey[], channel: number, loop = false) {
  const times = Float32Array.from(keys, k => k[0]);
  const points = keys.map(k => k[channel] as number[]);
  const spline = new CubicInterpolant(times, new Float32Array(points.flat()), points[0].length);
  const ending = loop ? WrapAroundEnding : ZeroSlopeEnding;
  spline.settings = { endingStart: ending, endingEnd: ending };
  return (phase: number) => {
    let i = 0;
    while (i < keys.length - 2 && phase > times[i + 1]) i++;
    return Array.from(spline.evaluate(phase), (v, c) => {
      const a = points[i][c], b = points[i + 1][c];
      return MathUtils.clamp(v, Math.min(a, b), Math.max(a, b));
    });
  };
}

/** Bake once, on Fey's own skeleton. Each limb aims at its support point
 * after the torso moves, so the bends follow her actual bone lengths. */
export function supportBaker(joints: Joint[], scale: number, palm: (side: string) => Quaternion = () => new Quaternion()) {
  const index = new Map(joints.map((j, i) => [j.name, i]));
  const cm = scale * 100, hipHeight = joints[index.get('hips')!].t[1];
  const offset = (name: string) => at(joints[index.get(name)!].t).multiplyScalar(cm);
  const palms = { L: palm('L'), R: palm('R') };
  return (name: string, keys: SupportKey[], duration: number, {
    mirror = false, inPlace = false, loop = false, release, poseShoulder, softReach, poseHand,
  }: SupportOptions = {}): Clip => {
    const frames = Math.ceil(duration * 60);
    const times = Float32Array.from({ length: frames + 1 }, (_, i) => duration * i / frames);
    const tracks = new Map<string, Track>();
    const curves = keys[0].slice(1).map((_, i) => supportCurve(keys, i + 1, loop));
    for (let i = 0; i < times.length; i++) {
      const phase = times[i] / duration;
      const [xyz, pelvis, chest, head, footL, footR, handL, handR] = curves.map(sample => sample(phase)) as Targets;
      const write = (bone: string, path: Track['path'], value: number[]) => {
        const id = bone + path;
        let track = tracks.get(id);
        if (!track) {
          track = { joint: index.get(bone)!, path, times, values: new Float32Array(times.length * value.length), interp: 'LINEAR' };
          tracks.set(id, track);
        }
        track.values.set(value, i * value.length);
      };
      const turn = (bone: string, q: Quaternion, parent?: Quaternion) => {
        const local = parent ? parent.clone().invert().multiply(q) : q.clone();
        if (mirror) {
          bone = bone.replace(/[LR]$/, s => s === 'L' ? 'R' : 'L');
          local.y *= -1; local.z *= -1;
        }
        write(bone, 'rotation', local.toArray());
      };
      const hips = at(xyz), p = angle(pelvis), c = angle(chest), h = angle(head);
      const spine = p.clone().slerp(c, 0.5), neck = c.clone().slerp(h, 0.5);
      // Get-ups are grounded by the lowest joint. On a climb, Flyer already carries the whole hip path.
      if (!inPlace) write('hips', 'translation', [(mirror ? -hips.x : hips.x) / cm, hipHeight, hips.z / cm]);
      turn('hips', p); turn('spine', spine, p); turn('chest', c, spine);
      turn('neck', neck, c); turn('head', h, neck);
      const trunk = hips.clone().add(offset('spine').applyQuaternion(p)).add(offset('chest').applyQuaternion(spine));

      for (const s of ['L', 'R'] as const) {
        const foot = s === 'L' ? footL : footR, hand = s === 'L' ? handL : handR;
        const hip = hips.clone().add(offset('upperLeg' + s).applyQuaternion(p)), ankle = at(foot);
        const shoe = angle([foot[3], foot[4], foot[5]]);
        const hinge = new Vector3(1, 0, 0).applyQuaternion(shoe);
        const knee = reach(hip, ankle, hinge.clone().cross(hip.clone().sub(ankle)), offset('lowerLeg' + s).length(), offset('foot' + s).length());
        const leg = (y: Vector3) => {
          const z = hinge.clone().cross(y.normalize()).normalize();
          return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(y.clone().cross(z), y, z));
        };
        const thigh = leg(hip.sub(knee)), shin = leg(knee.sub(ankle));
        turn('upperLeg' + s, thigh, p); turn('lowerLeg' + s, shin, thigh); turn('foot' + s, shoe, shin);
        if (foot[6] !== undefined) turn('toe' + s, angle([foot[6], 0, 0]));

        const wrist = at(hand), upper = offset('lowerArm' + s), lower = offset('hand' + s);
        const clavicle = offset('upperArm' + s);
        const shoulder = trunk.clone().add(offset('shoulder' + s).applyQuaternion(c));
        let parent = c;
        if (poseShoulder) {
          const reach = wrist.clone().sub(shoulder).applyQuaternion(c.clone().invert()).sub(clavicle);
          parent = c.clone().multiply(poseShoulder(phase, s, reach));
          turn('shoulder' + s, parent, c);
        }
        shoulder.add(clavicle.applyQuaternion(parent));
        const free = softReach?.(phase, s);
        if (free) {
          // Compress the last part of the reach in proportion to her
          // own arm length. Keep the direction and a continuous velocity.
          const length = upper.length() + lower.length();
          const distance = wrist.distanceTo(shoulder) / length;
          if (distance > 0.82) {
            const soft = 0.82 + 0.14 * Math.tanh((distance - 0.82) / 0.14);
            const target = MathUtils.lerp(Math.min(distance, 1), soft, free);
            wrist.lerp(shoulder, 1 - target / distance);
          }
        }
        const { arm, fore } = supportArm(shoulder, wrist, at(hand.slice(3)), upper, lower, c);
        let palm: Quaternion;
        if (poseHand) {
          const direction = lower.clone().normalize().applyQuaternion(fore);
          palm = poseHand(phase, s, direction, (name, q) => turn(name, new Quaternion(...q)));
          // Roll the forearm with the palm, keeping the elbow and wrist on their marks.
          fore.setFromUnitVectors(lower.normalize().applyQuaternion(palm), direction).multiply(palm);
        } else {
          const free = release ? release(phase, s) : MathUtils.smoothstep(hand[1], 5, 25);
          palm = fore.clone().slerp(palms[s], 1 - free);
        }
        turn('upperArm' + s, arm, parent); turn('lowerArm' + s, fore, arm);
        turn('hand' + s, palm, fore);
      }
    }
    return { name, duration, tracks: [...tracks.values()] };
  };
}
