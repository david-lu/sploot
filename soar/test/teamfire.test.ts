import { describe, expect, it } from 'vitest';
import { LAUNCHER, Mechs, PART_HP, REMEMBER, WARHEAD, partCentre, type Mech } from '../src/mech';
import {
  BLAST_CLEAR, BLAST_LETHAL, BLAST_RADIUS, GUNNER_DAMAGE, GUNNER_HP, Gunners, REEL, SHELL_BLAST, SHELL_RANGE,
  type Gunner, type Kind, type Target,
} from '../src/npcs';
import type { Block, Vec3, World } from '../src/world';
import { DT, empty } from './helpers';

const roof: Block = { kind: 'rock', min: [-35, 0, -35], max: [35, 60, 35] };
const broad: Block = { kind: 'rock', min: [-40, 0, -40], max: [40, 60, 40] };
/** A wall on the roof to stand behind. */
const wall: Block = { kind: 'rock', min: [14, 60, -3], max: [15, 64, 3] };
const town = (on = roof): World => ({ ...empty, blocks: [on], spawn: { pos: [5000, 0, 5000], yaw: 0 } });
const nowhere: Target = { pos: [0, -900, 0], vel: [0, 0, 0], mode: 'flying' };
const afoot = (x: number, z = 0): Target => ({ pos: [x, 60.9, z], vel: [0, 0, 0], mode: 'ground' });
const chest = (n: Gunner): Vec3 => [n.pos[0], n.pos[1] + 1.2, n.pos[2]];
const far = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The crew of the roof as these kinds at these places, on foot and awake to her. Any more of them stood down. */
function squad(kinds: Kind[], at: [number, number][], walled = false) {
  const world = town(), g = new Gunners(world), men = g.rooftops.get(roof)!;
  // (Put up after the crew is posted: a roof with something built on it is staffed differently.)
  if (walled) world.blocks.push(wall);
  men.forEach((n, i) => {
    if (i >= kinds.length) { g.kill(n, [0, 0, 0]); return; }
    n.kind = kinds[i]; n.jetpack = false; n.pos = [at[i][0], 60, at[i][1]]; n.detection = 1; n.look = 0; n.cool = 0;
  });
  return { g, men: men.slice(0, kinds.length) };
}
const place = (n: Gunner, x: number, z: number) => { n.pos = [x, 60, z]; n.goal = null; };

describe('blasts and their own side', () => {
  it('a rocket kills whoever of theirs is close to where it lands, staggers those further out, and spares those behind a wall', () => {
    const { g, men } = squad(['rocket', 'rifle', 'rifle', 'rifle'], [[-25, 0], [-25, 8], [-25, -8], [-32, 0]], true);
    const [rocket, a, b, c] = men, t = afoot(10);
    let at: Vec3 | null = null;
    for (let k = 0; k < 20 * 120 && !at; k++) {
      // Once it's on its way they come in round her: beside her, a few metres off, and behind the wall.
      if (g.launched) { place(a, 11.5, 0); place(b, 10, 6); place(c, 16, 0); }
      else expect(g.missiles).toHaveLength(0);
      g.step(t, DT);
      if (g.blasts.length) at = g.blasts[0].pos;
    }
    expect(at).not.toBeNull();
    expect(far(at!, t.pos)).toBeLessThan(3);
    expect(far(chest(a), at!)).toBeLessThan(BLAST_RADIUS * BLAST_LETHAL);
    expect(a.down).toBeGreaterThan(0);
    expect(a.lastHit).toBe('blast');
    const out = far(chest(b), at!);
    expect(out).toBeGreaterThan(BLAST_RADIUS * BLAST_LETHAL);
    expect(out).toBeLessThan(BLAST_RADIUS);
    expect(b).toMatchObject({ hp: GUNNER_HP - GUNNER_DAMAGE.shock, reel: REEL, down: 0, lastHit: 'shock' });
    // (Thrown back from it.)
    expect(b.knockback!.z).toBeGreaterThan(0);
    expect(far(chest(c), at!)).toBeLessThan(BLAST_RADIUS);
    expect(c).toMatchObject({ hp: GUNNER_HP, reel: 0, down: 0 });
    expect(rocket).toMatchObject({ hp: GUNNER_HP, down: 0 });
    expect(g.friendly).toBe(2);
  });

  it.each([['rocket', BLAST_RADIUS], ['grenadier', SHELL_BLAST]] as [Kind, number][])('a %s will not fire with her inside its own blast: it backs off first', (kind, radius) => {
    const { g, men: [n] } = squad([kind], [[0, 0]]), t = afoot(5);
    const sent = () => g.launched + g.shells.length;
    let first = -1, nearest = Infinity;
    for (let k = 0; k < 14 * 120; k++) {
      const before = sent();
      g.step(t, DT);
      if (first < 0 && sent() > before) {
        first = k * DT;
        expect(far(n.pos, t.pos)).toBeGreaterThanOrEqual(radius * BLAST_CLEAR - 0.9);
      }
      if (first >= 0) nearest = Math.min(nearest, far(n.pos, t.pos));
      expect(n.down).toBe(0);
    }
    // It had five metres to make up at a backward walk before the first round went.
    expect(first).toBeGreaterThan(1.5);
    expect(nearest).toBeGreaterThan(radius);
    expect(n.hp).toBe(GUNNER_HP);
    expect(g.friendly).toBe(0);
    // Facing her the whole way.
    expect(Math.cos(n.yaw - Math.atan2(t.pos[0] - n.pos[0], t.pos[2] - n.pos[2]))).toBeGreaterThan(0.9);
  });

  it.each([['rocket', BLAST_RADIUS], ['grenadier', SHELL_BLAST]] as [Kind, number][])('a %s holds its fire while one of its own is beside her', (kind, radius) => {
    const off = Math.min(30, SHELL_RANGE - 6);
    const { g, men: [, friend] } = squad([kind, 'blade'], [[10 - off, 0], [12, 0]]), t = afoot(10);
    const sent = () => g.launched + g.shells.length;
    for (let k = 0; k < 8 * 120; k++) {
      // (Kept where it is: beside her, where the round would land.)
      place(friend, 12, 0);
      g.step(t, DT);
      expect(sent()).toBe(0);
    }
    expect(far(friend.pos, t.pos)).toBeLessThan(radius * BLAST_CLEAR);
    // With the friend gone it fires.
    g.kill(friend, [0, 0, 0]);
    for (let k = 0; k < 8 * 120 && !sent(); k++) g.step(t, DT);
    expect(sent()).toBeGreaterThan(0);
  });
});

describe('bolts and their own side', () => {
  it('a bolt that finds one of theirs hurts it and stops there, and a beam kills it', () => {
    for (const beam of [false, true]) {
      const { g, men: [rear, friend] } = squad(['rifle', 'rifle'], [[-20, 0], [-5, 0]]);
      rear.detection = friend.detection = 0;
      g.step(nowhere, DT);
      place(rear, -20, 0); place(friend, -5, 0);
      g.bolts.push({ pos: [-20, 61.3, 0], vel: [240, 0, 0], life: 1, by: rear, ...(beam ? { beam: { owner: rear, from: [-20, 61.3, 0], to: [-20, 61.3, 0], age: 0, live: true } } : {}) });
      for (let k = 0; k < 30 && g.bolts.length; k++) g.step(nowhere, DT);
      expect(g.bolts).toHaveLength(0);
      expect(g.friendly).toBe(1);
      expect(rear).toMatchObject({ hp: GUNNER_HP, down: 0 });
      if (beam) expect(friend.down).toBeGreaterThan(0);
      else expect(friend).toMatchObject({ hp: GUNNER_HP - GUNNER_DAMAGE.bolt, reel: REEL, down: 0, lastHit: 'bolt' });
    }
  });

  it.each(['rifle', 'shotgun', 'marksman'] as Kind[])('a %s does not fire through one of its own, and does once the line is clear', kind => {
    const { g, men: [rear, friend] } = squad([kind, 'blade'], [[-12, 0], [0, 0]]), t = afoot(10);
    const mine = () => g.bolts.filter(b => b.by === rear).length;
    let fired = 0;
    for (let k = 0; k < 8 * 120; k++) {
      // (Held in the line between them, whatever it would rather be doing.)
      place(friend, 0, 0); friend.swing = null;
      const before = mine();
      g.step(t, DT);
      fired += Math.max(0, mine() - before);
    }
    expect(fired).toBe(0);
    expect(friend).toMatchObject({ hp: GUNNER_HP, down: 0 });
    expect(g.friendly).toBe(0);
    g.kill(friend, [0, 0, 0]);
    for (let k = 0; k < 8 * 120; k++) { const before = mine(); g.step(t, DT); fired += Math.max(0, mine() - before); }
    expect(fired).toBeGreaterThan(0);
  });

  it('a crew in a firefight around her does not shoot itself up', () => {
    // Four rifles in a ring round her, each with another straight across.
    const { g, men } = squad(['rifle', 'rifle', 'rifle', 'rifle'], [[-9, 0], [9, 0], [0, -9], [0, 9]]), t = afoot(0);
    for (let k = 0; k < 20 * 120; k++) g.step(t, DT);
    expect(g.fired).toBeGreaterThan(12);
    expect(g.friendly).toBe(0);
    for (const n of men) expect(n).toMatchObject({ hp: GUNNER_HP, down: 0 });
  });
});

describe('the mech and blasts', () => {
  const big = town(broad);
  function alone() {
    const g = new Gunners(big), mechs = new Mechs(g, 1);
    for (const o of g.gunners) g.kill(o, [0, 0, 0]);
    const tick = (t: Target, seconds = DT) => { for (let k = 0; k < Math.round(seconds / DT); k++) { g.step(t, DT); mechs.step(t, DT); } };
    tick(nowhere, 0.6);
    return { g, mechs, m: mechs.mechs[0], tick };
  }
  const wake = (m: Mech) => { m.detection = 1; m.hostile = true; };

  it('a blast against one of its parts costs that part a point, and its head only once the arms are gone', () => {
    const { g, mechs, m } = alone();
    const boom = (pos: Vec3, size?: number) => { g.step(nowhere, DT); g.blasts.push({ pos, direct: false, hurt: 0, push: [0, 0, 0], size }); mechs.step(nowhere, DT); };
    const arm = partCentre(m, 'armL'), head = partCentre(m, 'head');
    boom([arm[0], arm[1], arm[2]]);
    expect(m.parts.armL.hp).toBe(PART_HP.armL - 1);
    expect(m.parts.armR.hp).toBe(PART_HP.armR);
    // Out of reach of anything.
    boom([arm[0] + 40, arm[1], arm[2]]);
    expect(m.parts.armL.hp).toBe(PART_HP.armL - 1);
    // Over the head, the armour holds: an arm takes it if it's near enough, the head never.
    boom([head[0], head[1] + 2.5, head[2]]);
    expect(m.parts.head.hp).toBe(PART_HP.head);
    for (const part of ['armL', 'armR'] as const) while (m.parts[part].hp) mechs.damage(m, part, partCentre(m, part));
    boom([head[0], head[1] + 2.5, head[2]]);
    expect(m.parts.head.hp).toBe(PART_HP.head - 1);
  });

  it('holds a burst while one of the crew is where its missiles would land', () => {
    const g = new Gunners(big), mechs = new Mechs(g, 1), crew = g.rooftops.get(broad)!;
    for (const o of crew.slice(1)) g.kill(o, [0, 0, 0]);
    const friend = crew[0];
    friend.kind = 'blade'; friend.jetpack = false;
    const tick = (t: Target, seconds: number) => { for (let k = 0; k < Math.round(seconds / DT); k++) { place(friend, t.pos[0] + 2, t.pos[2]); friend.swing = null; g.step(t, DT); mechs.step(t, DT); } };
    tick(nowhere, 0.6);
    const m = mechs.mechs[0];
    const t: Target = { pos: [m.pos[0] + Math.sin(m.yaw) * 22, 60.9, m.pos[2] + Math.cos(m.yaw) * 22], vel: [0, 0, 0], mode: 'ground' };
    wake(m);
    tick(t, LAUNCHER.lock + 4);
    expect(m.hostile).toBe(true);
    expect(g.launched).toBe(0);
    expect(far([friend.pos[0], 60.9, friend.pos[2]], t.pos)).toBeLessThan(WARHEAD.blast * BLAST_LETHAL + 1);
    g.kill(friend, [0, 0, 0]);
    for (let k = 0; k < 6 * 120 && !g.launched; k++) { g.step(t, DT); mechs.step(t, DT); }
    expect(g.launched).toBeGreaterThan(0);
  });

  it('keeps after her for half a minute with nothing in sight', () => {
    const { m, tick } = alone();
    const t: Target = { pos: [m.pos[0] + Math.sin(m.yaw) * 25, 70, m.pos[2] + Math.cos(m.yaw) * 25], vel: [0, 0, 0], mode: 'flying' };
    wake(m);
    tick(t, 2);
    expect(m.lastSeen).not.toBeNull();
    tick(nowhere, REMEMBER - 2);
    expect(m.hostile).toBe(true);
    expect(m.lastSeen).not.toBeNull();
    tick(nowhere, 4);
    expect(m).toMatchObject({ hostile: false, lastSeen: null });
  });
});
