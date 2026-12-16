import { supportCurve, type SupportKey } from './support';
import type { Vec3 } from './world';

// Seconds after calling the walrus on foot. Keep the fingers at her lips
// through both notes, including the longer tail of a slower take.
export const WHISTLE = { contact: 0.32, release: 1.14, end: 1.52 };

// The path is in the walrus's frame. Limb targets are in Fey's turning
// frame, in cm from her hips. Positive X is her left, positive Z is forward.
type Foot = [number, number, number, number, number, number];
function key(t: number, path: Vec3, pitch: number, twist: number, lean: number,
  left: Foot, right: Foot, palmL: Vec3, palmR: Vec3, pelvis = pitch * 0.23): SupportKey {
  return [t, path, [pelvis, 0, lean * 0.4], [pitch, twist, lean], [pitch * 0.32, twist * 1.4, lean * 0.32],
    left, right, [...palmL, 0.9, -1, -1], [...palmR, -0.9, -1, -1]];
}

// Knees forward, heels tucked back and insteps against the rounded back.
const footL: Foot = [39, -20, -8, 48, 8, 35], footR: Foot = [-39, -20, -8, 48, -8, -35];
const palmL: Vec3 = [12, -5.3, 36], palmR: Vec3 = [-12, -5.3, 36];
function seated(t: number, pitch: number): SupportKey {
  return [t, [0, 0, 0], [5, 0, 0], [pitch, 0, 0], [2, 0, 0], footL, footR,
    [...palmL, 0.9, -1, -1], [...palmR, -0.9, -1, -1]];
}
export const SEATED = [seated(0, 45), seated(0.5, 51), seated(1, 45)];

// Keep the support points fixed as she looks into the bend, lowers
// herself over the shoulders on a climb and sits back on the descent.
export const RIDE_TURN = [0, 1].map(t => key(t, [0, 0, 0], 36, 12, -10, footL, footR, palmL, palmR));
export const RIDE_PITCH = [key(0, [0, 0, 0], 19, 0, 0, footL, footR, palmL, palmR), seated(0.5, 31),
  key(1, [0, 0, 0], 46, 0, 0, footL, footR, palmL, palmR)];

const smooth = (t: number) => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);
type Plant = [hand: 'L' | 'R', from: number, to: number, wrist: Vec3 | ((t: number) => Vec3), fade?: number];

// The shoulder is in metres from the seat. Both the paddle and the
// planted hands rotate about it, even during the dip under Fey's weight.
export const FORE_ROOT: Vec3 = [0.66, -0.93, 0.285];
export const hoistAngle = (t: number) => -1.425 - 0.1 * smooth((t - 0.16) / 0.08)
  + 1.49 * smooth((t - 0.24) / 0.37);
function paddleHold(across: number, reach: number, height: number) {
  return (t: number): Vec3 => {
    const a = hoistAngle(t), c = Math.cos(a), s = Math.sin(a);
    return [100 * FORE_ROOT[0] + reach * c - height * s,
      100 * FORE_ROOT[1] + reach * s + height * c, 100 * FORE_ROOT[2] + across];
  };
}

function move(duration: number, heading: number, keys: SupportKey[], plants: Plant[] = [], pivot = [0.28, 0.8]) {
  keys.push(seated(1, 37));
  const path = supportCurve(keys, 1);
  const turn = (t: number) => heading * (1 - smooth((t - pivot[0]) / (pivot[1] - pivot[0])));
  // Hold the planted wrists in the walrus's frame, even while she pivots
  // over a hand. Bake the resulting reaches on her skeleton at load time.
  const curves = keys[0].slice(1).map((_, i) => supportCurve(keys, i + 1));
  const contact = (t: number, [, start, end, , fade = 0.1]: Plant) =>
    smooth((t - start + fade) / fade) * smooth((end + fade - t) / fade);
  const poses = Array.from({ length: 61 }, (_, i) => {
    const t = i / 60, yaw = turn(t), s = Math.sin(yaw), c = Math.cos(yaw);
    const frame = [t, ...curves.map(sample => sample(t))] as SupportKey;
    const [x, y, z] = frame[1];
    for (const plant of plants) {
      const weight = contact(t, plant);
      if (!weight) continue;
      const [side, , , point] = plant;
      const [px, py, pz] = typeof point === 'function' ? point(t) : point;
      const wrist = frame[side === 'L' ? 7 : 8];
      wrist[0] += ((px - x) * c - (pz - z) * s - wrist[0]) * weight;
      wrist[1] += (py - y - wrist[1]) * weight;
      wrist[2] += ((px - x) * s + (pz - z) * c - wrist[2]) * weight;
    }
    frame[1] = [0, 0, 0];
    return frame;
  });
  const release = (t: number, side: 'L' | 'R') => {
    let free = 1 - smooth((t - 0.74) / 0.14);
    for (const plant of plants) if (plant[0] === side) free *= 1 - contact(t, plant);
    return free;
  };
  return { duration, turn, path, poses, release };
}

export const BOARDING = {
  // Gather, jump to the shoulder and pivot over the near palm. The knee
  // on the far side clears the back before she transfers her weight.
  flank: move(1.23, -Math.PI / 2, [
    key(0, [264,-117,-12], 10, 0, 0, [12,-83,9,0,5,0], [-12,-82,-8,7,-5,0], [23,1,17], [-23,0,0]),
    key(0.14, [215,-118,-12], 19, 3, 0, [12,-75,-33,35,4,0], [-12,-78,23,-4,-4,0], [18,12,24], [-24,9,-17]),
    key(0.24, [181,-130,-12], 38, 7, -4, [15,-61,-29,30,8,0], [-13,-70,-5,9,-6,0], [28,18,24], [-31,12,13]),
    key(0.33, [163,-84,-10], 24, -5, 1, [22,-45,13,7,15,0], [-15,-79,-29,37,-5,0], [33,58,44], [-20,58,45]),
    key(0.44, [123,-22,-8], 45, 6, -4, [26,-52,12,24,16,0], [-15,-73,-29,54,-7,0], [21,18,55], [-21,18,55]),
    key(0.54, [96,5,-9], 56, 12, -11, [36,-56,13,32,22,-8], [-28,-54,-39,59,-22,0], [18,-12,49], [-23,-9,54]),
    key(0.64, [61,29,-13], 65, 16, -14, [49,-46,30,19,28,-11], [-57,-17,-24,42,-41,7], [11,-30,38], [-50,5,4]),
    key(0.735, [25,32,-9], 49, 6, -8, [48,-41,8,12,20,-7], [-66,-18,18,24,-39,11], [11,-15,42], [-63,38,1]),
    key(0.82, [5,17,-3], 27, -6, 3, footL, [-53,-20,16,5,-19,8], [16,-10,47], [-45,20,37]),
    key(0.9, [0,0,0], 44, 0, 0, footL, footR, palmL, palmR),
  ], [['L',0.44,0.63,[52,-11,21]], ['R',0.43,0.535,[53,-9,-23]]]),

  // Already airborne beside the animal. Reach with both hands, brace a
  // knee on the near side and swing the trailing heel over the spine.
  clamber: move(0.92, -Math.PI / 2, [
    key(0, [194,-78,-12], 19, 0, 0, [16,-47,19,10,6,0], [-17,-74,-32,37,-5,0], [36,54,44], [-28,41,46]),
    key(0.14, [145,-30,-10], 34, 3, -3, [24,-49,14,21,12,-2], [-19,-68,-38,44,-6,0], [27,30,72], [-18,27,74]),
    key(0.25, [112,-7,-9], 56, 6, -6, [32,-49,4,31,16,-4], [-20,-68,-36,43,-12,0], [25,-3,60], [-17,-2,61]),
    key(0.35, [95,-10,-9], 63, 13, -9, [40,-48,-8,38,22,-6], [-26,-61,-34,48,-13,3], [29,0,47], [-17,1,47]),
    key(0.47, [75,16,-9], 71, 17, -12, [40,-51,-2,28,18,-6], [-36,-49,-38,48,-18,5], [17,-26,40], [-27,-23,28]),
    key(0.59, [53,43,-10], 60, 17, -12, [41,-45,-5,16,14,-5], [-50,-29,-18,27,-24,6], [13,-37,38], [-59,19,2]),
    key(0.69, [25,45,-7], 47, 9, -6, [43,-39,-2,9,11,-5], [-53,-31,13,13,-17,4], [17,-39,40], [-61,31,20]),
    key(0.79, [6,19,-2], 41, 3, -2, footL, [-46,-34,5,3,-13,4], [19,-17,43], [-37,2,48]),
    seated(0.88, 52), seated(0.95, 34),
  ], [['L',0.25,0.47,[41,-16,13]], ['R',0.25,0.42,[46,-11,-24]],
      ['L',0.66,0.87,palmL], ['R',0.84,0.92,palmR]], [0.32,0.76]),

  // From underneath, hook the lowered web, hang for a beat, then ride
  // its upswing. Pull a knee onto it and step from the palm to the neck.
  under: move(2.68, -Math.PI / 2, [
    key(0, [35,-301,1], 3, 0, 0, [12,-71,8,12,5,0], [-14,-77,-16,28,-6,0], [29,17,19], [-25,14,9]),
    key(0.08, [88,-295,18], -13, 7, -6, [15,-52,8,25,7,0], [-14,-67,-21,40,-7,0], [27,35,-26], [-23,29,-25]),
    key(0.15, [116,-286,28], -9, -3, 2, [14,-59,-12,40,6,0], [-13,-68,-26,53,-8,0], [17,59,13], [-18,56,11]),
    key(0.225, [107,-296,29], -7, 4, -3, [15,-49,-5,35,7,0], [-14,-59,-24,54,-8,0], [17,75,23], [-18,75,23]),
    key(0.285, [117,-291,29], -11, 2, -5, [16,-46,13,25,6,0], [-16,-62,-9,46,-7,0], [17,71,25], [-18,71,25]),
    key(0.36, [171,-259,29], -6, -6, 3, [18,-53,19,14,10,0], [-15,-66,2,37,-9,0], [17,52,44], [-19,52,44]),
    key(0.415, [212,-216,30], 9, -9, 5, [21,-48,9,26,12,0], [-18,-70,-14,41,-10,0], [24,54,55], [-21,37,48]),
    key(0.465, [228,-161,32], 25, -12, 6, [25,-40,-6,29,12,-2], [-18,-69,-33,48,-10,0], [19,30,62], [-22,11,47]),
    key(0.515, [228,-109,32], 43, -9, 5, [36,-29,-15,32,24,-6], [-21,-62,-42,50,-10,0], [17,0,61], [-21,-8,33]),
    key(0.565, [206,-65,30], 73, 6, -6, [31,-21,-11,37,18,-5], [-24,-57,-47,58,-13,0], [19,-20,44], [-35,10,47], 47),
    key(0.615, [174,-42,27], 85, 12, -8, [27,-35,-25,43,11,-4], [-26,-46,-52,59,-13,2], [18,-32,27], [-20,-32,50], 67),
    key(0.66, [142,-35,23], 84, -9, 6, [26,-36,-40,42,13,-5], [-28,-34,-35,45,-14,4], [33,7,51], [-17,-36,24], 70),
    key(0.71, [109,-16,17], 76, -11, 5, [26,-43,-39,48,13,-6], [-29,-37,-26,42,-16,4], [22,1,61], [-29,9,42], 58),
    key(0.76, [84,5,10], 83, 9, -7, [36,-48,-17,34,16,-6], [-35,-49,-33,45,-18,6], [17,-25,44], [-22,-15,40], 64),
    key(0.81, [58,23,2], 95, 16, -10, [42,-44,-7,23,15,-5], [-50,-15,-21,26,-26,7], [17,-32,38], [-50,11,13], 75),
    key(0.86, [29,28,-3], 89, 11, -7, [43,-39,-4,12,11,-5], [-55,-18,12,16,-21,7], [16,-39,44], [-57,29,18], 72),
    key(0.905, [6,14,-2], 65, 3, -2, footL, [-47,-32,6,6,-14,5], [17,-19,43], [-37,5,48], 42),
    seated(0.945, 53), seated(0.98, 34),
  ], [
    ['L',0.15,0.385,paddleHold(17,132,14),0.045], ['R',0.17,0.515,paddleHold(-17,132,14),0.05],
    ['L',0.46,0.59,paddleHold(16,114,15),0.04], ['R',0.585,0.64,paddleHold(-19,71,16),0.04],
    ['L',0.72,0.755,[38,-21,29],0.055], ['R',0.747,0.774,[35,-17,-6],0.04],
    ['L',0.81,0.86,[20,-7,32],0.04], ['L',0.92,0.95,palmL,0.03], ['R',0.935,0.97,palmR,0.05],
  ], [0.69,0.885]),

  // Catch the narrow stock between the paddles. Hang off both hands,
  // drive one knee up and climb hand over hand to the shoulders.
  rear: move(1.74, 0, [
    key(0, [0,-122,-304], 12, 0, 0, [10,-79,19,0,0,0], [-12,-78,-21,21,0,0], [23,3,4], [-21,8,34]),
    key(0.09, [1,-129,-277], 34, 7, -4, [13,-65,-29,29,5,0], [-12,-74,6,0,-4,0], [25,24,25], [-26,13,7]),
    key(0.16, [1,-108,-253], 48, -3, -3, [14,-64,-35,38,4,0], [-11,-80,-19,23,-5,0], [18,38,63], [-22,39,54]),
    key(0.215, [0,-96,-238], 56, -3, 0, [13,-61,-30,38,4,0], [-14,-78,-25,40,-5,0], [16,10,57], [-16,10,57], 20),
    key(0.273, [3,-98,-227], 66, 3, -5, [14,-53,-20,41,5,0], [-15,-74,-26,49,-6,0], [13,12,46], [-19,13,46], 29),
    key(0.335, [5,-81,-211], 62, 10, -8, [16,-53,-23,53,6,0], [-18,-67,-37,52,-8,0], [11,-5,30], [-33,18,47], 40),
    key(0.39, [3,-51,-193], 66, 12, -7, [18,-44,-28,48,6,0], [-17,-54,-51,64,-8,0], [15,-19,16], [-22,12,61], 42),
    key(0.443, [-2,-41,-173], 75, -5, 4, [20,-44,-39,54,8,0], [-19,-42,-54,61,-9,0], [34,12,42], [-18,2,41], 51),
    key(0.505, [-5,-22,-148], 74, -13, 8, [25,-58,-52,56,11,0], [-20,-39,-34,54,-11,0], [25,9,51], [-20,-18,20], 51),
    key(0.56, [0,-5,-126], 78, 6, -5, [25,-63,-48,57,11,0], [-25,-42,-37,60,-14,0], [19,-8,29], [-33,9,36], 55),
    key(0.61, [5,12,-105], 78, 13, -8, [28,-45,-42,48,11,0], [-26,-46,-41,55,-13,0], [20,-25,13], [-27,-12,42], 55),
    key(0.66, [2,23,-88], 82, -6, 4, [34,-35,-24,38,17,-4], [-29,-49,-48,56,-13,3], [33,-6,36], [-25,-18,25], 60),
    key(0.715, [-4,29,-66], 85, -10, 7, [33,-31,-12,25,17,-4], [-31,-42,-49,59,-15,4], [24,-28,48], [-19,-30,4], 64),
    key(0.77, [-2,29,-44], 82, 7, -5, [37,-28,-16,18,18,-4], [-39,-34,-35,39,-19,5], [22,-38,26], [-35,-11,44], 62),
    key(0.835, [2,16,-16], 72, 9, -4, [43,-31,-12,10,17,-6], [-44,-26,-14,19,-16,6], [38,-7,37], [-18,-25,62], 54),
    key(0.91, [0,0,0], 47, 0, 0, footL, footR, palmL, palmR),
    seated(0.96, 34),
  ], [
    ['L',0.195,0.37,[16,-88,-181],0.06], ['R',0.21,0.285,[-16,-88,-181],0.055],
    ['R',0.39,0.495,[-20,-56,-132],0.055], ['L',0.5,0.6,[19,-20,-97],0.06],
    ['R',0.61,0.705,[-23,-5,-63],0.055], ['L',0.715,0.78,[18,-5,-24],0.057],
    ['R',0.84,0.92,palmR,0.07], ['L',0.9,0.94,palmL,0.06],
  ]),

  // Step out past the tusks, push off beside the cheek, half-turn over
  // the shoulder. One arm stays free to balance the swing of her feet.
  front: move(1.36, -Math.PI * 0.84, [
    key(0, [0,-117,292], 12, 0, 0, [12,-83,5,0,0,0], [-12,-82,-12,6,0,0], [23,6,16], [-23,6,16]),
    key(0.15, [68,-117,243], 21, -18, 7, [16,-72,21,0,7,0], [-15,-68,-38,37,-7,0], [28,9,9], [-24,18,34]),
    key(0.255, [110,-129,196], 39, -7, 10, [16,-68,-6,8,11,0], [-16,-60,-23,41,-6,0], [19,21,42], [-27,10,-8]),
    key(0.36, [116,-75,141], 25, 14, -3, [18,-73,-34,42,10,0], [-19,-34,32,12,-7,0], [35,61,42], [-24,46,52]),
    key(0.49, [101,2,78], 43, 17, -9, [29,-61,-23,31,17,-6], [-22,-27,36,10,-16,4], [47,62,25], [-26,1,47]),
    key(0.6, [75,28,32], 53, 17, -16, [39,-53,11,22,24,-8], [-33,-24,36,17,-22,6], [66,43,-5], [-27,-27,36]),
    key(0.72, [42,44,6], 36, 9, -13, [47,-45,32,10,22,-8], [-53,-23,38,7,-23,8], [49,57,-22], [-18,-25,37]),
    key(0.825, [9,19,0], 26, -6, 5, [47,-34,11,5,19,-7], footR, [43,16,34], [-20,-10,48]),
    key(0.91, [0,0,0], 45, 0, 0, footL, footR, palmL, palmR),
  ], [['R',0.475,0.64,[36,-3,46]]]),

  // Drop feet first. One knee leads the catch, the palms take the weight
  // and the heels slide down either flank as the elbows soften.
  landing: move(0.78, 0, [
    key(0, [0,102,-9], 12, 0, 0, [12,-74,-13,17,4,0], [-12,-70,-21,20,-4,0], [64,26,27], [-66,30,22]),
    key(0.11, [0,75,-7], 24, 3, -2, [20,-59,-12,18,6,0], [-18,-63,-16,22,-5,0], [48,12,51], [-53,16,44]),
    key(0.22, [1,46,-4], 39, 5, -3, [32,-47,-9,13,8,-2], [-30,-49,-12,15,-7,2], [24,-26,52], [-30,-21,53]),
    key(0.32, [1,22,-1], 50, 3, -2, [40,-39,-6,3,10,-4], [-39,-41,-6,4,-9,4], [15,-22,47], [-18,-21,46]),
    key(0.415, [0,4,0], 58, 0, 0, [42,-35,-4,-5,11,-5], [-42,-35,-4,-5,-11,5], palmL, palmR),
    seated(0.49, 57), seated(0.69, 30), seated(0.84, 35),
  ], [['L',0.315,0.74,palmL], ['R',0.345,0.74,palmR]]),

  // Overtaking the tail. Skim forward with the ankles trailing, catch
  // both shoulders, then gather the knees and absorb the forward swing.
  glide: move(0.83, 0, [
    key(0, [0,77,-129], 79, 0, 0, [16,-12,-82,66,5,0], [-16,-12,-82,66,-5,0], [76,18,28], [-76,18,28]),
    key(0.19, [0,63,-69], 74, 0, 0, [23,-18,-74,60,8,0], [-23,-18,-74,60,-8,0], [40,-19,73], [-40,-19,73]),
    key(0.34, [0,55,-27], 66, 0, 0, [33,-31,-47,40,9,0], [-33,-31,-47,40,-9,0], [25,-44,62], [-25,-44,62]),
    key(0.47, [0,42,-6], 58, 0, 0, [40,-42,-21,19,10,-2], [-40,-42,-21,19,-10,2], [18,-38,51], [-18,-38,51]),
    key(0.61, [0,10,1], 54, 0, 0, [43,-37,-6,1,11,-4], [-43,-37,-6,1,-11,4], palmL, palmR),
    key(0.7, [0,0,0], 62, 0, 0, footL, footR, palmL, palmR),
    seated(0.88, 26),
  ], [['L',0.37,0.77,palmL], ['R',0.37,0.77,palmR]]),

  // Crossing a flank. Pivot on the near hand, scissor the leading
  // leg across the spine and let the free arm counterbalance the turn.
  swing: move(0.94, -Math.PI / 2, [
    key(0, [136,78,-30], 77, -5, 12, [16,-14,-81,67,7,0], [-17,-11,-79,67,-7,0], [71,14,51], [-68,32,29]),
    key(0.18, [89,65,-21], 66, -13, 13, [23,-17,-70,56,8,0], [-29,-32,-43,41,-9,0], [25,-30,69], [-73,26,12]),
    key(0.34, [46,56,-14], 57, 15, -8, [36,-33,-43,36,10,-3], [-41,-39,-4,16,-12,3], [15,-47,39], [-66,25,19]),
    key(0.49, [18,45,-6], 51, 18, -12, [42,-40,-15,14,12,-4], [-46,-36,13,7,-14,4], [8,-40,35], [-59,19,43]),
    key(0.62, [4,16,0], 44, 6, -5, [43,-37,-6,1,11,-4], [-45,-36,1,-2,-12,5], [19,-16,41], [-29,-10,52]),
    key(0.72, [0,0,0], 54, 0, 0, footL, footR, palmL, palmR),
    seated(0.89, 26),
  ], [['L',0.36,0.56,[24,-4,35]], ['L',0.68,0.82,palmL], ['R',0.68,0.82,palmR]], [0.1,0.6]),

  // Meeting the nose. Clear the crown with tucked heels and turn
  // through half a circle before setting the second hand down.
  pivot: move(1.02, -Math.PI, [
    key(0, [0,82,143], 79, 0, 0, [18,-10,-81,69,6,0], [-18,-10,-81,69,-6,0], [73,18,38], [-73,18,38]),
    key(0.16, [9,71,87], 66, 17, -11, [25,-19,-66,53,8,-1], [-24,-27,-57,47,-8,1], [38,-21,65], [-65,26,28]),
    key(0.32, [24,62,43], 54, 28, -14, [33,-32,-44,34,10,-1], [-37,-42,-12,21,-10,2], [10,-48,38], [-68,31,16]),
    key(0.48, [15,51,4], 42, 21, -7, [41,-42,-15,16,11,-3], [-44,-38,13,11,-14,4], [17,-50,24], [-61,19,27]),
    key(0.6, [5,32,-9], 40, 9, -6, [42,-38,-5,1,11,-4], [-44,-38,5,2,-12,4], [19,-32,45], [-41,-7,51]),
    key(0.73, [0,0,0], 52, 0, 0, footL, footR, palmL, palmR),
    seated(0.88, 25),
  ], [['L',0.37,0.59,[19,-3,30]], ['L',0.71,0.85,palmL], ['R',0.71,0.85,palmR]], [0.08,0.64]),
};
export type Boarding = keyof typeof BOARDING;

export function hoistHand(t: number, side: 'L' | 'R') {
  const sign: 1 | -1 = side === 'L' ? 1 : -1;
  const free = BOARDING.under.release(t, side);
  const crest = smooth((t - 0.66) / 0.05) * (1 - smooth((t - 0.76) / 0.055));
  const release = smooth((t - (sign > 0 ? 0.385 : 0.515)) / 0.065);
  const a = hoistAngle(t) + 0.075 * release - 0.48 * crest + 0.065 * smooth((t - 0.86) / 0.06);
  const grip = (1 - free) * (1 - release);
  const along: Vec3 = [sign * 0.12, -Math.sin(a), Math.cos(a)];
  const normal: Vec3 = [0, -Math.cos(a), -Math.sin(a)];
  return { sign, along, normal, free, grip };
}

/** Fingers wrap around the narrow tail, point uphill on the rump and
 * flatten as the palm crosses the crest. Keep the fingertips up until
 * the wrist has lifted clear of the previous hold. */
export function climbingHand(t: number, side: 'L' | 'R') {
  const left = side === 'L', sign: 1 | -1 = left ? 1 : -1;
  const free = BOARDING.rear.release(t, side);
  const tail = 1 - smooth((t - (left ? 0.37 : 0.285)) / 0.09);
  const uphill = (left ? 0.48 : 0.88) * (1 - smooth((t - (left ? 0.625 : 0.535)) / 0.07));
  const crest = left ? smooth((t - 0.64) / 0.07) * (1 - smooth((t - 0.78) / 0.08)) : 0;
  const slope = (1 - tail) * uphill + 0.23 * tail - 0.14 - 0.32 * crest;
  const along: Vec3 = [sign * (0.18 + 0.49 * tail), slope, 1];
  const normal: Vec3 = [-sign * (0.21 + 0.61 * tail), -1, 0];
  return { sign, along, normal, free, grip: tail * (1 - free) };
}

// The impulse belongs to the simulation. Key only the push, flight and
// release here so she can open her wings during any of these jumps.
const origin: Vec3 = [0,0,0];
export const DISMOUNT = {
  // A low two-hand push. Keep both heels clear as she turns, then
  // reach for the ground with one foot and soften the landing.
  hop: [
    seated(0, 37),
    key(0.09, origin, 52, 4, -3, footL, footR, palmL, palmR),
    key(0.19, origin, 64, 12, -7, [43,-30,3,5,14,-6], [-43,-28,0,8,-12,5], [29,-13,36], [-23,-17,33], 33),
    key(0.32, origin, 57, 15, -9, [40,-24,7,13,17,-5], [-42,-20,-13,18,-15,6], [52,11,34], [-43,-16,18], 29),
    key(0.47, origin, 38, 6, -7, [33,-24,11,13,12,-3], [-32,-22,-9,16,-9,3], [60,32,28], [-57,9,11]),
    key(0.6, origin, 22, -4, -2, [23,-32,18,9,8,0], [-24,-28,-11,18,-8,1], [60,37,19], [-58,25,9]),
    key(0.77, origin, 12, -7, 4, [15,-57,22,8,7,0], [-16,-50,-26,31,-6,1], [55,30,8], [-54,35,27]),
    key(1, origin, 15, 0, 0, [12,-79,11,4,4,0], [-13,-71,-17,19,-5,1], [37,6,16], [-41,12,31]),
  ],
  // At speed she pushes through both hands and reaches out into a dive.
  leap: [
    seated(0, 37),
    key(0.12, origin, 56, 0, 0, footL, footR, palmL, palmR),
    key(0.21, origin, 69, 0, 0, [43,-38,-4,4,12,-5], [-43,-38,-4,4,-12,5], [16,-16,28], [-16,-16,28]),
    key(0.34, origin, 63, 0, 0, [31,-48,-28,36,9,-2], [-31,-48,-28,36,-9,2], [31,5,62], [-31,5,62]),
    key(0.54, origin, 55, 0, 0, [12,-48,-61,53,5,0], [-12,-48,-61,53,-5,0], [27,46,82], [-27,46,82]),
    key(0.75, origin, 33, 0, 0, [12,-63,-43,40,4,0], [-12,-63,-43,40,-4,0], [67,46,52], [-67,46,52]),
    key(1, origin, 16, 0, 0, [16,-75,-29,27,6,0], [-16,-75,-29,27,-6,0], [63,33,29], [-63,33,29]),
  ],
  // Forward diagonal. Reach past the ear and drive the same knee through
  // while the other hand finishes the push. Positive X leads on the left.
  reach: [
    seated(0, 37),
    key(0.12, origin, 53, 9, -6, footL, footR, [26,6,52], palmR),
    key(0.22, origin, 60, 20, -12, [44,-36,9,3,14,-5], [-45,-32,-6,8,-11,4], [53,31,62], [-29,-19,32]),
    key(0.37, origin, 43, 3, -14, [32,-40,22,10,15,-4], [-29,-48,-30,43,-9,2], [54,65,56], [-46,9,-9]),
    key(0.58, origin, 29, -9, -7, [17,-37,13,19,8,-2], [-15,-57,-54,51,-5,0], [24,72,64], [-59,39,-14]),
    key(0.78, origin, 21, -12, 3, [15,-50,22,15,6,0], [-16,-63,-40,41,-5,0], [53,44,57], [-61,32,2]),
    key(1, origin, 12, 0, 0, [12,-74,16,8,4,0], [-13,-73,-26,29,-4,0], [51,28,21], [-51,29,16]),
  ],
  // Throw the outer arm wide and clear the flank with the leading knee.
  side: [
    seated(0, 37),
    key(0.12, origin, 48, 13, -11, footL, footR, [32,11,45], palmR),
    key(0.22, origin, 44, 29, -21, [45,-36,11,1,16,-4], [-45,-31,6,2,-14,4], [62,49,29], [-37,-16,42]),
    key(0.35, origin, 24, 14, -24, [41,-40,28,9,19,-3], [-37,-36,10,9,-12,5], [72,63,15], [-55,-2,19]),
    key(0.53, origin, 10, 0, -11, [25,-37,24,12,14,-2], [-20,-52,-18,35,-8,2], [68,72,22], [-54,26,-14]),
    key(0.74, origin, 9, -10, 6, [18,-50,22,7,10,-2], [-18,-63,-36,31,-8,2], [67,43,21], [-61,48,0]),
    key(1, origin, 9, 6, 0, [20,-76,27,-3,6,0], [-18,-68,-29,32,-7,4], [52,27,19], [-49,22,8]),
  ],
  // Rear diagonal. Look over the shoulder, lead with the hip and sweep
  // the free arm behind her as the trailing leg folds under the pelvis.
  twist: [
    seated(0, 37),
    key(0.12, origin, 39, 18, -7, footL, footR, [36,17,26], palmR),
    key(0.21, origin, 28, 37, -14, [43,-38,4,4,15,-5], [-45,-31,9,4,-13,4], [61,38,-26], [-29,-13,53]),
    key(0.36, origin, -6, 31, -13, [36,-49,19,8,13,-4], [-31,-37,21,10,-12,5], [55,63,-37], [-29,31,66]),
    key(0.55, origin, 12, 2, -9, [19,-51,-22,39,8,0], [-20,-36,15,20,-11,3], [64,39,-10], [-34,53,61]),
    key(0.75, origin, 24, 7, 5, [17,-61,-42,47,5,0], [-18,-46,13,12,-8,2], [64,31,-6], [-52,56,47]),
    key(1, origin, 14, -5, 0, [13,-72,-24,27,5,0], [-15,-70,22,8,-6,0], [48,22,12], [-52,35,23]),
  ],
  // Look back over one shoulder, tuck through the half-turn and open out.
  back: [
    seated(0, 37),
    key(0.14, origin, 44, 17, -4, footL, footR, [28,4,40], palmR),
    key(0.28, origin, 4, 39, -11, [40,-39,8,4,12,-4], [-42,-34,9,3,-12,4], [57,52,-12], [-14,29,60]),
    key(0.43, origin, -9, 21, -7, [21,-52,22,16,7,0], [-22,-45,29,13,-7,0], [53,70,13], [-30,46,53]),
    key(0.56, origin, 6, 1, 0, [17,-49,7,24,6,0], [-18,-40,24,14,-6,0], [65,57,18], [-56,61,29]),
    key(0.71, origin, 15, -5, 3, [16,-61,-17,26,4,0], [-17,-45,19,12,-4,0], [66,40,12], [-66,51,12]),
    key(1, origin, 16, 0, 0, [15,-75,1,7,4,0], [-15,-71,14,7,-4,0], [56,27,32], [-56,27,32]),
  ],
};
export const JUMP_OFF_TIME = 0.72;
export type Dismount = keyof typeof DISMOUNT;
