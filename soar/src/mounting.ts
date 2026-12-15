import { supportCurve, type SupportKey } from './support';
import type { Vec3 } from './world';

// The path is in the walrus's frame. Limb targets are in Nessa's turning
// frame, in cm from her hips. Positive X is her left, positive Z is forward.
type Foot = [number, number, number, number, number, number];
function key(t: number, path: Vec3, pitch: number, twist: number, lean: number,
  left: Foot, right: Foot, palmL: Vec3, palmR: Vec3): SupportKey {
  return [t, path, [pitch * 0.23, 0, lean * 0.4], [pitch, twist, lean], [pitch * 0.32, twist * 1.4, lean * 0.32],
    left, right, [...palmL, 0.9, -1, -1], [...palmR, -0.9, -1, -1]];
}

// Heels under the hips, knees forward against the shoulders.
const footL: Foot = [42, -33, -4, -6, 11, -5], footR: Foot = [-42, -33, -4, -6, -11, 5];
const palmL: Vec3 = [16, -1.6, 46], palmR: Vec3 = [-16, -1.6, 46];
function seated(t: number, pitch: number): SupportKey {
  return [t, [0, 0, 0], [5, 0, 0], [pitch, 0, 0], [2, 0, 0], footL, footR,
    [...palmL, 0.9, -1, -1], [...palmR, -0.9, -1, -1]];
}
export const SEATED = [seated(0, 36), seated(0.5, 42), seated(1, 36)];

// Keep the support points fixed as she looks into the bend, lowers
// herself over the shoulders on a climb and sits back on the descent.
export const RIDE_TURN = [0, 1].map(t => key(t, [0, 0, 0], 36, 12, -10, footL, footR, palmL, palmR));
export const RIDE_PITCH = [key(0, [0, 0, 0], 19, 0, 0, footL, footR, palmL, palmR), seated(0.5, 31),
  key(1, [0, 0, 0], 46, 0, 0, footL, footR, palmL, palmR)];

const smooth = (t: number) => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);
type Plant = [hand: 'L' | 'R', from: number, to: number, wrist: Vec3];

function move(duration: number, heading: number, keys: SupportKey[], plants: Plant[] = [], pivot = [0.28, 0.8]) {
  keys.push(seated(1, 37));
  const path = supportCurve(keys, 1);
  const turn = (t: number) => heading * (1 - smooth((t - pivot[0]) / (pivot[1] - pivot[0])));
  // Hold the planted wrists in the walrus's frame, even while she pivots
  // over a hand. Bake the resulting reaches on her skeleton at load time.
  const curves = keys[0].slice(1).map((_, i) => supportCurve(keys, i + 1));
  const contact = (t: number, [, start, end]: Plant) => smooth((t - start + 0.1) / 0.1) * smooth((end + 0.1 - t) / 0.1);
  const poses = Array.from({ length: 61 }, (_, i) => {
    const t = i / 60, yaw = turn(t), s = Math.sin(yaw), c = Math.cos(yaw);
    const frame = [t, ...curves.map(sample => sample(t))] as SupportKey;
    const [x, y, z] = frame[1];
    for (const plant of plants) {
      const [side, , , [px, py, pz]] = plant;
      const wrist = frame[side === 'L' ? 7 : 8];
      const weight = contact(t, plant);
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

  // Running vault, both hands on the rump, heels folding up behind.
  rear: move(1.26, 0, [
    key(0, [0,-117,-304], 12, 0, 0, [10,-79,19,0,0,0], [-12,-78,-21,21,0,0], [23,3,4], [-21,8,34]),
    key(0.15, [0,-124,-288], 32, 0, 0, [14,-68,-29,29,5,0], [-13,-76,8,1,-6,0], [30,15,-11], [-30,15,-11]),
    key(0.29, [0,-68,-250], 38, 0, 0, [18,-67,-38,48,7,0], [-20,-41,-16,32,-7,0], [22,51,61], [-22,51,61]),
    key(0.43, [0,2,-184], 56, 0, 0, [20,-43,-59,55,7,0], [-22,-32,-54,52,-12,0], [22,8,70], [-22,8,70]),
    key(0.52, [0,25,-133], 69, 0, 0, [25,-20,-67,61,13,0], [-25,-20,-67,61,-13,0], [23,-12,44], [-23,-12,44]),
    key(0.62, [0,40,-91], 71, 0, 0, [33,-31,-46,51,19,-5], [-33,-31,-46,51,-19,5], [23,-37,22], [-23,-37,22]),
    key(0.72, [0,48,-51], 45, 0, 0, [41,-38,0,25,18,-4], [-41,-38,0,25,-18,4], [45,-2,10], [-45,-2,10]),
    key(0.81, [0,27,-18], 17, 0, 0, [46,-29,10,4,17,-7], [-46,-29,10,4,-17,7], [55,29,30], [-55,29,30]),
    key(0.91, [0,0,0], 46, 0, 0, footL, footR, palmL, palmR),
  ], [['L',0.43,0.56,[23,-11,-95]], ['R',0.43,0.56,[-23,-11,-95]]]),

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

  landing: move(0.72, 0, [
    key(0, [0,65,-18], 48, 0, 0, [23,-46,-31,33,9,0], [-23,-46,-31,33,-9,0], [71,27,21], [-71,27,21]),
    key(0.155, [0,53,-8], 48, 0, 0, [44,-28,1,14,15,-6], [-44,-28,1,14,-15,6], [36,-8,54], [-36,-8,54]),
    key(0.29, [0,8,-2], 52, 0, 0, footL, footR, [16,-7,48], [-16,-7,48]),
    key(0.405, [0,0,0], 63, 0, 0, footL, footR, palmL, palmR),
    key(0.68, [0,0,0], 24, 0, 0, footL, footR, palmL, palmR),
    key(0.84, [0,0,0], 34, 0, 0, footL, footR, palmL, palmR),
  ], [['L',0.29,0.76,palmL], ['R',0.29,0.76,palmR]]),

  // Overtaking the tail. Skim forward with the ankles trailing, catch
  // both shoulders, then gather the knees and absorb the forward swing.
  glide: move(0.83, 0, [
    key(0, [0,77,-129], 79, 0, 0, [16,-12,-82,66,5,0], [-16,-12,-82,66,-5,0], [76,18,28], [-76,18,28]),
    key(0.19, [0,59,-69], 74, 0, 0, [24,-15,-76,60,11,0], [-24,-15,-76,60,-11,0], [40,-19,73], [-40,-19,73]),
    key(0.34, [0,46,-27], 66, 0, 0, [42,-19,-56,48,18,-4], [-42,-19,-56,48,-18,4], [25,-44,62], [-25,-44,62]),
    key(0.47, [0,38,-6], 58, 0, 0, [54,-23,-9,31,22,-5], [-54,-23,-9,31,-22,5], [18,-38,51], [-18,-38,51]),
    key(0.61, [0,9,2], 54, 0, 0, [45,-33,5,9,14,-7], [-45,-33,5,9,-14,7], palmL, palmR),
    key(0.7, [0,0,0], 62, 0, 0, footL, footR, palmL, palmR),
    seated(0.88, 26),
  ], [['L',0.37,0.77,palmL], ['R',0.37,0.77,palmR]]),

  // Crossing a flank. Pivot on the near hand, scissor the leading
  // leg across the spine and let the free arm counterbalance the turn.
  swing: move(0.94, -Math.PI / 2, [
    key(0, [136,78,-30], 77, -5, 12, [16,-14,-81,67,7,0], [-17,-11,-79,67,-7,0], [71,14,51], [-68,32,29]),
    key(0.18, [89,65,-21], 66, -13, 13, [23,-13,-70,56,11,0], [-31,-20,-51,50,-14,0], [25,-30,69], [-73,26,12]),
    key(0.34, [46,55,-14], 57, 15, -8, [47,-26,-36,41,25,-6], [-49,-10,35,19,-21,8], [15,-47,39], [-66,25,19]),
    key(0.49, [18,42,-6], 51, 18, -12, [53,-28,4,26,24,-7], [-56,-19,51,8,-21,7], [8,-40,35], [-59,19,43]),
    key(0.62, [4,16,0], 44, 6, -5, [48,-32,1,12,16,-6], footR, [19,-16,41], [-29,-10,52]),
    key(0.72, [0,0,0], 54, 0, 0, footL, footR, palmL, palmR),
    seated(0.89, 26),
  ], [['L',0.36,0.56,[24,-4,35]], ['L',0.68,0.82,palmL], ['R',0.68,0.82,palmR]], [0.1,0.6]),

  // Meeting the nose. Clear the crown with tucked heels and turn
  // through half a circle before setting the second hand down.
  pivot: move(1.02, -Math.PI, [
    key(0, [0,82,143], 79, 0, 0, [18,-10,-81,69,6,0], [-18,-10,-81,69,-6,0], [73,18,38], [-73,18,38]),
    key(0.16, [9,71,87], 66, 17, -11, [28,-18,-64,53,14,-2], [-24,-13,-71,61,-8,2], [38,-21,65], [-65,26,28]),
    key(0.32, [24,62,43], 54, 28, -14, [39,-21,-44,43,25,-6], [-36,-19,22,24,-18,7], [10,-48,38], [-68,31,16]),
    key(0.48, [15,51,4], 42, 21, -7, [41,-28,3,22,21,-5], [-49,-23,46,11,-24,7], [17,-50,24], [-61,19,27]),
    key(0.6, [5,32,-9], 40, 9, -6, [47,-29,11,16,19,-7], [-48,-27,15,6,-18,7], [19,-32,45], [-41,-7,51]),
    key(0.73, [0,0,0], 52, 0, 0, footL, footR, palmL, palmR),
    seated(0.88, 25),
  ], [['L',0.37,0.59,[19,-3,30]], ['L',0.71,0.85,palmL], ['R',0.71,0.85,palmR]], [0.08,0.64]),
};
export type Boarding = keyof typeof BOARDING;

// The impulse belongs to the simulation. Key only the push, flight and
// release here so she can open her wings during any of these jumps.
const origin: Vec3 = [0,0,0];
export const DISMOUNT = {
  // At speed she pushes through both hands and reaches out into a dive.
  leap: [
    seated(0, 37),
    key(0.14, origin, 61, 0, 0, [44,-30,1,9,14,-8], [-44,-30,1,9,-14,8], palmL, palmR),
    key(0.27, origin, 68, 0, 0, [41,-31,23,14,17,-3], [-41,-31,23,14,-17,3], [18,-23,35], [-18,-23,35]),
    key(0.47, origin, 45, 0, 0, [20,-57,-31,38,9,0], [-20,-57,-31,38,-9,0], [37,34,70], [-37,34,70]),
    key(0.72, origin, 36, 0, 0, [13,-67,-43,49,5,0], [-13,-67,-43,49,-5,0], [69,48,48], [-69,48,48]),
    key(1, origin, 16, 0, 0, [16,-75,-29,27,6,0], [-16,-75,-29,27,-6,0], [63,33,29], [-63,33,29]),
  ],
  // Throw the outer arm wide and clear the flank with the leading knee.
  side: [
    seated(0, 37),
    key(0.14, origin, 48, 15, -15, footL, [-44,-28,6,12,-13,5], [22,4,45], palmR),
    key(0.28, origin, 48, 26, -21, [53,-24,47,3,22,-9], [-39,-13,36,17,-16,2], [56,38,41], [-28,-19,35]),
    key(0.48, origin, 24, 33, -18, [33,-19,41,8,19,-4], [-27,-49,-28,53,-17,9], [61,63,31], [-42,11,-4]),
    key(0.71, origin, 11, 21, 4, [31,-45,33,7,16,-3], [-27,-64,-36,31,-12,5], [66,44,35], [-48,44,-28]),
    key(1, origin, 9, 6, 0, [20,-76,27,-3,6,0], [-18,-68,-29,32,-7,4], [52,27,19], [-49,22,8]),
  ],
  // Rock onto the heels, throw the arms up, then tuck to clear the rump.
  back: [
    seated(0, 37),
    key(0.14, origin, 46, 0, 0, footL, footR, palmL, palmR),
    key(0.31, origin, -4, 0, 0, [44,-31,8,3,14,-4], [-44,-31,8,3,-14,4], [36,29,56], [-36,29,56]),
    key(0.5, origin, -29, 0, 0, [21,-51,36,4,7,0], [-21,-51,36,4,-7,0], [33,86,18], [-33,86,18]),
    key(0.71, origin, -8, 0, 0, [16,-41,19,23,3,0], [-16,-41,19,23,-3,0], [66,60,12], [-66,60,12]),
    key(1, origin, 16, 0, 0, [15,-75,1,7,4,0], [-15,-71,14,7,-4,0], [56,27,32], [-56,27,32]),
  ],
};
export const JUMP_OFF_TIME = 0.72;
export type Dismount = keyof typeof DISMOUNT;
