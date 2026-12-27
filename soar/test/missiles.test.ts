import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { BLAST_RADIUS, Gunners, LOCK_TIME, MISSILE_COST, MISSILE_FUEL, MISSILE_PACE, MISSILE_RADIUS, MISSILE_SLOWEST, MISSILE_TRACK_TIME, ROCKET_EVERY, detectionTime, type Target } from '../src/npcs';
import type { Block, World } from '../src/world';
import { DT, empty, world } from './helpers';

/** One building with a flat roof, in an empty world, its gunner given a launcher. */
const roof: Block = { kind: 'rock', min: [-15, 0, -15], max: [15, 60, 15] };
const town: World = { ...empty, blocks: [roof], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
const rocket = () => { const g = new Gunners(town); g.gunners[0].kind = 'rocket'; return g; };
/** Turn it to look at her: it only notices her in front of it. */
const face = (g: Gunners, at: readonly number[]) => { const n = g.gunners[0]; n.yaw = n.face = Math.atan2(at[0] - n.pos[0], at[2] - n.pos[2]); n.turn = 0; n.wait = 10; };

describe('the missile soldiers', () => {
  it('are one in every few of them, by turns with the grenadiers', () => {
    const g = new Gunners(world), n = g.gunners.filter((x) => x.kind === 'rocket').length;
    const heavy = g.gunners.filter((x) => x.kind === 'rocket' || x.kind === 'grenadier').length;
    expect(heavy).toBe(Math.floor(g.gunners.length / ROCKET_EVERY));
    expect(n).toBe(Math.ceil(heavy / 2));
  });

  it('lock on, then fire one missile, and no other while that one is in the air', () => {
    const g = rocket(), c = g.gunners[0].pos;
    // (Standing off, high, in sight, far enough that the missile takes a while to get there.)
    const t: Target = { pos: [c[0] + 200, c[1] + 60, c[2]], vel: [0, 0, 0], mode: 'flying' };
    face(g, t.pos);
    const distance = new Vector3(...t.pos).distanceTo(new Vector3(...g.muzzle(g.gunners[0])));
    for (let k = 0; k < Math.ceil(detectionTime(distance) / DT) - 1; k++) g.step(t, DT);
    expect(g.gunners[0]).toMatchObject({ hostile: false, aim: 0 });
    for (let k = 0; k < Math.round((LOCK_TIME * 0.8) / DT); k++) g.step(t, DT);
    expect(g.gunners[0]).toMatchObject({ hostile: true, detection: 1 });
    expect(g.missiles.length).toBe(0);
    let most = 0;
    for (let k = 0; k < Math.round(1.5 / DT); k++) { g.step(t, DT); most = Math.max(most, g.missiles.length); }
    expect(g.launched).toBe(1);
    expect(g.gunners[0]).toMatchObject({ hostile: true, detection: 1, aim: 0 });
    expect(most).toBe(1);
    expect(g.bolts.length).toBe(0);
  });

  it('keeps firing during an execution even when the marked robot has this role', () => {
    const g = rocket(), n = g.gunners[0];
    const t: Target = { pos: [0, 80, 40], vel: [0, 0, 0], mode: 'flying', executing: true };
    n.detection = 1;
    n.aim = 0.99;
    n.cool = 0;
    g.pin(n);
    for (let k = 0; k < 12; k++) g.step(t, DT);
    expect(g.launched).toBe(1);
    expect(g.missiles).toHaveLength(1);
  });

  it('chases her round and goes off on her, costing her a good deal', () => {
    const g = rocket(), c = g.gunners[0].pos;
    // (Flying past, level, a long way off, slowly: in a straight line, it gets her.)
    const t: Target = { pos: [c[0] + 150, c[1] + 50, c[2] - 100], vel: [0, 0, 15], mode: 'flying' };
    face(g, t.pos);
    let blast = null;
    for (let k = 0; k < Math.round(18 / DT) && !blast; k++) {
      g.step(t, DT);
      t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1], t.pos[2] + t.vel[2] * DT];
      blast = g.blasts[0] ?? null;
    }
    expect(blast).not.toBeNull();
    expect(blast!.direct).toBe(true);
    expect(blast!.hurt).toBe(MISSILE_COST);
    expect(g.gunners[0].missile).toBeNull();
  });

  it('flies about as fast as she does, and turns wider than she can', () => {
    const g = rocket(), c = g.gunners[0].pos;
    // (Her gliding past, well off, at a wingsuit's pace.)
    const t: Target = { pos: [c[0] + 180, c[1] + 70, c[2] - 120], vel: [0, -12, 50], mode: 'flying' };
    for (let k = 0; k < 2000 && !g.missiles.length; k++) g.step(t, DT);
    expect(g.missiles.length).toBe(1);
    const m = g.missiles[0];
    let turned = 0;
    for (let k = 0; k < Math.round(6 / DT) && g.missiles.length; k++) {
      const v0 = [...m.vel];
      g.step(t, DT);
      t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1] + t.vel[1] * DT, t.pos[2] + t.vel[2] * DT];
      const v1 = m.vel, cos = (v0[0] * v1[0] + v0[1] * v1[1] + v0[2] * v1[2]) / (Math.hypot(...v0) * Math.hypot(...v1));
      turned = Math.max(turned, Math.acos(Math.min(1, cos)) / DT / Math.hypot(...v1));
    }
    expect(Math.hypot(...m.vel)).toBeGreaterThan(Math.hypot(...t.vel) * 0.9);
    expect(Math.hypot(...m.vel)).toBeLessThan(Math.hypot(...t.vel) * MISSILE_PACE * 1.05);
    // (Its sharpest turn: no tighter than its radius.)
    expect(1 / turned).toBeGreaterThan(MISSILE_RADIUS * 0.98);
  });

  it('carries the last turn through the end of tracking even if she reverses direction', () => {
    const g = rocket();
    const t: Target = { pos: [240, 140, 0], vel: [0, 0, 0], mode: 'flying' };
    for (let k = 0; k < 2000 && !g.missiles.length; k++) g.step(t, DT);
    const m = g.missiles[0];
    const previous = new Vector3();
    while (g.missiles[0] === m && m.age + DT < MISSILE_TRACK_TIME) {
      // Start a sideways turn just before the arrow fades.
      if (m.age >= MISSILE_TRACK_TIME - 0.2) t.vel[2] = 50;
      previous.set(...m.vel);
      g.step(t, DT);
      t.pos[2] += t.vel[2] * DT;
    }
    const last = new Vector3(...m.vel);
    const axis = new Vector3().crossVectors(previous, last).normalize();
    const rate = previous.angleTo(last) / DT;
    expect(rate).toBeGreaterThan(0.1);

    const position = new Vector3(...m.pos);
    t.vel = [0, 0, -70];
    for (let k = 1; k <= Math.round(2 / DT); k++) {
      g.step(t, DT);
      t.pos[2] += t.vel[2] * DT;
      const expected = last.clone().applyAxisAngle(axis, rate * k * DT);
      position.addScaledVector(expected, DT);
      expect(new Vector3(...m.vel).distanceTo(expected)).toBeLessThan(1e-6);
    }
    expect(g.missiles[0]).toBe(m);
    expect(new Vector3(...m.pos).distanceTo(position)).toBeLessThan(1e-6);
  });

  it('continues straight at the same speed if it was not turning when tracking ended', () => {
    const g = rocket();
    const t: Target = { pos: [240, 140, 0], vel: [0, 0, 0], mode: 'flying' };
    for (let k = 0; k < 2000 && !g.missiles.length; k++) g.step(t, DT);
    const m = g.missiles[0];
    for (let k = 0; k < Math.ceil(MISSILE_TRACK_TIME / DT); k++) g.step(t, DT);
    const from = [...m.pos], velocity = [...m.vel];
    t.vel = [0, 0, 70];
    for (let k = 0; k < Math.round(3 / DT); k++) { g.step(t, DT); t.pos[2] += t.vel[2] * DT; }
    expect(g.missiles[0]).toBe(m);
    for (let i = 0; i < 3; i++) expect(m.pos[i]).toBeCloseTo(from[i] + velocity[i] * 3, 5);
    for (let k = 0; k < Math.ceil(MISSILE_FUEL / DT) && g.missiles.length; k++) g.step(t, DT);
    expect(m.age).toBeCloseTo(MISSILE_FUEL, 1);
    expect(g.gunners[0].missile).toBeNull();
  });

  it('never slower than its slowest, even after one on foot', () => {
    const g = rocket(), c = g.gunners[0].pos;
    const t: Target = { pos: [c[0] + 200, c[1] + 60, c[2]], vel: [0, 0, 0], mode: 'flying' };
    for (let k = 0; k < 2000 && !g.missiles.length; k++) g.step(t, DT);
    expect(g.missiles.length).toBe(1);
    for (let k = 0; k < Math.round(2.5 / DT) && g.missiles.length; k++) g.step(t, DT);
    if (g.missiles.length) expect(Math.hypot(...g.missiles[0].vel)).toBeCloseTo(MISSILE_SLOWEST, 0);
  });

  it('flies on with her down, and goes off when it meets something solid, harmlessly', () => {
    const g = rocket(), c = g.gunners[0].pos;
    const t: Target = { pos: [c[0] + 60, c[1] - 55, c[2]], vel: [0, 0, 0], mode: 'flying' };
    c[0] = 13.8; // The roof edge would hide her from the middle.
    for (let k = 0; k < 2000 && !g.missiles.length; k++) g.step(t, DT);
    expect(g.missiles.length).toBe(1);
    for (let k = 0; k < Math.round(0.4 / DT); k++) g.step(t, DT);
    t.mode = 'crashed';
    let blast = null;
    for (let k = 0; k < Math.round((MISSILE_FUEL + 1) / DT) && !blast; k++) { g.step(t, DT); blast = g.blasts[0] ?? null; }
    expect(blast).not.toBeNull();
    expect(blast!.hurt).toBe(0);
  });

  it('a blast reaches a few metres, less the further off', () => {
    const g = rocket(), c = g.gunners[0].pos;
    // (Standing on the ground a little way off the building: the missile dives at her, and goes off on her or the ground by her.)
    const t: Target = { pos: [roof.max[0] + 120, 1, c[2]], vel: [0, 0, 0], mode: 'ground' };
    c[0] = 13.8;
    let blast = null;
    for (let k = 0; k < Math.round(20 / DT) && !blast; k++) { g.step(t, DT); blast = g.blasts[0] ?? null; }
    expect(blast).not.toBeNull();
    const d = Math.hypot(blast!.pos[0] - t.pos[0], blast!.pos[1] - t.pos[1], blast!.pos[2] - t.pos[2]);
    if (blast!.direct) expect(blast!.hurt).toBe(MISSILE_COST);
    else { expect(blast!.hurt > 0).toBe(d < BLAST_RADIUS); expect(blast!.hurt).toBeLessThan(MISSILE_COST); }
  });

  it('a wall between shields her, even when it goes off on the wall right in front of her', () => {
    // (A thin wall well away from the building, her just behind it, and a missile flying straight into it.)
    const wall: Block = { kind: 'rock', min: [500, 0, -20], max: [500.3, 40, 20] };
    const g = new Gunners({ ...town, blocks: [roof, wall] });
    const t: Target = { pos: [501.2, 10, 0], vel: [0, 0, 0], mode: 'flying' };
    const owner = { missile: null, cool: 0 };
    g.missiles.push({ pos: [494, 10, 0], vel: [15, 0, 0], turn: [0, 0, 0], age: MISSILE_TRACK_TIME + 0.1, owner });
    let blast = null;
    for (let k = 0; k < Math.round(2 / DT) && !blast; k++) { g.step(t, DT); blast = g.blasts[0] ?? null; }
    expect(blast).not.toBeNull();
    expect(blast!.pos[0]).toBeLessThan(wall.min[0]);
    expect(blast!.direct).toBe(false);
    expect(blast!.hurt).toBe(0);
  });
});
