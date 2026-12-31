import * as THREE from 'three';
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { skyWhale } from './skyWhale';
import { CitySolid } from '../src/solid';
import { Flyer, type Controls } from '../src/flight';
import { floorBelow, makeWorld, type Vec3 } from '../src/world';
import { Ragdoll } from '../src/ragdoll';
import { DT, STANCE, flying, keys } from './helpers';

function setup(t = 8) {
  const whale = skyWhale();
  const floor = whale.floor;
  floor.time = t;
  whale.update(t);
  const solid = new CitySolid([]);
  onTestFinished(() => solid.rapier.free());
  const world = { ...makeWorld(), movingFloor: floor, solid };
  function step(f: Flyer, c: Controls = keys()) {
    floor.time += DT;
    whale.collider.update(solid.rapier, f.pos);
    f.step(c, DT);
  }
  return { world, whale, floor, step };
}

describe('sky whale', () => {
  beforeAll(() => CitySolid.ready);

  it('keeps the spine, fluke and elbow pivots at their baked positions', () => {
    const { boneInverses } = skyWhale().skeleton;
    const pivot = (i: number) => new THREE.Vector3().setFromMatrixPosition(boneInverses[i].clone().invert());
    // Adding the model-space positions as offsets puts the last spine
    // joint at -72, well past the end of the animal.
    expect([1, 2, 3, 4, 9, 10].map(i => pivot(i).z)).toEqual([0, -12, -24, -36, -44, -44]);
    expect(pivot(6).x).toBe(-21.5);
    expect(pivot(8).x).toBe(21.5);
  });

  it('carries the stroke from the back to the flukes and eases into a glide', () => {
    const whale = skyWhale();
    function sweep(joint: number, start: number) {
      const heights: number[] = [];
      for (let t = start; t <= start + 12; t += 0.25) {
        whale.update(t);
        whale.updateMatrixWorld();
        heights.push(whale.skeleton.bones[joint].matrixWorld.elements[13] - whale.position.y);
      }
      const high = Math.max(...heights);
      return { peak: heights.indexOf(high) * 0.25, travel: high - Math.min(...heights) };
    }
    const back = sweep(2, 0), tail = sweep(9, 0), glide = sweep(9, 30);
    expect(tail.peak).toBeGreaterThan(back.peak);
    expect(tail.travel).toBeGreaterThan(3 * back.travel);
    expect(glide.travel).toBeLessThan(tail.travel / 2);
  });

  it('closes each seam with two oppositely wound faces and no stretched or collapsed edges', () => {
    const { geometry } = setup().whale;
    const index = geometry.index!.array, p = geometry.attributes.position;
    const edges = new Set<number>(), a = new THREE.Vector3(), b = new THREE.Vector3();
    // The colour map's seams repeat a vertex. Match those by position.
    const places = new Map<string, number>();
    const welded = Array.from({ length: p.count }, (_, i) => {
      const key = a.fromBufferAttribute(p, i).toArray().join();
      if (!places.has(key)) places.set(key, i);
      return places.get(key)!;
    });
    expect(places.size).toBeGreaterThan(0.9 * p.count);
    let shortest = Infinity, longest = 0;
    for (let i = 0; i < index.length; i++) {
      const u = welded[index[i]], v = welded[index[i % 3 === 2 ? i - 2 : i + 1]];
      if (!edges.delete(v * p.count + u)) edges.add(u * p.count + v);
      const length = a.fromBufferAttribute(p, u).distanceTo(b.fromBufferAttribute(p, v));
      shortest = Math.min(shortest, length);
      longest = Math.max(longest, length);
    }
    expect(edges.size).toBe(0);
    expect(shortest).toBeGreaterThan(1e-6);
    expect(longest).toBeLessThan(6);
  });

  it('predicts the same surface that is drawn, without moving the render pose', () => {
    const { whale, floor } = setup();
    const start = whale.position.clone();
    const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
    for (const t of [8, 23, 64, 98, 150]) {
      floor.time = t;
      whale.update(t + 2);
      whale.updateMatrixWorld();
      for (const z of [30, 10, 0, -15, -28]) {
        const p = new THREE.Vector3(0, 0, z).applyMatrix4(whale.matrixWorld);
        ray.ray.origin.set(p.x, 3600, p.z);
        const hit = ray.intersectObject(whale, false)[0];
        const spot = floor.sample(p.x, p.z, 2);
        expect(spot?.point[1]).toBeCloseTo(hit.point.y, 3);
        expect(spot?.at(2)[1]).toBeCloseTo(hit.point.y, 3);
      }
    }
    whale.update(8);
    floor.sample(start.x, start.z, 4);
    expect(whale.position).toEqual(start);
  });

  it('keeps the outer flippers and flexing flukes in the landing probes', () => {
    const { whale, floor, world } = setup();
    const position = whale.geometry.attributes.position;
    const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
    const p = new THREE.Vector3();
    for (const [x, z] of [[19, 11], [-19, 11], [13, -47], [-13, -47]]) {
      // Follow a column through the middle of the blade as it turns.
      let distance = Infinity, index = 0;
      for (let i = 0; i < position.count; i++) {
        const d = (position.getX(i) - x) ** 2 + (position.getZ(i) - z) ** 2;
        if (d < distance) { distance = d; index = i; }
      }
      expect(distance).toBeLessThan(1);
      for (const t of [2, 15]) {
        whale.update(t);
        whale.updateMatrixWorld();
        whale.getVertexPosition(index, p).applyMatrix4(whale.matrixWorld);
        ray.ray.origin.set(p.x + .03, 3600, p.z + .03);
        const hit = ray.intersectObject(whale, false)[0];
        const spot = floor.sample(ray.ray.origin.x, ray.ray.origin.z, t - floor.time);
        expect(spot?.point[1]).toBeCloseTo(hit.point.y, 3);
        floor.time = t;
        whale.collider.update(world.solid.rapier, hit.point.toArray());
        world.solid.rapier.step();
        expect(world.solid.touches(...hit.point.toArray(), .005)).toBe(true);
      }
    }
  });

  it('loads a solid moving body, catches a side strike and unloads on departure', () => {
    const { world, step, whale } = setup();
    const { solid } = world;
    const { x, y, z } = whale.position;
    const f = flying(world, [x, y, z + 100], [0, 0, -48]);
    step(f);
    expect(solid.rapier.bodies.len()).toBe(1);
    expect(solid.blocked([x, y - 120, z], [x, y, z])).toBe(true);
    const belly = solid.sweep([x, y - 120, z], [x, y, z], .5);
    expect(belly?.moving).toBe(true);
    expect(belly?.normal[1]).toBeLessThan(-.8);
    expect(solid.floorBelow(x, y + 120, z)).toBeNull();
    for (let i = 0; i < 120 && f.mode === 'flying'; i++) step(f);
    expect(f.mode).toBe('crashed');
    expect(f.pos[2]).toBeGreaterThan(z + 60);
    f.respawn();
    step(f);
    expect(solid.rapier.bodies.len()).toBe(0);
    expect(solid.rapier.colliders.len()).toBe(0);
  });

  it('supports a fallen player in the same physics world and lets her stand up again', () => {
    const { world, floor, step } = setup();
    const [x, y, z] = floor.sample(-80, 1440)!.point;
    const f = new Flyer(world);
    f.mode = 'crashed';
    f.pos = [x, y + .5, z];
    // Prone, falling onto the back with the whale's forward velocity.
    const at = Object.fromEntries(Object.entries(STANCE).map(([n, p]) =>
      [n, [p[0] + x, f.pos[1] - p[2], p[1] + z]])) as typeof STANCE;
    f.ragdoll = new Ragdoll(world, at, [-20, -2, 0], DT);
    for (let i = 0; i < 5 / DT && f.mode === 'crashed'; i++) step(f);
    expect(f.mode).toBe('ground');
    expect(f.riding).toBe(true);
  });

  it('brakes into a running landing and holds the planted spot through a bank', () => {
    const { floor, step, world } = setup();
    const start = floor.sample(0, 1440)!.point;
    const f = flying(world, [0, start[1] + 9, 1440], [-41, -5, 0]);
    let folding = false, assisted = false;
    for (let i = 0; i < 5 / DT && f.mode === 'flying'; i++) {
      step(f, keys({ brakeTrigger: true }));
      folding ||= Number.isFinite(f.contactIn);
      assisted ||= f.landAssist > 0.1;
    }
    expect(folding).toBe(true);
    expect(assisted).toBe(true);
    expect(f.mode).toBe('ground');
    expect(f.riding).toBe(true);
    for (let i = 0; i < 2 / DT; i++) step(f);
    const spot = floor.sample(f.pos[0], f.pos[2])!;
    const end = spot.at(12);
    for (let i = 0; i < 12 / DT; i++) step(f);
    expect(f.riding).toBe(true);
    expect(f.altitude).toBeCloseTo(f.hip, 4);
    expect(f.pos[0]).toBeCloseTo(end[0], 3);
    expect(f.pos[2]).toBeCloseTo(end[2], 3);
    expect(world.solid.touches(...end, .005)).toBe(true);
    expect(world.solid.touches(...f.pos, .35)).toBe(false);
    expect(f.checkpoint).toBe(world.spawn);
  });

  it('settles onto the rising shoulder without flaring over a false ledge', () => {
    const { floor, step, world, whale } = setup(7.6);
    const x = whale.position.x - 70, z = 1418;
    const start = floor.sample(x, z)!.point;
    const f = flying(world, [x, start[1] + 26, z], [-45, -9, 0]);
    for (let i = 0; i < 5 / DT && f.mode === 'flying'; i++) {
      step(f, keys({ brakeTrigger: i * DT >= .5 }));
    }
    expect(f.riding).toBe(true);
  });

  it('turns the rider with the whale until she jumps, even after a predictive probe', () => {
    const { floor, world, step } = setup();
    const heading = () => {
      const m = floor.currentPose().matrixWorld.elements;
      return Math.atan2(m[8], m[10]);
    };
    const [x, y, z] = floor.sample(-80, 1440)!.point;
    const f = new Flyer(world);
    f.placeAt([x, y + f.hip, z], 0.4, false, [0, 0, 0]);
    step(f);
    const start = heading(), yaw = f.yaw;
    floor.sample(f.pos[0], f.pos[2], 1);
    for (let i = 0; i < 2 / DT; i++) step(f);
    expect(f.riding).toBe(true);
    expect(Math.abs(heading() - start)).toBeGreaterThan(0.001);
    expect(f.yaw - yaw).toBeCloseTo(heading() - start, 6);
    expect(f.rideYaw).toBeCloseTo(f.yaw - yaw, 6);
    step(f, keys({ jump: true }));
    const launch = f.yaw;
    for (let i = 0; i < 12; i++) step(f);
    expect(f.riding).toBe(false);
    expect(f.yaw).toBeCloseTo(launch, 6);
  });

  it('carries a walker, gives a jump forward momentum and releases her on reset', () => {
    const { floor, world, step } = setup();
    const p = floor.sample(-80, 1440)!.point;
    const f = new Flyer(world);
    f.placeAt([p[0], p[1] + f.hip, p[2]], 0, false, [0, 0, 0]);
    step(f);
    expect(f.riding).toBe(true);
    const standing = floor.sample(f.pos[0], f.pos[2])!.at(1);
    for (let i = 0; i < 1 / DT; i++) step(f, keys({ forward: true }));
    expect(f.pos[2]).toBeGreaterThan(standing[2] + 2);
    expect(f.riding).toBe(true);
    step(f, keys({ jump: true }));
    expect(f.mode).toBe('air');
    expect(f.riding).toBe(false);
    expect(f.vel[0]).toBeLessThan(-15);
    for (let i = 0; i < 2 / DT; i++) step(f);
    expect(f.riding).toBe(true);
    f.respawn();
    step(f);
    expect(f.riding).toBe(false);
    expect(f.pos[0]).toBe(0);
  });

  it('leaves air underneath and stays nearly level over a full orbit', () => {
    const { world, whale, step } = setup();
    const p: Vec3 = [0, 1700, 1440];
    const f = flying(world, p, [-40, -6, 0]);
    expect(floorBelow(world, ...p)).toBeLessThan(1700);
    for (let i = 0; i < 120; i++) step(f);
    expect(f.mode).toBe('flying');
    expect(f.landAssist).toBe(0);
    const roof = Math.max(...world.blocks.map(b => b.max[1]));
    const radius = whale.boundingSphere!.radius * whale.scale.x;
    let high = 0, low = Infinity;
    for (let t = 0; t <= 256; t++) {
      whale.update(t);
      expect(whale.position.y - radius).toBeGreaterThan(roof);
      high = Math.max(high, whale.position.y);
      low = Math.min(low, whale.position.y);
    }
    expect(low).toBeCloseTo(1940, -1);
    expect(high - low).toBeLessThan(51);
  });
});
