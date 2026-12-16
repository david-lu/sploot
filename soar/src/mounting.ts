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

function move(duration: number, heading: number, keys: SupportKey[], plants: Plant[], pivot = [0.28, 0.8]) {
  // Use the first locked wrist and the first centred hip key for both
  // the weight transfer and the landing sound.
  const grip = Math.min(...plants.map(plant => plant[1]));
  const seat = keys.find(([, path]) => path.every(v => v === 0))![0];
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
  return { duration, grip, seat, turn, path, poses, release };
}

// The standing jump and the running catch meet at the same handholds.
// Leave time to fold the elbows before pressing up through the shoulders.
// The outside leg trails until the other knee can take the load.
function sideMount(jumping: boolean) {
  const grip = jumping ? 0.27 : 0.46;
  const at = (t: number) => grip + (t - 0.46) * (1 - grip) / 0.54;
  const approach = jumping ? [
    key(0, [194,-78,-10], 19, 0, 0, [16,-47,19,10,6,0], [-17,-74,-32,37,-5,0], [36,54,44], [-28,41,46]),
    key(0.14, [139,-39,-8], 37, -3, 3, [21,-49,0,18,10,0], [-17,-68,-38,46,-6,0], [24,36,67], [-22,30,65]),
  ] : [
    // Load both feet in place, even at the very edge of a roof.
    key(0, [264,-122,-7], 8, 0, 0, [11,-81,-7,0,5,0], [-11,-81,8,0,-5,0], [21,1,12], [-21,2,7]),
    key(0.075, [267,-126,-7], 18, 4, -2, [12,-77,-4,0,5,0], [-12,-77,11,0,-5,0], [24,7,2], [-23,5,-4]),
    key(0.15, [267,-146,-7], 47, 6, -4, [13,-57,-4,2,6,0], [-12,-57,11,1,-5,0], [30,21,-21], [-29,18,-24], 24),
    key(0.18, [264,-145,-7], 42, 2, -1, [13,-56,-8,12,6,0], [-12,-58,8,1,-5,0], [30,9,5], [-28,9,7], 21),
    key(0.22, [254,-122,-7], 23, -6, 3, [14,-65,-10,19,7,0], [-12,-79,-2,12,-5,0], [25,36,47], [-21,42,54]),
    key(0.30, [201,-73,-7], 17, -8, 4, [17,-51,-2,15,11,0], [-15,-72,-34,44,-7,0], [24,76,50], [-19,71,55]),
    key(0.38, [140,-39,-7], 33, -3, 2, [22,-53,-8,25,14,0], [-16,-69,-41,54,-7,0], [24,46,65], [-19,42,68]),
    key(0.423, [111,-29,-7], 51, 0, 0, [24,-53,-14,31,16,0], [-16,-67,-43,56,-7,0], [23,20,65], [-19,17,64], 26),
  ];
  return move(jumping ? 1.12 : 1.52, -Math.PI / 2, [
    ...approach,
    key(grip, [94,-28,-7], 66, 1, -3, [26,-52,-12,34,15,-3], [-17,-65,-42,54,-9,0], [22,0,58], [-17,4,57], 44),
    key(at(0.52), [81,-32,-7], 80, 5, -6, [30,-44,-17,42,16,-5], [-19,-61,-44,55,-11,0], [22,4,45], [-17,8,44], 65),
    key(at(0.57), [71,-23,-7], 85, 8, -6, [32,-36,-17,41,17,-6], [-24,-54,-47,53,-22,-10], [22,-5,35], [-17,-1,34], 72),
    key(at(0.62), [60,-8,-7], 84, 12, -8, [35,-32,-13,35,18,-6], [-36,-28,-44,53,-46,-28], [19,1,49], [-22,-15,15], 68),
    key(at(0.67), [46,6,-8], 80, 12, -10, [39,-36,-6,31,18,-6], [-47,-11,-26,39,-60,-43], [13,-11,49], [-41,-9,-6], 60),
    key(at(0.72), [31,14,-7], 74, 8, -9, [40,-39,-2,27,15,-4], [-56,-9,-8,29,-48,-31], [8,-21,44], [-60,28,2], 48),
    key(at(0.775), [13,12,-4], 58, 2, -5, [40,-32,-3,28,15,9], [-55,-15,8,18,-28,-22], [13,-17,41], [-47,18,31], 28),
    key(at(0.815), [4,5,-1], 44, -4, 2, footL, [-46,-21,2,24,-12,-20], [12,-10,37], [-22,1,41], 12),
    key(at(0.845), [0,0,0], 50, -3, 2, footL, footR, palmL, palmR),
    seated(at(0.886), 61), seated(at(0.958), 39),
  ], [
    ['L',grip,at(0.565),[36,-29,15],0.055], ['R',grip,at(0.615),[37,-25,-24],0.05],
    ['L',at(0.667),at(0.74),[18,-5,32],0.06],
    ['L',at(0.81),1,palmL,0.05], ['R',at(0.845),1,palmR,0.055],
  ], [at(0.53),at(0.79)]);
}

export const BOARDING = {
  flank: sideMount(false),
  clamber: sideMount(true),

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
    seated(0.945, 51), seated(0.967, 60), seated(0.99, 40),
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
    seated(0.944, 58), seated(0.986, 41),
  ], [
    ['L',0.195,0.37,[16,-88,-181],0.06], ['R',0.21,0.285,[-16,-88,-181],0.055],
    ['R',0.39,0.495,[-20,-56,-132],0.055], ['L',0.5,0.6,[19,-20,-97],0.06],
    ['R',0.61,0.705,[-23,-5,-63],0.055], ['L',0.715,0.78,[18,-5,-24],0.057],
    ['R',0.84,0.92,palmR,0.07], ['L',0.9,0.94,palmL,0.06],
  ]),

  // Step wide of the tusks. Catch with the inside arm, fold over it
  // and drive the far knee across before bringing the free hand down.
  front: move(1.5, -Math.PI * 0.84, [
    key(0, [0,-122,292], 12, 0, 0, [12,-81,5,0,0,0], [-12,-81,-12,6,0,0], [23,6,16], [-23,6,16]),
    key(0.145, [64,-123,246], 22, 10, 5, [16,-73,26,0,7,0], [-15,-68,-38,37,-7,0], [28,9,9], [-24,18,34]),
    key(0.225, [100,-140,208], 40, 4, 7, [14,-63,-7,9,11,0], [-16,-54,-28,39,-6,0], [19,21,42], [-27,10,-8]),
    key(0.28, [114,-119,184], 29, 6, 2, [16,-75,-28,30,10,0], [-17,-44,-6,23,-7,0], [35,48,36], [-24,40,49]),
    key(0.37, [117,-62,136], 30, 5, -3, [20,-70,-35,43,10,0], [-21,-44,12,12,-10,0], [49,56,28], [-17,54,56]),
    key(0.435, [107,-34,94], 49, 4, -3, [23,-64,-39,44,12,0], [-22,-47,2,22,-12,0], [56,48,25], [-18,21,64], 24),
    key(0.49, [91,-19,59], 66, 5, -1, [29,-56,-30,40,17,-6], [-24,-41,-18,30,-24,-9], [58,37,16], [-18,-3,56], 43),
    key(0.55, [78,-23,39], 79, 10, 3, [32,-52,-21,36,19,-6], [-31,-26,-20,29,-40,-31], [47,22,36], [-18,0,42], 65),
    key(0.61, [64,-6,23], 78, 8, 2, [34,-40,-13,32,16,-3], [-39,-9,-12,19,-49,-33], [34,5,53], [-14,-17,28], 57),
    key(0.67, [47,11,10], 75, 7, -8, [37,-39,3,27,17,0], [-46,-3,10,15,-42,-24], [21,-11,52], [-30,-9,25], 55),
    key(0.73, [27,18,4], 65, 3, -10, [41,-37,8,22,20,6], [-53,-14,18,15,-35,-26], [10,-24,38], [-52,14,16], 42),
    key(0.805, [6,9,0], 41, -5, 3, [44,-29,4,20,15,15], [-46,-20,5,27,-14,-9], [11,-13,36], [-23,3,43], 12),
    seated(0.86, 48), seated(0.905, 60), seated(0.965, 39),
  ], [['R',0.49,0.625,[34,-25,27],0.06], ['L',0.685,0.76,[19,-8,34],0.065],
      ['L',0.825,1,palmL,0.05], ['R',0.85,1,palmR,0.06]], [0.25,0.795]),

  // Drop feet first. Slide the heels down either flank, then fold
  // forward a little further as her elbows absorb the last of the fall.
  landing: move(0.78, 0, [
    key(0, [0,102,-9], 12, 0, 0, [12,-74,-13,17,4,0], [-12,-70,-21,20,-4,0], [64,26,27], [-66,30,22]),
    key(0.11, [0,75,-7], 24, 3, -2, [20,-59,-12,18,6,0], [-18,-63,-16,22,-5,0], [48,12,51], [-53,16,44]),
    key(0.22, [1,43,-4], 42, 5, -3, [32,-47,-9,13,8,-2], [-30,-49,-12,15,-7,2], [24,-26,52], [-30,-21,53]),
    key(0.34, [1,14,-1], 61, 3, -2, [40,-36,-6,9,10,-4], [-39,-38,-6,8,-9,4], [15,-19,41], [-18,-18,42], 32),
    key(0.415, [0,4,0], 58, 0, 0, [42,-31,-4,5,11,-5], [-42,-31,-4,5,-11,5], palmL, palmR, 18),
    seated(0.47, 60), seated(0.55, 69), seated(0.76, 38), seated(0.86, 34),
  ], [['L',0.34,1,palmL], ['R',0.365,1,palmR]]),

  // Overtaking the tail. Catch on straight arms with the ankles still
  // trailing. Swing forward between the wrists before sitting down.
  glide: move(0.83, 0, [
    key(0, [0,77,-129], 79, 0, 0, [16,-12,-82,66,5,0], [-16,-12,-82,66,-5,0], [76,18,28], [-76,18,28]),
    key(0.19, [0,55,-69], 80, 0, 0, [23,-18,-74,60,8,0], [-23,-18,-74,60,-8,0], [40,-19,73], [-40,-19,73], 49),
    key(0.34, [0,31,-30], 81, 0, 0, [33,-28,-49,40,9,0], [-33,-28,-49,40,-9,0], [25,-24,62], [-25,-24,62], 63),
    key(0.42, [0,21,-14], 78, 0, 0, [38,-28,-31,29,12,0], [-38,-28,-31,29,-12,0], [16,-26,50], [-16,-26,50], 58),
    key(0.54, [0,13,4], 73, 0, 0, [42,-33,-18,16,13,-3], [-42,-33,-18,16,-13,3], [12,-18,32], [-12,-18,32], 41),
    key(0.63, [0,5,3], 54, 0, 0, [43,-31,-8,10,11,-4], [-43,-31,-8,10,-11,4], palmL, palmR, 19),
    seated(0.7, 58), seated(0.76, 66), seated(0.93, 36),
  ], [['L',0.42,1,palmL], ['R',0.42,1,palmR]]),

  // Crossing a flank. Pivot on the near hand, scissor the leading
  // leg across the spine and let the free arm counterbalance the turn.
  swing: move(0.94, -Math.PI / 2, [
    key(0, [136,78,-30], 77, -5, 12, [16,-14,-81,67,7,0], [-17,-11,-79,67,-7,0], [71,14,51], [-68,32,29]),
    key(0.18, [89,57,-21], 73, -13, 13, [23,-17,-70,56,8,0], [-29,-26,-43,41,-30,-18], [25,-30,69], [-73,26,12], 42),
    key(0.34, [46,30,-14], 74, 15, -8, [36,-33,-43,36,10,-3], [-41,-15,-7,16,-48,-30], [15,-17,46], [-66,25,19], 55),
    key(0.42, [29,18,-9], 77, 13, -10, [40,-36,-24,27,12,-2], [-46,-13,4,14,-32,-23], [9,-25,46], [-64,24,27], 60),
    key(0.51, [15,13,-3], 72, 9, -9, [42,-34,-15,14,12,-4], [-49,-19,11,10,-24,-17], [8,-21,39], [-55,17,43], 47),
    key(0.62, [4,7,0], 48, 1, -2, [43,-30,-6,9,11,-4], [-44,-30,0,10,-12,5], [19,-12,41], [-29,1,52], 16),
    seated(0.72, 51), seated(0.79, 63), seated(0.94, 36),
  ], [['L',0.42,0.55,[17,-6,32]], ['L',0.66,1,palmL], ['R',0.69,1,palmR]], [0.1,0.6]),

  // Meeting the nose. Clear the crown with tucked heels and turn
  // through half a circle before setting the second hand down.
  pivot: move(1.02, -Math.PI, [
    key(0, [0,82,143], 79, 0, 0, [18,-10,-81,69,6,0], [-18,-10,-81,69,-6,0], [73,18,38], [-73,18,38]),
    key(0.16, [9,67,87], 71, 17, -11, [25,-19,-66,53,8,-1], [-29,-26,-49,47,-22,-13], [38,-21,65], [-65,26,28], 40),
    key(0.32, [24,44,43], 66, 28, -14, [33,-26,-44,34,10,-1], [-40,-18,-15,21,-46,-31], [10,-19,38], [-68,31,16], 48),
    key(0.46, [16,21,8], 75, 19, -10, [41,-26,-15,16,11,-3], [-44,-12,13,11,-28,-18], [12,-19,28], [-61,19,27], 59),
    key(0.54, [9,13,-3], 70, 11, -7, [42,-33,-9,9,11,-4], [-45,-21,9,10,-21,-12], [11,-20,34], [-52,11,38], 44),
    key(0.63, [3,6,-4], 48, 4, -2, [42,-28,-5,4,11,-4], [-44,-30,3,5,-12,4], [19,-12,42], [-31,-4,49], 18),
    seated(0.73, 51), seated(0.8, 62), seated(0.95, 36),
  ], [['L',0.46,0.57,[16,-4,31]], ['L',0.67,1,palmL], ['R',0.7,1,palmR]], [0.08,0.64]),
};
export type Boarding = keyof typeof BOARDING;

// Turn the fingers uphill on the steep flank. Keep them pointing across
// the back while her hips turn, then flatten the hand for the neck.
export function boardingHand(kind: Boarding, t: number, side: 'L' | 'R') {
  if (kind === 'under') return hoistHand(t, side);
  if (kind === 'rear') return climbingHand(t, side);
  const sign: 1 | -1 = side === 'L' ? 1 : -1;
  const move = BOARDING[kind], free = move.release(t, side);
  const normal: Vec3 = [0, -1, 0];
  const along: Vec3 = [sign * 0.14, 0.04, 1];
  if (kind === 'flank' || kind === 'clamber' || (kind === 'front' && side === 'R')) {
    const pull = (t - move.grip) / (1 - move.grip);
    const slope = 1 - smooth((pull - (sign > 0 ? 0.2 : 0.29)) / 0.14);
    const a = (-Math.PI / 2 - move.turn(t)) * slope + sign * 0.14;
    along[0] = Math.sin(a);
    along[1] += (kind === 'front' || sign > 0 ? 1.06 : 0.74) * slope;
    along[2] = Math.cos(a);
  }
  return { sign, along, normal, free, grip: 0 };
}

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
