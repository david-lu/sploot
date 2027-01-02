import * as THREE from 'three';
import type { SolidPiece } from '../../soar/src/solid';
import { CELL, CELLS, FAR } from './distanceField';
import type { FieldRequest } from './distanceFieldWorker';

const SIZE = CELL * CELLS;
/** The grid moves by whole steps, so that a wall keeps the same samples. */
const STEP = 8 * CELL;

/** The walls around the eye as distances, for tracing light past things that
 * are off the screen or hidden. Built in a worker. Until it arrives, or while
 * flying faster than it can follow, the contact pass uses the visible depth. */
export class SkyField {
  readonly uniforms = {
    tWalls: new THREE.Uniform<THREE.Data3DTexture>(this.blank()),
    wallsOrigin: new THREE.Uniform(new THREE.Vector3()),
    wallsOn: new THREE.Uniform(false),
  };
  enabled = true;
  private pieces: readonly SolidPiece[] = [];
  private worker?: Worker;
  private held = new Set<number>();
  private waiting = false;
  private ready = false;
  private key = '';

  private blank() {
    return new THREE.Data3DTexture(new Uint8Array([255]), 1, 1, 1);
  }

  setWalls(pieces: readonly SolidPiece[]) {
    this.pieces = pieces;
    this.worker?.terminate();
    this.worker = undefined;
    this.held.clear();
    this.waiting = this.ready = false;
    this.key = '';
    if (!pieces.length || typeof Worker === 'undefined') return;
    try {
      this.worker = new Worker(new URL('./distanceFieldWorker.ts', import.meta.url), { type: 'module' });
    } catch { return; }
    this.worker.onmessage = ({ data }: MessageEvent<{ origin: number[]; bytes: Uint8Array<ArrayBuffer> }>) => {
      this.waiting = false;
      this.ready = true;
      let texture = this.uniforms.tWalls.value;
      if (texture.image.width !== CELLS) {
        texture.dispose();
        texture = this.uniforms.tWalls.value = new THREE.Data3DTexture(data.bytes, CELLS, CELLS, CELLS);
        texture.name = 'Soar2 · wall distances';
        texture.format = THREE.RedFormat;
        texture.minFilter = texture.magFilter = THREE.LinearFilter;
        texture.unpackAlignment = 1;
      } else texture.image.data = data.bytes;
      texture.needsUpdate = true;
      this.uniforms.wallsOrigin.value.fromArray(data.origin);
    };
    this.worker.onerror = error => {
      console.warn('Keeping the screen-space sky shade', error.message);
      this.worker?.terminate();
      this.worker = undefined;
      this.ready = false;
    };
  }

  update(eye: THREE.Vector3) {
    this.uniforms.wallsOn.value = this.enabled && this.ready;
    if (!this.worker || !this.enabled || this.waiting) return;
    const origin = eye.toArray().map(v => Math.round((v - SIZE / 2) / STEP) * STEP) as FieldRequest['origin'];
    const key = origin.join();
    if (key === this.key) return;
    this.key = key;
    const ids: number[] = [], added: FieldRequest['added'] = [];
    this.pieces.forEach((piece, id) => {
      const { bounds, centre, reach } = piece;
      for (let a = 0; a < 3; a++) {
        const lo = bounds ? bounds[0][a] : centre[a] - reach, hi = bounds ? bounds[1][a] : centre[a] + reach;
        if (hi < origin[a] - FAR || lo > origin[a] + SIZE + FAR) return;
      }
      ids.push(id);
      if (this.held.has(id)) return;
      const { vertices, indices } = piece.mesh();
      const triangles = new Float32Array(indices.length * 3);
      for (let i = 0; i < indices.length; i++) for (let a = 0; a < 3; a++) triangles[3 * i + a] = vertices[3 * indices[i] + a];
      added.push({ id, triangles });
    });
    this.held = new Set(ids);
    this.waiting = true;
    this.worker.postMessage({ origin, ids, added } satisfies FieldRequest, added.map(a => a.triangles.buffer));
  }
}

export const SKY_FIELD_GLSL = /* glsl */ `
  uniform highp sampler3D tWalls;
  uniform vec3 wallsOrigin;
  uniform bool wallsOn;

  // Full strength inside the grid, gone before the longest cone leaves it.
  float fieldShare(vec3 p) {
    if (!wallsOn) return 0.;
    vec3 edge = ${(SIZE / 2).toFixed(3)} - abs(p - wallsOrigin - ${(SIZE / 2).toFixed(3)});
    return smoothstep(1.5, 6., min(edge.x, min(edge.y, edge.z)));
  }

  float wallGap(vec3 p) {
    return ${FAR.toFixed(1)} * textureLod(tWalls, (p - wallsOrigin) / ${SIZE.toFixed(3)}, 0.).r;
  }

  // The narrowest gap along a cone of sky, as a share of its width. Return
  // the distance to it as well, which is where its light bounces from.
  vec2 skyCone(vec3 p, vec3 dir) {
    float open = 1., at = 0., t = 0.45;
    for (int i = 0; i < 5; i++) {
      float gap = wallGap(p + dir * t) / (0.5 * t);
      // Let a distant wall go, like the haze of light in front of it.
      gap = mix(gap, 1., smoothstep(2.5, 9., t));
      if (gap < open) { open = gap; at = t; }
      t *= 1.8;
    }
    return vec2(open, at);
  }
`;
