import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Bow, canAim } from '../src/bow';
import { STRING, type BowPose } from '../src/bowPose';
import { BowView } from '../src/bowView';
import { Flyer } from '../src/flight';
import { Gunners } from '../src/npcs';
import { useCharacter } from './character';
import { DT, empty, flying, keys, run } from './helpers';

describe('bow animation on Nessa’s rig', () => {
  const nessa = useCharacter();
  const view = new BowView();
  const arrow = view.held.getObjectByName('Arrow')!;
  const cords = ['Upper string', 'Lower string'].map(name => view.held.getObjectByName(name)!);
  const joint = (name: string) => nessa.root.getObjectByName(name)!.getWorldPosition(new Vector3());
  const ground = new Flyer(empty);
  ground.placeAt([0, ground.hip, 0], 0, false, [0, 0, 0]);
  const air = flying(empty, [30, 200, -15], [20, -8, 50]);

  function render(f: Flyer, bow: Bow, pose?: BowPose) {
    nessa.update(f, DT, pose);
    view.update(nessa, pose, bow, 1);
    view.held.updateMatrixWorld(true);
  }

  it('leans forward, switches the leading knee with travel and holds a steady aim through the idle', () => {
    const f = flying(empty, [0, 150, 0], [0, -6, 35]);
    const bow = new Bow(new Gunners(empty));
    bow.aiming = true;
    const frame = (seconds: number) => {
      bow.update(f, seconds);
      render(f, bow, bow.pose(f, 0, 0));
      expect(view.held.getWorldDirection(new Vector3()).z).toBeCloseTo(1, 4);
    };
    frame(0.5);
    expect(joint('head').z - joint('hips').z).toBeGreaterThan(0.18);
    const heights = Array.from({ length: 12 }, () => {
      frame(0.2);
      return joint('footL').y;
    });
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.06);
    f.vel = [35, -6, 0];
    frame(0.5);
    expect(joint('lowerLegL').y - joint('lowerLegR').y).toBeGreaterThan(0.12);
    f.vel = [-35, -6, 0];
    frame(0.5);
    expect(joint('lowerLegR').y - joint('lowerLegL').y).toBeGreaterThan(0.12);
  });

  it('turns through a full circle without straightening either knee or changing the flight path', () => {
    const f = flying(empty, [0, 150, 0], [0, -6, 35]);
    const bow = new Bow(new Gunners(empty));
    bow.aiming = true;
    bow.update(f, 0.5);
    let previous: Vector3 | undefined;
    for (let i = 0; i <= 72; i++) {
      const yaw = i * Math.PI / 36;
      render(f, bow, bow.pose(f, yaw, 0));
      const forward = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
      expect(view.held.getWorldDirection(new Vector3()).dot(forward)).toBeCloseTo(1, 4);
      const head = joint('head');
      if (previous) expect(previous.distanceTo(head)).toBeLessThan(0.15);
      previous = head;
      for (const side of ['L', 'R']) {
        const knee = joint('lowerLeg' + side);
        const bend = knee.clone().sub(joint('upperLeg' + side)).angleTo(joint('foot' + side).sub(knee));
        expect(bend).toBeGreaterThan(1.2);
        expect(bend).toBeLessThan(2.4);
      }
    }
    expect(f.vel).toEqual([0, -6, 35]);
  });

  it('shoots from the moving walrus with both feet seated and the bow following the camera', () => {
    const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
    f.step(keys({ summon: true }), DT);
    run(f, 3.2);
    f.step(keys({ jump: true }), DT);
    expect(canAim(f)).toBe(false);
    run(f, 1.6);
    run(f, 0.6, keys({ forward: true, right: true, rise: true }));
    expect(f.mode).toBe('mounted');
    expect(f.walrus!.cruising).toBe(true);
    const bow = new Bow(new Gunners(f.world));
    render(f, bow);
    const boots = [joint('footL'), joint('footR')];
    bow.aiming = true;
    bow.update(f, 0.5);
    expect(bow.pace(f)).toBe(0.2);
    const yaw = f.yaw + 1.2, pitch = 0.32;
    render(f, bow, bow.pose(f, yaw, pitch));
    expect(joint('footL').distanceTo(boots[0])).toBeLessThan(0.001);
    expect(joint('footR').distanceTo(boots[1])).toBeLessThan(0.001);
    const aim = new Vector3(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    expect(view.held.getWorldDirection(new Vector3()).distanceTo(aim)).toBeLessThan(0.001);
    expect(bow.fire(f, new Vector3(...f.pos).addScaledVector(aim, -3), aim.toArray())).toBe(true);
    expect(bow.arrows).toHaveLength(1);
    expect(f.mode).toBe('mounted');
  });

  it('keeps the grip inside the curled fingers and the arrow on the string throughout the draw', () => {
    const bow = new Bow(new Gunners(empty));
    for (const f of [ground, air]) for (const pitch of [-1.5, 0, 1.55]) for (const draw of [0, 0.4, 1]) {
      render(f, bow, { yaw: 1.9, pitch, weight: 1, turn: 1, draw, release: 0, air: f === air ? 1 : 0, time: 0.8 });
      const local = (name: string) => view.held.worldToLocal(joint(name));
      expect(local('middle1L').x).toBeGreaterThan(0.017);
      expect(local('middle3L').x).toBeLessThan(-0.017);
      expect(local('handL').z).toBeLessThan(-0.06);
      expect(arrow.visible).toBe(true);
      const nock = arrow.localToWorld(new Vector3(0, 0, -0.795));
      expect(nock.distanceTo(nessa.pinch.getWorldPosition(new Vector3()))).toBeLessThan(0.001);
      for (const cord of cords) {
        expect(cord.localToWorld(new Vector3(0, -0.5, 0)).distanceTo(nock)).toBeLessThan(0.001);
      }
      const pull = view.held.worldToLocal(nock);
      expect(pull.y).toBeLessThan(local('index2R').y);
      expect(pull.y).toBeGreaterThan(local('middle2R').y);
      expect(pull.x).toBeCloseTo(STRING.x, 4);
      expect(pull.z).toBeCloseTo(STRING.z - 0.35 * draw, 4);
    }
  });

  it('raises the bow before drawing and lets go of the string before reaching forward again', () => {
    const bow = new Bow(new Gunners(empty));
    const frame = (dt: number) => {
      bow.update(ground, dt);
      render(ground, bow, bow.pose(ground, 0, 0));
    };
    bow.aiming = true;
    frame(0.12);
    expect(view.held.visible).toBe(true);
    expect(arrow.visible).toBe(false);
    frame(0.2);
    expect(arrow.visible).toBe(true);
    const hand = joint('handR');
    expect(bow.fire(ground, new Vector3(0, 1.4, -3), [0, 0, 1])).toBe(true);
    frame(0.02);
    expect(arrow.visible).toBe(false);
    expect(joint('handR').distanceTo(hand)).toBeLessThan(0.06);
    frame(0.21);
    expect(arrow.visible).toBe(true);
    expect(joint('handR').z - hand.z).toBeGreaterThan(0.22);
    frame(0.32);
    expect(joint('handR').distanceTo(hand)).toBeLessThan(0.02);
    bow.aiming = false;
    frame(0.25);
    expect(view.held.visible).toBe(false);
  });
});
