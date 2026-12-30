import { MathUtils, Uniform, type Vector3 } from 'three';
import { OUTPOST_COLLIDERS } from '../../soar/src/outpostColliders';
import type { Plinth } from '../../soar/src/roofConcrete';
import type { Roof } from '../../soar/src/rooftops';
import type { Vec3 } from '../../soar/src/world';

const LIMIT = 8;
const RANGE = 30;

// Only the continuous bases of the machines block the full strip of sky.
// A dish with separate feet, for example, keeps its open spaces.
const bases = new Map<string, Vec3>();
for (const [kind, parts] of Object.entries(OUTPOST_COLLIDERS)) {
  const base = parts.find(p => Array.isArray(p.shape) && p.foot.every(x => x === 0));
  if (base && Array.isArray(base.shape)) bases.set(kind, base.shape);
}

/** The light at a junction survives the occluder turning out of view.
 * Pack two vectors per base and limit selection by distance to its edge,
 * independent of screen position. */
export class RoofFootings {
  readonly count = new Uniform(0);
  readonly bases = new Uniform(new Float32Array(LIMIT * 8));
  private readonly slots = Array.from({ length: LIMIT + 1 }, () => ({
    distance: Infinity, x: 0, y: 0, z: 0, c: 0, s: 0, w: 0, d: 0, radius: 0, fade: 0,
  }));

  private add(eye: Vector3, [x, y, z]: Vec3, yaw: number, w: number, d: number, radius: number, fade: number) {
    const slots = this.slots;
    const dx = eye.x - x, dz = eye.z - z;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const distance = Math.hypot(eye.y - y, Math.max(0, Math.abs(dx * c - dz * s) - w),
      Math.max(0, Math.abs(dx * s + dz * c) - d)) + RANGE * (1 - fade);
    if (distance >= RANGE || distance >= slots[LIMIT].distance) return;
    const item = slots[LIMIT];
    let i = LIMIT;
    while (i > 0 && slots[i - 1].distance > distance) {
      slots[i] = slots[i - 1];
      i--;
    }
    slots[i] = item;
    item.distance = distance;
    item.x = x; item.y = y; item.z = z; item.c = c; item.s = s;
    item.w = w - radius; item.d = d - radius; item.radius = radius; item.fade = fade;
  }

  update(eye: Vector3, plinths: readonly Plinth[], sites: readonly Pick<Roof, 'block' | 'props' | 'coverage'>[]) {
    for (const item of this.slots) item.distance = Infinity;
    for (const { foot, yaw, width, depth, corner } of plinths) {
      this.add(eye, foot, yaw, width / 2, depth / 2, 0.83 * corner, 1);
    }
    for (const { block, coverage, props } of sites) {
      if (!coverage || eye.x + RANGE < block.min[0] || eye.x - RANGE > block.max[0]
          || eye.z + RANGE < block.min[2] || eye.z - RANGE > block.max[2]) continue;
      for (const { kind, foot, yaw, scale } of props) {
        const box = bases.get(kind);
        if (box) this.add(eye, foot, yaw, box[0] * scale / 2, box[2] * scale / 2, 0, coverage);
      }
    }
    // Retreat into the joint before a slot changes hands, even on a
    // crowded deck. Neighbouring washes are combined by minimum distance.
    const end = Math.min(RANGE, this.slots[LIMIT].distance), start = Math.min(15, end * 0.78);
    const data = this.bases.value;
    let i = 0;
    while (i < LIMIT && this.slots[i].distance < end) {
      const item = this.slots[i], j = 8 * i++;
      const fade = Math.max(1 - item.fade, MathUtils.smoothstep(item.distance, start, end));
      data[j] = item.x; data[j + 1] = item.y; data[j + 2] = item.z;
      // At full fade even a sample inside a bevel must clear the 70 cm wash.
      data[j + 3] = item.radius * (1 - fade) - 0.71 * fade;
      data[j + 4] = item.w; data[j + 5] = item.d; data[j + 6] = item.c; data[j + 7] = item.s;
    }
    this.count.value = i;
  }
}

export const FOOTING_LIGHT = /* glsl */ `
  uniform int footingCount;
  uniform vec4 footings[${2 * LIMIT}];

  // Interrupt a soft sky shadow with a few slanted marks across the
  // contact. Use the same roof-space projection through every turn.
  void footingLight(vec3 p, vec3 normal, float distanceM, vec3 sunlit,
                    inout vec3 direct, inout vec3 indirect, inout vec3 spec) {
    vec2 sheet = vec2(dot(vWallX, p.xz), dot(vec2(-vWallX.y, vWallX.x), p.xz));
    vec2 paper = mat2(0.93, -0.37, 0.37, 0.93) * sheet / vec2(2.54, 1.75);
    vec2 dx = dFdx(paper), dy = dFdy(paper);
    if (footingCount == 0 || wallMode == 0 || wallStrength <= 0. || normal.y < 0.88 || distanceM >= 31.) return;
    float gap = 0.70;
    for (int i = 0; i < footingCount; ++i) {
      vec4 base = footings[2 * i], box = footings[2 * i + 1];
      vec3 d = p - base.xyz;
      if (abs(d.y) > 0.05) continue;
      vec2 q = mat2(box.z, box.w, -box.w, box.z) * d.xz;
      float edge = length(max(abs(q) - box.xy, 0.)) - base.w;
      gap = min(gap, max(0., edge) + 14. * abs(d.y));
    }
    if (gap >= 0.70) return;
    float load = wallMode == 2 && paintConcrete ? clamp(wallBrush * brushwork, 0., 1.) : 0.;
    float drag = 0.;
    if (load > 0.) {
      vec4 mark = textureGrad(tWeather, vec3(paper, 1.), dx, dy) - 0.502;
      drag = load * clamp(dot(mark.rba, vec3(1.34, 0.94, 0.4)), -0.5, 0.5);
    }
    float skirt = 1. - smoothstep(0.015, 0.40, gap * (1. + 0.84 * drag));
    float core = 1. - smoothstep(0., 0.122, gap * (1. + 0.62 * drag));
    float stroke = mix(skirt, smoothstep(0.30, 0.74, skirt), load * 0.46);
    float amount = min(1., 1.11 * wallStrength);
    float occluded = amount * (0.49 * core + 0.32 * stroke);
    indirect *= 1. - occluded * vec3(1., 0.94, 0.74);
    spec *= 1. - 0.76 * occluded;
    direct *= 1. - 0.75 * amount * (0.25 * stroke + 0.75 * core) * vec3(1., 0.98, 0.89);
    indirect += 0.24 * occluded * sunlit * vec3(0.26, 0.36, 0.82);
  }
`;
