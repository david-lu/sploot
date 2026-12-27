import { describe, expect, it, onTestFinished } from 'vitest';
import { Flyer, REACH } from '../src/flight';
import { JET_ACCEL, JET_SPEED } from '../src/jetpack';
import { GUNNER_HP, Gunners, HOVER, JET_HOP, LAND_OFF, PILOT_SEARCH, REEL, SORTIE, turningYaw, type Target } from '../src/npcs';
import { CitySolid } from '../src/solid';
import type { Block, Vec3, World } from '../src/world';
import { DT, empty, flying, keys, len } from './helpers';

const base: Block = { kind: 'rock', min: [-35, 0, -35], max: [35, 60, 35] };
const town: World = { ...empty, blocks: [base], spawn: { pos: [5000, 0, 5000], yaw: 0 } };

function chase(world: World = town) {
  const crew = new Gunners(world);
  const team = crew.rooftops.get(base)!;
  const pilot = team.find(g => g.jetpack)!;
  const target: Target = { pos: [0, 90, 90], vel: [0, 0, 0], mode: 'flying' };
  const run = (seconds: number) => {
    for (let k = 0; k < Math.round(seconds / DT); k++) {
      for (let i = 0; i < 3; i++) target.pos[i] += target.vel[i] * DT;
      crew.step(target, DT);
    }
  };
  const distance = (p: Vec3) => Math.hypot(p[0] - target.pos[0], p[1] - target.pos[1], p[2] - target.pos[2]);
  return { crew, team, pilot, target, run, distance };
}

describe('base jetpack soldiers', () => {
  it('never spawns a patrol in open sky or sends a lone guard away from its post', () => {
    const crew = new Gunners(empty);
    for (let i = 0; i < 1200; i++) crew.step({ pos: [0, 100, i * 0.5], vel: [0, 0, 60], mode: 'flying' }, DT);
    expect(crew.awake).toEqual([]);
    expect(crew.gunners).toEqual([]);
    expect(crew.fired).toBe(0);
    const lone = new Gunners({ ...town, blocks: [{ ...base, min: [-10, 0, -10], max: [10, 60, 10] }] });
    expect(lone.gunners).toHaveLength(1);
    expect(lone.gunners[0].jetpack).toBeFalsy();
  });

  it('patrols with the crew, stays on foot around a grounded player and lifts vertically from that same spot on a confirmed flyby', () => {
    const { crew, team, pilot, target, run } = chase();
    expect(team.filter(g => g.jetpack)).toHaveLength(1);
    expect(pilot.block).toBe(base);
    // On its own roof with it, she's in reach on foot.
    target.mode = 'ground';
    target.pos = [0, 60.9, 20];
    run(4);
    expect(pilot.jet).toBeNull();
    expect(pilot.hostile).toBe(true);
    const [x, y, z] = pilot.pos;
    target.mode = 'flying';
    target.pos = [0, 90, 90];
    run(0.8);
    expect(pilot.jet?.phase).toBe('launch');
    expect(pilot.pos[0]).toBe(x);
    expect(pilot.pos[2]).toBe(z);
    expect(pilot.pos[1]).toBeGreaterThan(y + 1);
    run(3);
    expect(crew.gunners).toHaveLength(team.length);
    expect(crew.near(x, z).filter(g => g === pilot)).toHaveLength(1);
    for (const guard of team) if (guard !== pilot) expect(guard.pos[1]).toBe(60);
  });

  it('closes on a straight line, brakes short of the player and turns gradually when she changes course', () => {
    const { pilot, target, run, distance } = chase();
    run(2);
    expect(pilot.jet).toBeNull();
    run(2.8);
    expect(pilot.jet?.phase).toBe('chase');
    let speed = 0;
    for (let i = 0; i < 120 * 7; i++) {
      const before = distance(pilot.pos);
      run(DT);
      speed = Math.max(speed, len(pilot.jet!.vel));
      expect(distance(pilot.pos)).toBeLessThanOrEqual(before + 1e-6);
    }
    expect(speed).toBeLessThanOrEqual(JET_SPEED + 1e-6);
    expect(speed).toBeGreaterThan(20);
    expect(distance(pilot.pos)).toBeCloseTo(15, 1);
    target.vel = [25, 10, 0];
    run(1.5);
    target.vel = [-30, -10, 0];
    const v = [...pilot.jet!.vel];
    run(DT);
    expect(len(pilot.jet!.vel.map((n, i) => n - v[i]) as Vec3)).toBeLessThanOrEqual(JET_ACCEL * DT + 1e-6);
    expect(pilot.jet!.vel[0]).toBeGreaterThan(0);
  });

  it('can follow across grid cells and flies back to its original roof when outrun', () => {
    const { crew, target, pilot, run } = chase();
    target.pos[2] = 150;
    run(5);
    target.vel[2] = 29;
    run(14.5);
    expect(target.pos[2]).toBeGreaterThan(560);
    expect(pilot.pos[2]).toBeGreaterThan(400);
    expect(crew.awake).toEqual([pilot]);
    expect(crew.near(0, target.pos[2])).toContain(pilot);
    target.vel[2] = 110;
    // It keeps on after her for a while with nothing in sight.
    run(PILOT_SEARCH - 1);
    expect(pilot.jet?.phase).toBe('chase');
    run(4);
    expect(pilot.jet?.phase).toBe('return');
    expect(pilot.hostile).toBe(false);
    run(50);
    expect(pilot.jet).toBeNull();
    expect(pilot.pos).toEqual(pilot.roofStart);
    expect(crew.awake).not.toContain(pilot);
  });

  it('comes down beside her when she lands, fights on from there and goes up again when she does', () => {
    const { crew, pilot, target, run } = chase();
    target.pos = [0, 61, 25];
    run(5);
    expect(pilot.jet?.phase).toBe('chase');
    target.mode = 'ground';
    run(DT);
    expect(pilot).toMatchObject({ hostile: true, sees: true, jet: { phase: 'chase' } });
    // A moment over her first.
    run(HOVER - 0.1);
    expect(pilot.jet?.phase).toBe('chase');
    run(0.2);
    expect(pilot.jet?.phase).toBe('settle');
    const spot = pilot.jet!.spot!;
    expect(Math.hypot(spot[0] - target.pos[0], spot[2] - target.pos[2])).toBeGreaterThan(LAND_OFF - 2);
    expect(Math.hypot(spot[0] - target.pos[0], spot[2] - target.pos[2])).toBeLessThan(LAND_OFF + 2);
    for (let i = 0; i < 120 * 8 && pilot.jet; i++) run(DT);
    expect(pilot.jet).toBeNull();
    expect(pilot.pos).toEqual(spot);
    expect(pilot.pos).not.toEqual(pilot.roofStart);
    // On its feet, it fights like the rest.
    const before = crew.fired;
    run(6);
    expect(pilot).toMatchObject({ hostile: true, sees: true, mind: 'engage' });
    expect(pilot.at).toEqual(target.pos);
    expect(pilot.since).toBeLessThan(4);
    expect(crew.fired).toBeGreaterThan(before);
    expect(Math.hypot(pilot.pos[0] - spot[0], pilot.pos[2] - spot[2])).toBeLessThan(4);
    // Up again from there when she takes off, after a breath.
    target.mode = 'flying';
    target.pos = [0, 90, 60];
    run(JET_HOP + 1);
    expect(pilot.jet?.phase).toMatch(/launch|chase/);
    expect(pilot.jet!.launchY).toBe(60);
  });

  it('follows her to another roof, lands there, and flies home from it once she is lost', () => {
    const other: Block = { kind: 'rock', min: [120, 0, -20], max: [160, 45, 20] };
    const { team, pilot, target, run } = chase({ ...town, blocks: [base, other] });
    target.pos = [60, 80, 0];
    run(5);
    expect(pilot.jet?.phase).toBe('chase');
    target.pos = [140, 45.9, 0];
    target.mode = 'ground';
    for (let i = 0; i < 120 * 20 && pilot.jet; i++) run(DT);
    expect(pilot.jet).toBeNull();
    expect(pilot.pos[1]).toBe(45);
    expect(pilot.block).toBe(base);
    expect(Math.hypot(pilot.pos[0] - 140, pilot.pos[2])).toBeLessThan(LAND_OFF + 2);
    run(2);
    expect(pilot).toMatchObject({ hostile: true, sees: true, mind: 'engage' });
    // The rest of its crew is still at home.
    for (const g of team) if (g !== pilot) expect(g.pos[1]).toBe(60);
    // She runs off the far side and is gone. It looks for her, then goes back the way it came.
    target.pos = [140, -500, 0];
    run(1);
    expect(pilot).toMatchObject({ sees: false, mind: 'search', jet: null });
    for (let i = 0; i < 120 * 60 && !pilot.jet; i++) run(DT);
    expect(pilot.jet?.phase).toMatch(/launch|return/);
    expect(pilot.lastSeen).toBeNull();
    for (let i = 0; i < 120 * 30 && pilot.jet; i++) run(DT);
    expect(pilot.jet).toBeNull();
    expect(pilot.pos).toEqual(pilot.roofStart);
  });

  it('goes up after her on foot when she is too far off or too far below to fight from its roof', () => {
    const lower: Block = { kind: 'rock', min: [-15, 0, 80], max: [15, 48, 110] };
    const { pilot, target, run } = chase({ ...town, blocks: [base, lower] });
    // From the edge of its roof it can see her down on the next one, 12 m below and 50 off.
    pilot.pos = [0, 60, 33.5];
    target.mode = 'ground';
    target.pos = [8, 48.9, 35 + SORTIE + 12];
    run(6);
    expect(pilot.jet).not.toBeNull();
    for (let i = 0; i < 120 * 20 && pilot.jet; i++) run(DT);
    expect(pilot.jet).toBeNull();
    expect(pilot.pos[1]).toBe(48);
    expect(Math.hypot(pilot.pos[0] - target.pos[0], pilot.pos[2] - target.pos[2])).toBeLessThan(LAND_OFF + 2);
    run(2);
    expect(pilot).toMatchObject({ hostile: true, sees: true });
  });

  it('tracks a controlled landing roll without firing during the protected frames', () => {
    const { crew, pilot, run } = chase();
    run(8);
    const flyer = flying(town, [0, 62.45, 0], [0, -6, 60]);
    for (let i = 0; i < 120 && flyer.mode === 'flying'; i++) {
      crew.step(flyer.gunnerTarget, DT);
      flyer.step(keys(), DT);
    }
    expect(flyer.landing).toBe('roll');
    expect(flyer.busy).toBe(true);
    pilot.aim = 1; pilot.cool = 0; pilot.burst = 0;
    const fired = crew.fired;
    for (let i = 0; i < 120 && flyer.busy; i++) {
      expect(crew.step(flyer.gunnerTarget, DT)).toBeNull();
      flyer.step(keys(), DT);
    }
    expect(crew.fired).toBe(fired);
    expect(pilot).toMatchObject({ hostile: true, jet: { phase: 'chase' } });
    crew.step(flyer.gunnerTarget, DT);
    expect(pilot).toMatchObject({ hostile: true, sees: true, since: 0, jet: { phase: 'chase' } });
  });

  it.each(['return', 'land'])('resumes the chase if she reappears during %s', phase => {
    const { pilot, target, run } = chase();
    run(8);
    target.pos[2] = 600;
    for (let i = 0; i < 120 * 30 && pilot.jet?.phase !== phase; i++) run(DT);
    expect(pilot.jet?.phase).toBe(phase);
    target.mode = 'ground';
    // (On its roof ahead of it, the way it faces as it comes home: it doesn't notice her behind it.)
    const yaw = turningYaw(pilot), on = (v: number) => Math.max(-30, Math.min(30, v));
    target.pos = [on(pilot.pos[0] + 15 * Math.sin(yaw)), 61, on(pilot.pos[2] + 15 * Math.cos(yaw))];
    run(3);
    expect(pilot).toMatchObject({ hostile: true, sees: true, jet: { phase: expect.stringMatching(/chase|settle/) } });
    // And down beside her there, not back at its post.
    for (let i = 0; i < 120 * 12 && pilot.jet; i++) run(DT);
    expect(pilot.jet).toBeNull();
    expect(Math.hypot(pilot.pos[0] - target.pos[0], pilot.pos[2] - target.pos[2])).toBeLessThan(LAND_OFF + 2);
    expect(pilot.sees && pilot.hostile).toBe(true);
  });

  it('breaks off and lands without teleporting when she crashes', () => {
    const { pilot, target, run } = chase();
    run(8);
    expect(pilot.jet?.phase).toBe('chase');
    target.mode = 'crashed';
    run(DT);
    expect(pilot).toMatchObject({ hostile: false, detection: 0, lastSeen: null, burst: 0, jet: { phase: 'return' } });
    for (let i = 0; i < 18 * 120 && pilot.jet; i++) {
      const before = pilot.pos;
      run(DT);
      expect(len(pilot.pos.map((n, j) => n - before[j]) as Vec3)).toBeLessThanOrEqual(JET_SPEED * DT + 1e-6);
    }
    expect(pilot.jet).toBeNull();
    expect(pilot.pos).toEqual(pilot.roofStart);
  });

  it.each(['boxes', 'city'])('cannot see or pursue through a wall and returns over the roof (%s)', async kind => {
    const wall: Block = { kind: 'rock', min: [-150, 0, 129.95], max: [150, 400, 130.05] };
    const world = { ...town, blocks: [base, wall] };
    if (kind === 'city') {
      await CitySolid.ready;
      const solid = new CitySolid([{
        centre: [0, 60, 0], reach: 50,
        mesh: () => ({
          vertices: new Float32Array([-35, 60, -35, 35, 60, -35, 35, 60, 35, -35, 60, 35]),
          indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
        }),
      }]);
      onTestFinished(() => solid.rapier.free());
      solid.addRoofProp([0, 0, 130], [300, 400, 0.1], 0);
      solid.focus([0, 90, 130]);
      world.solid = solid;
    }
    const { pilot, target, run } = chase(world);
    target.pos[2] = 145;
    run(6);
    expect(pilot.jet).toBeNull();
    target.pos[2] = 115;
    run(8);
    expect(pilot.jet?.phase).toBe('chase');
    target.pos[2] = 155;
    run(PILOT_SEARCH + 0.1);
    expect(pilot.pos[2]).toBeLessThan(129);
    expect(pilot.lastSeen).toBeNull();
    expect(pilot.jet?.phase).toBe('return');
    run(16);
    expect(pilot.jet).toBeNull();
    expect(pilot.pos[1]).toBeCloseTo(60);
  });

  it('keeps the rooftop combo on a jetpack guard until it takes off', () => {
    const { pilot } = chase();
    const [x, y, z] = pilot.pos;
    const flyer = flying(town, [x, y + 10, z - 25], [0, -10, 45]);
    expect(flyer.execute(pilot.pos, pilot.yaw, !!pilot.jet)).toBe(true);
    expect(flyer.flyby).toBeNull();
    for (let i = 0; i < 240 && !flyer.strike; i++) flyer.step(keys(), DT);
    expect(flyer.execution?.phase).toBe('rebound');
    expect(flyer.canChain).toBe(true);
  });

  it('can punch a descending pilot as it spots her and pulls up, then escape', () => {
    const { crew, pilot, target, run } = chase();
    run(8);
    target.pos[2] = 600;
    const [x, y, z] = pilot.roofStart;
    for (let i = 0; i < 120 * 40 && pilot.pos[1] > y + 1.8; i++) run(DT);
    expect(pilot.jet?.phase).toBe('land');
    const f = new Flyer(town);
    f.opponents = crew;
    f.pos = [x, y + f.hip, z - 1.4];
    for (let i = 0; i < 60 && !f.strike; i++) {
      f.step(keys({ melee: i === 0 }), DT);
      crew.step(f.gunnerTarget, DT);
    }
    const { at, dir, blow } = f.strike!;
    expect(f.strike!.target).toBeUndefined();
    expect(pilot.pos[1]).toBeGreaterThan(y + 1);
    expect(crew.hit(at, dir, REACH, undefined, blow)).toBe(pilot);
    expect(pilot).toMatchObject({ hp: GUNNER_HP - 1, reel: REEL, jet: { phase: 'chase' } });
    run(0.2);
    expect(pilot.pos[2]).toBeGreaterThan(z);
    run(30);
    expect(pilot.jet).toBeNull();
    expect(pilot.hp).toBe(GUNNER_HP - 1);
  });

  it('checks height, reach, direction and cover before a hit and drops a defeated pilot out of flight', () => {
    const wall: Block = { kind: 'rock', min: [-5, 86, 74], max: [5, 94, 74.2] };
    const { crew, pilot, run } = chase({ ...town, blocks: [base, wall] });
    pilot.hostile = true; pilot.look = 0;
    run(DT);
    pilot.pos = [0, 90, 75];
    const forward: Vec3 = [0, 0, 1], at: Vec3 = [0, 91, 76.5], back: Vec3 = [0, 0, -1];
    expect(crew.hit([0, 88, 76.5], back, REACH, pilot)).toBeNull();
    expect(crew.hit([0, 91, 78], back, REACH, pilot)).toBeNull();
    expect(crew.hit(at, forward, REACH, pilot)).toBeNull();
    expect(crew.hit([0, 91, 73.5], forward, REACH, pilot)).toBeNull();
    expect(pilot.hp).toBe(GUNNER_HP);
    for (let i = 0; i < GUNNER_HP; i++) expect(crew.hit(at, back, REACH, pilot)).toBe(pilot);
    expect(pilot).toMatchObject({ hp: 0, down: Infinity, jet: null, knockback: null });
    expect(crew.hit(at, back, REACH)).toBeNull();
    expect(crew.killed).toBe(1);
    expect(crew.near(0, 750)).not.toContain(pilot);
  });

  it('holds position for a flying takedown, stays down and resets with its own crew', () => {
    const { crew, target, pilot, run } = chase();
    run(8);
    const flyer = flying(town, target.pos, [0, -6, -30]);
    expect(crew.executable(flyer.pos, flyer.vel)).toBe(pilot);
    expect(flyer.execute(pilot.pos, pilot.yaw, !!pilot.jet)).toBe(true);
    crew.pin(pilot);
    const at = [...pilot.pos];
    for (let i = 0; i < 240 && !flyer.strike; i++) {
      flyer.step(keys(), DT);
      crew.step(flyer.gunnerTarget, DT);
    }
    expect(flyer.strike).not.toBeNull();
    expect(flyer.mode).toBe('flying');
    expect(Math.hypot(...flyer.vel)).toBeLessThan(3);
    expect(pilot.pos).toEqual(at);
    crew.damage(pilot, 'execution', flyer.strike!, flyer.flyby!.power);
    expect(pilot.blow).toBe('kick');
    expect(pilot.launch).toBeGreaterThan(0.7);
    for (let i = 0; i < 60; i++) flyer.step(keys(), DT);
    expect(flyer.vel[2] / -30).toBeCloseTo(0.6, 1);
    run(3);
    expect(pilot.down).toBe(Infinity);
    expect(pilot.jet).toBeNull();
    expect(pilot.pos).toEqual(at);
    crew.reset();
    expect(crew.rooftops.get(base)).toContain(pilot);
    expect(pilot.pos).toEqual(pilot.roofStart);
    expect(pilot.jetpack).toBe(true);
    expect(crew.gunners).toEqual(new Gunners(town).gunners);
  });
});
