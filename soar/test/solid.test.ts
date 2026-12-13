import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { chaseAimHeight, keepCameraClear } from '../src/camera';
import { HERO_HEIGHT } from '../src/figureSize';
import { CitySolid, type SolidPiece } from '../src/solid';
import { Flyer } from '../src/flight';
import { Ragdoll, ragdollReady } from '../src/ragdoll';
import { Gunners, blocked as sightBlocked } from '../src/npcs';
import { floorBelow, hitBlock, type Vec3, type World } from '../src/world';
import { DT, STANCE, flying, keys, run, world } from './helpers';

/** A hollow box of walls (two triangles a face), as a storey's would be: 20 m square, from y0 to y1, at (cx, cz). */
function box(cx: number, cz: number, y0: number, y1: number, half = 10): SolidPiece {
  const v: number[] = [], idx: number[] = [];
  for (const y of [y0, y1]) for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) v.push(cx + x * half, y, cz + z * half);
  for (const [a, b, c, d] of [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) idx.push(a, b, c, a, c, d);
  return { centre: [cx, (y0 + y1) / 2, cz], reach: Math.hypot(half, half, (y1 - y0) / 2), mesh: () => ({ vertices: new Float32Array(v), indices: new Uint32Array(idx) }) };
}

describe('chase camera clearance', () => {
  beforeAll(async () => { await CitySolid.ready; });
  const target = new Vector3(0, 101.45, 0);
  function rooftop(...pieces: SolidPiece[]) {
    const solid = new CitySolid([box(0, 0, 99.9, 100), ...pieces]);
    solid.focus([0, 101, 0], true);
    return { ...world, blocks: [], solid };
  }

  it('catches a tilt through an entire thin roof in one frame, even before touchdown', () => {
    const eye = new Vector3(0, 103, -4).lerp(new Vector3(0, 85, -6), 0.85);
    keepCameraClear(rooftop(), target, eye);
    expect(eye.y).toBeCloseTo(100.4, 3);
    expect(eye.z).toBeCloseTo(-5.7);
  });

  it('keeps her footing as the minimum even beyond the platform edge, only while grounded', () => {
    const w: World = { ...world, blocks: [{ kind: 'platform', min: [-1, 99, -1], max: [1, 100, 1] }] };
    const eye = new Vector3(0, 85, -6);
    keepCameraClear(w, target, eye, 100);
    expect(eye.y).toBeCloseTo(100.4);
    eye.y = 85;
    keepCameraClear({ ...w, blocks: [] }, target, eye);
    expect(eye.y).toBe(85);
  });

  it('clears a step as soon as she reaches it, while her feet are still rising', () => {
    const eye = new Vector3(0, 100.4, -4);
    keepCameraClear(rooftop(box(0, 0, 100, 100.35, 1)), target, eye, 100);
    expect(eye.y).toBeCloseTo(100.75, 3);
  });

  it('stops short of a raised lip even when the eased eye is clear on the far side', () => {
    const w = rooftop(box(0, -3, 100, 101, 0.3));
    const eye = new Vector3(0, 100.4, -6);
    keepCameraClear(w, target, eye, 100);
    expect(eye.z).toBeGreaterThan(-2.7);
    expect(eye.z).toBeLessThan(-2);
    expect(w.solid.touches(eye.x, eye.y, eye.z, 0.25)).toBe(false);
  });

  it('leaves a clear view under a low ceiling on the same storey', () => {
    const eye = new Vector3(0, 101, -4);
    keepCameraClear(rooftop(box(0, 0, 102.5, 102.6)), target, eye, 100);
    expect(eye.toArray()).toEqual([0, 101, -4]);
  });

  it.each([30, 60, 120])('keeps the chase distance through a low-ceiling jump at %i fps', fps => {
    const w = rooftop(box(0, 0, 102.5, 102.6));
    const f = new Flyer({ ...w, updrafts: [], spawn: { pos: [0, 100, 0], yaw: 0 } });
    const offset = new Vector3(0, Math.sin(0.25), -Math.cos(0.25)).multiplyScalar(4.5);
    const eye = target.clone().add(offset);
    const follow = 1 - Math.exp(-20 / fps);
    let aimY = f.pos[1] + 0.55, pitch = 0, rate = 0;
    let nearest = Infinity, fastest = 0, highest = 0, acceleration = 0;
    for (let frame = -fps; frame < fps; frame++) {
      for (let i = 0; i < 120 / fps; i++) f.step(keys({ jump: frame === 0 && i === 0 }), DT);
      const aim = new Vector3(...f.pos);
      aim.y += 0.55;
      const before = eye.clone();
      eye.lerp(aim.clone().add(offset), follow);
      aim.y = aimY = chaseAimHeight(aimY, aim.y, follow);
      keepCameraClear(w, aim, eye, f.mode === 'ground' ? 100 : undefined);
      const tilt = Math.atan2(eye.y - aim.y, -eye.z);
      const turn = (tilt - pitch) * fps;
      if (frame >= 0) {
        nearest = Math.min(nearest, -eye.z);
        fastest = Math.max(fastest, eye.distanceTo(before) * fps);
        highest = Math.max(highest, eye.y);
        acceleration = Math.max(acceleration, Math.abs(turn - rate) * fps);
      }
      pitch = tilt;
      rate = turn;
    }
    expect(nearest).toBeGreaterThan(4.3);
    expect(fastest).toBeLessThan(0.1);
    expect(highest).toBeLessThanOrEqual(102.2);
    expect(acceleration).toBeLessThan(30); // rad/s², including takeoff, the head bump and landing
    w.solid.rapier.free();
  });

  it('still stops at a wall behind her when the ceiling forces the view down', () => {
    const w = rooftop(box(0, 0, 102.5, 102.6), box(0, -3, 100, 102.5, 0.3));
    const eye = new Vector3(0, 103, -4);
    keepCameraClear(w, new Vector3(0, 102.25, 0), eye);
    expect(eye.z).toBeCloseTo(-2.4, 2);
    expect(eye.y).toBeLessThanOrEqual(102.2);
    w.solid.rapier.free();
  });

  it('keeps the view back when the ceiling slopes down towards the camera', () => {
    const w = rooftop({
      centre: [0, 102.5, 0], reach: 10,
      mesh: () => ({
        vertices: new Float32Array([-6, 102.2, -6, 6, 102.2, -6, 6, 102.8, 6, -6, 102.8, 6]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      }),
    });
    const eye = new Vector3(0, 103, -4);
    keepCameraClear(w, new Vector3(0, 102.1, 0), eye);
    expect(eye.z).toBeCloseTo(-4);
    expect(eye.y).toBeCloseTo(102, 1);
    expect(w.solid.touches(eye.x, eye.y, eye.z, 0.3)).toBe(false);
    w.solid.rapier.free();
  });
});

describe('the buildings as what is solid', () => {
  beforeAll(async () => { await CitySolid.ready; await ragdollReady; });

  it('only the walls near her are in the physics: put in as she comes, taken out when she has gone', () => {
    const s = new CitySolid([box(0, 0, 0, 100), box(2000, 0, 0, 100), box(0, 3000, 0, 100)]);
    s.focus([0, 120, 0], true);
    expect(s.count).toBe(1);
    expect(s.floorBelow(0, 200, 0)).toBeCloseTo(100, 3);
    expect(s.floorBelow(2000, 200, 0)).toBeNull();
    s.focus([2000, 120, 0], true);
    expect(s.count).toBe(1);
    expect(s.floorBelow(2000, 200, 0)).toBeCloseTo(100, 3);
    expect(s.floorBelow(0, 200, 0)).toBeNull();
  });

  it('a few at a time as she goes, nearest first; all at once when asked', () => {
    const many = Array.from({ length: 9 }, (_, i) => box(i * 30, 0, 0, 50));
    const s = new CitySolid(many);
    s.focus([0, 60, 0]);
    expect(s.count).toBe(1);
    expect(s.floorBelow(0, 80, 0)).toBeCloseTo(50, 3);
    for (let k = 0; k < 10; k++) s.focus([0, 60, 0]);
    expect(s.count).toBe(9);
  });

  it('answers what the boxes did: the floor under a point, what a ball touches, the way out of a wall', () => {
    const s = new CitySolid([box(0, 0, 0, 100)]);
    s.focus([0, 100, 0], true);
    // (The top from above, the bottom face from inside, nothing beside it.)
    expect(s.floorBelow(3, 150, -4)).toBeCloseTo(100, 3);
    expect(s.floorBelow(3, 50, -4)).toBeCloseTo(0, 3);
    expect(s.floorBelow(30, 150, 0)).toBeNull();
    expect(s.touches(10.3, 50, 0, 0.5)).toBe(true);
    expect(s.touches(11, 50, 0, 0.5)).toBe(false);
    expect(s.touches(0, 50, 0, 0.5)).toBe(false);
    // (Against the +x wall from outside: pushed out along +x, to a radius off it. Standing on the roof: no push.)
    const out = s.pushOut(10.2, 50, 0, 0.35)!;
    expect(out[0]).toBeCloseTo(0.15, 3);
    expect(Math.abs(out[1])).toBeLessThan(1e-6);
    expect(s.pushOut(0, 100.2, 0, 0.35)).toBeNull();
  });

  it('says what is in the way between two points: a wall is, open air is not, and so the gunners find', () => {
    const s = new CitySolid([box(0, 0, 0, 100)]);
    s.focus([0, 100, 0], true);
    expect(s.blocked([-30, 50, 0], [30, 50, 0])).toBe(true);
    expect(s.blocked([-30, 150, 0], [30, 150, 0])).toBe(false);
    expect(s.blocked([-30, 50, 0], [-12, 50, 0])).toBe(false);
    // (From inside it, out: its wall is in the way.)
    expect(s.blocked([0, 50, 0], [30, 50, 0])).toBe(true);
    const w: World = { ...world, blocks: [], updrafts: [], bottom: -90, solid: s };
    expect(sightBlocked(w, [-30, 50, 0], [30, 50, 0])).toBe(true);
    expect(sightBlocked(w, [-30, 150, 0], [30, 150, 0])).toBe(false);
    expect(sightBlocked(w, [-30, 150, 0], [30, -200, 0])).toBe(true);
  });

  it('the gunners are on top of their buildings: on the walls\' own top, not the box\'s, and they keep to it', () => {
    // (The building stands 10 m past its box's top, as a ruin's broken walls do.)
    const s = new CitySolid([box(0, 0, 0, 100)]);
    s.focus([0, 100, 0], true);
    const w: World = { ...world, blocks: [{ kind: 'rock', min: [-10, 0, -10], max: [10, 90, 10] }], updrafts: [], bottom: -90, solid: s, spawn: { pos: [5000, 0, 5000], yaw: 0 } };
    const g = new Gunners(w), n = g.gunners[0];
    expect(n.pos[1]).toBe(90);
    const her = { pos: [60, 130, 0] as Vec3, vel: [0, 0, 0] as Vec3, mode: 'flying' };
    for (let k = 0; k < 120 * 20; k++) g.step(her, DT);
    expect(n.pos[1]).toBeCloseTo(100, 1);
    expect(Math.abs(n.pos[0])).toBeLessThanOrEqual(10);
    expect(Math.abs(n.pos[2])).toBeLessThanOrEqual(10);
    // (And from up there, with nothing between, it sees her and shoots.)
    expect(g.fired).toBeGreaterThan(0);
  });

  it('she steps up and down a small rise smoothly: no jump in her height from one step of the clock to the next', () => {
    // (A roof at 100 with a 0.3 m higher part beyond x = 3.)
    const s = new CitySolid([box(0, 0, 0, 100), box(13, 0, 99, 100.3, 10)]);
    s.focus([0, 100, 0], true);
    const w: World = { ...world, blocks: [], updrafts: [], bottom: -90, solid: s };
    const f = new Flyer(w);
    f.pos = [0, 100 + f.hip, 0]; f.prevPos = [...f.pos]; f.vel = [0, 0, 0]; f.yaw = Math.PI / 2;
    (f as unknown as { mode: string }).mode = 'ground';
    let most = 0, before = f.pos[1];
    for (let k = 0; k < 120 * 3; k++) { f.step(keys({ forward: true, cameraYaw: Math.PI / 2 }), DT); most = Math.max(most, Math.abs(f.pos[1] - before)); before = f.pos[1]; }
    expect(f.mode).toBe('ground');
    expect(f.pos[0]).toBeGreaterThan(5);
    expect(f.pos[1]).toBeCloseTo(100.3 + f.hip, 2);
    expect(most).toBeLessThan(0.06);
  });

  it('stops a running jump under a thin slab and keeps moving along the storey', () => {
    const solid = new CitySolid([box(0, 0, 99, 100), box(0, 0, 102.3, 102.32)]);
    solid.focus([0, 101, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [0, 100, 0], yaw: 0 } });
    f.vel[2] = f.runSpeed;
    f.step(keys({ jump: true, forward: true }), DT);
    run(f, 1, keys({ forward: true }), g => g.vel[1] <= 0);
    expect(f.pos[1] - f.hip + HERO_HEIGHT).toBeCloseTo(102.3, 2);
    expect(f.vel[1]).toBe(0);
    expect(f.vel[2]).toBeGreaterThan(0);
    run(f, 1, keys({ forward: true }));
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
    expect(f.pos[2]).toBeGreaterThan(2);
    solid.rapier.free();
  });

  it('catches the edge of a floor slab on a jump only when there is headroom', () => {
    for (const covered of [true, false]) {
      const pieces = [box(0, 0, 99, 100), box(0, 4, 102.6, 102.8, 4)];
      if (covered) pieces.push(box(0, 4, 104.1, 104.3, 4));
      const solid = new CitySolid(pieces);
      solid.focus([0, 101, 0], true);
      const f = new Flyer({ ...world, blocks: [], solid, spawn: { pos: [0, 100, -0.6], yaw: 0 }, updrafts: [] });
      f.step(keys({ jump: true, forward: true }), DT);
      run(f, 0.5, keys({ forward: true }), g => !!g.climb);
      expect(!!f.climb).toBe(!covered);
      if (!covered) {
        expect(f.climb!.edge[1]).toBeCloseTo(102.8);
        run(f, 1.3);
        expect(f.mode).toBe('ground');
        expect(f.pos[1] - f.hip).toBeCloseTo(102.8);
      }
      solid.rapier.free();
    }
  });

  it.each([0, 0.2])('pulls up onto a 30 cm tower wall with a %s m slope across the top', drop => {
    const wall: SolidPiece = {
      centre: [0, 611, 0], reach: 4,
      mesh: () => ({
        vertices: new Float32Array([
          -2, 609.45, 0, 2, 609.45, 0, -2, 612, 0, 2, 612, 0,
          -2, 612 - drop, 0.3, 2, 612 - drop, 0.3,
        ]),
        indices: new Uint32Array([0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5]),
      }),
    };
    const solid = new CitySolid([box(0, 0, 609, 609.45), wall]);
    solid.focus([0, 610, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [0, 609.45, -0.35], yaw: -0.07 } });
    f.step(keys({ jump: true }), DT);
    run(f, 0.6, keys(), g => !!g.climb);
    expect(f.climb?.narrow).toBe(true);
    run(f, 1.5);
    expect(f.mode).toBe('ground');
    expect(f.pos[2]).toBeCloseTo(0.12, 2);
    expect(f.pos[1] - f.hip).toBeCloseTo(612 - drop * f.pos[2] / 0.3, 2);
    solid.rapier.free();
  });

  it('a world with one asks it, not its blocks: she stands on the walls, walks into them, crashes into them', () => {
    const s = new CitySolid([box(0, 0, 0, 100), box(14, 0, 100, 110, 4)]);
    s.focus([0, 100, 0], true);
    const w: World = { ...world, blocks: [], updrafts: [], bottom: -90, solid: s };
    expect(floorBelow(w, 0, 150, 0)).toBeCloseTo(100, 3);
    expect(floorBelow(w, 500, 150, 0)).toBeLessThan(-1000);
    expect(hitBlock(w, 0, 100.2, 0, 0.5)?.kind).toBe('rock');
    const f = new Flyer(w);
    f.pos = [0, 100 + f.hip, 0]; f.prevPos = [...f.pos]; f.vel = [0, 0, 0]; f.yaw = Math.PI / 2;
    (f as unknown as { mode: string }).mode = 'ground';
    // (Running +x along the roof into the little block that stands at its edge: stopped at its wall.)
    for (let k = 0; k < 120 * 6; k++) f.step(keys({ forward: true, cameraYaw: Math.PI / 2 }), DT);
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(100 + f.hip, 2);
    expect(f.pos[0]).toBeGreaterThan(9);
    expect(f.pos[0]).toBeLessThan(10);
  });

  it('stops on the approach side even when one flight step crosses the whole wall', () => {
    const s = new CitySolid([box(0, 0, 0, 200)]);
    s.focus([0, 100, 0], true);
    const w: World = { ...world, blocks: [], updrafts: [], bottom: -90, solid: s };
    const f = flying(w, [0, 100, -10.62], [0, 0, 160]);
    f.step(keys(), DT);
    expect(f.mode).toBe('crashed');
    expect(f.pos[2]).toBeLessThanOrEqual(-10.49);
    expect(f.crashVel[2]).toBeGreaterThan(150);
  });

  it('takes the wall impact even when the floor is in landing range in the same step', () => {
    const solid = new CitySolid([box(0, 0, 90, 100), box(0, 2, 100, 102, 2)]);
    solid.focus([0, 101, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid }, [0, 100.75, -0.7], [0, -3, 30]);
    f.step(keys(), DT);
    expect(f.mode).toBe('crashed');
    expect(f.crashSurface?.normal[2]).toBeCloseTo(-1, 2);
    expect(f.pos[2]).toBeLessThan(-0.49);
    expect(f.crashVel[2]).toBeGreaterThan(29);
    solid.rapier.free();
  });

  it('needs room to stand on the mesh and cannot land underneath a low overhang', () => {
    const solid = new CitySolid([box(0, 0, 90, 100), box(0, 0, 101.4, 102, 2)]);
    solid.focus([0, 101, 0], true);
    const approach = (x: number) => {
      const f = flying({ ...world, blocks: [], updrafts: [], solid }, [x, 100.75, 0], [0, -3, 30]);
      f.step(keys(), DT);
      return f;
    };
    const blocked = approach(0);
    expect(blocked.mode).toBe('crashed');
    expect(blocked.landingWarning).toBe('clearance');
    expect(approach(5).mode).toBe('ground');
    solid.rapier.free();
  });

  it('catches a steep dive before the roof disappears above the floor probe', () => {
    const s = new CitySolid([box(0, 0, 0, 100)]);
    s.focus([0, 100, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid: s }, [0, 100.8, 0], [0, -240, 0]);
    f.step(keys(), DT);
    expect(f.mode).toBe('crashed');
    expect(f.pos[1]).toBeGreaterThan(100);
    expect(f.message).toMatch(/ground|landing/i);
  });

  it('flies clear of the real wall even with the keys held into it', () => {
    const s = new CitySolid([box(0, 0, 0, 200, 40)]);
    s.focus([0, 100, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid: s }, [0, 100, -40.15], [0, -10, 0]);
    f.mode = 'crashed';
    f.comeRound = 0;
    (f as unknown as { wake(to: 'flying'): void }).wake('flying');
    expect(f.vel[2]).toBeLessThan(0);
    expect(f.pos[2]).toBeLessThan(-40.5);
    run(f, 1);
    expect(f.mode).toBe('flying');
  });

  it('clears both faces when she wakes inside a corner', () => {
    const s = new CitySolid([box(0, 40, 0, 200, 40), box(40, 0, 0, 200, 40)]);
    s.focus([0, 100, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid: s }, [-0.16, 100, -0.15], [0, -10, 0]);
    f.mode = 'crashed';
    (f as unknown as { wake(to: 'flying'): void }).wake('flying');
    expect(f.pos[0]).toBeLessThan(-0.5);
    expect(f.pos[2]).toBeLessThan(-0.5);
    run(f, 1);
    expect(f.mode).toBe('flying');
  });

  it('finds room to stand beside a low overhang after a tumble', () => {
    const s = new CitySolid([box(0, 0, 0, 100), box(0, 0, 101, 102, 1)]);
    s.focus([0, 100, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid: s });
    f.mode = 'crashed';
    f.pos = [0, 100.15, 0];
    (f as unknown as { wake(to: 'ground'): void }).wake('ground');
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(100 + f.hip, 2);
    expect(s.touches(...f.pos, 0.35)).toBe(false);
    expect(Math.max(Math.abs(f.pos[0]), Math.abs(f.pos[2]))).toBeGreaterThan(1.3);
  });

  it('the ragdoll tumbles in the same physics world, against the same walls, and leaves it as it was', () => {
    const s = new CitySolid([box(0, 0, 0, 100)]);
    s.focus([0, 100, 0], true);
    const w: World = { ...world, blocks: [], updrafts: [], bottom: -90, solid: s };
    const bodies = () => (s.rapier as unknown as { bodies: { len(): number } }).bodies.len();
    const at = Object.fromEntries(Object.entries(STANCE).map(([n, p]) => [n, [p[0], p[1] + 103, p[2]] as Vec3])) as typeof STANCE;
    const r = new Ragdoll(w, at, [2, 0, 0], DT);
    expect(bodies()).toBeGreaterThan(5);
    for (let k = 0; k < 120 * 5; k++) r.step(DT);
    // (Come to rest on the roof, not through it.)
    expect(r.centre[1]).toBeGreaterThan(100);
    expect(r.centre[1]).toBeLessThan(101.5);
    r.dispose();
    expect(bodies()).toBe(0);
    expect(s.floorBelow(0, 150, 0)).toBeCloseTo(100, 3);
  });
});
