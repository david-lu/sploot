import { describe, expect, it } from 'vitest';
import { ActionSounds } from '../src/actionSounds';
import { Flyer, type Controls } from '../src/flight';
import { WHISTLE } from '../src/mounting';
import { Gunners } from '../src/npcs';
import { SWIM_SPEED } from '../src/walrus';
import type { World } from '../src/world';
import type { Cue } from '../src/sound';
import { useCharacter } from './character';
import { DT, empty, flying, keys } from './helpers';

const floor: World = { ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } };

function listen(f = new Flyer(floor)) {
  let clock = 0;
  const events: { cue: Cue; at: number; modeTime: number }[] = [];
  const actions = new ActionSounds({
    play(cue) { events.push({ cue, at: clock, modeTime: f.modeTime }); },
  });
  function step(c: Controls = keys()) {
    const before = f.mode;
    clock += DT;
    f.step(c, DT);
    actions.step(f, before, c.jump, DT);
  }
  return { f, step, actions, events, cues: () => events.map(e => e.cue), time: () => clock };
}

describe('action sounds', () => {
  it('plays a single push at takeoff and a catch on the first grounded tick', () => {
    const { f, step, cues } = listen();
    step(keys({ jump: true }));
    expect(cues()).toEqual(['jump']);
    for (let i = 0; i < 150 && f.mode === 'air'; i++) {
      expect(cues()).toEqual(['jump']);
      step();
    }
    expect(f.mode).toBe('ground');
    expect(cues()).toEqual(['jump', 'land']);
    for (let i = 0; i < 90; i++) step();
    expect(cues()).toEqual(['jump', 'land']);
  });

  it('keeps walking off an edge, respawning, noclip and a midair knockout free of false contacts', () => {
    const { f, step, cues } = listen(new Flyer({ ...floor, bottom: -30 }));
    step();
    expect(f.mode).toBe('air');
    f.pos[1] = -31;
    step();
    f.respawn();
    f.setNoclip(true);
    step(keys({ rise: true, jump: true }));
    f.setNoclip(false);
    f.shot([0, 0, 1], 1);
    step();
    expect(f.mode).toBe('crashed');
    expect(cues()).toEqual([]);
  });

  it('plays a hard collision on impact, once before the tumble', () => {
    const { f, step, cues } = listen(flying(empty, [0, 1.1, 0], [0, -30, 70]));
    for (let i = 0; i < 30; i++) step();
    expect(f.mode).toBe('crashed');
    expect(cues()).toEqual(['slam', 'concrete']);
  });

  it('sounds the hands and each boot during a climb without a jump or landing at the top', () => {
    const { f, step, cues } = listen(new Flyer({ ...floor,
      blocks: [{ kind: 'platform', min: [-3, 0, 0.35], max: [3, 1.4, 5] }],
    }));
    step(keys({ jump: true }));
    expect(f.climb).toBeTruthy();
    for (let i = 0; i < 150; i++) step();
    expect(f.mode).toBe('ground');
    expect(cues()).toEqual(['bump', 'step', 'step']);
  });

  it.each(['combo', 'jump kick', 'dive', 'flyby'] as const)('puts one swing just ahead of each %s contact', kind => {
    const aerial = kind === 'dive' || kind === 'flyby';
    const { f, step, events, time } = listen(aerial ? flying(empty, [0, 500, -40], [0, 0, 55]) : undefined);
    if (aerial) expect(f.execute([0, 498.8, 0], 0, kind === 'flyby')).toBe(true);
    const contacts: number[] = [];
    for (let i = 0; i < 240; i++) {
      step(keys({ melee: (!aerial && i === 0) || (kind === 'combo' && i === 20), jump: kind === 'jump kick' && i === 0 }));
      if (f.strike) contacts.push(time());
    }
    const swings = events.filter(e => e.cue === 'swing');
    expect(contacts).toHaveLength(kind === 'combo' ? 2 : 1);
    expect(swings).toHaveLength(contacts.length);
    contacts.forEach((t, i) => {
      expect(t - swings[i].at).toBeGreaterThan(0.075);
      expect(t - swings[i].at).toBeLessThan(0.11);
    });
    const jumps = events.filter(e => e.cue === 'jump');
    expect(jumps).toHaveLength(kind === 'jump kick' ? 1 : 0);
    if (kind === 'jump kick') expect(jumps[0].at).toBeCloseTo(0.1, 2);
  });

  it('times a long lunge to the planted foot and strike instead of the start of the approach', () => {
    const town: World = { ...empty, blocks: [{ kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] }],
      spawn: { pos: [5000, 0, 5000], yaw: 0 } };
    const { f, step, events, time } = listen(new Flyer(town));
    f.placeAt([0, 60 + f.hip, 0], 0, false, [0, 0, 0]);
    f.opponents = new Gunners(town);
    f.opponents.gunners[0].pos = [0, 60, 5.2];
    for (let i = 0; i < 120 && !f.strike; i++) step(keys({ melee: !i, forward: true }));
    expect(f.strike).toBeTruthy();
    expect(events.map(e => e.cue).sort()).toEqual(['step', 'swing']);
    expect(events.find(e => e.cue === 'step')!.at).toBeCloseTo(f.attack!.aim!.plantAt, 1);
    expect(time() - events.find(e => e.cue === 'swing')!.at).toBeCloseTo(0.095, 1);
  });

  it('sounds a palm catch before the shoulder, then a step when the roll stops', () => {
    const { step, cues } = listen(flying(empty, [0, 2.45, 0], [0, -3, 7]));
    for (let i = 0; i < 120; i++) step();
    expect(cues()).toEqual(['land', 'roll', 'bump', 'bump', 'step']);
  });

  it.each([[60, 6, 'shoulder'], [60, 2, 'dive'], [20, 11, 'tuck']] as const)(
    'follows the %i m/s roll dropping at %i m/s (%s) through the recovery step', (speed, drop, style) => {
      const { f, step, events, cues } = listen(flying(empty, [0, 2.45, 0], [0, -drop, speed]));
      for (let i = 0; i < 180; i++) step();
      expect(f.rollStyle).toBe(style);
      expect(cues()).toEqual(['step', 'roll', 'bump', 'bump', 'step']);
      expect(events[0].modeTime).toBe(0);
      expect(events[1].modeTime).toBeLessThan(0.12);
      expect(events[2].modeTime).toBeGreaterThan(0.19);
      expect(events[4].modeTime).toBeGreaterThan(0.3);
      expect(events[4].modeTime).toBeLessThan(0.37);
    });

  it('sounds one balloon hit per rebound and stays quiet while rubbing or resting against a surface', () => {
    const { f, step, cues, events } = listen(new Flyer({ ...floor,
      blocks: [{ kind: 'tower', min: [-200, 0, 12], max: [200, 20, 13] }],
    }));
    step(keys({ summon: true }));
    for (let i = 0; i < 390; i++) step();
    step(keys({ jump: true }));
    for (let i = 0; i < 200; i++) step();
    expect(f.mode).toBe('mounted');
    events.length = 0;
    const w = f.walrus!;
    w.seat = [0, 2.12, 11.05];
    w.velocity[0] = SWIM_SPEED;
    w.velocity[2] = 3;
    for (let i = 0; i < 120; i++) step(keys({ sink: true, left: true, shift: true }));
    expect(f.pos[0]).toBeGreaterThan(SWIM_SPEED);
    expect(f.vel[2]).toBe(0);
    expect(f.vel[1]).toBe(0);
    expect(cues()).toEqual([]);

    // A wall and the ground in one step make a single sound.
    w.velocity[2] = 22;
    w.velocity[1] = -12;
    step();
    expect(f.vel[2]).toBeLessThan(0);
    expect(f.vel[1]).toBeGreaterThan(0);
    expect(cues()).toEqual(['balloon']);
    for (let i = 0; i < 60; i++) step();
    expect(cues()).toEqual(['balloon']);
    for (let i = 0; i < 120 && events.length < 2; i++) step(keys({ sink: true }));
    expect(f.vel[1]).toBeGreaterThan(0);
    expect(cues()).toEqual(['balloon', 'balloon']);
  });

  it('waits for the whistle pose and the saddle taking her weight', () => {
    const { f, step, cues, events } = listen();
    step(keys({ summon: true }));
    expect(cues()).toEqual([]);
    for (let i = 0; i < 390; i++) step();
    expect(cues()).toEqual(['whistle']);
    expect(events[0].at).toBeGreaterThanOrEqual(WHISTLE.contact);
    expect(events[0].at).toBeLessThan(WHISTLE.contact + DT);
    step(keys({ jump: true }));
    expect(f.mode).toBe('mounted');
    expect(cues()).toEqual(['whistle']);
    for (let i = 0; i < 200 && !f.walrus!.dip; i++) step();
    expect(f.walrus!.dip).toBeGreaterThan(0);
    expect(cues()).toEqual(['whistle', 'bump']);
    for (let i = 0; i < 90; i++) step();
    step(keys({ jump: true }));
    expect(cues()).toEqual(['whistle', 'bump', 'bump', 'rustle']);
  });
});

describe('footsteps in the drawn pose', () => {
  const pose = useCharacter();
  it('ignores the lead heel rocking back down as a running jump blends out', () => {
    const { f, actions, cues } = listen();
    f.landing = 'run';
    f.vel[2] = f.runSpeed;
    const state = { ...pose.state, speed: f.runSpeed, jump: 0, fall: 0 };
    const frame = (t: number, left: number, right: number) => {
      f.modeTime = t;
      actions.stride(f, { state, bootClearance: (_, side) => side === 'L' ? left : right });
    };
    frame(0.117, 0.04, 0.266);
    frame(0.167, -0.009, 0.196);
    expect(cues()).toEqual([]);
    frame(0.25, 0.045, 0.082);
    frame(0.33, 0.27, 0.01);
    expect(cues()).toEqual(['step']);
  });

  it('leaves the landing stride to the lead boot, followed by the trailing boot', () => {
    const { f, step, actions, events } = listen();
    f.hip = pose.hipHeight;
    f.runSpeed = pose.pace.run;
    f.respawn();
    const draw = (jump = false) => {
      step(keys({ forward: true, jump }));
      step(keys({ forward: true }));
      pose.update(f, 1 / 60);
      actions.stride(f, pose);
    };
    for (let i = 0; i < 60; i++) draw();
    events.length = 0;
    draw(true);
    for (let i = 0; i < 90 && f.mode === 'air'; i++) draw();
    expect(events.map(e => e.cue)).toEqual(['jump', 'step']);
    for (let i = 0; i < 26; i++) draw();
    expect(events.map(e => e.cue)).toEqual(['jump', 'step', 'step']);
    expect(events[2].at - events[1].at).toBeGreaterThan(0.15);
  });

  it('replaces footfalls with sliding friction until takeoff', () => {
    const { f, step, actions, cues } = listen();
    f.vel[2] = f.sprintSpeed;
    f.toggleCrouch();
    for (let i = 0; i < 60; i++) {
      step();
      pose.update(f, DT);
      actions.stride(f, pose);
    }
    expect(cues()).toEqual(['slide', 'slide', 'slide', 'slide']);
    step(keys({ jump: true }));
    for (let i = 0; i < 30; i++) step();
    expect(cues().at(-1)).toBe('jump');
  });

  it.each([['walk', 30], ['run', 60], ['sprint', 30], ['sneak', 60], ['stealth sprint', 60]] as const)(
    'plays once per boot plant at a %s, %i fps', (gait, fps) => {
      const { f, step, actions, events } = listen();
      f.hip = pose.hipHeight;
      f.walkSpeed = pose.pace.walk; f.runSpeed = pose.pace.run; f.sprintSpeed = pose.pace.sprint;
      f.respawn();
      if (gait === 'sneak' || gait === 'stealth sprint') f.toggleCrouch();
      const c = keys({ forward: true, shift: gait === 'sprint' || gait === 'stealth sprint', walk: gait === 'walk' });
      let cycles = 0;
      const plants: string[] = [];
      for (let i = 0; i < fps * 5 && cycles < 4; i++) {
        const phase = pose.state.phase;
        for (let k = 0; k < 120 / fps; k++) step(c);
        pose.update(f, 1 / fps);
        if (i >= fps && pose.state.phase < phase) cycles++;
        const n = events.length;
        actions.stride(f, pose);
        if (!cycles || cycles >= 4 || events.length === n) continue;
        const l = pose.bootClearance(f, 'L'), r = pose.bootClearance(f, 'R');
        expect(Math.min(l, r)).toBeLessThanOrEqual(0.015);
        plants.push(l < r ? 'L' : 'R');
      }
      expect(cycles).toBe(4);
      expect(plants).toHaveLength(6);
      expect(plants.slice(1).every((foot, i) => foot !== plants[i])).toBe(true);
    });
});
