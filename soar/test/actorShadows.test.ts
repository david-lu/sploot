import { SkinnedMesh } from 'three';
import { expect, it } from 'vitest';
import { ActorShadows, PLAYER_LAYER } from '../src/actorShadows';
import { useCharacter } from './character';

const player = useCharacter();

it('draws the player skin once in the atlas and keeps cutouts separate', () => {
  const atlas = new ActorShadows({ initRenderTarget() {} });
  const parts: SkinnedMesh[] = [];
  player.root.traverse(o => { if (o instanceof SkinnedMesh) parts.push(o); });
  const cutout = parts.pop()!;
  if (Array.isArray(cutout.material)) throw new Error('Expected one material per part');
  cutout.material = cutout.material.clone();
  cutout.material.alphaTest = 0.4;
  atlas.batchPlayer(player.root);
  const casters: SkinnedMesh[] = [];
  player.root.traverse(o => {
    if (!(o instanceof SkinnedMesh)) return;
    atlas.includePlayerPart(o);
    if (o.layers.isEnabled(PLAYER_LAYER)) casters.push(o);
  });
  expect(casters).toHaveLength(2);
  expect(casters).toContain(cutout);
  const merged = casters.find(o => o !== cutout)!;
  expect(merged.material).toMatchObject({ colorWrite: false, allowOverride: false });
  expect(merged.layers.isEnabled(0)).toBe(false);
  expect(merged.skeleton).toBe(parts[0].skeleton);
  expect(parts.every(o => o.layers.isEnabled(0))).toBe(true);
  expect(merged.geometry.index!.count).toBe(parts.reduce((sum, o) => sum + o.geometry.index!.count, 0));
});
