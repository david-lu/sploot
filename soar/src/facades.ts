import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// At distance mipmaps average thin frames with the air around them.
// Keep partially covered texels without closing up the larger openings.
export const FACADE_CUTOFF = 0.37;
type Facade = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

/** One lookup for the stroke value and both cutouts. Apply the paint
 * before saturation and lighting, with the same coverage in silhouette. */
export function bindFacadePaint(shader: THREE.WebGLProgramParametersWithUniforms, strength: string, silhouette = false) {
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <alphamap_fragment>', '')
    .replace('#include <color_fragment>', `
      vec3 facade = texture2D(alphaMap, vAlphaMapUv).rgb;
      float paintAmount = ${strength};
      diffuseColor.a *= mix(facade.g, facade.b, paintAmount);
      ${silhouette ? '' : `
        // Keep the seven baked shades as a glaze over the vertical wash.
        // The cutout above still gets the full brush coverage.
        float stroke = (facade.r - 128.0 / 255.0) * (255.0 / 126.0);
        diffuseColor.rgb *= 1.0 + vec3(0.37, 0.25, 0.12) * stroke * paintAmount;
      `}
      #include <color_fragment>`);
}

export async function loadFacades(url: string) {
  const { scene } = await new GLTFLoader().loadAsync(url);
  const result = new Map<number, Facade>();
  for (const object of scene.children) {
    const id = /^b(\d+)$/.exec(object.name);
    if (!id || !(object instanceof THREE.Mesh)) continue;
    const material = object.material as THREE.MeshStandardMaterial;
    const mask = material.map;
    if (!mask || !object.geometry.hasAttribute('uv1')) continue;
    mask.colorSpace = THREE.NoColorSpace;
    mask.anisotropy = 2;
    mask.wrapS = mask.wrapT = THREE.ClampToEdgeWrapping;
    material.map = null;
    material.alphaMap = mask;
    material.alphaTest = FACADE_CUTOFF;
    result.set(Number(id[1]), object);
  }
  if (!result.size) throw new Error('No façade masks were found.');
  return result;
}

/** Swap only the camera draw. The shadow batches hold their original mesh
 * and material. Changing detail needs no per-frame work. */
export class BakedFacades {
  private readonly switches: ((on: boolean) => void)[] = [];
  private loaded?: Map<number, Facade>;
  private pending?: Promise<Map<number, Facade>>;
  private requested = false;
  get enabled() { return this.requested; }

  register(id: number, mesh: THREE.InstancedMesh, makeMaterial: (source: Facade) => THREE.Material) {
    const original = { geometry: mesh.geometry, material: mesh.material };
    let baked: typeof original | undefined;
    const apply = (on: boolean) => {
      const facade = this.loaded?.get(id);
      if (on && !baked && facade) {
        // The instance buffer already contains the unpack transform of the
        // packed far mesh. Convert the planes to that space once, so flipping
        // the switch doesn't invalidate any instance matrices or fade slots.
        facade.matrixWorld.copy(mesh.userData.unpack);
        const geometry = facade.geometry.applyMatrix4(facade.matrixWorld.clone().invert());
        geometry.setAttribute('fade', original.geometry.getAttribute('fade'));
        geometry.setAttribute('slabAbove', original.geometry.getAttribute('slabAbove'));
        geometry.setAttribute('washScale', original.geometry.getAttribute('washScale'));
        baked = { geometry, material: makeMaterial(facade) };
      }
      const target = on && baked ? baked : original;
      mesh.geometry = target.geometry;
      mesh.material = target.material;
    };
    this.switches.push(apply);
    if (this.enabled) apply(true);
  }

  async setEnabled(on: boolean) {
    this.requested = on;
    if (on && !this.loaded) {
      try {
        this.pending ??= loadFacades(import.meta.env.BASE_URL + 'city/facades.glb');
        this.loaded = await this.pending;
      } catch (error) {
        this.requested = false;
        this.pending = undefined;
        throw error;
      }
    }
    for (const apply of this.switches) apply(this.enabled);
  }
}
