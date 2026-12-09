import { describe, expect, it } from 'vitest';
import { RAG_POINTS, Ragdoll, type RagName } from '../src/ragdoll';
import type { Vec3, World } from '../src/world';
import { DT, STANCE, world } from './helpers';

const standing = (at: Vec3): Record<RagName, Vec3> => Object.fromEntries(RAG_POINTS.map((n) => [n, [STANCE[n][0] + at[0], STANCE[n][1] + at[1], STANCE[n][2] + at[2]] as Vec3])) as Record<RagName, Vec3>;
const dist = (r: Ragdoll, a: RagName, b: RagName) => Math.hypot(...r.points[a].p.map((v, i) => v - r.points[b].p[i]));
const BONES: [RagName, RagName][] = [['hips', 'chest'], ['chest', 'neck'], ['upperArmL', 'lowerArmL'], ['lowerArmL', 'handL'], ['upperLegR', 'lowerLegR'], ['lowerLegR', 'footR'], ['footL', 'toeL']];
const flat: World = { ...world, blocks: [], updrafts: [] };
const wall: World = { ...flat, blocks: [{ kind: 'rock', min: [-20, 0, 3], max: [20, 200, 10] }] };
const step = (r: Ragdoll, seconds: number, each?: () => void) => { for (let k = 0; k < seconds / DT; k++) { r.step(DT); each?.(); } };

describe('ragdoll', () => {
  it('falls, and carries the speed it was given', () => {
    const r = new Ragdoll(flat, standing([0, 500, 0]), [6, 0, 0], DT), y0 = r.centre[1];
    step(r, 1);
    expect(y0 - r.centre[1]).toBeGreaterThan(3.5);
    expect(y0 - r.centre[1]).toBeLessThan(5.2);
    expect(r.centre[0]).toBeGreaterThan(4);
  });

  it('keeps its bones their length through a hard hit', () => {
    const r = new Ragdoll(wall, standing([0, 50, 0]), [0, 0, 45], DT);
    const before = BONES.map(([a, b]) => dist(r, a, b));
    let worst = 0;
    step(r, 4, () => BONES.forEach(([a, b], i) => { worst = Math.max(worst, Math.abs(dist(r, a, b) / before[i] - 1)); }));
    expect(worst).toBeLessThan(0.25);
    BONES.forEach(([a, b], i) => expect(dist(r, a, b) / before[i]).toBeCloseTo(1, 1));
  });

  it('does not pass through the wall or the ground', () => {
    const r = new Ragdoll(wall, standing([0, 30, 0]), [0, 0, 45], DT);
    step(r, 6, () => {
      for (const n of RAG_POINTS) {
        const p = r.points[n].p;
        expect(p[1]).toBeGreaterThan(-0.05);
        expect(p[2]).toBeLessThan(3.5);
      }
    });
  });

  it('comes to rest on the ground', () => {
    const r = new Ragdoll(flat, standing([0, 4, 0]), [8, 0, 3], DT);
    step(r, 8);
    expect(r.speed(DT)).toBeLessThan(1.5);
    expect(r.centre[1]).toBeLessThan(0.6);
  });

  it('respects her joints: knees and elbows never bend backwards or fold flat', () => {
    const r = new Ragdoll(wall, standing([0, 20, 0]), [3, -5, 40], DT);
    const reach = (a: RagName, b: RagName, c: RagName) => dist(r, a, c) / (dist(r, a, b) + dist(r, b, c));
    let least = 1;
    step(r, 6, () => {
      for (const s of ['L', 'R'] as const) least = Math.min(least, reach(`upperLeg${s}`, `lowerLeg${s}`, `foot${s}`), reach(`upperArm${s}`, `lowerArm${s}`, `hand${s}`));
    });
    expect(least).toBeGreaterThan(0.3);
    expect([...RAG_POINTS].every((n) => r.points[n].p.every(Number.isFinite))).toBe(true);
  });

  it('nothing she does to herself moves her: in the air her middle falls as a stone would, whatever her limbs do', () => {
    // (Started bent out of her joints' range and spinning, so every limit and brace is at work.)
    const at = standing([0, 800, 0]);
    at.lowerLegL = [0.1, 800 - 0.4, -0.35]; at.footL = [0.1, 800 - 0.1, -0.6]; at.handR = [-0.3, 800.2, -0.3];
    const r = new Ragdoll(flat, at, [0, 0, 0], DT, [2, 3, 1]);
    const middle = () => { let m = 0; const c = [0, 0, 0]; for (const n of RAG_POINTS) { const pt = r.points[n]; m += 1 / pt.w; for (let i = 0; i < 3; i++) c[i] += pt.p[i] / pt.w; } return c.map((x) => x / m); };
    const c0 = middle();
    // (Its middle's own speed to begin with: the spin is about her hips, not her middle.)
    let m = 0; const v0 = [0, 0, 0];
    for (const n of RAG_POINTS) { const pt = r.points[n]; m += 1 / pt.w; for (let i = 0; i < 3; i++) v0[i] += (pt.p[i] - pt.prev[i]) / r.h / pt.w; }
    step(r, 1);
    const c1 = middle();
    // (Carried on at that, less a little for the air: not kicked about.)
    expect(Math.hypot(c1[0] - c0[0] - v0[0] / m, c1[2] - c0[2] - v0[2] / m)).toBeLessThan(0.06);
    expect(c0[1] - c1[1] + v0[1] / m).toBeGreaterThan(4.3);
    expect(c0[1] - c1[1] + v0[1] / m).toBeLessThan(4.95);
  });

  it('lying still, she stays put: she cannot twitch herself across the ground', () => {
    const r = new Ragdoll(flat, standing([0, 1.2, 0]), [0, 0, 0], DT);
    step(r, 6);
    const at = r.centre;
    let fastest = 0;
    step(r, 5, () => { fastest = Math.max(fastest, r.speed(DT)); });
    expect(fastest).toBeLessThan(0.3);
    expect(Math.hypot(r.centre[0] - at[0], r.centre[2] - at[2])).toBeLessThan(0.05);
  });

  it('skids to a stop from speed, not dead on the spot and not for ever', () => {
    const r = new Ragdoll(flat, standing([0, 1.5, 0]), [0, -3, 25], DT, [4, 0, 0]);
    step(r, 10);
    expect(r.centre[2]).toBeGreaterThan(4);
    expect(r.centre[2]).toBeLessThan(80);
    expect(r.speed(DT)).toBeLessThan(0.6);
  });

  it('given a spin, she tumbles', () => {
    const r = new Ragdoll(flat, standing([0, 600, 0]), [0, 0, 20], DT, [5, 0, 0]);
    const up = () => r.points.chest.p[1] - r.points.hips.p[1];
    let low = Infinity;
    step(r, 1.5, () => { low = Math.min(low, up()); });
    expect(low).toBeLessThan(-0.15);
  });

  it('falling, her hands and feet trail above her trunk', () => {
    const r = new Ragdoll(flat, standing([0, 2000, 0]), [0, -50, 0], DT);
    step(r, 2.5);
    const h = r.points.hips.p[1];
    expect((r.points.handL.p[1] + r.points.handR.p[1]) / 2).toBeGreaterThan(h + 0.2);
  });

  /** How far two bones' capsules overlap (m; 0 if apart): the closest approach of the segments, against their radii. */
  const overlap = (r: Ragdoll, A: [RagName, RagName, number], B: [RagName, RagName, number]) => {
    let least = Infinity;
    const a0 = r.points[A[0]].p, a1 = r.points[A[1]].p, b0 = r.points[B[0]].p, b1 = r.points[B[1]].p;
    for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) {
      const s = i / 10, t = j / 10;
      least = Math.min(least, Math.hypot(a0[0] + (a1[0] - a0[0]) * s - b0[0] - (b1[0] - b0[0]) * t, a0[1] + (a1[1] - a0[1]) * s - b0[1] - (b1[1] - b0[1]) * t, a0[2] + (a1[2] - a0[2]) * s - b0[2] - (b1[2] - b0[2]) * t));
    }
    return Math.max(0, A[2] + B[2] - least);
  };
  const TRUNK: [RagName, RagName, number] = ['hips', 'chest', 0.125], HEAD: [RagName, RagName, number] = ['head', 'crown', 0.105];
  const LIMBS = (['L', 'R'] as const).flatMap((s) => [
    [`lowerArm${s}`, `hand${s}`, 0.042], [`lowerLeg${s}`, `foot${s}`, 0.055], [`upperLeg${s}`, `lowerLeg${s}`, 0.068], [`upperArm${s}`, `lowerArm${s}`, 0.05],
  ] as [RagName, RagName, number][]);

  it('her limbs do not pass through her trunk, her head, or each other', () => {
    for (const [vel, spin] of [[[0, -5, 30], [6, 0, 0]], [[10, -20, 5], [0, 2, 5]], [[0, 0, 45], [3, 3, 0]]] as [Vec3, Vec3][]) {
      const r = new Ragdoll(wall, standing([0, 6, 0]), vel, DT, spin);
      let worst = 0, sum = 0, n = 0;
      step(r, 6, () => {
        for (let i = 0; i < LIMBS.length; i++) {
          const o = [overlap(r, LIMBS[i], TRUNK), overlap(r, LIMBS[i], HEAD), ...LIMBS.slice(i + 1).filter((b) => b[0] !== LIMBS[i][1] && b[1] !== LIMBS[i][0] && b[0] !== LIMBS[i][0]).map((b) => overlap(r, LIMBS[i], b))];
          // (A thigh and an upper arm start at the trunk: only their far halves could be said to pass through it.)
          const m = Math.max(...(LIMBS[i][0].startsWith('upper') ? o.slice(1) : o));
          worst = Math.max(worst, m); sum += m; n++;
        }
      });
      // (Never deep, and hardly ever at all.)
      expect(worst).toBeLessThan(0.07);
      expect(sum / n).toBeLessThan(0.004);
    }
  });

  it('a fall has a shape: flung loose, then tucked while she tumbles, then let go', () => {
    const r = new Ragdoll(flat, standing([0, 3, 0]), [0, -4, 28], DT, [5, 0, 0]);
    const knees = () => (dist(r, 'chest', 'lowerLegL') + dist(r, 'chest', 'lowerLegR')) / 2;
    const hands = () => (dist(r, 'head', 'handL') + dist(r, 'head', 'handR')) / 2;
    const open = knees(), reach = hands();
    step(r, 0.1);
    expect(r.tuck).toBe(0);
    let most = 0, tight = Infinity, near = Infinity;
    step(r, 1.6, () => { most = Math.max(most, r.tuck); tight = Math.min(tight, knees()); near = Math.min(near, hands()); });
    expect(most).toBeGreaterThan(0.8);
    expect(tight).toBeLessThan(open * 0.85);
    expect(near).toBeLessThan(reach * 0.6);
    step(r, 9);
    expect(r.tuck).toBeLessThan(0.05);
    expect(r.speed(DT)).toBeLessThan(0.6);
  });

  it('tucking is her own doing: it does not move her middle', () => {
    const r = new Ragdoll(flat, standing([0, 900, 0]), [0, 0, 0], DT);
    r.tuck = 1;
    const mid = () => { let m = 0, x = 0, z = 0; for (const n of RAG_POINTS) { const pt = r.points[n]; m += 1 / pt.w; x += pt.p[0] / pt.w; z += pt.p[2] / pt.w; } return [x / m, z / m]; };
    const a = mid();
    step(r, 1.2, () => { r.tuck = 1; });
    const b = mid();
    expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeLessThan(0.03);
    expect(dist(r, 'chest', 'lowerLegL')).toBeLessThan(0.6);
  });

  it('she ends sprawled on the ground: no feet, hands or elbows left in the air', () => {
    for (const [vel, spin] of [[[35, -26, 20], [3, 0, 0]], [[0, -30, 12], [-2, 1, 0]], [[-10, -8, 45], [6, 0, 2]], [[5, -40, 0], [0, 0, 0]]] as [Vec3, Vec3][]) {
      const r = new Ragdoll(flat, standing([0, 5, 0]), vel, DT, spin);
      step(r, 10);
      expect(r.speed(DT)).toBeLessThan(0.4);
      for (const s of ['L', 'R'] as const) {
        for (const n of [`foot${s}`, `toe${s}`, `hand${s}`, `lowerArm${s}`] as RagName[]) expect(r.points[n].p[1], n).toBeLessThan(0.38);
        // (On her back, a knee can stay up, its foot on the ground.)
        expect(r.points[`lowerLeg${s}`].p[1]).toBeLessThan(0.5);
      }
      expect(r.points.head.p[1]).toBeLessThan(0.4);
    }
  });

  it('does not bounce: after a hard landing her hips never come back up off the ground', () => {
    for (const [vel, spin] of [[[5, -40, 0], [0, 0, 0]], [[0, -30, 12], [-2, 1, 0]], [[-10, -8, 45], [6, 0, 2]], [[35, -26, 20], [3, 0, 0]]] as [Vec3, Vec3][]) {
      const r = new Ragdoll(flat, standing([0, 5, 0]), vel, DT, spin);
      step(r, 0.6);
      let top = 0;
      step(r, 9, () => { top = Math.max(top, r.points.hips.p[1]); });
      expect(top).toBeLessThan(0.8);
      // (But she does carry on along the ground from a fast, shallow hit.)
      if (vel[2] > 40) expect(Math.hypot(r.centre[0], r.centre[2])).toBeGreaterThan(8);
    }
  });
});
