import { describe, expect, it } from 'vitest';
import { BOTTOM, LINE_GRIP, LINE_PULL, TURN_LOAD, blockBelow, floorBelow, hitBlock, makeWorld, sampleUpdraft, streamAt, type UpdraftPoint, type UpdraftKind, type Vec3 } from '../src/world';
import { Flyer } from '../src/flight';
import { DT, dot, keys, len, run, world } from './helpers';

const KINDS: UpdraftKind[] = ['thermal', 'twister', 'column', 'pulse', 'ribbon', 'jet', 'rail', 'staircase'];

describe('no ground', () => {
  const sky = makeWorld();
  it('the world has a bottom in place of ground, and nothing under her there but a block is a floor', () => {
    expect(sky.bottom).toBe(BOTTOM);
    expect(floorBelow(sky, 3000.5, 500, 3000.5)).toBeLessThan(BOTTOM - 100);
    expect(floorBelow(sky, 0, 700, 0)).toBeCloseTo(600, 3);
    // (The rocks and the tower go down past it: no feet showing over the cloud.)
    expect(sky.blocks.some((b) => b.min[1] > BOTTOM && b.min[1] < 10)).toBe(false);
    expect(sky.blocks.filter((b) => b.min[1] < BOTTOM).length).toBeGreaterThan(100);
  });
  it('cloud lies over the whole bottom of it', () => {
    const low = sky.clouds.filter((c) => c.max[1] < 120);
    expect(low.length).toBeGreaterThan(2500);
    // (No stretch of it bare: a cloud within a couple of hundred metres of anywhere.)
    for (let x = -3900; x <= 3900; x += 650) for (let z = -3900; z <= 3900; z += 650) {
      expect(low.some((c) => x > c.min[0] - 150 && x < c.max[0] + 150 && z > c.min[2] - 150 && z < c.max[2] + 150), `${x},${z}`).toBe(true);
    }
  });
  it('fallen through it, she is lost: back where she last started, whole, and counted', () => {
    const f = new Flyer(sky);
    f.pos = [1500.5, BOTTOM + 30, 1500.5]; f.prevPos = [...f.pos]; f.vel = [0, -40, 0];
    (f as unknown as { mode: string }).mode = 'air';
    for (let k = 0; k < 240 && f.lost === 0; k++) f.step(keys(), DT);
    expect(f.lost).toBe(1);
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(sky.spawn.pos[1] + f.hip, 3);
  });
});

describe('makeWorld', () => {
  it('is the same world for the same seed, a different one for another', () => {
    const a = makeWorld(7), b = makeWorld(7), c = makeWorld(8);
    expect(JSON.stringify(a.updrafts)).toBe(JSON.stringify(b.updrafts));
    expect(JSON.stringify(a.blocks)).toBe(JSON.stringify(b.blocks));
    expect(JSON.stringify(a.blocks)).not.toBe(JSON.stringify(c.blocks));
  });

  it.each([undefined, 7, 48])('frames the skyline with lift reachable off the right of the starting roof (seed %s)', seed => {
    const map = makeWorld(seed, { ruins: true });
    const { yaw, pos: [, y] } = map.spawn;
    for (const { min, max, shape } of map.clouds) {
      if (shape !== 'heap' || min[1] > y || max[1] < y) continue;
      const x = (min[0] + max[0]) / 2, z = (min[2] + max[2]) / 2;
      const ahead = x * Math.sin(yaw) + z * Math.cos(yaw);
      const side = x * Math.cos(yaw) - z * Math.sin(yaw);
      if (ahead > 0 && ahead < 3800) expect(Math.abs(side)).toBeGreaterThan(0.7 * ahead);
    }

    // The wisps reach the rim, including where a spiral turns back in.
    const s = Math.sin(yaw), c = Math.cos(yaw);
    let opening = Infinity;
    for (const path of map.updrafts) for (const { pos: [x, h, z], width } of path.points) {
      const ahead = x * s + z * c;
      if (ahead > 0 && ahead < 2500 && Math.abs(h - y) < 0.5 * ahead) {
        opening = Math.min(opening, (Math.abs(x * c - z * s) - width) / ahead);
      }
    }
    expect(opening).toBeGreaterThan(0.25);

    // Aim at the first visible crossing at eye level, as a player would.
    const first = map.updrafts.find(u => u.crossing)!;
    const [x, , z] = first.points.find(p => p.pos[1] >= y)!.pos;
    const cameraYaw = Math.atan2(x, z);
    expect(Math.sin(cameraYaw - yaw)).toBeLessThan(-0.45);
    expect(Math.cos(cameraYaw - yaw)).toBeGreaterThan(0.75);
    // Keep collision for the first 450 m of the dive at any launch heading.
    const blocks = map.blocks.filter(b => [0, 2].every(axis => b.max[axis] > -450 && b.min[axis] < 450));
    const flyer = new Flyer({ ...map, blocks });
    // Inertia carries her past the core before her climb rate peaks.
    let strongest = 0, climb = 0;
    run(flyer, 14, (f, t) => {
      strongest = Math.max(strongest, streamAt(map, ...f.pos, f.vel).share);
      climb = Math.max(climb, f.vel[1]);
      return keys({ forward: t < 1.5, cameraYaw });
    });
    expect(flyer.lost).toBe(0);
    expect(strongest).toBeGreaterThan(0.85);
    expect(climb).toBeGreaterThan(5);
    run(flyer, 40, () => keys({ cameraYaw }), f => f.pos[1] > 1800);
    expect(flyer.pos[1]).toBeGreaterThan(1800);
  });

  it('steps up from the cloud sea to the distant banks north and south of the starting roof', () => {
    const map = makeWorld(undefined, { ruins: true });
    const banks = map.clouds.filter(b => b.shape === 'heap' && b.min[1] < 0 && b.max[1] > 300)
      .map(({ min, max }) => {
        const x = (min[0] + max[0]) / 2, z = (min[2] + max[2]) / 2;
        return { distance: Math.hypot(x, z), bearing: Math.atan2(x, z), top: max[1] };
      });
    for (const direction of [0, Math.PI]) {
      const group = banks.filter(b => b.distance < 4000 && Math.cos(b.bearing - direction) > 0.82);
      const peak = group.sort((a, b) => b.top - a.top)[0];
      expect(peak?.top).toBeGreaterThan(850);
      const layers = group.filter(b => b.distance < peak.distance - 400 && b.top < peak.top - 100);
      expect(layers.some(b => b.top < map.spawn.pos[1])).toBe(true);
      expect(layers.some(b => b.top > map.spawn.pos[1])).toBe(true);
    }
  });

  it('leaves gaps for the low sun over the starting district', () => {
    // Project cloud boxes towards -x onto a 2 km square at launch height. Even with
    // these conservative bounds, most of the square should still see the sun.
    const slope = Math.tan(8 * Math.PI / 180);
    const height = world.spawn.pos[1];
    let covered = 0, samples = 0;
    for (let x = -1000; x <= 1000; x += 250) for (let z = -1000; z <= 1000; z += 250) {
      samples++;
      if (world.clouds.some(({ min, max }) =>
        min[2] <= z && z <= max[2] && max[0] >= x &&
        min[1] <= height + (max[0] - x) * slope && max[1] >= height + Math.max(0, min[0] - x) * slope
      )) covered++;
    }
    expect(covered).toBeLessThan(samples / 2);
  });

  it('has every kind of updraft, a tower to start on, and no sky platforms', () => {
    for (const k of KINDS) expect(world.updrafts.some((u) => u.kind === k), k).toBe(true);
    expect(world.blocks.some((b) => b.kind === 'tower')).toBe(true);
    expect(world.blocks.filter((b) => b.kind === 'platform').length).toBe(0);
    // (The spawn stands on something.)
    const s = world.spawn.pos;
    expect(floorBelow(world, s[0], s[1] + 0.5, s[2])).toBeCloseTo(s[1], 3);
  });

  it('gives every updraft one ascending path of finite point values', () => {
    for (const u of world.updrafts) {
      expect(u).not.toHaveProperty('lines');
      expect(u.points.length).toBeGreaterThan(2);
      expect(u.points.every(({ pos, directionIntensity, width, rotationIntensity }, i) =>
        [...pos, directionIntensity, width, rotationIntensity].every(Number.isFinite)
        && directionIntensity > 0 && width > 0 && (!i || pos[1] > u.points[i - 1].pos[1]))).toBe(true);
    }
  });

  it('keeps every updraft core in the strong range, including the peaks and troughs of a pulse', () => {
    for (const u of world.updrafts) {
      const speeds = u.points.map(p => p.directionIntensity);
      const low = Math.min(...speeds), high = Math.max(...speeds);
      expect(low, u.kind).toBeGreaterThanOrEqual(80);
      expect(high, u.kind).toBeLessThanOrEqual(95);
      if (u.kind === 'pulse') expect(high - low).toBeGreaterThan(10);
    }
  });

  it('keeps bends wide enough for the cylinder and the rider', () => {
    for (const u of world.updrafts) {
      let load = 0, width = 0;
      for (let i = 0; i < u.points.length; i++) {
        const p = sampleUpdraft(u, i), c = len(p.curvature);
        load = Math.max(load, c * p.directionIntensity ** 2 * p.power);
        width = Math.max(width, c * p.width);
      }
      expect(load, u.kind).toBeLessThan(TURN_LOAD);
      expect(width, u.kind).toBeLessThan(1);
    }
  });

  it('keeps the winding paths of the spiral updrafts', () => {
    const spiral = world.updrafts.filter(u => u.kind !== 'jet' && u.kind !== 'rail');
    const turns = spiral.filter(u => {
      let turned = 0, last = 0;
      for (let i = 0; i < u.points.length; i++) {
        const t = sampleUpdraft(u, i).tangent, angle = Math.atan2(t[0], t[2]);
        if (i > 0) turned += Math.atan2(Math.sin(angle - last), Math.cos(angle - last));
        last = angle;
      }
      return Math.abs(turned) > Math.PI * 2;
    });
    expect(turns.length / spiral.length).toBeGreaterThan(0.7);
  });
});

describe('streamAt', () => {
  const still: Vec3 = [0, 0, 0];
  const point = (pos: Vec3, directionIntensity = 60, width = 100, rotationIntensity = 40) =>
    ({ pos, directionIntensity, width, rotationIntensity });
  const column = (...points: UpdraftPoint[]) => ({ ...world, updrafts: [{ kind: 'column' as const, points }] });
  const w = column(point([0, 0, 0]), point([0, 1000, 0]));

  it('carries the whole cross section, including the axis and gaps between visible strokes', () => {
    for (let a = 0; a < 2 * Math.PI; a += 0.37) for (const r of [0, 20, 40, 65, 80, 95]) {
      const s = streamAt(w, r * Math.cos(a), 500, r * Math.sin(a), still);
      expect(s.updraft).toBe(w.updrafts[0]);
      expect(s.lift).toBeGreaterThan(0);
      expect(s.accel[1]).toBeCloseTo(LINE_GRIP * s.lift);
    }
  });

  it('gives a crossing about the directional push of a single line', () => {
    // Integrate the axial acceleration at 60 m/s across a typical thermal and jet.
    // With one line isolated in the original wind field these averaged 42 and 60 m/s.
    for (const [speed, width, reference] of [[68, 80, 42], [150, 50, 60]]) {
      const path = column(point([0, 0, 0], speed, width), point([0, 1000, 0], speed, width));
      let impulse = 0;
      for (let x = -width; x <= width; x++) {
        impulse += streamAt(path, x, 500, 0, [60, 0, 0]).accel[1] / 60;
      }
      expect(impulse).toBeGreaterThan(0.8 * reference);
      expect(impulse).toBeLessThan(1.2 * reference);
    }
  });

  it('has no spin at the axis and weak spin near it, with opposite motion on opposite sides', () => {
    const at = (x: number) => streamAt(w, x, 500, 0, still);
    expect(at(0).accel).toEqual([0, LINE_GRIP * 60, 0]);
    expect(len(at(0).bend)).toBeCloseTo(0, 10);
    expect(at(60).accel[2]).toBeLessThan(0);
    expect(at(-60).accel[2]).toBeCloseTo(-at(60).accel[2]);
    expect(at(10).accel[2] / at(60).accel[2]).toBeLessThan(0.05);
    expect(at(10).lift).toBeGreaterThan(at(60).lift);
    expect(at(60).bend[0]).toBeLessThan(0);
  });

  it('interpolates speed, width and signed rotation from the points themselves', () => {
    const path = column(point([0, 0, 0], 40, 40, -60), point([0, 1000, 0], 80, 160, 60));
    const mid = sampleUpdraft(path.updrafts[0], 0.5);
    expect(mid).toMatchObject({ directionIntensity: 60, width: 100, rotationIntensity: 0 });
    const wind = (x: number, y: number) => streamAt(path, x, y, 0, still);
    expect(wind(0, 250).lift).toBeCloseTo(50);
    expect(wind(0, 750).lift).toBeCloseTo(70);
    expect(wind(90, 250).updraft).toBeNull();
    expect(wind(90, 750).lift).toBeGreaterThan(0);
    expect(wind(25, 250).accel[2]).toBeGreaterThan(0);
    expect(wind(25, 500).accel[2]).toBeCloseTo(0);
    expect(wind(25, 750).accel[2]).toBeLessThan(0);
  });

  it('measures width and rotates in the plane perpendicular to a slanted path', () => {
    const rail = column(point([0, 0, 0]), point([800, 600, 0]));
    // Offset by 70 m in the normal plane. At this height the horizontal offset exceeds 100 m.
    const s = streamAt(rail, 400 + 42, 300 - 56, 0, [48, 36, 0]);
    expect(s.line).toBeGreaterThan(0);
    expect(s.line).toBeLessThan(0.2);
    expect(s.accel[2]).toBeLessThan(0);
    expect(dot(s.accel, [0.8, 0.6, 0])).toBeCloseTo(0);
    expect(dot(s.accel, [0.6, -0.8, 0])).toBeCloseTo(-LINE_PULL * 0.7 * s.line);
    expect(streamAt(rail, 400 + 66, 300 - 88, 0, still).updraft).toBeNull();
  });

  it('fades smoothly to still air at the edge and beyond both ends', () => {
    const weights = [0, 15, 30, 50, 72, 80, 90, 99, 100].map(x => streamAt(w, x, 500, 0, still).line);
    expect(weights[0]).toBe(1);
    for (let i = 1; i < weights.length; i++) expect(weights[i]).toBeLessThan(weights[i - 1]);
    expect(weights.at(-1)).toBe(0);
    for (const [x, y] of [[100, 500], [1e5, 500], [0, -1], [0, 0], [0, 1000], [0, 1001]]) {
      const s = streamAt(w, x, y, 0, [10, 0, 40]);
      expect(s.accel).toEqual(still);
      expect(s.updraft).toBeNull();
    }
    expect(streamAt(w, 0, 25, 0, still).line).toBeCloseTo(0.5);
    expect(streamAt(w, 0, 937.5, 0, still).line).toBeCloseTo(0.5);
    expect(streamAt(w, 0, 990, 0, [0, 60, 0]).accel[1]).toBeCloseTo(0);
  });

  it('follows the tangent at each point, accelerates a slow rider and brakes a faster one', () => {
    for (const kind of KINDS) {
      const u = world.updrafts.find(x => x.kind === kind)!;
      const path = { ...world, updrafts: [u] };
      for (let i = 10; i < u.points.length - 15; i += 11) {
        const p = u.points[i], { tangent: t, power } = sampleUpdraft(u, i);
        const flow = t.map(k => k * p.directionIntensity) as Vec3;
        const at = (v: Vec3) => streamAt(path, ...p.pos, v);
        expect(dot(at(still).accel, t), kind).toBeCloseTo(LINE_GRIP * power * p.directionIntensity);
        expect(len(at(flow).accel), kind).toBeLessThan(1e-5);
        expect(dot(at(flow.map(x => 2 * x) as Vec3).accel, t), kind).toBeLessThan(0);
      }
    }
  });

  it('keeps the force and lean continuous through points and out of the top', () => {
    for (const kind of KINDS) {
      const u = world.updrafts.find(x => x.kind === kind)!, path = { ...world, updrafts: [u] };
      const at = (i: number) => {
        const { pos } = sampleUpdraft(u, i);
        return streamAt(path, pos[0] + 2, pos[1], pos[2], [0, 25, 0]);
      };
      for (let i = 1; i < u.points.length - 1; i += 3) {
        const a = at(i - 0.00001), b = at(i + 0.00001);
        for (const key of ['accel', 'bend'] as const) {
          expect(len(a[key].map((v, k) => v - b[key][k]) as Vec3), kind).toBeLessThan(0.01);
        }
      }
      const end = u.points.length - 1;
      expect(len(at(end - 0.05).accel)).toBeLessThan(0.1);
      expect(streamAt(path, ...u.points[end].pos, still).accel).toEqual(still);
    }
  });

  it('keeps overlapping winds from doubling the acceleration', () => {
    const both = { ...w, updrafts: [w.updrafts[0], { ...w.updrafts[0] }] };
    expect(streamAt(both, 30, 500, 0, still).accel).toEqual(streamAt(w, 30, 500, 0, still).accel);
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
