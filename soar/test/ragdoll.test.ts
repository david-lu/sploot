import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { RAG_POINTS, Ragdoll, ragdollReady, type RagName } from '../src/ragdoll';
import { CitySolid } from '../src/solid';
import type { Vec3, World } from '../src/world';
import { DT, STANCE, world } from './helpers';

const standing = (at: Vec3): Record<RagName, Vec3> => Object.fromEntries(RAG_POINTS.map((n) => [n, [STANCE[n][0] + at[0], STANCE[n][1] + at[1], STANCE[n][2] + at[2]] as Vec3])) as Record<RagName, Vec3>;
const dist = (r: Ragdoll, a: RagName, b: RagName) => Math.hypot(...r.points[a].p.map((v, i) => v - r.points[b].p[i]));
const BONES: [RagName, RagName][] = [['hips', 'chest'], ['chest', 'neck'], ['upperArmL', 'lowerArmL'], ['lowerArmL', 'handL'], ['upperLegR', 'lowerLegR'], ['lowerLegR', 'footR'], ['footL', 'toeL'], ['hips', 'upperLegL'], ['chest', 'upperArmR']];
const flat: World = { ...world, blocks: [], updrafts: [] };
const wall: World = { ...flat, blocks: [{ kind: 'rock', min: [-20, 0, 3], max: [20, 200, 10] }] };
const step = (r: Ragdoll, seconds: number, each?: () => void) => { for (let k = 0; k < seconds / DT; k++) { r.step(DT); each?.(); } };
const CRASHES: [Vec3, Vec3][] = [[[35, -26, 20], [3, 0, 0]], [[0, -30, 12], [-2, 1, 0]], [[-10, -8, 45], [6, 0, 2]], [[5, -40, 0], [0, 0, 0]], [[0, -10, 100], [5, 0, 0]]];

beforeAll(() => ragdollReady);

describe('ragdoll', () => {
  it('falls, and carries the speed it was given', () => {
    const r = new Ragdoll(flat, standing([0, 500, 0]), [6, 0, 0], DT), y0 = r.centre[1];
    step(r, 1);
    expect(y0 - r.centre[1]).toBeGreaterThan(3.5);
    expect(y0 - r.centre[1]).toBeLessThan(5.2);
    expect(r.centre[0]).toBeGreaterThan(4);
  });

  it('says what she hits, for the sound of it: a hard hit and a few knocks as she comes down, not a clatter, and nothing in open air', () => {
    // Into the wall at 45 m/s, then down it to the ground.
    const r = new Ragdoll(wall, standing([0, 3, 0]), [0, 0, 45], DT);
    const losses: number[] = [];
    step(r, 4, () => losses.push(...r.impacts.map((h) => h.loss)));
    expect(Math.max(...losses)).toBeGreaterThan(15);
    expect(losses.length).toBeGreaterThan(3);
    expect(losses.length).toBeLessThan(80);
    // Falling through open air, nothing.
    const free = new Ragdoll(flat, standing([0, 500, 0]), [6, 0, 0], DT);
    let heard = 0;
    step(free, 2, () => { heard += free.impacts.length; });
    expect(heard).toBe(0);
  });

  it('holds together through a hard hit: her joints stay joined', () => {
    const r = new Ragdoll(wall, standing([0, 50, 0]), [0, 0, 45], DT);
    const before = BONES.map(([a, b]) => dist(r, a, b));
    let worst = 0;
    step(r, 4, () => BONES.forEach(([a, b], i) => { worst = Math.max(worst, Math.abs(dist(r, a, b) - before[i])); }));
    // (A few centimetres' give at the moment of the hit, no more.)
    expect(worst).toBeLessThan(0.12);
    BONES.forEach(([a, b], i) => expect(dist(r, a, b)).toBeCloseTo(before[i], 1));
  });

  it('does not pass through the wall or the ground', () => {
    const r = new Ragdoll(wall, standing([0, 30, 0]), [0, 0, 45], DT);
    step(r, 6, () => {
      for (const n of RAG_POINTS) {
        const p = r.points[n].p;
        expect(p[1], n).toBeGreaterThan(-0.05);
        expect(p[2], n).toBeLessThan(3.1);
      }
    });
  });

  it('settles on top of rooftop cargo and falls when the cargo is removed', () => {
    const solid = new CitySolid([]);
    onTestFinished(() => solid.rapier.free());
    const remove = solid.addRoofProp([0, 10, 0], [8, 2, 8], Math.PI / 4);
    solid.focus([0, 14, 0]);
    const r = new Ragdoll({ ...flat, solid }, standing([0, 14, 0]), [0, -2, 0], DT, [1, 0, 0]);
    step(r, 2);
    for (const n of RAG_POINTS) expect(r.points[n].p[1], n).toBeGreaterThan(11.97);
    expect(r.centre[1]).toBeLessThan(12.5);
    remove();
    step(r, 1);
    expect(r.centre[1]).toBeLessThan(10);
  });

  it.each([35, 60, 100])('stops the whole body at a thin, rotated rooftop prop at %i m/s', speed => {
    const solid = new CitySolid([]);
    onTestFinished(() => solid.rapier.free());
    const yaw = Math.PI / 6, x = Math.sin(yaw), z = Math.cos(yaw);
    solid.addRoofProp([3 * x, 0, 3 * z], [12, 10, 0.1], yaw);
    solid.focus([0, 5, 0]);
    const r = new Ragdoll({ ...flat, solid }, standing([0, 5, 0]), [speed * x, 0, speed * z], DT);
    let furthest = 0;
    step(r, 0.4, () => {
      for (const n of RAG_POINTS) {
        const [px, , pz] = r.points[n].p;
        furthest = Math.max(furthest, px * x + pz * z);
      }
    });
    expect(furthest).toBeLessThan(3.05);
  });

  it('comes to rest, and stays there', () => {
    for (const [vel, spin] of CRASHES) {
      const r = new Ragdoll(flat, standing([0, 5, 0]), vel, DT, spin);
      step(r, 10);
      expect(r.speed()).toBeLessThan(0.3);
      const at = r.centre;
      step(r, 3);
      expect(Math.hypot(r.centre[0] - at[0], r.centre[2] - at[2])).toBeLessThan(0.05);
    }
  });

  it('does not bounce: after a steep landing her hips never come back up off the ground', () => {
    for (const [vel, spin] of CRASHES) {
      const r = new Ragdoll(flat, standing([0, 5, 0]), vel, DT, spin);
      step(r, 0.6);
      let top = 0;
      step(r, 8, () => { top = Math.max(top, r.points.hips.p[1]); });
      // (Dropped steeply, she stays down. Hitting fast and shallow she tumbles end over end, as a body does, and carries on along the ground.)
      expect(top).toBeLessThan(Math.hypot(vel[0], vel[2]) > 30 ? 4 : 0.9);
      if (vel[2] > 40) expect(Math.hypot(r.centre[0], r.centre[2])).toBeGreaterThan(8);
    }
  });

  it('limp in the air, her middle falls as a stone would', () => {
    const r = new Ragdoll(flat, standing([0, 900, 0]), [0, 0, 0], DT, [1, 1, 0.5]);
    const a = r.middle;
    let was = r.middle, v0: Vec3 = [0, 0, 0];
    step(r, DT * 1.5, () => { const m = r.middle; v0 = [(m[0] - was[0]) / DT, 0, (m[2] - was[2]) / DT]; was = m; });
    step(r, 1.2);
    const b = r.middle;
    // (Carried on at the speed its middle began with, nothing more.)
    expect(Math.hypot(b[0] - a[0] - v0[0] * 1.2, b[2] - a[2] - v0[2] * 1.2)).toBeLessThan(0.12);
    expect(a[1] - b[1]).toBeGreaterThan(6);
  });

  it('given a spin, she tumbles', () => {
    const r = new Ragdoll(flat, standing([0, 600, 0]), [0, 0, 20], DT, [5, 0, 0]);
    const up = () => r.points.chest.p[1] - r.points.hips.p[1];
    let low = Infinity;
    step(r, 1.5, () => { low = Math.min(low, up()); });
    expect(low).toBeLessThan(-0.15);
  });

  /** How far two bones' capsules overlap (m; 0 if apart). */
  const overlap = (r: Ragdoll, A: [RagName, RagName, number], B: [RagName, RagName, number]) => {
    let least = Infinity;
    const a0 = r.points[A[0]].p, a1 = r.points[A[1]].p, b0 = r.points[B[0]].p, b1 = r.points[B[1]].p;
    for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) {
      const s = i / 10, t = j / 10;
      least = Math.min(least, Math.hypot(a0[0] + (a1[0] - a0[0]) * s - b0[0] - (b1[0] - b0[0]) * t, a0[1] + (a1[1] - a0[1]) * s - b0[1] - (b1[1] - b0[1]) * t, a0[2] + (a1[2] - a0[2]) * s - b0[2] - (b1[2] - b0[2]) * t));
    }
    return Math.max(0, A[2] + B[2] - least);
  };
  const TRUNK: [RagName, RagName, number] = ['hips', 'chest', 0.11];
  const LIMBS = (['L', 'R'] as const).flatMap((s) => [
    [`lowerArm${s}`, `hand${s}`, 0.042], [`lowerLeg${s}`, `foot${s}`, 0.055], [`upperLeg${s}`, `lowerLeg${s}`, 0.07], [`upperArm${s}`, `lowerArm${s}`, 0.048],
  ] as [RagName, RagName, number][]);

  it('her limbs do not pass through her trunk or each other', () => {
    for (const [vel, spin] of CRASHES.slice(0, 3)) {
      const r = new Ragdoll(wall, standing([0, 6, 0]), vel, DT, spin);
      let worst = 0, sum = 0, n = 0;
      step(r, 6, () => {
        for (let i = 0; i < LIMBS.length; i++) {
          const o = [overlap(r, LIMBS[i], TRUNK), ...LIMBS.slice(i + 1).filter((b) => b[0] !== LIMBS[i][1] && b[1] !== LIMBS[i][0] && b[0] !== LIMBS[i][0]).map((b) => overlap(r, LIMBS[i], b))];
          // (A thigh and an upper arm start at the trunk: only the rest could be said to pass through it.)
          const m = Math.max(0, ...(LIMBS[i][0].startsWith('upper') ? o.slice(1) : o));
          worst = Math.max(worst, m); sum += m; n++;
        }
      });
      expect(worst).toBeLessThan(0.08);
      expect(sum / n).toBeLessThan(0.004);
    }
  });

  it('a crash is limp: she never curls up, and comes to rest', () => {
    const r = new Ragdoll(flat, standing([0, 3, 0]), [0, -4, 28], DT, [5, 0, 0]);
    const knees = () => (dist(r, 'chest', 'lowerLegL') + dist(r, 'chest', 'lowerLegR')) / 2;
    const open = knees();
    let tight = Infinity;
    step(r, 1.6, () => { tight = Math.min(tight, knees()); });
    // (Not drawn in: no knees pulled up to her chest.)
    expect(tight).toBeGreaterThan(open * 0.75);
    step(r, 9);
    expect(r.speed()).toBeLessThan(0.3);
  });

  it('she ends sprawled on the ground: no feet, hands or elbows left in the air', () => {
    for (const [vel, spin] of CRASHES) {
      const r = new Ragdoll(flat, standing([0, 5, 0]), vel, DT, spin);
      step(r, 10);
      for (const s of ['L', 'R'] as const) {
        for (const n of [`foot${s}`, `toe${s}`, `hand${s}`, `lowerArm${s}`] as RagName[]) expect(r.points[n].p[1], n).toBeLessThan(0.42);
        // (On her back, a knee can stay up, its foot on the ground.)
        expect(r.points[`lowerLeg${s}`].p[1]).toBeLessThan(0.5);
      }
      expect(r.points.head.p[1]).toBeLessThan(0.4);
    }
  });
});

describe('drawn between steps', () => {
  beforeAll(() => ragdollReady);
  it('is where the last step left her at 1, where the one before did at 0, and between them between', () => {
    const r = new Ragdoll(flat, standing([0, 40, 0]), [30, 0, 0], DT, [0, 0, 4]);
    for (let i = 0; i < 30; i++) r.step(DT);
    const before = r.centre, turnBefore = r.turned('chest');
    r.step(DT);
    const after = r.centre;
    expect(r.centreAt(1)).toEqual(after);
    r.centreAt(0).forEach((v, i) => expect(v).toBeCloseTo(before[i], 5));
    r.centreAt(0.5).forEach((v, i) => expect(v).toBeCloseTo((before[i] + after[i]) / 2, 5));
    r.turnedAt('chest', 0).forEach((v, i) => expect(v).toBeCloseTo(turnBefore[i], 5));
    expect(r.turnedAt('chest', 1)).toEqual(r.turned('chest'));
    expect(Math.hypot(...r.turnedAt('chest', 0.5))).toBeCloseTo(1, 6);
    r.dispose();
  });
  it('moves evenly however the frames fall across the steps', () => {
    // (Frames at 50 a second over steps at 120: a different number of steps each frame.)
    const r = new Ragdoll(flat, standing([0, 300, 0]), [40, 0, 0], DT);
    let acc = 0; const xs: number[] = [];
    for (let f = 0; f < 60; f++) {
      acc += 1 / 50;
      while (acc >= DT) { r.step(DT); acc -= DT; }
      xs.push(r.centreAt(acc / DT)[0]);
    }
    // (Undrawn-between, she'd move 2 steps' worth one frame and 3 the next: a third of a metre's judder at this speed.)
    const moved = xs.slice(1).map((x, i) => x - xs[i]);
    for (let i = 5; i + 1 < moved.length; i++) expect(Math.abs(moved[i + 1] - moved[i])).toBeLessThan(0.03);
    r.dispose();
  });
});
