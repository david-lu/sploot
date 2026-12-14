import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SkyWhale } from '../src/whale';
import { Flyer, type Controls } from '../src/flight';
import { floorBelow, makeWorld, type Vec3 } from '../src/world';
import { DT, flying, keys } from './helpers';

function setup(t = 8) {
  const whale = new SkyWhale(new THREE.Texture());
  const floor = whale.floor;
  floor.time = t;
  whale.update(t);
  const world = { ...makeWorld(), movingFloor: floor };
  function step(f: Flyer, c: Controls = keys()) {
    floor.time += DT;
    f.step(c, DT);
  }
  return { world, whale, floor, step };
}

describe('sky whale', () => {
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
    const { whale, floor } = setup();
    const position = whale.geometry.attributes.position;
    const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
    const p = new THREE.Vector3();
    for (const [x, z] of [[19, 7], [-19, 7], [15, -46], [-15, -46]]) {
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
      }
    }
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

  it('leaves air under the whale and swims among the high clouds', () => {
    const { world, whale, step } = setup();
    const p: Vec3 = [0, 1700, 1440];
    const f = flying(world, p, [-40, -6, 0]);
    expect(floorBelow(world, ...p)).toBeLessThan(1700);
    for (let i = 0; i < 120; i++) step(f);
    expect(f.mode).toBe('flying');
    expect(f.landAssist).toBe(0);
    const roof = Math.max(...world.blocks.map(b => b.max[1]));
    const radius = whale.boundingSphere!.radius * whale.scale.x;
    let high = 0;
    for (let t = 0; t <= 256; t++) {
      whale.update(t);
      expect(whale.position.y - radius).toBeGreaterThan(roof);
      high = Math.max(high, whale.position.y);
    }
    expect(high).toBeGreaterThan(2500);
  });
});
