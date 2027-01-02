import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Flyer } from '../src/flight';
import { BOARD } from '../src/mounting';
import { WalrusView } from '../src/walrusView';
import { useCharacter } from './character';
import { DT, empty, flying, keys, run, wrap } from './helpers';

describe('walrus mounting poses', () => {
  const fey = useCharacter();
  const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
  function summoned() {
    const waiting = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
    waiting.hip = fey.hipHeight;
    waiting.step(keys({ summon: true }), DT);
    run(waiting, 3.2);
    waiting.walrus!.yaw = 0;
    return waiting;
  }

  it.each([
    [2.7, 0, 0], [-2.7, 0, 5], [2.55, Math.PI, -4],
  ])('pushes off a planted toe at x=%s, turn=%s and swim speed=%s', (x, turn, speed) => {
    const f = summoned(), w = f.walrus!;
    w.seat = [0, 2.12, 0];
    w.previous = [...w.seat];
    w.yawRate = w.steer = w.bank = 0;
    w.velocity[2] = speed;
    f.pos = [x, f.hip, 0];
    f.prevPos = [...f.pos];
    f.yaw = Math.atan2(-x, 0) + turn;
    fey.update(f, 0);
    const support = x > 0 ? 'R' : 'L', free = x > 0 ? 'L' : 'R';
    const toe = joint('toe' + support);
    const knee = fey.root.getObjectByName('lowerLeg' + support)!;
    const previous = knee.quaternion.clone();
    let lift = 0, low = Infinity;
    for (let frame = 0; frame < 17; frame++) {
      f.step(keys({ jump: frame === 0 }), DT);
      f.step(keys(), DT);
      f.renderAlpha = 0.5;
      f.renderPos = new Vector3(...f.prevPos).lerp(new Vector3(...f.pos), 0.5).toArray();
      fey.update(f, 1 / 60);
      expect(previous.angleTo(knee.quaternion)).toBeLessThan(0.6);
      previous.copy(knee.quaternion);
      if (w.boardPhase(0.5) > BOARD.takeoff) continue;
      const pivot = joint('toe' + support);
      expect(pivot.distanceTo(toe)).toBeLessThan(0.03);
      low = Math.min(low, joint('hips').y);
      lift = Math.max(lift, joint('toe' + free).y - pivot.y);
    }
    expect(low).toBeLessThan(f.hip - 0.2);
    expect(lift).toBeGreaterThan(0.035);
    expect(joint('hips').y).toBeGreaterThan(f.hip + 0.35);
  });

  it.each([
    ['flank', -2.7, 0, 2.12], ['head', 0.2, 3, 2.12], ['tail', -0.4, -3, 2.12], ['flipper', 1, 0.3, 3.24],
  ] as const)('keeps the near elbow bent and plants one palm at a time after the %s vault', (kind, x, z, height) => {
    const f = summoned(), w = f.walrus!;
    w.seat = [0, height, 0];
    w.previous = [...w.seat];
    f.pos = [x, f.hip, z];
    f.yaw = Math.atan2(-x, -z);
    fey.update(f, 0);
    f.step(keys({ jump: true }), DT);
    expect(w.entry?.kind).toBe(kind);
    const side = x > 0 ? 'L' : 'R';
    const elbow = fey.root.getObjectByName('lowerArm' + side)!;
    const previous = elbow.quaternion.clone();
    let stagger = 0;
    while (w.entry && w.entry.phase < w.entry.move.seat + 0.06) {
      run(f, 1 / 60);
      fey.update(f, 1 / 60);
      const remaining = w.entry.move.seat - w.entry.phase;
      if (remaining < 0.1) {
        const shoulder = joint('upperArm' + side), bend = joint('lowerArm' + side), hand = joint('hand' + side);
        const length = shoulder.distanceTo(bend) + bend.distanceTo(hand);
        expect(shoulder.distanceTo(hand)).toBeLessThan(0.97 * length);
        expect(previous.angleTo(elbow.quaternion)).toBeLessThan(0.42);
        // The near hand takes the weight just before the seat. Both
        // palms must be down once the hips meet the moving back.
        if (Math.abs(remaining - 0.02) < 0.008) stagger = joint(side === 'L' ? 'handR' : 'handL').y - hand.y;
        if (remaining < 0) expect(Math.abs(joint('handL').y - joint('handR').y)).toBeLessThan(0.015);
      }
      previous.copy(elbow.quaternion);
    }
    expect(stagger).toBeGreaterThan(0.035);
  });

  function approach(f: Flyer) {
    const w = f.walrus = summoned().walrus!;
    w.seat = [0, 300, 0];
    w.previous = [...w.seat];
    f.hip = fey.hipHeight;
    fey.update(f, 0);
    return w;
  }

  it.each([0, 0.5, 1])('unwinds a rolled head-on dive without reversing at render fraction %s', alpha => {
    const f = flying(empty, [0.18, 316.6, 0.49], [-0.05, -65, -3]);
    const roll = 178 * Math.PI / 180;
    f.bodyUp = new Vector3(...f.bodyUp).applyAxisAngle(new Vector3(...f.bodyForward), roll).toArray();
    approach(f);
    const previous = fey.root.quaternion.clone();
    for (let i = 0; i < 50; i++) {
      run(f, 1 / 60);
      f.renderAlpha = alpha;
      f.renderPos = new Vector3(...f.prevPos).lerp(new Vector3(...f.pos), alpha).toArray();
      fey.update(f, 1 / 60);
      expect(previous.angleTo(fey.root.quaternion)).toBeLessThan(0.34);
      previous.copy(fey.root.quaternion);
    }
    expect(f.mode).toBe('mounted');
  });

  it.each([['glide', 1], ['drop', -1]] as const)('leads with the shoulders and braces before sitting from a %s', (name, side) => {
    const f = flying(empty, [-0.32, 307, 0.29], [2.12, -25, -2.12]);
    if (name === 'drop') {
      f.mode = 'air';
      f.modeTime = 0.7;
      f.suit = 0;
      f.pos = [-0.17, 302.42, -0.16];
      f.prevPos = [...f.pos];
      f.yaw = -3 * Math.PI / 4;
      f.vel = [0, -2.3, 0];
    }
    const w = approach(f), view = new WalrusView();
    const yaw = (bone: string) => {
      const left = joint(bone + 'L').sub(joint(bone + 'R'));
      return Math.atan2(-left.z, left.x);
    };
    let lead = 0, stride = 0, brace: Vector3 | undefined;
    for (let i = 0; i < 50; i++) {
      run(f, 1 / 60);
      fey.update(f, 1 / 60);
      if (!w.entry) continue;
      const u = w.entry.phase / w.entry.move.seat;
      if (u > 0.38 && u < 0.62) {
        lead = Math.max(lead, -side * wrap(yaw('upperArm') - yaw('upperLeg')));
        const boots = ['footL', 'footR'].map(name => fey.root.worldToLocal(joint(name)));
        stride = Math.max(stride, Math.abs(boots[0].z - boots[1].z));
      }
      if (u < 0.94 || u > 1.25) continue;
      view.update(f);
      const wrist = view.worldToLocal(joint(side > 0 ? 'handL' : 'handR'));
      if (!brace) {
        expect(u).toBeLessThan(1);
        brace = wrist;
      } else expect(wrist.distanceTo(brace)).toBeLessThan(0.035);
    }
    expect(lead).toBeGreaterThan(0.23);
    expect(stride).toBeGreaterThan(0.35);
    expect(brace).toBeDefined();
  });
});
