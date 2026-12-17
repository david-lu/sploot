import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import type { Hands } from '../../monet/src/hands';
import type { Joint, Pose, Quat } from '../../monet/src/rig';
import { legPose } from './footPlacement';
import { reachHand } from './support';
import { onWall, WALL_LEAP, type WallClimb } from './wallClimb';
import type { Vec3, World } from './world';

const turn = (x: number, y = 0, z = 0) => new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ'));

// The pads of the curled fingers touch first. Leave the wrist and the
// heel of the hand out from the surface, including on the return face.
const WRIST_GAP = 0.091;
const smooth = MathUtils.smoothstep;
const pulse = (t: number, start: number, peak: number, end: number) =>
  smooth(t, start, peak) * (1 - smooth(t, peak, end));

/** Keep each old contact fixed until release. The reaching arm opens
 * first, the trailing arm follows, then the legs swing back to the wall. */
function jumpTarget(j: NonNullable<WallClimb['leap']>, target: Vector3, side: number, foot: boolean,
    local: (point: Vec3) => Vector3) {
  const t = j.time, lead = side === j.lead;
  const release = WALL_LEAP.push + (lead ? 0 : 0.035) + (foot ? 0.028 : 0);
  const catchAt = WALL_LEAP.catch + (lead ? 0 : 0.075) + (foot ? 0.11 : 0);
  const leave = smooth(t, release, release + 0.085);
  const land = smooth(t, catchAt - 0.135, catchAt);
  const launch = local(onWall(j.start, j.from, target.x, target.y, target.z));
  const i = side > 0 ? 0 : 1;
  const contact = foot ? j.landing.feet[i] : j.landing.hands[i];
  const catchPoint = local(onWall(j.end, j.to, side * (foot ? 0.145 : 0.175),
    (foot ? -0.603 : 0.494) + contact.up, j.to.distance - (foot ? 0.178 : WRIST_GAP)));
  if (foot) {
    // Point the driving foot behind her, then bring the free knee up.
    const knee = lead ? pulse(t, 0.20, 0.38, 0.55) : smooth(t, 0.36, 0.54);
    target.set(side * (0.125 + 0.065 * knee) - j.left * 0.24,
      -0.83 + 0.41 * knee, -0.115 + 0.17 * knee - (lead ? 0 : 0.08));
  } else {
    const extend = lead ? smooth(t, 0.13, 0.31) : smooth(t, 0.195, 0.37);
    target.set(side * (lead ? 0.19 : 0.29) + j.left * (lead ? 0.44 : 0.19),
      0.21 + extend * (lead ? 0.69 : 0.42) - 0.25 * Math.abs(j.left),
      0.14 + 0.13 * extend);
  }
  target.lerp(launch, 1 - leave).lerp(catchPoint, land);
  return leave * (1 - land);
}

/** Solve the four contacts in Fey's upright frame (+X left, +Z into the
 * wall). Lean towards the next hand while the opposite knee comes up. */
export function wallPose(world: World, wall: WallClimb, pos: Vec3, out: Pose, joints: Joint[], index: Map<string, number>, scale: number,
    hands: Hands, palm: (side: string, along: Vec3, down: Vec3) => Quat) {
  out.rest(joints);
  const offset = (name: string) => new Vector3(...joints[index.get(name)!].t).multiplyScalar(scale);
  const set = (name: string, q: Quaternion, parent?: Quaternion) =>
    (parent ? parent.clone().invert().multiply(q) : q).toArray(out.r, 4 * index.get(name)!);
  const { face, leap, corner } = wall;
  const local = (point: Vec3) => new Vector3(...point).sub(new Vector3(...pos)).applyQuaternion(turn(face.tilt, face.yaw).invert());
  const t = corner?.progress ?? 0, turnSide = corner?.side ?? 0;
  const weight = Math.sin(Math.PI * t);
  const twist = (corner?.angle ?? 0) * weight * Math.cos(Math.PI * t);
  const look = turnSide * Math.sin(Math.PI * MathUtils.smoothstep(t, 0, 0.62));
  const breath = Math.sin(2.3 * wall.age);
  const clock = leap?.time ?? 0, lead = leap?.lead ?? 0;
  const gather = pulse(clock, 0, WALL_LEAP.push, WALL_LEAP.launch);
  const extend = pulse(clock, WALL_LEAP.push, 0.285, 0.53);
  const arriving = wall.uphill ? 0 : 1 - smooth(wall.age, 0, 0.2);
  const catchWeight = pulse(clock, WALL_LEAP.catch, 0.54, WALL_LEAP.end) + (wall.uphill ? 0 : pulse(wall.age, 0, 0.07, 0.22));
  const takeoff = smooth(clock, 0, WALL_LEAP.launch);
  const land = smooth(clock, WALL_LEAP.catch, WALL_LEAP.end);
  const load = wall.load * (1 - takeoff) - lead * land;
  const drive = wall.drive * (1 - takeoff);
  const swing = (wall.hands[0].lift - wall.hands[1].lift) * (1 - takeoff);
  const across = (leap?.left ?? 0) * extend;
  const reach = (leap?.up ?? 0) * extend + 0.45 * arriving;
  // Load the feet, open the hips on takeoff and let the shoulders take
  // the catch before the legs come back under her.
  const hips = new Vector3(0.067 * load + 0.08 * across - 0.065 * lead * gather,
    0.041 * drive - 0.125 * gather + 0.044 * extend - 0.083 * catchWeight,
    0.033 + 0.012 * drive - 0.05 * gather - 0.045 * catchWeight);
  hips.x += 0.075 * turnSide * weight * Math.cos(Math.PI * t);
  hips.y -= 0.065 * weight;
  hips.z -= 0.04 * weight;
  const root = index.get('hips')!;
  out.t.set([hips.x / scale, joints[root].t[1] + hips.y / scale, hips.z / scale], root * 3);
  const pelvis = turn(0.25 + 0.22 * gather - 0.28 * extend + 0.13 * catchWeight,
    -0.32 * load - 0.25 * twist + 0.24 * lead * extend, 0.12 * load - 0.18 * across);
  const chest = turn(0.37 + 0.02 * breath - 0.26 * reach + 0.27 * gather + 0.12 * catchWeight,
    0.26 * load - 0.16 * swing + 0.48 * twist - 0.33 * lead * extend,
    -0.11 * load + 0.09 * swing - 0.38 * across + 0.21 * lead * reach);
  const head = turn(-0.20 + 0.025 * breath - 0.32 * reach - 0.14 * gather,
    0.21 * swing + 0.57 * across + 0.55 * look + 0.27 * twist, -0.04 * load);
  const spine = pelvis.clone().slerp(chest, 0.5), neck = chest.clone().slerp(head, 0.5);
  set('hips', pelvis);
  set('spine', spine, pelvis); set('chest', chest, spine);
  set('neck', neck, chest); set('head', head, neck);
  const trunk = hips.clone().add(offset('spine').applyQuaternion(pelvis)).add(offset('chest').applyQuaternion(spine));
  for (const side of ['L', 'R'] as const) {
    const s = side === 'L' ? 1 : -1;
    const i = side === 'L' ? 0 : 1;
    const hand = wall.hands[i], boot = wall.feet[i];
    const shoulder = offset('shoulder' + side).add(offset('upperArm' + side)).applyQuaternion(chest).add(trunk);
    const place = (x: number, y: number, gap: number) =>
      new Vector3(x, y, (leap?.from.distance ?? wall.holdDepth(world, pos, x, y)) - gap);
    const wrist = place(s * (0.175 + 0.045 * hand.lift) + hand.left, 0.494 + hand.up + 0.15 * arriving,
      WRIST_GAP + 0.09 * hand.lift);
    const handFree = leap ? jumpTarget(leap, wrist, s, false, local) : 0;
    const lift = hand.lift * (1 - takeoff) + handFree;
    // Pin the leading pair on the incoming face and the trailing pair
    // on the outgoing face as the hips swing between them. Boots follow
    // the wrists. Blend in world space so the turn can't drag the holds.
    const plant = (target: Vector3, foot: boolean) => {
      if (!corner) return 0;
      const lead = s === corner.side;
      const support = lead ? corner.to : corner.from;
      const phase = t - (foot ? 0.09 : 0) - (lead ? 0 : 0.13);
      const grip = MathUtils.smoothstep(phase, 0, 0.28) * (1 - MathUtils.smoothstep(phase, 0.52, 0.78));
      const inside = corner.side * corner.angle > 0;
      const anchor = onWall(corner.edge, support, s * (inside ? 0.35 : 0.11),
        (foot ? -0.61 : 0.46) + (lead ? 0.085 : -0.09), foot ? -0.17 : -WRIST_GAP);
      target.lerp(local(anchor), grip);
      target.y += 0.085 * Math.sin(Math.PI * grip);
      target.z -= 0.055 * Math.sin(Math.PI * grip);
      const delta = support.yaw - face.yaw;
      return Math.atan2(Math.sin(delta), Math.cos(delta)) * grip;
    };
    const palmYaw = plant(wrist, false);
    const open = Math.min(1, lift + arriving * 0.4);
    const along = new Vector3(s * (0.10 + 0.21 * open) + 0.83 * across, 1, 0.09 + 0.27 * open)
      .applyAxisAngle(new Vector3(0, 1, 0), palmYaw).normalize();
    const grip = new Quaternion(...palm(side, along.toArray(), [Math.sin(palmYaw), 0, Math.cos(palmYaw)]));
    const { arm, fore } = reachHand(shoulder, wrist, new Vector3(0.65 * s, -1.7, -1),
      offset('lowerArm' + side), offset('hand' + side), chest, grip);
    set('upperArm' + side, arm, chest); set('lowerArm' + side, fore, arm); set('hand' + side, grip, fore);
    hands.fingers(out, side, s, { curl: 0.61 - 0.42 * open, curlStep: 0.033,
      spread: 0.024 + 0.072 * open, plant: 0.82, time: 0, flutter: 0 });

    const hip = offset('upperLeg' + side).applyQuaternion(pelvis).add(hips);
    const ankle = place(s * (0.145 + 0.03 * boot.lift) + boot.left, -0.603 + boot.up, 0.178 + 0.09 * boot.lift);
    ankle.z -= 0.19 * arriving;
    const footFree = leap ? jumpTarget(leap, ankle, s, true, local) : 0;
    const liftFoot = boot.lift * (1 - takeoff);
    const bootYaw = plant(ankle, true);
    const bend = MathUtils.smoothstep(ankle.y - hip.y, -0.68, -0.37);
    const heading = s * (0.30 + 0.53 * bend - 0.14 * liftFoot - 0.23 * footFree);
    const { thigh, shin } = legPose(hip, ankle, heading, offset('lowerLeg' + side).length(), offset('foot' + side).length());
    const shoe = turn(-0.25 + 0.45 * liftFoot + 1.22 * footFree, s * (0.48 - 0.35 * footFree) + bootYaw);
    set('upperLeg' + side, thigh, pelvis); set('lowerLeg' + side, shin, thigh); set('foot' + side, shoe, shin);
  }
}
