import * as THREE from 'three';
import { expect, it } from 'vitest';
import { CHARCOAL_STENCIL, FIGURE_STENCIL, FISH_STENCIL, maskBuildingLines, PLAYER_STENCIL } from '../src/actorShadows';
import { type CloudField, CloudShadowEffect } from '../src/cloudvol';
import { RoofGarden } from '../src/garden';

// Replay the actual stencil comparisons and blend on a single resolved
// sample. The green silhouette is also the guide for the character strokes.
function mask(effect: CloudShadowEffect, ref: number) {
  const rgb = new THREE.Color(0);
  for (const { material } of effect['masks']) {
    const m = material as THREE.MeshBasicMaterial;
    expect(m.stencilFunc).toBe(THREE.EqualStencilFunc);
    expect(m.stencilWriteMask).toBe(0);
    if ((ref & m.stencilFuncMask) !== (m.stencilRef & m.stencilFuncMask)) continue;
    if (m.blending === THREE.AdditiveBlending) rgb.add(m.color);
    else rgb.copy(m.color);
  }
  return rgb.getHex();
}

it('separates leaves from Fey in three mask draws without changing the pencil or the original fish mask', () => {
  const effect = new CloudShadowEffect(new THREE.PerspectiveCamera(), { uniforms: {} } as CloudField, new THREE.Vector3());
  const rebar = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  maskBuildingLines(rebar);
  const leaves = new THREE.MeshLambertMaterial();
  new RoofGarden(leaves);
  expect(leaves.stencilWrite).toBe(true);
  expect(leaves.stencilRef).not.toBe(0);
  expect(mask(effect, leaves.stencilRef)).toBe(0);
  expect(mask(effect, FISH_STENCIL)).toBe(0x0000ff);
  effect.useSurfaceMask();
  expect(effect['masks']).toHaveLength(3);
  expect(mask(effect, 0)).toBe(0);
  expect(mask(effect, rebar.material.stencilRef)).toBe(0);
  expect(mask(effect, FISH_STENCIL)).toBe(0);
  expect(mask(effect, leaves.stencilRef)).toBe(0x0000ff);
  expect(mask(effect, FIGURE_STENCIL)).toBe(0x00ffff);
  expect(mask(effect, PLAYER_STENCIL)).toBe(0xffff00);
  expect(mask(effect, CHARCOAL_STENCIL)).toBe(0x00ff00);
  effect.dispose();
});
