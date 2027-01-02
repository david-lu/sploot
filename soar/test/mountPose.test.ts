import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Flyer } from '../src/flight';
import { WalrusView } from '../src/walrusView';
import { useCharacter } from './character';
import { DT, empty, flying, keys, run, wrap } from './helpers';

describe('overhead walrus mounts', () => {
  const fey = useCharacter();
  const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
  function approach(f: Flyer) {
    const waiting = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
    waiting.step(keys({ summon: true }), DT);
    run(waiting, 3.2);
    const w = f.walrus = waiting.walrus!;
    w.yaw = 0;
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
