import { Box3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { TOE_HEIGHT } from '../../monet/src/sneak';
import { Flyer, REACH, SNEAK_SPEED, STAMINA } from '../src/flight';
import { movementState } from '../src/hud';
import { GUNNER_HP, Gunners, SIGHT } from '../src/npcs';
import { useCharacter } from './character';
import { DT, empty, keys, len, run } from './helpers';

const ground = () => new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });

describe('sneaking', () => {
  it('sprints low on Shift and returns to the normal sneak on release', () => {
    const f = ground(), walk = keys({ forward: true, walk: true });
    f.toggleCrouch();
    run(f, 0.1);
    expect(f.crouch).toBeGreaterThan(0);
    expect(f.crouch).toBeLessThan(1);
    run(f, 1, keys({ right: true, forward: true }));
    expect(f.crouch).toBe(1);
    expect(len(f.vel)).toBeCloseTo(SNEAK_SPEED);
    expect(len(f.vel)).toBeLessThan(f.runSpeed);
    expect(f.stealthSprint).toBe(false);
    expect(movementState(f, 'keys', false)).toBe('Sneaking');
    run(f, 1, keys({ forward: true, shift: true }));
    expect(f.stealthSprint).toBe(true);
    expect(movementState(f, 'keys', false)).toBe('Stealth sprint');
    expect(f.crouch).toBe(1);
    expect(f.gunnerTarget.crouch).toBe(1);
    expect(len(f.vel)).toBeCloseTo(3);
    expect(f.stamina).toBeCloseTo(1 - STAMINA.sprint);
    run(f, 1, keys({ forward: true }));
    expect(f.stealthSprint).toBe(false);
    expect(f.crouch).toBe(1);
    expect(len(f.vel)).toBeCloseTo(SNEAK_SPEED);
    run(f, 1, walk);
    expect(f.crouch).toBe(1);
    expect(len(f.vel)).toBeCloseTo(SNEAK_SPEED);
    f.toggleCrouch();
    run(f, 1, walk);
    expect(f.crouch).toBe(0);
    expect(len(f.vel)).toBeCloseTo(f.walkSpeed);
  });

  it('stays crouched when sprint stamina runs out and resumes on recovery', () => {
    const f = ground(), sprint = keys({ forward: true, shift: true });
    f.toggleCrouch();
    run(f, 0.5, sprint);
    f.stamina = 0.02;
    run(f, 0.6, sprint);
    expect(f.stealthSprint).toBe(false);
    expect(f.crouch).toBe(1);
    expect(len(f.vel)).toBeCloseTo(SNEAK_SPEED, 1);
    run(f, 1, sprint);
    expect(f.stealthSprint).toBe(true);
    expect(f.crouch).toBe(1);
    expect(len(f.vel)).toBeGreaterThan(SNEAK_SPEED);
  });

  it('clears the low stance for a jump, noclip and respawn', () => {
    const f = ground();
    for (const leave of [() => f.step(keys({ jump: true }), DT), () => f.setNoclip(true), () => f.respawn()]) {
      f.toggleCrouch();
      run(f, 0.5);
      expect(f.gunnerTarget.crouch).toBe(1);
      leave();
      expect(f.gunnerTarget.crouch).toBe(0);
      f.setNoclip(false);
      f.respawn();
      run(f, 0.5);
      expect(f.crouch).toBe(0);
    }
  });

  it('halves detection gain, preserves alertness and still allows instant recognition up close', () => {
    const g = new Gunners({ ...empty, spawn: { pos: [5000, 0, 0], yaw: 0 },
      blocks: [{ kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] }] });
    const f = ground(), n = g.gunners[0];
    f.toggleCrouch();
    run(f, 0.5);
    f.pos = [0, 60 + f.hip, 100];
    n.look = 0;
    for (let i = 0; i < 360; i++) g.step(f.gunnerTarget, DT);
    expect(n.detection).toBeCloseTo(0.5, 3);
    expect(n.hostile).toBe(false);
    f.pos[2] = 3;
    g.step(f.gunnerTarget, DT);
    expect(n).toMatchObject({ detection: 1, hostile: true });
    f.pos[2] = 100;
    g.step(f.gunnerTarget, DT);
    expect(n).toMatchObject({ detection: 1, hostile: true });
  });

  it('can disappear behind low cover without changing the ground under her feet', () => {
    const g = new Gunners({ ...empty, spawn: { pos: [5000, 0, 0], yaw: 0 }, blocks: [
      { kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] },
      { kind: 'rock', min: [-3, 60, 20], max: [3, 60.9, 21] },
    ] });
    const f = new Flyer({ ...empty, spawn: { pos: [0, 60, 22], yaw: 0 },
      blocks: [{ kind: 'platform', min: [-4, 0, 20], max: [4, 60, 24] }] });
    const n = g.gunners[0];
    n.look = 0;
    g.step(f.gunnerTarget, DT);
    expect(n.sees).toBe(true);
    f.toggleCrouch();
    for (let i = 0; i < 60; i++) { f.step(keys(), DT); g.step(f.gunnerTarget, DT); }
    expect(f.pos[1] - f.hip).toBeCloseTo(60);
    expect(n).toMatchObject({ sees: false, detection: 0 });
  });
});

describe('sneak attacks', () => {
  function approach(distance = 1.6) {
    const crew = new Gunners({ ...empty, spawn: { pos: [5000, 0, 0], yaw: 0 },
      blocks: [{ kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] }] });
    const g = crew.gunners[0], f = new Flyer(crew.world);
    g.yaw = g.face = 0; g.wait = 10;
    f.pos = [0, 60 + f.hip, -distance];
    f.opponents = crew;
    f.toggleCrouch();
    const step = (c = keys()) => {
      f.step(c, DT);
      crew.step(f.gunnerTarget, DT);
      if (!f.strike) return null;
      const { at, dir, target, blow, sneak } = f.strike;
      return crew.hit(at, dir, REACH, target, blow, sneak);
    };
    for (let i = 0; i < 30; i++) step();
    return { crew, f, g, step };
  }

  it('closes from behind without alerting the patrol, then finishes once on contact and returns to crouch', () => {
    const { crew, f, g, step } = approach(6);
    expect(f.sneakTarget(keys())).toBeNull();
    for (let i = 0; i < 190; i++) step(keys({ forward: true }));
    expect(g).toMatchObject({ hostile: false, detection: 0, sees: false, lastSeen: null });
    expect(f.sneakTarget(keys())).toBe(g);
    step(keys({ melee: true }));
    expect(f.stamina).toBeCloseTo(1 - STAMINA.execute);
    expect(f.sneakTarget(keys())).toBeNull();
    expect(g.hp).toBe(GUNNER_HP);
    for (let i = 0; i < 60 && !f.strike; i++) step();
    expect(f.strike).toMatchObject({ sneak: true, target: g });
    expect(g).toMatchObject({ down: Infinity, hp: 0, hostile: false, lastHit: 'sneak' });
    for (let i = 0; i < 120; i++) step();
    expect(crew.killed).toBe(1);
    expect(f.crouch).toBe(1);
    expect(f.canChain).toBe(false);
  });

  // (She's behind it, at -z: turned to face her, or as far from that as it still sees her clearly.)
  it.each([Math.PI - SIGHT[0], Math.PI])('still recognises her from the side or front (guard yaw %s)', yaw => {
    const { f, g, step } = approach();
    g.yaw = g.face = yaw;
    step();
    expect(g.hostile).toBe(true);
    expect(f.sneakTarget(keys())).toBeNull();
    step(keys({ melee: true }));
    expect(f.attack?.sneak).toBe(false);
  });

  it('is not noticed behind a guard even standing, right at its back', () => {
    const { f, g, step } = approach();
    f.toggleCrouch();
    for (let i = 0; i < 60; i++) step();
    expect(f.crouch).toBe(0);
    expect(g).toMatchObject({ hostile: false, detection: 0, sees: false });
  });

  it('cannot hide behind a guard that already recognises her', () => {
    const { f, g, step } = approach();
    g.hostile = true;
    g.detection = 1;
    expect(f.sneakTarget(keys())).toBeNull();
    step();
    expect(g.sees).toBe(true);
  });

  it('gives a normal hit if the guard turns during the windup', () => {
    const { crew, f, g, step } = approach();
    step(keys({ melee: true, forward: true }));
    expect(f.attack?.sneak).toBe(true);
    g.yaw = g.face = Math.PI;
    for (let i = 0; i < 60 && !f.strike; i++) step();
    expect(g.hp).toBe(GUNNER_HP - 1);
    expect(crew.killed).toBe(0);
  });

  it('requires a quiet, affordable approach and lets a jump cancel the windup at normal kick cost', () => {
    const { f, g, step } = approach();
    expect(f.sneakTarget(keys({ shift: true }))).toBeNull();
    expect(f.sneakTarget(keys({ back: true }))).toBeNull();
    f.stamina = STAMINA.attack;
    expect(f.sneakTarget(keys())).toBeNull();
    f.stamina = STAMINA.execute;
    step(keys({ melee: true }));
    expect(f.stamina).toBe(0);
    step(keys({ jump: true }));
    expect(f.jumpKick).toBeTruthy();
    expect(f.stamina).toBeCloseTo(STAMINA.execute - STAMINA.attack);
    expect(g.hp).toBe(GUNNER_HP);
  });
});

describe('crouch animation', () => {
  const fey = useCharacter();
  const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());

  function onRoof(fps: number) {
    const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 },
      blocks: [{ kind: 'platform', min: [-10, -1, -10], max: [10, 0, 10] }] });
    f.hip = fey.hipHeight;
    f.respawn();
    function frame(press?: 'melee' | 'jump') {
      for (let tick = 0; tick < 120 / fps; tick++) f.step(keys(press && !tick ? { [press]: true } : {}), DT);
      fey.update(f, 1 / fps);
    }
    for (let i = 0; i < fps / 2; i++) frame();
    return { f, frame };
  }

  it('steps the feet apart and back one at a time when changing height at rest', () => {
    const { f, frame } = onRoof(60);
    for (const lowering of [true, false]) {
      f.toggleCrouch();
      const first = lowering ? 'toeR' : 'toeL', second = lowering ? 'toeL' : 'toeR';
      const plant = joint(second);
      let firstLift = 0, secondLift = 0;
      // The weight crosses the midpoint on the eighth rendered frame.
      for (let i = 0; i < 8; i++) {
        frame();
        firstLift = Math.max(firstLift, joint(first).y - TOE_HEIGHT);
        expect(joint(second).distanceTo(plant)).toBeLessThan(0.02);
      }
      const other = joint(first);
      for (let i = 0; i < 18; i++) {
        frame();
        secondLift = Math.max(secondLift, joint(second).y - TOE_HEIGHT);
        expect(joint(first).distanceTo(other)).toBeLessThan(0.02);
      }
      expect(Math.min(firstLift, secondLift)).toBeGreaterThan(0.024);
      expect(joint('toeL').z - joint('toeR').z).toBeCloseTo(lowering ? 0.43 : 0, 1);
    }
  });

  it('brakes on a mid-step reversal and returns to standing', () => {
    const { f, frame } = onRoof(120);
    f.toggleCrouch();
    for (let i = 0; i < 14; i++) frame();
    const before = joint('hips').y;
    f.toggleCrouch();
    frame();
    expect(joint('hips').y).toBeLessThan(before);
    for (let i = 0; i < 32; i++) frame();
    expect(joint('hips').y).toBeGreaterThan(0.9);
  });

  it('pushes out of the crouch before lifting both feet into a jump', () => {
    const { f, frame } = onRoof(60);
    f.toggleCrouch();
    for (let i = 0; i < 25; i++) frame();
    const hips = joint('hips').y;
    frame('jump');
    expect(f.mode).toBe('air');
    expect(joint('hips').y - hips).toBeGreaterThan(0);
    expect(joint('hips').y - hips).toBeLessThan(0.04);
    expect(Math.min(joint('toeL').y, joint('toeR').y) - TOE_HEIGHT).toBeLessThan(0.015);
    for (let i = 0; i < 10; i++) frame();
    expect(Math.min(joint('toeL').y, joint('toeR').y)).toBeGreaterThan(0.5);
    expect(joint('hips').y).toBeGreaterThan(1.3);
  });

  it.each([30, 60, 120])('rises directly into a strike and recovers low at %i fps', fps => {
    const { f, frame } = onRoof(fps);
    f.toggleCrouch();
    for (let i = 0; i < fps / 2; i++) frame();
    const low = joint('hips').y;
    let hit = false;
    for (let i = 0; i < fps; i++) {
      const head = joint('head');
      frame(i === 0 ? 'melee' : undefined);
      if (i / fps < 0.17) expect(joint('head').distanceTo(head) * fps).toBeLessThan(4.5);
      const support = Math.min(joint('toeL').y, joint('toeR').y) - TOE_HEIGHT;
      expect(Math.abs(support)).toBeLessThan(0.014);
      expect(joint('hips').y).toBeLessThan(0.86);
      if (f.attack?.landed && !hit) {
        hit = true;
        expect(Math.max(joint('handL').z, joint('handR').z)).toBeGreaterThan(0.6);
      }
    }
    expect(hit).toBe(true);
    expect(joint('hips').y).toBeCloseTo(low, 1);
  });

  it('honours a change of stance during the punch', () => {
    const { f, frame } = onRoof(60);
    f.toggleCrouch();
    for (let i = 0; i < 25; i++) frame();
    frame('melee');
    for (let i = 0; i < 17; i++) frame();
    expect(f.attack?.landed).toBe(true);
    f.toggleCrouch();
    for (let i = 0; i < 40; i++) frame();
    expect(joint('hips').y).toBeGreaterThan(0.9);
  });

  const inputs = [[0.4, false], [1, false], [0.8, true], [1, true], [1, 'toggle']] as const;
  it.each(inputs)('transfers weight over a fixed toe at %s stick input with sprint %s', (moveForward, sprint) => {
    const f = ground();
    f.hip = fey.hipHeight;
    f.respawn();
    f.toggleCrouch();
    const frame = (shift = sprint === true) => { f.step(keys({ moveForward, shift }), DT); fey.update(f, DT); };
    for (let i = 0; i < 120; i++) frame();
    let low = Infinity, high = -Infinity;
    const plants = new Map<string, Vector3>();
    const support = new Set<string>();
    for (let i = 0; i < 2 / DT; i++) {
      frame(sprint === 'toggle' ? i % 96 < 48 : sprint);
      const head = joint('head').y;
      low = Math.min(low, head);
      high = Math.max(high, head);
      for (const side of ['L', 'R']) {
        const phase = (fey.state.phase + (side === 'L' ? 0 : 0.5)) % 1;
        if (phase < 0.05 || phase > 0.48) { plants.delete(side); continue; }
        const toe = joint('toe' + side);
        if (!plants.has(side)) plants.set(side, toe);
        expect(toe.distanceTo(plants.get(side)!)).toBeLessThan(0.015);
        if (Math.abs(phase - 0.25) < 0.02) {
          const hips = joint('hips');
          expect(hips.x * (side === 'L' ? 1 : -1)).toBeGreaterThan(0.025);
          support.add(side);
        }
      }
    }
    expect(support.size).toBe(2);
    expect(high - low).toBeLessThan(0.035);
  });

  it.each(['walk', 'sprint'])('stays low and alternates planted feet through a stealth %s', gait => {
    const f = ground();
    f.hip = fey.hipHeight;
    f.respawn();
    const sprint = gait === 'sprint';
    const frames = (count: number, forward = false) => {
      for (let i = 0; i < count; i++) {
        run(f, 1 / 60, keys({ forward, shift: sprint }));
        fey.update(f, 1 / 60);
      }
    };
    frames(20);
    const head = joint('head').y;
    f.toggleCrouch();
    frames(30);
    // She leans over her knees without sitting all the way down on her heels.
    const idleHips = joint('hips');
    expect(joint('head').y).toBeLessThan(head - 0.24);
    expect(idleHips.y).toBeCloseTo(f.gunnerTarget.pos[1], 1);
    expect(idleHips.y).toBeGreaterThan(0.47);
    expect(joint('neck').z - idleHips.z).toBeGreaterThan(0.16);
    frames(40, true);
    const lifted = new Set<string>();
    const hands = ['handL', 'handR'].map(joint);
    const swing: number[][] = [[], []];
    for (let i = 0; i < 48; i++) {
      frames(1, true);
      const hips = joint('hips');
      expect(hips.y).toBeGreaterThan(idleHips.y + 0.1);
      expect(joint('neck').z - hips.z).toBeGreaterThan(0.3);
      // Check the actual soles. The ankle rises as the toes flex on push-off.
      expect(Math.abs(new Box3().setFromObject(fey.root, true).min.y)).toBeLessThan(0.01);
      const left = joint('toeL').y, right = joint('toeR').y;
      // Keep both wrists clear of the passing knees.
      for (const [j, name] of ['handL', 'handR'].entries()) {
        const hand = joint(name);
        expect((hand.x - hips.x) * (j === 0 ? 1 : -1)).toBeGreaterThan(0.2);
        expect(hands[j].distanceTo(hand)).toBeLessThan(sprint ? 0.075 : 0.045);
        swing[j].push(hand.z - f.pos[2]);
        hands[j] = hand;
      }
      const lift = sprint ? 0.21 : 0.14;
      if (left > lift) lifted.add('L');
      if (right > lift) lifted.add('R');
      if (sprint && Math.abs(left - right) > 0.15) {
        // The arm opposite the planted leg drives forward as the heel folds up.
        const lead = left > right ? 0 : 1;
        expect(hands[lead].z).toBeGreaterThan(hands[1 - lead].z);
      }
    }
    expect(lifted.size).toBe(2);
    // Keep the counter-swing small in both gaits, measured relative to travel.
    for (const samples of swing) {
      const travel = Math.max(...samples) - Math.min(...samples);
      expect(travel).toBeGreaterThan(sprint ? 0.12 : 0.02);
      expect(travel).toBeLessThan(sprint ? 0.18 : 0.04);
    }
    frames(35);
    expect(joint('hips').y).toBeCloseTo(idleHips.y, 1);
    expect(Math.abs(joint('toeL').y - joint('toeR').y)).toBeLessThan(0.01);
  });
});
