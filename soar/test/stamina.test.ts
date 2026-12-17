import { describe, expect, it } from 'vitest';
import { Flyer, STAMINA } from '../src/flight';
import type { Vec3 } from '../src/world';
import { DT, empty, flying, keys, len, run } from './helpers';

const ground = () => new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
const sprint = keys({ forward: true, shift: true });
const attack = keys({ melee: true });
const kick = keys({ melee: true, jump: true });

function incline(degrees: number, height = () => 10) {
  const a = degrees * Math.PI / 180;
  const f = new Flyer({ ...empty, spawn: { pos: [0, height(), 0], yaw: 0 }, movingFloor: {
    minHeight: 0,
    sample(x, z) {
      const at = (): Vec3 => [x, height() + z * Math.tan(a), z];
      return { point: at(), normal: [0, Math.cos(a), -Math.sin(a)], at };
    },
  } });
  f.step(keys(), DT);
  return f;
}

describe('stamina', () => {
  it('caps a held sprint at running pace uphill, including the first stride on the slope', () => {
    const f = incline(30);
    f.vel[2] = f.sprintSpeed;
    const y = f.pos[1];
    for (let i = 0; i < 1 / DT; i++) {
      const [x, y, z] = f.pos;
      f.step(sprint, DT);
      expect(Math.hypot(f.pos[0] - x, f.pos[1] - y, f.pos[2] - z) / DT).toBeCloseTo(f.runSpeed, 5);
    }
    expect(1 - f.stamina).toBeCloseTo((f.pos[1] - y) * STAMINA.climbPerMetre, 6);
    expect(1 - f.stamina).toBeGreaterThan(STAMINA.sprint);
    const across = { ...sprint, cameraYaw: Math.PI / 2 };
    // While she turns, the previous stride still carries her uphill.
    run(f, 0.2, across);
    expect(f.vel[2]).toBeGreaterThan(0.01);
    expect(Math.hypot(f.vel[0], f.vel[2] / Math.cos(Math.PI / 6))).toBeLessThanOrEqual(f.runSpeed + 1e-6);
    run(f, 1.2, across);
    expect(len(f.vel)).toBeCloseTo(f.sprintSpeed);
  });

  it('charges for the vertical distance climbed on foot, including walks and diagonal runs', () => {
    function cost(angle: number, c: ReturnType<typeof keys>) {
      const f = incline(angle);
      const y = f.pos[1];
      run(f, 1, c);
      expect(1 - f.stamina).toBeCloseTo((f.pos[1] - y) * STAMINA.climbPerMetre, 6);
      return 1 - f.stamina;
    }
    const walk = cost(30, keys({ forward: true, walk: true })), climb = cost(30, sprint);
    expect(walk).toBeGreaterThan(0);
    expect(climb).toBeCloseTo(cost(30, keys({ forward: true })), 6);
    expect(climb).toBeGreaterThan(cost(30, { ...sprint, moveRight: 1 }));
    expect(climb).toBeGreaterThan(walk);
    expect(climb).toBeGreaterThan(cost(10, sprint));
  });

  it('keeps normal sprinting across and down a slope and recovers while riding a lift', () => {
    for (const cameraYaw of [Math.PI / 2, Math.PI]) {
      const f = incline(30);
      run(f, 1, { ...sprint, cameraYaw });
      expect(Math.hypot(f.vel[0], f.vel[2] / Math.cos(Math.PI / 6))).toBeCloseTo(f.sprintSpeed);
      expect(f.stamina).toBeCloseTo(1 - STAMINA.sprint);
    }
    let height = 10;
    const f = incline(30, () => height);
    f.stamina = 0.2;
    run(f, 1, () => { height += DT; return keys(); });
    expect(f.pos[1] - f.hip).toBeCloseTo(11);
    expect(f.stamina).toBeCloseTo(0.2 + STAMINA.idle);
  });

  it('recovers fastest standing still, then walking or sneaking, then running', () => {
    const gain = (controls: ReturnType<typeof keys>, crouch = false) => {
      const f = ground();
      if (crouch) f.toggleCrouch();
      run(f, 1, controls);
      f.stamina = 0.25;
      run(f, 1, controls);
      return f.stamina - 0.25;
    };
    const idle = gain(keys({ shift: true })), walk = gain(keys({ forward: true, walk: true }));
    const jog = gain(keys({ forward: true }));
    expect(idle).toBeCloseTo(STAMINA.idle);
    expect(walk).toBeCloseTo(STAMINA.walk);
    expect(gain(keys({ forward: true }), true)).toBeCloseTo(walk);
    expect(gain(keys({ moveForward: 0.3 }))).toBeCloseTo(walk);
    expect(jog).toBeCloseTo(STAMINA.run);
    expect(idle).toBeGreaterThan(walk);
    expect(walk).toBeGreaterThan(jog);
    expect(jog).toBeGreaterThan(STAMINA.air);
  });

  it('recovers slowly in a jump and in the wingsuit, even while tucking', () => {
    const f = ground();
    f.stamina = 0.25;
    f.step(keys({ jump: true }), DT);
    run(f, 0.5 - DT);
    expect(f.mode).toBe('air');
    expect(f.stamina).toBeCloseTo(0.25 + STAMINA.air * 0.5);
    const glide = flying(empty, [0, 500, 0], [0, -12, 52]);
    glide.stamina = 0.25;
    run(glide, 1, keys({ shift: true }));
    expect(glide.stamina).toBeCloseTo(0.25 + STAMINA.air);
  });

  it('recovers at a walk after slowing from a run to a crouch', () => {
    const f = ground(), forward = keys({ forward: true });
    run(f, 1, forward);
    f.toggleCrouch();
    run(f, 1, forward);
    f.stamina = 0.25;
    run(f, 1, forward);
    expect(f.stamina).toBeCloseTo(0.25 + STAMINA.walk);
  });

  it('stops charging for sprint when blocked by a wall', () => {
    const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 },
      blocks: [{ kind: 'rock', min: [-5, 0, 1], max: [5, 5, 2] }] });
    run(f, 0.5, sprint);
    expect(len(f.vel)).toBe(0);
    f.stamina = 0.25;
    run(f, 1, sprint);
    expect(f.stamina).toBeCloseTo(0.25 + STAMINA.idle);
  });

  it('falls back to a run at zero and resumes a held sprint only after recovering', () => {
    const f = ground();
    run(f, 1, sprint);
    expect(f.stamina).toBeCloseTo(1 - STAMINA.sprint);
    expect(len(f.vel)).toBeCloseTo(f.sprintSpeed);
    run(f, 1 / STAMINA.sprint - 1, sprint);
    expect(f.stamina).toBe(0);
    run(f, 0.8, sprint);
    expect(len(f.vel)).toBeCloseTo(f.runSpeed);
    expect(f.stamina).toBeCloseTo(0.8 * STAMINA.run);
    expect(f.canSprint).toBe(false);
    run(f, 2, sprint, f => f.canSprint);
    expect(f.stamina).toBeCloseTo(STAMINA.resume);
    run(f, 0.8, sprint);
    expect(len(f.vel)).toBeCloseTo(f.sprintSpeed);
    run(f, 4);
    expect(f.stamina).toBe(1);
  });

  it('charges each combo move once when it starts and finishes the last affordable strike', () => {
    const f = ground();
    f.stamina = 2 * STAMINA.attack;
    f.step(attack, DT);
    run(f, 0.2, attack);
    expect(f.stamina).toBeCloseTo(STAMINA.attack);
    run(f, 0.4, attack, f => f.attack?.index === 1);
    expect(f.attack?.index).toBe(1);
    expect(f.stamina).toBe(0);
    run(f, 1, attack, f => !f.attack);
    expect(f.attack).toBeNull();
    expect(f.canAttack).toBe(false);
    f.step(attack, DT);
    expect(f.attack).toBeNull();
    run(f, 0.25);
    f.step(attack, DT);
    expect(f.attack?.index).toBe(0);
  });

  it('drops a queued kick if sprinting spent its cost before the combo could link', () => {
    const f = ground();
    f.stamina = 2 * STAMINA.attack + 0.03;
    f.step({ ...sprint, melee: true }, DT);
    run(f, 0.1, sprint);
    expect(f.canAttack).toBe(true);
    f.step({ ...sprint, melee: true, jump: true }, DT);
    run(f, 0.6, sprint);
    expect(f.jumpKick).toBeNull();
    expect(f.stamina).toBe(0);
    run(f, 0.5);
    expect(f.attack).toBeNull();
  });

  it('charges a single jump kick in either button order and charges the follow-up on landing', () => {
    for (const presses of [[kick], [attack, keys({ jump: true })], [keys({ jump: true }), attack]]) {
      const f = ground();
      for (const c of presses) f.step(c, DT);
      expect(f.jumpKick).toBeTruthy();
      const left = f.stamina;
      expect(left).toBeCloseTo(1 - STAMINA.attack);
      run(f, 1, keys(), f => !!f.strike);
      f.step(attack, DT);
      expect(f.stamina).toBe(left);
      run(f, 1, keys(), f => !!f.attack);
      expect(f.attack).toBeTruthy();
      expect(f.stamina).toBeCloseTo(left - STAMINA.attack);
    }
  });

  it('still jumps when too tired to kick and can convert an already paid windup', () => {
    const f = ground();
    f.stamina = 0.01;
    f.step(kick, DT);
    expect(f.mode).toBe('air');
    expect(f.canJumpKick).toBe(false);
    f.step(attack, DT);
    expect(f.jumpKick).toBeNull();
    f.respawn();
    f.stamina = STAMINA.attack;
    f.step(attack, DT);
    f.step(keys({ jump: true }), DT);
    expect(f.jumpKick).toBeTruthy();
    expect(f.stamina).toBe(0);
  });

  it('charges for each accepted execution, including chained leaps', () => {
    const f = flying(empty, [0, 8, -20], [0, -5, 35]);
    f.stamina = 2 * STAMINA.execute;
    expect(f.execute([0, 0, 0])).toBe(true);
    run(f, 2, keys(), f => f.canChain);
    expect(f.canExecute).toBe(true);
    expect(f.execute([0, 0, 20])).toBe(false);
    expect(f.stamina).toBeCloseTo(STAMINA.execute);
    expect(f.execute([0, 0, 3])).toBe(true);
    run(f, 2, keys(), f => f.canChain);
    expect(f.chainCount).toBe(2);
    expect(f.stamina).toBe(0);
    expect(f.canExecute).toBe(false);
    expect(f.execute([0, 0, 6])).toBe(false);
    run(f, 2, keys(), f => f.canExecute);
    expect(f.mode).toBe('ground');
    expect(f.canExecute).toBe(true);
  });

  it('rejects unaffordable dives and flybys and charges only a valid pass', () => {
    const f = flying(empty, [0, 500, 0], [0, -9, 55]);
    f.stamina = STAMINA.execute - 0.01;
    expect(f.execute([0, 492, 40])).toBe(false);
    expect(f.execute([0, 492, 40], 0, true)).toBe(false);
    expect(f.executing).toBe(false);
    run(f, 0.5);
    const before = f.stamina;
    expect(f.execute([0, 492, -40], 0, true)).toBe(false);
    expect(f.stamina).toBe(before);
    expect(f.execute([0, 492, 40], 0, true)).toBe(true);
    run(f, 1, keys(), f => !!f.strike);
    expect(f.stamina).toBeCloseTo(before - STAMINA.execute);
  });

  it('ignores noclip movement and resets exhaustion on respawn', () => {
    const f = ground();
    f.stamina = 0.01;
    run(f, 0.2, sprint, f => !f.canSprint);
    f.setNoclip(true);
    run(f, 2, sprint);
    expect(f.stamina).toBe(0);
    f.setNoclip(false);
    f.respawn();
    expect(f.stamina).toBe(1);
    expect(f.canSprint).toBe(true);
  });
});
