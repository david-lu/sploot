import { beforeAll, describe, expect, it } from 'vitest';
import { Ragdoll, RAG_POINTS, carried, ragdollReady, type RagName } from '../src/ragdoll';
import type { Vec3, World } from '../src/world';
import { DT, STANCE, world } from './helpers';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const deg = (r: number) => (r * 180) / Math.PI;
const between = (a: Vec3, b: Vec3) => deg(Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))));
const asin = (x: number) => deg(Math.asin(Math.max(-1, Math.min(1, x))));

/**
 * Crash her forty ways (into a wall, onto the ground, at all speeds and
 * spins) and measure every joint, every step, against what a body's can do.
 */
function audit(slack: number) {
  const W: World = { ...world, updrafts: [], blocks: [{ kind: 'rock', min: [-20, 0, 14], max: [20, 200, 20] }] };
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const st: Record<string, { lo: number; hi: number; min: number; max: number; bad: number; far: number; n: number }> = {};
  const rec = (k: string, v: number, lo: number, hi: number) => {
    const s = (st[k] ??= { lo, hi, max: -1e9, min: 1e9, bad: 0, far: 0, n: 0 });
    s.max = Math.max(s.max, v); s.min = Math.min(s.min, v); s.n++;
    if (v < lo - slack || v > hi + slack) s.bad++;
    if (v < lo - 40 || v > hi + 40) s.far++;
  };
  for (let run = 0; run < 40; run++) {
    const vel: Vec3 = [(rnd() - 0.5) * 40, -5 - rnd() * 35, 10 + rnd() * 60], spin: Vec3 = [(rnd() - 0.3) * 8, (rnd() - 0.5) * 4, (rnd() - 0.5) * 6];
    const h = 2 + rnd() * 10;
    const at = Object.fromEntries(RAG_POINTS.map((n) => [n, [STANCE[n][0], STANCE[n][1] + h, STANCE[n][2]] as Vec3])) as Record<RagName, Vec3>;
    const r = new Ragdoll(W, at, vel, DT, spin), P = (n: RagName) => r.points[n].p;
    const bones = ([['upperLegL', 'lowerLegL'], ['lowerLegR', 'footR'], ['upperArmL', 'lowerArmL'], ['lowerArmR', 'handR'], ['hips', 'chest']] as [RagName, RagName][]).map(([a, b]) => [a, b, Math.hypot(...sub(P(a), P(b)))] as const);
    for (let k = 0; k < 120 * 6; k++) {
      r.step(DT);
      const up = unit(sub(P('chest'), P('hips')));
      const l0 = sub(P('upperArmL'), P('upperArmR')), l1 = sub(P('upperLegL'), P('upperLegR'));
      let left: Vec3 = [l0[0] + l1[0], l0[1] + l1[1], l0[2] + l1[2]];
      left = unit(sub(left, [up[0] * dot(left, up), up[1] * dot(left, up), up[2] * dot(left, up)]));
      const front = cross(left, up), down: Vec3 = [-up[0], -up[1], -up[2]];
      for (const s of ['L', 'R'] as const) {
        const side = s === 'L' ? 1 : -1;
        const thigh = unit(sub(P(`lowerLeg${s}`), P(`upperLeg${s}`))), shin = unit(sub(P(`foot${s}`), P(`lowerLeg${s}`)));
        const kf = r.kneeFront(s), kAxis = cross(kf, thigh);
        // The knee: how far it's bent, backwards (+) or the wrong way (-); and sideways, out of its hinge.
        rec('knee bend', deg(Math.atan2(-dot(shin, kf), dot(shin, thigh))), 0, 138);
        rec('knee sideways', asin(dot(shin, kAxis)), 0, 0);
        // The hip: forward (+) and back, out (+) and across, and the thigh's twist.
        rec('hip forward', deg(Math.atan2(dot(thigh, front), dot(thigh, down))), -20, 120);
        // (Out to the side goes further with the thigh drawn up, as a hip's does.)
        rec('hip out', asin(dot(thigh, left) * side), -25, 60);
        const usual = carried(down, thigh, left);
        // (The engine limits a hip about each of its axes; measured this way, as swing then twist, a deep bend lets a little more through.)
        rec('hip twist', deg(Math.atan2(dot(cross(usual, kAxis), thigh), dot(usual, kAxis))), -50, 50);
        rec('ankle', between(shin, sub(P(`toe${s}`), P(`foot${s}`))), 38, 116);
        rec('foot sideways', asin(dot(unit(sub(P(`toe${s}`), P(`foot${s}`))), kAxis)), -55, 55);
        const upper = unit(sub(P(`lowerArm${s}`), P(`upperArm${s}`))), fore = unit(sub(P(`hand${s}`), P(`lowerArm${s}`)));
        const eb = r.elbowBack(s), eAxis = cross(upper, eb);
        rec('elbow bend', deg(Math.atan2(-dot(fore, eb), dot(fore, upper))), 0, 143);
        rec('elbow sideways', asin(dot(fore, eAxis)), 0, 0);
      }
      rec('waist', between(up, sub(P('neck'), P('chest'))), 0, 40);
      rec('head from her chest', between(sub(P('neck'), P('chest')), sub(P('crown'), P('neck'))), 0, 45);
      for (const [a, b, l] of bones) rec('joint gap (cm)', (Math.hypot(...sub(P(a), P(b))) - l) * 100, 0, 0);
      for (const n of RAG_POINTS) rec('height over the ground (cm)', P(n)[1] * 100, 0, 1e9);
    }
  }
  return st;
}

describe('ragdoll joints, crashed forty ways', () => {
  let st: ReturnType<typeof audit>;
  beforeAll(async () => { await ragdollReady; st = audit(10); });
  const row = (k: string) => `${k}: ${st[k].min.toFixed(0)} to ${st[k].max.toFixed(0)} (allowed ${st[k].lo} to ${st[k].hi}), ${((st[k].bad / st[k].n) * 100).toFixed(2)}% of steps more than 10 outside, ${st[k].far} steps of ${st[k].n} more than 40`;

  it('every joint stays in its range, in all but one step in a hundred', () => {
    const out = Object.keys(st).filter((k) => st[k].bad / st[k].n > 0.01).map(row);
    expect(out).toEqual([]);
  });

  it('and hardly ever far outside it: a step or two in a thousand, in the moment of a hard hit', () => {
    const far = Object.keys(st).filter((k) => !k.startsWith('height') && st[k].far / st[k].n > 0.001).map(row);
    expect(far).toEqual([]);
  });
});
