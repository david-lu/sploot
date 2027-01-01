import * as THREE from 'three';
import { dropAttachments } from '../../soar/src/tileMemory';

// Project the same plant strips as the lit pass. Their UVs measure distance
// from the attachment point and signed distance across the midrib. An
// isocurve of the latter follows the bend, including perspective and wind.
const growth = /* glsl */ `
  centroid varying vec4 vStroke;
  centroid varying vec3 vRoot;
  void main() {
    vec2 lengthGrad = vec2(dFdx(vStroke.x), dFdy(vStroke.x));
    vec2 across = vec2(dFdx(vStroke.y), dFdy(vStroke.y));
    vec2 tangent = vec2(across.y, -across.x);
    if (dot(tangent, lengthGrad) < 0.) tangent = -tangent;
    float len = length(tangent);
    // Leave pollen and degenerate triangles to the colour guide.
    if (vStroke.z > 5.5 || len < 1.e-6 || dot(tangent, lengthGrad) < 1.e-10) discard;
    float width = smoothstep(0.4, 9., vRoot.z);
    gl_FragColor = vec4(tangent / len * (0.55 + 0.45*width), 1. / gl_FragCoord.w, clamp(vStroke.x, 0., 1.));
  }
`;

/** Share geometry and vertex uniforms with the batches already drawn
 * this frame. No extra world traversal, material mutations or CPU readback. */
export class GrowthField {
  readonly texture = new THREE.Uniform<THREE.Texture | null>(null);
  readonly active = new THREE.Uniform(false);
  private readonly target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  private readonly eye = new THREE.PerspectiveCamera();
  private readonly bed = new THREE.Scene();
  private readonly batches: THREE.Mesh[] = [];
  private readonly materials = new WeakMap<THREE.MeshLambertMaterial, THREE.Material>();

  private guide(source: THREE.MeshLambertMaterial) {
    const cached = this.materials.get(source);
    if (cached) return cached;
    const copy = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    copy.onBeforeCompile = (shader, renderer) => {
      // Keep the garden's exact model transform, LOD shrink, root scale,
      // wind shear and UVs. Only the fragment output is replaced.
      source.onBeforeCompile(shader, renderer);
      shader.fragmentShader = growth;
    };
    this.materials.set(source, copy);
    return copy;
  }

  render(r: THREE.WebGLRenderer, scene: THREE.Scene, view: THREE.PerspectiveCamera, w: number, h: number) {
    let count = 0;
    for (const { object, material, geometry } of r.renderLists.get(scene, 0).opaque) {
      if (!(material instanceof THREE.MeshLambertMaterial) || material.defines?.GARDEN_SURFACE === undefined ||
          !(geometry instanceof THREE.InstancedBufferGeometry) || !geometry.instanceCount ||
          geometry.userData.mossTufts) continue; // The short tips already carry their own directional strokes.
      const guide = this.guide(material);
      let batch = this.batches[count++];
      if (!batch) {
        batch = new THREE.Mesh(geometry, guide);
        batch.matrixAutoUpdate = batch.frustumCulled = false;
        this.batches.push(batch);
        this.bed.add(batch);
      }
      batch.material = guide;
      batch.geometry = geometry;
      batch.matrix.copy(object.matrixWorld);
      batch.matrixWorldNeedsUpdate = batch.visible = true;
    }
    this.active.value = count > 0;
    if (!count) return;
    for (let i = count; i < this.batches.length; i++) this.batches[i].visible = false;
    this.eye.copy(view, false);
    // Camera.copy leaves the reverse-depth flag on the destination.
    // Rebuild after copying the conventional gameplay projection.
    this.eye.updateProjectionMatrix();
    this.eye.matrixWorldAutoUpdate = false;
    this.target.setSize(w, h);
    r.setRenderTarget(this.target);
    r.clear();
    r.render(this.bed, this.eye);
    dropAttachments(r, 'DEPTH');
    this.texture.value = this.target.texture;
  }
}
