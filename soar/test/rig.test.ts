import { expect, it } from 'vitest';
import { blendPoses, type Joint, Pose, sampleClip, type Track } from '../../monet/src/rig';

const joints: Joint[] = [{ name: 'hips', parent: -1, t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }];

function sampler(track: Omit<Track, 'joint'>, loop = false) {
  const clip = { name: 'test', duration: track.times[track.times.length - 1], tracks: [{ ...track, joint: 0 }] };
  return (time: number) => sampleClip(clip, time, joints, new Pose(1), loop);
}

it('keeps the foot still during a plant and matches velocity across a looping seam', () => {
  const sample = sampler({
    path: 'translation', interp: 'SMOOTH', times: new Float32Array([0, 1, 2, 3, 4]),
    values: new Float32Array([1, 3, 0, 0, 1].flatMap(x => [x, 0, 0])),
  }, true);
  const x = (t: number) => sample(t).t[0];
  for (let i = 0; i <= 20; i++) expect(x(2 + i / 20)).toBe(0);
  const dt = 0.001;
  expect((x(0) - x(-dt)) / dt).toBeCloseTo((x(dt) - x(0)) / dt, 2);
  expect(x(0.5)).toBeGreaterThan(2);
  expect(x(1 - dt)).toBeCloseTo(3, 4);
});

it('follows the same rotation across sign changes and a full turn', () => {
  const spin = (flip: boolean) => sampler({
    path: 'rotation', interp: 'SMOOTH', times: new Float32Array([0, 1, 2, 3, 4]),
    values: new Float32Array([0, 1, 2, 3, 4].flatMap(i => {
      const half = i * Math.PI / 4, sign = flip && i % 2 ? -1 : 1;
      return [0, sign * Math.sin(half), 0, sign * Math.cos(half)];
    })),
  }, true);
  const a = spin(false), b = spin(true);
  for (let i = -10; i <= 50; i++) {
    const q = a(i / 10).r, p = b(i / 10).r;
    expect(Math.hypot(...p)).toBeCloseTo(1, 6);
    expect(Math.abs(q[1] * p[1] + q[3] * p[3])).toBeCloseTo(1, 6);
  }
  expect(a(-0.01).r[1]).toBeCloseTo(a(0.01).r[1], 5);
  expect(a(-0.01).r[1]).toBeGreaterThan(0.005);
});

it('scales glTF cubic tangents by the duration between keys', () => {
  const sample = sampler({
    path: 'translation', interp: 'CUBICSPLINE', times: new Float32Array([0, 2]),
    values: new Float32Array([0, 0, 2, -1, 1, 0].flatMap(x => [x, 0, 0])),
  });
  expect(sample(1).t[0]).toBeCloseTo(1.25);
});

it('keeps a trace of idle from reversing the turn between two strikes', () => {
  const idle = new Pose(1).rest(joints);
  const left = new Pose(1).rest(joints), right = new Pose(1).rest(joints);
  left.r.set([0, Math.sqrt(3) / 2, 0, 0.5]);
  right.r.set([0, -Math.sqrt(3) / 2, 0, 0.5]);
  const out = blendPoses(new Pose(1), [[idle, 0.001], [left, 0.5], [right, 0.5]]);
  expect(Math.abs(out.r[1])).toBeCloseTo(1, 5);
});
