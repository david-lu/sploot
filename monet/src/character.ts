/**
 * The third-person character: a skinned model (monet's own low-poly hiker,
 * or one loaded from glTF) animated by how it moves.
 *
 * Standing, walking and running are blended by speed (a 1D blend space):
 * below walking pace it's mostly standing, between walking and running pace
 * it's between the two. Walk and run share one phase (0-1 through a cycle
 * of two steps), advanced by the distance covered over the stride length,
 * so the feet keep pace with the ground at any speed and the two cycles
 * never fall out of step while they blend. Each clip's stride is measured
 * from it: how fast a foot slides back while it's on the floor. The speed
 * itself eases, so a key press never snaps the pose. In the air (a jump, a
 * fall) the air pose crossfades in, and landing after a while in the air
 * dips into a crouch that springs back. The whole figure tilts into what
 * it's doing: forward as it speeds up, back as it stops, in toward a turn.
 * And it's kept on the floor: the lowest foot is brought down (or up) to it,
 * whatever the blend made of the legs.
 */
import type { Vec3 } from 'sploot';
import { hiker } from './humanoid';
import { Pose, blendPoses, mul, sampleClip, slotMatrices, worldMatrices, type Clip, type SkinnedModel } from './rig';
import { SkinnedLayer } from './skinned';

export interface CharacterInput {
  /** Where its feet are (on the floor), world units. */
  feet: Vec3;
  /** The world's up (unit). */
  up: Vec3;
  /** Its height, world units. */
  height: number;
  /** Walking and running pace, world units a second (the speeds the walk and run cycles are for). */
  walkSpeed: number;
  runSpeed: number;
  /** In the air (jumping, falling). */
  inAir: boolean;
}

const TAU = Math.PI * 2;
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export class Character {
  readonly layer = new SkinnedLayer();
  /** The eye height, a share of its height. */
  eye = 0.9;
  /** Breathing and looking about when standing still (it costs a redraw every frame). */
  idleMotion = true;
  /** The blend now (read-only): weights of standing, walking, running, the air pose and the landing crouch, and the eased speed. */
  readonly state = { idle: 1, walk: 0, run: 0, air: 0, land: 0, speed: 0 };
  /** Stride lengths, heights per cycle (two steps), as measured from the clips. */
  readonly stride = { walk: 1, run: 2 };

  private model!: SkinnedModel;
  private clips: Record<'idle' | 'walk' | 'run' | 'air' | 'land', Clip | null> = { idle: null, walk: null, run: null, air: null, land: null };
  private airAt = 0;
  /** The model's space to a figure 1 tall, feet at 0, centred. */
  private norm: Float32Array = new Float32Array(IDENTITY);
  private feet: { joint: number; rest: number }[] = [];
  /** Each part's height at rest, figure heights (for how near it's sorted). */
  private partHeights: number[] = [];
  private pose!: { idle: Pose; walk: Pose; run: Pose; air: Pose; land: Pose; ground: Pose; out: Pose };
  private world = new Float32Array(0);
  private skin = new Float32Array(0);
  private phase = 0;
  private idleTime = 0;
  private airTime = 0;
  private facing: number | null = null;
  private fwdBefore: Vec3 | null = null;
  private speedBefore = 0;
  private tilt: Vec3 = [0, 0, 0];
  private last: Vec3 | null = null;
  private lastSkin: Float32Array | null = null;

  constructor(model: SkinnedModel = hiker()) {
    this.setModel(model);
  }

  /** Animate and draw this model instead (clips found by name: idle, walk, run, jump or air, land). */
  setModel(model: SkinnedModel) {
    this.model = model;
    const n = model.joints.length;
    this.pose = { idle: new Pose(n), walk: new Pose(n), run: new Pose(n), air: new Pose(n), land: new Pose(n), ground: new Pose(n), out: new Pose(n) };
    this.world = new Float32Array(n * 16);
    this.skin = new Float32Array(model.slots.length * 16);
    this.lastSkin = null;

    // Its size and where its feet are, from the mesh skinned to the rest pose.
    const rest = new Pose(n).rest(model.joints);
    slotMatrices(model, worldMatrices(model.joints, rest, this.world), this.skin);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const p = model.positions, b = model.bones, w = model.weights, s = this.skin;
    for (let v = 0; v < p.length / 3; v++) {
      const q = [0, 0, 0];
      for (let k = 0; k < 4; k++) {
        const wt = w[v * 4 + k];
        if (!wt) continue;
        const o = b[v * 4 + k] * 16;
        for (let c = 0; c < 3; c++) q[c] += wt * (s[o + c] * p[v * 3] + s[o + 4 + c] * p[v * 3 + 1] + s[o + 8 + c] * p[v * 3 + 2] + s[o + 12 + c]);
      }
      for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], q[c]); hi[c] = Math.max(hi[c], q[c]); }
    }
    const h = hi[1] - lo[1] || 1;
    this.norm = mul(
      new Float32Array([1 / h, 0, 0, 0, 0, 1 / h, 0, 0, 0, 0, 1 / h, 0, 0, 0, 0, 1]),
      new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2, 1]),
    );
    this.eye = model.eye ?? 0.92;

    // The feet: named, or else the two lowest joints.
    const names = model.feet ?? [];
    let feet = model.joints.map((_, i) => i).filter((i) => names.includes(model.joints[i].name));
    if (!feet.length) feet = model.joints.map((_, i) => i).sort((a, c) => this.restY(a) - this.restY(c)).slice(0, 2);
    this.feet = feet.map((j) => ({ joint: j, rest: this.restY(j) }));

    // The clips, by name.
    const find = (...res: RegExp[]) => {
      for (const re of res) {
        const c = model.clips.find((x) => re.test(x.name));
        if (c) return c;
      }
      return null;
    };
    const walk = find(/^walk/i, /walk(?!.*jump)/i);
    const run = find(/^run/i, /run|sprint|jog/i);
    this.clips = {
      idle: find(/^idle$/i, /idle/i, /^stand/i),
      walk, run: run ?? walk,
      air: find(/^air$/i, /fall/i, /^jump$/i, /jump/i),
      land: find(/^land/i),
    };
    // A jump clip is the whole jump: the air pose is from near its top.
    const air = this.clips.air;
    this.airAt = air && air.duration > 0 && /jump/i.test(air.name) ? air.duration * 0.4 : 0;
    this.stride.walk = (walk && this.measureStride(walk)) || 1;
    this.stride.run = (run && this.measureStride(run)) || this.stride.walk * 1.6;

    this.layer.setModel(model);
    // (this.skin is still the rest pose's.)
    this.partHeights = this.layer.partBones().map(({ slot, local: [x, y, z] }) => {
      const o = slot * 16, s = this.skin, nm = this.norm;
      const p = [0, 1, 2].map((c) => s[o + c] * x + s[o + 4 + c] * y + s[o + 8 + c] * z + s[o + 12 + c]);
      return nm[1] * p[0] + nm[5] * p[1] + nm[9] * p[2] + nm[13];
    });
    this.reset();
  }

  /** Forget where it was (a new scene, a jump of the camera): no stride from there to here. */
  reset() {
    this.last = null;
    this.facing = null;
    this.fwdBefore = null;
    this.tilt = [0, 0, 0];
    this.lastSkin = null;
  }

  /** A joint's height (in `world`, by default this frame's), figure heights. */
  private heightOf(j: number, m = this.world) {
    const o = j * 16, nm = this.norm;
    return nm[1] * m[o + 12] + nm[5] * m[o + 13] + nm[9] * m[o + 14] + nm[13];
  }
  private restY(j: number) {
    return this.heightOf(j);
  }

  /**
   * How far the figure goes in one cycle of a clip, figure heights: how
   * fast its feet slide back while they're on the floor, times the cycle.
   */
  private measureStride(clip: Clip): number | null {
    const N = 96, d = clip.duration;
    if (!(d > 0)) return null;
    const pose = new Pose(this.model.joints.length), world = new Float32Array(this.world.length);
    const track = this.feet.map(() => [] as [number, number][]);
    const nm = this.norm;
    for (let i = 0; i < N; i++) {
      worldMatrices(this.model.joints, sampleClip(clip, (i / N) * d, this.model.joints, pose), world);
      this.feet.forEach((f, k) => {
        const o = f.joint * 16;
        const z = nm[2] * world[o + 12] + nm[6] * world[o + 13] + nm[10] * world[o + 14] + nm[14];
        track[k].push([this.heightOf(f.joint, world), z]);
      });
    }
    let sum = 0, count = 0;
    for (const t of track) {
      const low = Math.min(...t.map(([y]) => y));
      for (let i = 0; i < N; i++) {
        const a = t[i], b = t[(i + 1) % N];
        if (a[0] > low + 0.012 || b[0] > low + 0.012) continue;
        sum += Math.abs(b[1] - a[1]);
        count++;
      }
    }
    if (count < 3 || !sum) return null;
    return (sum / count) * N;
  }

  /**
   * Move and pose it for this frame. `face` is the way to face standing
   * still the first time (the camera's level forward). Returns whether
   * anything moved (so the picture needs drawing again).
   */
  update(dt: number, k: CharacterInput, face: Vec3): boolean {
    const { up, height: H } = k;
    // A level frame: `east` and `north` across the ground, for the facing angle.
    const ref: Vec3 = Math.abs(up[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const east = norm(cross(up, ref)), north = cross(east, up);
    const angleOf = (v: Vec3) => Math.atan2(dot(v, east), dot(v, north));

    // Speed along the ground, from how far the feet went (it's what slides along walls, too).
    let vel: Vec3 = [0, 0, 0];
    if (this.last && dt > 0) {
      const d: Vec3 = [k.feet[0] - this.last[0], k.feet[1] - this.last[1], k.feet[2] - this.last[2]];
      const vu = dot(d, up);
      vel = [0, 1, 2].map((i) => (d[i] - vu * up[i]) / dt) as Vec3;
      // A jump of the camera (set, reset), not a stride.
      if (Math.hypot(...vel) > k.runSpeed * 4) vel = [0, 0, 0];
    }
    this.last = [...k.feet];
    const target = Math.hypot(...vel);
    const st = this.state;
    st.speed += (target - st.speed) * (1 - Math.exp(-dt * 10));
    if (st.speed < 1e-4 * H) st.speed = 0;

    // Face where it's going, or keep facing.
    if (this.facing === null) this.facing = angleOf(face);
    if (target > 0.15 * k.walkSpeed) {
      let d = angleOf(vel) - this.facing;
      d -= TAU * Math.round(d / TAU);
      this.facing += d * (1 - Math.exp(-dt * 12));
    }
    const a = this.facing;
    const fwd: Vec3 = [0, 1, 2].map((i) => Math.sin(a) * east[i] + Math.cos(a) * north[i]) as Vec3;

    // The 1D blend space: standing → walking by speed up to walking pace, walking → running from there to running pace.
    const w = Math.min(st.speed / k.walkSpeed, 1);
    const r = Math.min(Math.max((st.speed - k.walkSpeed) / (k.runSpeed - k.walkSpeed), 0), 1);
    st.idle = 1 - w;
    st.walk = w * (1 - r);
    st.run = w * r;
    // One phase for both cycles: distance over the (blended) stride.
    const stride = (this.stride.walk + (this.stride.run - this.stride.walk) * r) * H;
    this.phase = (this.phase + (st.speed * dt) / stride) % 1;
    if (this.idleMotion) this.idleTime += dt;

    // In the air, and landing.
    if (k.inAir) this.airTime += dt;
    else {
      if (this.airTime > 0.15) st.land = Math.max(st.land, Math.min(this.airTime / 0.5, 1) * 0.85);
      this.airTime = 0;
    }
    st.land *= Math.exp(-dt * 5);
    if (st.land < 1e-3) st.land = 0;
    st.air += ((k.inAir && this.airTime > 0.06 ? 1 : 0) - st.air) * (1 - Math.exp(-dt * 12));

    // The pose.
    const J = this.model.joints, P = this.pose, C = this.clips;
    const at = (c: Clip | null, t: number, out: Pose) => (c ? sampleClip(c, t, J, out) : out.rest(J));
    at(C.idle, this.idleTime, P.idle);
    at(C.walk, this.phase * (C.walk?.duration ?? 0), P.walk);
    at(C.run, this.phase * (C.run?.duration ?? 0), P.run);
    blendPoses(P.ground, [[P.idle, st.idle], [P.walk, st.walk], [P.run, st.run]]);
    if (st.land > 0 && (C.land || C.air)) {
      at(C.land ?? C.air, C.land ? 0 : this.airAt, P.land);
      blendPoses(P.out, [[P.ground, 1 - st.land], [P.land, st.land]]);
      P.ground.copy(P.out);
    }
    if (st.air > 1e-3 && C.air) {
      at(C.air, this.airAt, P.air);
      blendPoses(P.out, [[P.ground, 1 - st.air], [P.air, st.air]]);
    } else P.out.copy(P.ground);
    worldMatrices(J, P.out, this.world);
    slotMatrices(this.model, this.world, this.skin);

    // On the floor: the lowest foot to where it is at rest (running, only
    // if it's below: a run leaves the ground between strides).
    let drop = Infinity;
    for (const f of this.feet) drop = Math.min(drop, this.heightOf(f.joint) - f.rest);
    const ground = drop === Infinity ? 0 : (drop < 0 ? drop : drop * (1 - st.run)) * (1 - st.air);

    // Tilting into it: toward how it speeds up, slows down and turns (its acceleration across the ground, in heights a second²).
    let accel: Vec3 = [0, 0, 0];
    if (this.fwdBefore && dt > 0) {
      const v0 = this.speedBefore, v1 = st.speed, f0 = this.fwdBefore;
      accel = [0, 1, 2].map((i) => (fwd[i] * v1 - f0[i] * v0) / dt / H) as Vec3;
    }
    this.fwdBefore = fwd;
    this.speedBefore = st.speed;
    const want = accel.map((x) => x * 0.012) as Vec3;
    const wl = Math.hypot(...want);
    if (wl > 0.3) for (let i = 0; i < 3; i++) want[i] *= 0.3 / wl;
    for (let i = 0; i < 3; i++) this.tilt[i] += (want[i] * (1 - st.air) - this.tilt[i]) * (1 - Math.exp(-dt * 6));
    const u = norm([up[0] + this.tilt[0], up[1] + this.tilt[1], up[2] + this.tilt[2]]);
    const fu = dot(fwd, u);
    const f2 = norm([fwd[0] - u[0] * fu, fwd[1] - u[1] * fu, fwd[2] - u[2] * fu]);
    const left = cross(u, f2);
    // (Columns: its left, up and forward, scaled to its height, at its feet; then the model to a figure 1 tall.)
    const place = new Float32Array([
      left[0] * H, left[1] * H, left[2] * H, 0,
      u[0] * H, u[1] * H, u[2] * H, 0,
      f2[0] * H, f2[1] * H, f2[2] * H, 0,
      k.feet[0], k.feet[1], k.feet[2], 1,
    ]);
    const matrix = mul(mul(place, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -ground, 0, 1])), this.norm);
    this.layer.up = up;
    // Sorted nearer than they are, the parts near the ground most: the
    // strokes of the ground round and under a foot stay behind it, where
    // sorting by the foot's centre would put those ahead of it in front.
    this.partHeights.forEach((y, i) => {
      const t = Math.min(Math.max((y - 0.08) / 0.27, 0), 1);
      this.layer.near[i] = H * (0.3 + (0.04 - 0.3) * t);
    });

    // Moved: anything changed by more than a hair (a figure standing still costs no redraws).
    const all = new Float32Array(this.skin.length + 16);
    all.set(this.skin);
    all.set(matrix, this.skin.length);
    const prev = this.lastSkin;
    let moved = !prev || prev.length !== all.length;
    if (!moved) {
      for (let i = 0; i < this.skin.length && !moved; i++) moved = Math.abs(all[i] - prev![i]) > 1e-5;
      for (let i = this.skin.length; i < all.length && !moved; i++) moved = Math.abs(all[i] - prev![i]) > H * 1e-5;
    }
    if (!moved) return false;
    this.lastSkin = all;
    this.layer.setPose(this.skin, matrix);
    return true;
  }
}

function dot(a: Vec3, b: Vec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function norm(v: Vec3): Vec3 {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
