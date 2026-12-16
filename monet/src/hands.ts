import { qmul, type Joint, type Pose, type Quat } from './rig';

type V3 = [number, number, number];
type FingerPose = {
  curl: number; spread: number; flutter: number; time: number;
  /** Weight on the thumb, from free to supporting the palm. */
  plant?: boolean | number;
  /** Extra bend per finger from index to pinky in a loose grip. */
  curlStep?: number;
};
export const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
/** How far each finger fans out from the middle one as the hand spreads. */
const FAN: Record<string, number> = { thumb: 0, index: 1, middle: 0.15, ring: -0.6, pinky: -1.2 };
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const axisAngle = (axis: V3, angle: number): Quat => { const h = Math.sin(angle / 2); return [axis[0] * h, axis[1] * h, axis[2] * h, Math.cos(angle / 2)]; };
const norm = (v: V3): V3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/** Finger poses measured in the local frame of each of Fey's hands. */
export class Hands {
  readonly axes = new Map<string, { curl: V3; normal: V3; thumb: V3 }>();
  private index: Map<string, number>;

  constructor(joints: Joint[], index: Map<string, number>) {
    this.index = index;
    // Each hand's axes (her joints rest unturned, so they're the same in the hand's frame as in hers).
    for (const side of ['L', 'R']) {
      if (!index.has('middle1' + side)) continue;
      const t = (n: string) => joints[index.get(n + side)!].t;
      const along = norm(t('middle1'));
      const a = sub3(t('index1'), t('pinky1'));
      const across = norm(sub3(a, scale3(along, dot3(a, along))));
      // (Curling bends a finger toward the palm: about the knuckle line, the way that turns it toward the palm's side, down at rest.)
      let curl = across, normal = norm(cross3(along, across));
      if (normal[1] > 0) normal = scale3(normal, -1);
      if (dot3(cross3(curl, along), normal) < 0) curl = scale3(curl, -1);
      const thumbDir = norm(t('thumb2'));
      let thumb = norm(cross3(thumbDir, normal));
      if (dot3(cross3(thumb, thumbDir), along) < 0) thumb = scale3(thumb, -1);
      this.axes.set(side, { curl, normal, thumb });
    }
  }

  /** Her fingers: each finger curled (about its hand's knuckle line) and spread (about the palm), fluttering a little. */
  fingers(p: Pose, s: string, side: 1 | -1, h: FingerPose) {
    this.turnFingers(s, side, h, (name, q) => {
      const j = this.index.get(name);
      if (j !== undefined) p.r.set(q, j * 4);
    });
  }

  /** The same local rotations can be written straight to a clip as it bakes. */
  turnFingers(s: string, side: 1 | -1, h: FingerPose, turn: (name: string, q: Quat) => void) {
    const axes = this.axes.get(s);
    if (!axes) return;
    FINGERS.forEach((f, fi) => {
      for (let k = 1; k <= 3; k++) {
        const flutter = h.flutter * 0.03 * Math.sin(h.time * (6.3 + fi * 0.9) + k + fi * 1.7);
        let q: Quat;
        if (f === 'thumb') {
          // The thumb along the hand's side, curling in across the palm.
          // (Laid along the side of the hand, not sticking out.)
          const free = (0.3 + h.curl * 0.5) * (k === 1 ? 0.7 : 0.6);
          const curl = free + Number(h.plant ?? 0) * ([0.79, 0.32, 0][k - 1] - free);
          q = axisAngle(axes.thumb, curl + flutter * 0.5);
        } else {
          // Curled more at the middle joint, a little less at the tip; fanned out from the middle finger at the knuckle.
          const curl = (h.curl + (h.curlStep ?? 0) * (fi - 1) + flutter) * (k === 1 ? 0.8 : k === 2 ? 1.2 : 0.9);
          q = axisAngle(axes.curl, curl);
          if (k === 1) q = qmul(axisAngle(axes.normal, h.spread * FAN[f] * side), q);
        }
        turn(`${f}${k}${s}`, q);
      }
    });
  }
}
