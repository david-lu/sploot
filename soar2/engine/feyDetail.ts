import * as THREE from 'three';
import { HERO_HEIGHT } from '../../soar/src/figureSize';
import { charcoalSurfaces } from '../../soar/src/charcoal';
import detailUrl from './fey-distance.bin?url&inline';

type Part = { geometry: THREE.BufferGeometry, full: THREE.BufferAttribute, chase: THREE.BufferAttribute };

// Bundle the small bake with this renderer. Its indices must be ready
// before the shadow skin is merged, even on a cold start.
function bakedIndices() {
  const base64 = detailUrl.split(';base64,')[1];
  if (!base64) return new ArrayBuffer(0);
  const bytes = atob(base64);
  const data = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i);
  return data.buffer;
}

export class FeyDetail {
  private readonly parts: Part[] = [];
  private readonly centre = new THREE.Vector3();
  private chase = false;

  constructor(private readonly root: THREE.Object3D, data: ArrayBuffer = bakedIndices()) {
    // Only the hair and two densely tessellated accessories are eligible.
    // Reuse the exact skinned vertices, UVs and normals at both distances.
    const offsets = new Map<number, { full: number, indices: Uint16Array }>();
    for (let i = 0; i < data.byteLength;) {
      if (i + 12 > data.byteLength || i % 4) return;
      const [vertices, full, count] = new Uint32Array(data, i, 3);
      i += 12;
      if (!count || count % 3 || count >= full || i + count * 2 > data.byteLength) return;
      const indices = new Uint16Array(data, i, count);
      if (indices.some(index => index >= vertices)) return;
      offsets.set(vertices, { full, indices });
      i += count * 2;
    }
    root.traverse(mesh => {
      if (!(mesh instanceof THREE.SkinnedMesh) || Array.isArray(mesh.material)) return;
      const kind = charcoalSurfaces.get(mesh.material);
      if (kind !== 'hair' && kind !== 'guards' && kind !== 'wraps') return;
      const geometry = mesh.geometry, full = geometry.index;
      const baked = offsets.get(geometry.attributes.position.count);
      if (!baked || full?.count !== baked.full) return;
      this.parts.push({ geometry, full, chase: new THREE.BufferAttribute(baked.indices, 1) });
    });
  }

  setChase(chase: boolean) {
    if (chase === this.chase) return;
    for (const part of this.parts) part.geometry.setIndex(chase ? part.chase : part.full);
    this.chase = chase;
  }

  update(camera: THREE.PerspectiveCamera, height: number, detailed: boolean) {
    // Use projected height, so zooming in also restores the original.
    // Keep a dead band through changes in flight FOV and pixel ratio.
    this.centre.copy(this.root.position).y += HERO_HEIGHT * 0.5;
    const distance = camera.position.distanceTo(this.centre);
    const pixels = 0.5 * height * camera.projectionMatrix.elements[5] * HERO_HEIGHT / Math.max(distance, 0.01);
    this.setChase(!detailed && distance > (this.chase ? 2.6 : 3.1) && pixels < (this.chase ? 590 : 510));
  }
}
