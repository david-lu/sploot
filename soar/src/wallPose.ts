import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import type { Hands } from '../../monet/src/hands';
import type { Joint, Pose, Quat } from '../../monet/src/rig';
import { legPose } from './footPlacement';
import { reachHand } from './support';
import { onWall, WALL_CATCH, WALL_LEAP, type WallClimb } from './wallClimb';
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
  const { face, leap, corner, age, flightCatch } = wall;
  const local = (point: Vec3) => new Vector3(...point).sub(new Vector3(...pos)).applyQuaternion(turn(face.tilt, face.yaw).invert());
  const t = corner?.progress ?? 0, turnSide = corner?.side ?? 0;
  const weight = Math.sin(Math.PI * t);
  const twist = (corner?.angle ?? 0) * weight * Math.cos(Math.PI * t);
  const look = turnSide * Math.sin(Math.PI * MathUtils.smoothstep(t, 0, 0.62));
  const breath = Math.sin(2.3 * wall.age);
  const clock = leap?.time ?? 0, lead = leap?.lead ?? 0;
  const gather = pulse(clock, 0, WALL_LEAP.push, WALL_LEAP.launch);
  const extend = pulse(clock, WALL_LEAP.push, 0.285, 0.53);
  const jumping = !wall.uphill && !flightCatch;
  const arriving = jumping ? 1 - smooth(age, 0, 0.2) : 0;
  const catchWeight = pulse(clock, WALL_LEAP.catch, 0.54, WALL_LEAP.end) + (jumping ? pulse(age, 0, 0.07, 0.22) : 0);
  const takeoff = smooth(clock, 0, WALL_LEAP.launch);
  const land = smooth(clock, WALL_LEAP.catch, WALL_LEAP.end);
  // Fade the catch into a push or turn. Let the hands and feet start
  // climbing immediately but wait for the hips to finish taking the load.
  const flight = flightCatch ? (1 - smooth(clock, 0, WALL_LEAP.push)) * (1 - smooth(t, 0, 0.24)) : 0;
  const slip = flight * (flightCatch?.strength ?? 0);
  const high = flightCatch?.lead ?? -1;
  const plunge = flight * (flightCatch?.plunge ?? 0);
  const diagonal = flight * (flightCatch?.hook ?? 0);
  // A near vertical catch carries the turn through the legs instead of
  // leaving the outside hand behind as on a low pass.
  const hook = diagonal * (1 - 0.72 * plunge);
  const rise = flight * (flightCatch?.rise ?? 0);
  const dive = flight * (flightCatch?.dive ?? 0);
  const hang = pulse(age, 0, 0.17, 0.43) * slip;
  const load = wall.load * (1 - takeoff) - lead * land;
  const drive = wall.drive * (1 - takeoff) * (1 - flight * (1 - smooth(age, 0.16, 0.27)));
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
  const pelvis = turn(0.25 + 0.22 * gather - 0.28 * extend + 0.13 * catchWeight,
    -0.32 * load - 0.25 * twist + 0.24 * lead * extend, 0.12 * load - 0.18 * across);
  const chest = turn(0.37 + 0.02 * breath - 0.26 * reach + 0.27 * gather + 0.12 * catchWeight,
    0.26 * load - 0.16 * swing + 0.48 * twist - 0.33 * lead * extend,
    -0.11 * load + 0.09 * swing - 0.38 * across + 0.21 * lead * reach);
  const head = turn(-0.20 + 0.025 * breath - 0.32 * reach - 0.14 * gather,
    0.21 * swing + 0.57 * across + 0.55 * look + 0.27 * twist, -0.04 * load);

  // The torso continues along the incoming path after the first contact.
  // The high wrist stays fixed while the hips pendulum underneath it.
  if (flight) {
    const brace = flight * (1 - smooth(age, -0.04, 0.1));
    const absorb = flight * pulse(age, -0.02, 0.085, 0.3);
    const recover = slip * pulse(age, 0.31, 0.43, WALL_CATCH.end);
    // Count a downward first step towards the drop under the fixed hand.
    const anchor = wall.hands[high > 0 ? 0 : 1];
    const descent = smooth(anchor.up - anchor.rest, 0, 0.12);
    hips.x += high * (0.065 * brace + 0.058 * hang);
    hips.y += 0.04 * brace - 0.047 * absorb - 0.113 * hang * (1 - descent) + 0.017 * recover;
    hips.z -= 0.035 * brace + 0.04 * hang;
    // A glancing catch hooks one shoulder in. The belt swings past the
    // supporting hand, then the free arm brakes the turn on the way back.
    const wind = high * hook * (1 - smooth(age, -0.04, 0.17));
    const swingBy = high * hook * pulse(age, -0.045, 0.165, 0.49);
    const check = high * hook * pulse(age, 0.17, 0.33, WALL_CATCH.end);
    hips.x += -0.145 * wind + 0.196 * swingBy - 0.035 * check;
    hips.z -= 0.018 * Math.abs(wind);
    // Drive off a raised knee on the way up. On the way down, catch
    // overhead and hang at full stretch before gathering the knees.
    const lift = rise * pulse(age, -0.055, 0.123, 0.32);
    const sink = dive * pulse(age, -0.01, 0.145, 0.44);
    hips.y += -0.094 * rise * brace + 0.249 * lift - 0.026 * rise * recover
      + 0.127 * dive * brace - sink * (0.092 - 0.059 * slip) * (1 - descent);
    hips.z += 0.036 * sink - rise * 0.012 * brace - 0.047 * lift;
    pelvis.multiply(turn(-0.22 * brace + 0.14 * absorb - 0.31 * lift - 0.16 * sink,
      -high * 0.25 * brace + 0.47 * wind - 0.63 * swingBy + 0.22 * check,
      -0.42 * wind + 0.38 * swingBy - 0.15 * check - high * 0.31 * rise * brace));
    chest.multiply(turn(-0.19 * brace + 0.13 * absorb - 0.12 * hang - 0.34 * lift - 0.15 * sink,
      -0.41 * wind + 0.52 * swingBy - 0.21 * check,
      high * 0.18 * hang - 0.25 * wind + 0.30 * swingBy - 0.19 * check));
    head.multiply(turn(-0.21 * brace + 0.24 * slip * pulse(age, 0.045, 0.21, 0.4) - 0.38 * lift + 0.37 * sink,
      -high * 0.21 * hang + 0.51 * wind - 0.46 * swingBy, -0.24 * wind + 0.21 * check));
    if (plunge) {
      // Fold over the leading shoulder, follow the boots down with the
      // gaze and push away from the wall as the first sole strikes it.
      const fold = plunge * (1 - smooth(age, -0.01, 0.145));
      const stride = smooth(Math.hypot(anchor.left, anchor.up - anchor.rest), 0, 0.12);
      const recoil = plunge * pulse(age, 0.18, 0.315, 0.56) * (1 - stride);
      hips.z -= 0.106 * fold + 0.076 * recoil;
      hips.y += 0.032 * fold - 0.026 * recoil;
      pelvis.multiply(turn(0.64 * fold + 0.2 * recoil, -high * 0.36 * fold, high * 0.27 * recoil));
      chest.multiply(turn(0.32 * fold + 0.12 * recoil, high * 0.23 * fold, -high * 0.19 * recoil));
      head.multiply(turn(-0.34 * fold + 0.20 * recoil, high * 0.24 * recoil));
    }
  }
  const root = index.get('hips')!;
  out.t.set([hips.x / scale, joints[root].t[1] + hips.y / scale, hips.z / scale], root * 3);
  const spine = pelvis.clone().slerp(chest, 0.5), neck = chest.clone().slerp(head, 0.5);
  set('hips', pelvis);
  set('spine', spine, pelvis); set('chest', chest, spine);
  set('neck', neck, chest); set('head', head, neck);
  const trunk = hips.clone().add(offset('spine').applyQuaternion(pelvis)).add(offset('chest').applyQuaternion(spine));
  for (const side of ['L', 'R'] as const) {
    const s = side === 'L' ? 1 : -1;
    const i = side === 'L' ? 0 : 1;
    const hand = wall.hands[i], boot = wall.feet[i];
    // Lift the supporting shoulder with the load to keep the arm in reach.
    const leading = s === high;
    const snatch = leading ? 0 : plunge * (1 - smooth(age, 0.022, 0.16));
    const stretch = leading ? Math.max(hook, rise, plunge) * (1 - smooth(age, 0, 0.14)) : snatch;
    const hoist = leading ? Math.max(stretch, hang, dive * pulse(age, -0.02, 0.15, 0.38)) : snatch;
    const collar = hoist ? chest.clone().multiply(turn(0, -s * 0.56 * stretch, s * 0.72 * hoist)) : chest;
    if (collar !== chest) set('shoulder' + side, collar, chest);
    const shoulder = offset('shoulder' + side).applyQuaternion(chest).add(offset('upperArm' + side).applyQuaternion(collar)).add(trunk);
    const place = (x: number, y: number, gap: number) =>
      new Vector3(x, y, (leap?.from.distance ?? wall.holdDepth(world, pos, x, y)) - gap);
    // Only the lower hand skids. Lift it clear on the way back up,
    // yielding to the first stride if the player is already climbing.
    const trailing = leading ? 0 : slip;
    const handTime = age - 0.185 * hook;
    const skid = trailing * (0.15 * (1 - smooth(handTime, 0.04, 0.18)) - 0.105 * pulse(handTime, 0.06, 0.18, 0.34));
    const regrip = trailing * pulse(handTime, 0.17, 0.245, 0.34) * (1 - hand.lift);
    const free = flight * (1 - smooth(age, -0.1, leading ? 0 : 0.04));
    const wrist = place(s * (0.175 + 0.045 * hand.lift + 0.12 * free + 0.05 * regrip) + hand.left,
      0.494 + hand.up + 0.15 * arriving + skid, WRIST_GAP + 0.09 * hand.lift + 0.11 * free + 0.055 * regrip);
    const sweep = leading ? 0 : hook * (1 - plunge) * (1 - smooth(age, 0.045, 0.23));
    if (flight && !leading) {
      // Catch high with both palms in a dive. A rising catch scoops the
      // low hand up from the waist. A side pass fans it out behind her.
      wrist.y += 0.21 * dive * (1 - slip) * (1 - smooth(age, 0.13, 0.32));
      wrist.lerp(new Vector3(s * 0.39, 0.07, -0.065), rise * (1 - smooth(age, -0.04, 0.16)));
      wrist.lerp(new Vector3(hips.x + s * 0.71, 0.20 + 0.4 * pulse(age, -0.03, 0.15, 0.25), -0.14), sweep);
      // Snatch wide overhead. Draw the slipping fingers inward as they
      // scrape down, then let the normal re-grip or first stride take over.
      wrist.x += s * 0.17 * snatch;
      wrist.y = MathUtils.lerp(wrist.y, 0.68, snatch);
    }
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
    const open = Math.min(1, lift + arriving * 0.4 + free + sweep + 0.85 * trailing * pulse(handTime, 0.04, 0.17, 0.34));
    const along = new Vector3(s * (0.10 + 0.21 * open) + 0.83 * across, 1, 0.09 + 0.27 * open)
      .applyAxisAngle(new Vector3(0, 1, 0), palmYaw).normalize();
    const grip = new Quaternion(...palm(side, along.toArray(), [Math.sin(palmYaw), 0, Math.cos(palmYaw)]));
    // Keep the elbows out as the arms fold, even on an oblique catch.
    const elbow = 0.65 + 1.15 * flight * (1 - smooth(age, 0.38, WALL_CATCH.end));
    const { arm, fore } = reachHand(shoulder, wrist, new Vector3(elbow * s, -1.7, -1),
      offset('lowerArm' + side), offset('hand' + side), collar, grip);
    set('upperArm' + side, arm, collar); set('lowerArm' + side, fore, arm); set('hand' + side, grip, fore);
    hands.fingers(out, side, s, { curl: 0.61 - 0.42 * open, curlStep: 0.033,
      spread: 0.024 + 0.072 * open, plant: 0.82, time: 0, flutter: 0 });

    const hip = offset('upperLeg' + side).applyQuaternion(pelvis).add(hips);
    const ankle = place(s * (0.145 + 0.03 * boot.lift) + boot.left, -0.603 + boot.up, 0.178 + 0.09 * boot.lift);
    ankle.z -= 0.19 * arriving;
    // Swing the opposite knee up first, leaving the other toe trailing.
    const footTime = age - 0.145 * dive - 0.09 * hook + (leading ? -0.064 : 0.15) * rise;
    const trail = flight * (leading ? 1 - smooth(footTime, 0.005, 0.23) : 1 - smooth(footTime, -0.055, 0.145));
    if (trail) {
      const kick = pulse(age, -0.07, 0.17, 0.34);
      const swing = new Vector3(s * 0.18, -0.655, leading ? -0.19 : -0.04);
      swing.y += (leading ? 0.28 : -0.09) * dive * (1 - smooth(age, 0, 0.18));
      swing.z -= dive * (leading ? 0.34 : 0.22);
      swing.x += hook * high * (-0.34 + (leading ? 0.89 : 0.4) * kick);
      swing.y += hook * (leading ? 0.23 * kick : 0.11) + rise * (leading ? 0.13 : 0.24);
      swing.z -= hook * (leading ? 0.11 : 0.26) + 0.2 * rise;
      if (plunge) {
        // The long leg swings under the high hand. Fold the opposite
        // knee to clear the turn, then extend it into the first plant.
        const arc = (leading ? 1.82 : 1.45) * (1 - smooth(footTime, -0.205, 0.11));
        const radius = leading ? 0.69 : 0.59 - 0.24 * pulse(age, -0.07, 0.08, 0.26);
        const across = high * diagonal * (-0.25 + 0.51 * kick);
        const reach = new Vector3(s * (leading ? 0.19 : 0.34) + across,
          hips.y - radius * Math.cos(arc), hips.z - radius * Math.sin(arc));
        swing.lerp(reach, plunge);
      }
      ankle.lerp(swing, trail);
    }
    const footFree = (leap ? jumpTarget(leap, ankle, s, true, local) : 0) + trail * 0.73;
    const liftFoot = boot.lift * (1 - takeoff);
    const bootYaw = plant(ankle, true);
    const bend = MathUtils.smoothstep(ankle.y - hip.y, -0.68, -0.37);
    const heading = s * (0.30 + 0.53 * bend - 0.14 * liftFoot - 0.23 * footFree);
    const { thigh, shin } = legPose(hip, ankle, heading, offset('lowerLeg' + side).length(), offset('foot' + side).length());
    const shoe = turn(-0.25 + 0.45 * liftFoot + 1.22 * footFree, s * (0.48 - 0.35 * footFree) + bootYaw);
    set('upperLeg' + side, thigh, pelvis); set('lowerLeg' + side, shin, thigh); set('foot' + side, shoe, shin);
  }
}
