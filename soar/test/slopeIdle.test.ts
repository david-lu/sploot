import { Texture, Vector3 } from 'three';
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { TOE_HEIGHT } from '../../monet/src/sneak';
import { Flyer } from '../src/flight';
import { CitySolid } from '../src/solid';
import { SkyWhale } from '../src/whale';
import type { Vec3, World } from '../src/world';
import { useCharacter } from './character';
import { DT, empty, keys } from './helpers';

describe('standing on an incline', () => {
  const fey = useCharacter();
  beforeAll(() => CitySolid.ready);
  const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
  const sides = ['L', 'R'] as const;

  function stand(world: World, pos: Vec3, yaw: number) {
    const f = new Flyer({ ...world, spawn: { pos, yaw } });
    f.hip = fey.hipHeight;
    f.respawn();
    f.step(keys(), DT);
    for (let i = 0; i < 90; i++) fey.update(f, 2 * DT);
    return f;
  }

  it.each([0, Math.PI, Math.PI / 2, -Math.PI / 2, 0.72])('keeps both soles on a fixed ramp at yaw %s', yaw => {
    // The triangles are the only source of the slope. No moving foothold.
    const solid = new CitySolid([{ centre: [0, 5, 0], reach: 10, mesh: () => ({
      vertices: new Float32Array([-4, 8, -4, -4, 2, 4, 4, 2, 4, 4, 8, -4]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    }) }]);
    onTestFinished(() => solid.rapier.free());
    solid.focus([0, 5, 0], true);
    const f = stand({ ...empty, solid }, [0, 5, 0], yaw);
    expect(f.riding).toBe(false);
    const floor = new Vector3(0, 5, 0), normal = new Vector3(0, 0.8, 0.6);
    const toes = sides.map(side => joint('toe' + side));
    const hips = joint('hips');
    let sway = 0;
    for (let i = 0; i < 180; i++) {
      fey.update(f, 2 * DT);
      sway = Math.max(sway, joint('hips').distanceTo(hips));
      const head = joint('head');
      expect(Math.hypot(head.x, head.z)).toBeLessThan(0.14);
      for (const [k, side] of sides.entries()) {
        const toe = joint('toe' + side);
        expect(toe.distanceTo(toes[k])).toBeLessThan(0.001);
        // On a traverse the uphill edge bears the load.
        const clearance = toe.sub(floor).dot(normal) - TOE_HEIGHT;
        expect(clearance).toBeGreaterThan(-0.001);
        expect(clearance).toBeLessThan(0.015);
        const knee = fey.root.getObjectByName('lowerLeg' + side)!.quaternion;
        expect(Math.abs(knee.y) + Math.abs(knee.z)).toBeLessThan(0.001);
      }
    }
    expect(sway).toBeGreaterThan(0.01);
  });

  it('finds the height under each foot independently of the centre triangle', () => {
    // A second patch under the left foot, 5 cm above the centre plane.
    const movingFloor = { minHeight: 1, sample(x: number, z: number) {
      const point: Vec3 = [x, 5 - 0.75 * z + (x > 0.1 ? 0.05 : 0), z];
      return { point, normal: [0, 0.8, 0.6] as Vec3, at: () => point };
    } };
    const f = stand({ ...empty, movingFloor }, [0, 5, 0], 0);
    expect(f.riding).toBe(true);
    for (const side of sides) {
      const p = joint('toe' + side);
      const ground = movingFloor.sample(p.x, p.z).point[1];
      expect((p.y - ground) * 0.8).toBeCloseTo(TOE_HEIGHT, 3);
    }
  });

  it('eases in as the ground banks and gives the pose back to running, crouching and level idle', () => {
    let bank = 0;
    const movingFloor = { minHeight: 1, sample(x: number, z: number) {
      const point: Vec3 = [x, 5 - Math.tan(bank) * x, z];
      return { point, normal: [Math.sin(bank), Math.cos(bank), 0] as Vec3, at: () => point };
    } };
    const f = stand({ ...empty, movingFloor }, [0, 5, 0], 0);
    function frames(count: number, forward = false) {
      for (let i = 0; i < count; i++) {
        f.step(keys({ forward }), DT);
        fey.update(f, DT);
      }
      return fey['balance'];
    }
    expect(frames(1)).toBe(0);
    bank = 0.6;
    expect(frames(10)).toBeGreaterThan(0);
    expect(frames(1)).toBeLessThan(1);
    expect(frames(20)).toBe(1);
    expect(frames(90, true)).toBe(0);
    expect(frames(150)).toBeGreaterThan(0.99);
    f.toggleCrouch();
    expect(frames(60)).toBe(0);
    f.toggleCrouch();
    expect(frames(60)).toBeGreaterThan(0.99);
    bank = 0;
    expect(frames(60)).toBe(0);
  });

  it('balances as the whale banks, then releases the stance on takeoff', () => {
    const whale = new SkyWhale(new Texture()), movingFloor = whale.floor;
    movingFloor.time = 8;
    const spot = movingFloor.sample(-70, 1391.25)!;
    const f = stand({ ...empty, movingFloor }, spot.point, Math.atan2(spot.normal[0], spot.normal[2]));
    for (let i = 0; i < 120; i++) {
      movingFloor.time += DT;
      f.step(keys(), DT);
      fey.update(f, DT);
      expect(f.riding).toBe(true);
      const head = joint('head');
      expect(Math.hypot(head.x - f.pos[0], head.z - f.pos[2])).toBeLessThan(0.1);
      for (const side of sides) {
        const p = joint('toe' + side);
        const hit = movingFloor.sample(p.x, p.z)!;
        expect((p.y - hit.point[1]) * hit.normal[1]).toBeCloseTo(TOE_HEIGHT, 2);
      }
    }
    for (let i = 0; i < 40; i++) {
      movingFloor.time += DT;
      f.step(keys({ jump: i === 0 }), DT);
      fey.update(f, DT);
    }
    expect(f.mode).toBe('air');
    expect(fey.state.jump).toBeGreaterThan(0.9);
    expect(fey['balance']).toBe(0);
  });
});
