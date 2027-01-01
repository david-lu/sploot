import * as THREE from 'three';
import { charcoalSurfaces } from '../../soar/src/charcoal';
import { OUTPOST_FINISHES } from '../../soar/src/outpostFinish';
import { CHARCOAL_STENCIL, NPC_STENCIL } from '../../soar/src/actorShadows';
import { pigment } from './pigment';
import { weatherMap } from './concreteMaps';
import { paintFey } from './feyPaint';

function paint(material: THREE.Material) {
  const kind = charcoalSurfaces.get(material);
  if (!(material instanceof THREE.MeshLambertMaterial)) return;
  if (typeof kind === 'object' && kind.kind === 'outpost') {
    if (material.defines?.SOAR_PANEL !== undefined) return;
    material.defines = { ...material.defines, SOAR_PANEL: '' };
    const charcoal = material.onBeforeCompile;
    material.onBeforeCompile = function (shader, renderer) {
      charcoal.call(this, shader, renderer);
      shader.uniforms.tActorBrush.value = pigment();
      if (kind.edges) shader.uniforms.tWeather = { value: weatherMap() };
      shader.uniforms.panelRoughness = { value: OUTPOST_FINISHES[kind.paint].roughness };
    };
    material.needsUpdate = true;
    return;
  }
  if (typeof kind === 'string' && material.defines?.CHARCOAL_PLAYER !== undefined) {
    paintFey(material, kind);
  } else if (material.stencilRef === CHARCOAL_STENCIL && (kind === 'metal' || kind === 'prop')) {
    material.stencilRef = NPC_STENCIL;
    // The full-resolution contour pass owns the silhouette, including the mount.
    material.defines = { ...material.defines, SOAR_MASKED_CONTOUR: '' };
    material.needsUpdate = true;
  }
}

export function paintCharcoalSurfaces(root: THREE.Object3D) {
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    if (Array.isArray(o.material)) o.material.forEach(paint);
    else paint(o.material);
  });
}
