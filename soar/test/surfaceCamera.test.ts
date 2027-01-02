import { PerspectiveCamera, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { ChaseCamera } from '../src/camera';
import { Flyer } from '../src/flight';
import { BOARD } from '../src/mounting';
import { DT, empty, keys, run } from './helpers';

it.each([30, 60, 120, 144])('follows a vault from the roof into a coasting ride at %i fps', fps => {
  const world = { ...empty, spawn: { pos: [0, 0, 0] as [number, number, number], yaw: 0 } };
  for (const speed of [0, 2, -7, 14, 22, -30]) {
    const f = new Flyer(world);
    f.step(keys({ summon: true }), DT);
    run(f, 3.2);
    const w = f.walrus!;
    w.yaw = w.yawRate = w.steer = w.bank = 0;
    w.seat = [3.15, 2.12, 0];
    w.previous = [...w.seat];
    w.velocity[2] = speed;
    const chase = new ChaseCamera(), camera = new PerspectiveCamera(62, 16 / 9);
    const dt = 1 / fps, blend = 1 - Math.exp(-20 * dt);
    const back = new Vector3(0, Math.sin(0.29), -Math.cos(0.29));
    const eye = camera.position.set(...f.pos).addScaledVector(back, chase.distance);
    eye.y += chase.lift;
    chase.reset(eye);
    const velocity = new Vector3();
    let jump = true, acc = 0, planted = false;
    for (let i = 0; i <= 1.5 * fps; i++) {
      // Match the game's fixed steps and interpolated rider and seat.
      if (i) acc += dt;
      while (acc >= DT) {
        f.step(keys({ jump }), DT);
        jump = false;
        acc -= DT;
      }
      f.renderAlpha = acc / DT;
      const at = new Vector3(...f.prevPos).lerp(new Vector3(...f.pos), f.renderAlpha);
      f.renderPos = at.toArray();
      chase.frame(f, false, 1, dt);
      const target = at.clone();
      target.y += chase.lift;
      const want = target.clone().addScaledVector(back, chase.distance);
      const before = eye.clone();
      const aim = chase.follow(world, target, want, eye, blend, dt, f.mode === 'ground' ? 0 : undefined, f);
      const next = eye.clone().sub(before).divideScalar(dt);
      const acceleration = next.distanceTo(velocity) / dt;
      velocity.copy(next);
      expect(eye.clone().sub(aim).angleTo(back)).toBeLessThan(0.003);
      // No surge as the vault hands over to the normal riding camera.
      if (f.modeTime > BOARD.duration - 0.04 || !speed) expect(acceleration).toBeLessThan(50);

      if (!planted && w.entry && w.boardPhase(f.renderAlpha) >= BOARD.grip) {
        planted = true;
        const seat = new Vector3(...w.previous).lerp(new Vector3(...w.seat), f.renderAlpha);
        const [x, y, z] = w.entry.move.contact;
        const palm = new Vector3(w.entry.side * x, y, z).multiplyScalar(0.01).add(seat);
        camera.lookAt(aim);
        camera.updateMatrixWorld();
        palm.project(camera);
        expect(Math.abs(palm.x)).toBeLessThan(0.55);
        expect(Math.abs(palm.y)).toBeLessThan(0.55);
        expect(aim.distanceTo(at)).toBeLessThan(1.7);
      }
    }
    expect(planted).toBe(true);
    expect(w.entry).toBeUndefined();
    expect(f.mode).toBe('mounted');
  }
});
