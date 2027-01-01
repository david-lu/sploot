import * as THREE from 'three';
import { HERO_HEIGHT } from '../../soar/src/figureSize';
import { charcoalSurfaces } from '../../soar/src/charcoal';
import detailUrl from './fey-distance.bin?url&inline';

type Part = { geometry: THREE.BufferGeometry, full: THREE.BufferAttribute, chase: THREE.BufferAttribute };

// Centres and approximate radii in metres for the two folded legs and palms.
const rider = [['upperLeg', 0.115], ['lowerLeg', 0.076], ['foot', 0.06], ['toe', 0.045], ['hand', 0.055]] as const;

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
  private readonly feet: (THREE.Object3D | undefined)[];
  private readonly supports: { joint: THREE.Object3D | undefined, radius: number }[];
  private readonly centre = new THREE.Vector3();
  private chase = false;

  constructor(private readonly root: THREE.Object3D, data: ArrayBuffer = bakedIndices()) {
    this.feet = ['footL', 'toeL', 'footR', 'toeR'].map(name => root.getObjectByName(name));
    this.supports = ['L', 'R'].flatMap(side => rider.map(([name, radius]) =>
      ({ joint: root.getObjectByName(name + side), radius })));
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

  /** RasterScene updated the joints before drawing the atlas. Pack the start and
   * slope of each contact line in metres, plus its inverse squared run.
   * Use the standing clearances from Character.bootClearance. */
  writeSoles(lines: THREE.Matrix4) {
    const a = lines.elements;
    a[3] = 0;
    if (!this.root.visible) return;
    for (let i = 0; i < 4; i += 2) {
      const heel = this.feet[i]?.matrixWorld.elements, toe = this.feet[i + 1]?.matrixWorld.elements;
      if (!heel || !toe) return;
      const k = 4 * i;
      a[k] = heel[12];
      a[k + 1] = heel[13] - 0.07;
      a[k + 2] = heel[14];
      const dx = a[k + 4] = toe[12] - a[k];
      a[k + 5] = toe[13] - 0.02 - a[k + 1];
      const dz = a[k + 6] = toe[14] - a[k + 2];
      a[k + 7] = 1 / Math.max(0.001, dx * dx + dz * dz);
    }
    a[3] = 1;
  }

  /** The curved hide can meet the side of a boot or knee. Keep the
   * actual joint centres here, independent of the floor clearances. */
  writeRider(points: Float32Array) {
    points[3] = 0;
    if (!this.root.visible) return;
    for (let i = 0; i < this.supports.length; i++) {
      const { joint, radius } = this.supports[i];
      if (!joint) { points[3] = 0; return; }
      const m = joint.matrixWorld.elements;
      points[4 * i] = m[12];
      points[4 * i + 1] = m[13];
      points[4 * i + 2] = m[14];
      points[4 * i + 3] = radius;
    }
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
