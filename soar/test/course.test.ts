import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { ChaseCamera } from '../src/camera';
import { areas, courseGeometry, courseWorld, laneX, slopes } from '../src/course';
import { CitySolid } from '../src/solid';
import { Flyer } from '../src/flight';
import type { World } from '../src/world';
import { DT, keys, run, wrap } from './helpers';

let world: World;
beforeAll(async () => { await CitySolid.ready; world = courseWorld(courseGeometry()); });
afterAll(() => world.solid?.rapier?.free());

function start(name: string) {
  const f = new Flyer(world);
  f.hip = 0.8945;
  f.checkpoint = areas.find(a => a.id === name)!;
  f.respawn();
  return f;
}

const forward = keys({ forward: true });
const jump = keys({ forward: true, jump: true });

describe('movement park', () => {
  it.each(areas)('has clear footing at $title', ({ pos }) => {
    expect(world.solid!.floorBelow(pos[0], pos[1] + 1, pos[2])).toBeCloseTo(pos[1], 3);
    expect(world.solid!.canStand(...pos, 1.8, 0.35)).toBe(true);
  });

  it('runs over the central funbox and up the stair set', () => {
    for (const [x, z, y] of [[0, 5, 1.1], [-8, 4, 2.1]]) {
      const f = start('plaza');
      f.pos[0] = x;
      run(f, 7, forward, g => g.pos[2] >= z);
      expect(f.mode).toBe('ground');
      expect(f.pos[1] - f.hip).toBeCloseTo(y, 2);
    }
  });

  it('carries a slide down the 30 degree bank and slows on the paving', () => {
    const f = start('banks');
    f.placeAt([laneX(0), 3.8 + f.hip, 10], Math.PI, false, [0, 0, 0]);
    run(f, 0.5, keys({ forward: true, shift: true, cameraYaw: Math.PI }));
    expect(f.canSlide).toBe(true);
    f.toggleCrouch();
    run(f, 2, keys(), g => g.pos[2] < 0.8);
    expect(f.sliding).toBe(true);
    expect(f.pos[1]).toBeCloseTo(f.hip, 3);
    const speed = -f.vel[2];
    expect(speed).toBeGreaterThan(f.sprintSpeed);
    run(f, 0.3);
    expect(-f.vel[2]).toBeLessThan(speed);
  });

  it.each(slopes)('crosses the %i degree bank from the plaza', angle => {
    const f = start('banks');
    f.pos[0] = laneX(slopes.indexOf(angle));
    run(f, 2.6, forward);
    if (angle > 45) f.step(jump, DT);
    run(f, 9, forward, g => g.pos[2] > 9);
    expect(f.pos[2]).toBeGreaterThan(9);
    expect(f.pos[1] - f.hip).toBeCloseTo(3.8);
  });

  it('keeps continuous footing across the tops of all five banks', () => {
    const f = start('banks'), z = 9, yaw = -Math.PI / 2;
    const across = keys({ forward: true, cameraYaw: yaw });
    f.placeAt([laneX(0), 3.8 + f.hip, z], yaw, false, [0, 0, 0]);
    // A run can skip a narrow seam, so also check each join directly.
    for (let i = 1; i < slopes.length; i++) {
      const x = (laneX(i - 1) + laneX(i)) / 2;
      expect(world.solid!.floorBelow(x, 4, z)).toBeCloseTo(3.8, 4);
    }
    run(f, 6, across, g => {
      expect(g.mode).toBe('ground');
      expect(g.pos[1] - g.hip).toBeCloseTo(3.8, 4);
      return g.pos[0] <= laneX(slopes.length - 1);
    });
    expect(f.pos[0]).toBeLessThanOrEqual(laneX(slopes.length - 1));
    // The outside of the last bank is still a real drop.
    run(f, 1, across, g => g.mode !== 'ground');
    expect(f.mode).toBe('air');
  });

  it('turns the outside corner of the boulder and climbs its inclined top', () => {
    const f = start('boulders');
    run(f, 2, forward);
    f.step(jump, DT);
    run(f, 1, forward, g => !!g.wall);
    run(f, 5, keys({ left: true }), g => g.pos[2] > 15);
    expect(f.yaw).toBeCloseTo(-Math.PI / 2);
    run(f, 7, forward, g => g.mode === 'ground');
    expect(f.pos[1]).toBeGreaterThan(6.5);
    expect(f.mode).toBe('ground');
  });

  it('uses a wall jump to clear the broken band beside the main wall', () => {
    const f = start('wall');
    f.pos[0] = 12.5;
    run(f, 2, forward);
    f.step(jump, DT);
    run(f, 1, forward);
    expect(f.wall).toBeTruthy();
    f.step(jump, DT);
    run(f, 9, forward, g => g.mode === 'ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(10, 2);
  });

  it('can repeat a braked wall catch from the flight deck', () => {
    const f = start('flight');
    f.placeAt([0, 20.5, 62], Math.PI, true, [0, -1.5, -24]);
    run(f, 2, keys({ brake: true }), g => g.mode !== 'flying');
    expect(f.wall).toBeTruthy();
    f.respawn();
    expect(f.pos[1] - f.hip).toBe(19);
    expect(f.wall).toBeNull();
  });

  it('reaches the bottom of the bowl and climbs out on the far side', () => {
    const f = start('bowl');
    run(f, 6, forward, g => g.pos[2] > 3);
    expect(f.pos[1] - f.hip).toBeCloseTo(-3.2, 2);
    run(f, 3, forward);
    f.step(jump, DT);
    run(f, 6, forward, g => g.pos[2] > 13);
    expect(f.pos[2]).toBeGreaterThan(13);
  });

  it('runs back out of the bowl on its shallow side without jumping', () => {
    const f = start('bowl');
    f.placeAt([28, -3.2 + f.hip, 3], Math.PI, false, [0, 0, 0]);
    run(f, 6, keys({ forward: true, cameraYaw: Math.PI }), g => g.pos[2] < -7);
    expect(f.pos[2]).toBeLessThan(-7);
    expect(f.pos[1] - f.hip).toBeCloseTo(0, 2);
    expect(f.mode).toBe('ground');
  });

  it('runs into a quarter pipe and climbs from the steep part to the top without jumping', () => {
    const f = start('plaza');
    f.pos[0] = 9;
    run(f, 4, forward, g => !!g.wall);
    expect(f.wall).toBeTruthy();
    run(f, 6, forward, g => g.pos[2] > 1);
    expect(f.pos[2]).toBeGreaterThan(1);
    expect(f.pos[1] - f.hip).toBeCloseTo(3.4, 2);
  });
});

describe('Ridge', () => {
  function approach(x: number, z: number, yaw: number) {
    const f = start('ridge');
    const floor = world.solid!.floorBelow(x, 18, z)!;
    f.placeAt([x, floor + f.hip, z], yaw, false, [0, 0, 0]);
    return { f, input: keys({ forward: true, cameraYaw: yaw }) };
  }

  it('follows the trail under the bridge and up the summit without a jump', () => {
    const f = start('ridge');
    run(f, 8, forward, g => g.pos[2] > 49);
    expect(f.pos[1] - f.hip).toBeLessThan(-1.2);
    run(f, 6, forward, g => !!g.wall);
    expect(f.wall).toBeTruthy();
    run(f, 8, forward, g => g.mode === 'ground');
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeGreaterThan(9.3);
  });

  it.each([47.75, 49, 50])('steps from the stone bridge onto its slanted west bank at z=%s', z => {
    const { f, input } = approach(30, z, -Math.PI / 2);
    run(f, 2, input, g => g.mode !== 'ground' || g.pos[0] < 25);
    expect(f.pos[0]).toBeLessThan(25);
    expect(f.pos[1] - f.hip).toBeGreaterThan(5.6);
    expect(f.pos[1] - f.hip).toBeCloseTo(world.solid!.floorBelow(f.pos[0], 10, z)!, 2);
    expect(f.mode).toBe('ground');
  });

  it.each([[39.5, 39.5, -1.84], [39.35, 39.6, -1.65]])('walks over the short steep bevel on the low boulder from x=%s', (x, z, yaw) => {
    const { f, input } = approach(x, z, yaw);
    run(f, 1, input, g => g.mode !== 'ground' || g.pos[0] < 37.85);
    expect(f.pos[0]).toBeLessThan(37.85);
    expect(f.pos[1] - f.hip).toBeGreaterThan(2.1);
    expect(f.mode).toBe('ground');
  });

  it('grabs the slanted lip above the boulder after a single tap', () => {
    const { f, input } = approach(38.8, 39.9, -0.76);
    run(f, 0.35, input);
    expect(f.mode).toBe('ground');
    f.step({ ...input, jump: true }, DT);
    run(f, 0.8, keys(), g => !!g.climb);
    expect(f.climb).toBeTruthy();
    run(f, 1.3);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeGreaterThan(3.8);
  });

  it.each([-1, 1])('traverses the tilted facets of the buttress in direction %s', side => {
    const { f, input } = approach(23, 30, 0);
    run(f, 3.7, input);
    const height = f.pos[1];
    let turns = 0, yaw = f.yaw;
    run(f, 6, keys({ moveRight: side }), g => {
      if (g.wall?.corner) turns++;
      expect(Math.abs(g.yaw - yaw)).toBeLessThan(0.04);
      yaw = g.yaw;
      return !g.wall || g.pos[2] > 39;
    });
    expect(turns).toBeGreaterThan(30);
    expect(f.wall).toBeTruthy();
    expect(f.pos[2]).toBeGreaterThan(39);
    expect(f.pos[1]).toBeCloseTo(height, 1);
  });

  it('can lower onto a tapered wall from a pitched summit', () => {
    const { f, input } = approach(30, 62.8, Math.PI);
    const chase = new ChaseCamera(), orbit = { yaw: Math.PI, pitch: 0.12 };
    f.toggleCrouch();
    for (let i = 0; i < 3 / DT; i++) {
      const previous = f.climbHeading;
      f.step({ ...input, cameraYaw: orbit.yaw }, DT);
      chase.followClimb(orbit, f, previous);
    }
    expect(f.wall?.lowered).toBe(true);
    expect(orbit.pitch).toBeCloseTo(f.wall!.face.tilt, 3);
    expect(wrap(orbit.yaw - f.wall!.face.yaw)).toBeCloseTo(0, 3);
    expect(f.pos[1]).toBeGreaterThan(8);
    f.toggleCrouch();
    run(f, 0.25);
    expect(f.climbing).toBe(false);
    expect(f.vel[1]).toBeLessThan(-1);
  });
});
