import { describe, expect, it } from 'vitest';
import { AIM_TIME, BOLT_SPEED, BURST, CROUCHED, DETECTION_TIME, DOWN, FORGET_TIME, GIRTH, GUNNER_HP, GUNNER_RANGE, Gunners, HEED, LUNGE_RANGE, MELEE_RANGE, MUZZLE, RUN, SEARCH_TIME, STROLL, SIGHT, STEP_OFF, TURN_CALM, TURN_SPEED, TURN_TIME, WALK, blocked, detectionTime, meantYaw, noticeRate, striding, turningYaw, type Gunner, type Target } from '../src/npcs';
import type { Block, Vec3, World } from '../src/world';
import { AERIAL_ATTACKS, ATTACKS, Flyer, HEAL_AFTER, HEAL_TIME, HIT_COST, REACH } from '../src/flight';

/** How many bolts it takes to knock her down. */
const SHOTS = Math.ceil(1 / HIT_COST - 1e-6);
import { DT, empty, flying, keys, run, world } from './helpers';

/** One building with a flat roof, in an empty world. */
const roof: Block = { kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] };
const town: World = { ...empty, blocks: [roof], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
const broadRoof: World = { ...town, blocks: [{ kind: 'rock', min: [-35, 0, -35], max: [35, 60, 35] }] };
const steps = (g: Gunners, t: Target, seconds: number, move = true) => {
  let hit: Vec3 | null = null;
  for (let k = 0; k < Math.round(seconds / DT); k++) {
    hit = g.step(t, DT) ?? hit;
    if (move) t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1] + t.vel[1] * DT, t.pos[2] + t.vel[2] * DT];
  }
  return hit;
};
const still = (pos: Vec3, mode = 'flying'): Target => ({ pos, vel: [0, 0, 0], mode });
const ahead = (metres: number) => still([0, 60 + MUZZLE, metres]);
/** Turn soldiers to look at a place: they only notice her in front of them. */
const face = (at: Vec3, ...ns: Gunner[]) => { for (const n of ns) { n.yaw = n.face = Math.atan2(at[0] - n.pos[0], at[2] - n.pos[2]); n.turn = 0; } };

describe('the gunners', () => {
  it('restores the same crew and patrol on reset, including downed and pinned soldiers', () => {
    const g = new Gunners(broadRoof), fresh = new Gunners(broadRoof);
    const [leader, second] = g.gunners;
    // (Each already facing her: none fires before it's come round to her.)
    for (const n of g.gunners) { n.detection = n.aim = 1; n.cool = 0; n.sees = true; n.face = Math.atan2(80 - n.pos[0], -n.pos[2]); }
    g.step(still([80, 100, 0]), DT);
    expect(g.bolts.length).toBeGreaterThan(0);
    expect(g.missiles.length).toBeGreaterThan(0);
    expect(g.shots).toHaveLength(g.fired);
    expect(g.launches).toHaveLength(g.launched);
    expect(g.shots[0]).not.toEqual(g.bolts[0].pos);
    expect(g.launches[0]).not.toEqual(g.missiles[0].pos);
    g.kill(leader, [0, 61, 1]);
    g.pin(second);
    leader.pos[0] += 5;

    g.reset();
    expect(g.gunners).toEqual(fresh.gunners);
    expect(g.near(0, 0)[0]).toBe(leader);
    expect(g).toMatchObject({ awake: [], bolts: [], missiles: [], blasts: [], shots: [], launches: [], fired: 0, hits: 0, launched: 0, killed: 0 });

    const far = still([GUNNER_RANGE + 80, 100, 0]);
    steps(g, far, 6);
    steps(fresh, far, 6);
    expect(g.gunners).toEqual(fresh.gunners);
  });

  it('there are plenty, each on top of a building that is not a platform, away from where she starts', () => {
    const g = new Gunners(world);
    expect(g.gunners.length).toBeGreaterThan(80);
    for (const n of g.gunners) {
      expect(n.block.kind).not.toBe('platform');
      expect(n.pos[1]).toBe(n.block.max[1]);
      expect(Math.hypot(n.pos[0] - world.spawn.pos[0], n.pos[2] - world.spawn.pos[2])).toBeGreaterThan(300);
    }
  });

  it('keeps every guard on its roof while she circles with the suit closed', () => {
    const g = new Gunners(world);
    const n = g.gunners[0], c = n.pos, t: Target = { pos: [c[0] + 150, c[1] + 40, c[2]], vel: [0, 0, 0], mode: 'air' };
    let moved = 0;
    for (let k = 0; k < 120 * 40; k++) {
      // (Round and round it, in sight.)
      const a = k * DT * 0.5;
      // (And up over its roof and down beside its walls: in sight, then hidden, so it has to run for a look.)
      t.pos = [c[0] + Math.cos(a) * 60, c[1] - 30 + 70 * Math.sin(a * 0.7), c[2] + Math.sin(a) * 60]; t.vel = [-Math.sin(a) * 30, 0, Math.cos(a) * 30];
      if (t.pos[1] < 2) t.pos[1] = 2;
      const was = [...n.pos];
      g.step(t, DT);
      moved += Math.hypot(n.pos[0] - was[0], n.pos[2] - was[2]);
      for (const x of g.awake) {
        expect(x.pos[1]).toBe(x.block.max[1]);
        expect(x.pos[0]).toBeGreaterThanOrEqual(x.block.min[0]); expect(x.pos[0]).toBeLessThanOrEqual(x.block.max[0]);
        expect(x.pos[2]).toBeGreaterThanOrEqual(x.block.min[2]); expect(x.pos[2]).toBeLessThanOrEqual(x.block.max[2]);
      }
    }
    expect(moved).toBeGreaterThan(5);
  });

  it('walk on patrol when there is nothing to shoot at', () => {
    const g = new Gunners(town), n = g.gunners[0], was = [...n.pos];
    let fastest = 0, walked = 0;
    for (let k = 0; k < 120 * 30; k++) {
      const p = [...n.pos];
      g.step(still([GUNNER_RANGE + 80, 200, 0]), DT);   // (out of range, near enough to be awake)
      const v = Math.hypot(n.pos[0] - p[0], n.pos[2] - p[2]) / DT;
      fastest = Math.max(fastest, v); walked += v * DT;
    }
    expect(walked).toBeGreaterThan(8);
    // (At its own pace: a little under WALK, for some.)
    expect(fastest).toBeGreaterThan(WALK * STROLL[0] - 0.02);
    expect(fastest).toBeLessThan(WALK * (STROLL[0] + STROLL[1]) + 0.02);
    expect(g.fired).toBe(0);
    void was;
  });

  it('patrol a broad roof as a group and keep moving together after the leader goes down', () => {
    const g = new Gunners(broadRoof), [leader, ...others] = g.gunners;
    expect(others).toHaveLength(3);
    const far = still([GUNNER_RANGE + 80, 100, 0]);
    const checkPatrol = (crew: typeof g.gunners) => {
      const start = crew.map((n) => [...n.pos]);
      let widest = 0;
      for (let k = 0; k < Math.round(22 / DT); k++) {
        g.step(far, DT);
        for (const a of crew) for (const b of crew) widest = Math.max(widest, Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]));
      }
      expect(widest).toBeLessThan(12);
      crew.forEach((n, i) => expect(Math.hypot(n.pos[0] - start[i][0], n.pos[2] - start[i][2])).toBeGreaterThan(5));
    };
    checkPatrol(g.gunners);
    g.kill(leader, far.pos);
    checkPatrol(others);
  });

  it('turns on the spot to face the way it means to go, then goes: and a small change of heading its stride carries round', () => {
    const g = new Gunners(broadRoof), [n] = g.gunners, away = still([-100, 400, 0]);
    for (const o of g.gunners) { o.look = 0; o.wait = 99; }
    const from = [...n.pos], time = Math.max((TURN_TIME[0] + TURN_TIME[1] * Math.PI) * TURN_CALM, 1.5 * Math.PI / TURN_SPEED.calm);
    // Its goal is straight behind it.
    n.yaw = n.face = 0; n.goal = [from[0], from[2] - 6]; n.speed = WALK;
    // (A step or two while its way there is worked out.)
    for (let i = 0; i < 20 && !n.turn; i++) g.step(away, DT);
    expect(n.turn).toBeCloseTo(time);
    expect(n).toMatchObject({ pos: from, speed: WALK });
    expect(striding(n)).toBe(0);
    expect(turningYaw(n)).toBeCloseTo(0);
    let last = 0;
    while (n.turn > 0) {
      g.step(away, DT);
      // Round it comes, the one way, while its feet stay where they are.
      const yaw = Math.abs(turningYaw(n));
      expect(yaw).toBeGreaterThanOrEqual(last - 1e-9);
      last = yaw;
      if (n.turn > 0) expect(n.pos).toEqual(from);
    }
    expect(last).toBeCloseTo(Math.PI);
    g.step(away, DT);
    expect(striding(n)).toBe(WALK);
    expect(n.pos[2]).toBeLessThan(from[2]);
    // A goal off to one side of the way it's walking: no stop for that.
    n.goal = [n.pos[0] + 3, n.pos[2] - 6];
    const z = n.pos[2];
    g.step(away, DT);
    expect(n.turn).toBe(0);
    expect(n.pos[2]).toBeLessThan(z);
    // And straight back the other way just after a turn: it doesn't stop to turn twice running.
    n.goal = [n.pos[0], n.pos[2] + 6];
    g.step(away, DT);
    expect(n.turn).toBe(0);
    expect(n.pos[2]).toBeGreaterThan(z - 1);
  });

  it('patrols each in its own time, at its own pace and its own way, not all as one', () => {
    const g = new Gunners(broadRoof), crew = g.gunners, far = still([GUNNER_RANGE + 80, 100, 0]);
    const going = crew.map(() => false), setOff: number[] = [];
    let together = 0, apart = 0;
    for (let k = 0; k < Math.round(40 / DT); k++) {
      g.step(far, DT);
      const ways: number[] = [];
      crew.forEach((n, i) => {
        if (n.goal && !going[i]) setOff.push(k);
        going[i] = !!n.goal;
        if (n.goal) ways.push(Math.atan2(n.goal[0] - n.pos[0], n.goal[1] - n.pos[2]));
      });
      for (let i = 0; i < ways.length; i++) for (let j = i + 1; j < ways.length; j++) {
        if (Math.abs(Math.atan2(Math.sin(ways[i] - ways[j]), Math.cos(ways[i] - ways[j]))) > Math.PI / 4) apart++; else together++;
      }
    }
    // Plenty of setting off, hardly any of it in step with another.
    expect(setOff.length).toBeGreaterThan(12);
    expect(new Set(setOff).size).toBeGreaterThan(0.85 * setOff.length);
    // Two on the move at once are as often as not going different ways.
    expect(apart).toBeGreaterThan(0.3 * (apart + together));
  });

  it('search along the last visible edge without piling up, then stay close when they return to patrol', () => {
    const g = new Gunners(broadRoof), below = still([65, 10, 0], 'air'), far = still([GUNNER_RANGE + 80, 100, 0], 'air');
    face([65, 80, 0], ...g.gunners);
    steps(g, still([65, 80, 0], 'air'), 3);
    for (const n of g.gunners) expect(n.hostile).toBe(true);
    let closest = Infinity, widest = 0;
    for (let k = 0; k < Math.round((SEARCH_TIME + 20) / DT); k++) {
      g.step(k * DT < SEARCH_TIME ? below : far, DT);
      if (k === Math.round((SEARCH_TIME - 0.5) / DT)) for (const n of g.gunners) expect(n.pos[0]).toBeGreaterThan(33);
      for (const a of g.gunners) for (const b of g.gunners) if (a !== b) {
        const d = Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]);
        closest = Math.min(closest, d); widest = Math.max(widest, d);
      }
    }
    expect(closest).toBeGreaterThan(2 * GIRTH);
    // (They stand 11 m across to begin with. A little more while one moves along the edge and another is still turning to.)
    expect(widest).toBeLessThan(13);
  });

  it('runs to the edge where she disappeared and finds her again below it', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.look = 0;
    face([60, 80, 0], n);
    steps(g, still([60, 80, 0]), 2.5);
    expect(n.hostile).toBe(true);
    // (Low, beside the building: under the roof's edge from its middle.)
    const t = still([60, 20, 0]);
    expect(blocked(town, g.muzzle(n), t.pos)).toBe(true);
    let fastest = 0, firedMoving = false;
    for (let k = 0; k < 120 * 8; k++) {
      const p = [...n.pos], f = g.fired;
      g.step(t, DT);
      const v = Math.hypot(n.pos[0] - p[0], n.pos[2] - p[2]) / DT;
      fastest = Math.max(fastest, v);
      if (g.fired > f && v > 0.01) firedMoving = true;
    }
    expect(fastest).toBeCloseTo(RUN, 1);
    expect(n.pos[0]).toBeGreaterThan(roof.max[0] - 2);   // (at the east edge, toward her)
    expect(g.fired).toBeGreaterThan(0);
    expect(firedMoving).toBe(false);
  });

  it('patrols normally if she has been hidden the whole time', () => {
    const g = new Gunners(town), other = new Gunners(town);
    // (Both looking the same way: toward her, for the first, so only the roof's edge is between them.)
    face([60, 5, 0], g.gunners[0], other.gunners[0]);
    steps(g, still([60, 5, 0]), SEARCH_TIME);
    steps(other, still([-60, 5, 0]), SEARCH_TIME);
    expect(g.gunners[0]).toMatchObject({ lastSeen: null, detection: 0, hostile: false });
    // (All but when it next glances: that waits while she's out of view.)
    expect({ ...g.gunners[0], look: 0 }).toEqual({ ...other.gunners[0], look: 0 });
  });

  it('follows the horizontal bearing of a high flyby from its actual position', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.pos = [-4, 60, -6];
    n.look = 0;
    const t = still([116, 200, 34]);
    face(t.pos, n);
    steps(g, t, 4.3);
    expect(n.hostile).toBe(true);
    // She was three times as far east as north. Clamping each coordinate
    // separately would send it to the far corner of the roof.
    const hidden = still([-120, 5, -40]);
    g.step(hidden, DT);
    expect(n.goal?.[0]).toBeCloseTo(13.8);
    expect(n.goal?.[1]).toBeCloseTo(-6 + (13.8 + 4) / 3);
    steps(g, hidden, 5);
    expect(n.pos[0]).toBeCloseTo(13.8);
    expect(n.pos[1]).toBe(60);
    expect(n.pos[2]).toBeCloseTo(-6 + (13.8 + 4) / 3);
  });

  it('closes the distance between attacks while she is still overhead', () => {
    const g = new Gunners(town), n = g.gunners[0], t = still([6, 150, -8]);
    n.look = 0;
    face(t.pos, n);
    steps(g, t, 6);
    expect(n).toMatchObject({ sees: true, hostile: true });
    expect(n.pos[0]).toBeGreaterThan(1);
    expect(n.pos[2]).toBeCloseTo(-n.pos[0] * 4 / 3);
    steps(g, still([-100, 400, 0]), 3);
    expect(n.pos).toEqual([6, 60, -8]);
  });

  it('investigates a fleeting glimpse without alerting the rest of the roof', () => {
    const g = new Gunners(broadRoof), [first, ...others] = g.gunners;
    first.look = 0;
    for (const o of others) o.look = 0.2;
    g.step(still([100, 180, 0]), DT);
    const gone = still([-100, 400, 0]);
    // (It turns to face that way, on the spot, and then goes.)
    steps(g, gone, 1);
    expect(first).toMatchObject({ hostile: false, sees: false, speed: RUN, aim: 0, turn: 0 });
    expect(first.pos[0]).toBeGreaterThan(4 - RUN * (TURN_TIME[0] + TURN_TIME[1] * Math.PI));
    for (const o of others) expect(o.lastSeen).toBeNull();
    steps(g, gone, FORGET_TIME);
    expect(first.lastSeen).toBeNull();
  });

  it('shares fresh sightings with the crew even when the only lookout steps last', () => {
    const wall: Block = { kind: 'rock', min: [40, 0, -40], max: [41, 300, 10] };
    const otherRoof: Block = { kind: 'rock', min: [-110, 0, -10], max: [-90, 60, 10] };
    const w = { ...town, blocks: [...broadRoof.blocks, wall, otherRoof] };
    const g = new Gunners(w);
    const [first, second, down, lookout] = g.rooftops.get(broadRoof.blocks[0])!;
    const [neighbour] = g.rooftops.get(otherRoof)!;
    for (const n of g.gunners) n.look = 0;
    down.down = Infinity;
    lookout.pos = [0, 60, 28];
    lookout.detection = 1;
    const t = still([100, 150, 0], 'air');
    face(t.pos, lookout);
    t.vel[2] = 20;
    g.step(t, DT);
    expect(lookout).toMatchObject({ sees: true, hostile: true });
    // Each takes the word in in its own time: not all at once.
    const took = [first, second].map(() => -1);
    for (let k = 1; k * DT < HEED[0] + HEED[1] + 2 * DT && took.includes(-1); k++) {
      [first, second].forEach((n, i) => { if (took[i] < 0 && n.lastSeen) took[i] = k; });
      if (took.includes(-1)) g.step(t, DT);
    }
    expect(took).not.toContain(-1);
    expect(took[0]).not.toBe(took[1]);
    for (const n of [first, second]) {
      expect(n).toMatchObject({ sees: false, aim: 0, speed: RUN });
      expect(n.lastSeen).toMatchObject({ pos: t.pos, vel: t.vel });
      expect(n.lastSeen).not.toBe(lookout.lastSeen);
      // (Off toward her at once, or as soon as it's come round to face that way.)
      expect(n.turn > 0 || Math.abs(Math.atan2(Math.sin(n.face - meantYaw(n)), Math.cos(n.face - meantYaw(n)))) > STEP_OFF || n.pos[0] > n.roofStart[0]).toBe(true);
    }
    expect(first.goal).not.toEqual(second.goal);
    expect(down.lastSeen).toBeNull();
    expect(neighbour.lastSeen).toBeNull();

    // While the lookout still has a view, a new report redirects the others.
    const previous = first.goal![1];
    t.pos[2] = 14;
    g.step(t, DT);
    expect(first.goal![1]).toBeGreaterThan(previous);
    // When everybody loses her, nobody can keep the report alive by relaying it.
    t.pos[1] = 400; t.pos[2] = -90; t.vel[2] = -20;
    steps(g, t, 1, false);
    expect(first.lastSeen).toMatchObject({ pos: [100, 150, 14], vel: [0, 0, 20] });
    expect(first.lastSeen!.lostFor).toBeCloseTo(1);
    steps(g, t, SEARCH_TIME, false);
    for (const n of g.gunners) expect(n.lastSeen).toBeNull();
    expect(g.fired + g.launched).toBe(0);
  });

  it('checks the last sighting and her old course even if she doubles back behind cover', () => {
    const g = new Gunners(town), n = g.gunners[0];
    const t = still([60, 80, 0]);
    n.look = 0;
    face(t.pos, n);
    steps(g, t, 2.5);
    t.vel[2] = 16;
    n.look = 0;
    g.step(t, DT);
    expect(n.hostile).toBe(true);

    // She changes course on the next step, reusing the same position and velocity.
    t.pos[0] = -60; t.pos[1] = 5; t.vel[2] = -16;
    g.step(t, DT);
    expect(n.lastSeen).toMatchObject({ pos: [60, 80, 0], vel: [0, 0, 16] });
    expect(n).toMatchObject({ sees: false, goal: [13.8, 0], speed: RUN });
    expect(n.at).toEqual([60, 80, 0]);

    const hidden = still([0, 5, -60]);
    steps(g, hidden, 3.5);
    expect(n).toMatchObject({ hostile: false, detection: 0, goal: [13.8, 8] });
    steps(g, hidden, 2);
    expect(n).toMatchObject({ pos: [13.8, 60, 8], speed: 0, aim: 0 });
    const facing = n.yaw;
    for (let i = 0; i < Math.round(1 / DT); i++) {
      const before = n.yaw;
      g.step(hidden, DT);
      expect(Math.abs(n.yaw - before)).toBeLessThanOrEqual(Math.PI * DT + 1e-9);
    }
    expect(n.yaw).not.toBeCloseTo(facing);
    expect(g.fired).toBe(0);
    steps(g, hidden, SEARCH_TIME - 6);
    expect(n.lastSeen).toBeNull();
    expect(n.speed).toBeLessThanOrEqual(WALK);
  });

  it('recognises her on the very first step up close, but only with a clear view', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.look = 0.2;
    g.step(still([0, 61, 3], 'ground'), DT);
    expect(n).toMatchObject({ sees: true, hostile: true, detection: 1 });
    // (It stands its ground: nothing backs away from her.)
    expect(n.speed).toBe(0);
    expect(g.fired).toBe(0);

    g.reset();
    g.step(still([0, 59, 0]), DT); // Under the slab, within four metres.
    expect(n).toMatchObject({ sees: false, hostile: false, detection: 0, lastSeen: null });
    g.step(ahead(4), DT);
    expect(n).toMatchObject({ sees: true, hostile: true, detection: 1 });
  });

  it('only builds suspicion with her in front of it: slower to the side, never behind, slower crouched', () => {
    const eye: Vec3 = [0, 0, 0], ahead: Vec3 = [0, 0, 1], up: Vec3 = [0, 1, 0];
    const at = (deg: number, d = 50, t: Partial<Target> = {}): Target => {
      const a = deg * Math.PI / 180;
      return { ...still([d * Math.sin(a), 0, d * Math.cos(a)]), ...t };
    };
    const full = 1 / detectionTime(50);
    expect(noticeRate(eye, ahead, up, at(0))).toBeCloseTo(full);
    expect(noticeRate(eye, ahead, up, at(SIGHT[0] * 180 / Math.PI - 1))).toBeCloseTo(full);
    // Halfway out to the edge of its eye, half as fast; none at the edge or behind it.
    const half = (SIGHT[0] + SIGHT[1]) / 2 * 180 / Math.PI;
    expect(noticeRate(eye, ahead, up, at(half))).toBeCloseTo(full / 2);
    expect(noticeRate(eye, ahead, up, at(-half))).toBeCloseTo(full / 2);
    for (const deg of [SIGHT[1] * 180 / Math.PI, 120, 180, -100]) {
      expect(noticeRate(eye, ahead, up, at(deg))).toBe(0);
      // (Not even up close, where in front it would know her at once.)
      expect(noticeRate(eye, ahead, up, at(deg, 2))).toBe(0);
    }
    expect(noticeRate(eye, ahead, up, at(0, 2))).toBe(Infinity);
    // Height doesn't hide her: it looks up. Crouched on the ground she's slower to notice; in the air there's no crouch.
    expect(noticeRate(eye, ahead, up, still([0, 40, 30]))).toBeCloseTo(1 / detectionTime(50));
    expect(noticeRate(eye, ahead, up, at(0, 50, { mode: 'ground', crouch: 1 }))).toBeCloseTo(full * CROUCHED);
    expect(noticeRate(eye, ahead, up, at(0, 50, { mode: 'flying', crouch: 1 }))).toBeCloseTo(full);
  });

  it('never notices her behind it, however near or long she stays, until it turns', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.yaw = n.face = 0; n.turn = 0; n.wait = 99; n.look = 0;
    for (const d of [100, 30, 3]) {
      steps(g, still([0, 60 + MUZZLE, -d], 'ground'), 3);
      expect(n).toMatchObject({ sees: false, hostile: false, detection: 0, lastSeen: null });
    }
    expect(g.fired).toBe(0);
    // Facing her, it knows her at once at that range.
    n.yaw = n.face = Math.PI;
    g.step(still([0, 60 + MUZZLE, -3], 'ground'), DT);
    expect(n).toMatchObject({ sees: true, hostile: true });
  });

  it('changes the detection rate as she approaches or leaves without losing progress', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.look = 0;
    steps(g, ahead(100), 0.75);
    expect(n.detection).toBeCloseTo(0.25);
    steps(g, ahead(28), 0.75);
    expect(n.detection).toBeCloseTo(0.75);
    steps(g, ahead(220), 0.75);
    expect(n.detection).toBeCloseTo(0.75 + 1 / 6);
    expect(n.hostile).toBe(false);
    g.step(ahead(2), DT);
    expect(n.hostile).toBe(true);
  });

  it('builds detection per robot and waits for full recognition at 100 metres', () => {
    const g = new Gunners(broadRoof), [first, second] = g.gunners;
    const t = ahead(100);
    first.look = 0;
    // (Turned away from her as far as it can be and still see her clearly.)
    first.yaw = first.face = SIGHT[0] - 1e-6; first.turn = 0;
    face(t.pos, second);
    second.reel = DETECTION_TIME / 2; second.wait = 10;
    steps(g, t, DETECTION_TIME / 2);
    expect(first.detection).toBeCloseTo(0.5);
    expect(first).toMatchObject({ sees: true, hostile: false, aim: 0, speed: 0 });
    // (Turning her way to look, without overshooting.)
    expect(first.yaw).toBeGreaterThan(-1e-6);
    expect(first.yaw).toBeLessThan(SIGHT[0] / 2);
    expect(second.detection).toBe(0);
    steps(g, t, DETECTION_TIME / 2 - DT);
    expect(first.hostile).toBe(false);
    expect(first.yaw).toBeCloseTo(0);
    expect(g.fired + g.launched).toBe(0);
    g.step(t, DT);
    expect(first).toMatchObject({ detection: 1, hostile: true });
    expect(first.aim).toBeGreaterThan(0);
    expect(second.detection).toBeGreaterThan(0);
    expect(second.hostile).toBe(false);
  });

  it('waits for a first look before moving to investigate', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.look = 0.15;
    steps(g, still([100, 80, 0]), 0.1);
    expect(n).toMatchObject({ pos: [0, 60, 0], speed: 0, detection: 0 });
  });

  it('checks for cover just before recognition and forgets a brief sighting', () => {
    const g = new Gunners(town), n = g.gunners[0];
    const open = ahead(100), hidden = still([60, 5, 0]);
    n.look = 0;
    steps(g, open, DETECTION_TIME - DT);
    expect(n.detection).toBeGreaterThan(0.99);
    n.look = 0.15;
    g.step(hidden, DT);
    expect(n).toMatchObject({ sees: false, hostile: false, aim: 0 });
    steps(g, hidden, FORGET_TIME / 2);
    expect(n.detection).toBeCloseTo(0.5, 1);
    steps(g, hidden, FORGET_TIME / 2);
    expect(n.detection).toBe(0);
    expect(g.fired).toBe(0);
  });

  it('stays hostile across a short break in sight but needs to detect her again after losing her', () => {
    const g = new Gunners(town), n = g.gunners[0];
    const open = ahead(100), far = still([GUNNER_RANGE + 10, 100, 0]);
    face(open.pos, n);
    steps(g, open, DETECTION_TIME + 0.5);
    expect(n.hostile).toBe(true);
    steps(g, far, FORGET_TIME / 2);
    expect(n).toMatchObject({ sees: false, hostile: true, aim: 0 });
    expect(g.fired).toBe(0);
    const reappeared = still([-80, 100, 0]);
    steps(g, reappeared, 0.25);
    expect(n).toMatchObject({ sees: true, hostile: true, detection: 1, goal: null, speed: 0 });
    expect(n.lastSeen).toMatchObject({ pos: reappeared.pos, lostFor: 0 });
    const z = n.pos[2];
    steps(g, far, FORGET_TIME);
    expect(n).toMatchObject({ hostile: false, detection: 0 });
    expect(n.goal?.[0]).toBeCloseTo(-13.8);
    expect(n.goal?.[1]).toBeCloseTo(z * (1 - 13.8 / 80));
    face(open.pos, n);
    steps(g, open, 0.5);
    expect(n.detection).toBeGreaterThan(0);
    expect(n).toMatchObject({ hostile: false, aim: 0 });
  });

  it('clears detection when she crashes or leaves the active grid', () => {
    const g = new Gunners(town), n = g.gunners[0], open = still([80, 100, 0]);
    for (const gone of [still(open.pos, 'crashed'), still([5000, 100, 0])]) {
      face(open.pos, n);
      steps(g, open, DETECTION_TIME + 0.5);
      expect(n.hostile).toBe(true);
      g.step(gone, DT);
      expect(n).toMatchObject({ detection: 0, hostile: false, sees: false, aim: 0, lastSeen: null });
    }
  });

  it('drops a search when the crew goes to sleep, even after the red arc is gone', () => {
    const g = new Gunners(town), n = g.gunners[0];
    steps(g, ahead(100), DETECTION_TIME + 0.25);
    steps(g, ahead(GUNNER_RANGE + 20), FORGET_TIME);
    expect(n.detection).toBe(0);
    expect(n.lastSeen).not.toBeNull();
    g.step(ahead(5000), DT);
    expect(n).toMatchObject({ lastSeen: null, goal: null, speed: 0 });
  });

  it('takes aim after detection, then stays hostile between bursts', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.pos = [13.8, 60, 0]; n.cool = 0;
    const t = still([213.8, 60 + MUZZLE, 0]);
    face(t.pos, n);
    steps(g, t, detectionTime(200) + AIM_TIME * 0.8, false);
    expect(g.fired).toBe(0);
    expect(n.aim).toBeGreaterThan(0.5);
    steps(g, t, AIM_TIME * 0.4 + 1, false);
    expect(g.fired).toBe(BURST);
    expect(n).toMatchObject({ detection: 1, hostile: true, burst: 0 });
    // (And goes on: burst after burst while she's there.)
    steps(g, t, 6, false);
    expect(g.fired).toBeGreaterThanOrEqual(BURST * 3);
  });

  it('hit her if she holds her course, in the end', () => {
    const g = new Gunners(town);
    // (Flying past and round, never far: long enough for a few bursts.)
    const t: Target = { pos: [120, 110, -160], vel: [0, 0, 45], mode: 'flying' };
    face(t.pos, g.gunners[0]);
    let hit: Vec3 | null = null;
    for (let k = 0; k < 120 * 40 && !hit; k++) {
      hit = g.step(t, DT);
      t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1], t.pos[2] + t.vel[2] * DT];
      if (t.pos[2] > 160) t.pos[2] = -160;
    }
    expect(hit).not.toBeNull();
    expect(Math.hypot(...hit!)).toBeCloseTo(BOLT_SPEED, 3);
  });

  it('miss more than they hit, even her holding still: most of a burst goes wide, past her', () => {
    const g = new Gunners(town), n = g.gunners[0];
    const t = still([n.pos[0] + 60, n.pos[1] + 30, n.pos[2]]);
    let hits = 0;
    for (let k = 0; k < 120 * 60; k++) if (g.step(t, DT)) hits++;
    expect(g.fired).toBeGreaterThan(BURST * 10);
    expect(hits).toBeGreaterThan(0);
    expect(hits / g.fired).toBeLessThan(0.35);
  });

  it('keeps firing at the same rate but hits much less often during executions', () => {
    const g = new Gunners(town), target = still([0, 70, 25]);
    steps(g, target, detectionTime(Math.hypot(25, 10 - MUZZLE)));
    const sample = (executing: boolean) => {
      target.executing = executing;
      const { fired, hits } = g;
      steps(g, target, 90, false);
      return { shots: g.fired - fired, hits: g.hits - hits };
    };
    const before = sample(false), during = sample(true), after = sample(false);
    expect(before.hits).toBeGreaterThan(10);
    expect(Math.abs(during.shots - before.shots)).toBeLessThanOrEqual(BURST);
    expect(during.hits).toBeLessThan(Math.min(before.hits, after.hits) * 0.25);
  });

  it('still counts a direct hit during an execution', () => {
    const g = new Gunners(town), target = still([0, 70, 25]);
    target.executing = true;
    g.bolts.push({ pos: [0, 70, 24], vel: [0, 0, BOLT_SPEED], life: 1 });
    expect(g.step(target, DT)).toEqual([0, 0, BOLT_SPEED]);
    expect(g.boltImpacts).toHaveLength(0);
  });

  it('mostly miss her if she keeps turning', () => {
    const g = new Gunners(town);
    const t: Target = { pos: [180, 140, 0], vel: [0, 0, 50], mode: 'flying' };
    let hits = 0;
    for (let k = 0; k < 120 * 30; k++) {
      if (g.step(t, DT)) hits++;
      // (Weaving: a hard turn one way then the other, and up and down, every second or so.)
      const a = k * DT, turn = 1.3 * Math.sign(Math.sin(a * 2.6)), c = Math.cos(turn * DT), s = Math.sin(turn * DT);
      t.vel = [t.vel[0] * c - t.vel[2] * s, 22 * Math.sin(a * 3.1), t.vel[0] * s + t.vel[2] * c];
      t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1] + t.vel[1] * DT, t.pos[2] + t.vel[2] * DT];
      // (Kept within reach of it.)
      const d = Math.hypot(t.pos[0], t.pos[2]);
      if (d > GUNNER_RANGE * 0.8) { const k2 = (GUNNER_RANGE * 0.8) / d; t.pos = [t.pos[0] * k2, t.pos[1], t.pos[2] * k2]; }
    }
    expect(g.fired).toBeGreaterThan(BURST * 6);
    expect(hits / g.fired).toBeLessThan(0.05);
  });

  it('shoot at her on her feet too, but not while she is down', () => {
    const onFoot = new Gunners(town);
    onFoot.gunners[0].pos[0] = 13.8; // A clear view of the ground from the edge.
    face([120, 1, 0], onFoot.gunners[0]);
    const hit = steps(onFoot, still([120, 1, 0], 'ground'), DETECTION_TIME + 6, false);
    expect(onFoot.fired).toBeGreaterThan(0);
    expect(hit).not.toBeNull();
    const down = new Gunners(town);
    down.gunners[0].pos[0] = 13.8;
    face([120, 1, 0], down.gunners[0]);
    steps(down, still([120, 1, 0], 'crashed'), DETECTION_TIME + 6, false);
    expect(down.fired).toBe(0);
  });

  it('do not shoot what they cannot see, or out of range', () => {
    const walled: World = { ...town, blocks: [...town.blocks, { kind: 'rock', min: [40, 0, -200], max: [50, 400, 200] }] };
    const g = new Gunners(walled, 1);
    steps(g, still([120, 100, 0]), 6, false);
    expect(g.fired).toBe(0);
    const far = new Gunners(town);
    steps(far, still([GUNNER_RANGE + 60, 100, 0]), 6, false);
    expect(far.fired).toBe(0);
  });

  it('a bolt stops at a building', () => {
    const walled: World = { ...town, blocks: [...town.blocks, { kind: 'rock', min: [140, 0, -80], max: [150, 400, 80] }] };
    const g = new Gunners(walled, 1);
    g.bolts.push({ pos: [20, 100, 0], vel: [BOLT_SPEED, 0, 0], life: 2 });
    const hit = steps(g, still([200, 100, 0], 'crashed'), 1.5, false);
    expect(hit).toBeNull();
    expect(g.bolts.length).toBe(0);
  });

  it('reports each surface once at the point of entry, including multiple hits in one step', () => {
    const g = new Gunners(town), target = still([90, 100, 0]);
    g.bolts.push(
      { pos: [15.5, 48, 3], vel: [-BOLT_SPEED, 0, 0], life: 1 },
      { pos: [1, 60.5, 3], vel: [60, -120, 0], life: 1 },
    );
    expect(g.step(target, DT)).toBeNull();
    expect(g.bolts).toHaveLength(0);
    expect(g.boltImpacts).toHaveLength(2);
    expect(g.boltImpacts).toContainEqual({ point: [15, 48, 3], normal: [1, 0, 0] });
    expect(g.boltImpacts).toContainEqual({ point: [1.25, 60, 3], normal: [0, 1, 0] });
    g.step(target, DT);
    expect(g.boltImpacts).toHaveLength(0);
  });

  it('distinguishes a ground strike from a bolt fading in open air or leaving the world', () => {
    const target = still([90, 100, 0]);
    const g = new Gunners(empty);
    g.bolts.push(
      { pos: [2, 0.5, 3], vel: [0, -BOLT_SPEED, 0], life: 1 },
      { pos: [2, 50, 3], vel: [0, -BOLT_SPEED, 0], life: DT },
    );
    g.step(target, DT);
    expect(g.bolts).toHaveLength(0);
    expect(g.boltImpacts).toEqual([{ point: [2, 0, 3], normal: [0, 1, 0] }]);
    g.reset();
    expect(g.boltImpacts).toHaveLength(0);
    const sky = new Gunners({ ...empty, bottom: -90 });
    sky.bolts.push({ pos: [2, -89.5, 3], vel: [0, -BOLT_SPEED, 0], life: 1 });
    sky.step(target, DT);
    expect(sky.bolts).toHaveLength(0);
    expect(sky.boltImpacts).toHaveLength(0);
  });

  it('she can take a few: the bolt that takes the last of her health is the one that knocks her down', () => {
    const f = flying(empty, [0, 3000, 0], [0, -10, 50]);
    run(f, 1);
    expect(f.health).toBe(1);
    expect(f.shot([BOLT_SPEED, 0, 0])).toBe(false);
    expect(f.mode).toBe('flying');
    expect(f.health).toBeCloseTo(1 - HIT_COST, 6);
    for (let k = 2; k < SHOTS; k++) expect(f.shot([BOLT_SPEED, 0, 0])).toBe(false);
    expect(f.shot([BOLT_SPEED, 0, 0])).toBe(true);
    expect(f.mode).toBe('crashed');
    expect(f.message).toBe('Shot down');
    // (Down, she isn't hit again.)
    const was = [...f.vel];
    expect(f.shot([0, 0, BOLT_SPEED])).toBe(false);
    expect(f.vel).toEqual(was);
    const g = flying(empty, [0, 3000, 0], [0, 0, 0]);
    (g as unknown as { mode: string }).mode = 'ground';
    for (let k = 0; k < SHOTS; k++) g.shot([BOLT_SPEED, 0, 0]);
    expect(g.mode).toBe('crashed');
    expect(g.message).toBe('Shot');
  });

  it('her health comes back when she is left alone a moment', () => {
    const f = flying(empty, [0, 5000, 0], [0, -10, 50]);
    f.shot([BOLT_SPEED, 0, 0]); f.shot([BOLT_SPEED, 0, 0]);
    const low = f.health;
    run(f, HEAL_AFTER * 0.8);
    expect(f.health).toBe(low);
    run(f, HEAL_AFTER * 0.2 + HEAL_TIME * 0.5);
    expect(f.health).toBeGreaterThan(low + 0.3);
    run(f, HEAL_TIME);
    expect(f.health).toBe(1);
    expect(f.mode).toBe('flying');
    // (And each hit starts the wait again.)
    f.shot([BOLT_SPEED, 0, 0]);
    run(f, HEAL_AFTER * 0.5);
    f.shot([BOLT_SPEED, 0, 0]);
    run(f, HEAL_AFTER * 0.8);
    expect(f.health).toBeCloseTo(1 - 2 * HIT_COST, 6);
  });

  it('and is whole again once she has come round from being knocked down', () => {
    const f = flying(empty, [0, 5000, 0], [0, -10, 50]);
    for (let k = 0; k < SHOTS; k++) f.shot([BOLT_SPEED, 0, 0]);
    expect(f.health).toBe(0);
    // (No body to tumble in a test: she's put back on her feet at the checkpoint.)
    run(f, 3);
    expect(f.mode).not.toBe('crashed');
    expect(f.health).toBe(1);
  });
});

describe('they are solid', () => {
  it('something inside one is pushed out of it, the short way', () => {
    const g = new Gunners(town), n = g.gunners[0];
    const hit = g.touching([n.pos[0] + 0.3, n.pos[1] + 0.9, n.pos[2]], 0.35, n.pos[1], 1.7)!;
    expect(hit.gunner).toBe(n);
    expect(hit.push[0]).toBeCloseTo(0.35 + GIRTH - 0.3, 5);
    expect(hit.push[1]).toBeCloseTo(0, 5);
    expect(g.touching([n.pos[0] + 2, n.pos[1] + 0.9, n.pos[2]], 0.35, n.pos[1], 1.7)).toBeNull();
    // (Over its head, or under its roof: not touching.)
    expect(g.touching([n.pos[0], n.pos[1] + 6, n.pos[2]], 0.35, n.pos[1] + 5, 1.7)).toBeNull();
    expect(g.touching([n.pos[0], n.pos[1] - 10, n.pos[2]], 0.35, n.pos[1] - 11, 1.7)).toBeNull();
  });

  it('from far off they are worse shots: they find her less often', () => {
    // (How often a bolt finds her holding still: near, and far.)
    const rate = (far: number) => {
      const g = new Gunners(town), n = g.gunners[0], t = still([n.pos[0], n.pos[1] + 40, n.pos[2] + far]);
      let hits = 0;
      for (let k = 0; k < 120 * 90; k++) if (g.step(t, DT)) hits++;
      expect(g.fired).toBeGreaterThan(BURST * 10);
      return hits / g.fired;
    };
    expect(rate(250)).toBeLessThan(rate(40) * 0.6);
  });

  it('flying into one knocks her down', () => {
    const f = flying(empty, [0, 3000, 0], [0, -10, 50]);
    f.knock('Flew into a gunner');
    expect(f.mode).toBe('crashed');
    expect(f.message).toBe('Flew into a gunner');
  });
});

describe('built to scale', () => {
  it('sight lines through the grid agree with trying every block', () => {
    const every = (a: Vec3, b: Vec3) => {
      if (a[1] < 0 || b[1] < 0) return true;
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      return world.blocks.some((k) => {
        let t0 = 0, t1 = 1;
        for (let c = 0; c < 3 && t0 <= t1; c++) {
          if (Math.abs(d[c]) < 1e-9) { if (a[c] < k.min[c] || a[c] > k.max[c]) t0 = 2; continue; }
          const u = (k.min[c] - a[c]) / d[c], v = (k.max[c] - a[c]) / d[c];
          t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
        }
        return t0 <= t1;
      });
    };
    let s = 5; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    let yes = 0;
    for (let i = 0; i < 3000; i++) {
      const a: Vec3 = [(rnd() - 0.5) * 6000, rnd() * 600, (rnd() - 0.5) * 6000];
      const b: Vec3 = [a[0] + (rnd() - 0.5) * 900, rnd() * 600, a[2] + (rnd() - 0.5) * 900];
      const want = every(a, b);
      expect(blocked(world, a, b)).toBe(want);
      if (want) yes++;
    }
    expect(yes).toBeGreaterThan(50);
  });

  it('with thousands of them over a huge city, a step only thinks about the few near her', () => {
    // (A city 30 km across: 10,000 buildings, a gunner on each.)
    const blocks: Block[] = [];
    for (let i = 0; i < 100; i++) for (let j = 0; j < 100; j++) blocks.push({ kind: 'rock', min: [i * 300 - 15000, 0, j * 300 - 15000], max: [i * 300 - 15000 + 20, 80, j * 300 - 15000 + 20] });
    const city: World = { ...empty, blocks, spawn: { pos: [1e6, 0, 1e6], yaw: 0 } };
    const g = new Gunners(city, 20000, 7, 10);
    expect(g.gunners.length).toBe(10000);
    const t: Target = { pos: [100, 150, 100], vel: [40, 0, 0], mode: 'flying' };
    g.step(t, DT);
    expect(g.awake.length).toBeLessThan(40);
    const t0 = performance.now();
    const seconds = 7; // Include recognition from the far side of the next block.
    steps(g, t, seconds);
    const each = (performance.now() - t0) / (seconds / DT);
    // (A step, bolts and all, in well under a tenth of a millisecond... allowing for a slow machine.)
    expect(each).toBeLessThan(0.5);
    expect(g.fired).toBeGreaterThan(0);
  });
});

describe('her melee', () => {
  const standing = () => {
    const f = new Flyer(town);
    f.pos = [0, 60 + f.hip, 0]; f.prevPos = [...f.pos]; f.vel = [0, 0, 0]; f.yaw = 0;
    (f as unknown as { mode: string }).mode = 'ground';
    return f;
  };
  it('a press is a strike that lands once, part-way through, in front of her', () => {
    const f = standing();
    f.step(keys({ melee: true }), DT);
    expect(f.attack?.move).toBe(0);
    let landed = 0, when = 0, t = DT;
    for (; f.attack; t += DT) { f.step(keys(), DT); if (f.strike) { landed++; when = t; expect(f.strike.dir[2]).toBeCloseTo(1, 5); } }
    expect(landed).toBe(1);
    expect(when).toBeCloseTo(ATTACKS[0].hits, 1);
    expect(t).toBeCloseTo(ATTACKS[0].time, 1);
  });

  it('scales a moving strike with stick input and keeps a standing swing in place', () => {
    const travel = (moveForward: number, moveRight = 0, tap = false) => {
      const f = standing();
      f.step(keys({ melee: true, moveForward, moveRight }), DT);
      run(f, 0.4, tap ? keys() : keys({ moveForward, moveRight }), f => !!f.strike);
      expect(f.strike).toBeTruthy();
      return Math.hypot(f.pos[0], f.pos[2]);
    };
    const forward = travel(1);
    expect(forward).toBeGreaterThan(1);
    expect(forward).toBeLessThan(1.3);
    expect(travel(1, 1)).toBeCloseTo(forward, 3);
    expect(travel(0.5)).toBeCloseTo(forward / 2, 3);
    expect(travel(1, 0, true)).toBeGreaterThan(0.15);
    expect(travel(0)).toBe(0);
    expect(travel(-1)).toBeCloseTo(forward, 3);
    expect(travel(0, 1)).toBeCloseTo(forward, 3);
  });

  it.each([[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]])(
    'steps and strikes in camera-relative direction (%s, %s)', (moveForward, moveRight) => {
      const f = standing(), cameraYaw = 0.7;
      const heading = cameraYaw - Math.atan2(moveRight, moveForward);
      for (let i = 0; i < 60 && !f.strike; i++) {
        f.step(keys({ moveForward, moveRight, cameraYaw, melee: i === 0 }), DT);
      }
      const x = Math.sin(heading), z = Math.cos(heading);
      expect(f.pos[0] * x + f.pos[2] * z).toBeGreaterThan(0.6);
      expect(f.pos[0] * z - f.pos[2] * x).toBeCloseTo(0, 4);
      expect(f.strike?.dir[0]).toBeCloseTo(x, 4);
      expect(f.strike?.dir[2]).toBeCloseTo(z, 4);
    });

  it('brakes into a planted F and never pulls her towards an out-of-reach target', () => {
    const f = standing(), crew = new Gunners(town);
    run(f, 0.3, keys({ forward: true }));
    const start = [...f.pos];
    f.opponents = crew;
    crew.gunners[0].pos = [1.2, 60, start[2] + 2.4];
    let hits = 0;
    for (let i = 0; i < 120; i++) {
      f.step(keys({ melee: i === 0 }), DT);
      expect(f.pos).toEqual(start);
      if (!f.strike) continue;
      hits++;
      const { at, dir, target } = f.strike;
      expect(dir[0]).toBeGreaterThan(0.4);
      expect(crew.hit(at, dir, REACH, target)).toBeNull();
    }
    expect(hits).toBe(1);
  });

  it('remembers a sideways tap released before the link and plants on the next neutral hit', () => {
    const f = standing(), contacts: number[] = [];
    for (let i = 0; i < 240; i++) {
      f.step(keys({ melee: i === 0 || i === 24 || i === 72, left: i === 24 }), DT);
      if (f.strike) contacts.push(f.pos[0]);
      if (!f.attack) break;
    }
    expect(contacts).toHaveLength(3);
    expect(contacts[0]).toBe(0);
    expect(contacts[1]).toBeGreaterThan(0.3);
    expect(contacts[2]).toBe(contacts[1]);
  });

  it.each([MELEE_RANGE, LUNGE_RANGE])('bursts towards a robot %s metres away and brakes before contact', distance => {
    const f = standing(), crew = new Gunners(town), n = crew.gunners[0];
    f.opponents = crew;
    n.pos = [distance * 0.8, 60, -distance * 0.6];
    let stopped = 0, elapsed = 0;
    for (let i = 0; i < 90 && !f.strike; i++) {
      f.step(keys({ melee: i === 0, left: i === 0, back: i === 0 }), DT);
      elapsed += DT;
      const travel = Math.hypot(f.pos[0], f.pos[2]);
      if (i === 11) expect(travel).toBeGreaterThan(0.85);
      expect(travel).toBeLessThanOrEqual(distance - 1.2 + 1e-5);
      if (travel && !Math.hypot(f.vel[0], f.vel[2])) stopped += DT;
    }
    expect(elapsed).toBeLessThan(distance === MELEE_RANGE ? 0.35 : 0.5);
    expect(stopped).toBeGreaterThan(0.04);
    expect(f.strike?.target).toBe(n);
    expect(crew.hit(f.strike!.at, f.strike!.dir, REACH, n)).toBe(n);
  });

  it('reserves the extra reach for an approach in the chosen direction', () => {
    const f = standing(), crew = new Gunners(town), n = crew.gunners[0];
    n.pos = [0, 60, LUNGE_RANGE];
    expect(crew.meleeTarget(f.pos, f.hip, 0)).toBeNull();
    expect(crew.meleeTarget(f.pos, f.hip, Math.PI / 3, true)).toBeNull();
    n.pos[2] += 0.01;
    expect(crew.meleeTarget(f.pos, f.hip, 0, true)).toBeNull();
  });

  it('holds striking distance on an aimed hit, then steps through with forward held', () => {
    const f = standing(), crew = new Gunners(town), n = crew.gunners[0];
    f.opponents = crew;
    n.pos = [0, 60, 1.8];
    f.step(keys({ forward: true, melee: true }), DT);
    run(f, 0.4, keys({ forward: true }), f => !!f.strike);
    expect(f.strike?.target).toBe(n);
    expect(n.pos[2] - f.pos[2]).toBeCloseTo(1.2, 2);
    expect(f.vel[2]).toBe(0);
    const plant = f.pos[2];
    run(f, 0.25, keys({ forward: true }));
    expect(f.pos[2] - plant).toBeGreaterThan(0.3);
  });

  it('turns into a close strike without advancing and hits the aimed opponent in a crowd', () => {
    const f = standing(), crew = new Gunners(broadRoof);
    f.opponents = crew;
    const [other, target, ...rest] = crew.gunners;
    for (const g of rest) g.down = 1;
    other.pos = [0, 60, 1];
    target.pos = [0.96, 60, 0.72];
    f.step(keys({ melee: true, left: true }), DT);
    expect(f.attack?.aim?.target).toBe(target);
    expect(f.yaw).toBeGreaterThan(0);
    expect(f.yaw).toBeLessThan(0.05);
    run(f, 1, keys(), f => !!f.strike);
    expect(f.pos).toEqual([0, 60 + f.hip, 0]);
    const s = f.strike!;
    expect(s.dir[0]).toBeCloseTo(0.8);
    expect(crew.hit(s.at, s.dir, REACH, s.target)).toBe(target);
    expect(other.hp).toBe(GUNNER_HP);
  });

  it('jumps into one ordinary kick on a retreating target, without a mark or an execution', () => {
    const f = standing(), crew = new Gunners(town), g = crew.gunners[0];
    f.opponents = crew;
    g.pos = [0.6 * MELEE_RANGE, 60, 0.8 * MELEE_RANGE];
    g.detection = 1; g.look = 0;
    let hits = 0;
    for (let i = 0; i < 150; i++) {
      f.step(keys({ melee: i === 0, jump: i === 0 }), DT);
      crew.step(f.gunnerTarget, DT);
      if (!f.strike) continue;
      const { at, dir, move, target, reach, blow } = f.strike;
      expect(AERIAL_ATTACKS[move].clip).toBe('jumpKick');
      expect(f.mode).toBe('air');
      expect(f.execution).toBeNull();
      expect(g.pinned).toBe(false);
      expect(target).toBe(g);
      expect(blow).toBe('kick');
      expect(crew.hit(at, dir, reach!, target, blow)).toBe(g);
      expect(g.knockback).toBeTruthy();
      hits++;
    }
    expect(hits).toBe(1);
    expect(g.hp).toBe(GUNNER_HP - 1);
    expect(f.jumpKick).toBeNull();
    expect(f.mode).toBe('ground');
    expect(f.chainCount).toBe(0);
  });

  it.each([0.08, 0.38, 0.72])('kicks once %s s into a jump without adding height or a second jump', delay => {
    const f = standing(), regular = standing();
    let hits = 0;
    for (let i = 0; i < 150; i++) {
      regular.step(keys({ jump: i === 0 }), DT);
      f.step(keys({ jump: i === 0, melee: i === Math.round(delay / DT) }), DT);
      expect(f.pos[1]).toBeCloseTo(regular.pos[1], 1);
      if (f.strike) {
        expect(f.mode).toBe('air');
        expect(AERIAL_ATTACKS[f.strike.move].clip).toBe('jumpKick');
        hits++;
      }
    }
    expect(hits).toBe(1);
    expect(f.mode).toBe('ground');
  });

  it('links a punch into a left jump kick and buffers a right hand on landing', () => {
    const f = standing(), hits: string[] = [];
    for (let i = 0; i < 240; i++) {
      const follow = f.jumpKick?.landed && !f.jumpKick.queued;
      f.step(keys({ melee: i === 0 || i === 25 || follow, jump: i === 25 }), DT);
      if (!f.strike) continue;
      hits.push(AERIAL_ATTACKS[f.strike.move].clip);
      if (f.jumpKick) expect(f.jumpKick.mirrored).toBe(true);
      else expect(f.mode).toBe('ground');
    }
    expect(hits).toEqual(['punch1', 'jumpKick', 'punch1']);
  });

  it('accepts F just before jump, and drops a cancelled windup without changing sides', () => {
    const f = standing();
    f.step(keys({ melee: true }), DT);
    run(f, 0.04);
    f.step(keys({ jump: true }), DT);
    expect(f.jumpKick?.mirrored).toBe(false);
    f.setNoclip(true);
    expect(f.jumpKick).toBeNull();
    f.setNoclip(false);
    run(f, 0.2);
    f.step(keys({ melee: true }), DT);
    expect(f.attack?.move).toBe(0);
  });

  it('closes on a gunner standing its ground, plants before contact and stops without sliding', () => {
    const f = standing(), crew = new Gunners(town), n = crew.gunners[0];
    f.opponents = crew;
    n.pos = [MELEE_RANGE * 0.6, 60, MELEE_RANGE * 0.8];
    n.detection = 1;
    n.look = 0;
    for (let k = 0; k < 120 && !f.strike; k++) {
      f.step(keys({ melee: k === 0, forward: k === 0 }), DT);
      crew.step(f.gunnerTarget, DT);
      expect(f.mode).toBe('ground');
      expect(f.execution).toBeNull();
      expect(n.pinned).toBe(false);
      expect(Math.hypot(f.pos[0] - f.prevPos[0], f.pos[2] - f.prevPos[2])).toBeLessThanOrEqual(18 * DT + 1e-6);
    }
    expect(Math.hypot(n.pos[0], n.pos[2])).toBeCloseTo(MELEE_RANGE, 1);
    expect(Math.hypot(f.pos[0], f.pos[2])).toBeCloseTo(MELEE_RANGE - 1.2, 1);
    expect(Math.hypot(n.pos[0] - f.pos[0], n.pos[2] - f.pos[2])).toBeCloseTo(1.2, 1);
    expect(f.vel).toEqual([0, 0, 0]);
    const s = f.strike!, at = [...f.pos];
    expect(crew.hit(s.at, s.dir, REACH, s.target)).toBe(n);
    expect(n.hp).toBe(GUNNER_HP - 1);
    run(f, 1);
    expect(f.pos).toEqual(at);
    expect(f.braking).toBe(false);
  });

  it('does not transfer a sneak kill to a different soldier caught by the swing', () => {
    const crew = new Gunners(broadRoof);
    const [marked, other] = crew.gunners;
    marked.pos = [0, 60, 4];
    other.pos = [0, 60, 1.3];
    marked.yaw = other.yaw = 0;
    expect(crew.hit([0, 61, 0], [0, 0, 1], REACH, marked, 'punch', true)).toBe(other);
    expect(other).toMatchObject({ hp: 2, lastHit: 'strike', down: 0 });
    expect(marked.hp).toBe(GUNNER_HP);
  });

  it('chooses again when a buffered strike starts after the first target goes down', () => {
    const f = standing(), crew = new Gunners(broadRoof);
    f.opponents = crew;
    const [first, next, ...rest] = crew.gunners;
    for (const g of rest) g.down = 2;
    first.pos = [0, 60, 1.1]; first.hp = 1;
    next.pos = [-2, 60, 1.5];
    f.step(keys({ melee: true }), DT);
    f.step(keys({ melee: true, forward: true }), DT);
    for (const target of [first, next]) {
      run(f, 1, keys(), f => !!f.strike);
      const s = f.strike!;
      expect(s.target).toBe(target);
      expect(crew.hit(s.at, s.dir, REACH, s.target)).toBe(target);
    }
    expect(f.strike?.move).toBe(1);
    expect(f.pos[0]).toBeLessThan(-0.8);
  });

  it('leaves a free swing alone for a target behind her, out of range, down or across a gap', () => {
    const f = standing(), crew = new Gunners(town), n = crew.gunners[0];
    f.opponents = crew;
    n.pos = [0, 60, -2];
    expect(crew.meleeTarget(f.pos, f.hip, f.yaw)).toBeNull();
    n.pos = [0, 60, MELEE_RANGE + 0.01];
    expect(crew.meleeTarget(f.pos, f.hip, f.yaw)).toBeNull();
    n.pos = [0, 60, 2]; n.down = 1;
    expect(crew.meleeTarget(f.pos, f.hip, f.yaw)).toBeNull();
    const split: World = { ...town, blocks: [
      { ...roof, max: [15, 60, 0.9] }, { ...roof, min: [-15, 0, 1.8] },
    ] };
    const overGap = new Gunners(split);
    for (const g of overGap.gunners) g.pos = [0, 60, 2.5];
    expect(overGap.gunners.length).toBeGreaterThan(0);
    expect(overGap.meleeTarget(f.pos, f.hip, 0, true)).toBeNull();
    f.opponents = overGap;
    f.step(keys({ melee: true }), DT);
    expect(f.attack?.aim).toBeUndefined();
    run(f, 1, keys(), f => !!f.strike);
    expect(f.strike?.move).toBe(0);
    expect(f.pos[2]).toBe(0);
  });

  it('neither lunges nor deals damage through a wall', () => {
    const wall: Block = { kind: 'rock', min: [-1, 60, 0.7], max: [1, 63, 0.9] };
    const w = { ...town, blocks: [...town.blocks] };
    const crew = new Gunners(w), f = standing();
    w.blocks.push(wall);
    crew.gunners[0].pos = [0, 60, 1.6];
    expect(crew.meleeTarget(f.pos, f.hip, 0)).toBeNull();
    expect(crew.meleeTarget(f.pos, f.hip, 0, true)).toBeNull();
    expect(crew.hit(f.pos, [0, 0, 1], REACH)).toBeNull();
  });

  it('pressed again and again, the strikes run into one another: the whole combo, each landing', () => {
    const f = standing();
    const moves: number[] = [];
    let landed = 0;
    for (let k = 0; k < 120 * 6; k++) {
      // (Mashing: a press every fifth of a second.)
      f.step(keys({ melee: k % 24 === 0 }), DT);
      if (f.attack && moves[moves.length - 1] !== f.attack.move) moves.push(f.attack.move);
      if (f.strike) landed++;
      if (moves.length >= ATTACKS.length && !f.attack) break;
    }
    expect(moves).toEqual(ATTACKS.map((_, i) => i));
    expect(landed).toBe(ATTACKS.length);
  });

  it('opens on the opposite side after three strikes and steps through the knockback on each follow-up', () => {
    const f = standing(), crew = new Gunners(town), g = crew.gunners[0];
    for (let i = 0; i < 240; i++) {
      f.step(keys({ melee: i === 0 || i === 24 || i === 72 }), DT);
      if (!f.attack) break;
    }
    f.opponents = crew;
    g.pos = [0, 60, 2.5]; g.look = 0;
    const contacts: string[] = [];
    for (let i = 0; i < 300 && !g.down; i++) {
      f.step(keys({ melee: i % 24 === 0, forward: i % 24 === 0 }), DT);
      crew.step(f.gunnerTarget, DT);
      if (!f.strike) continue;
      const { at, dir, target, blow, move } = f.strike;
      expect(target).toBe(g);
      expect(f.attack!.aim!.travel).toBeGreaterThan(0.5);
      contacts.push(ATTACKS[move].clip + '/' + f.attack!.aim!.lead);
      expect(crew.hit(at, dir, REACH, target, blow)).toBe(g);
    }
    expect(contacts).toEqual(['elbow/R', 'crescent/L', 'kick1/R']);
    expect(g.down).toBe(Infinity);
  });

  it('staggers on the first two punches, then hands the finishing kick to the ragdoll', () => {
    const f = standing(), crew = new Gunners(town), g = crew.gunners[0];
    f.opponents = crew;
    g.pos = [0, 60, 2.5]; g.look = 0;
    const contacts: number[] = [];
    for (let i = 0; i < 300 && !g.down; i++) {
      f.step(keys({ melee: i % 24 === 0, forward: i % 24 === 0 }), DT);
      crew.step(f.gunnerTarget, DT);
      if (!f.strike) continue;
      const { at, dir, target, blow } = f.strike;
      contacts.push(g.pos[2]);
      expect(crew.hit(at, dir, REACH, target, blow)).toBe(g);
      expect(g.pos[2]).toBe(contacts.at(-1));
    }
    expect(contacts).toHaveLength(3);
    for (const i of [1, 2]) expect(contacts[i] - contacts[i - 1]).toBeCloseTo(1.05);
    expect(g).toMatchObject({ hp: 0, down: Infinity, blow: 'kick', knockback: null });
    steps(crew, f.gunnerTarget, 1, false);
    expect(g.pos[2]).toBe(contacts[2]);
    expect(crew.killed).toBe(1);
  });

  it('stops a stagger at the edge and clears the motion on reset', () => {
    const crew = new Gunners(town), g = crew.gunners[0];
    g.pos = [13, 60, 0];
    crew.hit([12, 61, 0], [1, 0, 0], REACH, g, 'kick');
    steps(crew, still([12, 61, 0]), 0.15, false);
    expect(g.pos[0]).toBeGreaterThan(13);
    expect(g.pos[0]).toBeLessThan(roof.max[0] - GIRTH);
    expect(g.knockback).not.toBeNull();
    crew.reset();
    expect(g.knockback).toBeNull();
    expect(g.pos).toEqual([0, 60, 0]);
  });

  it('loses one point per hit and stays dead after the third until reset', () => {
    const g = new Gunners(town), n = g.gunners[0];
    const at: Vec3 = [n.pos[0], n.pos[1] + 1, n.pos[2] - 1.2], toward: Vec3 = [0, 0, 1];
    // (Not from behind her, or out of reach.)
    expect(g.hit(at, [0, 0, -1], REACH)).toBeNull();
    expect(g.hit([at[0], at[1], at[2] - 3], toward, REACH)).toBeNull();
    expect(g.hit(at, toward, REACH)).toBe(n);
    expect(n.hp).toBe(GUNNER_HP - 1);
    expect(n.reel).toBeGreaterThan(0);
    g.hit(at, toward, REACH);
    expect(n).toMatchObject({ hp: 1, down: 0 });
    g.hit(at, toward, REACH);
    expect(n).toMatchObject({ hp: 0, down: Infinity, reel: 0, knockback: null });
    expect(g.touching([n.pos[0], n.pos[1] + 0.9, n.pos[2]], 0.35, n.pos[1], 1.7)).toBeNull();
    expect(g.hit(at, toward, REACH)).toBeNull();
    steps(g, still([120, 100, 0]), DOWN + 6, false);
    expect(g.fired).toBe(0);
    expect(g.killed).toBe(1);
    expect(n).toMatchObject({ hp: 0, down: Infinity });
    expect(g.meleeTarget(at, 1, 0)).toBeNull();
    expect(g.executable(at, toward)).toBeNull();
    g.reset();
    expect(n).toMatchObject({ hp: GUNNER_HP, down: 0 });
    expect(g.killed).toBe(0);
  });

  it('a blow staggers it out of its aim', () => {
    const g = new Gunners(town), n = g.gunners[0];
    n.pos = [13.8, 60, 0];
    face([200, 90, 0], n);
    steps(g, still([200, 90, 0]), detectionTime(Math.hypot(200 - n.pos[0], 30 - MUZZLE)) + 0.6, false);
    expect(n.aim).toBeGreaterThan(0.3);
    g.hit([n.pos[0], n.pos[1] + 1, n.pos[2] - 1], [0, 0, 1], REACH);
    g.step(still([200, 90, 0]), DT);
    expect(n.aim).toBe(0);
    expect(g.fired).toBe(0);
  });
});
