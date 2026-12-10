import { describe, expect, it } from 'vitest';
import { LINE_PULL, TURN_LOAD, bendRadius, blockBelow, floorBelow, hitBlock, lineWidth, makeWorld, streamAt, updraftCentre, type UpdraftKind, type Vec3 } from '../src/world';
import { dot, len, world } from './helpers';

const KINDS: UpdraftKind[] = ['thermal', 'twister', 'column', 'pulse', 'ribbon', 'jet', 'rail', 'staircase'];

describe('makeWorld', () => {
  it('is the same world for the same seed, a different one for another', () => {
    const a = makeWorld(7), b = makeWorld(7), c = makeWorld(8);
    expect(JSON.stringify(a.updrafts.map((u) => [u.kind, u.x, u.z, u.height]))).toBe(JSON.stringify(b.updrafts.map((u) => [u.kind, u.x, u.z, u.height])));
    expect(JSON.stringify(a.blocks)).toBe(JSON.stringify(b.blocks));
    expect(JSON.stringify(a.blocks)).not.toBe(JSON.stringify(c.blocks));
  });

  it('has every kind of updraft, a tower to start on, and platforms to land on', () => {
    for (const k of KINDS) expect(world.updrafts.some((u) => u.kind === k), k).toBe(true);
    expect(world.blocks.some((b) => b.kind === 'tower')).toBe(true);
    expect(world.blocks.filter((b) => b.kind === 'platform').length).toBeGreaterThan(20);
    // (The spawn stands on something.)
    const s = world.spawn.pos;
    expect(floorBelow(world, s[0], s[1] + 0.5, s[2])).toBeCloseTo(s[1], 3);
  });

  it('has no numbers that are not numbers', () => {
    for (const u of world.updrafts) for (const l of u.lines) for (let i = 0; i < l.pts.length; i++) {
      expect([...l.pts[i], ...l.flow[i], l.heat[i]].every(Number.isFinite)).toBe(true);
    }
  });
});

describe('updraft lines', () => {
  it('every updraft has lines, each climbing all the way, inside its tube', () => {
    for (const u of world.updrafts) {
      expect(u.lines.length, u.kind).toBeGreaterThan(0);
      for (const l of u.lines) {
        expect(l.pts.length).toBe(l.flow.length);
        expect(l.pts.length).toBe(l.heat.length);
        expect(l.pts.length).toBe(l.power.length);
        for (let i = 1; i < l.pts.length; i++) expect(l.pts[i][1]).toBeGreaterThan(l.pts[i - 1][1]);
        for (const p of l.pts) {
          const [cx, cz] = updraftCentre(u, p[1]);
          expect(Math.hypot(p[0] - cx, p[2] - cz)).toBeLessThanOrEqual(u.radius * 1.05);
        }
      }
    }
  });

  it("a line's current runs along the line, and upward", () => {
    for (const u of world.updrafts) for (const l of u.lines.slice(0, 2)) {
      for (let i = 2; i < l.pts.length - 2; i += 5) {
        const a = l.pts[i - 1], b = l.pts[i + 1];
        const along: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const fl = l.flow[i];
        if (len(fl) < 1) continue; // (faded out at its ends)
        expect(fl[1], u.kind).toBeGreaterThan(0);
        expect(dot(along, fl) / (len(along) * len(fl)), u.kind).toBeGreaterThan(0.9);
      }
    }
  });
});

describe('streamAt', () => {
  const still: Vec3 = [0, 0, 0];

  it('is nothing in the still air away from every updraft', () => {
    const s = streamAt(world, 1e5, 300, 1e5, [10, 0, 40]);
    expect(s.accel).toEqual([0, 0, 0]);
    expect(s.updraft).toBeNull();
    expect(s.line).toBe(0);
  });

  it('is nothing inside an updraft\'s tube but away from its lines', () => {
    // (The cylinder has no force of its own: only the lines do.)
    let checked = 0;
    for (const u of world.updrafts.slice(0, 12)) {
      const y = u.height / 2, [cx, cz] = updraftCentre(u, y), w = lineWidth(u);
      // (Every line point near this height, of any updraft that could reach here.)
      const pts = world.updrafts.filter((v) => Math.hypot(v.x - u.x, v.z - u.z) < (v.radius + u.radius) * 2.5 + 400)
        .flatMap((v) => v.lines.flatMap((l) => l.pts.filter((p) => Math.abs(p[1] - y) < w * 6)));
      for (let a = 0; a < 6.28; a += 0.1) for (const k of [0.25, 0.5, 0.75]) {
        const x = cx + Math.cos(a) * u.radius * k, z = cz + Math.sin(a) * u.radius * k;
        if (Math.min(...pts.map((p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z))) < w * 4) continue;
        expect(len(streamAt(world, x, y, z, still).accel)).toBeLessThan(0.01);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('on a line, a body at rest is dragged the way the current runs', () => {
    for (const k of KINDS) {
      const u = world.updrafts.find((x) => x.kind === k)!, l = u.lines[0], i = Math.floor(l.pts.length / 2);
      const p = l.pts[i], fl = l.flow[i];
      const s = streamAt(world, p[0], p[1], p[2], still);
      expect(s.updraft, k).toBe(u);
      expect(s.line, k).toBeGreaterThan(0.9);
      expect(dot(s.accel, fl) / (len(s.accel) * len(fl)), k).toBeGreaterThan(0.95);
    }
  });

  it('on a line, a body already moving with the current feels nothing', () => {
    const u = world.updrafts.find((x) => x.kind === 'column')!, l = u.lines[0], i = Math.floor(l.pts.length / 2);
    const p = l.pts[i];
    expect(len(streamAt(world, p[0], p[1], p[2], l.flow[i]).accel)).toBeLessThan(1.5);
  });

  it('drags a body faster than the current back toward it (no runaway)', () => {
    const u = world.updrafts.find((x) => x.kind === 'jet')!, l = u.lines[0], i = Math.floor(l.pts.length / 2);
    const p = l.pts[i], fl = l.flow[i], fast: Vec3 = [fl[0] * 2, fl[1] * 2, fl[2] * 2];
    expect(dot(streamAt(world, p[0], p[1], p[2], fast).accel, fl)).toBeLessThan(0);
  });

  it('beside a line, draws a body moving with it toward its core, never harder than LINE_PULL', () => {
    const u = world.updrafts.find((x) => x.kind === 'staircase')!, l = u.lines[0], i = Math.floor(l.pts.length / 2);
    const p = l.pts[i], fl = l.flow[i];
    // (A step sideways, square to the line.)
    const side: Vec3 = [fl[2], 0, -fl[0]], sl = len(side), off = lineWidth(u) * 0.5;
    const q: Vec3 = [p[0] + (side[0] / sl) * off, p[1], p[2] + (side[2] / sl) * off];
    const a = streamAt(world, q[0], q[1], q[2], fl).accel;
    const toCore: Vec3 = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
    expect(dot(a, toCore)).toBeGreaterThan(0);
    expect(dot(a, toCore) / len(toCore)).toBeLessThanOrEqual(LINE_PULL);
  });

  it('eases in at the foot of a line and out at its top, to nothing at both ends, without slowing', () => {
    for (const u of world.updrafts) for (const l of u.lines) {
      const n = l.pts.length;
      expect(l.power[0], u.kind).toBe(0);
      expect(l.power[n - 1], u.kind).toBe(0);
      expect(Math.max(...l.power), u.kind).toBeGreaterThan(0.99);
      expect(len(l.flow[n - 1]), u.kind).toBeGreaterThan(40);
      // (No step anywhere along it, and none in how fast it changes either: gentlest right at the ends.)
      for (let i = 1; i < n; i++) expect(Math.abs(l.power[i] - l.power[i - 1]), u.kind).toBeLessThan(0.36);
      expect(l.power[1], u.kind).toBeLessThan(0.2);
      expect(l.power[n - 2], u.kind).toBeLessThan(0.08);
    }
  });

  it('what a line does to her changes smoothly as she flies out of its top', () => {
    for (const kind of KINDS) {
      const u = world.updrafts.find((x) => x.kind === kind)!, l = u.lines[0], n = l.pts.length;
      const only = { ...world, updrafts: [{ ...u, lines: [l] }] };
      // (Along the line and on out past its end, a metre at a time, moving slower than it.)
      const end = l.pts[n - 1], t = l.flow[n - 1], tl = len(t);
      let before: Vec3 | null = null, jump = 0, most = 0;
      for (let d = -800; d <= 30; d += 1) {
        let p: Vec3;
        if (d > 0) p = [end[0] + (t[0] / tl) * d, end[1] + (t[1] / tl) * d, end[2] + (t[2] / tl) * d];
        else {
          const back = -d / Math.hypot(...([0, 1, 2].map((c) => l.pts[n - 1][c] - l.pts[n - 2][c]))), i = Math.max(0, n - 1 - Math.ceil(back)), k = Math.ceil(back) - back;
          const a = l.pts[i], b = l.pts[Math.min(n - 1, i + 1)];
          p = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
        }
        const acc = streamAt(only, p[0], p[1], p[2], [t[0] * 0.5, t[1] * 0.5, t[2] * 0.5]).accel;
        if (before) jump = Math.max(jump, len([acc[0] - before[0], acc[1] - before[1], acc[2] - before[2]]));
        most = Math.max(most, len(acc));
        before = acc;
      }
      expect(most, kind).toBeGreaterThan(5);
      expect(before, kind).toEqual([0, 0, 0]);
      expect(jump, kind).toBeLessThan(most * 0.08);
    }
  });

  it('is a line, not a point: nothing past its ends, and its draw is square to it', () => {
    const u = world.updrafts.find((x) => x.kind === 'column')!, l = u.lines[0], n = l.pts.length;
    const only = { ...world, updrafts: [{ ...u, lines: [l] }] };
    const end = l.pts[n - 1], t = l.flow[n - 1], tl = len(t);
    const past: Vec3 = [end[0] + (t[0] / tl) * 8, end[1] + (t[1] / tl) * 8, end[2] + (t[2] / tl) * 8];
    expect(streamAt(only, past[0], past[1], past[2], still).accel).toEqual([0, 0, 0]);
    // (Beside the middle of it, moving with it: what's left is the draw, with nothing of it along the line.)
    const i = Math.floor(n / 2), p = l.pts[i], fl = l.flow[i];
    const a = streamAt(only, p[0] + 6, p[1], p[2] + 6, fl).accel;
    expect(len(a)).toBeGreaterThan(1);
    expect(Math.abs(dot(a, fl)) / (len(a) * len(fl))).toBeLessThan(0.2);
  });

  it('fades quickly away from a line', () => {
    const u = world.updrafts.find((x) => x.kind === 'rail')!, l = u.lines[0], i = Math.floor(l.pts.length / 2);
    const p = l.pts[i], w = lineWidth(u);
    let before = Infinity;
    for (const k of [0.5, 1, 1.5, 2]) {
      const near = streamAt({ ...world, updrafts: [{ ...u, lines: [l] }] }, p[0], p[1] - 0, p[2] + 0, still).line;
      const s = streamAt({ ...world, updrafts: [{ ...u, lines: [l] }] }, p[0] + l.flow[i][2] / len(l.flow[i]) * w * k, p[1], p[2] - l.flow[i][0] / len(l.flow[i]) * w * k, still);
      expect(s.line).toBeLessThan(near);
      expect(s.line).toBeLessThan(before);
      before = s.line;
    }
    expect(before).toBeLessThan(0.1);
  });
});

describe('blocks', () => {
  const w = { ...world, blocks: [{ kind: 'platform' as const, min: [-5, 90, -5] as Vec3, max: [5, 100, 5] as Vec3 }] };
  it('floorBelow finds the top under a point, the ground elsewhere and from underneath', () => {
    expect(floorBelow(w, 0, 150, 0)).toBe(100);
    expect(floorBelow(w, 20, 150, 0)).toBe(0);
    expect(floorBelow(w, 0, 50, 0)).toBe(0);
  });
  it('hitBlock is a sphere against the box', () => {
    expect(hitBlock(w, 0, 95, 0, 0.5)).not.toBeNull();
    expect(hitBlock(w, 5.3, 95, 0, 0.5)).not.toBeNull();
    expect(hitBlock(w, 5.6, 95, 0, 0.5)).toBeNull();
    expect(hitBlock(w, 0, 101, 0, 0.5)).toBeNull();
  });
  it('blockBelow names the block stood on', () => {
    expect(blockBelow(w, 0, 100, 0)?.kind).toBe('platform');
    expect(blockBelow(w, 30, 100, 0)).toBeNull();
  });
});

describe('no tight corners', () => {
  it('no line bends tighter than a flyer at its stream speed can be carried round', () => {
    for (const u of world.updrafts) for (const l of u.lines) {
      const speed = Math.max(...l.flow.map((f) => Math.hypot(f[0], f[1], f[2])));
      // (Its stream's nominal speed is at most 1/1.4 of its fastest point.)
      const tightest = (speed / 1.4) ** 2 / TURN_LOAD;
      for (let i = 1; i + 1 < l.pts.length; i++) expect(bendRadius(l.pts[i - 1], l.pts[i], l.pts[i + 1])).toBeGreaterThan(tightest * 0.95);
    }
  });
  it('still corkscrews: most lines go at least once round on the way up', () => {
    let round = 0, all = 0;
    for (const u of world.updrafts) if (u.kind !== 'rail' && u.kind !== 'jet') for (const l of u.lines) {
      let turned = 0;
      for (let i = 2; i < l.pts.length; i++) {
        const a = Math.atan2(l.pts[i - 1][0] - l.pts[i - 2][0], l.pts[i - 1][2] - l.pts[i - 2][2]), b = Math.atan2(l.pts[i][0] - l.pts[i - 1][0], l.pts[i][2] - l.pts[i - 1][2]);
        turned += Math.atan2(Math.sin(b - a), Math.cos(b - a));
      }
      all++; if (Math.abs(turned) > Math.PI * 2) round++;
    }
    expect(round / all).toBeGreaterThan(0.7);
  });
});
