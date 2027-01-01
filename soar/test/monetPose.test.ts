import { expect, it, vi } from 'vitest';
import { Character } from '../../monet/src/character';
import { parseGltf } from '../../monet/src/gltf';
import { HERO_HEIGHT } from '../../monet/src/locomotion';
import { ANIMATION_SETS, retargetClips } from '../../monet/src/retarget';
import { invert, mulInto } from '../../monet/src/rig';
import { Flyer } from '../src/flight';
import { useCharacter } from './character';
import { DT, empty, keys } from './helpers';

vi.mock('sploot', () => import('../../src/index'));
const soar = useCharacter();

it('multiplies packed joint matrices in place without changing adjacent joints', () => {
  const parent = [0,2,0,0, -1,0,0,0, 0,0,1,0, 3,4,5,1];
  const child = [1,0,0,0, 0,1,0,0, 0,0,1,0, 6,7,8,1];
  const world = [0,2,0,0, -1,0,0,0, 0,0,1,0, -4,16,13,1];
  for (const out of [0, 16, 32]) {
    const packed = new Float32Array([...parent, ...child, ...child]);
    const expected = packed.slice();
    expected.set(world, out);
    mulInto(packed, out, packed, 0, packed, 16);
    expect(packed).toEqual(expected);
  }
});

it('clears the previous inverse when a joint matrix is singular', () => {
  const packed = new Float32Array(32);
  packed.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 3,4,5,1], 16);
  const inverse = new Float32Array(16);
  invert(packed, inverse, 16);
  expect([...inverse.slice(12)]).toEqual([-3, -4, -5, 1]);
  invert(packed, inverse, 0);
  expect(inverse).toEqual(new Float32Array(16));
});

it('poses Fey consistently through crouching, sprinting, jumping and sliding in both renderers', async () => {
  const fs = await import(/* @vite-ignore */ 'node:fs' as string);
  const load = (file: string) => {
    const url = new URL('../../monet/public/' + file, import.meta.url);
    return parseGltf(new Uint8Array(fs.readFileSync(url)).buffer, url.href, { images: false });
  };
  const model = await load('characters/fey.glb');
  for (const name of ['iglesias', 'leap', 'air']) {
    const { url, clips, bones } = ANIMATION_SETS[name];
    const source = await load(url.slice(url.indexOf('animations/')));
    model.clips.push(...retargetClips(source, model, clips, bones, 0.4)!);
  }
  const monet = new Character(model);
  const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
  f.walkSpeed = soar.pace.walk;
  f.runSpeed = soar.pace.run;
  f.sprintSpeed = soar.pace.sprint;
  for (const gait of ['walk', 'run', 'sprint'] as const) {
    expect(monet.pace[gait] * HERO_HEIGHT).toBeCloseTo(soar.pace[gait], 4);
  }

  const compare = () => {
    // Compare joint rotations before each renderer places the figure in its own world.
    for (const name of ['hips', 'chest', 'handL', 'upperLegL', 'lowerLegR', 'footR', 'toeL']) {
      const i = model.joints.findIndex(j => j.name === name) * 4;
      const a = monet['pose'].out.r, b = soar['P'].out.r;
      const dot = a[i] * b[i] + a[i + 1] * b[i + 1] + a[i + 2] * b[i + 2] + a[i + 3] * b[i + 3];
      expect(Math.abs(dot), name).toBeCloseTo(1, 3);
    }
  };
  f.toggleCrouch();
  for (let frame = 0; frame < 460; frame++) {
    if (frame === 54 || frame === 360) f.toggleCrouch();
    for (let tick = 0; tick < 2; tick++) {
      f.step(keys({
        forward: (frame >= 20 && frame < 150) || frame >= 310,
        shift: (frame >= 35 && frame < 150) || frame >= 310,
        jump: (frame === 80 || frame === 225) && tick === 0,
      }), DT);
    }
    soar.update(f, 2 * DT);
    monet.update(2 * DT, {
      feet: [f.pos[0], f.pos[1] - f.hip, f.pos[2]], up: [0, 1, 0], height: HERO_HEIGHT,
      walkSpeed: f.walkSpeed, runSpeed: f.runSpeed, sprintSpeed: f.sprintSpeed, motion: f,
      crouch: f.crouch, stealthSprint: f.stealthSprint, sliding: f.sliding, inAir: f.mode === 'air', clearance: f.altitude - f.hip,
      groundedTime: f.modeTime, landingSpeed: f.landDrop, runningLanding: f.landing === 'run',
    }, [0, 0, 1]);
    if (frame === 6 || frame === 12) compare();
    if (frame === 18 || frame === 34 || frame === 52) {
      expect(monet.state.crouch).toBe(1);
      expect(f.stealthSprint).toBe(frame === 52);
      compare();
    }
    if (frame === 79) expect(monet.state.sprint).toBeGreaterThan(0.9);
    if (frame === 102 || frame === 132) {
      expect(monet.state.leap).toBeGreaterThan(0.99);
      compare();
    }
    if (frame === 164) expect(monet.state.leap).toBe(0);
    if (frame === 251 || frame === 280) {
      expect(monet.state.leap).toBe(0);
      expect(monet.state.air).toBeGreaterThan(0.95);
      compare();
    }
    if (frame === 309) expect(monet.state.land).toBeGreaterThan(0);
    if (frame === 375 || frame === 398 || frame === 443) {
      expect(f.sliding).toBe(frame < 443);
      compare();
    }
  }
});
