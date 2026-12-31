import { Box3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Flyer, SNEAK_SPEED } from '../src/flight';
import { useCharacter } from './character';
import { DT, empty, keys, len, run } from './helpers';

const sprint = keys({ forward: true, shift: true });
const ground = () => new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });

function slide() {
  const f = ground();
  run(f, 0.8, sprint);
  f.toggleCrouch();
  return f;
}

describe('sprint slide', () => {
  it('keeps the ordinary run-to-sneak toggle and requires a fresh press at speed', () => {
    const f = ground(), jog = keys({ forward: true });
    run(f, 1, jog);
    expect(f.canSlide).toBe(false);
    f.toggleCrouch();
    run(f, 0.6, jog);
    expect(f.sliding).toBe(false);
    expect(len(f.vel)).toBeCloseTo(SNEAK_SPEED);
    run(f, 0.7, sprint);
    expect(f.canSlide).toBe(false);
    expect(f.stealthSprint).toBe(true);
    f.toggleCrouch();
    run(f, 0.7, sprint);
    expect(f.canSlide).toBe(true);
    expect(f.sliding).toBe(false);
    f.toggleCrouch();
    run(f, 0.3, sprint);
    expect(f.sliding).toBe(true);
    f.toggleCrouch();
    run(f, 0.4);
    expect(f.sliding).toBe(false);
    expect(f.crouch).toBe(0);
  });

  it('coasts without input, slows even under sprint and resumes the held gait', () => {
    const f = slide(), held = slide(), z = f.pos[2], stamina = held.stamina;
    run(f, 0.6);
    run(held, 0.6, sprint);
    expect(f.sliding).toBe(true);
    expect(f.crouch).toBe(1);
    expect(f.gunnerTarget.pos[1]).toBeLessThan(f.pos[1]);
    expect(f.gunnerTarget.crouch).toBe(0);
    expect(f.vel).toEqual(held.vel);
    expect(len(f.vel)).toBeLessThan(f.sprintSpeed);
    expect(held.stamina).toBeGreaterThan(stamina);
    run(f, 2);
    run(held, 2, sprint);
    expect(f.pos[2] - z).toBeGreaterThan(4);
    expect(f.pos[2] - z).toBeLessThan(7);
    expect(f.sliding || held.sliding).toBe(false);
    expect(f.crouch + held.crouch).toBe(0);
    expect(len(f.vel)).toBeCloseTo(0);
    expect(len(held.vel)).toBeCloseTo(f.sprintSpeed);
  });

  it('steers relative to the camera, brakes against travel and carries momentum into a jump', () => {
    const f = slide(), braking = slide();
    run(f, 0.3, keys({ forward: true, cameraYaw: Math.PI / 2 }));
    run(braking, 0.3, keys({ back: true }));
    expect(f.vel[0]).toBeGreaterThan(0);
    expect(f.vel[0]).toBeLessThan(f.vel[2]);
    expect(braking.vel[2]).toBeGreaterThan(0);
    expect(braking.vel[2]).toBeLessThan(f.vel[2]);
    const [x, , z] = f.vel;
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('air');
    expect(f.sliding).toBe(false);
    expect(f.crouch).toBe(0);
    expect(f.vel[0]).toBeCloseTo(x, 6);
    expect(f.vel[2]).toBeCloseTo(z, 6);
    f.toggleCrouch();
    run(f, 1.6);
    expect(f.mode).toBe('ground');
    expect(f.sliding).toBe(false);
  });

  it('ends on a wall, a strike, noclip or respawn and never grabs a ledge as a sneak', () => {
    const wall = slide(), z = wall.pos[2] + 1.5;
    wall.world.blocks = [{ kind: 'rock', min: [-2, 0, z], max: [2, 5, z + 0.2] }];
    run(wall, 0.4);
    expect(wall.pos[2]).toBeLessThan(z);
    expect(len(wall.vel)).toBeCloseTo(0);
    expect(wall.sliding).toBe(false);
    const hit = slide();
    run(hit, 0.3);
    hit.step(keys({ melee: true }), DT);
    expect(hit.attack?.sneak).toBe(false);
    expect(hit.sliding).toBe(false);
    const reset = slide();
    reset.respawn();
    expect(reset.sliding).toBe(false);
    const ghost = slide();
    ghost.setNoclip(true);
    expect(ghost.sliding).toBe(false);
    const edge = slide();
    edge.pos[1] += 20;
    edge.world.blocks = [{ kind: 'rock', min: [-2, 0, 0], max: [2, 20, edge.pos[2] + 1.5] }];
    run(edge, 0.4);
    expect(edge.mode).toBe('air');
    expect(edge.sliding || edge.climbing).toBe(false);
    expect(edge.vel[2]).toBeGreaterThan(4);
  });
});

describe('slide pose', () => {
  const fey = useCharacter();
  const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());

  const f = ground();
  const frame = (c = sprint) => {
    run(f, 1 / 60, c);
    fey.update(f, 1 / 60);
  };
  function enter(frames: number) {
    f.hip = fey.hipHeight;
    f.runSpeed = fey.pace.run;
    f.sprintSpeed = fey.pace.sprint;
    f.respawn();
    for (let i = 0; i < frames; i++) frame();
    f.toggleCrouch();
  }

  it.each([[38, 'L', 'R'], [45, 'R', 'L']] as const)(
    'catches the slide on the opposite palm and pushes off smoothly after %i sprint frames', (frames, lead, brace) => {
      enter(frames);
      for (let i = 0; i < 22; i++) frame();
      const hips = joint('hips');
      expect(hips.y).toBeLessThan(0.2);
      expect(joint('foot' + lead).z - hips.z).toBeGreaterThan(0.7);
      expect(joint('lowerLeg' + brace).y).toBeLessThan(hips.y);
      expect(Math.abs(joint('lowerLeg' + brace).x - hips.x)).toBeGreaterThan(0.3);
      expect(joint('hand' + brace).y).toBeCloseTo(0.04, 2);
      expect(joint('hand' + lead).y).toBeGreaterThan(0.45);
      expect(Math.abs(new Box3().setFromObject(fey.root, true).min.y)).toBeLessThan(0.015);
      expect(new Box3().setFromObject(fey.wings, true).min.y).toBeGreaterThan(0);

      // As the trailing ankle passes under the hip the knee must keep
      // tracing an arc, even when the foot turns from its side to its toes.
      const knee = () => joint('lowerLeg' + brace).sub(new Vector3(...f.pos));
      let last = knee();
      for (let i = 22; i < 99; i++) {
        frame();
        const next = knee();
        expect(next.distanceTo(last)).toBeLessThan(0.15);
        last = next;
        if (i >= 68 && i <= 95) expect(new Box3().setFromObject(fey.root, true).min.y).toBeGreaterThan(-0.015);
      }
      expect(f.sliding).toBe(false);
      expect(joint('hips').y).toBeGreaterThan(0.75);
    });

  it('releases the palm and raises the hips continuously into a jump', () => {
    enter(45);
    for (let i = 0; i < 22; i++) frame();
    const hips = joint('hips');
    f.step(keys({ jump: true }), DT);
    f.step(keys(), DT);
    fey.update(f, 1 / 60);
    expect(joint('hips').y - hips.y).toBeLessThan(0.32);
    expect(f.mode).toBe('air');
    for (let i = 0; i < 12; i++) frame();
    expect(joint('hips').y).toBeGreaterThan(hips.y + 1);
    expect(joint('handL').y).toBeGreaterThan(1);
  });

  it('lets a strike take over without pulling the attack back down to slide height', () => {
    enter(38);
    for (let i = 0; i < 28; i++) frame();
    f.step(keys({ melee: true }), DT);
    f.step(keys(), DT);
    fey.update(f, 1 / 60);
    for (let i = 0; i < 12; i++) frame();
    expect(f.attack).toBeTruthy();
    expect(joint('hips').y).toBeGreaterThan(0.55);
  });
});
