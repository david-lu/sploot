import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { charcoalMaterial, charcoalSurfaces, paper } from '../src/charcoal';
import { paintCharcoalSurfaces } from '../../soar2/engine/fibres';
import { pigment } from '../../soar2/engine/pigment';
import { CHARCOAL_STENCIL, FIGURE_STENCIL } from '../src/actorShadows';
import { useCharacter } from './character';

function shaderOf(material: THREE.Material) {
  const shader = { ...THREE.ShaderLib.lambert, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  return shader;
}

describe('Soar2 character finish', () => {
  const fey = useCharacter();

  it('leaves the original Soar drawing and non-player materials alone', () => {
    const original = charcoalMaterial(new THREE.MeshLambertMaterial(), 'portrait', true);
    expect(original.stencilRef).toBe(CHARCOAL_STENCIL);
    const other = charcoalMaterial(new THREE.MeshLambertMaterial(), 'hair');
    paintCharcoalSurfaces(new THREE.Mesh(undefined, other));
    for (const m of [original, other]) {
      const { uniforms, fragmentShader } = shaderOf(m);
      expect(fragmentShader).not.toContain('vec2 shadowStroke(');
      expect(m.stencilRef).not.toBe(FIGURE_STENCIL);
      expect(uniforms.tCharcoal).toBe(paper);
      expect(uniforms.tFeyPaint).toBeUndefined();
      expect(uniforms.feyRoughness).toBeUndefined();
      expect(m.defines?.SOAR_FIGURE).toBeUndefined();
    }
  });

  it('shares the pressure map across rooftop finishes while keeping their roughness distinct', () => {
    const materials = (['panel', 'case', 'dish'] as const).map(paint =>
      charcoalMaterial(new THREE.MeshLambertMaterial(), { kind: 'outpost', edges: true, paint }));
    expect(shaderOf(materials[0]).uniforms.panelRoughness).toBeUndefined();
    paintCharcoalSurfaces(new THREE.Mesh(undefined, materials));
    const finishes = materials.map(m => shaderOf(m).uniforms);
    for (const u of finishes) expect(u.tActorBrush.value).toBe(pigment());
    const [panel, box, dish] = finishes.map(u => u.panelRoughness.value);
    expect(panel).toBeLessThan(box);
    expect(box).toBeLessThan(dish);
  });

  it('reuses the walrus wash for contour shading only in Soar2', () => {
    const walrus = charcoalMaterial(new THREE.MeshLambertMaterial(), { kind: 'walrus' });
    const guard = charcoalMaterial(new THREE.MeshLambertMaterial(), 'metal');
    const original = shaderOf(walrus);
    expect(original.fragmentShader).not.toContain('vec2 shadowStroke(');
    paintCharcoalSurfaces(new THREE.Mesh(undefined, [walrus, guard]));
    const painted = shaderOf(walrus);
    expect(Object.keys(painted.uniforms)).toEqual(Object.keys(original.uniforms));
    expect(painted.uniforms.tActorBrush.value).toBe(original.uniforms.tActorBrush.value);
    expect(painted.fragmentShader.match(/vec2 shadowStroke\(/g)).toHaveLength(1);
    expect(shaderOf(guard).fragmentShader).not.toContain('vec2 shadowStroke(');
  });

  it('keeps one painted finish per material even on repeated scene preparation', () => {
    const parts = new Map<string, THREE.MeshLambertMaterial>();
    for (const root of [fey.root, fey.wings]) {
      root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const material of [o.material].flat()) {
          const name = charcoalSurfaces.get(material);
          if (typeof name === 'string' && material.defines?.CHARCOAL_PLAYER !== undefined) parts.set(name, material);
        }
      });
      paintCharcoalSurfaces(root);
    }
    const versions = [...parts.values()].map(m => m.version);
    for (const root of [fey.root, fey.wings]) paintCharcoalSurfaces(root);
    expect([...parts.values()].map(m => m.version)).toEqual(versions);
    expect(parts.get('portrait')?.defines?.SOAR_PORTRAIT).toBeDefined();
    expect(parts.get('portrait')?.map).toBeInstanceOf(THREE.Texture);
    expect(parts.get('hair')?.defines?.CHARCOAL_HAIR).toBeDefined();
    expect(parts.get('shawl')?.defines?.SOAR_SHAWL).toBeDefined();
    // The front fold closes around U. Don't bleed the hem into the neck.
    const cloth = parts.get('shawl')!.map!;
    expect(cloth.wrapS).toBe(THREE.RepeatWrapping);
    expect(cloth.wrapT).toBe(THREE.ClampToEdgeWrapping);
    const bands: string[] = [];
    const roughness = new Map<string, number>();
    for (const [name, m] of parts) {
      const { fragmentShader, uniforms } = shaderOf(m);
      expect(m.stencilRef).toBe(FIGURE_STENCIL);
      expect(m.stencilWrite).toBe(true);
      expect(uniforms.tFeyPaint.value).toBe(pigment());
      roughness.set(name, uniforms.feyRoughness.value);
      expect(uniforms.tCharcoal).toBeUndefined();
      expect(uniforms.tActorBrush).toBeUndefined();
      if (uniforms.acrossWeave.value) bands.push(name);
      expect(uniforms.tPlayer).toBeDefined();
      expect(fragmentShader.match(/uniform sampler2D tFeyPaint;/g)).toHaveLength(1);
      expect(fragmentShader.match(/vec2 shadowStroke\(/g)).toHaveLength(1);
      expect(fragmentShader.match(/#include <opaque_fragment>/g)).toHaveLength(1);
      expect(fragmentShader).toMatch(/feyTangent\(normal[\s\S]+#include <lights_fragment_begin>/);
    }
    expect(bands.sort()).toEqual(['armbands', 'cord', 'sash', 'wraps']);
    expect(roughness.get('turquoise')).toBeLessThan(roughness.get('hammered brass')!);
    expect(roughness.get('hammered brass')).toBeLessThan(roughness.get('guards')!);
    expect(roughness.get('hair')).toBeLessThan(roughness.get('shawl')!);
    expect(roughness.get('shawl')).toBeLessThan(roughness.get('skin')!);
    expect(roughness.get('portrait')).toBe(roughness.get('skin'));
  });
});
