import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { Vector3 } from 'three';
import { ChaseCamera, chaseAimHeight, keepCameraClear } from '../src/camera';
import { HERO_HEIGHT } from '../src/figureSize';
import { CitySolid, type SolidPiece } from '../src/solid';
import { PhysicsDebug } from '../src/physicsDebug';
import { Flyer } from '../src/flight';
import { BODY_RADIUS, clearRunout } from '../src/landingGuide';
import { Ragdoll, ragdollReady } from '../src/ragdoll';
import { Gunners, blocked as sightBlocked } from '../src/npcs';
import { floorBelow, hitBlock, type Vec3, type World } from '../src/world';
import { DT, STANCE, flying, keys, run, world } from './helpers';

/** A hollow box of walls (two triangles a face), as a storey's would be: 20 m square, from y0 to y1, at (cx, cz). */
function box(cx: number, cz: number, y0: number, y1: number, half = 10, halfDepth = half): SolidPiece {
  const v: number[] = [], idx: number[] = [];
  for (const y of [y0, y1]) for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) v.push(cx + x * half, y, cz + z * halfDepth);
  for (const [a, b, c, d] of [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) idx.push(a, b, c, a, c, d);
  return { centre: [cx, (y0 + y1) / 2, cz], reach: Math.hypot(half, halfDepth, (y1 - y0) / 2), mesh: () => ({ vertices: new Float32Array(v), indices: new Uint32Array(idx) }) };
}

describe('chase camera clearance', () => {
  beforeAll(async () => { await CitySolid.ready; await ragdollReady; });
  const target = new Vector3(0, 101.45, 0);
  function rooftop(...pieces: SolidPiece[]) {
    const solid = new CitySolid([box(0, 0, 99.9, 100), ...pieces]);
    onTestFinished(() => solid.rapier.free());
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

  it('settles when a low orbit reaches past the raised edge of the tower roof', () => {
    // The last 89 cm of the roof is 38 cm above the player's footing.
    const w = rooftop(box(9.555, 5.5, 100, 100.38, 0.445));
    const aim = new Vector3(7.054, 101.444, 6.662);
    const eye = new Vector3(9.355, 100.678, 5.632);
    const want = new Vector3(10.845, 99.713, 4.965);
    const chase = new ChaseCamera();
    chase.reset(eye);
    function frame(fps: number) {
      chase.follow(w, aim, want, eye, 1 - Math.exp(-20 / fps), 1 / fps, 100);
    }
    for (let i = 0; i < 60; i++) frame(60);
    const settled = eye.clone();
    let drift = 0;
    for (let i = 0; i < 30; i++) for (const fps of [60, 60, 30, 120, 48]) {
      frame(fps);
      drift = Math.max(drift, eye.distanceTo(settled));
    }
    expect(drift).toBeLessThan(0.001);
    expect(eye.x).toBeCloseTo(want.x, 3);
    expect(eye.y).toBeCloseTo(100.78, 3);
    expect(w.solid.blocked(aim.toArray(), eye.toArray())).toBe(false);
  });

  it('leaves a clear view under a low ceiling on the same storey', () => {
    const eye = new Vector3(0, 101, -4);
    keepCameraClear(rooftop(box(0, 0, 102.5, 102.6)), target, eye, 100);
    expect(eye.toArray()).toEqual([0, 101, -4]);
  });

  it.each([
    { name: 'a railing', pieces: [box(0, -3, 100, 101.2, 0.3)], y: 101.45, z: -4.5 },
    { name: 'a step', pieces: [box(0, -4, 100, 101.2, 1)], y: 96.95, z: -6 },
    { name: 'a wall corner', pieces: [box(0.6, -3, 100, 105, 0.5)], y: 96.95, z: -10 },
    { name: 'a beam', pieces: [box(0, -3, 102, 102.5, 0.5)], y: 102.65, z: -10 },
    { name: 'staggered ceilings', pieces: [box(0, -2, 102.5, 102.6, 0.8), box(0, -4, 102, 102.1, 1)], y: 106.55, z: -6 },
  ])('holds the same view at $name as the frame rate changes', ({ pieces, y, z }) => {
    const w = rooftop(...pieces);
    const chase = new ChaseCamera(), want = new Vector3(0, y, z), eye = new Vector3(1, 102, -2);
    chase.reset(eye);
    const steady = want.clone();
    keepCameraClear(w, target, steady, 100);
    let drift = 0;
    for (let i = 0; i < 150; i++) {
      const dt = i < 90 ? 1 / 60 : 1 / [30, 120, 60, 48][i % 4];
      chase.follow(w, target, want, eye, 1 - Math.exp(-20 * dt), dt, 100);
      if (i >= 60) drift = Math.max(drift, steady.distanceTo(eye));
    }
    expect(drift).toBeLessThan(0.001);
    expect(w.solid.blocked(target.toArray(), eye.toArray())).toBe(false);
  });

  it('draws in before a pillar crosses the view, then eases back to the wall behind it', () => {
    const w = rooftop(box(0, -8, 100, 105, 3), box(0, -2, 100, 105, 0.35));
    const chase = new ChaseCamera(), eye = new Vector3(-1.5, 101.45, -6);
    chase.reset(eye);
    let biggest = 0;
    for (let i = 0; i <= 150; i++) {
      const x = Math.min(1.5, -1.5 + i / 30);
      const aim = new Vector3(x, 101.45, 0), want = new Vector3(x, aim.y, -6);
      const previous = eye.z;
      chase.follow(w, aim, want, eye, 1 - Math.exp(-20 / 60), 1 / 60, 100);
      expect(w.solid.blocked(aim.toArray(), eye.toArray())).toBe(false);
      expect(w.solid.touches(eye.x, eye.y, eye.z, 0.25)).toBe(false);
      if (i > 0) biggest = Math.max(biggest, Math.abs(eye.z - previous));
      if (i === 26) expect(eye.z).toBeGreaterThan(-4); // Still clear of the pillar.
      if (i === 45) expect(eye.z).toBeCloseTo(-1.35, 1);
    }
    expect(biggest).toBeLessThan(0.85);
    expect(eye.z).toBeCloseTo(-4.7, 2);
  });

  it.each([30, 60, 120])('ignores a one-frame opening at %i fps, then releases smoothly or resets', fps => {
    const clear = rooftop(), room = rooftop(box(0, -2, 100, 105, 0.5), box(0, 0, 102.5, 102.6));
    const chase = new ChaseCamera(), want = new Vector3(0, 104, -5), eye = want.clone();
    chase.reset(eye);
    const frame = (w: World) => chase.follow(w, target, want, eye, 1 - Math.exp(-20 / fps), 1 / fps);
    frame(clear);
    frame(room);
    expect(eye.z).toBeCloseTo(-1.2, 2);
    for (let i = 0; i < fps; i++) frame(room);
    const held = eye.clone();
    frame(clear);
    expect(eye.distanceTo(held)).toBeLessThan(0.001);
    frame(room);
    for (let i = 0; i < fps; i++) {
      const before = eye.clone();
      frame(clear);
      expect(eye.z).toBeLessThanOrEqual(before.z);
      expect(before.distanceTo(eye) * fps).toBeLessThan(35);
    }
    expect(eye.distanceTo(want)).toBeLessThan(0.001);
    frame(room);
    chase.reset(want);
    frame(clear);
    expect(eye.distanceTo(want)).toBeLessThan(1e-6);
  });

  it.each([30, 60, 120])('keeps the chase distance through a low-ceiling jump at %i fps', fps => {
    const w = rooftop(box(0, 0, 102.5, 102.6));
    const f = new Flyer({ ...w, updrafts: [], spawn: { pos: [0, 100, 0], yaw: 0 } });
    const offset = new Vector3(0, Math.sin(0.25), -Math.cos(0.25)).multiplyScalar(4.5);
    const eye = target.clone().add(offset);
    const chase = new ChaseCamera();
    chase.reset(eye);
    const follow = 1 - Math.exp(-20 / fps);
    let aimY = f.pos[1] + 0.55, pitch = 0, rate = 0;
    let nearest = Infinity, fastest = 0, highest = 0, acceleration = 0;
    for (let frame = -fps; frame < fps; frame++) {
      for (let i = 0; i < 120 / fps; i++) f.step(keys({ jump: frame === 0 && i === 0 }), DT);
      const aim = new Vector3(...f.pos);
      aim.y += 0.55;
      const before = eye.clone();
      const want = aim.clone().add(offset);
      aim.y = aimY = chaseAimHeight(aimY, aim.y, follow);
      chase.follow(w, aim, want, eye, follow, 1 / fps, f.mode === 'ground' ? 100 : undefined);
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
  });

  it('still stops at a wall behind her when the ceiling forces the view down', () => {
    const w = rooftop(box(0, 0, 102.5, 102.6), box(0, -3, 100, 102.5, 0.3));
    const eye = new Vector3(0, 103, -4);
    keepCameraClear(w, new Vector3(0, 102.25, 0), eye);
    expect(eye.z).toBeCloseTo(-2.4, 2);
    expect(eye.y).toBeLessThanOrEqual(102.2);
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
  });
});

describe('the buildings as what is solid', () => {
  beforeAll(async () => { await CitySolid.ready; await ragdollReady; });

  it('draws nearby active colliders and drops cached and distant meshes from the debug view', () => {
    const solid = new CitySolid([box(0, 0, 0, 100), box(280, 0, 0, 100)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], true);
    expect(solid.count).toBe(2);
    const debug = new PhysicsDebug();
    debug.update(solid.rapier, [0, 100, 0]);
    const { geometry } = debug, count = geometry.drawRange.count;
    expect(count).toBeGreaterThan(0);
    const vertices = geometry.getAttribute('position');
    expect(Number.isInteger(vertices.count)).toBe(true);
    for (let i = 0; i < count; i++) expect(Math.abs(vertices.getX(i))).toBeLessThanOrEqual(10);
    solid.focus([1000, 100, 0], true);
    expect(solid.rapier.colliders.len()).toBe(2);
    debug.update(solid.rapier, [0, 100, 0]);
    expect(geometry.drawRange.count).toBe(0);
  });

  it('prepares all nearby staffed roofs at startup without loading their lower storeys', () => {
    const roofs = [500, 800, 2000].map(x => ({
      kind: 'rock' as const, min: [x - 10, 0, -10] as Vec3, max: [x + 10, 100, 10] as Vec3,
    }));
    const pieces = roofs.flatMap(roof => {
      const x = roof.min[0] + 10;
      return [{ ...box(x, 50, 80, 100), roof }, box(x, 0, 0, 80)];
    });
    const solid = new CitySolid(pieces, new Map(roofs.map(roof => [roof, true])), 1200);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], 'startup');
    expect(roofs.map(roof => solid.roofReady(roof))).toEqual([true, true, false]);
    expect(solid.count).toBe(2);
  });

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

  it('streams a tall tower by the distance to its walls, including its upper levels', () => {
    const wall = box(380, 0, -200, 1100);
    wall.bounds = [[370, -200, -10], [390, 1100, 10]];
    const s = new CitySolid([wall]);
    onTestFinished(() => s.rapier.free());
    s.focus([0, 400, 0], true);
    expect(s.count).toBe(0);
    s.focus([55, 1101, 0]);
    expect(s.floorBelow(380, 1150, 0)).toBeCloseTo(1100);
    s.focus([0, 400, 0]);
    expect(s.count).toBe(1);
    s.focus([-60, 400, 0]);
    expect(s.count).toBe(0);
  });

  it('prepares a multi-part wall across frames but activates every slice together', () => {
    const roof = { kind: 'rock' as const, min: [230, 0, -10] as Vec3, max: [290, 100, 10] as Vec3 };
    const built: number[] = [];
    const piece: SolidPiece = {
      ...box(260, 0, 0, 100, 30), roof, parts: 3,
      mesh: (part = 0) => {
        built.push(part);
        return box(240 + part * 20, 0, 0, 100).mesh();
      },
    };
    const s = new CitySolid([piece], new Map([[roof, true]]));
    onTestFinished(() => s.rapier.free());
    const here: Vec3 = [0, 100, 0];
    s.focus(here);
    expect(s.loadedAround(here, 240)).toBe(false);
    s.prepareWall();
    s.rapier.step();
    expect(built).toEqual([0, 1]);
    expect(s.floorBelow(240, 120, 0)).toBeNull();
    expect(s.roofReady(roof)).toBe(false);
    s.focus(here);
    expect(s.roofReady(roof)).toBe(true);
    expect(s.loadedAround(here, 240)).toBe(true);
    for (const x of [240, 260, 280]) expect(s.floorBelow(x, 120, 0)).toBeCloseTo(100);
    s.focus([-400, 100, 0]);
    expect(s.floorBelow(280, 120, 0)).toBeNull();
    s.focus(here, true);
    expect(s.floorBelow(280, 120, 0)).toBeCloseTo(100);
    expect(built).toEqual([0, 1, 2]);
  });

  it('prepares walls without activating them and reuses them on the way back', () => {
    const wall = box(420, 0, 0, 100), mesh = wall.mesh;
    let builds = 0;
    wall.mesh = () => { builds++; return mesh(); };
    const s = new CitySolid([wall]);
    onTestFinished(() => s.rapier.free());
    s.focus([0, 50, 0]);
    s.prepareWall();
    s.prepareWall();
    s.rapier.step();
    expect(builds).toBe(1);
    expect(s.count).toBe(0);
    expect(s.floorBelow(420, 120, 0)).toBeNull();
    expect(s.touches(430, 50, 0, 1)).toBe(false);
    for (let i = 0; i < 2; i++) {
      s.focus([100, 50, 0]);
      expect(s.count).toBe(1);
      expect(s.floorBelow(420, 120, 0)).toBeCloseTo(100, 3);
      s.focus([-100, 50, 0]);
      expect(s.count).toBe(0);
      expect(s.floorBelow(420, 120, 0)).toBeNull();
    }
    expect(builds).toBe(1);
  });

  it('evicts inactive walls on long trips and rebuilds them when needed', () => {
    const s = new CitySolid(Array.from({ length: 30 }, (_, i) => box(i * 1000, 0, 0, 100)));
    onTestFinished(() => s.rapier.free());
    for (let i = 0; i < 30; i++) s.focus([i * 1000, 120, 0], true);
    expect(s.rapier.colliders.len()).toBeLessThanOrEqual(17);
    s.focus([0, 120, 0], true);
    expect(s.count).toBe(1);
    expect(s.floorBelow(0, 120, 0)).toBeCloseTo(100, 3);
    expect(s.floorBelow(29000, 120, 0)).toBeNull();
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

  it('locates laser impacts on the first face of a thin roof and angled equipment', () => {
    const solid = new CitySolid([box(0, 0, 99.9, 100)]);
    onTestFinished(() => solid.rapier.free());
    solid.addRoofProp([4, 100, 0], [1, 2, 1], Math.PI / 4);
    solid.focus([0, 101, 0], true);
    const g = new Gunners({ ...world, blocks: [], solid });
    const target = { pos: [50, 101, 0] as Vec3, vel: [0, 0, 0] as Vec3, mode: 'ground' };
    g.bolts.push({ pos: [1, 100.7, 0], vel: [0, -168, 0], life: 1 });
    g.step(target, DT);
    const [roof] = g.boltImpacts;
    expect(roof.point[1]).toBeCloseTo(100, 4);
    expect(roof.normal[1]).toBeCloseTo(1, 4);

    g.bolts.push({ pos: [3, 101, 1], vel: [120, 0, -120], life: 1 });
    g.step(target, DT);
    const [prop] = g.boltImpacts;
    expect(prop.point[0]).toBeCloseTo(4 - Math.SQRT1_2 / 2, 4);
    expect(prop.normal[0]).toBeCloseTo(-Math.SQRT1_2, 4);
    expect(prop.normal[2]).toBeCloseTo(Math.SQRT1_2, 4);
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

  it('keeps a stationary player at exactly the same height on a high roof', () => {
    const solid = new CitySolid([box(0, 0, 566, 566.47)]);
    onTestFinished(() => solid.rapier.free());
    const pos: Vec3 = [2, 566.47, -3];
    solid.focus(pos, true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos, yaw: 0 } });
    run(f, 0.5);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(566.47, 3);
    const height = f.pos[1];
    for (let i = 0; i < 120; i++) {
      f.step(keys(), DT);
      expect(f.pos[1]).toBe(height);
    }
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

  it('stops at a rise just above step height instead of falling through to the underside', () => {
    const solid = new CitySolid([box(0, -5, 98.95, 100, 5), box(0, 5, 98.95, 100.45, 5)]);
    solid.focus([0, 101, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [0, 100, -1], yaw: 0 } });
    run(f, 1, keys({ forward: true }));
    run(f, 0.5);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
    expect(f.pos[2]).toBeLessThan(0);
    // She can still slide along it and jump onto it.
    run(f, 0.5, keys({ forward: true, left: true }));
    expect(f.pos[0]).toBeGreaterThan(0.7);
    run(f, 0.75, keys({ forward: true }));
    f.step(keys({ jump: true, forward: true }), DT);
    run(f, 1.5, keys({ forward: true }));
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(100.45);
    expect(f.pos[2]).toBeGreaterThan(0);
    solid.rapier.free();
  });

  it('keeps a descending jump from slipping inside a raised slab below the hips', () => {
    const solid = new CitySolid([box(0, 0, 99, 100), box(0, 5, 100, 101.12, 5)]);
    solid.focus([0, 101, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [0, 100.9, -0.5], yaw: 0 } });
    f.mode = 'air';
    f.vel = [0, -4, 6];
    run(f, 1);
    expect(f.mode).toBe('ground');
    expect(f.pos[2]).toBeLessThan(0);
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
    solid.rapier.free();
  });

  function jumpBetweenProps(gap: number, x: number, rightHeight = 5.5) {
    const solid = new CitySolid([box(0, 0, 99, 100), box(0, -5, 100, 105.5, 5, 3)]);
    onTestFinished(() => solid.rapier.free());
    // The freight depot's parallel containers, with their short ends facing the takeoff.
    const offset = 2.6 + gap / 2;
    solid.addRoofProp([-offset, 100, 3.25], [10.5, 5.5, 5.2], Math.PI / 2);
    solid.addRoofProp([offset, 100, 3.25], [10.5, rightHeight, 5.2], Math.PI / 2);
    solid.focus([0, 105, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [x, 105.5, -3], yaw: 0 } });
    f.vel[2] = f.runSpeed;
    f.step(keys({ jump: true, forward: true }), DT);
    expect(f.mode).toBe('air');
    run(f, 2, keys(), g => g.mode === 'ground');
    expect(f.mode).toBe('ground');
    expect(f.pos[2]).toBeGreaterThan(0);
    return f;
  }

  it.each([0, 0.24])('lands across a 65 cm crack between containers at x = %s and can walk off it', x => {
    const f = jumpBetweenProps(0.65, x);
    expect(f.pos[1] - f.hip).toBeCloseTo(105.5);
    run(f, 0.75);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(105.5);
    expect(f.altitude).toBeCloseTo(f.hip);
    f.step(keys({ jump: true }), DT);
    run(f, 0.5);
    expect(f.mode).toBe('air');
    expect(f.canOpenSuit).toBe(false);
    run(f, 0.75);
    expect(f.mode).toBe('ground');
    run(f, 0.75, keys({ left: true }));
    expect(f.pos[0]).toBeGreaterThan(1);
    expect(f.pos[1] - f.hip).toBeCloseTo(105.5);
  });

  it.each([[0, 105.5], [0.24, 104.6]])('lands on the highest rim under her feet at x = %s between uneven props', (x, top) => {
    const f = jumpBetweenProps(0.65, x, 4.6);
    expect(f.pos[1] - f.hip).toBeCloseTo(top);
    expect(f.world.solid!.canStand(f.pos[0], top, f.pos[2], HERO_HEIGHT, BODY_RADIUS)).toBe(true);
  });

  it('can still drop into a passage wide enough to walk between containers', () => {
    const f = jumpBetweenProps(0.8, 0.1);
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
    const z = f.pos[2];
    run(f, 1, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(z + 1);
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
  });

  it.each([[1.5, 0], [1.8, 0], [1.8, 0.3]])('checks %s m of headroom after a %s m step', (gap, rise) => {
    const solid = new CitySolid([box(0, -5, 99, 100, 5), box(0, 5, 99, 100 + rise, 5),
      box(0, 5, 100 + gap, 100 + gap + 0.1, 5)]);
    solid.focus([0, 101, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [0, 100, -1], yaw: 0 } });
    run(f, 1, keys({ forward: true }));
    expect(f.pos[2] > 0).toBe(gap - rise > HERO_HEIGHT);
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
    solid.rapier.free();
  });

  it('can sneak under a beam and waits for headroom before standing back up', () => {
    const solid = new CitySolid([box(0, 0, 99, 100), box(0, 1, 101.5, 101.7, 1)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 101, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [0, 100, -1], yaw: 0 } });
    f.toggleCrouch();
    run(f, 1, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(0.5);
    f.toggleCrouch();
    f.step(keys({ jump: true }), DT);
    run(f, 0.3);
    expect(f.mode).toBe('ground');
    expect(f.height).toBeLessThan(1.5);
    run(f, 1.4, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(2.5);
    expect(f.height).toBe(HERO_HEIGHT);
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
  });

  it('keeps sliding under a beam on a blocked jump and waits for headroom after cancelling', () => {
    const solid = new CitySolid([box(0, 0, 99, 100), box(0, 1, 101.4, 101.7, 1)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 101, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [0, 100, -5], yaw: 0 } });
    const sprint = keys({ forward: true, shift: true });
    run(f, 0.6, sprint);
    f.toggleCrouch();
    run(f, 0.5, sprint);
    expect(f.pos[2]).toBeGreaterThan(0.4);
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('ground');
    expect(f.sliding).toBe(true);
    f.toggleCrouch();
    run(f, 0.15, sprint);
    expect(f.sliding).toBe(false);
    expect(f.height).toBeLessThan(1.4);
    run(f, 1, sprint);
    expect(f.pos[2]).toBeGreaterThan(3);
    expect(f.height).toBe(HERO_HEIGHT);
  });

  it('recovers a saved standing position already inside a roof slab', () => {
    const solid = new CitySolid([box(0, 0, 98.5, 100)]);
    solid.focus([0, 101, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid });
    f.placeAt([1, 98.5 + f.hip, 2], 0, false, [0, 0, 0]);
    run(f, 1);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
    solid.rapier.free();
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

  it('guides a braked approach past a thin mesh wall to an offset roof', () => {
    const solid = new CitySolid([box(18, 75, 95, 100, 17), {
      centre: [0, 115, 38], reach: 35, mesh: () => ({
        vertices: new Float32Array([-4, 85, 38, 4, 85, 38, 4, 145, 38, -4, 145, 38]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      }),
    }]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 120, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid, bottom: -90 }, [0, 120, 0], [0, -12, 50]);
    const assist = keys({ brakeTrigger: true });
    run(f, 0.25, assist);
    expect(f.touchdown?.[0]).toBeGreaterThan(5);
    expect(f.touchdown?.[1]).toBeCloseTo(100, 2);
    const spot = f.landingMarker;
    run(f, 5, assist, g => g.mode !== 'flying');
    expect(f.mode).toBe('ground');
    expect(spot).toEqual([f.pos[0], f.pos[1] - f.hip, f.pos[2]]);
    expect(f.pos[1] - f.hip).toBeCloseTo(100, 2);
    run(f, 2);
    expect(f.mode).toBe('ground');
  });

  // Two storeys above a room. The only entrance is a 1.24 m wide opening
  // across a one-metre sill. A single downward cast sees the upper slab.
  function windowRoom(x: number, extra: SolidPiece[] = []) {
    const solid = new CitySolid([
      box(0, 54.5, 99.7, 100, 25, 12.5), box(0, 54.5, 103.6, 104, 25, 12.5),
      box(0, 54.5, 107.6, 108, 25, 12.5),
      box(x - 16.62, 42.2, 80, 140, 16, 0.2), box(x + 16.62, 42.2, 80, 140, 16, 0.2),
      box(x, 42.2, 80, 101, 0.62, 0.2), box(x, 42.2, 103.45, 140, 0.62, 0.2), ...extra,
    ]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 110, 0], true);
    return { ...world, blocks: [], updrafts: [], solid, bottom: -90 };
  }

  it.each([-5.3, 5.3])('steers on the Space press through an offset window at x = %s and stops inside', x => {
    const w = windowRoom(x);
    expect(w.solid.floorBelow(x, 109, 48)).toBeCloseTo(108, 2);
    const f = flying(w, [0, 110, 0], [0, -8, 36]);
    f.step(keys({ jump: true, brake: true }), DT);
    expect(f.vel[0] * x).toBeGreaterThan(0);
    const spot = f.landingMarker!;
    expect(spot[1]).toBeCloseTo(100, 2);
    expect(spot[2]).toBeGreaterThan(42.4);
    const held = keys({ brake: true });
    run(f, 2, held, g => g.pos[2] >= 42 || g.mode !== 'flying');
    expect(f.mode).toBe('flying');
    expect(Math.abs(f.pos[0] - x)).toBeLessThan(0.11);
    expect(f.pos[1]).toBeGreaterThan(101.55);
    expect(f.pos[1]).toBeLessThan(102.9);
    expect(f.windowIn).toBeLessThan(0.05);
    run(f, 2, held, g => g.mode !== 'flying');
    expect(f.mode).toBe('ground');
    expect([f.pos[0], f.pos[1] - f.hip, f.pos[2]]).toEqual(spot);
    run(f, 2, held);
    expect(f.pos[2]).toBeLessThan(67);
    expect(f.mode).toBe('ground');
    expect(Math.hypot(...f.vel)).toBeLessThan(0.1);
  });

  it('ignores a sealed window and an opening with a partition just inside', () => {
    for (const z of [42.2, 43.5]) {
      const w = windowRoom(5.3, [box(5.3, z, 100, 103.6, 3, 0.04)]);
      const f = flying(w, [0, 110, 0], [0, -8, 36]);
      run(f, 0.3, keys({ brakeTrigger: true }));
      expect(f.landingMarker).toBeNull();
      expect(f.vel[0]).toBeCloseTo(0, 4);
    }
  });

  it('waits for the full flight path to load and drops a marker when a thin obstacle appears', () => {
    const solid = new CitySolid([box(0, 75, 94, 100, 23), box(0, 86, 96, 99, 21)]);
    onTestFinished(() => solid.rapier.free());
    const f = flying({ ...world, blocks: [], updrafts: [], solid, bottom: -90 }, [0, 120, 0], [0, -12, 50]);
    const assist = keys({ brakeTrigger: true });
    solid.focus(f.pos);
    expect(solid.count).toBe(1);
    f.step(assist, DT);
    expect(f.landingMarker).toBeNull();
    solid.focus(f.pos);
    run(f, 0.16, assist);
    expect(f.landingMarker).not.toBeNull();
    const remove = solid.addRoofProp([0, 104, 28.2], [80, 36, 0.02], 0);
    solid.focus(f.pos);
    f.step(assist, DT);
    expect(f.landingMarker).toBeNull();
    remove();
    solid.focus(f.pos);
    f.step(assist, DT);
    expect(f.landingMarker).not.toBeNull();
  });

  it('rejects a low beam between clear endpoints and a gap in the run-out', () => {
    const solid = new CitySolid([box(0, 0, 90, 100), box(0, 2.5, 101.4, 102, 0.15)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 101, 0], true);
    const room = { ...world, blocks: [], solid };
    expect(clearRunout(room, [0, 100, 0], [0, -3, 38], 6)).toBe(false);
    expect(clearRunout(room, [2, 100, 0], [0, -3, 38], 6)).toBe(true);
    const gap: World = { ...world, blocks: [
      { kind: 'platform', min: [-3, 90, -2], max: [3, 100, 2.3] },
      { kind: 'platform', min: [-3, 90, 3.7], max: [3, 100, 8] },
    ] };
    expect(clearRunout(gap, [0, 100, 0], [0, -3, 38], 6)).toBe(false);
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

  // Replay motion at a controlled speed so brief pauses, slow slides and
  // pivots can all be tested against the same real collision geometry.
  function replayTumble(f: Flyer) {
    const pose = { hips: f.pos, shoulder: 0, inContact: true, speed: 0 };
    f.ragdoll = {
      get centre() { return pose.hips; },
      get touchingScenery() { return pose.inContact; },
      get points() {
        const [x, y, z] = pose.hips;
        return Object.fromEntries(Object.entries(STANCE).map(([n, [dx, dy, dz]]) =>
          [n, { p: [x + dx, y + dy, z + dz + (n.startsWith('upperArm') ? pose.shoulder : 0)] }]));
      },
      speed: () => pose.speed,
      step() {}, dispose() {},
    } as unknown as Ragdoll;
    return pose;
  }

  function waitForRescue(f: Flyer) {
    replayTumble(f);
    run(f, 1.9);
    expect(f.mode).toBe('crashed');
    run(f, 0.5, keys(), g => g.mode !== 'crashed');
  }

  it.each(['slide', 'rock', 'lose contact'])('keeps simulating a body that can still %s under a beam', motion => {
    const solid = new CitySolid([box(0, 0, 99, 100), box(0, 0, 101, 102, 2)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid });
    f.mode = 'crashed';
    f.pos = [0, 100.15, 0];
    const pose = replayTumble(f);
    pose.speed = motion === 'slide' ? 0.06 : 1;
    run(f, 10, (_, t) => {
      if (motion === 'slide') pose.hips = [0, 100.15, t * pose.speed];
      if (motion === 'rock') pose.shoulder = Math.sin(t * Math.PI) * 0.15;
      if (motion === 'lose contact') pose.inContact = t % 1 < 0.8;
      return keys();
    }, g => g.mode !== 'crashed');
    expect(f.mode).toBe('crashed');
    expect(f.pos).toEqual(pose.hips);
    pose.inContact = true;
    run(f, 2.1, keys(), g => g.mode !== 'crashed');
    expect(f.mode).toBe('ground');
  });

  it('lets her keep falling down a shaft where no glide fits', () => {
    const solid = new CitySolid([box(0, 0, 0, 200, 2.5)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 150, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid });
    f.mode = 'crashed';
    f.pos = [0, 150, 0];
    const at = Object.fromEntries(Object.entries(STANCE).map(([n, [x, y, z]]) => [n, [x, y + 150, z]])) as typeof STANCE;
    f.ragdoll = new Ragdoll(f.world, at, [0, -3, 0], DT);
    run(f, 3);
    expect(f.mode).toBe('crashed');
    expect(f.pos).toEqual(f.ragdoll!.centre);
    expect(f.ragdoll!.touchingScenery).toBe(false);
    const height = f.pos[1];
    run(f, 7, keys(), g => g.mode !== 'crashed');
    expect(f.mode).toBe('crashed');
    expect(f.pos[1]).toBeLessThan(height - 35);
    run(f, 10, keys(), g => g.mode !== 'crashed');
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(f.hip);
  });

  it('lets her slide down a wall and reopen the suit in place once it fits', () => {
    const solid = new CitySolid([box(0, 40, 0, 200, 40)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid }, [0, 100, -0.15], [0, -4, 0]);
    f.mode = 'crashed';
    const pose = replayTumble(f);
    pose.speed = 4;
    run(f, 3, (_, t) => {
      pose.hips = [0, 100 - 4 * t, -0.15];
      return keys();
    }, g => g.mode !== 'crashed');
    expect(f.mode).toBe('crashed');
    expect(f.pos).toEqual(pose.hips);
    pose.hips = [0, 88, -1];
    f.step(keys(), DT);
    expect(f.mode).toBe('flying');
    expect(f.pos).toEqual([0, 88, -1]);
  });

  it('flies clear of the real wall even with the keys held into it', () => {
    const s = new CitySolid([box(0, 0, 0, 200, 40)]);
    s.focus([0, 100, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid: s }, [0, 100, -40.15], [0, -10, 0]);
    f.mode = 'crashed';
    f.comeRound = 0;
    waitForRescue(f);
    expect(f.vel[2]).toBeLessThan(0);
    expect(f.pos[2]).toBeLessThan(-40.5);
    expect(f.pos[2]).toBeGreaterThan(-41);
    run(f, 1);
    expect(f.mode).toBe('flying');
  });

  it.each([null, 0, 25, 90])('clears both faces when she wakes inside a corner with heading %s degrees', heading => {
    const s = new CitySolid([box(0, 40, 0, 200, 40), box(40, 0, 0, 200, 40)]);
    onTestFinished(() => s.rapier.free());
    s.focus([0, 100, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid: s }, [-0.16, 100, -0.15], [0, heading === null ? -10 : -23, 0]);
    f.mode = 'crashed';
    f.comeRound = heading === null ? null : heading * Math.PI / 180;
    waitForRescue(f);
    expect(f.pos[0]).toBeLessThan(-0.5);
    expect(f.pos[2]).toBeLessThan(-0.5);
    run(f, 2, keys(), g => g.mode !== 'flying');
    expect(f.mode).toBe('flying');
  });

  it('gets up and walks out when a limb keeps twitching between containers', () => {
    const solid = new CitySolid([box(0, 0, 99, 100)]);
    onTestFinished(() => solid.rapier.free());
    for (const side of [-1, 1]) solid.addRoofProp([side * 1.35, 100, 0], [2, 2, 3], 0);
    solid.focus([0, 103, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid });
    f.mode = 'crashed';
    f.pos = [0, 103, 0];
    // Drop sideways into the 70 cm gap. Her feet can move after her hips are pinned.
    const at = Object.fromEntries(Object.entries(STANCE).map(([n, [x, y, z]]) => [n, [z, y + 103, -x]])) as typeof STANCE;
    f.ragdoll = new Ragdoll(f.world, at, [0, -5, 0], DT, [0.3, 0, 0]);
    run(f, 4);
    expect(f.mode).toBe('crashed');
    run(f, 2, keys(), g => g.mode !== 'crashed');
    expect(f.mode).toBe('ground');
    expect(f.landing).toBe('getup');
    expect(f.ragdoll).toBeNull();
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
    expect(solid.canStand(f.pos[0], 100, f.pos[2], HERO_HEIGHT, BODY_RADIUS)).toBe(true);
    const z = Math.abs(f.pos[2]);
    run(f, 1.5, keys({ moveForward: Math.sign(f.pos[2]) }));
    expect(f.busy).toBe(false);
    expect(Math.abs(f.pos[2])).toBeGreaterThan(z + 1);
  });

  it('gets up on the adjacent roof when her hips hang over a deep crack', () => {
    const solid = new CitySolid([box(-5.15, 0, 50, 100, 5), box(5.15, 0, 50, 100, 5)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], bottom: -90, solid });
    f.mode = 'crashed';
    f.pos = [0, 101, 0];
    const at = Object.fromEntries(Object.entries(STANCE).map(([n, [x, y, z]]) => [n, [x, y + 101, z]])) as typeof STANCE;
    f.ragdoll = new Ragdoll(f.world, at, [0, -1, 0], DT, [0.3, 0, 0]);
    run(f, 5, keys(), g => g.mode !== 'crashed');
    expect(f.mode).toBe('ground');
    expect(f.landing).toBe('getup');
    expect(Math.abs(f.pos[0])).toBeGreaterThan(0.15);
    expect(f.pos[1] - f.hip).toBeCloseTo(100);
  });

  it('recognises a free step along a narrow passage at an angle', () => {
    const solid = new CitySolid([box(0, 0, 99, 100)]);
    onTestFinished(() => solid.rapier.free());
    const yaw = 0.3;
    for (const side of [-1, 1]) {
      solid.addRoofProp([side * 1.4 * Math.cos(yaw), 100, -side * 1.4 * Math.sin(yaw)], [2, 3, 12], yaw);
    }
    solid.focus([0, 100, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid });
    f.mode = 'crashed';
    f.pos = [0, 100.2, 0];
    (f as unknown as { wake(to: 'ground'): void }).wake('ground');
    expect(f.pos).toEqual([0, 100 + f.hip, 0]);
    run(f, 1.5, keys({ forward: true, cameraYaw: yaw }));
    expect(f.pos[2]).toBeGreaterThan(1);
  });

  it('restores her just outside a sealed pocket on the same roof', () => {
    const solid = new CitySolid([box(0, 0, 99, 100), box(0, 0, 100, 104, 0.5)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [5, 100, 0], yaw: 0 } });
    f.mode = 'crashed';
    f.pos = [0, 100.15, 0];
    expect(solid.canStand(0, 100, 0, HERO_HEIGHT, BODY_RADIUS)).toBe(true);
    waitForRescue(f);
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(100 + f.hip);
    expect(Math.hypot(f.pos[0], f.pos[2])).toBeLessThan(2);
    expect(Math.max(Math.abs(f.pos[0]), Math.abs(f.pos[2]))).toBeGreaterThan(0.5 + BODY_RADIUS);
    expect(f.prevPos).toEqual(f.pos);
    expect(f.checkpoint).toBe(f.world.spawn);
    run(f, 0.5, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(1);
  });

  it('slows down in a courtyard where a full-speed recovery would hit every wall', () => {
    const solid = new CitySolid([box(0, 0, 0, 200, 12)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid }, [0, 100, 0], [0, -12, 30]);
    f.mode = 'crashed';
    (f as unknown as { wake(to: 'flying'): void }).wake('flying');
    expect(f.mode).toBe('flying');
    expect(f.pos).toEqual([0, 100, 0]);
    expect(f.recover).toBe(1);
    run(f, 1.8, keys(), g => g.mode !== 'flying');
    expect(f.mode).toBe('flying');
  });

  it('restores her on top of a low slab if there is no way to stand beside it', () => {
    const solid = new CitySolid([box(0, 0, 99, 100), box(0, 0, 101, 101.5)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid });
    f.mode = 'crashed';
    f.pos = [0, 100.15, 0];
    waitForRescue(f);
    expect(f.pos).toEqual([0, 101.5 + f.hip, 0]);
    expect(f.prevPos).toEqual(f.pos);
    expect(f.busy).toBe(false);
  });

  it('finds open air close to the last ragdoll position when wedged inside a pillar', () => {
    const solid = new CitySolid([box(0, 0, 0, 200, 0.35)]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 100, 0], true);
    const f = flying({ ...world, blocks: [], updrafts: [], solid }, [0, 100, 0], [0, -10, 0]);
    f.mode = 'crashed';
    waitForRescue(f);
    expect(f.mode).toBe('flying');
    expect(f.pos[1]).toBeCloseTo(100);
    expect(Math.hypot(f.pos[0], f.pos[2])).toBeLessThan(3);
    expect(solid.touches(...f.pos, 0.5)).toBe(false);
    expect(f.prevPos).toEqual(f.pos);
    run(f, 1.8, keys(), g => g.mode !== 'flying');
    expect(f.mode).toBe('flying');
  });

  it('rechecks the pre-impact position before resorting to the checkpoint', () => {
    const solid = new CitySolid([box(0, 0, 99, 100, 40)]);
    onTestFinished(() => solid.rapier.free());
    solid.addRoofProp([0, 100, 0], [20, 20, 20], 0);
    solid.focus([0, 100, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [35, 100, 0], yaw: 0 } });
    f.placeAt([12, 100 + f.hip, 0], 0, false, [0, 0, 0]);
    f.shot([1, 0, 0], 1);
    f.pos = [0, 100.2, 0];
    waitForRescue(f);
    expect(f.pos).toEqual([12, 100 + f.hip, 0]);
    expect(f.checkpoint.pos).toEqual([35, 100, 0]);
    f.respawn();
    expect(f.pos).toEqual([35, 100 + f.hip, 0]);
  });

  it('still uses the checkpoint when the whole search area is solid', () => {
    const solid = new CitySolid([box(0, 0, 99, 100, 40)]);
    onTestFinished(() => solid.rapier.free());
    solid.addRoofProp([0, 100, 0], [20, 20, 20], 0);
    solid.focus([0, 100, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid, spawn: { pos: [35, 100, 0], yaw: 0 } });
    f.mode = 'crashed';
    f.pos = [0, 100.2, 0];
    waitForRescue(f);
    expect(f.pos).toEqual([35, 100 + f.hip, 0]);
  });

  it('finds room to stand beside a low overhang after a tumble', () => {
    const s = new CitySolid([box(0, 0, 0, 100), box(0, 0, 101, 102, 1)]);
    s.focus([0, 100, 0], true);
    const f = new Flyer({ ...world, blocks: [], updrafts: [], solid: s });
    f.mode = 'crashed';
    f.pos = [0, 100.15, 0];
    waitForRescue(f);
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
