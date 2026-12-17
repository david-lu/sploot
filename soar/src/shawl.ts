import * as THREE from 'three';
import type { Flyer } from './flight';
import { CapeCloth, sample } from './capeCloth';
import { RIDER_DROP, RIDER_Z, TAIL_KICK, TAIL_SWEEP, tailSway, type Walrus } from './walrus';

/**
 * One continuous wrap. The top edge sits around the neck, the lower edge
 * runs from the breast over both arms to a point behind the calves. The
 * same two places in that edge slide out to her hands as she spreads it.
 *
 * Work in metres in the chest's frame, with the neck as origin. Each half
 * has twelve intervals, from the front fold (0), over the arm (5), to the
 * centre of her back (12). The extra column closes the UV seam in front.
 */
const HALF = 12, ARM = 5, SUB = 4, COLS = 2 * HALF * SUB, ROWS = 32;
const V = THREE.Vector3, { lerp, smoothstep, clamp } = THREE.MathUtils;
type Point = THREE.Vector3;
type Air = Pick<Flyer, 'vel' | 'tuck' | 'lift' | 'airBrake'> & Partial<Pick<Flyer, 'walrus' | 'mode' | 'renderAlpha' | 'yaw'>>;
type Rail = [Point, Point, Point, Point, Point];

// The guides move but the sample points along the periodic spline do not.
const columns = Array.from({ length: COLS + 1 }, (_, j) => {
  const u = j / SUB, k = Math.floor(u), a = u - k, b = 1 - a;
  const d = Math.abs(HALF - u);
  return {
    k, w0: b ** 3 / 6, w1: (4 - 6 * a * a + 3 * a ** 3) / 6,
    w2: (4 - 6 * b * b + 3 * b ** 3) / 6, w3: a ** 3 / 6,
    rear: 1 - smoothstep(d, 4, 7), chest: 1 - smoothstep(HALF - d, 1, 4.5),
    fold: Float64Array.from({ length: ROWS + 1 }, (_, i) => Math.cos(d * 3.7 + i / ROWS * 0.85)),
  };
});

/** Keep the fabric just outside the moving arms and legs between the guides. */
function capsule(start: Point, end: Point, radius: number, tip = radius) {
  const axis = end.clone().sub(start), length2 = axis.lengthSq() || 1;
  const pad = Math.max(radius, tip);
  const lo = start.clone().min(end).addScalar(-pad), hi = start.clone().max(end).addScalar(pad);
  const offset = new V();
  function project(p: Point) {
    if (p.x < lo.x || p.x > hi.x || p.y < lo.y || p.y > hi.y || p.z < lo.z || p.z > hi.z) return;
    offset.subVectors(p, start);
    const t = clamp(offset.dot(axis) / length2, 0, 1);
    const r = lerp(radius, tip, t);
    const d = offset.addScaledVector(axis, -t).lengthSq();
    if (d < r * r && d > 1e-12) {
      p.addScaledVector(offset, r / Math.sqrt(d) - 1);
      return true;
    }
    return false;
  }
  return { lo, hi, project };
}

/** A rounded patch under the loose folds. Work in the same frame as the
 * animated hide, so the fabric stays on the back through a bank or dive. */
function walrusBack(w: Walrus, alpha: number, neck: Point, chest: THREE.Quaternion) {
  const seat = new V(...w.seat).lerp(new V(...w.previous), 1 - alpha);
  seat.y += w.heave;
  const local = new THREE.Quaternion().setFromEuler(new THREE.Euler(w.nod, w.yaw, w.bank, 'YXZ')).invert();
  const origin = neck.clone().sub(seat).applyQuaternion(local);
  origin.y -= RIDER_DROP;
  origin.z += RIDER_Z;
  local.multiply(chest);
  const up = new V(0, 1, 0).applyQuaternion(local.clone().invert());
  const q = new V(), { sweep, kick } = w;
  return (p: Point) => {
    if (p.dot(up) + origin.y > -0.17) return;
    const { x, y, z } = q.copy(p).applyQuaternion(local).add(origin);
    const sway = tailSway(z);
    const across = x - TAIL_SWEEP * sweep * sway, along = z - 0.24;
    const crown = -0.19 - 0.3 * along * along - 0.58 * Math.min(0, z + 0.45) ** 2 + TAIL_KICK * kick * sway;
    const surface = crown - (0.70 + 0.59 * smoothstep(z, -0.36, 0.47)) * across * across;
    if (y < surface) p.addScaledVector(up, surface - y);
  };
}

// Bin the limb bounds along each axis once per pose. The 13–15 capsules fit in a
// single mask. The end bins include everything beyond the usual range of the wrap.
function bin(x: number) { return Math.max(0, Math.min(31, Math.floor(x * 8) + 16)); }
type Limb = ReturnType<typeof capsule>;
class LimbBounds {
  private x = new Uint16Array(32);
  private y = new Uint16Array(32);
  private z = new Uint16Array(32);

  update(limbs: Limb[]) {
    this.x.fill(0); this.y.fill(0); this.z.fill(0);
    for (let k = 0; k < limbs.length; k++) {
      const { lo, hi } = limbs[k];
      for (let i = bin(lo.x); i <= bin(hi.x); i++) this.x[i] |= 1 << k;
      for (let i = bin(lo.y); i <= bin(hi.y); i++) this.y[i] |= 1 << k;
      for (let i = bin(lo.z); i <= bin(hi.z); i++) this.z[i] |= 1 << k;
    }
  }

  candidates(p: Point) { return this.x[bin(p.x)] & this.y[bin(p.y)] & this.z[bin(p.z)]; }

  clear(p: Point, limbs: Limb[]) {
    let mask = this.candidates(p);
    while (mask) {
      const k = 31 - Math.clz32(mask & -mask);
      // Preserve the order of corrections. A push can move p into a different bin.
      if (limbs[k].project(p)) mask = this.candidates(p) & (-2 << k);
      else mask &= mask - 1;
    }
  }
}

/** Accumulate the same area-weighted normals in index order as Three.
 * The cloth has tightly packed xyz buffers, with no interleaving or skinning. */
function surfaceNormals(geometry: THREE.BufferGeometry) {
  const p = geometry.attributes.position.array, normal = geometry.attributes.normal;
  const n = normal.array, index = geometry.index!.array;
  n.fill(0);
  for (let i = 0; i < index.length; i += 3) {
    const a = 3 * index[i], b = 3 * index[i + 1], c = 3 * index[i + 2];
    const x = p[c] - p[b], y = p[c + 1] - p[b + 1], z = p[c + 2] - p[b + 2];
    const u = p[a] - p[b], v = p[a + 1] - p[b + 1], w = p[a + 2] - p[b + 2];
    const nx = y * w - z * v, ny = z * u - x * w, nz = x * v - y * u;
    n[a] += nx; n[a + 1] += ny; n[a + 2] += nz;
    n[b] += nx; n[b + 1] += ny; n[b + 2] += nz;
    n[c] += nx; n[c + 1] += ny; n[c + 2] += nz;
  }
  for (let i = 0; i < n.length; i += 3) {
    const x = n[i], y = n[i + 1], z = n[i + 2];
    const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    n[i] *= inv; n[i + 1] *= inv; n[i + 2] *= inv;
  }
  normal.needsUpdate = true;
}

export class Shawl extends THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial> {
  private readonly bounds = new LimbBounds();
  private readonly ring = Array.from({ length: 2 * HALF }, () => new V());
  private readonly cloth = new CapeCloth(ARM + 1, 2 * HALF - ARM - 1);
  private readonly lastHip = new V();
  private hemAngle = 0;

  /** Lowest direction a lock of hair can take from p. Look a little
   * beyond the next joint so the strands round the moving folds. */
  hairClearance(p: Point) {
    const a = this.geometry.attributes.position.array;
    // A lock is about 16 mm deep on the inside. Leave more room for
    // the wider outer layers where the shoulders lift the cloth.
    const clearance = lerp(0.016, 0.04, smoothstep(Math.abs(p.x), 0.04, 0.1));
    let angle = -0.65;
    // The same contact grid in both meshes. Step by packed xyz offsets
    // so checking each link doesn't need a division per contact point.
    const width = COLS / this.stride + 1;
    const step = 6 / this.stride, edge = (ARM + 1) * SUB / 2;
    for (let row = 0; row <= ROWS / 2; row++) {
      const end = (row * width + COLS / 2 - edge) * step;
      for (let v = (row * width + edge) * step; v <= end; v += step) {
        const x = a[v] - p.x;
        if (Math.abs(x) > 0.08) continue;
        const y = p.y - a[v + 1], z = p.z - a[v + 2];
        const r2 = y * y + z * z;
        if (r2 > 0.24 ** 2 || (y < 0 && z < 0)) continue;
        const r = Math.sqrt(r2);
        const pad = clearance - x * x * 2;
        const tangent = Math.atan2(z, y) + Math.asin(Math.min(1, pad / Math.max(r, 1e-5)));
        angle = Math.max(angle, tangent - 5 * Math.max(0, r - 0.09));
      }
    }
    return Math.min(1.75, angle);
  }

  private readonly full: THREE.BufferGeometry;
  private readonly coarse = Shawl.surface(2);
  private stride = 1;

  // Both meshes use the same guides, cloth simulation and contact points.
  // Only the interpolated surface between the guides changes.
  setPerformanceMode(on: boolean) {
    this.stride = on ? 2 : 1;
    this.geometry = on ? this.coarse : this.full;
  }

  private static surface(stride: number) {
    const cols = COLS / stride, rows = ROWS / stride;
    const geo = new THREE.BufferGeometry(), count = (cols + 1) * (rows + 1);
    const uv = new Float32Array(count * 2), index: number[] = [];
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) {
      const a = i * (cols + 1) + j, c = a + cols + 1;
      uv[2 * a] = j / cols;
      uv[2 * a + 1] = i / rows;
      if (i < rows && j < cols) index.push(a, c, a + 1, a + 1, c, c + 1);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    return geo;
  }

  constructor() {
    super(Shawl.surface(1), new THREE.MeshLambertMaterial({ map: clothTexture(), side: THREE.DoubleSide }));
    this.full = this.geometry;
    this.visible = false;
    this.frustumCulled = false;
  }

  pose(bones: ReadonlyMap<string, THREE.Bone>, f: Air, open: number, buffet: number, time: number, dt: number,
      support?: { weight: number; point: Point; normal?: Point; slide?: number }, climb = 0) {
    bones.get('neck')!.getWorldPosition(this.position);
    bones.get('chest')!.getWorldQuaternion(this.quaternion);
    const inv = this.quaternion.clone().invert();
    const bone = (name: string) => new V().setFromMatrixPosition(bones.get(name)!.matrixWorld).sub(this.position).applyQuaternion(inv);
    // First she gathers her arms in, then the ends slide down to her hands.
    const deploy = smoothstep(open, 0.33, 1), spread = deploy * (1 - 0.72 * f.tuck);
    const hip = new V().setFromMatrixPosition(bones.get('hips')!.matrixWorld);
    const reset = !this.visible || hip.distanceTo(this.lastHip) > 3 + Math.hypot(...f.vel) * dt;
    if (reset) this.hemAngle = 0;
    this.lastHip.copy(hip);
    const yaw = f.yaw ?? 0;
    const slide = support?.slide && support.normal ? {
      weight: support.slide,
      trail: new V(-Math.sin(yaw), 0, -Math.cos(yaw)).projectOnPlane(support.normal).normalize().applyQuaternion(inv),
    } : undefined;
    const { rails, limbs } = this.drape(bone, deploy, spread, dt, support?.weight ?? 0, f.mode === 'mounted', climb, slide);
    let ground;
    if (support) {
      // Project the support plane into the chest frame, including a
      // bank under a slide so the trailing hem skims the slope.
      const up = support.normal?.clone() ?? new V(0, 1, 0);
      const floor = support.point.dot(up) - this.position.dot(up) + 0.012;
      ground = { up: up.applyQuaternion(inv), floor };
    }
    const w = f.walrus;
    // The back projects cloth upwards. Keep the cape hanging freely
    // beneath him until the paddle has lifted Fey past his shoulder.
    const below = w?.entry?.kind === 'flipper' && hip.y < w.seat[1];
    const back = w && !below && (f.mode === 'mounted' || w.departure)
      ? walrusBack(w, f.renderAlpha ?? 1, this.position, this.quaternion) : undefined;
    // Keep both samples of the trailing cloth above the slide surface
    // so the hem doesn't spring out of the floor as she rises.
    const contact = ground && slide
      ? (p: Point) => p.addScaledVector(ground.up, Math.max(0, ground.floor - p.dot(ground.up))) : back;
    const folds = this.cloth.step(rails, inv, f, deploy, spread, buffet, time, dt, reset, contact, Math.max(climb, slide?.weight ?? 0));
    const camber = 0.044 + 0.08 * f.airBrake + 0.05 * clamp(f.lift / 8, 0, 1);
    this.updateSurface(folds, limbs, deploy, spread, camber, ground, back);
    this.visible = true;
  }

  /** The guide curves of the wrap, and the limbs it has to clear between them. */
  private drape(bone: (name: string) => Point, deploy: number, spread: number, dt: number, roll: number, riding: boolean,
      climb: number, slide?: { weight: number; trail: Point }) {
    const hips = bone('hips'), spine = bone('spine');
    const bend = smoothstep(hips.z, 0.12, 0.2);
    const rails: Rail[] = [], seat = hips.clone().add(new V(0, -0.08, 0));
    const limbs = [capsule(seat, hips, 0.138, 0.111)];
    // Below the waist the cloth swings in an arc over the trailing foot.
    // Lift with the heel immediately, then settle as the foot comes down.
    const clearance = (p: Point) => Math.atan2(-p.z, Math.max(0.2, -p.y - 0.28));
    // When she pitches over a lip, the free end hangs from the hips,
    // not along the chest. Limit its swing by the two supporting legs.
    const gravity = new V(0, -1, 0).applyQuaternion(this.quaternion.clone().invert());
    let hang = Math.atan2(gravity.z, -gravity.y) - 0.12;
    let kick = 0;
    const leg = (side: string) => {
      const knee = bone('lowerLeg' + side), ankle = bone('foot' + side), toe = bone('toe' + side);
      limbs.push(capsule(bone('upperLeg' + side), knee, 0.092, 0.06), capsule(knee, ankle, 0.066, 0.045));
      if (ankle.z < -0.35) {
        const heel = ankle.clone().addScaledVector(new V(0, 0.06, -0.05), smoothstep(-ankle.z, 0.38, 0.6));
        limbs.push(capsule(heel, toe, 0.105, 0.095));
      }
      kick = Math.max(kick, clearance(knee), clearance(ankle), clearance(toe));
      if (climb) for (const point of [knee, ankle]) {
        if (point.y < hips.y - 0.04) hang = Math.min(hang, Math.atan2(point.z - hips.z, hips.y - point.y));
      }
      return knee.clone().lerp(ankle, 0.55);
    };
    const midCalf = leg('L').lerp(leg('R'), 0.5);
    // When a foot swings up towards her back the sole can rise above the
    // ankle. Leave room for it under the low folds as they catch up.
    const heel = Math.min(1.5, kick + 0.2 * smoothstep(kick, 0.38, 0.9));
    this.hemAngle = Math.max(heel * (1 - deploy) * (1 - (slide?.weight ?? 0)), this.hemAngle * Math.exp(-6 * dt));
    const down = Math.cos(this.hemAngle), rearward = Math.sin(this.hemAngle);
    let thrownBack = 0;
    for (const side of ['L', 'R'] as const) {
      const sign = side === 'L' ? 1 : -1;
      const column = (j: number) => (2 * HALF + sign * j) % (2 * HALF);
      const at = (x: number, y: number, z: number) => new V(sign * x, y, z);

      const shoulder = bone('upperArm' + side), elbow = bone('lowerArm' + side), wrist = bone('hand' + side);
      const finger = bone('middle1' + side);
      limbs.push(capsule(shoulder, elbow, 0.055, 0.05), capsule(elbow, wrist, 0.063, 0.042),
        capsule(wrist, finger, 0.039, 0.034), capsule(wrist, bone('thumb3' + side), 0.038, 0.036));
      const along = elbow.clone().sub(shoulder).normalize();
      const out = at(1, 0, 0).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(at(0, -1, 0), along));
      const front = new V().crossVectors(along, out).multiplyScalar(sign);
      const grip = wrist.clone().lerp(finger, 1.25).addScaledVector(out, 0.075).addScaledVector(front, -0.038);

      // Lift with her clavicles in a leap. In the riding pose they also
      // drop as she leans forward, so let the yoke settle with them.
      const rise = Math.max(riding ? -0.04 : 0, shoulder.y + 0.03);
      const set = (j: number, ...points: Rail) => {
        const over = 1 - smoothstep(Math.abs(j - ARM), 1, 4);
        points[0].y += rise * over * 0.3;
        points[1].y += over * (rise + 0.019 * Math.max(0, along.z));
        points[1].z += over * (shoulder.z + 0.013);
        // On a high bank the wing passes between the neck and raised arm.
        if (j >= 3 && j <= 7) {
          const bank = spread * smoothstep(along.y, 0.25, 0.7);
          points[1].lerp(points[0].clone().lerp(points[2], 0.48), bank);
        }
        rails[column(j)] = points;
      };
      // The climbing folds cover the shoulder but end above the elbow.
      const sleeve = 1 - 0.4 * climb;
      const arm = (t: number, x: number, z: number) => shoulder.clone().lerp(elbow, t * sleeve)
        .addScaledVector(out, x).addScaledVector(front, z);
      const forearm = (t: number, x: number, z: number) => elbow.clone().lerp(wrist, t).addScaledVector(out, x).addScaledVector(front, z);
      const onArm = (t: number, x: number, z: number, wing: Point) => arm(t, 0.84 * x, 0.86 * z).lerp(wing, spread);

      // A scoop under the toggle, draped across the chest. The fabric
      // rolls back at the collar and slopes gently out over the clavicles.
      set(0, at(0, -0.051, 0.065), at(0, -0.081, 0.104), at(0, -0.119, 0.137), at(0, -0.165 + bend * 0.02, 0.147), at(0, -0.203 + bend * 0.047, 0.14));
      set(1, at(0.031, -0.03, 0.057), at(0.052, -0.062, 0.091), at(0.054, -0.098, 0.12), at(0.055, -0.134, 0.137), at(0.056, -0.168 + bend * 0.023, 0.133));
      set(2, at(0.047, -0.012, 0.037), at(0.086, -0.034, 0.067), at(0.097, -0.069, 0.095), at(0.104, -0.109, 0.111), at(0.105, -0.15, 0.106));
      set(3, at(0.055, 0.006, 0.026), at(0.106, -0.012, 0.05),
        onArm(0.18, 0.006, 0.084, arm(0.23, 0.016, 0.072)),
        onArm(0.39, 0.009, 0.085, arm(0.56, 0.018, 0.067)),
        onArm(0.59, 0.01, 0.086, arm(0.95, 0.018, 0.058)));
      set(4, at(0.057, 0.017, 0.015), at(0.127, 0.005, 0.028),
        onArm(0.21, 0.053, 0.056, arm(0.32, 0.054, 0.04)),
        onArm(0.46, 0.06, 0.057, arm(0.88, 0.052, 0.036)),
        onArm(0.69, 0.064, 0.062, forearm(0.6, 0.061, 0.036)));
      set(ARM, at(0.058, 0.021, -0.002), at(0.141, 0.009, -0.012),
        onArm(0.24, 0.074, 0, arm(0.52, 0.068, -0.004)),
        onArm(0.5, 0.079, 0, forearm(0.12, 0.078, -0.013)),
        onArm(0.83, 0.082, 0.002, grip));

      // The rear of the same fold opens away from the arm in a long
      // diagonal to the tip. A backswing carries the fold with the elbow.
      const trail = Math.max(0, -elbow.z - 0.025) * (1 - climb);
      const back = (k: number) => {
        const s = (k - ARM) / (HALF - ARM), drop = 0.83 * s;
        const hem = at(0.26 * (1 - s ** 2.25), -0.235 - drop * down, -0.124 - 0.026 * s - drop * rearward);
        hem.z -= trail * (1 - s * s);
        hem.x += hips.x * s;
        hem.z = Math.min(hem.z, hips.z - 0.146);
        if (slide) {
          // Let the tip trail along her path as the chest turns sideways.
          const tip = at(0.24 * (1 - s * s), -0.15, -0.14)
            .addScaledVector(slide.trail, drop).addScaledVector(gravity, 0.15 * s);
          tip.x += gravity.x * 0.42 * s;
          hem.lerp(tip, slide.weight * smoothstep(s, 0.05, 0.75));
        }
        if (climb) {
          const length = Math.max(0, hips.y + 0.235 + drop);
          hem.y = lerp(hem.y, hips.y - length * Math.cos(hang), climb);
          hem.z = lerp(hem.z, hips.z - 0.19 + length * Math.sin(hang), climb);
        }
        // Let the long folds fall onto the back as she leans forward to reach the neck.
        if (riding) hem.z += 0.2 * s * s;
        // Draw the point around the hips as the shoulders turn under her.
        if (roll > 0) hem.lerp(at(0.19 * (1 - s * s), -0.16 - 0.14 * s, -0.12).addScaledVector(hips, 0.42 * s), roll);
        const wing = grip.clone().lerp(midCalf, s);
        wing.y -= 0.035 * Math.sin(s * Math.PI) + 0.045 * s;
        wing.z -= 0.176 * s + 0.125 * Math.sin(s * Math.PI);
        return hem.lerp(wing, spread);
      };
      const elbowFold = arm(0.86, 0.065, -0.08);
      // As an arm turns overhead the local outside direction rotates
      // inwards. Let the rear edge hang over the upper arm instead.
      const cover = lerp(shoulder.x, elbow.x, 0.52);
      elbowFold.x += sign * climb * Math.max(0, (cover - elbowFold.x) * sign);
      elbowFold.z = Math.min(elbowFold.z, lerp(shoulder.z, elbow.z, sleeve) - 0.075);
      set(6, at(0.057, 0.023, -0.017), at(0.139, 0.003, -0.051),
        onArm(0.26, 0.057, -0.055, arm(0.45, 0.04, -0.063)),
        onArm(0.61, 0.073, -0.08, arm(0.97, 0.01, -0.114)),
        elbowFold.lerp(back(6), spread)
          .addScaledVector(out, 0.116 * Math.sin(deploy * Math.PI)));
      set(7, at(0.058, 0.021, -0.034), at(0.124, -0.008, -0.077),
        onArm(0.33, 0.023, -0.102, arm(0.32, 0, -0.111)),
        arm(0.82, 0.047, -0.128).lerp(back(7), 0.29).lerp(arm(1, 0, -0.107).add(at(-0.01, -0.058, 0)), spread),
        back(7));
      for (let j = 8; j <= HALF; j++) {
        const u = (HALF - j) / 4, hem = back(j);
        const yoke = at(0.112 * u, -0.067 + 0.043 * u * u, -0.106 + 0.014 * u - 0.11 * trail * u * u);
        const waist = at(0.153 * u, -0.255 + 0.09 * u, -0.112 - trail * u ** 3 * 0.75);
        waist.x += spine.x;
        const mid = waist.clone().lerp(hem, 0.5);
        mid.z = Math.min(mid.z, hips.z - 0.167 - trail * u ** 3);
        if (climb) {
          const drop = Math.max(0, hips.y - mid.y);
          mid.z = lerp(mid.z, hips.z - 0.18 + drop * Math.sin(hang), climb);
        }
        const neckline = at(0.049 * u, 0.021, -0.064 + 0.019 * u * u);
        waist.lerp(yoke.clone().lerp(hem, 0.31), spread);
        mid.lerp(yoke.clone().lerp(hem, 0.64), spread);
        set(j, neckline, yoke, waist, mid, hem);
      }
      // A backswing across the spine lifts the fabric off the back.
      const behind = (1 - smoothstep(elbow.x * sign, 0.126, 0.19)) * smoothstep(-elbow.z, 0.12, 0.2);
      if (behind > 0) {
        thrownBack = Math.max(thrownBack, behind * (0.1 - Math.min(wrist.z, elbow.z, finger.z)));
        for (let i = 1; i < 5; i++) {
          const point = rails[column(3)][i];
          point.z = lerp(point.z, 0.095, behind);
        }
      }
      // With her arms overhead (rolls and getting up), the fabric slips
      // in from the shoulders to the gap either side of her neck.
      // Reaching forward to rest her hands on the walrus leaves the
      // shoulders covered. Only a genuine overhead lift gathers the wrap.
      const reaching = riding ? 0 : smoothstep(along.z, 0.65, 0.9) * smoothstep(along.y, -0.33, -0.23)
        * (1 - smoothstep(elbow.x * sign, 0.16, 0.2) * (1 - smoothstep(shoulder.y, -0.015, -0.006)));
      const raised = Math.max(reaching, smoothstep(along.y, 0.04, 0.5)) * (1 - spread) * (1 - climb);
      if (raised > 0) {
        const gather = (j: number, edge: Point) => {
          const path = rails[column(j)];
          for (let i = 1; i <= 4; i++) {
            const q = path[0].clone().lerp(edge, i / 4);
            q.y += 0.008 * Math.sin(i * Math.PI / 4);
            q.z += (j < ARM ? 1 : -1) * 0.014 * Math.sin(i * Math.PI / 4);
            path[i].lerp(q, raised);
          }
        };
        gather(2, at(0.077, -0.121, 0.131));
        gather(3, at(0.074, -0.057, 0.105));
        gather(4, at(0.062, 0.018, 0.058));
        gather(5, at(0.065, 0.058, 0));
        gather(6, at(0.075, 0.029, -0.075));
        gather(7, at(0.142, -0.16, -0.16));
      }
    }

    if (thrownBack > 0) {
      for (let j = 7; j <= 2 * HALF - 7; j++) {
        for (let i = 1; i <= 4; i++) {
          const point = rails[j][i];
          point.z = Math.min(point.z, -thrownBack * (i === 1 ? 0.49 : 1));
        }
      }
    }
    return { rails, limbs };
  }

  private updateSurface(rails: Point[][], limbs: Limb[], deploy: number, spread: number, camber: number,
    ground?: { up: Point; floor: number }, back?: (p: Point) => void) {
    this.bounds.update(limbs);
    const position = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    const p = new V(), ring = this.ring, n = ring.length;
    const stride = this.stride, cols = COLS / stride;
    let vertex = 0;
    for (let i = 0; i <= ROWS; i += stride) {
      const t = i / ROWS;
      const billow = camber * Math.sin(t * Math.PI);
      const lip = smoothstep(t, 0.14, 0.31) * (1 - smoothstep(t, 0.31, 0.39));
      const cowl = 0.007 * Math.sin(t * Math.PI * 6) * Math.sin(t * Math.PI);
      // Let the fixed pleats fade into the moving folds below the yoke.
      const ripple = Math.sin(t * 2.45) * (1 - 0.55 * (1 - deploy) * smoothstep(t, 0.3, 0.95));
      for (let k = 0; k < n; k++) sample(rails[k], t, ring[k]);
      for (let j = 0; j <= COLS; j += stride) {
        // A periodic cubic spline across the folds, including both centres.
        const { k, w0, w1, w2, w3, rear, chest, fold } = columns[j];
        p.set(0, 0, 0)
          .addScaledVector(ring[(k + n - 1) % n], w0)
          .addScaledVector(ring[k % n], w1)
          .addScaledVector(ring[(k + 1) % n], w2)
          .addScaledVector(ring[(k + 2) % n], w3);
        p.z -= rear * (0.014 * fold[i] * ripple * (1 - spread) + spread * billow);
        p.y += rear * t * t * 0.004 * fold[i];
        // Return the top fold over the fabric below the collar.
        p.z += (cowl + 0.012 * lip) * chest - 0.013 * lip * rear;
        p.y += lip * (0.003 - 0.009 * chest - 0.014 * rear);
        p.x += (j < COLS / 2 ? 1 : -1) * 0.004 * lip * (1 - rear - chest);
        this.bounds.clear(p, limbs);
        if (ground) p.addScaledVector(ground.up, Math.max(0, ground.floor - p.dot(ground.up)));
        if (rear) back?.(p);
        position.setXYZ(vertex++, p.x, p.y, p.z);
      }
    }
    position.needsUpdate = true;
    surfaceNormals(this.geometry);
    // The two UVs at the front fold share one surface normal.
    const normals = this.geometry.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i <= ROWS / stride; i++) {
      const a = i * (cols + 1), b = a + cols;
      p.fromBufferAttribute(normals, a).add(ring[0].fromBufferAttribute(normals, b)).normalize();
      normals.setXYZ(a, p.x, p.y, p.z);
      normals.setXYZ(b, p.x, p.y, p.z);
    }
  }
}

/** Slate wool, a folded edge and a lightly sketched border. */
function clothTexture() {
  const W = 1024, H = 512, pixels = new Uint8Array(W * H * 4);
  const slate = [79, 94, 93], ink = [36, 39, 37], ash = [112, 119, 108], flax = [192, 170, 130];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x + 0.5) / W, v = (y + 0.5) / H, d = Math.abs(2 * u - 1);
    const drag = Math.sin(2 * Math.PI * u * 9) + 0.6 * Math.sin(2 * Math.PI * u * 26 + v * 4);
    const tooth = Math.sin(17 * x + 2.7 * y);
    const t = v + 0.0024 * drag + 0.0007 * tooth;
    let color = slate;
    let value = 0.98 - 0.09 * v;
    if (t < 0.019) color = ink;
    else if (t < 0.029) color = flax;
    else if (t < 0.04) color = ash;
    // The fold is drawn twice, with a broken light stroke just above the dark.
    if (Math.abs(t - 0.31) < 0.006) color = ink;
    else if (Math.abs(t - 0.298 - 0.003 * drag) < 0.003 && drag > -1) color = ash;
    if (t > 0.31 && t < 0.48) value *= 0.68 + 0.32 * smoothstep(t, 0.32, 0.48);
    const hem = (1 - t) * (1 + 1.5 * (1 - smoothstep(d, 0.08, 0.68)));
    const zig = Math.abs((u * 24 % 1) * 2 - 1);
    if (hem < 0.155) color = ink;
    if (hem < 0.137) color = slate;
    if (Math.abs(hem - 0.043 - 0.075 * zig) < 0.01) color = ink;
    if (Math.abs(hem - 0.042 - 0.081 * zig + 0.006 * drag) < 0.005 && zig < 0.68) color = ash;
    if (hem < 0.038) color = flax;
    if (hem < 0.025 + 0.005 * drag) color = ink;
    const weave = (0.98 + 0.02 * tooth) * (color === slate ? value : 1);
    const i = (y * W + x) * 4;
    for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(color[c] * weave);
    pixels[i + 3] = 255;
  }
  const texture = new THREE.DataTexture(pixels, W, H);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}
