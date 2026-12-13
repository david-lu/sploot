import { CubicInterpolant, Euler, MathUtils, Matrix4, Quaternion, Vector3, ZeroSlopeEnding } from 'three';
import type { Clip, Joint, Track } from '../../monet/src/rig';
import type { Flyer } from './flight';

// Positions in cm from the spot where she stands, +x left and +z forward. Turns in degrees.
// Key the supports in floor space so a planted foot stays put as her weight travels over it.
type XYZ = [number, number, number];
type Foot = [x: number, y: number, z: number, pitch: number, yaw: number, roll: number];
type Hand = [x: number, y: number, z: number, elbowX: number, elbowY: number, elbowZ: number];
type Targets = [hips: XYZ, pelvis: XYZ, chest: XYZ, head: XYZ, footL: Foot, footR: Foot, handL: Hand, handR: Hand];
type Key = [seconds: number, ...Targets];

const finish: Key = [2.55, [0, 88, 0], [2, 0, 0], [5, -4, 0], [0, 2, 0],
  [11, 7, -3, -12, 4, 0], [-11, 7, -2, -12, -5, 0], [23, 81, 8, 1, 0, -3], [-24, 81, 0, -1, 0, -3]];

// Head to the left. Push from elbow to palm, draw the upper knee across, then
// bring the trailing leg under her as she presses off the right foot.
const side: Key[] = [
  [0, [0, 17, 0], [0, 0, -90], [6, 0, -94], [9, 5, -84],
    [-80, 8, 5, 9, 0, -90], [-65, 23, 33, 5, -8, -78], [37, 4, 42, 1, 0.1, -1], [12, 23, 36, -2, 1, -2]],
  [0.42, [0, 17, 0], [5, 0, -84], [18, 16, -66], [19, 2, -39],
    [-73, 8, -4, 25, 0, -85], [-48, 16, 42, -2, -18, -53], [37, 4, 42, 2, -0.7, -2], [9, 5, 38, -2, 1, -1]],
  [0.86, [1, 19, -5], [12, -9, -55], [28, 12, -40], [18, 0, -21],
    [-42, 8, -3, 40, 0, -88], [-32, 8, 23, -9, -32, -12], [33, 4, 26, 2, 0, -3], [9, 5, 38, -2, 1, -1]],
  [1.24, [5, 38, -9], [39, -12, -22], [81, 9, -32], [26, 2, -12],
    [3, 13, -14, 40, 24, -4], [-15, 7, 5, -12, -23, 0], [33, 4, 26, 2, 0, -3], [-15, 28, 53, -2, 0, -2]],
  [1.58, [1, 45, -8], [41, -5, -8], [69, 6, -14], [24, -6, -6],
    [16, 13, -27, 47, 18, 0], [-15, 7, 5, -12, -23, 0], [40, 18, 29, 2, 0, -3], [-32, 47, 48, -2, -1, -3]],
  [1.9, [-4, 59, -5], [25, 1, 2], [44, 3, 4], [12, -4, 2],
    [19, 17, -16, 15, 13, 0], [-15, 7, 5, -12, -23, 0], [38, 39, 34, 2, 0, -3], [-43, 61, 27, -3, 0, -3]],
  [2.23, [-2, 83, 1], [10, 3, 4], [19, -7, 1], [2, -3, -2],
    [11, 7, -3, -12, 6, 0], [-15, 7, 5, -12, -22, 0], [32, 72, 22, 1, 0, -3], [-37, 76, 5, -1, 0, -3]],
  finish,
];

// Brace behind, pull both heels in and throw the arms forward for balance.
const seated: Key[] = [
  [0, [0, 13, 0], [-44, 3, 0], [-17, -6, -4], [19, -8, 1],
    [23, 7, 74, -66, 18, 0], [-19, 7, 63, -52, -16, 0], [24, 5, -35, 1, 0, -2], [-29, 5, -31, -1, 0, -2]],
  [0.44, [0, 14, -6], [-36, 5, 1], [-3, 2, -2], [29, 8, 2],
    [22, 7, 53, -39, 20, 0], [-21, 7, 28, -12, -25, 0], [24, 5, -35, 1, 0, -2], [-29, 5, -31, -1, 0, -2]],
  [0.9, [0, 18, -18], [-22, 2, 0], [13, 3, -2], [36, 2, 0],
    [14, 7, 3, -12, 23, 0], [-14, 7, -2, -12, -20, 0], [24, 5, -35, 1, 0, -2], [-29, 5, -31, -1, 0, -2]],
  [1.28, [0, 29, -18], [14, 0, 0], [57, 4, -2], [35, 4, 1],
    [14, 7, 3, -12, 23, 0], [-14, 7, -2, -12, -20, 0], [43, 26, 14, 1, 0, -2], [-41, 29, 17, -1, 0, -2]],
  [1.61, [0, 44, -10], [32, -1, 1], [61, -3, 2], [19, -3, 0],
    [14, 7, 3, -12, 23, 0], [-14, 7, -2, -12, -20, 0], [32, 64, 64, 1, -2, -1], [-35, 67, 61, -1, -2, -1]],
  [2.02, [0, 76, -1], [17, 0, 0], [31, -5, 0], [7, 3, 0],
    [14, 7, 3, -12, 23, 0], [-14, 7, -2, -12, -20, 0], [36, 74, 45, 1, 0, -2], [-40, 79, 39, -1, 0, -2]],
  [2.31, [0, 87, 1], [5, 0, -1], [7, -3, 0], [-5, 5, 2],
    [14, 7, 3, -12, 16, 0], [-14, 7, -2, -12, -14, 0], [29, 80, 11, 1, 0, -2], [-32, 82, 5, -1, 0, -2]],
  finish,
];

// Folded forward. Rock back on the knees, step the left foot past the hand,
// and drive up through that foot with a counter-swing of the right arm.
const folded: Key[] = [
  [0, [0, 38, 0], [101, 0, 0], [118, 0, 1], [93, 11, 3],
    [15, 10, -30, 95, 9, 0], [-15, 10, -30, 95, -9, 0], [23, 4, 45, 2, 1, -1], [-24, 4, 45, -2, 1, -1]],
  [0.43, [0, 39, -3], [80, 0, 0], [89, 0, 0], [49, -6, 0],
    [15, 10, -30, 95, 9, 0], [-15, 10, -30, 95, -9, 0], [23, 4, 45, 2, 1, -1], [-24, 4, 45, -2, 1, -1]],
  [0.86, [-2, 35, -15], [34, 4, 3], [57, 4, 5], [32, 9, -2],
    [17, 12, -29, 69, 17, 1], [-15, 10, -28, 87, -9, 0], [31, 27, 38, 2, 0, -2], [-24, 4, 45, -2, 1, -1]],
  [1.16, [-5, 42, -12], [25, 1, 6], [41, 14, 9], [26, 12, 0],
    [35, 19, 6, 15, 27, 0], [-15, 12, -34, 72, -8, 0], [42, 55, 23, 2, 0, -2], [-29, 31, 47, -2, 0, -2]],
  [1.46, [-2, 46, -9], [16, -6, 2], [28, 7, 3], [10, 3, 0],
    [14, 7, 6, -12, 11, 0], [-15, 13, -38, 51, -8, 0], [29, 56, 30, 2, 0, -2], [-35, 57, 47, -2, 0, -2]],
  [1.78, [4, 53, 2], [26, -2, -4], [48, 7, -8], [18, -2, -3],
    [14, 7, 6, -12, 11, 0], [-15, 13, -38, 51, -8, 0], [39, 53, 11, 1, 0, -2], [-28, 72, 54, -1, 0, -2]],
  [2.15, [4, 78, 6], [16, 5, -4], [27, -4, -4], [2, -5, 0],
    [14, 7, 6, -12, 11, 0], [-14, 18, -20, 16, -5, 0], [34, 71, -8, 1, 0, -2], [-29, 83, 38, -1, 0, -2]],
  finish,
];

// Already on her knees. Sit back briefly, then lead with the same step.
const kneeling: Key[] = [
  [0, [0, 48, 0], [8, 0, 0], [21, -6, 0], [42, -7, 3],
    [14, 10, -32, 94, 7, 0], [-14, 10, -32, 94, -7, 0], [21, 36, 9, 1, 0, -2], [-22, 37, 12, -1, 0, -2]],
  [0.48, [0, 37, -16], [14, -3, 1], [27, -5, 4], [33, 2, -4],
    [14, 10, -27, 94, 7, 0], [-14, 10, -27, 94, -7, 0], [21, 26, 17, 1, 0, -2], [-23, 27, 19, -1, 0, -2]],
  [0.84, [-4, 40, -14], [25, -1, 5], [47, 3, 8], [21, 12, 0],
    [24, 14, -34, 67, 20, 4], [-16, 10, -29, 92, -9, 0], [34, 34, 31, 2, 0, -2], [-29, 23, 34, -2, 0, -2]],
  ...folded.slice(3),
];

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

/** Bake once, on Nessa's own skeleton. Each limb aims at its support point
 * after the torso moves, so the bends follow her actual bone lengths. */
export function getUpClips(joints: Joint[], scale: number, palm: (side: string) => Quaternion): Clip[] {
  const index = new Map(joints.map((j, i) => [j.name, i]));
  const cm = scale * 100, hipHeight = joints[index.get('hips')!].t[1];
  const offset = (name: string) => at(joints[index.get(name)!].t).multiplyScalar(cm);
  const palms = { L: palm('L'), R: palm('R') };
  const bake = (name: Flyer['getUpClip'], keys: Key[], mirror = false): Clip => {
    const duration = keys.at(-1)![0], frames = Math.round(duration * 30);
    const times = Float32Array.from({ length: frames + 1 }, (_, i) => duration * i / frames);
    const tracks = new Map<string, Track>();
    // Keep a planted target fixed even as the neighbouring keys move.
    const keyTimes = Float32Array.from(keys, k => k[0]);
    const curves = keys[0].slice(1).map((_, i) => {
      const points = keys.map(k => k[i + 1] as number[]);
      const spline = new CubicInterpolant(keyTimes, new Float32Array(points.flat()), points[0].length);
      spline.settings = { endingStart: ZeroSlopeEnding, endingEnd: ZeroSlopeEnding };
      return (t: number, segment: number) => Array.from(spline.evaluate(t), (v, c) => {
        const a = points[segment][c], b = points[segment + 1][c];
        return MathUtils.clamp(v, Math.min(a, b), Math.max(a, b));
      });
    });
    for (let i = 0, segment = 0; i < times.length; i++) {
      const t = times[i];
      while (segment < keys.length - 2 && t > keys[segment + 1][0]) segment++;
      const [xyz, pelvis, chest, head, footL, footR, handL, handR] = curves.map(sample => sample(t, segment)) as Targets;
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
      // Character grounds the lowest joint, so only the horizontal shift goes into the clip.
      write('hips', 'translation', [(mirror ? -hips.x : hips.x) / cm, hipHeight, hips.z / cm]);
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

        const shoulder = trunk.clone().add(offset('shoulder' + s).add(offset('upperArm' + s)).applyQuaternion(c));
        const wrist = at(hand), upper = offset('lowerArm' + s), lower = offset('hand' + s);
        const elbow = reach(shoulder, wrist, at(hand.slice(3)), upper.length(), lower.length());
        const aim = (rest: Vector3, dir: Vector3, parent: Quaternion) =>
          new Quaternion().setFromUnitVectors(rest.normalize().applyQuaternion(parent), dir.normalize()).multiply(parent);
        const arm = aim(upper, elbow.clone().sub(shoulder), c), fore = aim(lower, wrist.sub(elbow), arm);
        turn('upperArm' + s, arm, c); turn('lowerArm' + s, fore, arm);
        turn('hand' + s, fore.clone().slerp(palms[s], 1 - MathUtils.smoothstep(hand[1], 5, 25)), fore);
      }
    }
    return { name, duration, tracks: [...tracks.values()] };
  };
  return [bake('standUpLeft', side), bake('standUpRight', side, true),
    bake('standUpSeated', seated), bake('standUpFolded', folded), bake('standUpKneeling', kneeling)];
}
