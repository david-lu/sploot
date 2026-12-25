import { describe, expect, it } from 'vitest';
import { AIM_TURN, BOXES, CANNON, KNEEL, MECH_GIRTH, MUZZLE, Mechs, PARTS, PART_HP, POD, STAGGER, STOMP, TURN, TWIST, WALKER, armoured, kneeling, partCentre, type Mech, type PartName } from '../src/mech';
import { Gunners, RADIO_DELAY, type Target } from '../src/npcs';
import type { Block, Vec3, World } from '../src/world';
import { DT, empty } from './helpers';

const roof: Block = { kind: 'rock', min: [-40, 0, -40], max: [40, 60, 40] };
const town: World = { ...empty, blocks: [roof], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
const nowhere: Target = { pos: [0, -900, 0], vel: [0, 0, 0], mode: 'flying' };
const hover = (x: number, y = 70, z = 0): Target => ({ pos: [x, y, z], vel: [0, 0, 0], mode: 'flying' });

/** A mech on a roof with its crew stood down, so whatever is fired is the mech's. */
function alone(world = town) {
  const g = new Gunners(world), mechs = new Mechs(g, 1);
  for (const o of g.gunners) g.kill(o, [0, 0, 0]);
  const tick = (t: Target, seconds = DT) => { for (let k = 0; k < Math.round(seconds / DT); k++) { g.step(t, DT); mechs.step(t, DT); } };
  tick(nowhere, 0.6);
  const m = mechs.mechs[0];
  return { g, mechs, m, tick };
}
const wake = (m: Mech) => { m.detection = 1; m.hostile = true; };
const smash = (mechs: Mechs, m: Mech, part: PartName) => { let last; for (let i = 0; i < PART_HP[part]; i++) last = mechs.damage(m, part, partCentre(m, part)); return last!; };

describe('the mech on its roof', () => {
  it('is set down where it fits, clear of the crew, and keeps to the roof on its rounds', () => {
    const g = new Gunners(town), mechs = new Mechs(g, 1);
    expect(mechs.mechs).toHaveLength(1);
    const m = mechs.mechs[0];
    expect(m.placed).toBe(false);
    let far = 0, walked = false;
    for (let k = 0; k < 40 * 120; k++) {
      g.step(nowhere, DT); mechs.step(nowhere, DT);
      if (!m.placed) continue;
      far = Math.max(far, Math.hypot(m.pos[0] - m.home[0], m.pos[2] - m.home[2]));
      walked ||= m.moving;
      expect(m.pos[1]).toBe(60);
      expect(Math.max(Math.abs(m.pos[0]), Math.abs(m.pos[2]))).toBeLessThan(40 - MECH_GIRTH);
      // Its own grid has a cell wherever it stands.
      expect(mechs.nav!.at(m.pos[0], m.pos[1], m.pos[2], undefined, undefined, false)).toBeGreaterThanOrEqual(0);
    }
    expect(m.placed).toBe(true);
    for (const o of g.gunners) expect(Math.hypot(o.roofStart[0] - m.home[0], o.roofStart[2] - m.home[2])).toBeGreaterThan(4);
    expect(walked).toBe(true);
    expect(far).toBeGreaterThan(1.5);
    expect(far).toBeLessThan(12);
    expect(WALKER.leapAcross + WALKER.dropAcross).toBe(0);
  });

  it('goes only on roofs broad enough, one in every few', () => {
    const blocks: Block[] = [];
    for (let i = 0; i < 8; i++) blocks.push({ kind: 'rock', min: [i * 200, 0, 0], max: [i * 200 + 80, 60, 80] });
    for (let i = 0; i < 6; i++) blocks.push({ kind: 'rock', min: [i * 200, 0, 400], max: [i * 200 + 28, 60, 428] });
    const g = new Gunners({ ...empty, blocks, spawn: { pos: [9000, 0, 9000], yaw: 0 } });
    const mechs = new Mechs(g);
    expect(mechs.mechs).toHaveLength(2);
    for (const m of mechs.mechs) expect(m.block.max[0] - m.block.min[0]).toBe(80);
  });

  it('walks round what it is too tall to pass under', () => {
    // A beam across the roof, three metres up: the soldiers walk under it, and it can't.
    const beam: Block = { kind: 'rock', min: [-12, 63.05, -1], max: [12, 66, 1] };
    const g = new Gunners({ ...town, blocks: [roof, beam] }), mechs = new Mechs(g, 1);
    for (const o of g.gunners) g.kill(o, [0, 0, 0]);
    for (let k = 0; k < 120; k++) { g.step(nowhere, DT); mechs.step(nowhere, DT); }
    const m = mechs.mechs[0];
    expect(m.placed).toBe(true);
    m.pos = [0, 60, -9]; m.home = [...m.pos]; m.wait = 1e9;
    m.goal = [0, 9]; m.route = null; m.plan = null;
    let widest = 0;
    for (let k = 0; k < 40 * 120 && m.goal; k++) {
      g.step(nowhere, DT); mechs.step(nowhere, DT);
      widest = Math.max(widest, Math.abs(m.pos[0]));
      // Never under the beam.
      if (Math.abs(m.pos[0]) < 12) expect(Math.abs(m.pos[2])).toBeGreaterThan(1 + MECH_GIRTH - 0.6);
    }
    expect(Math.hypot(m.pos[0], m.pos[2] - 9)).toBeLessThan(3.5);
    expect(widest).toBeGreaterThan(12);
    // The soldiers' grid has floor under the beam. Its own doesn't.
    g.nav!.at(0, 60, 0); g.nav!.settle();
    expect(g.nav!.at(0, 60, 0)).toBeGreaterThanOrEqual(0);
    expect(mechs.nav!.at(0, 60, 0, undefined, undefined, false)).toBe(-1);
  });
});

describe('its weapons', () => {
  it('turns its hull on her, then fires the cannon in bursts and seekers in pairs', () => {
    const { g, m, tick } = alone(), t = hover(m.pos[0] + 70, 75, m.pos[2]);
    wake(m);
    let bolts = 0, most = 0;
    const launchedAt: number[] = [];
    // (It has a quarter turn to make first, and that takes it a while. Then to the end of whatever it's part-way through.)
    for (let k = 0; k < 16 * 120 || m.cannon.burst > 0 || m.pod.left > 0; k++) {
      const before = g.missiles.length;
      tick(t);
      if (g.shots.length) { bolts += g.shots.length; for (const b of g.bolts) expect(b.cost).toBe(CANNON.cost); }
      if (g.missiles.length > before) launchedAt.push(k * DT);
      most = Math.max(most, g.missiles.length);
    }
    expect(m.sees).toBe(true);
    expect(Math.abs(Math.atan2(Math.sin(m.aim - Math.PI / 2), Math.cos(m.aim - Math.PI / 2)))).toBeLessThan(0.1);
    expect(m.pitch).toBeGreaterThan(0);
    expect(bolts % CANNON.burst).toBe(0);
    expect(bolts).toBeGreaterThanOrEqual(2 * CANNON.burst);
    expect(launchedAt.length).toBeGreaterThanOrEqual(POD.salvo);
    expect(launchedAt.length % POD.salvo).toBe(0);
    expect(launchedAt[1] - launchedAt[0]).toBeCloseTo(POD.gap, 1);
    expect(launchedAt[0]).toBeGreaterThan(POD.lock - 0.2);
    expect(most).toBeGreaterThanOrEqual(POD.salvo);
  });

  it('comes about slowly: nothing is fired until the hull is on her, and she can keep behind it on foot', () => {
    // Straight behind it. Half a turn at its pace before the first slug.
    const a = alone(), behind = hover(a.m.pos[0] - Math.sin(a.m.aim) * 70, 75, a.m.pos[2] - Math.cos(a.m.aim) * 70);
    wake(a.m);
    let first = -1;
    for (let k = 0; k < 14 * 120 && first < 0; k++) { a.tick(behind); if (a.g.shots.length) first = k * DT; }
    expect(first).toBeGreaterThan((Math.PI - 0.2) / Math.max(TURN, AIM_TURN));
    // The hull never gets far ahead of the feet.
    expect(Math.abs(Math.atan2(Math.sin(a.m.aim - a.m.yaw), Math.cos(a.m.aim - a.m.yaw)))).toBeLessThanOrEqual(TWIST + 1e-6);

    // Running round it 9 m out at a sprint, she is always ahead of where it points.
    const b = alone(), pace = 7, r = 9, heading = b.m.aim;
    wake(b.m);
    let fired = 0, widest = 0;
    for (let k = 0; k < 12 * 120; k++) {
      const at = heading + Math.PI + (pace / r) * k * DT;
      b.tick({ pos: [b.m.pos[0] + Math.sin(at) * r, 60.9, b.m.pos[2] + Math.cos(at) * r], vel: [Math.cos(at) * pace, 0, -Math.sin(at) * pace], mode: 'ground' });
      fired += b.g.shots.length + b.g.launches.length;
      widest = Math.max(widest, Math.abs(Math.atan2(Math.sin(b.m.aim - b.m.yaw), Math.cos(b.m.aim - b.m.yaw))));
    }
    expect(fired).toBe(0);
    expect(widest).toBeLessThanOrEqual(TWIST + 1e-6);
  });

  it('takes time to make her out, and tells the other crews when it has', () => {
    const other: Block = { kind: 'rock', min: [110, 0, -30], max: [170, 60, 30] };
    const screen: Block = { kind: 'rock', min: [100, 0, -40], max: [102, 90, 40] };
    const g = new Gunners({ ...town, blocks: [roof, other, screen] }), mechs = new Mechs(g, 1);
    const m = mechs.mechs.find(x => x.block === roof)!;
    for (const o of g.rooftops.get(roof)!) g.kill(o, [0, 0, 0]);
    const t = hover(60, 70);
    let hostileAt = -1, heardAt = -1;
    for (let k = 0; k < 10 * 120; k++) {
      g.step(t, DT); mechs.step(t, DT);
      if (hostileAt < 0 && m.hostile) hostileAt = k * DT;
      if (heardAt < 0 && g.rooftops.get(other)!.some(o => o.lastSeen)) heardAt = k * DT;
    }
    expect(hostileAt).toBeGreaterThan(0.5);
    expect(heardAt - hostileAt).toBeGreaterThan(RADIO_DELAY - 0.1);
    expect(heardAt - hostileAt).toBeLessThan(RADIO_DELAY + 0.2);
    for (const o of g.rooftops.get(other)!) expect(o.hostile).toBe(false);
  });

  it('brings a foot down beside anyone at its feet, after a warning', () => {
    const { mechs, m, tick } = alone();
    wake(m);
    const t: Target = { pos: [m.pos[0] + 2.6, 60.9, m.pos[2]], vel: [0, 0, 0], mode: 'ground' };
    let began = -1, landed = -1, hurt = 0;
    for (let k = 0; k < 3 * 120; k++) {
      tick(t);
      if (began < 0 && m.stomp !== null) began = k * DT;
      for (const s of mechs.stomps) { if (landed < 0) landed = k * DT; hurt = s.hurt; expect(s.push[1]).toBeGreaterThan(0); }
    }
    expect(began).toBeGreaterThanOrEqual(0);
    expect(landed - began).toBeCloseTo(STOMP.windup, 1);
    expect(hurt).toBeGreaterThan(STOMP.cost / 2);
    expect(hurt).toBeLessThanOrEqual(STOMP.cost);
    // Gone by the time it lands: nothing felt.
    const again = alone();
    wake(again.m);
    const s: Target = { pos: [again.m.pos[0] + 2.6, 60.9, again.m.pos[2]], vel: [0, 0, 0], mode: 'ground' };
    let felt = 0, came = 0;
    for (let k = 0; k < 3 * 120; k++) {
      if (again.m.stomp !== null) s.pos = [again.m.pos[0] + 2.6 + STOMP.reach + 1, 60.9, again.m.pos[2]];
      again.tick(s);
      for (const x of again.mechs.stomps) { came++; felt += x.hurt; }
    }
    expect(came).toBe(1);
    expect(felt).toBe(0);
  });
});

describe('taking it apart', () => {
  it('has to lose every other part before its core can be touched', () => {
    const { mechs, m } = alone();
    expect(armoured(m)).toBe(true);
    for (let i = 0; i < 10; i++) expect(mechs.damage(m, 'core', partCentre(m, 'core')).deflected).toBe(true);
    expect(m.parts.core.hp).toBe(PART_HP.core);
    expect(m.down).toBe(false);
    const order: PartName[] = ['legL', 'pod', 'cannon', 'legR'];
    order.forEach((part, i) => {
      // Each takes its own share of hits, whatever state the others are in.
      for (let h = 1; h < PART_HP[part]; h++) {
        const hit = mechs.damage(m, part, partCentre(m, part));
        expect(hit.broke || hit.deflected).toBe(false);
        expect(m.parts[part].hp).toBe(PART_HP[part] - h);
      }
      const last = mechs.damage(m, part, partCentre(m, part));
      expect(last.broke).toBe(true);
      expect(last.final).toBe(false);
      expect(m.down).toBe(false);
      expect(armoured(m)).toBe(i < order.length - 1);
      for (const rest of order.slice(i + 1)) expect(m.parts[rest].hp).toBe(PART_HP[rest]);
      // A part that's out takes no more, and a hit on it doesn't count against anything else.
      expect(mechs.damage(m, part, partCentre(m, part)).deflected).toBe(true);
      if (i < order.length - 1) expect(mechs.damage(m, 'core', partCentre(m, 'core')).deflected).toBe(true);
    });
    expect(m.parts.core.hp).toBe(PART_HP.core);
    for (let h = 1; h < PART_HP.core; h++) expect(mechs.damage(m, 'core', partCentre(m, 'core')).final).toBe(false);
    const end = mechs.damage(m, 'core', partCentre(m, 'core'));
    expect(end.final && end.broke).toBe(true);
    expect(m.down).toBe(true);
    expect(mechs.destroyed).toBe(1);
    expect(PARTS.every(p => m.parts[p].hp === 0)).toBe(true);
  });

  it('loses what each part did', () => {
    const { g, mechs, m, tick } = alone(), t = hover(m.pos[0] + 70, 75, m.pos[2]);
    wake(m);
    tick(t, 3);
    expect(g.bolts.length + g.fired + g.shots.length).toBeGreaterThanOrEqual(0);
    smash(mechs, m, 'cannon');
    // It reels as the part goes, then carries on with what it has left.
    expect(m.stagger).toBe(STAGGER);
    tick(t, 1);
    g.bolts.length = 0;
    let shots = 0, missiles = 0;
    for (let k = 0; k < 10 * 120; k++) { const n = g.missiles.length; tick(t); shots += g.shots.length; if (g.missiles.length > n) missiles++; }
    expect(shots).toBe(0);
    expect(missiles).toBeGreaterThanOrEqual(POD.salvo);
    smash(mechs, m, 'pod');
    g.missiles.length = 0;
    for (let k = 0; k < 10 * 120; k++) { tick(t); expect(g.shots.length).toBe(0); expect(g.missiles.length).toBe(0); }

    // A leg gone and it limps. Both and it's down on its hull where it stands, and can't stomp.
    const pace = (legs: PartName[]) => {
      const a = alone();
      for (const leg of legs) smash(a.mechs, a.m, leg);
      a.tick(nowhere, STAGGER + 0.1);
      a.m.pos = [0, 60, -15]; a.m.yaw = 0; a.m.wait = 1e9; a.m.goal = [0, 15]; a.m.route = null;
      a.tick(nowhere, 4);
      return { gone: a.m.pos[2] + 15, a };
    };
    const whole = pace([]).gone, lame = pace(['legL']).gone, { gone: none, a } = pace(['legL', 'legR']);
    expect(whole).toBeGreaterThan(8);
    expect(lame).toBeGreaterThan(2);
    expect(lame).toBeLessThan(whole * 0.5);
    expect(none).toBe(0);
    expect(kneeling(a.m)).toBe(true);
    wake(a.m);
    const beside: Target = { pos: [a.m.pos[0] + 2.6, 60.9, a.m.pos[2]], vel: [0, 0, 0], mode: 'ground' };
    for (let k = 0; k < 3 * 120; k++) { a.tick(beside); expect(a.mechs.stomps).toHaveLength(0); }
    // On its hull the core is that much lower.
    expect(partCentre(a.m, 'core')[1]).toBeCloseTo(60 + BOXES.core.at[1] - KNEEL);
  });

  it('stops for good when the core goes', () => {
    const { g, mechs, m, tick } = alone(), t = hover(m.pos[0] + 60, 72, m.pos[2]);
    wake(m);
    for (const part of PARTS) smash(mechs, m, part);
    expect(m.down).toBe(true);
    g.bolts.length = g.missiles.length = 0;
    const at = [...m.pos];
    for (let k = 0; k < 6 * 120; k++) { tick(t); expect(g.shots.length + g.missiles.length).toBe(0); }
    expect(m.pos).toEqual(at);
    expect(m.wrecked).toBeGreaterThan(5);
    expect(mechs.active(m)).toBe(false);
    mechs.reset();
    expect(m.down).toBe(false);
    expect(PARTS.every(p => m.parts[p].hp === PART_HP[p])).toBe(true);
  });
});

describe('hitting it', () => {
  const toward = (from: Vec3, to: Vec3): [Vec3, number] => {
    const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]], l = Math.hypot(...d);
    return [[d[0] / l, d[1] / l, d[2] / l], l];
  };
  it('an arrow finds the part it is aimed at, wherever the hull is turned', () => {
    const { mechs, m } = alone();
    for (const aim of [0, 1.2, -2.5]) {
      m.aim = aim; m.yaw = aim * 0.5;
      for (const part of PARTS) {
        const c = partCentre(m, part);
        // From out in front of that part, a little above.
        const s = Math.sin(BOXES[part].hull ? m.aim : m.yaw), k = Math.cos(BOXES[part].hull ? m.aim : m.yaw);
        const from: Vec3 = [c[0] + s * 30, c[1] + 4, c[2] + k * 30];
        const [dir, l] = toward(from, c), hit = mechs.trace(from, dir, 60)!;
        expect(hit.part).toBe(part);
        // (It's met at the part's own surface: within the box's half-diagonal of its centre.)
        const size = Math.hypot(...BOXES[part].half);
        expect(hit.distance).toBeLessThan(l);
        expect(hit.distance).toBeGreaterThan(l - size);
        expect(mechs.trace(from, dir, l - size - 0.5)).toBeNull();
      }
    }
    // An arm that's gone isn't there to stop one. The shot goes on to whatever is behind.
    m.aim = m.yaw = 0;
    // (From its right, the side the cannon is on.)
    const c = partCentre(m, 'cannon'), from: Vec3 = [c[0] - 30, c[1], c[2]], [dir] = toward(from, c);
    expect(mechs.trace(from, dir, 60)!.part).toBe('cannon');
    smash(mechs, m, 'cannon');
    expect(mechs.trace(from, dir, 60)?.part).not.toBe('cannon');
    expect(mechs.trace([m.pos[0] + 30, m.pos[1] + 20, m.pos[2]], [-1, 0, 0], 60)).toBeNull();
  });

  it('carries the cannon in front of it: the muzzle and what an arrow can hit tip with it', () => {
    const { mechs, m } = alone();
    m.aim = m.yaw = 0;
    const pivot = BOXES.cannon.pivot!;
    for (const pitch of [0, 0.9, -0.5]) {
      m.pitch = pitch;
      const from = mechs.muzzle(m, 'cannon'), c = partCentre(m, 'cannon');
      // The muzzle is MUZZLE out from the pivot along the barrel, and the middle of the gun lies on the same line.
      expect(Math.hypot(from[0] - (m.pos[0] + pivot[0]), from[1] - (m.pos[1] + pivot[1]), from[2] - (m.pos[2] + pivot[2]))).toBeCloseTo(MUZZLE, 5);
      expect(Math.atan2(from[1] - (m.pos[1] + pivot[1]), from[2] - (m.pos[2] + pivot[2]))).toBeCloseTo(pitch, 5);
      expect(Math.atan2(c[1] - (m.pos[1] + pivot[1]), c[2] - (m.pos[2] + pivot[2]))).toBeCloseTo(pitch, 5);
      // An arrow across its front finds the barrel where it now is, and nothing where it was.
      const tip: Vec3 = [from[0], from[1] - 0.6 * Math.sin(pitch), from[2] - 0.6 * Math.cos(pitch)];
      expect(mechs.trace([tip[0] + 20, tip[1], tip[2]], [-1, 0, 0], 40)?.part).toBe('cannon');
      if (pitch) expect(mechs.trace([m.pos[0] + 20, m.pos[1] + pivot[1], m.pos[2] + pivot[2] + MUZZLE - 0.6], [-1, 0, 0], 40)).toBeNull();
    }
  });

  it('her fists and boots reach its legs, and the core only once it is down', () => {
    const { mechs, m } = alone();
    m.aim = m.yaw = 0;
    const leg = partCentre(m, 'legL'), at: Vec3 = [leg[0] + 1.4, 61.1, leg[2]];
    const first = mechs.strike(at, [-1, 0, 0], 1.2)!;
    expect(first.part).toBe('legL');
    expect(m.parts.legL.hp).toBe(PART_HP.legL - 1);
    // Facing away, or out of reach: nothing.
    expect(mechs.strike(at, [1, 0, 0], 1.2)).toBeNull();
    expect(mechs.strike([leg[0] + 5, 61.1, leg[2]], [-1, 0, 0], 1.2)).toBeNull();
    // From in front of it on the ground the hull is overhead.
    const front: Vec3 = [m.pos[0], 61.1, m.pos[2] + 1.8];
    for (let i = 0; i < 4; i++) { const hit = mechs.strike(front, [0, 0, -1], 1.2); if (hit) expect(hit.part.startsWith('leg')).toBe(true); }
    expect(kneeling(m)).toBe(false);
    expect(m.parts.core.hp).toBe(PART_HP.core);
    for (const part of ['legL', 'legR', 'cannon', 'pod'] as const) smash(mechs, m, part);
    expect(kneeling(m) && !armoured(m)).toBe(true);
    let final = false;
    for (let i = 0; i < PART_HP.core; i++) { const hit = mechs.strike(front, [0, 0, -1], 1.2)!; expect(hit.part).toBe('core'); final = hit.final; }
    expect(final).toBe(true);
  });

  it('is solid to walk into', () => {
    const { mechs, m } = alone();
    const into = mechs.touching([m.pos[0] + 0.5, 61, m.pos[2]], 0.35, 60, 1.8)!;
    expect(into.mech).toBe(m);
    expect(into.push[0]).toBeGreaterThan(0.5);
    expect(mechs.touching([m.pos[0] + 3, 61, m.pos[2]], 0.35, 60, 1.8)).toBeNull();
    expect(mechs.touching([m.pos[0], 70, m.pos[2]], 0.35, 69, 1.8)).toBeNull();
  });
});
