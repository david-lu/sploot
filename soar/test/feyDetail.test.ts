import { PerspectiveCamera, SkinnedMesh } from 'three';
import { expect, it } from 'vitest';
import { ActorShadows, PLAYER_LAYER } from '../src/actorShadows';
import { charcoalSurfaces } from '../src/charcoal';
import { FeyDetail } from '../../soar2/engine/feyDetail';
import { useCharacter } from './character';

const fey = useCharacter();

it('keeps the original close portrait and a fixed caster through zoom, distance and quality changes', async () => {
  const fs = await import(/* @vite-ignore */ 'node:fs' as string);
  const data = new Uint8Array(fs.readFileSync('../soar2/engine/fey-distance.bin')).buffer;
  const parts: SkinnedMesh[] = [];
  fey.root.traverse(o => { if (o instanceof SkinnedMesh) parts.push(o); });
  const source = parts.map(o => o.geometry.index);
  const count = () => parts.reduce((total, part) => total + part.geometry.index!.count / 3, 0);
  const full = count();
  for (const invalid of [data.slice(0, 80), data.slice(0, -1), new ArrayBuffer(0)]) {
    new FeyDetail(fey.root, invalid).setChase(true);
    expect(count()).toBe(full);
  }
  const detail = new FeyDetail(fey.root);
  const camera = new PerspectiveCamera(62);
  function view(z: number, fov = 62, detailed = false) {
    camera.position.copy(fey.root.position);
    camera.position.y += 0.85;
    camera.position.z += z;
    camera.fov = fov;
    camera.updateProjectionMatrix();
    detail.update(camera, 800, detailed);
    return count();
  }
  const reduced = view(4.5);
  expect(reduced).toBeLessThan(full * 0.4);
  const changed: string[] = [];
  parts.forEach(({ geometry, material }, i) => {
    if (geometry.index === source[i]) return;
    expect(geometry.index!.array.every(index => index < geometry.attributes.position.count)).toBe(true);
    if (!Array.isArray(material)) changed.push(String(charcoalSurfaces.get(material)));
  });
  expect(changed.sort()).toEqual(['guards', 'hair', 'wraps']);
  const atlas = new ActorShadows({ initRenderTarget() {} });
  atlas.batchPlayer(fey.root);
  const casters: SkinnedMesh[] = [];
  fey.root.traverse(o => { if (o instanceof SkinnedMesh && o.layers.isEnabled(PLAYER_LAYER)) casters.push(o); });
  expect(casters).toHaveLength(1);
  expect(view(2.9)).toBe(reduced);
  expect(view(2.5)).toBe(full);
  expect(view(2.9)).toBe(full);
  expect(view(4.5)).toBe(reduced);
  expect(view(4.5, 25)).toBe(full);
  expect(view(8, 62, true)).toBe(full);
  expect(parts.every((o, i) => o.geometry.index === source[i])).toBe(true);
  expect(casters[0].geometry.index!.count / 3).toBe(reduced);
});
