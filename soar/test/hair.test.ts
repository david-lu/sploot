// Nessa's layered hair on its chains, swung by monet's dynamics in the wind as soar steps it. It hangs still when
// the air is still, and streams back off her head (staying outside it) when she flies into the air at speed.
import { Raycaster, SkinnedMesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Dynamics } from '../../monet/src/dynamics';
import { loadGltf } from '../../monet/src/gltf';
import { Pose, worldMatrices } from '../../monet/src/rig';
import { Flyer } from '../src/flight';
import { useCharacter } from './character';
import { DT, empty, keys } from './helpers';

const GLB = decodeURIComponent(new URL('../../monet/public/characters/nessa-glider.glb', import.meta.url).pathname);
// (Node's fs, without its types in this project's tsconfig.)
const readFileSync = async (p: string): Promise<Uint8Array> => (await import(/* @vite-ignore */ 'node:fs' as string)).readFileSync(p);

async function setup() {
  const real = globalThis.fetch;
  const bytes = await readFileSync(GLB);
  globalThis.fetch = (async () => new Response(new Blob([bytes as BlobPart]))) as typeof fetch;
  try {
    const model = await loadGltf('nessa-glider.glb', { images: false });
    const J = model.joints, rest = new Float32Array(J.length * 16);
    worldMatrices(J, new Pose(J.length).rest(J), rest);
    let lo = Infinity, hi = -Infinity;
    for (let v = 1; v < model.positions.length; v += 3) { lo = Math.min(lo, model.positions[v]); hi = Math.max(hi, model.positions[v]); }
    const s = 1.7 / (hi - lo), M = new Float32Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]);
    return { model, J, rest, M, s };
  } finally { globalThis.fetch = real; }
}
const LONG = Array.from({ length: 7 }, (_, i) => 'hair_Long' + i + '_end');
const ENDS = ['hair_HairA3_end', 'hair_HairB3_end', 'hair_LHairA3_end', 'hair_RHairA3_end', 'hair_LHairB3_end', 'hair_RHairB3_end', ...LONG];

describe('her hair in the wind', () => {
  it('keeps thirteen chains still with the back locks at 49% of their original drop', async () => {
    const { model, J, rest, M } = await setup();
    for (const e of ENDS) expect(J.some((j) => j.name === e)).toBe(true);
    const dyn = new Dynamics(model, rest, false), W = new Float32Array(rest.length);
    for (let k = 0; k < 120; k++) { W.set(rest); dyn.step(1 / 60, W, M); }
    for (const e of ENDS) {
      const j = J.findIndex((x) => x.name === e);
      const i = LONG.indexOf(e);
      if (i >= 0) {
        const root = J.findIndex((x) => x.name === `hair_Long${i}_0`);
        const originalDrop = 1.76 - 0.188 * ((i - 3) / 3) ** 2;
        expect(rest[root * 16 + 13] - rest[j * 16 + 13]).toBeCloseTo(0.49 * originalDrop, 5);
      }
      expect(Math.hypot(W[j * 16 + 12] - rest[j * 16 + 12], W[j * 16 + 13] - rest[j * 16 + 13], W[j * 16 + 14] - rest[j * 16 + 14])).toBeLessThan(0.03);
    }
  });
  it('streams back off her face when she flies into the air at 40 m/s, and stays outside her head', async () => {
    const { model, J, rest, M, s } = await setup();
    const dyn = new Dynamics(model, rest, false), W = new Float32Array(rest.length);
    dyn.wind.set([0, 0, -40]); // (she faces +z: the air comes at her face)
    for (let k = 0; k < 120; k++) { W.set(rest); dyn.step(1 / 60, W, M); }
    const head = J.findIndex((x) => x.name === 'head'), hz = rest[head * 16 + 14];
    const fringe = J.findIndex((x) => x.name === 'hair_HairA3_end');
    // (The fringe blown back up over her forehead: its end well back of where it hung, model units.)
    expect(rest[fringe * 16 + 14] - W[fringe * 16 + 14]).toBeGreaterThan(0.15);
    for (const e of ENDS) {
      const j = J.findIndex((x) => x.name === e);
      expect(W[j * 16 + 14]).toBeLessThan(rest[j * 16 + 14] + 1e-3); // (every chain's end moves back, none forward)
      const d = Math.hypot(W[j * 16 + 12] - rest[head * 16 + 12], W[j * 16 + 13] - (rest[head * 16 + 13] + 0.35), W[j * 16 + 14] - hz);
      expect(d * s).toBeGreaterThan(0.1); // (outside her skull, about 0.15 m round the middle of her head)
    }
  });
});

describe('her hair on the rig', () => {
  const nessa = useCharacter();

  it('rests close to the upper back throughout the idle sway', () => {
    const f = new Flyer(empty);
    const shawl = nessa.wings;
    const ray = new Raycaster();
    for (let frame = 1; frame <= 120; frame++) {
      nessa.update(f, 1 / 60);
      if (frame % 30) continue;
      nessa.root.updateMatrixWorld(true);
      shawl.updateMatrixWorld(true);
      // Find the back of the cloth, then measure out to the skinned hair surface.
      const forward = new Vector3(0, 0, 1).applyQuaternion(shawl.quaternion);
      ray.set(shawl.localToWorld(new Vector3(0, -0.06, -0.5)), forward);
      const [cloth] = ray.intersectObject(shawl);
      ray.set(cloth.point, forward.negate());
      const [hair] = ray.intersectObject(nessa.root);
      expect(hair.distance).toBeLessThan(0.025);
    }
  });

  it('keeps hair over both ears as she crouches and strides forward', () => {
    const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
    f.hip = nessa.hipHeight;
    f.respawn();
    f.toggleCrouch();
    const head = nessa.root.getObjectByName('head')!;
    const ray = new Raycaster();
    for (let frame = 1; frame <= 180; frame++) {
      f.step(keys({ forward: frame > 60 }), DT);
      nessa.update(f, DT);
      if (frame % 12) continue;
      nessa.root.updateMatrixWorld(true);
      // Refresh the rest-pose bounds for raycasting as her head drops and moves forward.
      nessa.root.traverse(mesh => {
        if (mesh instanceof SkinnedMesh) {
          mesh.computeBoundingBox();
          mesh.boundingBox.getBoundingSphere(mesh.boundingSphere);
        }
      });
      // In head-local model units the outer rim of each ear reaches |x| = 0.245.
      for (const side of [-1, 1]) {
        const from = head.localToWorld(new Vector3(0.55 * side, 0.13, 0.03));
        const inward = head.localToWorld(new Vector3(0, 0.13, 0.03)).sub(from).normalize();
        ray.set(from, inward);
        const [surface] = ray.intersectObject(nessa.root);
        expect(surface).toBeDefined();
        expect(side * head.worldToLocal(surface.point).x).toBeGreaterThan(0.26);
      }
    }
  });
});
