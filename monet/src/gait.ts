import { Pose, sampleClip, worldMatrices, type Clip, type Joint } from './rig';

export interface Gaits { walk: number; run: number; sprint: number }

const clamp = (v: number) => Math.min(Math.max(v, 0), 1);

/** Set the pose weights and return the stride length, in the same units as height. */
export function blendGaits(st: Gaits & { idle: number; speed: number }, pace: Gaits, stride: Gaits, height: number) {
  const w = Math.min(st.speed / pace.walk, 1);
  const r = clamp((st.speed - pace.walk) / (pace.run - pace.walk));
  const sp = clamp((st.speed - pace.run) / (pace.sprint - pace.run));
  st.idle = 1 - w;
  st.walk = w * (1 - r);
  st.run = w * r * (1 - sp);
  st.sprint = w * r * sp;
  return w > 1e-3 ? ((stride.walk * st.walk + stride.run * st.run + stride.sprint * st.sprint) / w) * height : stride.walk * height;
}

/** How far a gait clip goes in one cycle, figure heights: how fast a planted foot slides back, times the cycle. */
export function measureStride(clip: Clip, joints: Joint[], height: number): number | null {
  const N = 96, d = clip.duration, pose = new Pose(joints.length), m = new Float32Array(joints.length * 16);
  const feet = ['footL', 'footR'].map((n) => joints.findIndex(j => j.name === n));
  if (feet.some(i => i < 0) || d <= 0) return null;
  const track = feet.map(() => [] as [number, number][]);
  for (let i = 0; i < N; i++) {
    worldMatrices(joints, sampleClip(clip, (i / N) * d, joints, pose), m);
    feet.forEach((j, k) => track[k].push([m[j * 16 + 13], m[j * 16 + 14]]));
  }
  let sum = 0, count = 0;
  const near = 0.012 * height;
  for (const t of track) {
    const low = Math.min(...t.map(([y]) => y));
    for (let i = 0; i < N; i++) {
      const a = t[i], b = t[(i + 1) % N];
      if (a[0] > low + near || b[0] > low + near) continue;
      sum += Math.abs(b[1] - a[1]);
      count++;
    }
  }
  return count < 3 || !sum ? null : ((sum / count) * N) / height;
}
