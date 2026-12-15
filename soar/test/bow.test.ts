import { describe, expect, it, onTestFinished } from 'vitest';
import { Box3, Vector3 } from 'three';
import { Bow, canAim, type ArrowImpact } from '../src/bow';
import { BowView } from '../src/bowView';
import { GUNNER_HEIGHT } from '../src/figureSize';
import { Flyer, STAMINA } from '../src/flight';
import { GUNNER_HP, Gunners } from '../src/npcs';
import { CitySolid } from '../src/solid';
import type { Vec3, World } from '../src/world';
import { DT, empty, flying, keys, run } from './helpers';

function range() {
  const world: World = {
    ...empty, spawn: { pos: [500, 60, 500], yaw: 0 },
    blocks: [{ kind: 'tower', min: [-35, 0, -35], max: [35, 60, 35] }],
  };
  const crew = new Gunners(world);
  const f = new Flyer(world);
  f.placeAt([0, 60 + f.hip, -20], 0, false, [0, 0, 0]);
  const bow = new Bow(crew);
  const hits: ArrowImpact[] = [];
  const step = (dt = DT) => bow.step(dt, hit => hits.push(hit));
  const fire = (eye = new Vector3(0, 61.5, -23), look: Vec3 = [0, 0, 1]) => bow.fire(f, eye, look);
  return { f, bow, world, crew, fire, step, hits };
}

it('builds the held bow with both tips and starts with no arrows in flight', () => {
  const view = new BowView();
  const bounds = new Box3().setFromObject(view.held);
  expect(bounds.max.y).toBeGreaterThan(0.7);
  expect(bounds.min.y).toBeLessThan(-0.7);
  expect(view.flying.children).toHaveLength(0);
});

describe('bow time and input', () => {
  it('spends stamina on the input clock without regenerating on the physics clock', () => {
    for (const f of [range().f, flying(empty, [0, 150, 0], [0, -10, 60])]) {
      const bow = new Bow(new Gunners(f.world));
      bow.aiming = true;
      f.stamina = 2 * STAMINA.aim;
      run(f, bow.pace(f), keys({ aimingBow: true }));
      bow.update(f, 1);
      expect(f.stamina).toBeCloseTo(STAMINA.aim);
      bow.update(f, 0);
      expect(f.stamina).toBeCloseTo(STAMINA.aim);
      bow.update(f, 1);
      expect(f.stamina).toBe(0);
      expect(bow.aiming).toBe(false);
      expect(bow.pace(f)).toBe(1);
      expect(canAim(f)).toBe(false);
      f.stamina = STAMINA.resume;
      expect(canAim(f)).toBe(true);
      expect(bow.aiming).toBe(false);
    }
  });

  it('opens the wings gradually after release while the clock returns to full speed immediately', () => {
    const f = flying(empty, [0, 150, 0], [0, -10, 60]);
    const bow = new Bow(new Gunners(empty));
    bow.aiming = true;
    bow.update(f, 0.5);
    expect(bow.pose(f, 0, 0)?.draw).toBe(1);
    bow.aiming = false;
    expect(bow.pace(f)).toBe(1);
    bow.update(f, 0.44);
    const halfway = bow.pose(f, 0, 0)!;
    expect(halfway.turn).toBeCloseTo(0.5);
    expect(halfway.weight).toBeGreaterThan(halfway.turn);
    bow.update(f, 0.45);
    expect(bow.pose(f, 0, 0)).toBeUndefined();
  });

  it('ignores jump while aiming and requires a fresh press after release', () => {
    const { f, bow } = range();
    bow.aiming = true;
    f.step(keys({ aimingBow: bow.aiming, jump: true }), DT);
    expect(f.mode).toBe('ground');
    expect(f.vel[1]).toBe(0);
    expect(bow.pace(f)).toBe(1);
    bow.aiming = false;
    f.step(keys({ aimingBow: bow.aiming }), DT);
    expect(f.mode).toBe('ground');
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('air');
  });

  it('allows aiming after takeoff and restores full speed on landing', () => {
    const { f, bow } = range();
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('air');
    bow.aiming = true;
    expect(bow.pace(f)).toBe(0.2);
    run(f, 2, keys({ aimingBow: bow.aiming }), p => p.mode === 'ground');
    expect(f.mode).toBe('ground');
    expect(bow.pace(f)).toBe(1);
  });

  it('still lets the jump button open the wingsuit while aiming in midair', () => {
    const { f } = range();
    f.step(keys({ jump: true }), DT);
    f.pos[1] += 10;
    f.step(keys({ jump: true, aimingBow: true }), DT);
    expect(f.mode).toBe('flying');
  });

  it('restores full speed immediately on release or a crash and leaves noclip alone', () => {
    const { bow } = range();
    const f = flying(empty, [0, 150, 0], [0, -10, 60]);
    expect(bow.pace(f)).toBe(1);
    bow.aiming = true;
    expect(bow.pace(f)).toBe(0.2);
    bow.aiming = false;
    expect(bow.pace(f)).toBe(1);
    bow.aiming = true;
    f.knock('Crash');
    bow.update(f, DT);
    expect(bow.aiming).toBe(false);
    expect(bow.pace(f)).toBe(1);
    f.setNoclip(true);
    bow.aiming = true;
    expect(bow.pace(f)).toBe(1);
  });

  it('requires aim for each shot and keeps the redraw time across quick releases', () => {
    const { bow, f, fire } = range();
    expect(fire()).toBe(false);
    bow.aiming = true;
    expect(fire()).toBe(true);
    expect(bow.draw).toBe(0);
    bow.aiming = false;
    bow.update(f, 0.1);
    bow.aiming = true;
    expect(fire()).toBe(false);
    bow.update(f, 0.5);
    expect(bow.draw).toBe(1);
    expect(fire()).toBe(true);
    bow.reset();
    expect(bow.arrows).toHaveLength(0);
    expect(bow.aiming).toBe(false);
    expect(bow.ready).toBe(true);
  });
});

describe('arrows', () => {
  it('defeats a full-health robot with one headshot, including from overhead', () => {
    const { crew, bow, f, fire, step } = range();
    const g = crew.gunners[0];
    g.pos = [0, 60, 0];
    f.placeAt([0, 82, 0], 0, true, [0, -5, 30]);
    bow.aiming = true;
    expect(g.hp).toBe(GUNNER_HP);
    expect(fire(new Vector3(0, 85, 0), [0, -1, 0])).toBe(true);
    for (let i = 0; i < 15; i++) step();
    expect(g).toMatchObject({ hp: 0, down: Infinity, lastHit: 'headshot' });
    expect(crew.killed).toBe(1);
  });

  it('distinguishes a helmet from the space above the shoulders', () => {
    const { crew, f, bow, fire, step } = range();
    const g = crew.gunners[0];
    g.pos = [0, 60, -5];
    const eye = new Vector3(0.42, 60 + GUNNER_HEIGHT - 0.18, -23);
    bow.aiming = true;
    fire(eye);
    step(0.15);
    expect(g.hp).toBe(GUNNER_HP);
    bow.update(f, 1);
    eye.x = 0;
    fire(eye);
    step(0.15);
    expect(g).toMatchObject({ hp: 0, lastHit: 'headshot' });
  });

  it('converges on the reticle from the shoulder, even at close range, and only hits the first robot', () => {
    const { crew, bow, fire, step, hits } = range();
    const [far, close] = crew.gunners;
    far.pos = [-1, 60, -12];
    close.pos = [-1, 60, -17];
    bow.aiming = true;
    expect(fire(new Vector3(-1, 61.5, -23))).toBe(true);
    bow.aiming = false;
    step();
    expect(hits).toHaveLength(0);
    step();
    expect(hits).toHaveLength(1);
    expect(hits[0].robot).toBe(close);
    expect(close.hp).toBe(GUNNER_HP - 1);
    expect(close.lastHit).toBe('arrow');
    expect(far.hp).toBe(GUNNER_HP);
    expect(bow.arrows).toHaveLength(0);
  });

  it('stops at a thin piece of cover between Fey and a robot visible to the camera', async () => {
    await CitySolid.ready;
    const { crew, world, bow, fire, step, hits } = range();
    const solid = world.solid = new CitySolid([]);
    onTestFinished(() => solid.rapier.free());
    solid.addRoofProp([0, 60, -19.2], [0.5, 2, 0.03], 0);
    solid.focus([0, 61, -20]);
    crew.gunners[0].pos = [-1, 60, -10];
    bow.aiming = true;
    expect(fire(new Vector3(-1, 61.5, -23))).toBe(true);
    step();
    expect(hits[0].robot).toBeUndefined();
    expect(hits[0].at[2]).toBeCloseTo(-19.24, 1);
    expect(crew.gunners[0].hp).toBe(GUNNER_HP);
    expect(bow.arrows).toHaveLength(0);
  });

  it('checks moving targets on contact, without homing or hitting through a roof', () => {
    const { crew, f, bow, fire, step, hits } = range();
    const g = crew.gunners[0];
    g.pos = [0, 60, -13];
    bow.aiming = true;
    fire();
    g.pos[0] = 10;
    step(1.5);
    expect(hits).toHaveLength(0);
    expect(bow.arrows).toHaveLength(0);
    bow.update(f, 1);
    fire(new Vector3(0, 65, -20), [0, -1, 0]);
    step();
    expect(hits[0].at[1]).toBeCloseTo(60, 1);
    expect(g.hp).toBe(GUNNER_HP);
  });

  it('damages an airborne guard and counts a defeat exactly once', () => {
    const { crew, f, bow, fire, step } = range();
    const g = crew.gunners[0];
    g.pos = [0, 66, -12];
    const eye = new Vector3(0, 61.5, -23);
    bow.aiming = true;
    for (let i = 0; i <= GUNNER_HP; i++) {
      bow.update(f, 1);
      fire(eye, [0, 6, 11]);
      step(0.1);
    }
    expect(g.hp).toBe(0);
    expect(g.down).toBe(Infinity);
    expect(crew.killed).toBe(1);
  });
});
