import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { FlightLook } from '../src/camera';
import { DT, climb, gliding, heading, keys, run } from './helpers';

const right = new Vector3(1, 0, 0), up = new Vector3(0, 1, 0);
const atRest = { spin: 0, lean: 0 };

describe('steering with the flight camera', () => {
  it('leaves the controls alone when only the chase camera moves', () => {
    const look = new FlightLook(true);
    for (const angle of [0, 0.4, 1.8, Math.PI, -1]) {
      look.follow(new Quaternion().setFromAxisAngle(right, angle), DT, true);
      const c = keys();
      look.steer(c, { spin: 0.3, lean: 0.5 });
      expect(c).toEqual(keys());
    }
  });

  it('pans horizontally from the eye while gliding, without orbiting or tilting the horizon', () => {
    const camera = new PerspectiveCamera(62, 1.5);
    camera.position.set(4, 10, 2);
    camera.rotateX(-0.4);
    const before = camera.getWorldDirection(new Vector3());
    const look = new FlightLook(true);
    look.move(0.5, 0);
    look.aim(camera);
    const after = camera.getWorldDirection(new Vector3());
    expect(camera.position.toArray()).toEqual([4, 10, 2]);
    expect(after.x).toBeGreaterThan(0.1);
    expect(after.y).toBeCloseTo(before.y);
    expect(right.clone().applyQuaternion(camera.quaternion).y).toBeCloseTo(0);
  });

  it('still pans across the screen when looking straight down or going over the top', () => {
    for (const pitch of [-Math.PI / 2, Math.PI / 2, Math.PI]) {
      const camera = new PerspectiveCamera(62, 1.5);
      camera.rotateX(pitch);
      const screenRight = right.clone().applyQuaternion(camera.quaternion);
      const look = new FlightLook(true);
      look.move(-0.5, 0);
      look.aim(camera);
      expect(camera.getWorldDirection(new Vector3()).dot(screenRight)).toBeLessThan(-0.1);
    }
  });

  it.each([-0.5, 0.5])('banks toward a %s radian pan and levels out even while the mouse stays held', (angle) => {
    const f = gliding(), look = new FlightLook(true);
    const frame = new Quaternion().setFromAxisAngle(up, Math.PI);
    look.follow(frame, 0, true);
    look.move(angle, 0);
    run(f, 3, () => {
      const c = keys();
      look.steer(c, f);
      frame.slerp(new Quaternion().setFromAxisAngle(up, Math.PI + heading(f.vel)), 1 - Math.exp(-6 * DT));
      look.follow(frame, DT, true);
      return c;
    });
    expect(heading(f.vel)).toBeCloseTo(-angle, 1);
    expect(Math.abs(f.bank)).toBeLessThan(0.05);
    expect(Math.abs(f.spin)).toBeLessThan(0.05);
  });

  it('dives on down and flares on up with no movement keys', () => {
    for (const sign of [-1, 1]) {
      const f = gliding(), initial = climb(f.vel), look = new FlightLook(true);
      look.move(0, sign * 0.25);
      run(f, 0.7, () => {
        const c = keys();
        look.steer(c, f);
        return c;
      });
      expect(sign * (initial - climb(f.vel))).toBeGreaterThan(0.1);
    }
  });

  it('goes straight from a long dive command to a full flare on a short pull-up', () => {
    const look = new FlightLook(true);
    look.move(0, 1.5);
    const dive = keys();
    look.steer(dive, atRest);
    expect(dive.moveForward).toBe(1);
    look.move(0, -0.175);
    const flare = keys();
    look.steer(flare, atRest);
    expect(flare.moveForward).toBe(keys({ back: true }).moveForward);
  });

  it.each([15, 60, 120])('releases pitch during a held horizontal pan at %i fps', (fps) => {
    const look = new FlightLook(true), frame = new Quaternion();
    look.move(0, 1);
    for (let i = 0; i < fps / 2; i++) {
      look.move(0.3 / fps, 0);
      look.follow(frame, 1 / fps, true);
    }
    const c = keys();
    look.steer(c, atRest);
    expect(c.moveForward).toBe(0);
    expect(c.moveRight).toBeGreaterThan(0);
  });

  it('filters small vertical slips but combines small movements in a deliberate pull', () => {
    const look = new FlightLook(true);
    look.move(0.2, 0.015);
    const pan = keys();
    look.steer(pan, atRest);
    expect(pan.moveForward).toBe(0);
    look.follow(new Quaternion(), 0.25, false);
    for (let i = 0; i < 5; i++) look.move(0, -0.005);
    const pull = keys();
    look.steer(pull, atRest);
    expect(pull.moveForward).toBeLessThan(0);
  });

  it('gives a manual bank priority without cancelling a dive, and clears the bank on release', () => {
    const look = new FlightLook(true);
    look.move(0.5, 0.2);
    const c = keys({ moveRight: -0.4 });
    look.steer(c, atRest);
    expect(c.moveRight).toBe(-0.4);
    expect(c.moveForward).toBeGreaterThan(0);
    const released = keys();
    look.steer(released, atRest);
    expect(released.moveRight).toBe(0);
    look.reset();
    const neutral = keys();
    look.steer(neutral, atRest);
    expect(neutral).toEqual(keys());
  });

  it('keeps free look independent of flight and recentres after release', () => {
    const look = new FlightLook(false), c = keys();
    look.move(2, -0.8);
    look.follow(new Quaternion().setFromAxisAngle(up, 0.6), 2, true);
    look.steer(c, atRest);
    expect(c).toEqual(keys());
    expect(look.right).toBe(2);
    expect(look.down).toBe(-0.8);
    look.follow(new Quaternion(), 0.5, false);
    expect(look.right).toBeLessThan(1);
    expect(look.down).toBeGreaterThan(-0.4);
  });
});
